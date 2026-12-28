use anyhow::{bail, Context, Result};

#[derive(Debug, Clone)]
pub struct Config {
    pub port: u16,
    pub host: String,
    pub redis_url: String,
    pub jwt_secret: String,
    pub ws_internal_token: String,
    pub core_api_url: String,
    pub web_origin: String,
    pub log_level: String,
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

const REQUIRED: [&str; 3] = ["REDIS_URL", "JWT_SECRET", "WS_INTERNAL_TOKEN"];

pub fn load() -> Result<Config> {
    load_with(|key| std::env::var(key).ok())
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
    let port_raw = get("WS_PORT")
        .or_else(|| get("PORT"))
        .unwrap_or_else(|| "4200".to_string());
    let port: u16 = port_raw
        .trim()
        .parse()
        .with_context(|| format!("Invalid WS_PORT: {port_raw}"))?;
    let readyz_checks = parse_readyz_checks(get("READYZ_CHECKS"), &["redis"])?;
    if get("NODE_ENV").as_deref() == Some("production") {
        for name in ["JWT_SECRET", "WS_INTERNAL_TOKEN"] {
            let value = get(name).unwrap_or_default();
            if is_placeholder_secret(&value) {
                bail!("{name} is a placeholder or too short for production (use openssl rand -hex 32)");
            }
        }
        let web_origin = get("WEB_ORIGIN").unwrap_or_default();
        if !web_origin.starts_with("https://") {
            bail!("WEB_ORIGIN must be an https:// URL in production");
        }
    }
    Ok(Config {
        port,
        host: get("HOST").unwrap_or_else(|| "127.0.0.1".to_string()),
        redis_url: get("REDIS_URL").unwrap_or_default(),
        jwt_secret: get("JWT_SECRET").unwrap_or_default(),
        ws_internal_token: get("WS_INTERNAL_TOKEN").unwrap_or_default(),
        core_api_url: get("CORE_API_URL").unwrap_or_else(|| "http://localhost:4000".to_string()),
        web_origin: get("WEB_ORIGIN").unwrap_or_else(|| "http://localhost:3000".to_string()),
        log_level: get("LOG_LEVEL").unwrap_or_else(|| "info".to_string()),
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

    const BASE: [(&str, &str); 3] = [
        ("REDIS_URL", "redis://localhost:6379"),
        ("JWT_SECRET", "test-jwt-secret-at-least-32-chars!!"),
        ("WS_INTERNAL_TOKEN", "test-ws-token-1234567890"),
    ];

    #[test]
    fn readyz_checks_defaults_none_and_invalid() {
        let mut env: HashMap<String, String> = BASE
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        let cfg = load_with(|k| env.get(k).cloned()).unwrap();
        assert_eq!(cfg.readyz_checks, vec!["redis".to_string()]);
        env.insert("READYZ_CHECKS".into(), "none".into());
        let cfg = load_with(|k| env.get(k).cloned()).unwrap();
        assert!(cfg.readyz_checks.is_empty());
        env.insert("READYZ_CHECKS".into(), "bogus".into());
        assert!(load_with(|k| env.get(k).cloned()).is_err());
    }

    #[test]
    fn production_guards_reject_placeholder_secrets() {
        let cfg = load_with_env(&[
            ("REDIS_URL", "redis://localhost:6379"),
            ("JWT_SECRET", "change-me"),
            ("WS_INTERNAL_TOKEN", "test-ws-token-1234567890"),
        ]);
        assert!(cfg.is_ok());
        let cfg = load_with_env(&[
            ("NODE_ENV", "production"),
            ("REDIS_URL", "redis://localhost:6379"),
            ("JWT_SECRET", "change-me"),
            ("WS_INTERNAL_TOKEN", "test-ws-token-1234567890"),
            ("WEB_ORIGIN", "https://example.com"),
        ]);
        assert!(cfg.is_err());
    }
}
