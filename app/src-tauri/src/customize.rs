//! Selbstanpassung per Chat: `brise --mcp-app` ist ein MCP-Server, über den
//! Vibe Brise verändern kann – Einstellungen, eigenes CSS, Schnellaktionen
//! und Vibes config.toml. Die laufende App beobachtet die Dateien und
//! übernimmt Änderungen sofort (Event `custom:changed`).

use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter};

use crate::installer::data_dir;

type CmdResult<T> = Result<T, String>;

fn custom_dir() -> PathBuf {
    data_dir().join("custom")
}
fn mods_dir() -> PathBuf {
    custom_dir().join("mods")
}
fn settings_file() -> PathBuf {
    custom_dir().join("settings.json")
}
fn css_file() -> PathBuf {
    custom_dir().join("custom.css")
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn mod_slug(s: &str) -> String {
    let out: String = s
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() { format!("mod-{}", now_ms() % 100_000) } else { trimmed.chars().take(40).collect() }
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ModProfile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub css: String,
    pub accent: Option<String>,
    pub font_size: Option<u32>,
    pub theme: Option<String>,
    pub quick_actions: Vec<Value>,
    pub updated_at: u64,
}

/// Schreibt eigenes CSS aus dem In-App Mod Studio direkt nach `custom/custom.css`.
#[tauri::command]
pub fn save_custom_css(css: String) -> CmdResult<()> {
    std::fs::create_dir_all(custom_dir()).map_err(|e| e.to_string())?;
    std::fs::write(css_file(), css).map_err(|e| e.to_string())
}

/// Speichert benutzerdefinierte Schnellaktionen aus dem In-App Mod Studio.
#[tauri::command]
pub fn save_quick_actions(actions: Vec<Value>) -> CmdResult<()> {
    let mut map = read_settings();
    map.insert("quickActions".into(), Value::Array(actions));
    write_settings(&map)
}

#[tauri::command]
pub fn list_mod_profiles() -> Vec<ModProfile> {
    let Ok(rd) = std::fs::read_dir(mods_dir()) else { return vec![] };
    let mut list: Vec<ModProfile> = rd
        .flatten()
        .filter(|e| e.path().extension().and_then(|x| x.to_str()) == Some("json"))
        .filter_map(|e| std::fs::read(e.path()).ok())
        .filter_map(|b| serde_json::from_slice(&b).ok())
        .collect();
    list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    list
}

#[tauri::command]
pub fn save_mod_profile(mut profile: ModProfile) -> CmdResult<ModProfile> {
    profile.name = profile.name.trim().to_string();
    if profile.name.is_empty() {
        return Err("Name des Mod-Profils fehlt".into());
    }
    if profile.id.trim().is_empty() {
        profile.id = mod_slug(&profile.name);
    } else {
        profile.id = mod_slug(&profile.id);
    }
    profile.updated_at = now_ms();
    std::fs::create_dir_all(mods_dir()).map_err(|e| e.to_string())?;
    let path = mods_dir().join(format!("{}.json", profile.id));
    std::fs::write(&path, serde_json::to_vec_pretty(&profile).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(profile)
}

#[tauri::command]
pub fn apply_mod_profile(id: String) -> CmdResult<ModProfile> {
    let safe_id = mod_slug(&id);
    let path = mods_dir().join(format!("{safe_id}.json"));
    let bytes = std::fs::read(&path).map_err(|_| "Mod-Profil nicht gefunden".to_string())?;
    let profile: ModProfile = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    save_custom_css(profile.css.clone())?;
    let mut map = read_settings();
    if !profile.quick_actions.is_empty() {
        map.insert("quickActions".into(), Value::Array(profile.quick_actions.clone()));
    }
    let overrides = map.entry("overrides").or_insert_with(|| json!({}));
    if !overrides.is_object() {
        *overrides = json!({});
    }
    if let Some(a) = &profile.accent {
        overrides["accent"] = json!(a);
    }
    if let Some(fs) = profile.font_size {
        overrides["fontSize"] = json!(fs);
    }
    if let Some(th) = &profile.theme {
        overrides["theme"] = json!(th);
    }
    write_settings(&map)?;
    Ok(profile)
}

#[tauri::command]
pub fn delete_mod_profile(id: String) -> CmdResult<()> {
    let safe_id = mod_slug(&id);
    let path = mods_dir().join(format!("{safe_id}.json"));
    if path.exists() {
        std::fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn read_settings() -> Map<String, Value> {
    std::fs::read(settings_file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write_settings(map: &Map<String, Value>) -> CmdResult<()> {
    std::fs::create_dir_all(custom_dir()).map_err(|e| e.to_string())?;
    std::fs::write(settings_file(), serde_json::to_vec_pretty(map).unwrap()).map_err(|e| e.to_string())
}

/// Zuletzt von der Oberfläche gemeldete Einstellungen (Prefs).
pub fn current_prefs() -> Value {
    read_settings().remove("current").unwrap_or(Value::Null)
}

/// Aktuelle Anpassungen für die Oberfläche.
#[tauri::command]
pub fn read_customization() -> Value {
    json!({
        "settings": read_settings(),
        "css": std::fs::read_to_string(css_file()).unwrap_or_default(),
    })
}

/// Die Oberfläche meldet Änderungen, die der Nutzer selbst macht, zurück –
/// damit Vibe den aktuellen Stand lesen kann.
#[tauri::command]
pub fn sync_prefs(prefs: Value) -> CmdResult<()> {
    let mut map = read_settings();
    map.insert("current".into(), prefs);
    // Übernommene Änderungen von Vibe sind damit erledigt.
    map.remove("overrides");
    write_settings(&map)
}

/// Beobachtet die Anpassungsdateien und meldet Änderungen an die Oberfläche.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let stamp = || {
            [settings_file(), css_file()]
                .iter()
                .map(|p| std::fs::metadata(p).and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH))
                .collect::<Vec<_>>()
        };
        let mut last = stamp();
        loop {
            std::thread::sleep(Duration::from_millis(700));
            let now = stamp();
            if now != last {
                last = now;
                let _ = app.emit("custom:changed", read_customization());
            }
        }
    });
}

// ---------- MCP-Server ----------

/// Einstellungen der Oberfläche, die Vibe ändern darf (Schlüssel → Beschreibung).
const PREFS: &[(&str, &str)] = &[
    ("theme", "\"system\", \"light\" oder \"dark\""),
    ("fontSize", "Schriftgröße der Oberfläche in px (12–18)"),
    ("notify", "Benachrichtigung, wenn eine Session im Hintergrund fertig ist (true/false)"),
    ("sttLanguage", "Sprache der Spracheingabe, z. B. \"de\" oder \"en\""),
    ("autoNarrate", "Antworten automatisch vorlesen (true/false)"),
    ("embedModel", "\"codestral-embed\" oder \"mistral-embed\""),
    ("agentSearch", "Vibe darf die semantische Suche nutzen (true/false)"),
    ("rea", "REA-Werkzeuge in Sessions mitgeben (true/false)"),
    ("autoModel", "Automatische Modellwahl (true/false)"),
    ("routing", "Objekt {simple, standard, complex} mit Vibe-Modell-Aliasen für die Auto-Wahl"),
    ("accent", "Akzentfarbe als CSS-Farbe, z. B. \"#e8590c\" (null = Standard)"),
];

/// Einstellungsbereich einer Oberflächen-Einstellung (für Team-Richtlinien).
fn pref_section(key: &str) -> &'static str {
    match key {
        "sttLanguage" | "autoNarrate" | "embedModel" | "agentSearch" | "rea" => "tools",
        "autoModel" | "routing" | "autoStrategy" | "autoBaseModel" | "taskModels" | "council" | "orchestra" | "fim" => "models",
        "sensitivityCheck" | "zdrProjects" | "zdrModel" => "privacy",
        "defaultBackend" | "enabledBackends" => "agents",
        _ => "general",
    }
}

fn tools() -> Value {
    let mut list = app_tools();
    if let Some(a) = list.as_array_mut() {
        a.extend(crate::secrets::tools());
        a.extend(crate::model3d::tools());
        a.extend(crate::orchestra::tools());
        a.extend(crate::computer::tools());
        a.extend(crate::connections::tools());
        a.extend(crate::browser::tools());
    }
    list
}

fn app_tools() -> Value {
    json!([
        {
            "name": "brise_get_settings",
            "description": "Liest die aktuellen Einstellungen der Brise-Oberfläche, das eigene CSS und die Schnellaktionen.",
            "inputSchema": { "type": "object", "properties": {} },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "brise_set_setting",
            "description": format!(
                "Ändert eine Einstellung der Brise-Oberfläche; wirkt sofort. Erlaubte Schlüssel: {}",
                PREFS.iter().map(|(k, d)| format!("{k} ({d})")).collect::<Vec<_>>().join("; ")
            ),
            "inputSchema": {
                "type": "object",
                "properties": { "key": { "type": "string", "enum": PREFS.iter().map(|(k, _)| *k).collect::<Vec<_>>() }, "value": {} },
                "required": ["key", "value"]
            }
        },
        {
            "name": "brise_set_custom_css",
            "description": "Setzt eigenes CSS für die Brise-Oberfläche (ersetzt das bisherige; leerer Text entfernt es). Wirkt sofort. \
                Farben über CSS-Variablen auf :root bzw. :root[data-theme=\"dark\"]: --bg, --sidebar, --panel, --elev, --hover, --active, --line, \
                --fg, --fg-2, --muted, --accent, --accent-soft, --ok, --warn, --bad, --code, --user, --app-font-size. \
                Bereiche tragen data-brise-Attribute: sidebar, header, conversation, composer, side-panel, terminal, user-message, assistant-message, tool-group.",
            "inputSchema": { "type": "object", "properties": { "css": { "type": "string" } }, "required": ["css"] }
        },
        {
            "name": "brise_set_quick_actions",
            "description": "Legt eigene Schnellaktionen fest, die auf der Startseite jedes Projekts als Karten erscheinen (ersetzt die bisherigen). \
                Jede Aktion: {title (max. 4 Wörter), description (ein Satz), prompt (vollständige Anweisung an den Agenten), icon (bug|test|docs|refactor|feature|explain|git|perf|security)}.",
            "inputSchema": {
                "type": "object",
                "properties": { "actions": { "type": "array", "items": { "type": "object" } } },
                "required": ["actions"]
            }
        },
        {
            "name": "brise_web_search",
            "description": "Sucht im Web über die in Brise konfigurierte SearXNG-Instanz (Einstellungen → Verbindungen → Proxy, VPN & SearXNG).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Suchanfrage" },
                    "categories": { "type": "string", "description": "Optionale Kategorie (z. B. general, it, news)" },
                    "max_results": { "type": "integer", "description": "Maximale Trefferzahl (Standard: 8)" }
                },
                "required": ["query"]
            },
            "annotations": { "readOnlyHint": true }
        },
        {
            "name": "brise_open_view",
            "description": "Öffnet automatisch eine passende Ansicht in Brise: `design` für UI-Entwürfe/Design-Vorschau, `3d` für 3D-Modelle, `swarm` für Swarm oder `chat` für Code.",
            "inputSchema": {
                "type": "object",
                "properties": { "view": { "type": "string", "enum": ["chat", "design", "3d", "swarm"] } },
                "required": ["view"]
            }
        },
        {
            "name": "brise_set_autonomy",
            "description": "Das Modell entscheidet selbst, ob es für eine komplexe mehrstufige Aufgabe den autonomen Modus (inkl. optionaler mehrstufiger Goal-Schleife) aktivieren oder wieder deaktivieren möchte.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "enabled": { "type": "boolean", "description": "true zum Aktivieren, false zum Beenden" },
                    "reason": { "type": "string", "description": "Kurze Begründung für den Nutzer" },
                    "goal": { "type": "string", "description": "Optionales Ziel, das über mehrere autonome Runden geprüft zu Ende geführt werden soll" }
                },
                "required": ["enabled"]
            }
        },
        {
            "name": "brise_set_vibe_config",
            "description": "Ändert einen Eintrag in Vibes config.toml (z. B. default_agent, auto_compact_threshold, enable_subagents, disabled_skills). \
                key ist ein Pfad wie [\"enable_subagents\"] oder [\"tools\",\"bash\",\"allowlist\"]; value null entfernt den Eintrag. \
                Gilt für neue Sessions.",
            "inputSchema": {
                "type": "object",
                "properties": { "key": { "type": "array", "items": { "type": "string" } }, "value": {} },
                "required": ["key", "value"]
            }
        }
    ])
}

pub fn invoke_app_tool(name: &str, args: &Value) -> CmdResult<String> {
    call_tool(name, args)
}

fn call_tool(name: &str, args: &Value) -> CmdResult<String> {
    if let Some(result) = crate::secrets::call_tool(name, args) {
        return result;
    }
    if let Some(result) = crate::orchestra::call_tool(name, args) {
        return result;
    }
    if let Some(result) = crate::connections::call_tool(name, args) {
        return result;
    }
    match name {
        "brise_browser_open" => {
            let url = args["url"].as_str().map(str::trim).filter(|s| !s.is_empty()).ok_or("url fehlt")?;
            let mut map = read_settings();
            map.insert(
                "browserOpen".into(),
                json!({ "url": url, "seq": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0) }),
            );
            write_settings(&map)?;
            Ok(format!("Im eingebauten Browser von Brise geöffnet: {url}"))
        }
        "brise_get_settings" => {
            let custom = read_customization();
            Ok(serde_json::to_string_pretty(&custom).unwrap())
        }
        "brise_set_setting" => {
            let key = args["key"].as_str().ok_or("key fehlt")?;
            if !PREFS.iter().any(|(k, _)| *k == key) {
                return Err(format!("Unbekannte Einstellung {key}"));
            }
            crate::policy::check_section(pref_section(key))?;
            let mut map = read_settings();
            let overrides = map.entry("overrides").or_insert_with(|| json!({}));
            if !overrides.is_object() {
                *overrides = json!({});
            }
            overrides[key] = args["value"].clone();
            write_settings(&map)?;
            Ok(format!("{key} gesetzt – Brise übernimmt es sofort."))
        }
        "brise_set_custom_css" => {
            let css = args["css"].as_str().unwrap_or("");
            std::fs::create_dir_all(custom_dir()).map_err(|e| e.to_string())?;
            std::fs::write(css_file(), css).map_err(|e| e.to_string())?;
            Ok(if css.trim().is_empty() { "Eigenes CSS entfernt.".into() } else { "CSS gesetzt – sofort sichtbar.".into() })
        }
        "brise_set_quick_actions" => {
            let actions = args["actions"].as_array().ok_or("actions muss eine Liste sein")?;
            let mut map = read_settings();
            map.insert("quickActions".into(), Value::Array(actions.clone()));
            write_settings(&map)?;
            Ok(format!("{} Schnellaktionen gespeichert.", actions.len()))
        }
        "brise_web_search" => {
            let query = args["query"].as_str().map(str::trim).filter(|s| !s.is_empty()).ok_or("query fehlt")?.to_string();
            let categories = args["categories"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
            let max_results = args["max_results"].as_u64().unwrap_or(8).clamp(1, 20) as usize;
            let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|e| e.to_string())?;
            let results = rt.block_on(crate::network::search_searxng(&query, categories.as_deref(), max_results))?;
            if results.is_empty() {
                return Ok(format!("Keine SearXNG-Treffer für „{query}“."));
            }
            let lines: Vec<String> = results
                .into_iter()
                .enumerate()
                .map(|(i, r)| {
                    let eng = if r.engine.is_empty() { String::new() } else { format!(" [{}]", r.engine) };
                    let snip = if r.snippet.is_empty() { String::new() } else { format!("\n   {}", r.snippet) };
                    format!("{}. {}{}\n   {}{}", i + 1, r.title, eng, r.url, snip)
                })
                .collect();
            Ok(lines.join("\n\n"))
        }
        "brise_open_view" => {
            let view = args["view"].as_str().map(str::trim).unwrap_or("");
            if !matches!(view, "chat" | "design" | "3d" | "swarm") {
                return Err(format!("Unbekannte Ansicht: {view}"));
            }
            let mut map = read_settings();
            map.insert("openView".into(), json!({ "view": view, "seq": now_ms() }));
            write_settings(&map)?;
            Ok(format!("Ansicht „{view}“ in Brise geöffnet."))
        }
        "brise_set_autonomy" => {
            let enabled = args["enabled"].as_bool().unwrap_or(false);
            let reason = args["reason"].as_str().map(str::trim).unwrap_or("");
            let goal = args["goal"].as_str().map(str::trim).filter(|s| !s.is_empty());
            let mut map = read_settings();
            map.insert(
                "modelAutonomy".into(),
                json!({
                    "enabled": enabled,
                    "reason": reason,
                    "goal": goal,
                    "seq": now_ms(),
                }),
            );
            write_settings(&map)?;
            Ok(if enabled {
                format!("Autonome Ausführung durch das Modell aktiviert{}.", if reason.is_empty() { String::new() } else { format!(": {reason}") })
            } else {
                "Autonome Ausführung beendet.".into()
            })
        }
        "brise_set_vibe_config" => {
            let key: Vec<String> = args["key"].as_array().ok_or("key fehlt")?.iter().filter_map(|k| k.as_str().map(str::to_string)).collect();
            if key.first().map(String::as_str) == Some("bypass_tool_permissions") {
                return Err("Freigaben abschalten geht nur in den Einstellungen von Brise, nicht per Chat.".into());
            }
            crate::config::write_config_value(key.clone(), args["value"].clone())?;
            Ok(format!("{} in config.toml geändert – gilt für neue Sessions.", key.join(".")))
        }
        other => Err(format!("Unbekanntes Werkzeug {other}")),
    }
}

/// `brise --mcp-app`: MCP-Server (stdio) für die Selbstanpassung.
pub fn run_mcp_server() {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(id) = msg.get("id").cloned() else { continue };
        let reply = match msg["method"].as_str().unwrap_or("") {
            "initialize" => json!({ "result": {
                "protocolVersion": msg["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"),
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "brise-app", "version": env!("CARGO_PKG_VERSION") },
                "instructions": format!(
                    "Werkzeuge, mit denen du die Desktop-App Brise selbst anpasst, wenn der Nutzer das im Chat wünscht. {} {}{}{}",
                    crate::secrets::MCP_INSTRUCTIONS,
                    crate::model3d::MCP_INSTRUCTIONS,
                    if crate::orchestra::tools().is_empty() { String::new() } else { format!(" {}", crate::orchestra::MCP_INSTRUCTIONS) },
                    if crate::connections::tools().is_empty() { String::new() } else { format!(" {}", crate::connections::MCP_INSTRUCTIONS) }
                ) + &if crate::computer::tools().is_empty() { String::new() } else { format!(" {}", crate::computer::MCP_INSTRUCTIONS) }
            }}),
            "ping" => json!({ "result": {} }),
            "tools/list" => json!({ "result": { "tools": tools() } }),
            "tools/call" => {
                let p = &msg["params"];
                let (name, args) = (p["name"].as_str().unwrap_or(""), &p["arguments"]);
                // Werkzeuge mit Bildern liefern MCP-Inhalte statt Text.
                let rich = crate::model3d::call_tool(name, args).or_else(|| crate::computer::call_tool(name, args));
                match rich.unwrap_or_else(|| call_tool(name, args).map(|text| vec![json!({ "type": "text", "text": text })])) {
                    Ok(content) => json!({ "result": { "content": content } }),
                    Err(e) => json!({ "result": { "content": [{ "type": "text", "text": e }], "isError": true } }),
                }
            }
            m => json!({ "error": { "code": -32601, "message": format!("Unbekannte Methode {m}") } }),
        };
        let mut out = reply;
        out["jsonrpc"] = json!("2.0");
        out["id"] = id;
        let _ = writeln!(stdout, "{out}");
        let _ = stdout.flush();
    }
}

/// MCP-Eintrag für jede Session; Projekt und Session-Kennung für die Secrets,
/// Kanal zur App für die Master-Session (`parent` = Untersession dieser Session).
pub fn mcp_entry(cwd: &str, tag: &str, parent: Option<&str>) -> Option<Value> {
    let exe = std::env::current_exe().ok()?;
    let mut env = crate::agent::child_env();
    env.extend(crate::secrets::mcp_env(cwd, tag));
    env.extend(crate::orchestra::mcp_env(tag.strip_prefix("s:"), parent));
    Some(json!({ "name": "brise-app", "command": exe.display().to_string(), "args": ["--mcp-app"], "env": env }))
}
