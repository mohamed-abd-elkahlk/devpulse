use anyhow::{anyhow, Result};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::time::{timeout, Duration};

/// Minimal SMTP client for dev Mailpit (no auth/TLS — localhost dev relay).
/// Kept deliberately small and testable: message construction is a pure
/// function (build_data) so injection-safety is unit-tested without a server.
#[derive(Debug, Clone)]
pub struct SmtpClient {
    pub host: String,
    pub port: u16,
    pub from: String,
}

fn sanitize_header(value: &str) -> String {
    value.chars().filter(|c| *c != '\r' && *c != '\n').collect()
}

/// Build the DATA payload with CRLF line endings and dot-stuffing (RFC 5321:
/// a body line starting with '.' gets an extra '.' so it can't terminate DATA).
pub fn build_data(from: &str, to: &str, subject: &str, body: &str) -> String {
    let mut out = String::new();
    out.push_str(&format!("From: {}\r\n", sanitize_header(from)));
    out.push_str(&format!("To: {}\r\n", sanitize_header(to)));
    out.push_str(&format!("Subject: {}\r\n", sanitize_header(subject)));
    out.push_str("\r\n");
    for line in body.lines() {
        if line.starts_with('.') {
            out.push('.');
        }
        out.push_str(line);
        out.push_str("\r\n");
    }
    out.push_str(".\r\n");
    out
}

async fn read_reply(reader: &mut BufReader<TcpStream>) -> Result<u16> {
    let mut line = String::new();
    loop {
        line.clear();
        let n = timeout(Duration::from_secs(10), reader.read_line(&mut line))
            .await
            .map_err(|_| anyhow!("smtp read timeout"))??;
        if n == 0 {
            return Err(anyhow!("smtp connection closed"));
        }
        // "250-text" continuation vs "250 text" final line.
        if line.len() >= 4 && line.as_bytes()[3] == b'-' {
            continue;
        }
        break;
    }
    let code: u16 = line.get(..3).and_then(|s| s.parse().ok()).unwrap_or(0);
    Ok(code)
}

async fn expect(reader: &mut BufReader<TcpStream>, what: &str, ok: &[u16]) -> Result<()> {
    let code = read_reply(reader).await?;
    if ok.contains(&code) {
        Ok(())
    } else {
        Err(anyhow!("smtp {what} rejected with {code}"))
    }
}

impl SmtpClient {
    pub async fn send(&self, to: &str, subject: &str, body: &str) -> Result<()> {
        let to = sanitize_header(to);
        if !to.contains('@') || to.contains(['<', '>', ' ']) {
            return Err(anyhow!("invalid recipient address"));
        }
        let stream = timeout(
            Duration::from_secs(10),
            TcpStream::connect((self.host.as_str(), self.port)),
        )
        .await
        .map_err(|_| anyhow!("smtp connect timeout"))??;
        let mut reader = BufReader::new(stream);
        expect(&mut reader, "greeting", &[220]).await?;

        reader
            .get_mut()
            .write_all(b"EHLO devpulse.local\r\n")
            .await?;
        expect(&mut reader, "EHLO", &[250]).await?;
        reader
            .get_mut()
            .write_all(format!("MAIL FROM:<{}>\r\n", sanitize_header(&self.from)).as_bytes())
            .await?;
        expect(&mut reader, "MAIL FROM", &[250]).await?;
        reader
            .get_mut()
            .write_all(format!("RCPT TO:<{to}>\r\n").as_bytes())
            .await?;
        expect(&mut reader, "RCPT TO", &[250, 251]).await?;
        reader.get_mut().write_all(b"DATA\r\n").await?;
        expect(&mut reader, "DATA", &[354]).await?;
        reader
            .get_mut()
            .write_all(build_data(&self.from, &to, subject, body).as_bytes())
            .await?;
        expect(&mut reader, "message body", &[250]).await?;
        let _ = reader.get_mut().write_all(b"QUIT\r\n").await;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn data_is_crlf_dot_stuffed_and_header_safe() {
        let data = build_data(
            "devpulse@localhost",
            "mate@example.com",
            "Subject\r\nInjected: yes",
            "line one\n.starts with dot\nlast",
        );
        assert!(
            !data.contains("Subject\r\nInjected"),
            "header injection must be stripped"
        );
        assert!(data.contains("Subject: SubjectInjected: yes\r\n"));
        assert!(
            data.contains("\r\n..starts with dot\r\n"),
            "dot-stuffing missing: {data:?}"
        );
        assert!(data.ends_with("\r\n.\r\n"));
    }

    #[test]
    fn lone_dot_line_is_stuffed() {
        let data = build_data("a@b.c", "d@e.f", "s", "before\n.\nafter");
        assert!(
            data.contains("\r\n..\r\n"),
            "lone dot line must be stuffed: {data:?}"
        );
        assert!(data.contains("\r\nbefore\r\n"));
        assert!(data.contains("\r\nafter\r\n"));
    }

    #[test]
    fn headers_sanitized() {
        assert_eq!(sanitize_header("a@b.c\r\nBcc: x"), "a@b.cBcc: x");
    }
}
