use super::smtp::SmtpClient;
use anyhow::{Context, Result};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyUserPayload {
    pub user_id: String,
    pub to: String,
    pub project_id: String,
    pub issue_id: String,
    pub issue_number: i64,
    pub issue_title: String,
    pub kind: String,
    #[allow(dead_code)]
    pub actor_id: Option<String>,
}

pub fn render(p: &NotifyUserPayload) -> (String, String) {
    let (subject, verb) = match p.kind.as_str() {
        "assigned" => (
            format!("DevPulse: issue #{} assigned to you", p.issue_number),
            "was assigned to you",
        ),
        "commented" => (
            format!("DevPulse: new comment on issue #{}", p.issue_number),
            "received a new comment",
        ),
        "status_changed" => (
            format!("DevPulse: issue #{} status changed", p.issue_number),
            "changed status",
        ),
        other => (
            format!("DevPulse: issue #{} updated ({other})", p.issue_number),
            "was updated",
        ),
    };
    let body = format!(
        "Issue #{} \"{}\" {verb}.\n\nProject: {}\nIssue: {}\n",
        p.issue_number, p.issue_title, p.project_id, p.issue_id
    );
    (subject, body)
}

pub async fn handle(smtp: &SmtpClient, payload: serde_json::Value) -> Result<()> {
    let parsed: NotifyUserPayload =
        serde_json::from_value(payload).context("invalid notify_user payload")?;
    let (subject, body) = render(&parsed);
    smtp.send(&parsed.to, &subject, &body).await
}
