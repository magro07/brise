//! Native Proxy/VPN-Privatsphäre-Engine und SearXNG-Websuche für Brise.
//!
//! - Konfiguration liegt in `<Datenordner>/network.json`.
//! - Unterstützt HTTP/HTTPS-Proxys nativ im `reqwest`-Client und übergibt zusätzlich
//!   `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` und `NO_PROXY` an Agenten-Kindprozesse
//!   (inklusive `socks5://` / `socks5h://` für Tor & lokale SOCKS-Proxys).
//! - Erkennt aktive VPN-Schnittstellen (WireGuard, OpenVPN, Tailscale, Mullvad,
//!   Proton, NordLynx, ZeroTier, PPP) und erzwingt auf Wunsch einen VPN-Kill-Switch
//!   für alle externen HTTP-Anfragen (lokale Server bleiben immer erreichbar).
//! - Bietet datenschutzfreundliche Websuche über selbstgehostete/lokale SearXNG-Instanzen
//!   (JSON-API mit automatischem HTML-Fallback).

use std::collections::HashMap;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::future::join_all;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::installer::data_dir;

type CmdResult<T> = Result<T, String>;

const VPN_KILL_SWITCH_ERROR: &str = "VPN-Kill-Switch aktiv: Es wurde keine aktive VPN-Verbindung (WireGuard/OpenVPN/Tailscale/Mullvad) erkannt. Externe Anfrage blockiert.";
const LOCAL_NO_PROXY_DEFAULTS: &[&str] = &[
    "localhost",
    "127.0.0.1",
    "::1",
    ".local",
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
];
const SEARXNG_LOCAL_PORTS: &[u16] = &[8080, 8888, 8081, 8090, 4000, 8000, 8880];

fn store_path() -> PathBuf {
    data_dir().join("network.json")
}

// ---------- Datenmodell ----------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct NetworkConfig {
    pub proxy_enabled: bool,
    pub proxy_url: String,
    pub proxy_username: String,
    pub proxy_password: String,
    pub bypass_local: bool,
    pub no_proxy: String,
    pub vpn_kill_switch: bool,
    pub searxng_enabled: bool,
    pub searxng_url: String,
    pub searxng_language: String,
}

impl Default for NetworkConfig {
    fn default() -> Self {
        Self {
            proxy_enabled: false,
            proxy_url: String::new(),
            proxy_username: String::new(),
            proxy_password: String::new(),
            bypass_local: true,
            no_proxy: String::new(),
            vpn_kill_switch: false,
            searxng_enabled: true,
            searxng_url: String::new(),
            searxng_language: "de-DE".to_string(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct VpnStatus {
    pub active: bool,
    pub interfaces: Vec<String>,
    pub kind: String,
    pub note: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProxyTestResult {
    pub ok: bool,
    pub exit_ip: Option<String>,
    pub latency_ms: u64,
    pub via_proxy: bool,
    pub vpn_active: bool,
    pub message: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub engine: String,
}

// ---------- Persistenz ----------

pub fn load_config() -> NetworkConfig {
    let Ok(bytes) = std::fs::read(store_path()) else {
        return NetworkConfig::default();
    };
    let raw_val: Option<Value> = serde_json::from_slice(&bytes).ok();
    let mut cfg: NetworkConfig = serde_json::from_slice(&bytes).unwrap_or_default();
    // Wenn `searxngEnabled` in der JSON-Datei nicht explizit gesetzt war,
    // gilt es automatisch als aktiviert, sobald eine URL hinterlegt ist.
    if let Some(obj) = raw_val.as_ref().and_then(|v| v.as_object()) {
        if !obj.contains_key("searxngEnabled") {
            cfg.searxng_enabled = !cfg.searxng_url.trim().is_empty();
        }
    }
    if cfg.searxng_language.trim().is_empty() {
        cfg.searxng_language = "de-DE".to_string();
    }
    cfg
}

fn sanitize_config(mut config: NetworkConfig) -> CmdResult<NetworkConfig> {
    config.proxy_url = config.proxy_url.trim().to_string();
    config.proxy_username = config.proxy_username.trim().to_string();
    config.no_proxy = config
        .no_proxy
        .split(|c| c == ',' || c == '\n' || c == ';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(",");
    config.searxng_url = config.searxng_url.trim().trim_end_matches('/').to_string();
    config.searxng_language = config.searxng_language.trim().to_string();
    if config.searxng_language.is_empty() {
        config.searxng_language = "de-DE".to_string();
    }

    if config.proxy_enabled && !config.proxy_url.is_empty() {
        let lower = config.proxy_url.to_ascii_lowercase();
        let valid_scheme = lower.starts_with("http://")
            || lower.starts_with("https://")
            || lower.starts_with("socks5://")
            || lower.starts_with("socks5h://")
            || lower.starts_with("socks4://")
            || lower.starts_with("socks4a://");
        if !valid_scheme {
            return Err("Proxy-URL muss mit http://, https://, socks5:// oder socks5h:// beginnen.".to_string());
        }
    }

    Ok(config)
}

fn save_config(config: &NetworkConfig) -> CmdResult<()> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("Datenordner konnte nicht erstellt werden: {e}"))?;
    let path = store_path();
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_vec_pretty(config).map_err(|e| e.to_string())?;
    // Datei unter Unix von Anfang an mit 0o600 anlegen, bevor das Proxy-Passwort geschrieben wird.
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)
            .map_err(|e| format!("Netzwerkkonfiguration konnte nicht geschrieben werden: {e}"))?;
        f.write_all(&json).map_err(|e| format!("Netzwerkkonfiguration konnte nicht geschrieben werden: {e}"))?;
    }
    #[cfg(not(unix))]
    {
        std::fs::write(&tmp, json).map_err(|e| format!("Netzwerkkonfiguration konnte nicht geschrieben werden: {e}"))?;
    }
    std::fs::rename(&tmp, &path).map_err(|e| format!("Netzwerkkonfiguration konnte nicht gespeichert werden: {e}"))
}

// ---------- Lokale URLs & Proxy-Umgebung ----------

/// Extrahiert den Hostnamen (kleingeschrieben, ohne Port und ohne IPv6-Klammern) aus einer URL oder Host-Angabe.
fn extract_host(input: &str) -> Option<String> {
    let s = input.trim();
    if s.is_empty() {
        return None;
    }
    let after_scheme = match s.find("://") {
        Some(idx) => &s[idx + 3..],
        None => s,
    };
    let authority = after_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .trim();
    if authority.is_empty() {
        return None;
    }
    // Optionale `user:pass@`-Angabe entfernen.
    let hostport = authority.rsplit('@').next().unwrap_or(authority);
    if hostport.is_empty() {
        return None;
    }
    let host = if let Some(rest) = hostport.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else if hostport.matches(':').count() == 1 {
        // IPv4 oder Hostname mit Port.
        hostport.split(':').next().unwrap_or("")
    } else {
        // Reiner Hostname, IPv4 ohne Port oder bloßes IPv6 (z. B. `::1`).
        hostport
    };
    let cleaned = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if cleaned.is_empty() { None } else { Some(cleaned) }
}

/// Prüft, ob eine URL oder ein Host lokal / im privaten LAN liegt und keinen Proxy/VPN benötigt.
pub fn is_local_url(url: &str) -> bool {
    let Some(host) = extract_host(url) else {
        return false;
    };
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".lan")
        || host.ends_with(".internal")
        || host.ends_with(".home.arpa")
    {
        return true;
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                let o = v4.octets();
                v4.is_loopback()
                    || v4.is_unspecified()
                    || v4.is_link_local()
                    || o[0] == 10
                    || (o[0] == 192 && o[1] == 168)
                    || (o[0] == 172 && (16..=31).contains(&o[1]))
            }
            IpAddr::V6(v6) => {
                let segs = v6.segments();
                v6.is_loopback()
                    || v6.is_unspecified()
                    || (segs[0] & 0xfe00) == 0xfc00 // fc00::/7 (Unique Local)
                    || (segs[0] & 0xffc0) == 0xfe80 // fe80::/10 (Link-Local)
            }
        };
    }
    false
}

fn percent_encode_userinfo(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        let safe = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
        if safe {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn percent_encode_query(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else if b == b' ' {
            out.push('+');
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn proxy_url_with_auth(raw_url: &str, username: &str, password: &str) -> String {
    let trimmed = raw_url.trim();
    if username.is_empty() && password.is_empty() {
        return trimmed.to_string();
    }
    let Some(idx) = trimmed.find("://") else {
        return trimmed.to_string();
    };
    let scheme = &trimmed[..idx + 3];
    let rest = &trimmed[idx + 3..];
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') {
        return trimmed.to_string();
    }
    let user_enc = percent_encode_userinfo(username);
    if password.is_empty() {
        format!("{scheme}{user_enc}@{rest}")
    } else {
        let pass_enc = percent_encode_userinfo(password);
        format!("{scheme}{user_enc}:{pass_enc}@{rest}")
    }
}

fn build_no_proxy_list(cfg: &NetworkConfig) -> String {
    let mut entries: Vec<String> = Vec::new();
    let mut push_unique = |item: &str| {
        let trimmed = item.trim();
        if !trimmed.is_empty() && !entries.iter().any(|e| e.eq_ignore_ascii_case(trimmed)) {
            entries.push(trimmed.to_string());
        }
    };
    if cfg.bypass_local {
        for d in LOCAL_NO_PROXY_DEFAULTS {
            push_unique(d);
        }
    }
    for part in cfg.no_proxy.split(|c| c == ',' || c == ';' || c == '\n') {
        push_unique(part);
    }
    entries.join(",")
}

/// Erzeugt Proxy-Umgebungsvariablen aus einer konkreten `NetworkConfig`.
pub fn proxy_env_vars_for(cfg: &NetworkConfig) -> Vec<(String, String)> {
    if !cfg.proxy_enabled || cfg.proxy_url.trim().is_empty() {
        return Vec::new();
    }
    let url = proxy_url_with_auth(&cfg.proxy_url, &cfg.proxy_username, &cfg.proxy_password);
    // Groß- und Kleinschreibung setzen, da Unix-CLI-Werkzeuge oft lowercase bevorzugen.
    let mut vars = vec![
        ("HTTP_PROXY".to_string(), url.clone()),
        ("HTTPS_PROXY".to_string(), url.clone()),
        ("ALL_PROXY".to_string(), url.clone()),
        ("http_proxy".to_string(), url.clone()),
        ("https_proxy".to_string(), url.clone()),
        ("all_proxy".to_string(), url),
    ];
    let no_proxy = build_no_proxy_list(cfg);
    if !no_proxy.is_empty() {
        vars.push(("NO_PROXY".to_string(), no_proxy.clone()));
        vars.push(("no_proxy".to_string(), no_proxy));
    }
    vars
}

/// Gibt `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` und `NO_PROXY` für Kindprozesse zurück,
/// sofern der Proxy in der gespeicherten Konfiguration aktiviert ist.
pub fn proxy_env_vars() -> Vec<(String, String)> {
    let cfg = load_config();
    proxy_env_vars_for(&cfg)
}

// ---------- VPN-Erkennung ----------

/// Prüft, ob ein Netzwerkschnittstellen-Name auf eine VPN-Schnittstelle hindeutet.
pub fn is_vpn_interface_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    lower.starts_with("wg")
        || lower.starts_with("tun")
        || lower.starts_with("tap")
        || lower.starts_with("tailscale")
        || lower.starts_with("mullvad")
        || lower.starts_with("proton")
        || lower.starts_with("nordlynx")
        || lower.starts_with("wg-mullvad")
        || lower.starts_with("zt")
        || lower.starts_with("ppp")
}

fn classify_vpn_interface(name: &str) -> &'static str {
    let lower = name.trim().to_ascii_lowercase();
    if lower.contains("mullvad") {
        "Mullvad"
    } else if lower.starts_with("tailscale") {
        "Tailscale"
    } else if lower.starts_with("proton") {
        "Proton VPN"
    } else if lower.starts_with("nordlynx") {
        "NordLynx"
    } else if lower.starts_with("wg") {
        "WireGuard"
    } else if lower.starts_with("zt") {
        "ZeroTier"
    } else if lower.starts_with("tap") {
        "OpenVPN / TAP"
    } else if lower.starts_with("tun") || lower.starts_with("utun") {
        "OpenVPN / TUN"
    } else if lower.starts_with("ppp") {
        "PPP-VPN"
    } else {
        "VPN"
    }
}

fn build_vpn_status(mut interfaces: Vec<String>) -> VpnStatus {
    interfaces.sort();
    interfaces.dedup();
    if interfaces.is_empty() {
        return VpnStatus {
            active: false,
            interfaces,
            kind: String::new(),
            note: "Keine aktive VPN-Schnittstelle (WireGuard, OpenVPN, Tailscale, Mullvad, Proton, ZeroTier) erkannt.".to_string(),
        };
    }
    let mut kinds: Vec<&'static str> = Vec::new();
    for iface in &interfaces {
        let k = classify_vpn_interface(iface);
        if !kinds.contains(&k) {
            kinds.push(k);
        }
    }
    let kind = kinds.join(" / ");
    let note = format!("Aktive VPN-Schnittstelle erkannt: {}", interfaces.join(", "));
    VpnStatus {
        active: true,
        interfaces,
        kind,
        note,
    }
}

#[cfg(target_os = "linux")]
fn detect_vpn_interfaces_platform() -> Vec<String> {
    let Ok(entries) = std::fs::read_dir("/sys/class/net") else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !is_vpn_interface_name(&name) {
            continue;
        }
        let iface_dir = entry.path();
        let operstate = std::fs::read_to_string(iface_dir.join("operstate"))
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        if operstate != "up" && operstate != "unknown" {
            continue;
        }
        let flags_raw = std::fs::read_to_string(iface_dir.join("flags"))
            .unwrap_or_default()
            .trim()
            .to_string();
        let hex = flags_raw
            .strip_prefix("0x")
            .or_else(|| flags_raw.strip_prefix("0X"))
            .unwrap_or(&flags_raw);
        let flags = u32::from_str_radix(hex, 16).unwrap_or(0);
        // IFF_UP == 0x1
        if (flags & 0x1) != 0 {
            found.push(name);
        }
    }
    found
}

#[cfg(target_os = "macos")]
fn detect_vpn_interfaces_platform() -> Vec<String> {
    let Ok(out) = std::process::Command::new("ifconfig").output() else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut found = Vec::new();
    let mut current: Option<String> = None;
    let mut is_up = false;
    let mut has_addr = false;

    let flush = |current: &Option<String>, is_up: bool, has_addr: bool, found: &mut Vec<String>| {
        if let Some(name) = current {
            if is_up && (is_vpn_interface_name(name) || (name.starts_with("utun") && has_addr)) {
                found.push(name.clone());
            }
        }
    };

    for line in text.lines() {
        if !line.starts_with('\t') && !line.starts_with(' ') && line.contains(':') {
            flush(&current, is_up, has_addr, &mut found);
            let name = line.split(':').next().unwrap_or("").trim().to_string();
            is_up = line.contains("<UP") || line.contains(",UP,") || line.contains(",UP>");
            has_addr = false;
            current = Some(name);
        } else {
            let trimmed = line.trim();
            if trimmed.starts_with("inet ") || (trimmed.starts_with("inet6 ") && !trimmed.starts_with("inet6 fe80:")) {
                has_addr = true;
            }
        }
    }
    flush(&current, is_up, has_addr, &mut found);
    found
}

#[cfg(target_os = "windows")]
fn detect_vpn_interfaces_platform() -> Vec<String> {
    let Ok(out) = std::process::Command::new("netsh")
        .args(["interface", "show", "interface"])
        .output()
    else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut found = Vec::new();
    for line in text.lines() {
        let lower = line.to_ascii_lowercase();
        let connected = lower.contains("connected") || lower.contains("verbunden");
        if !connected || lower.contains("disconnected") || lower.contains("getrennt") {
            continue;
        }
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() >= 4 {
            let name = cols[3..].join(" ");
            let nlow = name.to_ascii_lowercase();
            if is_vpn_interface_name(&name)
                || nlow.contains("wireguard")
                || nlow.contains("wintun")
                || nlow.contains("openvpn")
                || nlow.contains("tailscale")
                || nlow.contains("mullvad")
                || nlow.contains("proton")
                || nlow.contains("nordlynx")
                || nlow.contains("zerotier")
                || nlow.contains("vpn")
            {
                found.push(name);
            }
        }
    }
    found
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn detect_vpn_interfaces_platform() -> Vec<String> {
    Vec::new()
}

/// Erkennt aktive VPN-Schnittstellen des Betriebssystems.
pub fn detect_vpn() -> VpnStatus {
    build_vpn_status(detect_vpn_interfaces_platform())
}

// ---------- HTTP-Client-Builder ----------

fn build_http_client_with(
    cfg: &NetworkConfig,
    vpn_active: bool,
    timeout_secs: u64,
    is_local_target: bool,
) -> Result<reqwest::Client, String> {
    if cfg.vpn_kill_switch && !is_local_target && !vpn_active {
        return Err(VPN_KILL_SWITCH_ERROR.to_string());
    }

    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs.max(1)))
        .user_agent("Brise/0.5");

    let proxy_url = cfg.proxy_url.trim();
    if cfg.proxy_enabled && !proxy_url.is_empty() {
        if cfg.bypass_local && is_local_target {
            builder = builder.no_proxy();
        } else {
            let mut proxy = reqwest::Proxy::all(proxy_url).map_err(|e| {
                let lower = proxy_url.to_ascii_lowercase();
                if lower.starts_with("socks") {
                    format!(
                        "SOCKS-Proxy ({proxy_url}) wird von direkten HTTP-Anfragen in Brise nicht direkt unterstützt (wird aber via ALL_PROXY an Agenten-Kindprozesse weitergegeben). Nutze für direkte Anfragen eine HTTP-Proxy-Bridge wie Privoxy (http://127.0.0.1:8118). Technischer Grund: {e}"
                    )
                } else {
                    format!("Ungültige Proxy-URL „{proxy_url}“: {e}")
                }
            })?;
            if !cfg.proxy_username.is_empty() || !cfg.proxy_password.is_empty() {
                proxy = proxy.basic_auth(&cfg.proxy_username, &cfg.proxy_password);
            }
            let no_proxy_str = build_no_proxy_list(cfg);
            if !no_proxy_str.is_empty() {
                proxy = proxy.no_proxy(reqwest::NoProxy::from_string(&no_proxy_str));
            }
            builder = builder.proxy(proxy);
        }
    } else if cfg.bypass_local && is_local_target {
        builder = builder.no_proxy();
    }

    builder
        .build()
        .map_err(|e| format!("HTTP-Client konnte nicht erstellt werden: {e}"))
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct ClientCacheKey {
    proxy_enabled: bool,
    proxy_url: String,
    proxy_username: String,
    proxy_password: String,
    bypass_local: bool,
    no_proxy: String,
    timeout_secs: u64,
    is_local_target: bool,
}

static CLIENT_CACHE: OnceLock<Mutex<HashMap<ClientCacheKey, reqwest::Client>>> = OnceLock::new();

fn client_cache() -> &'static Mutex<HashMap<ClientCacheKey, reqwest::Client>> {
    CLIENT_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Erstellt (oder liefert einen gepoolten) `reqwest::Client` mit aktivem VPN-Kill-Switch und Proxy-Konfiguration.
pub fn build_http_client(timeout_secs: u64, is_local_target: bool) -> Result<reqwest::Client, String> {
    let cfg = load_config();
    let vpn_active = if cfg.vpn_kill_switch && !is_local_target {
        detect_vpn().active
    } else {
        false
    };
    if cfg.vpn_kill_switch && !is_local_target && !vpn_active {
        return Err(VPN_KILL_SWITCH_ERROR.to_string());
    }
    let key = ClientCacheKey {
        proxy_enabled: cfg.proxy_enabled,
        proxy_url: cfg.proxy_url.trim().to_string(),
        proxy_username: cfg.proxy_username.clone(),
        proxy_password: cfg.proxy_password.clone(),
        bypass_local: cfg.bypass_local,
        no_proxy: cfg.no_proxy.clone(),
        timeout_secs: timeout_secs.max(1),
        is_local_target,
    };
    if let Some(cached) = client_cache().lock().unwrap_or_else(|e| e.into_inner()).get(&key).cloned() {
        return Ok(cached);
    }
    let client = build_http_client_with(&cfg, vpn_active, timeout_secs, is_local_target)?;
    let mut map = client_cache().lock().unwrap_or_else(|e| e.into_inner());
    if map.len() >= 16 {
        map.clear();
    }
    map.insert(key, client.clone());
    Ok(client)
}

// ---------- SearXNG Websuche ----------

fn normalize_base_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    }
}

fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '&' {
            if let Some(rel_end) = chars[i + 1..].iter().take(12).position(|&c| c == ';') {
                let entity: String = chars[i + 1..i + 1 + rel_end].iter().collect();
                let decoded = match entity.as_str() {
                    "amp" => Some("&".to_string()),
                    "lt" => Some("<".to_string()),
                    "gt" => Some(">".to_string()),
                    "quot" => Some("\"".to_string()),
                    "apos" | "#39" | "#x27" | "#X27" => Some("'".to_string()),
                    "nbsp" => Some(" ".to_string()),
                    "ndash" => Some("–".to_string()),
                    "mdash" => Some("—".to_string()),
                    "hellip" => Some("…".to_string()),
                    _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                        u32::from_str_radix(&entity[2..], 16)
                            .ok()
                            .and_then(char::from_u32)
                            .map(|c| c.to_string())
                    }
                    _ if entity.starts_with('#') => entity[1..]
                        .parse::<u32>()
                        .ok()
                        .and_then(char::from_u32)
                        .map(|c| c.to_string()),
                    _ => None,
                };
                if let Some(repl) = decoded {
                    out.push_str(&repl);
                    i += rel_end + 2;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn strip_html_tags(input: &str) -> String {
    let mut stripped = String::with_capacity(input.len());
    let mut tag_buf = String::new();
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => {
                in_tag = true;
                tag_buf.clear();
            }
            '>' => {
                in_tag = false;
                let tag_name = tag_buf
                    .trim_start_matches('/')
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if matches!(tag_name.as_str(), "br" | "p" | "div" | "li" | "tr" | "td" | "th" | "h1" | "h2" | "h3" | "h4") {
                    stripped.push(' ');
                }
            }
            _ if in_tag => tag_buf.push(ch),
            _ => stripped.push(ch),
        }
    }
    let decoded = decode_html_entities(&stripped);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Parst die JSON-Antwort von SearXNG (`/search?format=json`).
pub fn parse_searxng_json(body: &str, max_results: usize) -> Result<Vec<SearchResult>, String> {
    let val: Value = serde_json::from_str(body)
        .map_err(|e| format!("SearXNG lieferte kein gültiges JSON: {e}"))?;
    let Some(arr) = val.get("results").and_then(|v| v.as_array()) else {
        return Err("SearXNG-Antwort enthält kein `results`-Feld.".to_string());
    };
    let mut results = Vec::new();
    for item in arr {
        if results.len() >= max_results {
            break;
        }
        let url = item.get("url").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        if url.is_empty() {
            continue;
        }
        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .map(strip_html_tags)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| url.clone());
        let snippet = item
            .get("content")
            .or_else(|| item.get("snippet"))
            .and_then(|v| v.as_str())
            .map(strip_html_tags)
            .unwrap_or_default();
        let engine = item
            .get("engine")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                item.get("engines").and_then(|v| v.as_array()).map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                })
            })
            .unwrap_or_default();

        results.push(SearchResult {
            title,
            url,
            snippet,
            engine,
        });
    }
    Ok(results)
}

/// Parst die HTML-Ergebnisseite von SearXNG (`<article class="result">`) als Fallback,
/// wenn `format=json` in der SearXNG-Instanz deaktiviert ist.
pub fn parse_searxng_html(html: &str, max_results: usize) -> Vec<SearchResult> {
    static ARTICLE_RE: OnceLock<Regex> = OnceLock::new();
    static H3_LINK_RE: OnceLock<Regex> = OnceLock::new();
    static ANY_LINK_RE: OnceLock<Regex> = OnceLock::new();
    static CONTENT_RE: OnceLock<Regex> = OnceLock::new();
    static ENGINES_BLOCK_RE: OnceLock<Regex> = OnceLock::new();
    static SPAN_RE: OnceLock<Regex> = OnceLock::new();

    let article_re = ARTICLE_RE.get_or_init(|| Regex::new(r#"(?is)<article\b[^>]*class\s*=\s*["'][^"']*\bresult\b[^"']*["'][^>]*>(.*?)</article>"#).unwrap());
    let h3_link_re = H3_LINK_RE.get_or_init(|| Regex::new(r#"(?is)<h[234]\b[^>]*>.*?<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>(.*?)</a>.*?</h[234]>"#).unwrap());
    let any_link_re = ANY_LINK_RE.get_or_init(|| Regex::new(r#"(?is)<a\b[^>]*href\s*=\s*["'](https?://[^"']+)["'][^>]*>(.*?)</a>"#).unwrap());
    let content_re = CONTENT_RE.get_or_init(|| Regex::new(r#"(?is)<p\b[^>]*class\s*=\s*["'][^"']*\bcontent\b[^"']*["'][^>]*>(.*?)</p>"#).unwrap());
    let engines_block_re = ENGINES_BLOCK_RE.get_or_init(|| Regex::new(r#"(?is)<div\b[^>]*class\s*=\s*["'][^"']*\bengines\b[^"']*["'][^>]*>(.*?)</div>"#).unwrap());
    let span_re = SPAN_RE.get_or_init(|| Regex::new(r#"(?is)<span\b[^>]*>(.*?)</span>"#).unwrap());

    let mut out = Vec::new();
    for cap in article_re.captures_iter(html) {
        if out.len() >= max_results {
            break;
        }
        let block = &cap[1];
        let (raw_url, raw_title) = if let Some(m) = h3_link_re.captures(block) {
            (m[1].to_string(), m[2].to_string())
        } else if let Some(m) = any_link_re.captures(block) {
            (m[1].to_string(), m[2].to_string())
        } else {
            continue;
        };
        let url = decode_html_entities(raw_url.trim());
        if url.is_empty() || url.starts_with('#') || url.to_ascii_lowercase().starts_with("javascript:") {
            continue;
        }
        let title = {
            let t = strip_html_tags(&raw_title);
            if t.is_empty() { url.clone() } else { t }
        };
        let snippet = content_re
            .captures(block)
            .map(|m| strip_html_tags(&m[1]))
            .unwrap_or_default();
        let engine = engines_block_re
            .captures(block)
            .map(|m| {
                let inner = &m[1];
                let spans: Vec<String> = span_re
                    .captures_iter(inner)
                    .map(|s| strip_html_tags(&s[1]))
                    .filter(|s| !s.is_empty())
                    .collect();
                if spans.is_empty() {
                    strip_html_tags(inner)
                } else {
                    spans.join(", ")
                }
            })
            .unwrap_or_default();

        out.push(SearchResult {
            title,
            url,
            snippet,
            engine,
        });
    }
    out
}

async fn probe_searxng_candidate(client: &reqwest::Client, base: String) -> Option<String> {
    let cfg_url = format!("{base}/config");
    if let Ok(resp) = client.get(&cfg_url).send().await {
        if resp.status().is_success() {
            if let Ok(val) = resp.json::<Value>().await {
                let looks_searxng = val.get("engines").is_some()
                    || val.get("categories").is_some()
                    || val.get("instance_name").is_some();
                if looks_searxng {
                    return Some(base);
                }
            }
        }
    }
    if let Ok(resp) = client.get(&base).send().await {
        if resp.status().is_success() {
            if let Ok(text) = resp.text().await {
                let lower = text.to_ascii_lowercase();
                let has_title = lower.contains("<title") && lower.contains("searxng");
                let has_meta = lower.contains("content=\"searxng\"")
                    || lower.contains("searxng/search")
                    || (lower.contains("searxng") && lower.contains("name=\"q\""));
                if has_title || has_meta {
                    return Some(base);
                }
            }
        }
    }
    None
}

/// Sucht Web-Ergebnisse über die konfigurierte oder lokal erkannte SearXNG-Instanz.
pub async fn search_searxng(
    query: &str,
    categories: Option<&str>,
    max_results: usize,
) -> Result<Vec<SearchResult>, String> {
    let q = query.trim();
    if q.is_empty() {
        return Err("Bitte gib einen Suchbegriff ein.".to_string());
    }
    let cfg = load_config();
    if !cfg.searxng_enabled {
        return Err("SearXNG-Websuche ist deaktiviert. Aktiviere sie unter Einstellungen → Verbindungen → Proxy, VPN & SearXNG.".to_string());
    }

    let base_url = if !cfg.searxng_url.trim().is_empty() {
        normalize_base_url(&cfg.searxng_url)
    } else {
        let detected = searxng_detect().await;
        match detected.into_iter().next() {
            Some(found) => found,
            None => {
                return Err(
                    "Kein SearXNG-Server konfiguriert oder lokal erkannt. Hinterlege eine Instanz unter Einstellungen → Verbindungen → Proxy, VPN & SearXNG."
                        .to_string(),
                );
            }
        }
    };

    let limit = if max_results == 0 { 8 } else { max_results.min(50) };
    let client = build_http_client(12, is_local_url(&base_url))?;

    let mut query_parts = vec![format!("q={}", percent_encode_query(q))];
    let lang = cfg.searxng_language.trim();
    if !lang.is_empty() && !lang.eq_ignore_ascii_case("auto") {
        query_parts.push(format!("language={}", percent_encode_query(lang)));
    }
    if let Some(cat) = categories.map(str::trim).filter(|c| !c.is_empty()) {
        query_parts.push(format!("categories={}", percent_encode_query(cat)));
    }
    let base_query = query_parts.join("&");

    // 1. Versuch: JSON-API
    let json_url = format!("{base_url}/search?{base_query}&format=json");
    let resp = client
        .get(&json_url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("SearXNG ({base_url}) nicht erreichbar: {e}"))?;

    let status = resp.status();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("Antwort von SearXNG konnte nicht gelesen werden: {e}"))?;

    let needs_html_fallback = matches!(status.as_u16(), 400 | 403 | 406 | 415)
        || (status.is_success() && !content_type.contains("json") && !body.trim_start().starts_with('{'));

    if status.is_success() && !needs_html_fallback {
        if let Ok(parsed) = parse_searxng_json(&body, limit) {
            return Ok(parsed);
        }
    } else if !needs_html_fallback {
        return Err(format!("SearXNG antwortete mit HTTP {status} ({base_url})."));
    }

    // 2. Versuch: HTML-Fallback (z. B. wenn `format: json` in settings.yml deaktiviert ist)
    let html_url = format!("{base_url}/search?{base_query}");
    let html_resp = client
        .get(&html_url)
        .header("Accept", "text/html,application/xhtml+xml")
        .send()
        .await
        .map_err(|e| format!("SearXNG HTML-Fallback ({base_url}) fehlgeschlagen: {e}"))?;

    if !html_resp.status().is_success() {
        return Err(format!(
            "SearXNG lieferte HTTP {} (JSON und HTML-Fallback fehlgeschlagen). Prüfe `formats` in der SearXNG settings.yml.",
            html_resp.status()
        ));
    }
    let html = html_resp
        .text()
        .await
        .map_err(|e| format!("HTML-Antwort von SearXNG konnte nicht gelesen werden: {e}"))?;
    Ok(parse_searxng_html(&html, limit))
}

// ---------- Tauri-Befehle ----------

#[tauri::command]
pub fn network_get_config() -> NetworkConfig {
    load_config()
}

#[tauri::command]
pub fn network_save_config(config: NetworkConfig) -> CmdResult<NetworkConfig> {
    let cleaned = sanitize_config(config)?;
    save_config(&cleaned)?;
    client_cache().lock().unwrap_or_else(|e| e.into_inner()).clear();
    Ok(cleaned)
}

#[tauri::command]
pub async fn network_vpn_status() -> VpnStatus {
    tokio::task::spawn_blocking(detect_vpn).await.unwrap_or_default()
}

#[tauri::command]
pub async fn network_test_proxy() -> CmdResult<ProxyTestResult> {
    let cfg = load_config();
    let vpn = detect_vpn();
    let via_proxy = cfg.proxy_enabled && !cfg.proxy_url.trim().is_empty();
    let started = Instant::now();

    let client = match build_http_client_with(&cfg, vpn.active, 10, false) {
        Ok(c) => c,
        Err(msg) => {
            return Ok(ProxyTestResult {
                ok: false,
                exit_ip: None,
                latency_ms: started.elapsed().as_millis() as u64,
                via_proxy,
                vpn_active: vpn.active,
                message: msg,
            });
        }
    };

    let resp = match client.get("https://api.ipify.org?format=json").send().await {
        Ok(r) => r,
        Err(e) => {
            return Ok(ProxyTestResult {
                ok: false,
                exit_ip: None,
                latency_ms: started.elapsed().as_millis() as u64,
                via_proxy,
                vpn_active: vpn.active,
                message: format!("Verbindungstest fehlgeschlagen: {e}"),
            });
        }
    };

    let latency_ms = started.elapsed().as_millis() as u64;
    if !resp.status().is_success() {
        return Ok(ProxyTestResult {
            ok: false,
            exit_ip: None,
            latency_ms,
            via_proxy,
            vpn_active: vpn.active,
            message: format!("Exit-IP-Dienst antwortete mit HTTP {}.", resp.status()),
        });
    }

    let exit_ip = resp
        .json::<Value>()
        .await
        .ok()
        .and_then(|v| v.get("ip").and_then(|ip| ip.as_str()).map(str::to_string));

    let route = match (via_proxy, vpn.active) {
        (true, true) => "über Proxy & aktives VPN",
        (true, false) => "über Proxy",
        (false, true) => "über aktives VPN",
        (false, false) => "direkt ohne Proxy/VPN",
    };
    let message = match &exit_ip {
        Some(ip) => format!("Verbindung erfolgreich ({route}): Exit-IP {ip} ({latency_ms} ms)."),
        None => format!("Verbindung erfolgreich ({route}, {latency_ms} ms), Exit-IP konnte nicht ausgelesen werden."),
    };

    Ok(ProxyTestResult {
        ok: true,
        exit_ip,
        latency_ms,
        via_proxy,
        vpn_active: vpn.active,
        message,
    })
}

#[tauri::command]
pub async fn searxng_detect() -> Vec<String> {
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_millis(1200))
        .no_proxy()
        .user_agent("Brise/0.5")
        .build()
    else {
        return Vec::new();
    };
    let futs = SEARXNG_LOCAL_PORTS.iter().map(|port| {
        let base = format!("http://127.0.0.1:{port}");
        probe_searxng_candidate(&client, base)
    });
    join_all(futs).await.into_iter().flatten().collect()
}

#[tauri::command]
pub async fn searxng_search(
    query: String,
    categories: Option<String>,
    max_results: Option<usize>,
) -> CmdResult<Vec<SearchResult>> {
    search_searxng(&query, categories.as_deref(), max_results.unwrap_or(8)).await
}

// ---------- Tests ----------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_local_and_lan_urls() {
        assert!(is_local_url("http://localhost:8080/search"));
        assert!(is_local_url("http://sub.localhost:3000"));
        assert!(is_local_url("http://127.0.0.1:11434/v1"));
        assert!(is_local_url("http://127.0.1.1:8080"));
        assert!(is_local_url("http://[::1]:8080/api"));
        assert!(is_local_url("::1"));
        assert!(is_local_url("http://10.0.0.42:8000"));
        assert!(is_local_url("http://192.168.1.50:8888"));
        assert!(is_local_url("http://172.16.0.1:8080"));
        assert!(is_local_url("http://172.31.255.254:8080"));
        assert!(is_local_url("http://nas.local:8080"));
        assert!(is_local_url("https://user:pass@192.168.178.20:8443/v1"));
        assert!(is_local_url("http://[fe80::1]:8080"));
        assert!(is_local_url("http://[fd12:3456::1]:8080"));

        assert!(!is_local_url("https://api.ipify.org?format=json"));
        assert!(!is_local_url("https://api.mistral.ai/v1"));
        assert!(!is_local_url("http://172.15.0.1:8080"));
        assert!(!is_local_url("http://172.32.0.1:8080"));
        assert!(!is_local_url("http://192.169.1.1:8080"));
        assert!(!is_local_url("https://localhost.example.com"));
        assert!(!is_local_url(""));
    }

    #[test]
    fn builds_proxy_env_vars_with_auth_and_no_proxy() {
        let disabled = NetworkConfig::default();
        assert!(proxy_env_vars_for(&disabled).is_empty());

        let cfg = NetworkConfig {
            proxy_enabled: true,
            proxy_url: "socks5h://127.0.0.1:9050".to_string(),
            proxy_username: "alice".to_string(),
            proxy_password: "p@ss:word".to_string(),
            bypass_local: true,
            no_proxy: "git.internal, .corp.example".to_string(),
            ..NetworkConfig::default()
        };
        let vars = proxy_env_vars_for(&cfg);
        let map: std::collections::HashMap<_, _> = vars.into_iter().collect();
        let expected_url = "socks5h://alice:p%40ss%3Aword@127.0.0.1:9050";
        assert_eq!(map.get("HTTP_PROXY").map(String::as_str), Some(expected_url));
        assert_eq!(map.get("HTTPS_PROXY").map(String::as_str), Some(expected_url));
        assert_eq!(map.get("ALL_PROXY").map(String::as_str), Some(expected_url));
        let no_proxy = map.get("NO_PROXY").expect("NO_PROXY missing");
        assert!(no_proxy.contains("localhost"));
        assert!(no_proxy.contains("127.0.0.1"));
        assert!(no_proxy.contains("::1"));
        assert!(no_proxy.contains("git.internal"));
        assert!(no_proxy.contains(".corp.example"));

        let no_bypass = NetworkConfig {
            proxy_enabled: true,
            proxy_url: "http://proxy.example:3128".to_string(),
            bypass_local: false,
            no_proxy: String::new(),
            ..NetworkConfig::default()
        };
        let vars2 = proxy_env_vars_for(&no_bypass);
        let map2: std::collections::HashMap<_, _> = vars2.into_iter().collect();
        assert_eq!(map2.get("HTTP_PROXY").map(String::as_str), Some("http://proxy.example:3128"));
        assert!(!map2.contains_key("NO_PROXY"));
    }

    #[test]
    fn vpn_kill_switch_blocks_external_but_allows_local() {
        let cfg = NetworkConfig {
            vpn_kill_switch: true,
            ..NetworkConfig::default()
        };
        let blocked = build_http_client_with(&cfg, false, 10, false);
        assert!(blocked.is_err());
        assert!(blocked.unwrap_err().contains("VPN-Kill-Switch aktiv"));

        assert!(build_http_client_with(&cfg, false, 10, true).is_ok());
        assert!(build_http_client_with(&cfg, true, 10, false).is_ok());
    }

    #[test]
    fn matches_vpn_interface_names() {
        for iface in [
            "wg0",
            "wg-mullvad",
            "tun0",
            "tap0",
            "tailscale0",
            "mullvad-de",
            "proton0",
            "nordlynx",
            "zt7n2k1",
            "ppp0",
        ] {
            assert!(is_vpn_interface_name(iface), "expected VPN interface: {iface}");
        }
        for iface in ["lo", "eth0", "enp3s0", "wlan0", "wlp2s0", "docker0", "br-1234", "veth9a1b"] {
            assert!(!is_vpn_interface_name(iface), "unexpected VPN interface: {iface}");
        }
        let status = build_vpn_status(vec!["wg-mullvad".into(), "tailscale0".into()]);
        assert!(status.active);
        assert!(status.kind.contains("Mullvad"));
        assert!(status.kind.contains("Tailscale"));
    }

    #[test]
    fn parses_searxng_json_results() {
        let payload = r#"{
            "query": "rust tauri",
            "results": [
                {
                    "title": "Tauri &amp; Rust",
                    "url": "https://v2.tauri.app/",
                    "content": "Build <b>smaller</b>, faster desktop apps.",
                    "engine": "duckduckgo"
                },
                {
                    "title": "Rust Lang",
                    "url": "https://www.rust-lang.org/",
                    "snippet": "A language empowering everyone.",
                    "engines": ["brave", "wikipedia"]
                }
            ]
        }"#;
        let res = parse_searxng_json(payload, 5).expect("valid json");
        assert_eq!(res.len(), 2);
        assert_eq!(res[0].title, "Tauri & Rust");
        assert_eq!(res[0].url, "https://v2.tauri.app/");
        assert_eq!(res[0].snippet, "Build smaller, faster desktop apps.");
        assert_eq!(res[0].engine, "duckduckgo");
        assert_eq!(res[1].engine, "brave, wikipedia");
        assert_eq!(res[1].snippet, "A language empowering everyone.");
    }

    #[test]
    fn builds_http_proxy_client_and_handles_socks_gracefully() {
        let http_proxy_cfg = NetworkConfig {
            proxy_enabled: true,
            proxy_url: "http://127.0.0.1:8118".to_string(),
            proxy_username: "u".to_string(),
            proxy_password: "p".to_string(),
            bypass_local: true,
            ..NetworkConfig::default()
        };
        assert!(build_http_client_with(&http_proxy_cfg, false, 10, false).is_ok());

        let socks_cfg = NetworkConfig {
            proxy_enabled: true,
            proxy_url: "socks5h://127.0.0.1:9050".to_string(),
            bypass_local: true,
            ..NetworkConfig::default()
        };
        // Lokale Ziele umgehen den Proxy auch bei SOCKS5-Konfiguration.
        assert!(build_http_client_with(&socks_cfg, false, 10, true).is_ok());
        // Externe Ziele liefern ohne reqwest-`socks`-Feature eine klare deutsche Fehlermeldung.
        if let Err(msg) = build_http_client_with(&socks_cfg, false, 10, false) {
            assert!(msg.contains("SOCKS-Proxy"));
            assert!(msg.contains("ALL_PROXY"));
        }
    }

    #[test]
    fn parses_searxng_html_fallback() {
        let html = r#"
        <html><body>
          <article class="result result-default category-general">
            <h3><a href="https://docs.searxng.org/?a=1&amp;b=2" rel="noreferrer">SearXNG <span class="highlight">Docs</span></a></h3>
            <p class="content">Privacy-respecting &amp; open metasearch engine.</p>
            <div class="engines"><span>duckduckgo</span><span>startpage</span></div>
          </article>
          <article class="result result-default">
            <h3><a href="https://example.org/rust">Rust Guide</a></h3>
            <p class="content">Systems programming in 2026.</p>
            <div class="engines"><span>brave</span></div>
          </article>
        </body></html>
        "#;
        let res = parse_searxng_html(html, 10);
        assert_eq!(res.len(), 2);
        assert_eq!(res[0].title, "SearXNG Docs");
        assert_eq!(res[0].url, "https://docs.searxng.org/?a=1&b=2");
        assert_eq!(res[0].snippet, "Privacy-respecting & open metasearch engine.");
        assert_eq!(res[0].engine, "duckduckgo, startpage");
        assert_eq!(res[1].title, "Rust Guide");
        assert_eq!(res[1].engine, "brave");

        let capped = parse_searxng_html(html, 1);
        assert_eq!(capped.len(), 1);

        // Case-insensitive javascript:-Links werden herausgefiltert.
        let xss = r#"<article class="result"><h3><a href="JaVaScRiPt:alert(1)">Bad</a></h3></article>"#;
        assert!(parse_searxng_html(xss, 5).is_empty());
    }

    #[test]
    fn sets_lowercase_and_uppercase_proxy_env_vars() {
        let cfg = NetworkConfig {
            proxy_enabled: true,
            proxy_url: "http://127.0.0.1:8118".to_string(),
            bypass_local: true,
            ..NetworkConfig::default()
        };
        let map: std::collections::HashMap<_, _> = proxy_env_vars_for(&cfg).into_iter().collect();
        assert_eq!(map.get("HTTP_PROXY"), map.get("http_proxy"));
        assert_eq!(map.get("HTTPS_PROXY"), map.get("https_proxy"));
        assert_eq!(map.get("ALL_PROXY"), map.get("all_proxy"));
        assert_eq!(map.get("NO_PROXY"), map.get("no_proxy"));
    }
}
