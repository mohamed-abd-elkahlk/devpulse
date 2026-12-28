use anyhow::{bail, Context, Result};
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct Config {
    pub port: u16,
    pub host: String,
    pub database_url: String,
    pub admin_internal_token: String,
    pub log_level: String,
    // Worker constants (CONTRACTS §3 defaults; env-overridable).
    pub visibility_timeout: Duration,
    pub poll_interval: Duration,
    pub workers: usize,
    pub backoff_base: Duration,
    pub backoff_cap: Duration,
    pub max_jitter_ms: u64,
    pub drain_timeout: Duration,
    pub job_retention_days: u32,
    // SMTP (Mailpit in dev).
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_from: String,
    /// Which dependency checks gate /readyz (READYZ_CHECKS env; default all).
    pub readyz_checks: Vec<String>,
}

/** Parse READYZ_CHECKS: comma list from `allowed`, or `none`; unset/empty = all. Invalid tokens fail fast. */
pub fn parse_readyz_checks(raw: Option<String>, allowed: &[&str]) -> Result<Vec<String>> {
    let Some(raw) = raw else {
        return Ok(allowed.iter().map(|s| s.to_string()).collect());
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(allowed.iter().map(|s| s.to_string()).collect());
    }
    let tokens: Vec<String> = trimmed
        .split(',')
        .map(|t| t.trim().to_lowercase())
        .filter(|t| !t.is_empty())
        .collect();
    if tokens.len() == 1 && tokens[0] == "none" {
        return Ok(Vec::new());
    }
    for token in &tokens {
        if !allowed.contains(&token.as_str()) {
            bail!(
                "Invalid READYZ_CHECKS value(s): {token} (allowed: {}, none)",
                allowed.join(", ")
            );
        }
    }
    let mut out: Vec<String> = Vec::new();
    for token in tokens {
        if !out.contains(&token) {
            out.push(token);
        }
    }
    Ok(out)
}

fn is_placeholder_secret(value: &str) -> bool {
    value.len() < 16 || value.to_lowercase().contains("change-me")
}

const REQUIRED: [&str; 2] = ["DATABASE_URL", "ADMIN_INTERNAL_TOKEN"];

pub fn load() -> Result<Config> {
    load_with(|key| std::env::var(key).ok())
}

fn parse<T: std::str::FromStr>(
    get: &dyn Fn(&str) -> Option<String>,
    name: &str,
    default: T,
) -> Result<T>
where
    T::Err: std::error::Error + Send + Sync + 'static,
{
    match get(name) {
        Some(raw) if !raw.trim().is_empty() => raw
            .trim()
            .parse::<T>()
            .with_context(|| format!("Invalid {name}: {raw}")),
        _ => Ok(default),
    }
}

pub fn load_with<F: Fn(&str) -> Option<String>>(get: F) -> Result<Config> {
    let missing: Vec<&str> = REQUIRED
        .iter()
        .copied()
        .filter(|name| get(name).map(|v| v.trim().is_empty()).unwrap_or(true))
        .collect();
    if !missing.is_empty() {
        bail!(
            "Missing required environment variables: {}",
            missing.join(", ")
        );
    }
    let port_raw = get("JOBQUEUE_PORT")
        .or_else(|| get("PORT"))
        .unwrap_or_else(|| "4100".to_string());
    let port: u16 = port_raw
        .trim()
        .parse()
        .with_context(|| format!("Invalid JOBQUEUE_PORT: {port_raw}"))?;
    let readyz_checks = parse_readyz_checks(get("READYZ_CHECKS"), &["postgres"])?;
    if get("NODE_ENV").as_deref() == Some("production") {
        let token = get("ADMIN_INTERNAL_TOKEN").unwrap_or_default();
        if is_placeholder_secret(&token) {
            bail!("ADMIN_INTERNAL_TOKEN is a placeholder or too short for production (use openssl rand -hex 32)");
        }
        let database_url = get("DATABASE_URL").unwrap_or_default();
        let lower = database_url.to_lowercase();
        if lower.contains(":devpulse@") || lower.contains("change-me") {
            bail!("DATABASE_URL still contains a placeholder password for production");
        }
    }
    let g = &get;
    Ok(Config {
        port,
        host: get("HOST").unwrap_or_else(|| "127.0.0.1".to_string()),
        database_url: get("DATABASE_URL").unwrap_or_default(),
        admin_internal_token: get("ADMIN_INTERNAL_TOKEN").unwrap_or_default(),
        log_level: get("LOG_LEVEL").unwrap_or_else(|| "info".to_string()),
        visibility_timeout: Duration::from_secs(parse(g, "JOB_VISIBILITY_TIMEOUT_SECS", 120)?),
        poll_interval: Duration::from_millis(parse(g, "JOB_POLL_INTERVAL_MS", 500)?),
        workers: parse(g, "JOB_WORKERS", 5usize)?,
        backoff_base: Duration::from_secs(parse(g, "JOB_BACKOFF_BASE_SECS", 1)?),
        backoff_cap: Duration::from_secs(parse(g, "JOB_BACKOFF_CAP_SECS", 60)?),
        max_jitter_ms: 500,
        drain_timeout: Duration::from_secs(30),
        job_retention_days: parse(g, "JOB_RETENTION_DAYS", 30u32)?,
        smtp_host: get("SMTP_HOST").unwrap_or_else(|| "localhost".to_string()),
        smtp_port: parse(g, "SMTP_PORT", 1025u16)?,
        smtp_from: get("SMTP_FROM").unwrap_or_else(|| "devpulse@localhost".to_string()),
        readyz_checks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn load_with_env(pairs: &[(&str, &str)]) -> Result<Config> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        load_with(|key| map.get(key).cloned())
    }

    #[test]
    fn readyz_checks_defaults_none_and_invalid() {
        let base: [(&str, &str); 2] = [
            (
                "DATABASE_URL",
                "postgres://devpulse:x@localhost:5432/devpulse",
            ),
            ("ADMIN_INTERNAL_TOKEN", "test-admin-token-123456"),
        ];
        assert_eq!(
            load_with_env(&base).unwrap().readyz_checks,
            vec!["postgres".to_string()]
        );
        let mut with_none = base.to_vec();
        with_none.push(("READYZ_CHECKS", "none"));
        assert!(load_with_env(&with_none).unwrap().readyz_checks.is_empty());
        let mut with_bad = base.to_vec();
        with_bad.push(("READYZ_CHECKS", "redis"));
        assert!(load_with_env(&with_bad).is_err());
    }

    #[test]
    fn production_guards_reject_placeholder_secrets() {
        let cfg = load_with_env(&[
            ("NODE_ENV", "production"),
            (
                "DATABASE_URL",
                "postgres://devpulse:change-me@localhost:5432/devpulse",
            ),
            ("ADMIN_INTERNAL_TOKEN", "test-admin-token-123456"),
        ]);
        assert!(cfg.is_err());
        let cfg = load_with_env(&[
            ("NODE_ENV", "production"),
            (
                "DATABASE_URL",
                "postgres://devpulse:a-real-long-password-123@localhost:5432/devpulse",
            ),
            ("ADMIN_INTERNAL_TOKEN", "short"),
        ]);
        assert!(cfg.is_err());
    }
}
