pub mod jobs;
pub mod stats;

use axum::{
    extract::{Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Router,
};
use sqlx::PgPool;
use subtle::ConstantTimeEq;

#[derive(Clone)]
pub struct ApiState {
    pub pool: PgPool,
    pub admin_token: String,
}

fn token_matches(provided: Option<&str>, expected: &str) -> bool {
    match provided {
        Some(value) => {
            let a = value.as_bytes();
            let b = expected.as_bytes();
            a.len() == b.len() && bool::from(a.ct_eq(b))
        }
        None => false,
    }
}

async fn require_admin(State(state): State<ApiState>, req: Request, next: Next) -> Response {
    let provided = req
        .headers()
        .get("x-internal-token")
        .and_then(|v| v.to_str().ok());
    if token_matches(provided, &state.admin_token) {
        next.run(req).await
    } else {
        jobs::err(
            StatusCode::UNAUTHORIZED,
            "UNAUTHORIZED",
            "Invalid internal token",
        )
        .into_response()
    }
}

pub fn router(state: ApiState) -> Router {
    Router::new()
        .route("/jobs", get(jobs::list_jobs))
        .route("/jobs/{id}", get(jobs::get_job))
        .route("/jobs/{id}/retry", post(jobs::retry_job))
        .route("/stats", get(stats::get_stats))
        .layer(middleware::from_fn_with_state(state.clone(), require_admin))
        .with_state(state)
}
