use anyhow::Result;
use job_queue::{api, app, config, db, worker};
use std::sync::Arc;
use tokio::sync::watch;
use tracing::info;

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

    // Lazy pool: /healthz stays up when Postgres is down; /readyz reports it.
    let pool = db::pool_options().connect_lazy(&cfg.database_url)?;
    let pool_for_probe = pool.clone();
    let probe: app::Probe = Arc::new(move || {
        let pool = pool_for_probe.clone();
        Box::pin(async move { db::ping(&pool).await })
    });

    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    tokio::spawn(async move {
        shutdown_signal().await;
        let _ = shutdown_tx.send(true);
    });

    let worker_cfg = cfg.clone();
    let worker_pool = pool.clone();
    let worker_handle = tokio::spawn(worker::run(
        worker_pool,
        worker_cfg.clone(),
        shutdown_rx.clone(),
    ));

    let api_state = api::ApiState {
        pool: pool.clone(),
        admin_token: cfg.admin_internal_token.clone(),
    };
    let router = app::router(probe, cfg.readyz_checks.clone()).merge(api::router(api_state));

    let listener = tokio::net::TcpListener::bind((cfg.host.as_str(), cfg.port)).await?;
    info!(service = "job-queue", port = cfg.port, "listening");
    let mut rx = shutdown_rx.clone();
    let serve_result = axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            let _ = rx.wait_for(|v| *v).await;
        })
        .await;

    // Drain: workers stop claiming, finish in-flight jobs, then exit.
    match tokio::time::timeout(worker_cfg.drain_timeout, worker_handle).await {
        Ok(joined) => {
            if let Err(err) = joined {
                tracing::error!("worker task failed: {err}");
            }
        }
        Err(_) => {
            tracing::error!("worker drain timed out; exiting anyway");
        }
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
        _ = ctrl_c => info!(service = "job-queue", signal = "SIGINT", "shutting down"),
        _ = terminate => info!(service = "job-queue", signal = "SIGTERM", "shutting down"),
    }
}
