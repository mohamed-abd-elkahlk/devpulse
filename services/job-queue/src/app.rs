use axum::{extract::State, http::StatusCode, routing::get, Json, Router};
use serde_json::{json, Value};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

pub type Probe = Arc<dyn Fn() -> Pin<Box<dyn Future<Output = bool> + Send>> + Send + Sync>;

pub fn router(probe: Probe, readyz_checks: Vec<String>) -> Router {
    Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .with_state((probe, readyz_checks))
}

async fn healthz() -> Json<Value> {
    Json(json!({ "status": "ok" }))
}

async fn readyz(
    State((probe, checks)): State<(Probe, Vec<String>)>,
) -> (StatusCode, Json<Value>) {
    // READYZ_CHECKS env decides which checks gate readiness (default all).
    let mut results = serde_json::Map::new();
    let mut ready = true;
    if checks.iter().any(|c| c == "postgres") {
        let postgres = probe().await;
        ready = ready && postgres;
        results.insert("postgres".to_string(), json!(postgres));
    }
    let status = if ready { "ok" } else { "error" };
    let code = if ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (
        code,
        Json(json!({ "status": status, "checks": results })),
    )
}
