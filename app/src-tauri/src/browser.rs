//! Eingebauter Browser: lokale Dev-Server erkennen, Seiten per lokalem
//! Einbettungs-Proxy anzeigen (ohne X-Frame-Options-Blockade) und
//! Seiteninhalte für Coding-Agenten erfassen.

use std::sync::OnceLock;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};

type CmdResult<T> = Result<T, String>;

fn random_hex(bytes: usize) -> String {
    let mut b = vec![0u8; bytes];
    let _ = getrandom::fill(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

// ---------- Lokaler Einbettungs-Proxy ----------

struct ProxyInfo {
    port: u16,
    token: String,
}

static PROXY: OnceLock<ProxyInfo> = OnceLock::new();

pub fn start_proxy() {
    if PROXY.get().is_some() {
        return;
    }
    let Ok(std_listener) = std::net::TcpListener::bind(("127.0.0.1", 0)) else { return };
    let Ok(addr) = std_listener.local_addr() else { return };
    let _ = std_listener.set_nonblocking(true);
    let token = random_hex(16);
    let info = ProxyInfo { port: addr.port(), token: token.clone() };
    if PROXY.set(info).is_err() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::from_std(std_listener) else { return };
        while let Ok((stream, _)) = listener.accept().await {
            let token = token.clone();
            tauri::async_runtime::spawn(async move {
                let _ = handle_proxy(stream, &token).await;
            });
        }
    });
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(v) = u8::from_str_radix(hex, 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Fügt `<base href="...">` in HTML ein, damit relative Ressourcen über das Original geladen werden.
fn inject_base(html: &str, base_url: &str) -> String {
    let escaped = base_url.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;");
    let tag = format!(r#"<base href="{escaped}">"#);
    let lower = html.to_ascii_lowercase();
    if lower.contains("<base ") || lower.contains("<base>") {
        return html.to_string();
    }
    let bytes = lower.as_bytes();
    let mut search = 0;
    while let Some(rel) = lower[search..].find("<head") {
        let pos = search + rel;
        let next = bytes.get(pos + 5).copied();
        if matches!(next, Some(b'>' | b' ' | b'\t' | b'\r' | b'\n' | b'/')) {
            if let Some(end) = html[pos..].find('>') {
                let insert_at = pos + end + 1;
                let mut out = String::with_capacity(html.len() + tag.len());
                out.push_str(&html[..insert_at]);
                out.push_str(&tag);
                out.push_str(&html[insert_at..]);
                return out;
            }
            break;
        }
        search = pos + 5;
    }
    format!("{tag}{html}")
}

async fn write_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes()).await;
    let _ = stream.write_all(body).await;
}

async fn handle_proxy(mut stream: TcpStream, token: &str) -> Result<(), ()> {
    let mut reader = BufReader::new(&mut stream);
    let mut request_line = String::new();
    if tokio::time::timeout(Duration::from_secs(3), reader.read_line(&mut request_line)).await.is_err() {
        return Err(());
    }
    // Restliche Request-Header mit Timeout verwerfen (max. 64 Header-Zeilen).
    for _ in 0..64 {
        let mut h = String::new();
        match tokio::time::timeout(Duration::from_secs(3), reader.read_line(&mut h)).await {
            Ok(Ok(0)) | Err(_) => break,
            Ok(Ok(_)) if h == "\r\n" || h == "\n" => break,
            Ok(Ok(_)) => {}
            Ok(Err(_)) => break,
        }
    }
    let path = request_line.split_whitespace().nth(1).unwrap_or("");
    let prefix = format!("/b/{token}/?url=");
    let Some(encoded) = path.strip_prefix(&prefix) else {
        write_response(&mut stream, "403 Forbidden", "text/plain; charset=utf-8", b"Forbidden").await;
        return Ok(());
    };
    let target = percent_decode(encoded);
    if !target.starts_with("http://") && !target.starts_with("https://") {
        write_response(&mut stream, "400 Bad Request", "text/plain; charset=utf-8", b"Only http/https allowed").await;
        return Ok(());
    }
    let req_client = match crate::network::build_http_client(20, crate::network::is_local_url(&target)) {
        Ok(c) => c,
        Err(e) => {
            let html = format!(
                "<!doctype html><html><body style='font-family:system-ui;padding:24px;color:#444'><h3>Verbindung blockiert (Privatsphäre / Proxy)</h3><p>{}</p></body></html>",
                e.replace('<', "&lt;")
            );
            write_response(&mut stream, "503 Service Unavailable", "text/html; charset=utf-8", html.as_bytes()).await;
            return Ok(());
        }
    };
    let mut resp = match req_client
        .get(&target)
        .header(
            reqwest::header::USER_AGENT,
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Brise/0.6 Chrome/130.0.0.0 Safari/537.36",
        )
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            let html = format!(
                "<!doctype html><html><body style='font-family:system-ui;padding:24px;color:#444'><h3>Seite nicht erreichbar</h3><p>{}</p></body></html>",
                e.to_string().replace('<', "&lt;")
            );
            write_response(&mut stream, "502 Bad Gateway", "text/html; charset=utf-8", html.as_bytes()).await;
            return Ok(());
        }
    };
    let status = resp.status();
    let status_line = format!("{} {}", status.as_u16(), status.canonical_reason().unwrap_or("OK"));
    const MAX_PROXY_BYTES: usize = 15 * 1024 * 1024;
    if resp.content_length().is_some_and(|len| len as usize > MAX_PROXY_BYTES) {
        write_response(&mut stream, "413 Payload Too Large", "text/plain; charset=utf-8", b"Antwort zu gross (> 15 MB) fuer den Einbettungs-Proxy.").await;
        return Ok(());
    }
    let final_url = resp.url().to_string();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("text/html; charset=utf-8")
        .replace(['\r', '\n'], "");
    // Auch bei Chunked-Antworten ohne Content-Length strikt bei 15 MB begrenzen.
    let mut bytes = Vec::new();
    while let Ok(Some(chunk)) = resp.chunk().await {
        if bytes.len().saturating_add(chunk.len()) > MAX_PROXY_BYTES {
            write_response(&mut stream, "413 Payload Too Large", "text/plain; charset=utf-8", b"Antwort zu gross (> 15 MB) fuer den Einbettungs-Proxy.").await;
            return Ok(());
        }
        bytes.extend_from_slice(&chunk);
    }
    if content_type.to_ascii_lowercase().contains("text/html") {
        let html = String::from_utf8_lossy(&bytes);
        let rewritten = inject_base(&html, &final_url);
        write_response(&mut stream, &status_line, &content_type, rewritten.as_bytes()).await;
    } else {
        write_response(&mut stream, &status_line, &content_type, &bytes).await;
    }
    Ok(())
}

/// Liefert die lokale Proxy-URL für eine Ziel-URL (entfernt X-Frame-Options/CSP).
#[tauri::command]
pub fn browser_proxy_url(url: String) -> CmdResult<String> {
    start_proxy();
    let info = PROXY.get().ok_or("Browser-Proxy nicht bereit")?;
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("Nur http:// und https:// werden unterstützt".into());
    }
    Ok(format!("http://127.0.0.1:{}/b/{}/?url={}", info.port, info.token, percent_encode(trimmed)))
}

// ---------- Dev-Server-Portscan ----------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LocalPort {
    pub port: u16,
    pub url: String,
    pub label: String,
    pub title: Option<String>,
    pub source: String,
}

const DEV_PORTS: &[(u16, &str)] = &[
    (1420, "Tauri / Vite"),
    (3000, "Dev-Server"),
    (3001, "Dev-Server"),
    (4173, "Vite Preview"),
    (4200, "Angular"),
    (4321, "Astro"),
    (5000, "Web / API"),
    (5173, "Vite"),
    (5174, "Vite"),
    (6006, "Storybook"),
    (8000, "Backend / vLLM"),
    (8080, "HTTP / llama.cpp"),
    (8888, "Unsloth Studio / Jupyter"),
    (9000, "Web-App"),
];

fn extract_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let after = html[start..].find('>')? + start + 1;
    let end = lower[after..].find("</title>")? + after;
    let title = html[after..end].split_whitespace().collect::<Vec<_>>().join(" ");
    (!title.is_empty()).then(|| title.chars().take(60).collect())
}

fn strip_html_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len().min(16_000));
    let mut in_tag = false;
    let mut skip_depth = 0usize;
    let lower = html.to_ascii_lowercase();
    let bytes = html.as_bytes();
    let mut i = 0;
    while i < bytes.len() && out.len() < 12_000 {
        if !in_tag && lower[i..].starts_with("<script") {
            skip_depth += 1;
            in_tag = true;
            i += 7;
            continue;
        }
        if !in_tag && lower[i..].starts_with("<style") {
            skip_depth += 1;
            in_tag = true;
            i += 6;
            continue;
        }
        if lower[i..].starts_with("</script>") {
            skip_depth = skip_depth.saturating_sub(1);
            in_tag = false;
            i += 9;
            continue;
        }
        if lower[i..].starts_with("</style>") {
            skip_depth = skip_depth.saturating_sub(1);
            in_tag = false;
            i += 8;
            continue;
        }
        let ch = html[i..].chars().next().unwrap_or(' ');
        i += ch.len_utf8();
        if ch == '<' {
            in_tag = true;
        } else if ch == '>' {
            in_tag = false;
            if skip_depth == 0 && !out.ends_with('\n') && !out.ends_with(' ') {
                out.push(' ');
            }
        } else if !in_tag && skip_depth == 0 {
            if ch.is_whitespace() {
                if !out.ends_with(' ') && !out.ends_with('\n') {
                    out.push(' ');
                }
            } else {
                out.push(ch);
            }
        }
    }
    out.trim().to_string()
}

/// Findet laufende lokale Webserver und weitergeleitete SSH-Tunnel-Ports.
#[tauri::command]
pub async fn browser_scan_ports() -> Vec<LocalPort> {
    let client = reqwest::Client::builder().connect_timeout(Duration::from_millis(250)).timeout(Duration::from_millis(600)).no_proxy().build().unwrap_or_default();
    let mut targets: Vec<(u16, String, String)> = DEV_PORTS.iter().map(|(p, l)| (*p, (*l).to_string(), "local".to_string())).collect();
    for (_conn_id, label, port, _kind) in crate::connections::active_tunnel_ports() {
        if let Some(existing) = targets.iter_mut().find(|(p, _, _)| *p == port) {
            existing.1 = label;
            existing.2 = "ssh-tunnel".into();
        } else {
            targets.push((port, label, "ssh-tunnel".into()));
        }
    }
    let mut handles = Vec::new();
    for (port, label, source) in targets {
        let client = client.clone();
        handles.push(tokio::spawn(async move {
            let ok = tokio::time::timeout(Duration::from_millis(160), TcpStream::connect(("127.0.0.1", port))).await;
            if !matches!(ok, Ok(Ok(_))) {
                return None;
            }
            let url = format!("http://localhost:{port}");
            let title = match client.get(&url).send().await {
                Ok(r) if r.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").contains("text/html") => {
                    r.text().await.ok().and_then(|body| extract_title(&body))
                }
                _ => None,
            };
            Some(LocalPort { port, url, label, title, source })
        }));
    }
    let mut found = Vec::new();
    for h in handles {
        if let Ok(Some(item)) = h.await {
            found.push(item);
        }
    }
    found.sort_by_key(|x| x.port);
    found
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSnapshot {
    pub url: String,
    pub status: u16,
    pub title: Option<String>,
    pub content_type: String,
    pub text: String,
}

/// Erfasst Titel und lesbaren Text einer Webseite, damit der Nutzer oder Agent sie direkt prüfen kann.
#[tauri::command]
pub async fn browser_snapshot(url: String) -> CmdResult<PageSnapshot> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("Nur http:// und https:// werden unterstützt".into());
    }
    let client = crate::network::build_http_client(12, crate::network::is_local_url(trimmed))?;
    let resp = client.get(trimmed).send().await.map_err(|e| format!("Abruf fehlgeschlagen: {e}"))?;
    if resp.content_length().is_some_and(|len| len > 10 * 1024 * 1024) {
        return Err("Antwort zu groß (> 10 MB) für einen Seiten-Snapshot.".into());
    }
    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("text/plain")
        .to_string();
    let body = resp.text().await.map_err(|e| e.to_string())?;
    let is_html = content_type.to_ascii_lowercase().contains("html");
    let title = is_html.then(|| extract_title(&body)).flatten();
    let text = if is_html { strip_html_text(&body) } else { body.chars().take(12_000).collect() };
    Ok(PageSnapshot { url: final_url, status, title, content_type, text })
}

// ---------- MCP-Werkzeug ----------

pub fn tools() -> Vec<Value> {
    vec![json!({
        "name": "brise_browser_open",
        "description": "Öffnet eine URL (z. B. http://localhost:5173 oder eine Dokumentationsseite) direkt im eingebauten Browser von Brise.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "url": { "type": "string", "description": "Ziel-URL oder relative HTML-Datei im Projekt" }
            },
            "required": ["url"]
        }
    })]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn injects_base_tag_into_head() {
        let html = "<!doctype html><html><head><title>Hi</title></head><body>ok</body></html>";
        let out = inject_base(html, "https://example.com/app/");
        assert!(out.contains(r#"<head><base href="https://example.com/app/"><title>Hi</title>"#));
    }

    #[test]
    fn inject_base_skips_header_tag() {
        let html = "<header><nav>Top</nav></header><main>Hi</main>";
        let out = inject_base(html, "https://example.com/");
        assert!(out.starts_with(r#"<base href="https://example.com/"><header>"#));
    }

    #[test]
    fn extracts_title_and_strips_scripts() {
        let html = "<html><head><title>  Unsloth   Studio </title><style>body{color:red}</style></head><body><h1>Hallo</h1><script>evil()</script><p>Welt</p></body></html>";
        assert_eq!(extract_title(html).as_deref(), Some("Unsloth Studio"));
        let txt = strip_html_text(html);
        assert!(txt.contains("Hallo"));
        assert!(txt.contains("Welt"));
        assert!(!txt.contains("evil()"));
        assert!(!txt.contains("color:red"));
    }

    #[test]
    fn percent_roundtrip() {
        let u = "https://example.com/a?x=1&y=hello world";
        assert_eq!(percent_decode(&percent_encode(u)), u);
    }
}
