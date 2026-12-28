use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use std::collections::HashMap;
use tower::ServiceExt;
use ws_service::{app::router, config::load_with};

fn env(pairs: &[(&str, &str)]) -> HashMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

fn probe_of(value: bool) -> ws_service::app::Probe {
    std::sync::Arc::new(move || Box::pin(async move { value }))
}

#[test]
fn config_names_every_missing_required_variable() {
    let err = load_with(|_| None).unwrap_err().to_string();
    assert!(err.contains("REDIS_URL"), "got: {err}");
    assert!(err.contains("JWT_SECRET"), "got: {err}");
    assert!(err.contains("WS_INTERNAL_TOKEN"), "got: {err}");
}

#[test]
fn config_defaults_port_4200_and_loopback() {
    let vars = env(&[
        ("REDIS_URL", "redis://localhost:6379"),
        ("JWT_SECRET", "secret"),
        ("WS_INTERNAL_TOKEN", "tok"),
    ]);
    let config = load_with(|k| vars.get(k).cloned()).unwrap();
    assert_eq!(config.port, 4200);
    assert_eq!(config.host, "127.0.0.1");
    assert_eq!(config.core_api_url, "http://localhost:4000");
}

#[tokio::test]
async fn healthz_ok_even_when_redis_down() {
    let app = router(probe_of(false), vec!["redis".to_string()]);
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

    let app = router(probe_of(false), vec!["redis".to_string()]);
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
async fn readyz_ok_when_redis_up() {
    let app = router(probe_of(true), vec!["redis".to_string()]);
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
