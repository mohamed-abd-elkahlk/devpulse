use super::{jobs::err, ApiState};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

#[derive(sqlx::FromRow)]
struct Counts {
    queued: i64,
    running: i64,
    succeeded: i64,
    failed: i64,
    dead: i64,
}

#[derive(sqlx::FromRow)]
struct Bucket {
    minute: chrono::DateTime<chrono::Utc>,
    succeeded: i64,
    failed: i64,
}

pub async fn get_stats(State(state): State<ApiState>) -> Response {
    let counts = sqlx::query_as::<_, Counts>(
        "SELECT \
           count(*) FILTER (WHERE status = 'queued') AS queued, \
           count(*) FILTER (WHERE status = 'running') AS running, \
           count(*) FILTER (WHERE status = 'succeeded') AS succeeded, \
           count(*) FILTER (WHERE status = 'failed') AS failed, \
           count(*) FILTER (WHERE status = 'dead') AS dead \
         FROM jobs",
    )
    .fetch_one(&state.pool)
    .await;
    let buckets = sqlx::query_as::<_, Bucket>(
        "SELECT date_trunc('minute', completed_at) AS minute, \
           count(*) FILTER (WHERE status = 'succeeded') AS succeeded, \
           count(*) FILTER (WHERE status = 'dead') AS failed \
         FROM jobs \
         WHERE completed_at >= now() - interval '60 minutes' AND completed_at IS NOT NULL \
         GROUP BY 1 ORDER BY 1",
    )
    .fetch_all(&state.pool)
    .await;

    match (counts, buckets) {
        (Ok(counts), Ok(buckets)) => Json(json!({
            "counts": {
                "queued": counts.queued,
                "running": counts.running,
                "succeeded": counts.succeeded,
                "failed": counts.failed,
                "dead": counts.dead,
            },
            "throughput": buckets.iter().map(|b| json!({
                "minute": b.minute.to_rfc3339(),
                "succeeded": b.succeeded,
                "failed": b.failed,
            })).collect::<Vec<_>>(),
        }))
        .into_response(),
        (Err(e), _) | (_, Err(e)) => {
            tracing::error!("stats failed: {e}");
            err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL",
                "Internal server error",
            )
        }
    }
}
