use crate::db::Job;
use anyhow::Result;
use sqlx::PgPool;

/**
 * Why this works (learning piece — SKIP LOCKED claim):
 * `SELECT ... FOR UPDATE SKIP LOCKED` lets each concurrent worker claim a
 * DIFFERENT row without blocking on rows other workers hold: locked rows are
 * skipped, never waited on. Wrapping it in a single UPDATE makes claim atomic
 * (status flip + attempts increment in the same statement), so two workers can
 * never return the same job. `ORDER BY run_at, created_at, id` is the fairness
 * tie-breaker. Deleting FOR UPDATE SKIP LOCKED (or splitting SELECT+UPDATE)
 * reintroduces double-processing — the concurrent-claim integration test
 * (10 workers, 1 job, exactly 1 winner) breaks immediately if you do.
 */
pub async fn claim_next(pool: &PgPool, worker_id: &str) -> Result<Option<Job>> {
    let job = sqlx::query_as::<_, Job>(
        "UPDATE jobs SET status = 'running', locked_at = now(), locked_by = $1, attempts = attempts + 1, updated_at = now() \
         WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND run_at <= now() \
                     ORDER BY run_at, created_at, id FOR UPDATE SKIP LOCKED LIMIT 1) \
         RETURNING *",
    )
    .bind(worker_id)
    .fetch_optional(pool)
    .await?;
    Ok(job)
}
