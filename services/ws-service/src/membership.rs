use anyhow::{Context, Result};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/**
 * Why this works (membership check):
 * Every subscribe re-checks core-api (no cache in v1 — subscribe is rare, so
 * the round-trip is cheap, and there is no post-removal grace window beyond
 * the documented mid-session limitation). The result is tri-state because the
 * failure modes differ: 404 = definitively not a member (FORBIDDEN), anything
 * else (timeout, 5xx, connection refused) = UNAVAILABLE and we fail CLOSED —
 * admitting on core-api outage would turn an API incident into an auth bypass.
 * The HTTP exchange is hand-rolled (status-line only) to avoid a TLS client
 * dependency for a localhost dev call; a production deployment would
 * terminate this behind the service mesh / use reqwest with rustls.
 */
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemberCheck {
    Member,
    NotMember,
    Unavailable,
}

pub type MembershipFuture = Pin<Box<dyn Future<Output = MemberCheck> + Send>>;
/// (project_id, user_id, request_id) — the request id is forwarded to
/// core-api as `x-request-id` so one subscribe traces across services.
pub type MembershipChecker =
    Arc<dyn Fn(String, String, Option<String>) -> MembershipFuture + Send + Sync>;

pub struct HttpMembershipChecker {
    pub core_api_url: String,
    pub token: String,
    pub timeout: Duration,
}

pub(crate) fn parse_authority(core_api_url: &str) -> Result<(String, u16)> {
    let rest = core_api_url
        .strip_prefix("http://")
        .or_else(|| core_api_url.strip_prefix("https://"))
        .context("CORE_API_URL must start with http:// or https://")?;
    let authority = rest.split('/').next().unwrap_or(rest);
    match authority.rsplit_once(':') {
        Some((host, port)) => Ok((
            host.to_string(),
            port.parse().context("bad CORE_API_URL port")?,
        )),
        None => Ok((authority.to_string(), 80)),
    }
}

impl HttpMembershipChecker {
    pub fn new(core_api_url: String, token: String) -> Self {
        Self {
            core_api_url,
            token,
            timeout: Duration::from_secs(2),
        }
    }

    pub fn checker(self: Arc<Self>) -> MembershipChecker {
        Arc::new(
            move |project_id: String, user_id: String, request_id: Option<String>| {
                let checker = self.clone();
                Box::pin(async move {
                    checker
                        .check(&project_id, &user_id, request_id.as_deref())
                        .await
                })
            },
        )
    }

    pub async fn check(
        &self,
        project_id: &str,
        user_id: &str,
        request_id: Option<&str>,
    ) -> MemberCheck {
        match self.check_inner(project_id, user_id, request_id).await {
            Ok(MemberCheck::Member) => MemberCheck::Member,
            Ok(MemberCheck::NotMember) => MemberCheck::NotMember,
            Ok(MemberCheck::Unavailable) => MemberCheck::Unavailable,
            Err(_) => MemberCheck::Unavailable,
        }
    }

    async fn check_inner(
        &self,
        project_id: &str,
        user_id: &str,
        request_id: Option<&str>,
    ) -> Result<MemberCheck> {
        let (host, port) = parse_authority(&self.core_api_url)?;
        let exchange = async {
            let mut stream = tokio::net::TcpStream::connect((host.as_str(), port)).await?;
            let path = format!("/internal/v1/projects/{project_id}/members/{user_id}");
            let request_id_header = match request_id {
                Some(id) if !id.is_empty() => format!("x-request-id: {id}\r\n"),
                _ => String::new(),
            };
            let request = format!(
                "GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nx-internal-token: {}\r\n{request_id_header}Connection: close\r\n\r\n",
                self.token
            );
            stream.write_all(request.as_bytes()).await?;
            let mut buf = [0u8; 512];
            let n = stream.read(&mut buf).await?;
            let text = String::from_utf8_lossy(&buf[..n]);
            let status: u16 = text
                .split_whitespace()
                .nth(1)
                .and_then(|s| s.parse().ok())
                .context("bad HTTP response")?;
            Ok(match status {
                200 => MemberCheck::Member,
                404 => MemberCheck::NotMember,
                _ => MemberCheck::Unavailable,
            })
        };
        match tokio::time::timeout(self.timeout, exchange).await {
            Ok(result) => result,
            Err(_) => Ok(MemberCheck::Unavailable),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_authority_with_and_without_port() {
        assert_eq!(
            parse_authority("http://localhost:4000").unwrap(),
            ("localhost".into(), 4000)
        );
        assert_eq!(
            parse_authority("http://core-api").unwrap(),
            ("core-api".into(), 80)
        );
        assert!(parse_authority("ftp://x").is_err());
    }
}
