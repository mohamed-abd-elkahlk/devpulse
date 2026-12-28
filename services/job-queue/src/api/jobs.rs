use super::ApiState;
use crate::db::{Job, JobStatus};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Serialize)]
pub struct JobView {
    pub id: Uuid,
    #[serde(rename = "type")]
    pub job_type: String,
    pub payload: Value,
    pub status: String,
    pub attempts: i32,
    pub max_attempts: i32,
    pub run_at: DateTime<Utc>,
    pub locked_at: Option<DateTime<Utc>>,
    pub locked_by: Option<String>,
    pub last_error: Option<String>,
    pub dedupe_key: Option<String>,
    pub completed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl From<&Job> for JobView {
    fn from(j: &Job) -> Self {
        Self {
            id: j.id,
            job_type: j.job_type.clone(),
            payload: j.payload.clone(),
            status: j.status.as_str().to_string(),
            attempts: j.attempts,
            max_attempts: j.max_attempts,
            run_at: j.run_at,
            locked_at: j.locked_at,
            locked_by: j.locked_by.clone(),
            last_error: j.last_error.clone(),
            dedupe_key: j.dedupe_key.clone(),
            completed_at: j.completed_at,
            created_at: j.created_at,
            updated_at: j.updated_at,
        }
    }
}

pub fn err(status: StatusCode, code: &str, message: &str) -> Response {
    (
        status,
        Json(json!({ "error": { "code": code, "message": message } })),
    )
        .into_response()
}

#[derive(Serialize, Deserialize)]
struct Cursor {
    #[serde(rename = "createdAt")]
    created_at: String,
    id: String,
}

fn encode_cursor(job: &Job) -> String {
    let cursor = Cursor {
        created_at: job.created_at.to_rfc3339(),
        id: job.id.to_string(),
    };
    URL_SAFE_NO_PAD.encode(serde_json::to_string(&cursor).unwrap_or_default())
}

fn decode_cursor(raw: &str) -> Option<(DateTime<Utc>, Uuid)> {
    let bytes = URL_SAFE_NO_PAD.decode(raw).ok()?;
    let cursor: Cursor = serde_json::from_slice(&bytes).ok()?;
    Some((
        DateTime::parse_from_rfc3339(&cursor.created_at)
            .ok()?
            .with_timezone(&Utc),
        Uuid::parse_str(&cursor.id).ok()?,
    ))
}

pub async fn list_jobs(
    State(state): State<ApiState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let limit_raw = params.get("limit").map(|s| s.as_str()).unwrap_or("25");
    let limit: i64 = match limit_raw.parse() {
        Ok(v) if (1..=100).contains(&v) => v,
        _ => {
            return err(
                StatusCode::BAD_REQUEST,
                "VALIDATION_ERROR",
                "limit must be between 1 and 100",
            )
        }
    };
    let status_filter = params.get("status").and_then(|s| JobStatus::parse(s));
    if params.contains_key("status") && status_filter.is_none() {
        return err(
            StatusCode::BAD_REQUEST,
            "VALIDATION_ERROR",
            "invalid status filter",
        );
    }
    let cursor = match params.get("cursor") {
        Some(raw) => match decode_cursor(raw) {
            Some(c) => Some(c),
            None => {
                return err(
                    StatusCode::BAD_REQUEST,
                    "VALIDATION_ERROR",
                    "Invalid cursor",
                )
            }
        },
        None => None,
    };

    let mut builder = QueryBuilder::<Postgres>::new("SELECT * FROM jobs WHERE 1 = 1");
    if let Some(status) = status_filter {
        builder.push(" AND status = ");
        builder.push_bind(status); // bind the enum itself: text would not cast to job_status
    }
    if let Some(job_type) = params.get("type") {
        builder.push(" AND type = ");
        builder.push_bind(job_type.clone());
    }
    if let Some((created_at, id)) = cursor {
        builder.push(" AND (created_at, id) < (");
        builder.push_bind(created_at);
        builder.push(", ");
        builder.push_bind(id);
        builder.push(")");
    }
    builder.push(" ORDER BY created_at DESC, id DESC LIMIT ");
    builder.push_bind(limit + 1);

    let rows: Vec<Job> = match builder.build_query_as().fetch_all(&state.pool).await {
        Ok(rows) => rows,
        Err(e) => {
            tracing::error!("list jobs failed: {e}");
            return err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL",
                "Internal server error",
            );
        }
    };
    let next_cursor = if rows.len() > limit as usize {
        rows.get(limit as usize - 1).map(encode_cursor)
    } else {
        None
    };
    let items: Vec<JobView> = rows
        .iter()
        .take(limit as usize)
        .map(JobView::from)
        .collect();
    Json(json!({ "items": items, "nextCursor": next_cursor })).into_response()
}

pub async fn get_job(State(state): State<ApiState>, Path(id): Path<String>) -> Response {
    let Ok(id) = Uuid::parse_str(&id) else {
        return err(StatusCode::NOT_FOUND, "NOT_FOUND", "Job not found");
    };
    match sqlx::query_as::<_, Job>("SELECT * FROM jobs WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.pool)
        .await
    {
        Ok(Some(job)) => Json(JobView::from(&job)).into_response(),
        Ok(None) => err(StatusCode::NOT_FOUND, "NOT_FOUND", "Job not found"),
        Err(e) => {
            tracing::error!("get job failed: {e}");
            err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL",
                "Internal server error",
            )
        }
    }
}

pub async fn retry_job(State(state): State<ApiState>, Path(id): Path<String>) -> Response {
    let Ok(id) = Uuid::parse_str(&id) else {
        return err(StatusCode::NOT_FOUND, "NOT_FOUND", "Job not found");
    };
    let updated = sqlx::query(
        "UPDATE jobs SET status = 'queued', attempts = 0, locked_at = NULL, locked_by = NULL, \
         run_at = now(), completed_at = NULL, updated_at = now() \
         WHERE id = $1 AND status = 'dead'",
    )
    .bind(id)
    .execute(&state.pool)
    .await;
    match updated {
        Ok(result) if result.rows_affected() == 1 => {
            match sqlx::query_as::<_, Job>("SELECT * FROM jobs WHERE id = $1")
                .bind(id)
                .fetch_one(&state.pool)
                .await
            {
                Ok(job) => Json(JobView::from(&job)).into_response(),
                Err(_) => err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "INTERNAL",
                    "Internal server error",
                ),
            }
        }
        Ok(_) => {
            // Distinguish missing (404) from not-dead (409).
            match sqlx::query_as::<_, Job>("SELECT * FROM jobs WHERE id = $1")
                .bind(id)
                .fetch_optional(&state.pool)
                .await
            {
                Ok(Some(_)) => err(
                    StatusCode::CONFLICT,
                    "CONFLICT",
                    "Only dead jobs can be retried",
                ),
                Ok(None) => err(StatusCode::NOT_FOUND, "NOT_FOUND", "Job not found"),
                Err(_) => err(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "INTERNAL",
                    "Internal server error",
                ),
            }
        }
        Err(e) => {
            tracing::error!("retry job failed: {e}");
            err(
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL",
                "Internal server error",
            )
        }
    }
}
