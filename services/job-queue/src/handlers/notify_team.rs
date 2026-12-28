use super::smtp::SmtpClient;
use anyhow::{Context, Result};
use futures_util::stream::{self, StreamExt};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recipient {
    #[allow(dead_code)]
    pub user_id: String,
    pub email: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyTeamPayload {
    #[allow(dead_code)]
    pub project_id: String,
    #[allow(dead_code)]
    pub issue_id: String,
    #[allow(dead_code)]
    pub external_id: String,
    pub message: String,
    pub recipients: Vec<Recipient>,
}

pub async fn handle(smtp: &SmtpClient, payload: serde_json::Value) -> Result<()> {
    let parsed: NotifyTeamPayload =
        serde_json::from_value(payload).context("invalid notify_team payload")?;
    let subject = "DevPulse: GitHub issue update";
    // Bounded-concurrency fan-out (Step 5): up to 5 SMTP sends in flight so a
    // 100-member team isn't 100 sequential connections. Best effort per
    // recipient: one bad address must not starve the rest. A failure still
    // fails the job (retried whole — at-least-once duplicates to earlier
    // recipients are the documented trade-off).
    let sends: Vec<(String, String)> = parsed
        .recipients
        .iter()
        .map(|recipient| (recipient.email.clone(), parsed.message.clone()))
        .collect();
    let results: Vec<Result<()>> = stream::iter(sends)
        .map(|(email, message)| {
            let smtp = smtp.clone();
            async move { smtp.send(&email, subject, &message).await }
        })
        .buffer_unordered(5)
        .collect()
        .await;
    for result in results {
        result?;
    }
    Ok(())
}
