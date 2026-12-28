use super::smtp::SmtpClient;
use anyhow::{Context, Result};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct SendEmailPayload {
    pub to: String,
    pub subject: String,
    pub body: String,
}

/// Generic rendered mail (first producer: project invitations). The payload
/// is fully rendered by core-api; this handler only transports it via SMTP.
pub async fn handle(smtp: &SmtpClient, payload: serde_json::Value) -> Result<()> {
    let parsed: SendEmailPayload =
        serde_json::from_value(payload).context("invalid send_email payload")?;
    smtp.send(&parsed.to, &parsed.subject, &parsed.body).await
}
