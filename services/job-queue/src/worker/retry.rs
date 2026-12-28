use crate::config::Config;
use crate::db::{Job, JobStatus};
use anyhow::Result;
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use sqlx::PgPool;
use std::time::Duration;
use uuid::Uuid;

/**
 * Why this works (learning piece — retry/backoff):
 * `attempts` was incremented ON CLAIM, so it already equals the current
 * attempt number when a handler fails. The contract boundary is therefore:
 *   attempts >= max_attempts  -> dead (exactly max tries, never max+1)
 *   otherwise                 -> queued at now + min(cap, base*2^(attempts-1)) + jitter
 * The exponent uses attempts-1 because attempt 1 failing should wait one base
 * interval, not two. Jitter (0..=500ms, injected here so tests are exact)
 * decorrelates retries after an outage so workers don't hammer in lockstep.
 * Removing the `-1`, the cap, or the boundary check breaks the unit tests
 * below — that is the point of pinning them as pure functions.
 */
pub fn backoff_delay(attempts: i32, cfg: &Config, jitter_ms: u64) -> Duration {
    let exp = (attempts.max(1) - 1).min(16) as u32;
    let scaled = cfg
        .backoff_base
        .checked_mul(1u32 << exp)
        .unwrap_or(cfg.backoff_cap);
    let capped = scaled.min(cfg.backoff_cap);
    capped + Duration::from_millis(jitter_ms.min(cfg.max_jitter_ms))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FailureOutcome {
    Retry { run_at: DateTime<Utc> },
    Dead,
}

pub fn failure_outcome(
    job: &Job,
    cfg: &Config,
    now: DateTime<Utc>,
    jitter_ms: u64,
) -> FailureOutcome {
    if job.attempts >= job.max_attempts {
        FailureOutcome::Dead
    } else {
        let delay = backoff_delay(job.attempts, cfg, jitter_ms);
        let delay_chrono = ChronoDuration::from_std(delay).unwrap_or(ChronoDuration::zero());
        FailureOutcome::Retry {
            run_at: now + delay_chrono,
        }
    }
}

pub fn redact_error(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let truncated: String = cleaned.chars().take(500).collect();
    truncated
}

pub async fn mark_succeeded(pool: &PgPool, job_id: Uuid) -> Result<()> {
    sqlx::query(
        "UPDATE jobs SET status = 'succeeded', completed_at = now(), locked_at = NULL, locked_by = NULL, updated_at = now() WHERE id = $1",
    )
    .bind(job_id)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn mark_dead(pool: &PgPool, job_id: Uuid, error: &str) -> Result<()> {
    sqlx::query(
        "UPDATE jobs SET status = 'dead', completed_at = now(), locked_at = NULL, locked_by = NULL, last_error = $2, updated_at = now() WHERE id = $1",
    )
    .bind(job_id)
    .bind(redact_error(error))
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn apply_failure(
    pool: &PgPool,
    job: &Job,
    cfg: &Config,
    error: &str,
    jitter_ms: u64,
) -> Result<JobStatus> {
    match failure_outcome(job, cfg, Utc::now(), jitter_ms) {
        FailureOutcome::Dead => {
            mark_dead(pool, job.id, error).await?;
            Ok(JobStatus::Dead)
        }
        FailureOutcome::Retry { run_at } => {
            sqlx::query(
                "UPDATE jobs SET status = 'queued', run_at = $2, locked_at = NULL, locked_by = NULL, last_error = $3, updated_at = now() WHERE id = $1",
            )
            .bind(job.id)
            .bind(run_at)
            .bind(redact_error(error))
            .execute(pool)
            .await?;
            Ok(JobStatus::Queued)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::JobStatus;
    use chrono::TimeZone;

    fn cfg() -> Config {
        Config {
            port: 4100,
            host: "127.0.0.1".into(),
            database_url: "postgres://x".into(),
            admin_internal_token: "tok".into(),
            log_level: "info".into(),
            visibility_timeout: Duration::from_secs(120),
            poll_interval: Duration::from_millis(500),
            workers: 5,
            backoff_base: Duration::from_secs(1),
            backoff_cap: Duration::from_secs(60),
            max_jitter_ms: 500,
            drain_timeout: Duration::from_secs(30),
            job_retention_days: 30,
            smtp_host: "localhost".into(),
            smtp_port: 1025,
            smtp_from: "devpulse@localhost".into(),
            readyz_checks: vec!["postgres".to_string()],
        }
    }

    fn job(attempts: i32, max_attempts: i32) -> Job {
        let now = Utc.timestamp_opt(1_700_000_000, 0).unwrap();
        Job {
            id: Uuid::nil(),
            job_type: "notify_user".into(),
            payload: serde_json::json!({}),
            status: JobStatus::Running,
            attempts,
            max_attempts,
            run_at: now,
            locked_at: Some(now),
            locked_by: Some("w".into()),
            last_error: None,
            dedupe_key: None,
            completed_at: None,
            created_at: now,
            updated_at: now,
        }
    }

    #[test]
    fn backoff_grows_exponentially_and_caps() {
        let c = cfg();
        assert_eq!(backoff_delay(1, &c, 0), Duration::from_secs(1));
        assert_eq!(backoff_delay(2, &c, 0), Duration::from_secs(2));
        assert_eq!(backoff_delay(3, &c, 0), Duration::from_secs(4));
        assert_eq!(backoff_delay(10, &c, 0), Duration::from_secs(60)); // capped
        assert_eq!(backoff_delay(1, &c, 250), Duration::from_millis(1250));
        assert_eq!(backoff_delay(1, &c, 999_999), Duration::from_millis(1500)); // jitter clamped
    }

    #[test]
    fn failure_boundary_is_exactly_max_attempts() {
        let c = cfg();
        let now = Utc.timestamp_opt(1_700_000_000, 0).unwrap();
        // attempts == max-1 (last retry available) -> queued in the future
        match failure_outcome(&job(4, 5), &c, now, 0) {
            FailureOutcome::Retry { run_at } => {
                assert_eq!(run_at, now + ChronoDuration::seconds(8))
            }
            FailureOutcome::Dead => panic!("attempt 4 of 5 must retry"),
        }
        // attempts == max -> dead (no 6th try)
        assert_eq!(
            failure_outcome(&job(5, 5), &c, now, 0),
            FailureOutcome::Dead
        );
        assert_eq!(
            failure_outcome(&job(9, 5), &c, now, 0),
            FailureOutcome::Dead
        );
    }

    #[test]
    fn errors_are_redacted_and_truncated() {
        let out = redact_error(&"x".repeat(600));
        assert_eq!(out.chars().count(), 500);
        assert!(!redact_error("a\nb\rc").contains(['\n', '\r']));
    }
}
