use anyhow::Result;
use redis::AsyncCommands;
use std::sync::Arc;
use tokio::sync::watch;
use tracing::info;
use ws_service::{app, config, connection, hub, membership, presence, redis_sub};

#[tokio::main]
async fn main() -> Result<()> {
    let cfg = config::load()?;
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| cfg.log_level.clone().into()),
        )
        .init();

    let client = redis::Client::open(cfg.redis_url.as_str())?;
    // ConnectionManager reconnects under the hood; /healthz stays up regardless.
    let manager = redis::aio::ConnectionManager::new(client.clone()).await?;
    let manager_for_probe = manager.clone();
    let probe: app::Probe = Arc::new(move || {
        let mut manager = manager_for_probe.clone();
        Box::pin(async move { manager.ping::<redis::Value>().await.is_ok() })
    });

    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    tokio::spawn(async move {
        shutdown_signal().await;
        let _ = shutdown_tx.send(true);
    });

    let hub = Arc::new(hub::Hub::new());
    let subscriber = tokio::spawn(redis_sub::run(
        client.clone(),
        hub.clone(),
        shutdown_rx.clone(),
    ));

    let checker = Arc::new(membership::HttpMembershipChecker::new(
        cfg.core_api_url.clone(),
        cfg.ws_internal_token.clone(),
    ))
    .checker();
    let presence_reporter = Arc::new(presence::HttpPresenceReporter::new(
        cfg.core_api_url.clone(),
        cfg.ws_internal_token.clone(),
    ))
    .reporter();
    let ws_state = connection::WsState::new(
        hub,
        cfg.jwt_secret.clone(),
        cfg.web_origin.clone(),
        checker,
        presence_reporter,
        manager.clone(),
        shutdown_rx.clone(),
    );
    let router = app::router(probe, cfg.readyz_checks.clone()).merge(connection::router(ws_state));

    let listener = tokio::net::TcpListener::bind((cfg.host.as_str(), cfg.port)).await?;
    info!(service = "ws-service", port = cfg.port, "listening");
    let mut rx = shutdown_rx.clone();
    let serve_result = axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            let _ = rx.wait_for(|v| *v).await;
        })
        .await;

    match tokio::time::timeout(std::time::Duration::from_secs(10), subscriber).await {
        Ok(_) => {}
        Err(_) => tracing::error!("subscriber drain timed out; exiting anyway"),
    }
    serve_result?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("install Ctrl+C handler");
    };
    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("install SIGTERM handler")
            .recv()
            .await;
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => info!(service = "ws-service", signal = "SIGINT", "shutting down"),
        _ = terminate => info!(service = "ws-service", signal = "SIGTERM", "shutting down"),
    }
}
