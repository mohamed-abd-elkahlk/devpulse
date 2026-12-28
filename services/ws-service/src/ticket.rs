use anyhow::{Context, Result};
use jsonwebtoken::{decode, DecodingKey, Validation};
use serde::Deserialize;

/**
 * Why this works (learning piece — WS ticket):
 * Browsers cannot set Authorization headers on WebSocket handshakes, so the
 * 15-minute access token must never go in the URL (logs/history leak it).
 * Instead core-api mints a 60s, single-use `ws-ticket` JWT (aud=ws-service):
 * signature+iss+aud+typ+exp are verified here, then the `jti` is consumed
 * atomically in Redis (SET NX EX 60) so a captured URL can be replayed zero
 * times. HS256 is pinned in Validation (alg confusion rejected). Known
 * limitation: shared secret with core-api (documented, CONTRACTS §1).
 */
#[derive(Debug, Deserialize)]
pub struct TicketClaims {
    pub sub: String,
    pub iss: String,
    pub aud: String,
    pub typ: String,
    pub jti: String,
    pub exp: u64,
    /// Correlation id of core-api's ws-ticket POST (optional; older tickets lack it).
    #[serde(rename = "reqId", default)]
    pub req_id: Option<String>,
}

pub fn verify_ticket(token: &str, secret: &str) -> Result<TicketClaims> {
    let mut validation = Validation::new(jsonwebtoken::Algorithm::HS256);
    validation.set_audience(&["ws-service"]);
    validation.set_issuer(&["core-api"]);
    validation.leeway = 0;
    let decoded = decode::<TicketClaims>(
        token,
        &DecodingKey::from_secret(secret.as_bytes()),
        &validation,
    )
    .context("invalid ws ticket")?;
    if decoded.claims.typ != "ws-ticket" {
        anyhow::bail!("invalid ws ticket type");
    }
    Ok(decoded.claims)
}

/// Atomically consume a ticket id. Ok(true) = first use; Ok(false) = replay.
pub async fn consume_jti(manager: &redis::aio::ConnectionManager, jti: &str) -> Result<bool> {
    use redis::AsyncCommands;
    let mut conn = manager.clone();
    let opts = redis::SetOptions::default()
        .conditional_set(redis::ExistenceCheck::NX)
        .get(true)
        .with_expiration(redis::SetExpiry::EX(60));
    // GET returns the PREVIOUS value: None = we just inserted (first use).
    let previous: Option<String> = conn
        .set_options(format!("ws-ticket:{jti}"), 1u8, opts)
        .await
        .context("redis ticket store unavailable")?;
    Ok(previous.is_none())
}
