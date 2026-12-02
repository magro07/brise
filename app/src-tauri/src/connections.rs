//! Native SSH-Server-Verbindungen, Port-Tunnel und einfache lokale Verbindungen
//! (inspiriert von Unsloth Studio: lokale Modell-Server automatisch erkennen,
//! SSH-Worker anbinden, Ports tunneln und remote Befehle ausführen).
//!
//! - Profile liegen ohne Passwörter in `<Datenordner>/connections.json`.
//! - SSH nutzt den System-`ssh`-Client samt `~/.ssh/config`, Schlüsseldateien und
//!   `ssh-agent` – plattformübergreifend ohne fremde C-Bibliotheken.
//! - Laufende Port-Tunnel werden als Kindprozesse verwaltet und beim Stoppen
//!   sauber beendet.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio::process::{Child, Command};

use crate::installer::data_dir;

type CmdResult<T> = Result<T, String>;

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn random_hex(bytes: usize) -> String {
    let mut b = vec![0u8; bytes];
    let _ = getrandom::fill(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn store_path() -> PathBuf {
    data_dir().join("connections.json")
}

// ---------- Datenmodell ----------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PortTunnel {
    pub id: String,
    pub label: String,
    pub local_port: u16,
    /// Zielhost aus Sicht des Remote-Servers (Standard: 127.0.0.1).
    pub remote_host: String,
    pub remote_port: u16,
    /// vllm, ollama, lmstudio, unsloth, llama_cpp, http, custom
    pub service_kind: String,
    pub auto_connect: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProbeInfo {
    pub ok: bool,
    pub hostname: String,
    pub os: String,
    pub gpus: Vec<String>,
    pub tools: Vec<String>,
    pub latency_ms: u64,
    pub checked_at: u64,
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SshConnection {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub identity_file: String,
    pub proxy_jump: String,
    pub remote_cwd: String,
    pub tags: Vec<String>,
    pub tunnels: Vec<PortTunnel>,
    /// Darf die Master-Session bzw. ein autonomer Agent hier Befehle/Arbeiter ausführen?
    pub worker_enabled: bool,
    pub last_probe: Option<ProbeInfo>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Stored {
    connections: Vec<SshConnection>,
}

fn load_stored() -> Stored {
    std::fs::read(store_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save_stored(s: &Stored) -> CmdResult<()> {
    let _ = std::fs::create_dir_all(data_dir());
    let tmp = store_path().with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, store_path()).map_err(|e| e.to_string())
}

pub fn all() -> Vec<SshConnection> {
    load_stored().connections
}

pub fn get(id: &str) -> Option<SshConnection> {
    all().into_iter().find(|c| c.id == id || c.name.eq_ignore_ascii_case(id))
}

fn slug(name: &str) -> String {
    let mut s = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            s.push(c);
        } else if !s.is_empty() && !s.ends_with('-') {
            s.push('-');
        }
    }
    let s = s.trim_matches('-').chars().take(28).collect::<String>();
    if s.is_empty() { format!("ssh-{}", random_hex(3)) } else { s }
}

// ---------- Tunnel-Verwaltung ----------

struct ActiveTunnel {
    child: Child,
    connection_id: String,
    tunnel_id: String,
    local_port: u16,
    remote_port: u16,
    started_at: u64,
}

static TUNNELS: OnceLock<Mutex<HashMap<String, ActiveTunnel>>> = OnceLock::new();

fn tunnels_map() -> &'static Mutex<HashMap<String, ActiveTunnel>> {
    TUNNELS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn tunnel_key(conn_id: &str, tunnel_id: &str) -> String {
    format!("{conn_id}:{tunnel_id}")
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStatus {
    pub connection_id: String,
    pub tunnel_id: String,
    pub local_port: u16,
    pub remote_port: u16,
    pub running: bool,
    pub started_at: u64,
}

/// Alle aktuell aktiven Tunnel-Ports (z. B. für Browser-Portscan & lokale Dienste).
pub fn active_tunnel_ports() -> Vec<(String, String, u16, String)> {
    let conns = all();
    let mut map = tunnels_map().lock().unwrap_or_else(|e| e.into_inner());
    let mut out = Vec::new();
    let mut dead = Vec::new();
    for (k, t) in map.iter_mut() {
        if matches!(t.child.try_wait(), Ok(None)) {
            let conn = conns.iter().find(|c| c.id == t.connection_id);
            let tun = conn.and_then(|c| c.tunnels.iter().find(|x| x.id == t.tunnel_id));
            let label = match (conn, tun) {
                (Some(c), Some(x)) => format!("{} · {}", c.name, if x.label.is_empty() { format!(":{}", x.remote_port) } else { x.label.clone() }),
                (Some(c), None) => c.name.clone(),
                _ => format!("SSH :{}", t.local_port),
            };
            let kind = tun.map(|x| x.service_kind.clone()).unwrap_or_else(|| "custom".into());
            out.push((t.connection_id.clone(), label, t.local_port, kind));
        } else {
            dead.push(k.clone());
        }
    }
    for k in dead {
        map.remove(&k);
    }
    out
}

fn ssh_binary() -> String {
    if cfg!(windows) { "ssh.exe".into() } else { "ssh".into() }
}

/// Baut die gemeinsamen SSH-Argumente (Port, Key, ProxyJump, Ziel).
pub fn build_ssh_args(c: &SshConnection, batch: bool) -> Vec<String> {
    let mut args = Vec::new();
    if batch {
        args.extend(["-o".into(), "BatchMode=yes".into()]);
    }
    args.extend([
        "-o".into(),
        "ConnectTimeout=10".into(),
        "-o".into(),
        "StrictHostKeyChecking=accept-new".into(),
    ]);
    if c.port != 0 && c.port != 22 {
        args.push("-p".into());
        args.push(c.port.to_string());
    }
    if !c.identity_file.trim().is_empty() {
        args.push("-i".into());
        args.push(expand_tilde(c.identity_file.trim()));
    }
    if !c.proxy_jump.trim().is_empty() {
        args.push("-J".into());
        args.push(c.proxy_jump.trim().to_string());
    }
    let target = if c.user.trim().is_empty() {
        c.host.trim().to_string()
    } else {
        format!("{}@{}", c.user.trim(), c.host.trim())
    };
    args.push(target);
    args
}

fn expand_tilde(path: &str) -> String {
    if let Some(rest) = path.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest).display().to_string();
        }
    }
    path.to_string()
}

/// Parst `~/.ssh/config` in importierbare SSH-Profile.
pub fn parse_ssh_config(content: &str) -> Vec<SshConnection> {
    let mut out = Vec::new();
    let mut current: Option<SshConnection> = None;

    let flush = |cur: Option<SshConnection>, list: &mut Vec<SshConnection>| {
        if let Some(mut c) = cur {
            if !c.host.is_empty() && !c.host.contains('*') && !c.host.contains('?') {
                if c.port == 0 {
                    c.port = 22;
                }
                if c.name.is_empty() {
                    c.name = c.host.clone();
                }
                c.id = slug(&c.name);
                list.push(c);
            }
        }
    };

    for raw in content.lines() {
        let line = raw.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let mut parts = line.splitn(2, |c: char| c.is_whitespace() || c == '=');
        let key = parts.next().unwrap_or("").trim().to_ascii_lowercase();
        let val = parts.next().unwrap_or("").trim().trim_matches('=').trim().trim_matches('"').to_string();
        if val.is_empty() {
            continue;
        }
        if key == "host" {
            flush(current.take(), &mut out);
            // Erste konkrete Alias-Angabe übernehmen; Wildcard-Blöcke überspringen.
            let alias = val.split_whitespace().next().unwrap_or("").to_string();
            if alias.contains('*') || alias.contains('?') || alias.starts_with('!') {
                continue;
            }
            current = Some(SshConnection {
                id: slug(&alias),
                name: alias.clone(),
                host: alias,
                port: 22,
                worker_enabled: true,
                ..Default::default()
            });
            continue;
        }
        let Some(c) = current.as_mut() else { continue };
        match key.as_str() {
            "hostname" => c.host = val,
            "user" => c.user = val,
            "port" => {
                if let Ok(p) = val.parse::<u16>() {
                    c.port = p;
                }
            }
            "identityfile" => {
                if c.identity_file.is_empty() {
                    c.identity_file = val;
                }
            }
            "proxyjump" => c.proxy_jump = val,
            _ => {}
        }
    }
    flush(current, &mut out);
    out
}

fn parse_probe_output(stdout: &str, latency_ms: u64) -> ProbeInfo {
    let mut info = ProbeInfo { ok: true, latency_ms, checked_at: now_ms(), ..Default::default() };
    for line in stdout.lines() {
        if let Some(h) = line.strip_prefix("__HOST__") {
            info.hostname = h.trim().to_string();
        } else if let Some(os) = line.strip_prefix("__OS__") {
            info.os = os.trim().to_string();
        } else if let Some(gpu) = line.strip_prefix("__GPU__") {
            info.gpus = gpu.split(';').map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect();
        } else if let Some(tools) = line.strip_prefix("__TOOLS__") {
            info.tools = tools.split_whitespace().map(str::to_string).collect();
        }
    }
    info
}

// ---------- Tauri-Commands: SSH ----------

#[tauri::command]
pub fn ssh_list() -> Vec<SshConnection> {
    all()
}

#[tauri::command]
pub fn ssh_save(mut connection: SshConnection) -> CmdResult<SshConnection> {
    connection.name = connection.name.trim().to_string();
    connection.host = connection.host.trim().to_string();
    if connection.host.is_empty() {
        return Err("Host oder IP-Adresse fehlt".into());
    }
    if connection.name.is_empty() {
        connection.name = connection.host.clone();
    }
    if connection.port == 0 {
        connection.port = 22;
    }
    for t in &mut connection.tunnels {
        if t.id.trim().is_empty() {
            t.id = format!("t{}", random_hex(4));
        }
        if t.remote_host.trim().is_empty() {
            t.remote_host = "127.0.0.1".into();
        }
        if t.service_kind.trim().is_empty() {
            t.service_kind = "custom".into();
        }
    }
    let mut stored = load_stored();
    if connection.id.trim().is_empty() {
        let base = slug(&connection.name);
        let mut id = base.clone();
        let mut n = 2;
        while stored.connections.iter().any(|c| c.id == id) {
            id = format!("{base}-{n}");
            n += 1;
        }
        connection.id = id;
        stored.connections.push(connection.clone());
    } else if let Some(existing) = stored.connections.iter_mut().find(|c| c.id == connection.id) {
        if connection.last_probe.is_none() {
            connection.last_probe = existing.last_probe.clone();
        }
        *existing = connection.clone();
    } else {
        stored.connections.push(connection.clone());
    }
    save_stored(&stored)?;
    Ok(connection)
}

fn reap_child(mut child: Child) {
    let _ = child.start_kill();
    tauri::async_runtime::spawn(async move {
        let _ = child.wait().await;
    });
}

#[tauri::command]
pub fn ssh_delete(id: String) -> CmdResult<()> {
    // Laufende Tunnel dieser Verbindung zuerst beenden und sauber einsammeln.
    {
        let mut map = tunnels_map().lock().unwrap_or_else(|e| e.into_inner());
        let keys: Vec<String> = map.iter().filter(|(_, t)| t.connection_id == id).map(|(k, _)| k.clone()).collect();
        for k in keys {
            if let Some(t) = map.remove(&k) {
                reap_child(t.child);
            }
        }
    }
    let mut stored = load_stored();
    stored.connections.retain(|c| c.id != id);
    save_stored(&stored)
}

#[tauri::command]
pub fn ssh_import_config() -> Vec<SshConnection> {
    let Some(home) = dirs::home_dir() else { return vec![] };
    let path = home.join(".ssh").join("config");
    let Ok(text) = std::fs::read_to_string(path) else { return vec![] };
    parse_ssh_config(&text)
}

#[tauri::command]
pub async fn ssh_test(id: String) -> CmdResult<ProbeInfo> {
    let conn = get(&id).ok_or_else(|| format!("Verbindung „{id}“ nicht gefunden"))?;
    let probe_cmd = "printf '__HOST__%s\\n' \"$(hostname 2>/dev/null)\"; \
        printf '__OS__%s\\n' \"$(uname -srm 2>/dev/null)\"; \
        printf '__GPU__%s\\n' \"$(nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>/dev/null | head -n 4 | tr '\\n' ';')\"; \
        printf '__TOOLS__'; for c in git python3 node uv vibe-acp claude codex gemini docker ollama vllm unsloth llama-server; do command -v $c >/dev/null 2>&1 && printf '%s ' $c; done; echo";

    let mut args = build_ssh_args(&conn, true);
    args.push(probe_cmd.into());

    let started = Instant::now();
    let mut cmd = Command::new(ssh_binary());
    cmd.args(&args).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let out = tokio::time::timeout(Duration::from_secs(14), cmd.output())
        .await
        .map_err(|_| "Zeitüberschreitung beim Verbinden (14 s)".to_string())?
        .map_err(|e| format!("ssh konnte nicht gestartet werden: {e}"))?;

    let latency_ms = started.elapsed().as_millis() as u64;
    let info = if out.status.success() {
        parse_probe_output(&String::from_utf8_lossy(&out.stdout), latency_ms)
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        ProbeInfo {
            ok: false,
            latency_ms,
            checked_at: now_ms(),
            error: Some(if stderr.is_empty() { format!("SSH beendet mit Code {:?}", out.status.code()) } else { stderr }),
            ..Default::default()
        }
    };

    let mut stored = load_stored();
    if let Some(c) = stored.connections.iter_mut().find(|x| x.id == conn.id) {
        c.last_probe = Some(info.clone());
        let _ = save_stored(&stored);
    }
    Ok(info)
}

#[tauri::command]
pub async fn ssh_tunnel_start(connection_id: String, tunnel_id: String) -> CmdResult<TunnelStatus> {
    let conn = get(&connection_id).ok_or("Verbindung nicht gefunden")?;
    let tunnel = conn.tunnels.iter().find(|t| t.id == tunnel_id).cloned().ok_or("Tunnel nicht gefunden")?;
    if tunnel.local_port == 0 || tunnel.remote_port == 0 {
        return Err("Lokaler und entfernter Port müssen > 0 sein".into());
    }
    let key = tunnel_key(&conn.id, &tunnel.id);
    // Bereits laufenden Tunnel zurückgeben.
    {
        let mut map = tunnels_map().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = map.get_mut(&key) {
            if matches!(existing.child.try_wait(), Ok(None)) {
                return Ok(TunnelStatus {
                    connection_id: conn.id,
                    tunnel_id: tunnel.id,
                    local_port: existing.local_port,
                    remote_port: existing.remote_port,
                    running: true,
                    started_at: existing.started_at,
                });
            }
            map.remove(&key);
        }
    }

    let remote_host = if tunnel.remote_host.trim().is_empty() { "127.0.0.1" } else { tunnel.remote_host.trim() };
    let forward = format!("127.0.0.1:{}:{remote_host}:{}", tunnel.local_port, tunnel.remote_port);
    let mut args = vec![
        "-N".into(),
        "-o".into(),
        "ExitOnForwardFailure=yes".into(),
        "-o".into(),
        "ServerAliveInterval=30".into(),
        "-o".into(),
        "ServerAliveCountMax=3".into(),
        "-L".into(),
        forward,
    ];
    args.extend(build_ssh_args(&conn, true));

    let mut cmd = Command::new(ssh_binary());
    cmd.args(&args).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd.spawn().map_err(|e| format!("SSH-Tunnel konnte nicht gestartet werden: {e}"))?;

    // Bis zu 6 s warten, bis der lokale Port lauscht oder der SSH-Prozess abbricht.
    let deadline = Instant::now() + Duration::from_secs(6);
    let mut ready = false;
    while Instant::now() < deadline {
        if let Ok(Some(status)) = child.try_wait() {
            let mut err = String::new();
            if let Some(mut stderr) = child.stderr.take() {
                use tokio::io::AsyncReadExt;
                let _ = stderr.read_to_string(&mut err).await;
            }
            let detail = err.trim();
            return Err(if detail.is_empty() {
                format!("SSH-Tunnel beendet (Code {:?})", status.code())
            } else {
                format!("SSH-Tunnel fehlgeschlagen: {detail}")
            });
        }
        if TcpStream::connect(("127.0.0.1", tunnel.local_port)).await.is_ok() {
            ready = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(180)).await;
    }

    if !ready {
        let mut err = String::new();
        let _ = child.start_kill();
        if let Some(mut stderr) = child.stderr.take() {
            use tokio::io::AsyncReadExt;
            let _ = tokio::time::timeout(Duration::from_millis(400), stderr.read_to_string(&mut err)).await;
        }
        let _ = tokio::time::timeout(Duration::from_millis(400), child.wait()).await;
        let detail = err.trim();
        return Err(if detail.is_empty() {
            format!("SSH-Tunnel konnte Port {} nicht innerhalb von 6 s öffnen (Host/Key/Port prüfen).", tunnel.local_port)
        } else {
            format!("SSH-Tunnel fehlgeschlagen: {detail}")
        });
    }

    // Stderr-Pipe nach erfolgreicher Einrichtung im Hintergrund leeren, damit >64 KB SSH-Warnungen
    // den Tunnel nie am Pipe-Puffer blockieren.
    if let Some(mut stderr) = child.stderr.take() {
        tokio::spawn(async move {
            let mut sink = [0u8; 4096];
            while matches!(tokio::io::AsyncReadExt::read(&mut stderr, &mut sink).await, Ok(n) if n > 0) {}
        });
    }

    let started_at = now_ms();
    let displaced = tunnels_map().lock().unwrap_or_else(|e| e.into_inner()).insert(
        key,
        ActiveTunnel {
            child,
            connection_id: conn.id.clone(),
            tunnel_id: tunnel.id.clone(),
            local_port: tunnel.local_port,
            remote_port: tunnel.remote_port,
            started_at,
        },
    );
    if let Some(old) = displaced {
        reap_child(old.child);
    }
    Ok(TunnelStatus {
        connection_id: conn.id,
        tunnel_id: tunnel.id,
        local_port: tunnel.local_port,
        remote_port: tunnel.remote_port,
        running: true,
        started_at,
    })
}

#[tauri::command]
pub fn ssh_tunnel_stop(connection_id: String, tunnel_id: String) -> CmdResult<()> {
    let key = tunnel_key(&connection_id, &tunnel_id);
    if let Some(t) = tunnels_map().lock().unwrap_or_else(|e| e.into_inner()).remove(&key) {
        reap_child(t.child);
    }
    Ok(())
}

#[tauri::command]
pub fn ssh_tunnels_status() -> Vec<TunnelStatus> {
    let mut map = tunnels_map().lock().unwrap_or_else(|e| e.into_inner());
    let mut dead = Vec::new();
    let mut out = Vec::new();
    for (k, t) in map.iter_mut() {
        if matches!(t.child.try_wait(), Ok(None)) {
            out.push(TunnelStatus {
                connection_id: t.connection_id.clone(),
                tunnel_id: t.tunnel_id.clone(),
                local_port: t.local_port,
                remote_port: t.remote_port,
                running: true,
                started_at: t.started_at,
            });
        } else {
            dead.push(k.clone());
        }
    }
    for k in dead {
        map.remove(&k);
    }
    out
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshExecResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u64,
}

fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Führt einen Befehl auf einer konfigurierten SSH-Verbindung aus (für Worker, Tests, GPU-Jobs).
#[tauri::command]
pub async fn ssh_exec(id: String, command: String, cwd: Option<String>, timeout_secs: Option<u64>) -> CmdResult<SshExecResult> {
    let conn = get(&id).ok_or_else(|| format!("SSH-Verbindung „{id}“ nicht gefunden"))?;
    let effective_cwd = cwd.filter(|s| !s.trim().is_empty()).or_else(|| (!conn.remote_cwd.trim().is_empty()).then(|| conn.remote_cwd.clone()));
    let remote_cmd = match effective_cwd {
        Some(dir) if dir.trim() == "~" => format!("cd ~ && {command}"),
        Some(dir) if dir.trim().starts_with("~/") => format!("cd ~/{} && {command}", shell_quote(dir.trim().trim_start_matches("~/"))),
        Some(dir) => format!("cd {} && {command}", shell_quote(dir.trim())),
        None => command,
    };
    let mut args = build_ssh_args(&conn, true);
    args.push(remote_cmd);
    let limit = Duration::from_secs(timeout_secs.unwrap_or(120).clamp(5, 600));
    let started = Instant::now();
    let mut cmd = Command::new(ssh_binary());
    cmd.args(&args).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let out = tokio::time::timeout(limit, cmd.output())
        .await
        .map_err(|_| format!("SSH-Befehl nach {} s abgebrochen", limit.as_secs()))?
        .map_err(|e| format!("ssh konnte nicht gestartet werden: {e}"))?;
    Ok(SshExecResult {
        exit_code: out.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&out.stdout).chars().take(60_000).collect(),
        stderr: String::from_utf8_lossy(&out.stderr).chars().take(20_000).collect(),
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

/// Argumentliste zum Öffnen einer interaktiven SSH-Sitzung im eingebauten Terminal.
#[tauri::command]
pub fn ssh_terminal_args(id: String) -> CmdResult<Vec<String>> {
    let conn = get(&id).ok_or("Verbindung nicht gefunden")?;
    let mut args = vec![ssh_binary(), "-t".into()];
    args.extend(build_ssh_args(&conn, false));
    if !conn.remote_cwd.trim().is_empty() {
        let dir = conn.remote_cwd.trim();
        let cd = if dir == "~" {
            "cd ~".into()
        } else if let Some(rest) = dir.strip_prefix("~/") {
            format!("cd ~/{}", shell_quote(rest))
        } else {
            format!("cd {}", shell_quote(dir))
        };
        args.push(format!("{cd} && exec ${{SHELL:-/bin/bash}} -l"));
    }
    Ok(args)
}

// ---------- Lokale Verbindungen (Unsloth Studio Referenz) ----------

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredService {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub base_url: String,
    pub web_url: Option<String>,
    pub port: u16,
    pub reachable: bool,
    pub latency_ms: Option<u64>,
    pub models: Vec<String>,
    pub already_configured: bool,
    pub source: String,
    pub hint: String,
}

struct KnownLocal {
    id: &'static str,
    name: &'static str,
    port: u16,
    api_path: &'static str,
    web_ui: bool,
    hint: &'static str,
}

const KNOWN_LOCAL: &[KnownLocal] = &[
    KnownLocal { id: "ollama", name: "Ollama", port: 11434, api_path: "/v1", web_ui: false, hint: "Lokale Modelle über Ollama (ollama serve / ollama pull)" },
    KnownLocal { id: "lmstudio", name: "LM Studio", port: 1234, api_path: "/v1", web_ui: false, hint: "Lokaler Server aus LM Studio" },
    KnownLocal { id: "vllm", name: "vLLM", port: 8000, api_path: "/v1", web_ui: false, hint: "Hochleistungs-Inferenzserver (vllm serve)" },
    KnownLocal { id: "unsloth", name: "Unsloth Studio", port: 8888, api_path: "/v1", web_ui: true, hint: "Unsloth Studio (Chat, Fine-Tuning & OpenAI-kompatible API)" },
    KnownLocal { id: "llamacpp", name: "llama.cpp Server", port: 8080, api_path: "/v1", web_ui: true, hint: "llama-server mit lokaler Web-UI und /v1-Endpunkt" },
    KnownLocal { id: "litellm", name: "LiteLLM Proxy", port: 4000, api_path: "/v1", web_ui: false, hint: "Lokaler Multi-Provider-Proxy" },
    KnownLocal { id: "localai", name: "LocalAI / TabbyAPI", port: 5000, api_path: "/v1", web_ui: false, hint: "OpenAI-kompatibler lokaler Server auf Port 5000" },
    KnownLocal { id: "jan", name: "Jan Server", port: 1337, api_path: "/v1", web_ui: false, hint: "Lokaler API-Server von Jan" },
];

async fn probe_openai_models(client: &reqwest::Client, base_url: &str, is_ollama: bool) -> (bool, Vec<String>) {
    let url = format!("{}/models", base_url.trim_end_matches('/'));
    if let Ok(resp) = client.get(&url).timeout(Duration::from_millis(900)).send().await {
        if resp.status().is_success() {
            if let Ok(v) = resp.json::<Value>().await {
                let mut models: Vec<String> = v["data"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|m| m["id"].as_str().map(str::to_string))
                    .collect();
                if !models.is_empty() || !is_ollama {
                    models.sort();
                    models.dedup();
                    return (true, models);
                }
            }
            return (true, vec![]);
        }
    }
    // Ollama liefert installierte Modelle auch über /api/tags.
    if is_ollama {
        let root = base_url.trim_end_matches("/v1");
        if let Ok(resp) = client.get(format!("{root}/api/tags")).timeout(Duration::from_millis(900)).send().await {
            if resp.status().is_success() {
                if let Ok(v) = resp.json::<Value>().await {
                    let models: Vec<String> = v["models"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|m| m["name"].as_str().map(str::to_string))
                        .collect();
                    return (true, models);
                }
            }
        }
    }
    (false, vec![])
}

/// Sucht parallel nach laufenden lokalen KI-/Studio-Servern und aktiven SSH-Tunneln.
#[tauri::command]
pub async fn local_scan_services() -> Vec<DiscoveredService> {
    let existing_urls: Vec<String> = crate::providers::all().into_iter().map(|p| p.base_url.trim_end_matches('/').to_lowercase()).collect();
    let client = reqwest::Client::builder().connect_timeout(Duration::from_millis(350)).no_proxy().build().unwrap_or_default();

    let mut handles = Vec::new();
    for spec in KNOWN_LOCAL {
        let client = client.clone();
        let existing = existing_urls.clone();
        handles.push(tokio::spawn(async move {
            let base_url = format!("http://127.0.0.1:{}{}", spec.port, spec.api_path);
            let started = Instant::now();
            let tcp = tokio::time::timeout(Duration::from_millis(300), TcpStream::connect(("127.0.0.1", spec.port))).await;
            let (reachable, latency_ms, models) = match tcp {
                Ok(Ok(_)) => {
                    let lat = started.elapsed().as_millis() as u64;
                    let (_ok, models) = probe_openai_models(&client, &base_url, spec.id == "ollama").await;
                    (true, Some(lat), models)
                }
                _ => (false, None, vec![]),
            };
            let alt_localhost = base_url.replace("127.0.0.1", "localhost");
            let already_configured = existing.iter().any(|u| *u == base_url || *u == alt_localhost);
            DiscoveredService {
                id: spec.id.into(),
                name: spec.name.into(),
                kind: spec.id.into(),
                base_url,
                web_url: spec.web_ui.then(|| format!("http://127.0.0.1:{}", spec.port)),
                port: spec.port,
                reachable,
                latency_ms,
                models,
                already_configured,
                source: "local".into(),
                hint: spec.hint.into(),
            }
        }));
    }

    // Aktive SSH-Tunnel ebenfalls als direkt anbindbare Dienste anbieten.
    for (conn_id, label, local_port, kind) in active_tunnel_ports() {
        let client = client.clone();
        let existing = existing_urls.clone();
        handles.push(tokio::spawn(async move {
            let base_url = format!("http://127.0.0.1:{local_port}/v1");
            let started = Instant::now();
            let tcp = tokio::time::timeout(Duration::from_millis(350), TcpStream::connect(("127.0.0.1", local_port))).await;
            let (reachable, latency_ms, models) = match tcp {
                Ok(Ok(_)) => {
                    let lat = started.elapsed().as_millis() as u64;
                    let (_ok, models) = probe_openai_models(&client, &base_url, kind == "ollama").await;
                    (true, Some(lat), models)
                }
                _ => (false, None, vec![]),
            };
            let alt_localhost = base_url.replace("127.0.0.1", "localhost");
            let already_configured = existing.iter().any(|u| *u == base_url || *u == alt_localhost);
            DiscoveredService {
                id: format!("tunnel-{conn_id}-{local_port}"),
                name: label,
                kind: kind.clone(),
                base_url,
                web_url: matches!(kind.as_str(), "unsloth" | "llama_cpp" | "http").then(|| format!("http://127.0.0.1:{local_port}")),
                port: local_port,
                reachable,
                latency_ms,
                models,
                already_configured,
                source: "ssh-tunnel".into(),
                hint: format!("Über SSH-Tunnel auf 127.0.0.1:{local_port} weitergeleitet"),
            }
        }));
    }

    let mut out = Vec::new();
    for h in handles {
        if let Ok(item) = h.await {
            out.push(item);
        }
    }
    // Erreichbare Dienste ganz nach oben.
    out.sort_by(|a, b| b.reachable.cmp(&a.reachable).then_with(|| a.source.cmp(&b.source)));
    out
}

fn extract_url_port(url: &str) -> u16 {
    let default_port = if url.starts_with("https://") { 443 } else { 80 };
    let authority = url.split("://").nth(1).and_then(|r| r.split('/').next()).unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let port_str = if let Some(rest) = host_port.strip_prefix('[') {
        rest.split("]:").nth(1)
    } else {
        host_port.rsplit_once(':').map(|(_, p)| p)
    };
    port_str.and_then(|p| p.parse::<u16>().ok()).unwrap_or(default_port)
}

/// Prüft eine frei eingegebene lokale oder LAN-Adresse (z. B. `localhost:9000` oder `192.168.1.50:11434`).
#[tauri::command]
pub async fn local_probe_endpoint(address: String) -> CmdResult<DiscoveredService> {
    let raw = address.trim();
    if raw.is_empty() {
        return Err("Adresse fehlt".into());
    }
    let normalized = if raw.starts_with("http://") || raw.starts_with("https://") {
        raw.trim_end_matches('/').to_string()
    } else if raw.chars().all(|c| c.is_ascii_digit()) {
        format!("http://127.0.0.1:{raw}/v1")
    } else {
        format!("http://{}", raw.trim_end_matches('/'))
    };
    let base_url = if normalized.ends_with("/v1") || normalized.contains("/v1/") {
        normalized.clone()
    } else {
        format!("{normalized}/v1")
    };
    let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(3)).no_proxy().build().unwrap_or_default();
    let started = Instant::now();
    let (ok, models) = probe_openai_models(&client, &base_url, base_url.contains(":11434")).await;
    let latency_ms = started.elapsed().as_millis() as u64;
    if !ok {
        return Err(format!("Unter {base_url}/models antwortet kein OpenAI-kompatibler Server."));
    }
    let port = extract_url_port(&base_url);
    let existing: Vec<String> = crate::providers::all().into_iter().map(|p| p.base_url.trim_end_matches('/').to_lowercase()).collect();
    let already_configured = existing.contains(&base_url.to_lowercase());
    Ok(DiscoveredService {
        id: format!("local-{port}"),
        name: format!("Lokaler Server (:{port})"),
        kind: "custom".into(),
        base_url,
        web_url: Some(normalized.trim_end_matches("/v1").to_string()),
        port,
        reachable: true,
        latency_ms: Some(latency_ms),
        models,
        already_configured,
        source: "local".into(),
        hint: "Benutzerdefinierter lokaler / LAN-Endpunkt".into(),
    })
}

// ---------- MCP-Werkzeuge für autonome Agenten & Master-Session ----------

pub const MCP_INSTRUCTIONS: &str = "SSH-Verbindungen: Mit list_connections siehst du konfigurierte SSH-Server (inkl. GPU und Tunneln). \
    Auf Verbindungen mit workerEnabled: true darfst du mit ssh_exec Befehle remote ausführen (z. B. Tests, Builds, GPU-Skripte auf einem Remote-Worker).";

pub fn tools() -> Vec<Value> {
    if all().is_empty() {
        return vec![];
    }
    vec![
        json!({
            "name": "list_connections",
            "description": "Listet konfigurierte SSH-Server-Verbindungen mit Host, Status, GPUs, aktiven Tunneln und ob ssh_exec freigegeben ist.",
            "inputSchema": { "type": "object", "properties": {} },
            "annotations": { "readOnlyHint": true }
        }),
        json!({
            "name": "ssh_exec",
            "description": "Führt einen Shell-Befehl auf einem konfigurierten SSH-Worker-Server aus (nur wenn workerEnabled aktiv ist).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "connection": { "type": "string", "description": "ID oder Name der SSH-Verbindung (siehe list_connections)" },
                    "command": { "type": "string", "description": "Shell-Befehl, der remote ausgeführt werden soll" },
                    "cwd": { "type": "string", "description": "Optionales Arbeitsverzeichnis auf dem Server" }
                },
                "required": ["connection", "command"]
            }
        }),
    ]
}

pub fn call_tool(name: &str, args: &Value) -> Option<CmdResult<String>> {
    match name {
        "list_connections" => {
            let list = all();
            if list.is_empty() {
                return Some(Ok("Keine SSH-Verbindungen konfiguriert (Einstellungen → Verbindungen).".into()));
            }
            let lines: Vec<String> = list
                .iter()
                .map(|c| {
                    let gpu = c.last_probe.as_ref().filter(|p| !p.gpus.is_empty()).map(|p| format!(" · GPU: {}", p.gpus.join(", "))).unwrap_or_default();
                    let worker = if c.worker_enabled { "Worker aktiv" } else { "nur Terminal/Tunnel" };
                    format!("- {} (id: {}): {}@{}:{} [{}]{}", c.name, c.id, if c.user.is_empty() { "default" } else { &c.user }, c.host, c.port, worker, gpu)
                })
                .collect();
            Some(Ok(lines.join("\n")))
        }
        "ssh_exec" => {
            let conn_id = match args["connection"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                Some(v) => v.to_string(),
                None => return Some(Err("connection fehlt".into())),
            };
            let command = match args["command"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
                Some(v) => v.to_string(),
                None => return Some(Err("command fehlt".into())),
            };
            let Some(conn) = get(&conn_id) else {
                return Some(Err(format!("SSH-Verbindung „{conn_id}“ nicht gefunden")));
            };
            if !conn.worker_enabled {
                return Some(Err(format!("SSH-Ausführung für „{}“ ist in Einstellungen → Verbindungen deaktiviert.", conn.name)));
            }
            let cwd = args["cwd"].as_str().map(str::to_string);
            let effective_cwd = cwd.filter(|s| !s.trim().is_empty()).or_else(|| (!conn.remote_cwd.trim().is_empty()).then(|| conn.remote_cwd.clone()));
            let remote_cmd = match effective_cwd {
                Some(dir) if dir.trim() == "~" => format!("cd ~ && {command}"),
                Some(dir) if dir.trim().starts_with("~/") => format!("cd ~/{} && {command}", shell_quote(dir.trim().trim_start_matches("~/"))),
                Some(dir) => format!("cd {} && {command}", shell_quote(dir.trim())),
                None => command,
            };
            let mut ssh_args = build_ssh_args(&conn, true);
            ssh_args.push(remote_cmd);
            let spawn = std::process::Command::new(ssh_binary())
                .args(&ssh_args)
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn();
            let mut child = match spawn {
                Ok(c) => c,
                Err(e) => return Some(Err(format!("ssh fehlgeschlagen: {e}"))),
            };
            let out_handle = child.stdout.take().map(|mut s| {
                std::thread::spawn(move || {
                    use std::io::Read;
                    let mut buf = Vec::new();
                    let _ = s.read_to_end(&mut buf);
                    buf
                })
            });
            let err_handle = child.stderr.take().map(|mut s| {
                std::thread::spawn(move || {
                    use std::io::Read;
                    let mut buf = Vec::new();
                    let _ = s.read_to_end(&mut buf);
                    buf
                })
            });
            let deadline = Instant::now() + Duration::from_secs(120);
            let status = loop {
                match child.try_wait() {
                    Ok(Some(st)) => break Ok(st),
                    Ok(None) if Instant::now() >= deadline => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break Err("SSH-Befehl nach 120 s wegen Zeitüberschreitung abgebrochen.".to_string());
                    }
                    Ok(None) => std::thread::sleep(Duration::from_millis(50)),
                    Err(e) => break Err(format!("ssh-Warten fehlgeschlagen: {e}")),
                }
            };
            let stdout_bytes = out_handle.and_then(|h| h.join().ok()).unwrap_or_default();
            let stderr_bytes = err_handle.and_then(|h| h.join().ok()).unwrap_or_default();
            match status {
                Ok(st) => {
                    let stdout = String::from_utf8_lossy(&stdout_bytes);
                    let stderr = String::from_utf8_lossy(&stderr_bytes);
                    let code = st.code().unwrap_or(-1);
                    let mut text = format!("Exit-Code: {code}\n");
                    if !stdout.is_empty() {
                        text.push_str(&format!("STDOUT:\n{}\n", stdout.chars().take(24_000).collect::<String>()));
                    }
                    if !stderr.is_empty() {
                        text.push_str(&format!("STDERR:\n{}\n", stderr.chars().take(8_000).collect::<String>()));
                    }
                    Some(Ok(text))
                }
                Err(e) => Some(Err(e)),
            }
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ssh_config_entries() {
        let cfg = r#"
# Kommentar
Host *
    ServerAliveInterval 60

Host gpu-rig
    HostName 192.168.1.50
    User max
    Port 2222
    IdentityFile ~/.ssh/id_ed25519

Host prod-worker
    HostName 10.0.0.12
    User deploy
    ProxyJump bastion
"#;
        let parsed = parse_ssh_config(cfg);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].name, "gpu-rig");
        assert_eq!(parsed[0].host, "192.168.1.50");
        assert_eq!(parsed[0].user, "max");
        assert_eq!(parsed[0].port, 2222);
        assert_eq!(parsed[0].identity_file, "~/.ssh/id_ed25519");
        assert_eq!(parsed[1].name, "prod-worker");
        assert_eq!(parsed[1].proxy_jump, "bastion");
        assert_eq!(parsed[1].port, 22);
    }

    #[test]
    fn parses_probe_output() {
        let raw = "__HOST__gpu01\n__OS__Linux 6.12 x86_64\n__GPU__NVIDIA RTX 4090, 24564 MiB;\n__TOOLS__git python3 vllm unsloth \n";
        let info = parse_probe_output(raw, 42);
        assert!(info.ok);
        assert_eq!(info.hostname, "gpu01");
        assert_eq!(info.os, "Linux 6.12 x86_64");
        assert_eq!(info.gpus, vec!["NVIDIA RTX 4090, 24564 MiB"]);
        assert_eq!(info.tools, vec!["git", "python3", "vllm", "unsloth"]);
        assert_eq!(info.latency_ms, 42);
    }

    #[test]
    fn builds_ssh_args_with_port_and_jump() {
        let c = SshConnection {
            id: "rig".into(),
            name: "Rig".into(),
            host: "10.0.0.5".into(),
            port: 2202,
            user: "ai".into(),
            proxy_jump: "jump.local".into(),
            ..Default::default()
        };
        let args = build_ssh_args(&c, true);
        assert!(args.contains(&"BatchMode=yes".to_string()));
        assert!(args.contains(&"-p".to_string()));
        assert!(args.contains(&"2202".to_string()));
        assert!(args.contains(&"-J".to_string()));
        assert!(args.contains(&"jump.local".to_string()));
        assert_eq!(args.last().map(String::as_str), Some("ai@10.0.0.5"));
    }

    #[test]
    fn extract_port_handles_schemes_and_ipv6() {
        assert_eq!(extract_url_port("http://127.0.0.1:8888/v1"), 8888);
        assert_eq!(extract_url_port("https://gpu.internal/v1"), 443);
        assert_eq!(extract_url_port("http://gpu.internal/v1"), 80);
        assert_eq!(extract_url_port("http://[::1]:11434/v1"), 11434);
        assert_eq!(extract_url_port("https://[::1]/v1"), 443);
    }
}
