use job_queue::{
    api,
    config::{self, Config},
    db::{self, Job, JobStatus},
    handlers::smtp::SmtpClient,
    worker,
};
use sqlx::PgPool;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use uuid::Uuid;

// No cached pool: each #[tokio::test] gets its own runtime, and a sqlx pool
// created in a previous test's runtime panics in the next ("Tokio context
// being shutdown"). A fresh pool per test is ~free against local Postgres.

/// Integration tests share one test database (TRUNCATE between tests), so
/// they must not run concurrently — same constraint as core-api's suite.
static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn test_url() -> Option<String> {
    std::env::var("TEST_DATABASE_URL").ok().or_else(|| {
        std::env::var("DATABASE_URL").ok().map(|u| {
            let base = u.rsplit_once('/').map(|(h, _)| h).unwrap_or(&u);
            format!("{base}/devpulse_test")
        })
    })
}

async fn pool() -> Option<PgPool> {
    test_url()?; // unit tests still run; integration needs TEST_DATABASE_URL (see CI)
    Some({
        let url = test_url().expect("checked above");
        let pool = db::pool_options()
            .connect(&url)
            .await
            .expect("connect test db");
        let sql = tokio::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/migrations/20261212000000_create_jobs.sql"
        ))
        .await
        .expect("read migration");
        sqlx::query("DROP TABLE IF EXISTS jobs CASCADE")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DROP TYPE IF EXISTS job_status CASCADE")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(&sql)
            .execute(&pool)
            .await
            .expect("apply jobs migration");
        pool
    })
}

fn test_cfg() -> Config {
    let url = test_url()
        .unwrap_or_else(|| "postgres://devpulse:devpulse@localhost:5432/devpulse_test".into());
    let mut cfg = config::load_with(|k| match k {
        "DATABASE_URL" => Some(url.clone()),
        "ADMIN_INTERNAL_TOKEN" => Some("test-admin-token".into()),
        _ => None,
    })
    .unwrap();
    cfg.poll_interval = Duration::from_millis(50);
    cfg.backoff_base = Duration::ZERO;
    cfg.backoff_cap = Duration::ZERO;
    cfg.max_jitter_ms = 0; // deterministic scheduling in tests (jitter itself is unit-tested)
    cfg
}

async fn reset(pool: &PgPool) {
    sqlx::query("TRUNCATE jobs RESTART IDENTITY CASCADE")
        .execute(pool)
        .await
        .unwrap();
}

async fn insert(
    pool: &PgPool,
    job_type: &str,
    payload: serde_json::Value,
    max_attempts: i32,
    dedupe_key: Option<&str>,
) -> Job {
    sqlx::query_as::<_, Job>(
        "INSERT INTO jobs (type, payload, max_attempts, dedupe_key) VALUES ($1, $2, $3, $4) RETURNING *",
    )
    .bind(job_type)
    .bind(payload)
    .bind(max_attempts)
    .bind(dedupe_key)
    .fetch_one(pool)
    .await
    .expect("insert job")
}

async fn fetch(pool: &PgPool, id: Uuid) -> Job {
    sqlx::query_as::<_, Job>("SELECT * FROM jobs WHERE id = $1")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn smtp_client(cfg: &Config) -> SmtpClient {
    SmtpClient {
        host: cfg.smtp_host.clone(),
        port: cfg.smtp_port,
        from: cfg.smtp_from.clone(),
    }
}

async fn mailpit(method: &str, path: &str) -> String {
    let mut stream = TcpStream::connect("127.0.0.1:8025")
        .await
        .expect("mailpit reachable (docker compose up mailpit)");
    let req = format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut buf = String::new();
    let _ = tokio::time::timeout(Duration::from_secs(5), stream.read_to_string(&mut buf)).await;
    buf
}

async fn mailpit_count(marker: &str) -> usize {
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        let body = mailpit("GET", "/api/v1/messages?limit=100").await;
        let count = body.matches(marker).count();
        if count > 0 || std::time::Instant::now() >= deadline {
            return count;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

#[tokio::test]
async fn concurrent_claim_exactly_one_winner() {
    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let job = insert(&pool, "notify_user", serde_json::json!({}), 5, None).await;

    let mut handles = Vec::new();
    for i in 0..10 {
        let pool = pool.clone();
        handles.push(tokio::spawn(async move {
            worker::claim::claim_next(&pool, &format!("w{i}"))
                .await
                .unwrap()
        }));
    }
    let mut winners = 0;
    for h in handles {
        if h.await.unwrap().is_some() {
            winners += 1;
        }
    }
    assert_eq!(winners, 1, "exactly one worker may claim the job");
    let after = fetch(&pool, job.id).await;
    assert_eq!(after.status, JobStatus::Running);
    assert_eq!(after.attempts, 1);
}

#[tokio::test]
async fn failing_handler_dead_after_max_attempts() {
    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let cfg = test_cfg();
    let smtp = smtp_client(&cfg);
    // Malformed notify_user payload (missing fields) fails before SMTP.
    let job = insert(
        &pool,
        "notify_user",
        serde_json::json!({"nope": true}),
        3,
        None,
    )
    .await;

    let mut outcome = JobStatus::Running;
    for _ in 0..100 {
        let Some(claimed) = worker::claim::claim_next(&pool, "test-w").await.unwrap() else {
            tokio::time::sleep(Duration::from_millis(20)).await;
            continue;
        };
        outcome = worker::process_job(&pool, &cfg, &smtp, &claimed)
            .await
            .unwrap();
        if outcome == JobStatus::Dead {
            break;
        }
    }
    assert_eq!(outcome, JobStatus::Dead);
    let after = fetch(&pool, job.id).await;
    assert_eq!(after.attempts, 3, "exactly max_attempts tries");
    assert!(after.completed_at.is_some());
    assert!(after.last_error.is_some());
}

#[tokio::test]
async fn stale_running_job_recovered_without_burning_attempt() {
    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let cfg = test_cfg();
    let job = insert(&pool, "notify_user", serde_json::json!({}), 5, None).await;
    sqlx::query("UPDATE jobs SET status='running', attempts=1, locked_at = now() - interval '10 minutes', locked_by='dead-worker' WHERE id=$1")
        .bind(job.id)
        .execute(&pool)
        .await
        .unwrap();

    let reaped = worker::reaper::reap_stale(&pool, &cfg).await.unwrap();
    assert_eq!(reaped, 1);
    let after = fetch(&pool, job.id).await;
    assert_eq!(after.status, JobStatus::Queued);
    assert_eq!(after.attempts, 1, "reaper must not increment attempts");
    assert!(after.locked_at.is_none() && after.locked_by.is_none());

    // Exhausted stale job goes dead instead.
    sqlx::query("UPDATE jobs SET status='running', attempts=5, locked_at = now() - interval '10 minutes' WHERE id=$1")
        .bind(job.id)
        .execute(&pool)
        .await
        .unwrap();
    worker::reaper::reap_stale(&pool, &cfg).await.unwrap();
    let after = fetch(&pool, job.id).await;
    assert_eq!(after.status, JobStatus::Dead);
    assert!(after.completed_at.is_some());
}

#[tokio::test]
async fn unknown_type_dead_immediately() {
    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let cfg = test_cfg();
    let smtp = smtp_client(&cfg);
    let job = insert(&pool, "bogus_type", serde_json::json!({}), 5, None).await;
    let claimed = worker::claim::claim_next(&pool, "w")
        .await
        .unwrap()
        .unwrap();
    let outcome = worker::process_job(&pool, &cfg, &smtp, &claimed)
        .await
        .unwrap();
    assert_eq!(outcome, JobStatus::Dead);
    let after = fetch(&pool, job.id).await;
    assert_eq!(after.attempts, 1);
    assert!(after
        .last_error
        .as_deref()
        .unwrap_or("")
        .starts_with("unsupported_type"));
}

#[tokio::test]
async fn future_run_at_is_not_claimed() {
    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let job = insert(&pool, "notify_user", serde_json::json!({}), 5, None).await;
    sqlx::query("UPDATE jobs SET run_at = now() + interval '1 hour' WHERE id=$1")
        .bind(job.id)
        .execute(&pool)
        .await
        .unwrap();
    assert!(worker::claim::claim_next(&pool, "w")
        .await
        .unwrap()
        .is_none());
    sqlx::query("UPDATE jobs SET run_at = now() WHERE id=$1")
        .bind(job.id)
        .execute(&pool)
        .await
        .unwrap();
    assert!(worker::claim::claim_next(&pool, "w")
        .await
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn max_attempts_one_dies_after_single_try() {
    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let cfg = test_cfg();
    let smtp = smtp_client(&cfg);
    let job = insert(
        &pool,
        "notify_user",
        serde_json::json!({"nope": true}),
        1,
        None,
    )
    .await;
    let claimed = worker::claim::claim_next(&pool, "w")
        .await
        .unwrap()
        .unwrap();
    let outcome = worker::process_job(&pool, &cfg, &smtp, &claimed)
        .await
        .unwrap();
    assert_eq!(outcome, JobStatus::Dead);
    let after = fetch(&pool, job.id).await;
    assert_eq!(after.attempts, 1);
}

#[tokio::test]
async fn invalid_notify_team_payload_dead_after_max_attempts() {
    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let cfg = test_cfg();
    let smtp = smtp_client(&cfg);
    // Missing recipients/message fields -> deterministic parse failure.
    let job = insert(
        &pool,
        "notify_team",
        serde_json::json!({"projectId": "x"}),
        2,
        None,
    )
    .await;
    let mut outcome = JobStatus::Running;
    for _ in 0..20 {
        let Some(claimed) = worker::claim::claim_next(&pool, "w").await.unwrap() else {
            tokio::time::sleep(Duration::from_millis(20)).await;
            continue;
        };
        outcome = worker::process_job(&pool, &cfg, &smtp, &claimed)
            .await
            .unwrap();
        if outcome == JobStatus::Dead {
            break;
        }
    }
    assert_eq!(outcome, JobStatus::Dead);
    assert_eq!(fetch(&pool, job.id).await.attempts, 2);
}

#[tokio::test]
async fn status_api_edges_404_409_400() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let queued = insert(&pool, "notify_user", serde_json::json!({}), 5, None).await;
    let app = api::router(api::ApiState {
        pool: pool.clone(),
        admin_token: "test-admin-token".into(),
    });
    let get = |uri: &str| {
        Request::builder()
            .uri(uri.to_string())
            .header("x-internal-token", "test-admin-token")
            .body(Body::empty())
            .unwrap()
    };

    let missing = app
        .clone()
        .oneshot(get(&format!("/jobs/{}", Uuid::new_v4())))
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);

    let bad_limit = app.clone().oneshot(get("/jobs?limit=0")).await.unwrap();
    assert_eq!(bad_limit.status(), StatusCode::BAD_REQUEST);
    let bad_cursor = app
        .clone()
        .oneshot(get("/jobs?cursor=garbage!!!"))
        .await
        .unwrap();
    assert_eq!(bad_cursor.status(), StatusCode::BAD_REQUEST);
    let bad_status = app
        .clone()
        .oneshot(get("/jobs?status=bogus"))
        .await
        .unwrap();
    assert_eq!(bad_status.status(), StatusCode::BAD_REQUEST);

    let retry_queued = Request::builder()
        .method("POST")
        .uri(format!("/jobs/{}/retry", queued.id))
        .header("x-internal-token", "test-admin-token")
        .body(Body::empty())
        .unwrap();
    let res = app.oneshot(retry_queued).await.unwrap();
    assert_eq!(res.status(), StatusCode::CONFLICT);
}

#[tokio::test]
async fn notify_user_sends_email_to_mailpit_exactly_once_deduped() {
    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let _ = mailpit("DELETE", "/api/v1/messages").await;
    let cfg = test_cfg();
    let smtp = smtp_client(&cfg);
    let marker = format!("marker-{}", Uuid::new_v4());
    let payload = serde_json::json!({
        "userId": Uuid::new_v4(),
        "to": format!("{marker}@example.com"),
        "projectId": Uuid::new_v4(),
        "issueId": Uuid::new_v4(),
        "issueNumber": 7,
        "issueTitle": marker,
        "kind": "assigned",
        "actorId": null
    });
    let job = insert(
        &pool,
        "notify_user",
        payload.clone(),
        5,
        Some("dedupe-test-1"),
    )
    .await;
    // Duplicate enqueue with same dedupe_key must be rejected by the unique index.
    let dup = sqlx::query(
        "INSERT INTO jobs (type, payload, dedupe_key) VALUES ('notify_user', $1, 'dedupe-test-1')",
    )
    .bind(payload)
    .execute(&pool)
    .await;
    assert!(dup.is_err(), "duplicate dedupe_key must fail");

    let claimed = worker::claim::claim_next(&pool, "w")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(claimed.id, job.id);
    let outcome = worker::process_job(&pool, &cfg, &smtp, &claimed)
        .await
        .unwrap();
    assert_eq!(outcome, JobStatus::Succeeded);
    let found = mailpit_count(&marker).await;
    assert!(found >= 1, "email for {marker} must appear in Mailpit");
}

#[tokio::test]
async fn send_email_handler_delivers_rendered_mail() {
    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let _ = mailpit("DELETE", "/api/v1/messages").await;
    let cfg = test_cfg();
    let smtp = smtp_client(&cfg);
    let marker = format!("invite-{}", Uuid::new_v4());
    let job = insert(
        &pool,
        "send_email",
        serde_json::json!({
            "to": format!("{marker}@example.com"),
            "subject": format!("Invitation {marker}"),
            "body": format!("Join with token {marker}")
        }),
        5,
        Some("send-email-test-1"),
    )
    .await;
    let claimed = worker::claim::claim_next(&pool, "w")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(claimed.id, job.id);
    let outcome = worker::process_job(&pool, &cfg, &smtp, &claimed)
        .await
        .unwrap();
    assert_eq!(outcome, JobStatus::Succeeded);
    assert!(
        mailpit_count(&marker).await >= 1,
        "invitation email must reach Mailpit"
    );
}

#[tokio::test]
async fn notify_team_fans_out_to_all_recipients() {
    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let _ = mailpit("DELETE", "/api/v1/messages").await;
    let cfg = test_cfg();
    let smtp = smtp_client(&cfg);
    let marker = format!("team{}", Uuid::new_v4().simple());
    let recipients: Vec<_> = (0..6)
        .map(|i| serde_json::json!({"userId": Uuid::new_v4(), "email": format!("user{i}-{marker}@example.com")}))
        .collect();
    let job = insert(
        &pool,
        "notify_team",
        serde_json::json!({
            "projectId": Uuid::new_v4(), "issueId": Uuid::new_v4(), "externalId": "I_x",
            "message": format!("bug {marker} opened"), "recipients": recipients
        }),
        5,
        None,
    )
    .await;
    let claimed = worker::claim::claim_next(&pool, "w")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(claimed.id, job.id);
    let outcome = worker::process_job(&pool, &cfg, &smtp, &claimed)
        .await
        .unwrap();
    assert_eq!(outcome, JobStatus::Succeeded);
    assert!(
        mailpit_count(&marker).await >= 6,
        "all 6 recipients must receive mail (marker occurrences >= 6)"
    );
}

#[tokio::test]
async fn retention_cleanup_deletes_only_old_terminal_jobs() {
    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let cfg = test_cfg();
    let old_ok = insert(&pool, "notify_user", serde_json::json!({}), 5, None).await;
    let old_dead = insert(&pool, "notify_user", serde_json::json!({}), 5, None).await;
    let recent = insert(&pool, "notify_user", serde_json::json!({}), 5, None).await;
    let queued_old = insert(&pool, "notify_user", serde_json::json!({}), 5, None).await;
    for (id, status) in [
        (old_ok.id, "succeeded"),
        (old_dead.id, "dead"),
        (recent.id, "succeeded"),
    ] {
        let when = if id == recent.id {
            "now() - interval '1 day'"
        } else {
            "now() - interval '40 days'"
        };
        sqlx::query(&format!(
            "UPDATE jobs SET status='{status}', completed_at={when} WHERE id=$1"
        ))
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    }
    sqlx::query("UPDATE jobs SET run_at = now() - interval '40 days' WHERE id=$1")
        .bind(queued_old.id)
        .execute(&pool)
        .await
        .unwrap();

    let deleted = worker::reaper::cleanup_old_jobs(&pool, &cfg).await.unwrap();
    assert_eq!(deleted, 2, "only old succeeded/dead rows are deleted");
    let remaining: i64 = sqlx::query_scalar("SELECT count(*) FROM jobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(remaining, 2, "recent terminal + old queued rows survive");
}

#[tokio::test]
async fn worker_loop_processes_and_shuts_down_cleanly() {
    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let _ = mailpit("DELETE", "/api/v1/messages").await;
    let cfg = test_cfg();
    let marker = format!("loop-{marker}", marker = Uuid::new_v4());
    let _ = insert(
        &pool,
        "notify_user",
        serde_json::json!({
            "userId": Uuid::new_v4(), "to": format!("{marker}@example.com"),
            "projectId": Uuid::new_v4(), "issueId": Uuid::new_v4(),
            "issueNumber": 1, "issueTitle": marker, "kind": "commented", "actorId": null
        }),
        5,
        None,
    )
    .await;

    let (tx, rx) = tokio::sync::watch::channel(false);
    let handle = tokio::spawn(worker::run(pool.clone(), cfg, rx));
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    loop {
        let done: i64 = sqlx::query_scalar("SELECT count(*) FROM jobs WHERE status='succeeded'")
            .fetch_one(&pool)
            .await
            .unwrap();
        if done >= 1 || std::time::Instant::now() >= deadline {
            assert_eq!(done, 1, "worker loop must succeed the job");
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let _ = tx.send(true);
    tokio::time::timeout(Duration::from_secs(10), handle)
        .await
        .expect("worker must stop promptly on shutdown")
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn status_api_auth_filter_retry_and_stats() {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use tower::ServiceExt;

    let _lock = LOCK.lock().await;
    let Some(pool) = pool().await else { return };
    reset(&pool).await;
    let dead = insert(&pool, "notify_user", serde_json::json!({}), 5, None).await;
    sqlx::query("UPDATE jobs SET status='dead', attempts=5, completed_at=now() WHERE id=$1")
        .bind(dead.id)
        .execute(&pool)
        .await
        .unwrap();
    let done = insert(&pool, "notify_team", serde_json::json!({}), 5, None).await;
    sqlx::query("UPDATE jobs SET status='succeeded', completed_at=now() WHERE id=$1")
        .bind(done.id)
        .execute(&pool)
        .await
        .unwrap();

    let app = api::router(api::ApiState {
        pool: pool.clone(),
        admin_token: "test-admin-token".into(),
    });

    let get = |uri: &str, token: Option<&str>| {
        let mut req = Request::builder().uri(uri.to_string());
        if let Some(t) = token {
            req = req.header("x-internal-token", t);
        }
        req.body(Body::empty()).unwrap()
    };

    let res = app.clone().oneshot(get("/jobs", None)).await.unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    let res = app
        .clone()
        .oneshot(get("/jobs", Some("wrong")))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    let res = app
        .clone()
        .oneshot(get("/jobs?status=dead", Some("test-admin-token")))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    let text = String::from_utf8(body.to_vec()).unwrap();
    assert!(
        text.contains(&dead.id.to_string()),
        "dead filter must include dead job: {text}"
    );

    let res = app
        .clone()
        .oneshot(get(
            &format!("/jobs/{}/retry", done.id),
            Some("test-admin-token"),
        ))
        .await
        .unwrap();
    // GET on retry route is not registered (POST only) → 405, proving token passed auth layer order;
    // the real retry is exercised below with POST via a fresh request.
    assert!(res.status() == StatusCode::METHOD_NOT_ALLOWED || res.status() == StatusCode::CONFLICT);

    let retry_req = Request::builder()
        .method("POST")
        .uri(format!("/jobs/{}/retry", dead.id))
        .header("x-internal-token", "test-admin-token")
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(retry_req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let after = fetch(&pool, dead.id).await;
    assert_eq!(after.status, JobStatus::Queued);
    assert_eq!(after.attempts, 0);
    assert!(after.completed_at.is_none());

    let res = app
        .clone()
        .oneshot(get("/stats", Some("test-admin-token")))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    let text = String::from_utf8(body.to_vec()).unwrap();
    assert!(text.contains("\"succeeded\":1"), "stats counts: {text}");
    assert!(text.contains("\"throughput\""), "stats throughput: {text}");
}
