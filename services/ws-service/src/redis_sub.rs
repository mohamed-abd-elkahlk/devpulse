use crate::hub::Hub;
use anyhow::Result;
use futures_util::StreamExt;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;
use tracing::{error, info};

const CHANNEL: &str = "devpulse.events";

/**
 * Why this works (resync): Redis pub/sub has no replay — events published
 * during an outage are gone. So after every RE-subscribe (not the first),
 * the hub broadcasts {type:"resync"} and clients refetch, which is the
 * correctness mechanism. The first subscribe doesn't resync: there are no
 * long-lived clients to heal yet, and connecting clients refetch on load.
 */
pub async fn run(
    client: redis::Client,
    hub: Arc<Hub>,
    mut shutdown: watch::Receiver<bool>,
) -> Result<()> {
    let mut ever_subscribed = false;
    let mut backoff = Duration::from_millis(250);

    'outer: loop {
        if *shutdown.borrow() {
            break;
        }
        let mut pubsub = match client.get_async_pubsub().await {
            Ok(p) => p,
            Err(err) => {
                error!("redis pubsub connect failed: {err}");
                tokio::time::sleep(backoff).await;
                backoff = (backoff * 2).min(Duration::from_secs(5));
                continue;
            }
        };
        if let Err(err) = pubsub.subscribe(CHANNEL).await {
            error!("redis subscribe failed: {err}");
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(5));
            continue;
        }
        info!(resync = ever_subscribed, "redis subscribed");
        if ever_subscribed {
            hub.broadcast_resync();
        }
        ever_subscribed = true;
        backoff = Duration::from_millis(250);

        let mut stream = pubsub.into_on_message();
        loop {
            tokio::select! {
                _ = shutdown.changed() => break 'outer,
                msg = stream.next() => {
                    match msg {
                        Some(message) => {
                            let payload: Result<String, redis::RedisError> = message.get_payload();
                            let Ok(payload) = payload else { continue };
                            let Ok(value) = serde_json::from_str::<serde_json::Value>(&payload) else {
                                continue;
                            };
                            let Some(project_id) = value.get("projectId").and_then(|v| v.as_str()) else {
                                continue;
                            };
                            let event_type = value.get("type").and_then(|v| v.as_str()).unwrap_or("unknown");
                            let request_id = value.get("requestId").and_then(|v| v.as_str()).unwrap_or("");
                            info!(
                                project_id = %project_id,
                                event_type = %event_type,
                                request_id = %request_id,
                                "relaying domain event"
                            );
                            let outbound = serde_json::json!({ "type": "event", "event": value }).to_string();
                            hub.broadcast(project_id, &outbound);
                        }
                        None => break, // stream ended: reconnect via outer loop
                    }
                }
            }
        }
        if *shutdown.borrow() {
            break;
        }
        tokio::time::sleep(backoff).await;
        backoff = (backoff * 2).min(Duration::from_secs(5));
    }
    Ok(())
}
