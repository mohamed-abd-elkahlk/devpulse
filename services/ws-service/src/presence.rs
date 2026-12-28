use anyhow::{Context, Result};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/**
 * Presence reporting to core-api (CONTRACTS §1/§4):
 * ws-service is the only process that sees socket lifecycle, so on a user's
 * FIRST connection in this process it reports online, and on their LAST
 * close it reports offline (core-api clears lastSeenAt, so REST reads
 * offline immediately instead of after the 90s freshness decay). Reports
 * are best-effort: hand-rolled HTTP/1.1 like the membership checker (no TLS
 * client dependency; core-api is a localhost/service-mesh hop), failures are
 * swallowed — the web heartbeat to core-api is the backstop, and room
 * presence frames are the live path either way.
 */
pub type PresenceFuture = Pin<Box<dyn Future<Output = ()> + Send>>;
/// (user_id, online, request_id) — forwarded as `x-request-id` when present.
pub type PresenceReporter =
    Arc<dyn Fn(String, bool, Option<String>) -> PresenceFuture + Send + Sync>;

pub struct HttpPresenceReporter {
    pub core_api_url: String,
    pub token: String,
    pub timeout: Duration,
}

fn build_request(
    host: &str,
    port: u16,
    token: &str,
    user_id: &str,
    online: bool,
    request_id: Option<&str>,
) -> String {
    let body = serde_json::json!({ "userId": user_id, "online": online }).to_string();
    let request_id_header = match request_id {
        Some(id) if !id.is_empty() => format!("x-request-id: {id}\r\n"),
        _ => String::new(),
    };
    format!(
        "POST /internal/v1/presence HTTP/1.1\r\nHost: {host}:{port}\r\nx-internal-token: {token}\r\n{request_id_header}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

impl HttpPresenceReporter {
    pub fn new(core_api_url: String, token: String) -> Self {
        Self {
            core_api_url,
            token,
            timeout: Duration::from_secs(2),
        }
    }

    pub fn reporter(self: Arc<Self>) -> PresenceReporter {
        Arc::new(
            move |user_id: String, online: bool, request_id: Option<String>| {
                let reporter = self.clone();
                Box::pin(async move {
                    let _ = reporter
                        .report(&user_id, online, request_id.as_deref())
                        .await;
                })
            },
        )
    }

    async fn report(&self, user_id: &str, online: bool, request_id: Option<&str>) -> Result<()> {
        let (host, port) = crate::membership::parse_authority(&self.core_api_url)?;
        let exchange = async {
            let mut stream = tokio::net::TcpStream::connect((host.as_str(), port)).await?;
            let request = build_request(&host, port, &self.token, user_id, online, request_id);
            stream.write_all(request.as_bytes()).await?;
            let mut buf = [0u8; 512];
            let _ = stream.read(&mut buf).await?;
            Ok::<(), anyhow::Error>(())
        };
        match tokio::time::timeout(self.timeout, exchange).await {
            Ok(result) => result.context("presence report failed"),
            Err(_) => Ok(()), // best-effort: timeout is not an error path
        }
    }
}

/** No-op reporter for tests (presence REST state is core-api's concern). */
pub fn noop_reporter() -> PresenceReporter {
    Arc::new(|_user_id: String, _online: bool, _request_id: Option<String>| Box::pin(async {}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_carries_internal_route_token_and_json_body() {
        let req = build_request("localhost", 4000, "tok", "user-1", true, None);
        assert!(req.starts_with("POST /internal/v1/presence HTTP/1.1\r\n"));
        assert!(req.contains("x-internal-token: tok\r\n"));
        let body = req.split("\r\n\r\n").nth(1).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(body).unwrap();
        assert_eq!(parsed["userId"], "user-1");
        assert_eq!(parsed["online"], true);
        assert!(req.contains(&format!("Content-Length: {}\r\n", body.len())));
    }
}
