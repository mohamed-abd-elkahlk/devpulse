pub mod claim;
pub mod reaper;
pub mod retry;

use crate::config::Config;
use crate::db::{Job, JobStatus};
use crate::handlers::{notify_team, notify_user, send_email, smtp::SmtpClient};
use anyhow::Result;
use sqlx::PgPool;
use std::time::Duration;
use tokio::sync::watch;
use tracing::{error, info};

fn jitter_ms(cfg: &Config) -> u64 {
    // Cheap decorrelation: wall-clock nanos modulo the jitter bound.
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos() as u64)
        .unwrap_or(0);
    nanos % (cfg.max_jitter_ms + 1)
}

/// Execute one claimed job and record the outcome. Unknown types are dead on
/// arrival (retrying them can never succeed); handler errors go through the
/// retry/backoff/dead-letter policy in retry.rs.
pub async fn process_job(
    pool: &PgPool,
    cfg: &Config,
    smtp: &SmtpClient,
    job: &Job,
) -> Result<JobStatus> {
    // Correlation: core-api stamps the originating request id into job
    // payloads (request_id); surface it as a log field (never payloads/emails).
    let request_id = job.payload.get("request_id").and_then(|v| v.as_str());
    match request_id {
        Some(rid) => {
            info!(job_id = %job.id, job_type = %job.job_type, attempt = job.attempts, request_id = %rid, "processing")
        }
        None => {
            info!(job_id = %job.id, job_type = %job.job_type, attempt = job.attempts, "processing")
        }
    }
    let result = match job.job_type.as_str() {
        "notify_user" => notify_user::handle(smtp, job.payload.clone()).await,
        "notify_team" => notify_team::handle(smtp, job.payload.clone()).await,
        "send_email" => send_email::handle(smtp, job.payload.clone()).await,
        other => {
            let err = format!("unsupported_type: {other}");
            retry::mark_dead(pool, job.id, &err).await?;
            return Ok(JobStatus::Dead);
        }
    };
    match result {
        Ok(()) => {
            retry::mark_succeeded(pool, job.id).await?;
            Ok(JobStatus::Succeeded)
        }
        Err(err) => {
            let message = err.to_string();
            let outcome = retry::apply_failure(pool, job, cfg, &message, jitter_ms(cfg)).await?;
            match request_id {
                Some(rid) => {
                    info!(job_id = %job.id, job_type = %job.job_type, attempt = job.attempts, request_id = %rid, outcome = ?outcome, "job failed")
                }
                None => {
                    info!(job_id = %job.id, job_type = %job.job_type, attempt = job.attempts, outcome = ?outcome, "job failed")
                }
            }
            Ok(outcome)
        }
    }
}

/// Worker fleet: N claiming tasks + one reaper task, all stopped via the
/// shutdown watch. In-flight jobs finish before a worker exits (the check
/// happens between claims), which is the drain semantic CONTRACTS requires.
pub async fn run(pool: PgPool, cfg: Config, shutdown: watch::Receiver<bool>) -> Result<()> {
    let smtp = SmtpClient {
        host: cfg.smtp_host.clone(),
        port: cfg.smtp_port,
        from: cfg.smtp_from.clone(),
    };

    let mut handles = Vec::new();
    for idx in 0..cfg.workers.max(1) {
        let pool = pool.clone();
        let cfg = cfg.clone();
        let smtp = smtp.clone();
        let rx = shutdown.clone();
        let worker_id = format!("{}-{idx}", std::process::id());
        handles.push(tokio::spawn(async move {
            loop {
                if *rx.borrow() {
                    break;
                }
                match claim::claim_next(&pool, &worker_id).await {
                    Ok(Some(job)) => {
                        if let Err(err) = process_job(&pool, &cfg, &smtp, &job).await {
                            error!(job_id = %job.id, "failed to record job outcome: {err}");
                        }
                    }
                    Ok(None) => tokio::time::sleep(cfg.poll_interval).await,
                    Err(err) => {
                        error!("claim failed: {err}");
                        tokio::time::sleep(Duration::from_millis(250)).await;
                    }
                }
            }
        }));
    }

    let reaper_pool = pool.clone();
    let reaper_cfg = cfg.clone();
    let mut reaper_rx = shutdown.clone();
    let reaper = tokio::spawn(async move {
        let mut last_cleanup = std::time::Instant::now() - Duration::from_secs(3661);
        loop {
            if *reaper_rx.borrow() {
                break;
            }
            match reaper::reap_stale(&reaper_pool, &reaper_cfg).await {
                Ok(0) => {}
                Ok(n) => info!(reaped = n, "stale jobs recovered"),
                Err(err) => error!("reaper failed: {err}"),
            }
            if last_cleanup.elapsed() >= Duration::from_secs(3600) {
                last_cleanup = std::time::Instant::now();
                match reaper::cleanup_old_jobs(&reaper_pool, &reaper_cfg).await {
                    Ok(0) => {}
                    Ok(n) => info!(deleted = n, "old terminal jobs cleaned up"),
                    Err(err) => error!("job cleanup failed: {err}"),
                }
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(5)) => {}
                _ = reaper_rx.changed() => break,
            }
        }
    });

    for handle in handles {
        let _ = handle.await;
    }
    let _ = reaper.await;
    Ok(())
}
