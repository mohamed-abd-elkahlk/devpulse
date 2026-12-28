use crate::config::Config;
use anyhow::Result;
use chrono::Utc;
use sqlx::PgPool;

/**
 * Why this works (learning piece — stale-job reaper):
 * A worker that dies mid-job leaves its row `running` forever without this
 * sweep. Jobs still running past the visibility timeout are returned to
 * `queued` (or `dead` when attempts are exhausted) and their locks cleared.
 * Crucially the reaper does NOT increment attempts — the claim already counted
 * this try, and double-counting would dead-letter crash-recovered jobs early.
 * The concurrent/crash tests pin both halves of that statement.
 */
pub async fn reap_stale(pool: &PgPool, cfg: &Config) -> Result<u64> {
    let cutoff =
        Utc::now() - chrono::Duration::from_std(cfg.visibility_timeout).unwrap_or_default();
    let result = sqlx::query(
        "UPDATE jobs SET \
           status = (CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END)::job_status, \
           completed_at = (CASE WHEN attempts >= max_attempts THEN now() ELSE completed_at END), \
           run_at = (CASE WHEN attempts >= max_attempts THEN run_at ELSE now() END), \
           locked_at = NULL, locked_by = NULL, updated_at = now() \
         WHERE status = 'running' AND locked_at IS NOT NULL AND locked_at < $1",
    )
    .bind(cutoff)
    .execute(pool)
    .await?;
    Ok(result.rows_affected())
}

/**
 * Retention sweep (Step 5): terminal jobs accumulate forever otherwise —
 * the claim query's partial index only covers `queued`, but the table (and
 * the admin list) still grows. Deletes succeeded/dead rows completed longer
 * ago than the retention window. Queued/running rows are never touched.
 */
pub async fn cleanup_old_jobs(pool: &PgPool, cfg: &Config) -> Result<u64> {
    let cutoff = Utc::now() - chrono::Duration::days(cfg.job_retention_days as i64);
    let result = sqlx::query(
        "DELETE FROM jobs WHERE status IN ('succeeded', 'dead') AND completed_at IS NOT NULL AND completed_at < $1",
    )
    .bind(cutoff)
    .execute(pool)
    .await?;
    Ok(result.rows_affected())
}
