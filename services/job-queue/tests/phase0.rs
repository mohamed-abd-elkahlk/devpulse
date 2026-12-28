use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use job_queue::{app::router, config::load_with};
use std::collections::HashMap;
use tower::ServiceExt;

fn env(pairs: &[(&str, &str)]) -> HashMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

#[test]
fn config_names_every_missing_required_variable() {
    let err = load_with(|_| None).unwrap_err().to_string();
    assert!(err.contains("DATABASE_URL"), "got: {err}");
    assert!(err.contains("ADMIN_INTERNAL_TOKEN"), "got: {err}");
}

#[test]
fn config_defaults_port_4100_and_loopback() {
    let vars = env(&[
        ("DATABASE_URL", "postgres://localhost:5432/devpulse"),
        ("ADMIN_INTERNAL_TOKEN", "tok"),
    ]);
    let config = load_with(|k| vars.get(k).cloned()).unwrap();
    assert_eq!(config.port, 4100);
    assert_eq!(config.host, "127.0.0.1");
}

fn probe_of(value: bool) -> job_queue::app::Probe {
    std::sync::Arc::new(move || Box::pin(async move { value }))
}

#[tokio::test]
async fn healthz_ok_even_when_dependency_down() {
    let app = router(probe_of(false), vec!["postgres".to_string()]);
    let res = app
        .oneshot(
            Request::builder()
                .uri("/healthz")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    let app = router(probe_of(false), vec!["postgres".to_string()]);
    let res = app
        .oneshot(
            Request::builder()
                .uri("/readyz")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn readyz_ok_when_dependency_up() {
    let app = router(probe_of(true), vec!["postgres".to_string()]);
    let res = app
        .oneshot(
            Request::builder()
                .uri("/readyz")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
}
