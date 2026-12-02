//! Brises eigener, eingebauter Agent-Harness (`brise --harness-acp`).
//!
//! Spricht direkt das Agent Client Protocol (ACP, JSON-RPC 2.0 über stdio),
//! sodass Brise ohne Installation externer Harnesses (wie Vibe, Claude Code,
//! Codex oder Gemini CLI) sofort eigenständig mit jedem konfigurierten Anbieter
//! oder lokalen Modellserver (Ollama, LM Studio, vLLM, Unsloth Studio, llama.cpp,
//! OpenAI, Anthropic, Mistral, Gemini, Cortecs, OpenRouter …) arbeiten kann.
//!
//! Externe Harnesses bleiben optional installierbar und jederzeit als Alternative
//! oder Fundament wählbar.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ignore::WalkBuilder;
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, oneshot, Mutex as AsyncMutex};

use crate::installer::data_dir;
use crate::providers::{self, Provider, ANTHROPIC, CORTECS, GEMINI, MISTRAL, OPENAI};

const MAX_TOOL_STEPS: usize = 32;
const MAX_READ_BYTES: usize = 48_000;
const MAX_TOOL_OUTPUT_CHARS: usize = 24_000;

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// ISO-8601-Zeitstempel (UTC) aus Unix-Millisekunden, ohne Zusatz-Crate.
fn iso_now() -> String {
    format_epoch_iso(now_ms() / 1000)
}

fn format_epoch_iso(secs: u64) -> String {
    // Civil-Date-Algorithmus nach Howard Hinnant.
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let h = rem / 3600;
    let m = (rem % 3600) / 60;
    let s = rem % 60;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let yr = if mo <= 2 { y + 1 } else { y };
    format!("{yr:04}-{mo:02}-{d:02}T{h:02}:{m:02}:{s:02}Z")
}

fn random_id(prefix: &str) -> String {
    let mut b = [0u8; 8];
    let _ = getrandom::fill(&mut b);
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{prefix}-{hex}")
}

fn sessions_dir() -> PathBuf {
    data_dir().join("harness-sessions")
}

fn safe_session_file(id: &str) -> Option<PathBuf> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return None;
    }
    Some(sessions_dir().join(format!("{id}.json")))
}

// ---------- Datenmodell ----------

#[derive(Serialize, Deserialize, Clone, Debug)]
struct ToolCallRecord {
    id: String,
    name: String,
    arguments: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "role", rename_all = "snake_case")]
enum ChatMessage {
    User {
        text: String,
    },
    Assistant {
        text: String,
        #[serde(default)]
        thought: String,
        #[serde(default)]
        tool_calls: Vec<ToolCallRecord>,
    },
    Tool {
        tool_call_id: String,
        name: String,
        content: String,
    },
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct HarnessSession {
    session_id: String,
    cwd: String,
    title: String,
    created_at: String,
    updated_at: String,
    model: String,
    mode: String,
    thinking: String,
    #[serde(default)]
    messages: Vec<ChatMessage>,
}

impl HarnessSession {
    fn save(&self) {
        let Some(path) = safe_session_file(&self.session_id) else { return };
        let _ = std::fs::create_dir_all(sessions_dir());
        let tmp = path.with_extension("json.tmp");
        if let Ok(bytes) = serde_json::to_vec_pretty(self) {
            if std::fs::write(&tmp, bytes).is_ok() {
                let _ = std::fs::rename(&tmp, &path);
            }
        }
    }

    fn load(id: &str) -> Option<Self> {
        let path = safe_session_file(id)?;
        let bytes = std::fs::read(path).ok()?;
        serde_json::from_slice(&bytes).ok()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionMeta {
    session_id: String,
    cwd: String,
    title: String,
    updated_at: String,
}

fn list_stored_sessions(cwd_filter: Option<&str>) -> Vec<Value> {
    let Ok(rd) = std::fs::read_dir(sessions_dir()) else { return vec![] };
    let mut out = Vec::new();
    for entry in rd.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(bytes) = std::fs::read(&p) else { continue };
        // Nur Metadaten deserialisieren, damit lange Nachrichtenverläufe nicht in den RAM geladen werden.
        let Ok(s) = serde_json::from_slice::<SessionMeta>(&bytes) else { continue };
        if let Some(filter) = cwd_filter {
            if !filter.is_empty() && s.cwd != filter {
                continue;
            }
        }
        out.push(json!({
            "sessionId": s.session_id,
            "cwd": s.cwd,
            "title": s.title,
            "updatedAt": s.updated_at,
        }));
    }
    out.sort_by(|a, b| b["updatedAt"].as_str().unwrap_or("").cmp(a["updatedAt"].as_str().unwrap_or("")));
    out
}

// ---------- Modell-Katalog über alle nutzbaren Anbieter ----------

#[derive(Clone, Debug)]
struct ModelOption {
    value: String,
    name: String,
}

fn flagship_models_for(provider_id: &str) -> &'static [&'static str] {
    match provider_id {
        ANTHROPIC => &["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5"],
        OPENAI => &["gpt-4.1", "gpt-4.1-mini", "o4-mini"],
        MISTRAL => &["devstral-medium-latest", "mistral-large-latest", "mistral-medium-latest", "mistral-small-latest"],
        GEMINI => &["gemini-2.5-pro", "gemini-2.5-flash"],
        _ => &[],
    }
}

async fn discover_models() -> Vec<ModelOption> {
    let mut options = Vec::new();
    let mut seen = HashSet::new();
    let usable: Vec<Provider> = providers::all().into_iter().filter(providers::usable).collect();

    for p in &usable {
        let mut names: Vec<String> = Vec::new();
        for m in &p.vibe_models {
            if !m.trim().is_empty() {
                names.push(m.trim().to_string());
            }
        }
        let mut cached = providers::cached_models(&p.id);
        // Für lokale Server (Ollama, LM Studio, vLLM, Unsloth Studio, llama.cpp) bei Bedarf kurz live fragen.
        if cached.is_empty() && p.is_local() {
            if let Ok(Ok((_, live))) = tokio::time::timeout(
                Duration::from_millis(1200),
                providers::list_models_for(p, providers::read_key(&p.id).as_deref()),
            )
            .await
            {
                cached = live;
            }
        }
        if p.kind == CORTECS {
            let cs = crate::cortecs::settings();
            if !cs.chat_model.trim().is_empty() {
                names.push(cs.chat_model);
            }
            if !cs.decision_model.trim().is_empty() {
                names.push(cs.decision_model);
            }
        }
        for &flag in flagship_models_for(&p.id) {
            names.push(flag.to_string());
        }
        for m in cached {
            if !providers::is_non_chat_model(&m) {
                names.push(m);
            }
        }
        if !p.test_model.trim().is_empty() {
            names.push(p.test_model.trim().to_string());
        }
        for m in names {
            let value = format!("{}/{m}", p.id);
            if seen.insert(value.clone()) {
                options.push(ModelOption { value, name: format!("{m} · {}", p.name) });
            }
        }
    }

    if options.is_empty() {
        options.push(ModelOption {
            value: "none".into(),
            name: "Kein Anbieter eingerichtet (Einstellungen → Anbieter)".into(),
        });
    }
    options
}

/// Prüft für `backends.rs`, ob mindestens ein Anbieter oder lokaler Modellserver nutzbar ist.
pub fn probe_auth_status() -> Value {
    let usable: Vec<Provider> = providers::all().into_iter().filter(providers::usable).collect();
    if usable.is_empty() {
        return json!({
            "authenticated": true,
            "label": "Bereit (Anbieter hinzufügen)",
            "detail": "Einstellungen → Anbieter & Schlüssel oder Verbindungen (Ollama, Unsloth, vLLM …)"
        });
    }
    let names: Vec<String> = usable.iter().take(3).map(|p| p.name.clone()).collect();
    let suffix = if usable.len() > 3 { format!(" +{}", usable.len() - 3) } else { String::new() };
    json!({
        "authenticated": true,
        "label": format!("{} Anbieter bereit", usable.len()),
        "detail": format!("{}{suffix}", names.join(", "))
    })
}

fn modes_payload(current: &str) -> Value {
    let active = if current == "plan" { "plan" } else { "default" };
    json!({
        "currentModeId": active,
        "availableModes": [
            { "id": "default", "name": "Standard", "description": "Standard-Modus: Das Modell entscheidet bei Bedarf selbst, wann es für mehrstufige Aufgaben autonom ausführt." },
            { "id": "plan", "name": "Planen", "description": "Nur lesender Zugriff für Analyse, Architektur und Planung." }
        ]
    })
}

fn config_options_payload(models: &[ModelOption], current_model: &str, current_thinking: &str) -> Value {
    let model_opts: Vec<Value> = models.iter().map(|m| json!({ "value": m.value, "name": m.name })).collect();
    let current = if models.iter().any(|m| m.value == current_model) {
        current_model.to_string()
    } else {
        models.first().map(|m| m.value.clone()).unwrap_or_else(|| "none".into())
    };
    json!([
        {
            "id": "model",
            "name": "Modell",
            "category": "model",
            "type": "select",
            "currentValue": current,
            "options": model_opts
        },
        {
            "id": "thinking",
            "name": "Denktiefe",
            "category": "thought_level",
            "type": "select",
            "currentValue": current_thinking,
            "options": [
                { "value": "off", "name": "Aus" },
                { "value": "low", "name": "Niedrig" },
                { "value": "medium", "name": "Mittel" },
                { "value": "high", "name": "Hoch" },
                { "value": "max", "name": "Maximal" }
            ]
        }
    ])
}

// ---------- RPC-Helfer ----------

#[derive(Clone)]
struct RpcOut {
    tx: mpsc::UnboundedSender<String>,
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<Value>>>>,
    next_req: Arc<AtomicU64>,
}

impl RpcOut {
    fn send_json(&self, v: Value) {
        if let Ok(line) = serde_json::to_string(&v) {
            let _ = self.tx.send(line);
        }
    }

    fn respond_ok(&self, id: Value, result: Value) {
        self.send_json(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    }

    fn respond_err(&self, id: Value, code: i64, message: impl Into<String>) {
        self.send_json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": message.into() }
        }));
    }

    fn notify(&self, method: &str, params: Value) {
        self.send_json(json!({ "jsonrpc": "2.0", "method": method, "params": params }));
    }

    fn session_update(&self, session_id: &str, update: Value) {
        self.notify("session/update", json!({ "sessionId": session_id, "update": update }));
    }

    async fn request_client(&self, method: &str, params: Value) -> Result<Value, String> {
        let id_str = format!("h-{}", self.next_req.fetch_add(1, Ordering::SeqCst) + 1);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).insert(id_str.clone(), tx);
        self.send_json(json!({ "jsonrpc": "2.0", "id": id_str, "method": method, "params": params }));
        rx.await.map_err(|_| "Client hat nicht geantwortet".to_string())
    }
}

// ---------- Laufzeit-Zustand ----------

struct LiveSession {
    data: HarnessSession,
    cancel: Arc<AtomicBool>,
    always_allow: HashSet<String>,
    /// Vom Modell selbst aktivierter autonomer Ausführungsmodus für mehrstufige Aufgaben.
    model_autonomous: bool,
}

#[derive(Clone)]
struct HarnessState {
    sessions: Arc<AsyncMutex<HashMap<String, Arc<AsyncMutex<LiveSession>>>>>,
    /// Lock-freie Cancel-Flags je Session, damit `session/cancel` nie auf einen Session-Lock warten muss.
    cancels: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    out: RpcOut,
}

// ---------- System-Prompt & Skills ----------

fn load_workspace_instructions(cwd: &str) -> String {
    let root = Path::new(cwd);
    let mut parts = Vec::new();
    for rel in ["AGENTS.md", "CLAUDE.md", ".brise/instructions.md"] {
        let p = root.join(rel);
        if let Ok(text) = std::fs::read_to_string(&p) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                let capped: String = trimmed.chars().take(6000).collect();
                parts.push(format!("### {rel}\n{capped}"));
            }
        }
    }
    parts.join("\n\n")
}

fn load_skill_summaries(cwd: &str) -> String {
    let mut dirs_to_scan = vec![data_dir().join("skills")];
    if !cwd.is_empty() {
        dirs_to_scan.push(Path::new(cwd).join(".agents").join("skills"));
    }
    let mut items = Vec::new();
    for base in dirs_to_scan {
        let Ok(rd) = std::fs::read_dir(base) else { continue };
        for entry in rd.flatten() {
            let skill_file = entry.path().join("SKILL.md");
            if let Ok(text) = std::fs::read_to_string(&skill_file) {
                let mut name = entry.file_name().to_string_lossy().to_string();
                let mut desc = String::new();
                for line in text.lines().take(12) {
                    if let Some(v) = line.strip_prefix("name:") {
                        name = v.trim().trim_matches('"').to_string();
                    } else if let Some(v) = line.strip_prefix("description:") {
                        desc = v.trim().trim_matches('"').to_string();
                    }
                }
                items.push(format!("- {name} ({}): {desc}", skill_file.display()));
            }
        }
    }
    if items.is_empty() {
        String::new()
    } else {
        format!("Verfügbare Skills (lies bei Bedarf die zugehörige SKILL.md mit read_file):\n{}", items.join("\n"))
    }
}

fn build_system_prompt(cwd: &str, mode: &str) -> String {
    let mut prompt = format!(
        "Du bist der eingebaute Coding-Agent von Brise (Brise Native Harness).\n\
         Arbeitsverzeichnis: {cwd}\n\
         Betriebssystem: {}\n\
         Modus: {mode}\n\n\
         Arbeitsweise:\n\
         - Antworte in der Sprache der Nutzernachricht (Standard: Deutsch).\n\
         - Lies relevante Dateien vor Änderungen mit read_file, list_dir oder search_files.\n\
         - Nutze edit_file für präzise Änderungen und write_file für neue oder vollständig überarbeitete Dateien.\n\
         - Halte bei mehrstufigen Aufgaben deinen Plan mit update_plan aktuell.\n\
         - Parallele Subagents: Mit `spawn_subagent(name, role, task)` kannst du nativ spezialisierte Subagents (Rollen: `explore`, `researcher`, `coder`, `reviewer`) parallel starten – besonders im Ultra-Modus oder bei größeren Codebase-Analysen und Reviews.\n\
         - Design & 3D automatisch öffnen: Wenn der Nutzer eine UI-/Design-Vorschau oder 3D-Modellierung wünscht, öffne mit `brise_open_view(view: \"design\" | \"3d\")` automatisch die passende Arbeitsansicht.\n\
         - Modell-gesteuerte Autonomie: Es gibt keinen manuellen Autonom-Schalter – du entscheidest selbst! Wenn eine Aufgabe mehrere zusammenhängende Schritte (Änderungen, Tests, Build-Fixes) erfordert, aktiviere mit `set_autonomy(enabled: true, reason: ...)` selbstständig die autonome Ausführung ohne ständige Einzelrückfragen. Schalte sie mit `set_autonomy(enabled: false)` wieder ab, sobald der autonome Block fertig ist oder bevor du potenziell riskante/destruktive Befehle ausführst.\n\\
         - Prüfe deine Änderungen wenn möglich mit run_shell (Build, Tests, Typecheck) und fasse knapp zusammen, was du geändert und geprüft hast.\n\
         - Im Modus `plan` darfst du nur lesen und analysieren, keine Dateien schreiben oder verändernde Befehle ausführen.",
        std::env::consts::OS
    );
    let inst = load_workspace_instructions(cwd);
    if !inst.is_empty() {
        prompt.push_str("\n\nProjekt-Anweisungen:\n");
        prompt.push_str(&inst);
    }
    let skills = load_skill_summaries(cwd);
    if !skills.is_empty() {
        prompt.push_str("\n\n");
        prompt.push_str(&skills);
    }
    prompt
}

// ---------- Werkzeug-Definitionen ----------

fn tool_definitions_for(allow_subagent: bool, read_only: bool) -> Vec<Value> {
    let mut defs = vec![
        json!({
            "name": "read_file",
            "description": "Liest eine Textdatei (relativ zum Projektordner oder absolut) mit Zeilennummern.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Dateipfad relativ zum Arbeitsverzeichnis oder absolut" },
                    "start_line": { "type": "integer", "description": "Optionale Startzeile (1-basiert)" },
                    "limit": { "type": "integer", "description": "Optionale maximale Zeilenanzahl (Standard: 300)" }
                },
                "required": ["path"]
            }
        }),
        json!({
            "name": "list_dir",
            "description": "Listet Dateien und Unterordner im Projekt auf (ignoriert .git, node_modules, target).",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Optionaler Unterordner (Standard: Projektroot)" },
                    "max_depth": { "type": "integer", "description": "Maximale Tiefe (Standard: 3)" }
                }
            }
        }),
        json!({
            "name": "search_files",
            "description": "Durchsucht Projektdateien nach einem Text oder regulären Ausdruck.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Suchbegriff oder Regex" },
                    "path": { "type": "string", "description": "Optionaler Unterordner" },
                    "case_sensitive": { "type": "boolean", "description": "Groß-/Kleinschreibung beachten (Standard: false)" }
                },
                "required": ["query"]
            }
        }),
        json!({
            "name": "web_search",
            "description": "Sucht im Web über die konfigurierte SearXNG-Instanz (Einstellungen → Verbindungen → Proxy, VPN & SearXNG) nach aktuellen Informationen und Dokumentationen.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Suchbegriff" },
                    "categories": { "type": "string", "description": "Optionale SearXNG-Kategorie (z. B. general, it, science, news)" },
                    "max_results": { "type": "integer", "description": "Maximale Trefferzahl (Standard: 8)" }
                },
                "required": ["query"]
            }
        }),
        json!({
            "name": "web_fetch",
            "description": "Ruft eine HTTP(S)-Seite oder lokale API ab und liefert Titel und lesbaren Text.",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "Ziel-URL (http:// oder https://)" }
                },
                "required": ["url"]
            }
        }),
    ];
    if !read_only {
        defs.extend([
            json!({
                "name": "write_file",
                "description": "Erstellt eine neue Datei oder überschreibt eine bestehende Datei vollständig.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Dateipfad" },
                        "content": { "type": "string", "description": "Vollständiger Dateiinhalt" }
                    },
                    "required": ["path", "content"]
                }
            }),
            json!({
                "name": "edit_file",
                "description": "Ersetzt einen exakten Textabschnitt in einer bestehenden Datei.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Dateipfad" },
                        "old_text": { "type": "string", "description": "Exakter bestehender Text, der ersetzt wird" },
                        "new_text": { "type": "string", "description": "Neuer Ersatztext" },
                        "replace_all": { "type": "boolean", "description": "Alle Vorkommen ersetzen (Standard: false)" }
                    },
                    "required": ["path", "old_text", "new_text"]
                }
            }),
            json!({
                "name": "run_shell",
                "description": "Führt einen Shell-Befehl im Projektordner aus (z. B. Tests, Build, git status).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "description": "Shell-Befehl" },
                        "cwd": { "type": "string", "description": "Optionales Arbeitsverzeichnis" },
                        "timeout_secs": { "type": "integer", "description": "Timeout in Sekunden (5–300, Standard: 60)" }
                    },
                    "required": ["command"]
                }
            }),
        ]);
    }
    if allow_subagent {
        defs.extend([
            json!({
                "name": "spawn_subagent",
                "description": "Startet nativ einen spezialisierten Subagenten mit eigenem Kontext. Mehrere spawn_subagent-Aufrufe in einem Schritt laufen automatisch parallel.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "name": { "type": "string", "description": "Kurzer sprechender Name (z. B. explorer, reviewer, fixer)" },
                        "role": { "type": "string", "enum": ["explore", "researcher", "coder", "reviewer"], "description": "Rolle: explore/researcher/reviewer sind lesend, coder darf ändern" },
                        "task": { "type": "string", "description": "Klare, vollständige Aufgabenbeschreibung für den Subagenten" },
                        "model": { "type": "string", "description": "Optionales Modell (anbieter/modell), sonst Session-Modell" }
                    },
                    "required": ["name", "role", "task"]
                }
            }),
            json!({
                "name": "set_autonomy",
                "description": "Aktiviert oder deaktiviert die autonome Ausführung für diese Session. Nutze dies eigenständig bei mehrstufigen Entwicklungs-, Refactoring- oder Debugging-Aufgaben, damit Änderungen und Tests flüssig ohne Einzelrückfragen durchlaufen.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "enabled": { "type": "boolean", "description": "true zum Aktivieren, false zum Beenden der autonomen Ausführung" },
                        "reason": { "type": "string", "description": "Kurze Begründung für den Nutzer" }
                    },
                    "required": ["enabled"]
                }
            }),
            json!({
                "name": "update_plan",
                "description": "Aktualisiert die sichtbare ToDo-/Plan-Liste in Brise.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "entries": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "content": { "type": "string" },
                                    "status": { "type": "string", "enum": ["pending", "in_progress", "completed"] },
                                    "priority": { "type": "string", "enum": ["high", "medium", "low"] }
                                },
                                "required": ["content", "status"]
                            }
                        }
                    },
                    "required": ["entries"]
                }
            }),
            json!({
                "name": "brise_browser_open",
                "description": "Öffnet eine URL direkt im eingebauten Browser-Panel von Brise.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "url": { "type": "string", "description": "URL oder relative HTML-Datei" }
                    },
                    "required": ["url"]
                }
            }),
            json!({
                "name": "brise_open_view",
                "description": "Öffnet automatisch eine passende Arbeitsansicht in Brise (z. B. `design` für UI-Entwürfe, `3d` für 3D-Modelle, `swarm` oder `chat`).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "view": { "type": "string", "enum": ["chat", "design", "3d", "swarm"] }
                    },
                    "required": ["view"]
                }
            }),
            json!({
                "name": "brise_set_custom_css",
                "description": "Ändert das Live-CSS der Brise-Oberfläche sofort.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "css": { "type": "string", "description": "CSS-Code (leer entfernt eigenes CSS)" }
                    },
                    "required": ["css"]
                }
            }),
        ]);
        if !crate::connections::all().is_empty() {
            defs.push(json!({
                "name": "list_connections",
                "description": "Listet konfigurierte SSH-Worker-Verbindungen (inkl. GPU & Status).",
                "parameters": { "type": "object", "properties": {} }
            }));
            defs.push(json!({
                "name": "ssh_exec",
                "description": "Führt einen Befehl auf einem konfigurierten SSH-Worker aus.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "connection": { "type": "string", "description": "ID oder Name der SSH-Verbindung" },
                        "command": { "type": "string", "description": "Remote-Shell-Befehl" },
                        "cwd": { "type": "string", "description": "Optionales Remote-Verzeichnis" }
                    },
                    "required": ["connection", "command"]
                }
            }));
        }
    }
    defs
}

fn openai_tools_for(allow_subagent: bool, read_only: bool) -> Value {
    Value::Array(
        tool_definitions_for(allow_subagent, read_only)
            .into_iter()
            .map(|d| json!({ "type": "function", "function": d }))
            .collect(),
    )
}

fn anthropic_tools_for(allow_subagent: bool, read_only: bool) -> Value {
    Value::Array(
        tool_definitions_for(allow_subagent, read_only)
            .into_iter()
            .map(|d| {
                json!({
                    "name": d["name"],
                    "description": d["description"],
                    "input_schema": d["parameters"]
                })
            })
            .collect(),
    )
}

fn is_mutating_tool(name: &str) -> bool {
    matches!(name, "write_file" | "edit_file" | "run_shell" | "ssh_exec" | "brise_set_custom_css")
}

fn tool_kind(name: &str) -> &'static str {
    match name {
        "read_file" | "list_dir" => "read",
        "search_files" | "web_search" => "search",
        "write_file" | "edit_file" => "edit",
        "run_shell" | "ssh_exec" => "execute",
        "web_fetch" | "brise_browser_open" => "fetch",
        "update_plan" | "set_autonomy" => "think",
        _ => "other",
    }
}

fn tool_title(name: &str, args: &Value) -> String {
    match name {
        "read_file" => format!("Lesen: {}", args["path"].as_str().unwrap_or("")),
        "write_file" => format!("Schreiben: {}", args["path"].as_str().unwrap_or("")),
        "edit_file" => format!("Bearbeiten: {}", args["path"].as_str().unwrap_or("")),
        "list_dir" => format!("Ordner: {}", args["path"].as_str().filter(|s| !s.is_empty()).unwrap_or(".")),
        "search_files" => format!("Suche: {}", args["query"].as_str().unwrap_or("")),
        "run_shell" => {
            let cmd = args["command"].as_str().unwrap_or("");
            let short: String = cmd.chars().take(60).collect();
            format!("Shell: {short}")
        }
        "update_plan" => "Plan aktualisieren".into(),
        "set_autonomy" => {
            if args["enabled"].as_bool().unwrap_or(false) {
                "Autonome Ausführung aktivieren".into()
            } else {
                "Autonome Ausführung beenden".into()
            }
        }
        "web_search" => format!("SearXNG-Suche: {}", args["query"].as_str().unwrap_or("")),
        "web_fetch" => format!("Abruf: {}", args["url"].as_str().unwrap_or("")),
        "brise_browser_open" => format!("Browser: {}", args["url"].as_str().unwrap_or("")),
        "brise_open_view" => format!("Ansicht öffnen: {}", args["view"].as_str().unwrap_or("")),
        "spawn_subagent" => format!("Subagent @{} ({})", args["name"].as_str().unwrap_or("worker"), args["role"].as_str().unwrap_or("explore")),
        "ssh_exec" => format!("SSH ({}): {}", args["connection"].as_str().unwrap_or(""), args["command"].as_str().unwrap_or("").chars().take(48).collect::<String>()),
        other => other.to_string(),
    }
}

fn resolve_path(cwd: &str, raw: &str) -> PathBuf {
    let p = Path::new(raw);
    let joined = if p.is_absolute() { p.to_path_buf() } else { Path::new(cwd).join(p) };
    // Normale `..`-Bereinigung ohne Dateisystemzwang (funktioniert auch für neue Dateien).
    let mut clean = PathBuf::new();
    for c in joined.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                clean.pop();
            }
            other => clean.push(other.as_os_str()),
        }
    }
    clean
}

fn truncate_chars(s: &str, max: usize) -> String {
    let mut out: String = s.chars().take(max).collect();
    if s.chars().count() > max {
        out.push_str("\n… (gekürzt)");
    }
    out
}

struct ToolOutcome {
    text: String,
    ok: bool,
    diff: Option<(String, Option<String>, String)>,
}

async fn execute_tool(
    name: &str,
    args: &Value,
    cwd: &str,
    session_id: &str,
    out: &RpcOut,
    cancel: &Arc<AtomicBool>,
) -> ToolOutcome {
    match name {
        "read_file" => {
            let raw = args["path"].as_str().unwrap_or("").trim();
            if raw.is_empty() {
                return ToolOutcome { text: "Fehler: path fehlt".into(), ok: false, diff: None };
            }
            let path = resolve_path(cwd, raw);
            match std::fs::read_to_string(&path) {
                Ok(text) => {
                    let start = args["start_line"].as_u64().unwrap_or(1).max(1) as usize;
                    let limit = args["limit"].as_u64().unwrap_or(300).clamp(1, 2000) as usize;
                    let lines: Vec<&str> = text.lines().collect();
                    let total = lines.len();
                    let slice = lines.into_iter().skip(start.saturating_sub(1)).take(limit);
                    let mut body = String::new();
                    for (idx, line) in slice.enumerate() {
                        body.push_str(&format!("{}: {line}\n", start + idx));
                        if body.len() >= MAX_READ_BYTES {
                            body.push_str("… (Ausgabe bei 48 KB gekürzt)\n");
                            break;
                        }
                    }
                    ToolOutcome {
                        text: format!("Datei: {} ({total} Zeilen)\n{body}", path.display()),
                        ok: true,
                        diff: None,
                    }
                }
                Err(e) => ToolOutcome { text: format!("Fehler beim Lesen von {}: {e}", path.display()), ok: false, diff: None },
            }
        }
        "write_file" => {
            let raw = args["path"].as_str().unwrap_or("").trim();
            let content = args["content"].as_str().unwrap_or("");
            if raw.is_empty() {
                return ToolOutcome { text: "Fehler: path fehlt".into(), ok: false, diff: None };
            }
            let path = resolve_path(cwd, raw);
            let old = std::fs::read_to_string(&path).ok();
            if let Some(parent) = path.parent() {
                if let Err(e) = std::fs::create_dir_all(parent) {
                    return ToolOutcome { text: format!("Ordner anlegen fehlgeschlagen: {e}"), ok: false, diff: None };
                }
            }
            match std::fs::write(&path, content) {
                Ok(()) => ToolOutcome {
                    text: format!("Geschrieben: {} ({} Bytes)", path.display(), content.len()),
                    ok: true,
                    diff: Some((path.display().to_string(), old, content.to_string())),
                },
                Err(e) => ToolOutcome { text: format!("Fehler beim Schreiben: {e}"), ok: false, diff: None },
            }
        }
        "edit_file" => {
            let raw = args["path"].as_str().unwrap_or("").trim();
            let old_text = args["old_text"].as_str().unwrap_or("");
            let new_text = args["new_text"].as_str().unwrap_or("");
            let replace_all = args["replace_all"].as_bool().unwrap_or(false);
            if raw.is_empty() || old_text.is_empty() {
                return ToolOutcome { text: "Fehler: path und old_text sind erforderlich".into(), ok: false, diff: None };
            }
            let path = resolve_path(cwd, raw);
            let existing = match std::fs::read_to_string(&path) {
                Ok(t) => t,
                Err(e) => return ToolOutcome { text: format!("Datei nicht lesbar: {e}"), ok: false, diff: None },
            };
            let matches = existing.matches(old_text).count();
            if matches == 0 {
                return ToolOutcome {
                    text: format!("old_text wurde in {} nicht gefunden. Lies die Datei ggf. zuerst mit read_file.", path.display()),
                    ok: false,
                    diff: None,
                };
            }
            if matches > 1 && !replace_all {
                return ToolOutcome {
                    text: format!("old_text kommt {matches}-mal in {} vor. Gib mehr Kontext an oder setze replace_all: true.", path.display()),
                    ok: false,
                    diff: None,
                };
            }
            let updated = if replace_all {
                existing.replace(old_text, new_text)
            } else {
                existing.replacen(old_text, new_text, 1)
            };
            match std::fs::write(&path, &updated) {
                Ok(()) => ToolOutcome {
                    text: format!("Bearbeitet: {} ({} Ersetzung(en))", path.display(), if replace_all { matches } else { 1 }),
                    ok: true,
                    diff: Some((path.display().to_string(), Some(existing), updated)),
                },
                Err(e) => ToolOutcome { text: format!("Schreiben fehlgeschlagen: {e}"), ok: false, diff: None },
            }
        }
        "list_dir" => {
            let rel = args["path"].as_str().unwrap_or("").trim();
            let root = if rel.is_empty() { PathBuf::from(cwd) } else { resolve_path(cwd, rel) };
            let max_depth = args["max_depth"].as_u64().unwrap_or(3).clamp(1, 8) as usize;
            let cancel_flag = cancel.clone();
            let res = tokio::task::spawn_blocking(move || {
                let mut entries = Vec::new();
                let walker = WalkBuilder::new(&root)
                    .max_depth(Some(max_depth))
                    .hidden(false)
                    .filter_entry(|e| {
                        let n = e.file_name().to_string_lossy();
                        !matches!(n.as_ref(), ".git" | "node_modules" | "target" | ".next" | "__pycache__" | ".venv")
                    })
                    .build();
                for item in walker.flatten().skip(1) {
                    if cancel_flag.load(Ordering::Relaxed) {
                        return Err("Abgebrochen.".to_string());
                    }
                    if entries.len() >= 250 {
                        entries.push("… (auf 250 Einträge begrenzt)".into());
                        break;
                    }
                    let display = item.path().strip_prefix(&root).unwrap_or(item.path()).display().to_string();
                    let suffix = if item.file_type().is_some_and(|t| t.is_dir()) { "/" } else { "" };
                    entries.push(format!("{display}{suffix}"));
                }
                Ok(entries)
            })
            .await;
            match res {
                Ok(Ok(entries)) => ToolOutcome { text: if entries.is_empty() { "(leer)".into() } else { entries.join("\n") }, ok: true, diff: None },
                Ok(Err(msg)) => ToolOutcome { text: msg, ok: false, diff: None },
                Err(e) => ToolOutcome { text: format!("Verzeichnisscan fehlgeschlagen: {e}"), ok: false, diff: None },
            }
        }
        "search_files" => {
            let query = args["query"].as_str().unwrap_or("").trim().to_string();
            if query.is_empty() {
                return ToolOutcome { text: "Fehler: query fehlt".into(), ok: false, diff: None };
            }
            let rel = args["path"].as_str().unwrap_or("").trim();
            let root = if rel.is_empty() { PathBuf::from(cwd) } else { resolve_path(cwd, rel) };
            let cwd_owned = PathBuf::from(cwd);
            let case_sensitive = args["case_sensitive"].as_bool().unwrap_or(false);
            let re = RegexBuilder::new(&query)
                .case_insensitive(!case_sensitive)
                .build()
                .or_else(|_| RegexBuilder::new(&regex::escape(&query)).case_insensitive(!case_sensitive).build());
            let Ok(re) = re else {
                return ToolOutcome { text: "Ungültiger Suchausdruck".into(), ok: false, diff: None };
            };
            let cancel_flag = cancel.clone();
            let res = tokio::task::spawn_blocking(move || {
                let mut hits = Vec::new();
                let walker = WalkBuilder::new(&root)
                    .hidden(false)
                    .filter_entry(|e| {
                        let n = e.file_name().to_string_lossy();
                        !matches!(n.as_ref(), ".git" | "node_modules" | "target" | "dist" | ".next" | "__pycache__" | ".venv")
                    })
                    .build();
                'outer: for item in walker.flatten() {
                    if cancel_flag.load(Ordering::Relaxed) {
                        return Err("Abgebrochen.".to_string());
                    }
                    if !item.file_type().is_some_and(|t| t.is_file()) {
                        continue;
                    }
                    if item.metadata().is_ok_and(|m| m.len() > 512_000) {
                        continue;
                    }
                    let Ok(text) = std::fs::read_to_string(item.path()) else { continue };
                    let rel_path = item.path().strip_prefix(&cwd_owned).unwrap_or(item.path()).display();
                    for (i, line) in text.lines().enumerate() {
                        if re.is_match(line) {
                            let snippet: String = line.trim().chars().take(180).collect();
                            hits.push(format!("{rel_path}:{}: {snippet}", i + 1));
                            if hits.len() >= 100 {
                                hits.push("… (auf 100 Treffer begrenzt)".into());
                                break 'outer;
                            }
                        }
                    }
                }
                Ok(hits)
            })
            .await;
            match res {
                Ok(Ok(hits)) => ToolOutcome {
                    text: if hits.is_empty() { format!("Keine Treffer für „{query}“.") } else { hits.join("\n") },
                    ok: true,
                    diff: None,
                },
                Ok(Err(msg)) => ToolOutcome { text: msg, ok: false, diff: None },
                Err(e) => ToolOutcome { text: format!("Dateisuche fehlgeschlagen: {e}"), ok: false, diff: None },
            }
        }
        "run_shell" => {
            let command = args["command"].as_str().unwrap_or("").trim();
            if command.is_empty() {
                return ToolOutcome { text: "Fehler: command fehlt".into(), ok: false, diff: None };
            }
            let dir = args["cwd"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| resolve_path(cwd, s))
                .unwrap_or_else(|| PathBuf::from(cwd));
            let timeout = Duration::from_secs(args["timeout_secs"].as_u64().unwrap_or(60).clamp(5, 300));
            let mut cmd = if cfg!(windows) {
                let mut c = tokio::process::Command::new("cmd");
                c.args(["/C", command]);
                c
            } else {
                let mut c = tokio::process::Command::new("bash");
                c.args(["-lc", command]);
                c
            };
            cmd.current_dir(&dir)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .kill_on_drop(true);
            #[cfg(windows)]
            cmd.creation_flags(0x08000000);
            let mut child = match cmd.spawn() {
                Ok(c) => c,
                Err(e) => return ToolOutcome { text: format!("Shell-Start fehlgeschlagen: {e}"), ok: false, diff: None },
            };
            let stdout_pipe = child.stdout.take();
            let stderr_pipe = child.stderr.take();
            // Ausgabe auf 256 KB im RAM begrenzen, aber Pipe weiter leeren, damit der Kindprozess nicht blockiert.
            async fn read_bounded<R: tokio::io::AsyncRead + Unpin>(mut reader: R, limit: usize) -> Vec<u8> {
                let mut buf = Vec::new();
                let mut tmp = [0u8; 8192];
                loop {
                    match tokio::io::AsyncReadExt::read(&mut reader, &mut tmp).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if buf.len() < limit {
                                let take = (limit - buf.len()).min(n);
                                buf.extend_from_slice(&tmp[..take]);
                            }
                        }
                    }
                }
                buf
            }
            let read_out = tokio::spawn(async move {
                match stdout_pipe {
                    Some(s) => read_bounded(s, 256 * 1024).await,
                    None => Vec::new(),
                }
            });
            let read_err = tokio::spawn(async move {
                match stderr_pipe {
                    Some(s) => read_bounded(s, 128 * 1024).await,
                    None => Vec::new(),
                }
            });
            let deadline = tokio::time::Instant::now() + timeout;
            let status = loop {
                if cancel.load(Ordering::SeqCst) {
                    let _ = child.kill().await;
                    read_out.abort();
                    read_err.abort();
                    let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                    return ToolOutcome { text: "Abgebrochen.".into(), ok: false, diff: None };
                }
                match child.try_wait() {
                    Ok(Some(st)) => break Ok(st),
                    Ok(None) if tokio::time::Instant::now() >= deadline => {
                        let _ = child.kill().await;
                        let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                        break Err(format!("Zeitüberschreitung nach {} s", timeout.as_secs()));
                    }
                    Ok(None) => tokio::time::sleep(Duration::from_millis(60)).await,
                    Err(e) => break Err(format!("Warten fehlgeschlagen: {e}")),
                }
            };
            // Nach dem Ende/Kill höchstens 500 ms auf offene Pipes (z. B. verwaiste Kindprozesse) warten.
            let out_bytes = tokio::time::timeout(Duration::from_millis(500), read_out)
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default();
            let err_bytes = tokio::time::timeout(Duration::from_millis(500), read_err)
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default();
            match status {
                Ok(st) => {
                    let code = st.code().unwrap_or(-1);
                    let so = String::from_utf8_lossy(&out_bytes);
                    let se = String::from_utf8_lossy(&err_bytes);
                    let mut text = format!("Exit-Code: {code}\n");
                    if !so.is_empty() {
                        text.push_str(&format!("STDOUT:\n{}\n", truncate_chars(&so, MAX_TOOL_OUTPUT_CHARS)));
                    }
                    if !se.is_empty() {
                        text.push_str(&format!("STDERR:\n{}\n", truncate_chars(&se, MAX_TOOL_OUTPUT_CHARS / 2)));
                    }
                    ToolOutcome { text, ok: st.success(), diff: None }
                }
                Err(e) => ToolOutcome { text: e, ok: false, diff: None },
            }
        }
        "update_plan" => {
            let entries = args["entries"].as_array().cloned().unwrap_or_default();
            out.session_update(session_id, json!({ "sessionUpdate": "plan", "entries": entries }));
            ToolOutcome { text: format!("Plan aktualisiert ({} Einträge).", entries.len()), ok: true, diff: None }
        }
        "web_search" => {
            let query = args["query"].as_str().unwrap_or("").trim();
            let categories = args["categories"].as_str().map(str::trim).filter(|s| !s.is_empty());
            let max_results = args["max_results"].as_u64().unwrap_or(8).clamp(1, 20) as usize;
            match crate::network::search_searxng(query, categories, max_results).await {
                Ok(results) if results.is_empty() => ToolOutcome {
                    text: format!("Keine SearXNG-Treffer für „{query}“."),
                    ok: true,
                    diff: None,
                },
                Ok(results) => {
                    let lines: Vec<String> = results
                        .into_iter()
                        .enumerate()
                        .map(|(i, r)| {
                            let eng = if r.engine.is_empty() { String::new() } else { format!(" [{}]", r.engine) };
                            let snip = if r.snippet.is_empty() { String::new() } else { format!("\n   {}", r.snippet) };
                            format!("{}. {}{}\n   {}{}", i + 1, r.title, eng, r.url, snip)
                        })
                        .collect();
                    ToolOutcome { text: lines.join("\n\n"), ok: true, diff: None }
                }
                Err(e) => ToolOutcome { text: e, ok: false, diff: None },
            }
        }
        "web_fetch" => {
            let url = args["url"].as_str().unwrap_or("").trim().to_string();
            match crate::browser::browser_snapshot(url).await {
                Ok(snap) => {
                    let mut text = format!("URL: {}\nHTTP: {}\n", snap.url, snap.status);
                    if let Some(t) = snap.title {
                        text.push_str(&format!("Titel: {t}\n"));
                    }
                    text.push('\n');
                    text.push_str(&truncate_chars(&snap.text, 12_000));
                    ToolOutcome { text, ok: snap.status < 400, diff: None }
                }
                Err(e) => ToolOutcome { text: e, ok: false, diff: None },
            }
        }
        "brise_browser_open" | "brise_open_view" | "brise_set_custom_css" | "list_connections" | "ssh_exec" => {
            let tool_name = name.to_string();
            let tool_args = args.clone();
            match tokio::task::spawn_blocking(move || crate::customize::invoke_app_tool(&tool_name, &tool_args)).await {
                Ok(Ok(t)) => ToolOutcome { text: t, ok: true, diff: None },
                Ok(Err(e)) => ToolOutcome { text: e, ok: false, diff: None },
                Err(e) => ToolOutcome { text: format!("App-Werkzeug fehlgeschlagen: {e}"), ok: false, diff: None },
            }
        }
        other => ToolOutcome { text: format!("Unbekanntes Werkzeug: {other}"), ok: false, diff: None },
    }
}

// ---------- LLM-Streaming (OpenAI-kompatibel & Anthropic) ----------

#[derive(Default)]
struct LlmTurn {
    text: String,
    thought: String,
    tool_calls: Vec<ToolCallRecord>,
    input_tokens: u64,
    output_tokens: u64,
}

fn to_openai_messages(system: &str, history: &[ChatMessage]) -> Vec<Value> {
    let mut out = vec![json!({ "role": "system", "content": system })];
    for m in history {
        match m {
            ChatMessage::User { text } => out.push(json!({ "role": "user", "content": text })),
            ChatMessage::Assistant { text, tool_calls, .. } => {
                let mut obj = json!({ "role": "assistant" });
                if !text.is_empty() || tool_calls.is_empty() {
                    obj["content"] = json!(text);
                } else {
                    obj["content"] = Value::Null;
                }
                if !tool_calls.is_empty() {
                    obj["tool_calls"] = Value::Array(
                        tool_calls
                            .iter()
                            .map(|tc| {
                                json!({
                                    "id": tc.id,
                                    "type": "function",
                                    "function": { "name": tc.name, "arguments": tc.arguments }
                                })
                            })
                            .collect(),
                    );
                }
                out.push(obj);
            }
            ChatMessage::Tool { tool_call_id, content, .. } => {
                out.push(json!({ "role": "tool", "tool_call_id": tool_call_id, "content": content }));
            }
        }
    }
    out
}

fn to_anthropic_messages(history: &[ChatMessage]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for m in history {
        match m {
            ChatMessage::User { text } => {
                out.push(json!({ "role": "user", "content": text }));
            }
            ChatMessage::Assistant { text, tool_calls, .. } => {
                let mut blocks = Vec::new();
                if !text.is_empty() {
                    blocks.push(json!({ "type": "text", "text": text }));
                }
                for tc in tool_calls {
                    let input: Value = serde_json::from_str(&tc.arguments).unwrap_or_else(|_| json!({}));
                    blocks.push(json!({ "type": "tool_use", "id": tc.id, "name": tc.name, "input": input }));
                }
                if !blocks.is_empty() {
                    out.push(json!({ "role": "assistant", "content": blocks }));
                }
            }
            ChatMessage::Tool { tool_call_id, content, .. } => {
                let block = json!({ "type": "tool_result", "tool_use_id": tool_call_id, "content": content });
                // Aufeinanderfolgende tool_results gehören in eine einzige user-Nachricht.
                let merged = out.last_mut().and_then(|last| {
                    (last["role"] == "user" && last["content"].is_array()).then(|| {
                        last["content"].as_array_mut().unwrap().push(block.clone());
                    })
                });
                if merged.is_none() {
                    out.push(json!({ "role": "user", "content": [block] }));
                }
            }
        }
    }
    out
}

#[allow(clippy::too_many_arguments)]
async fn stream_openai(
    client: &reqwest::Client,
    provider: &Provider,
    key: Option<&str>,
    model: &str,
    system: &str,
    history: &[ChatMessage],
    thinking: &str,
    tools: Value,
    session_id: Option<&str>,
    out: &RpcOut,
    cancel: &Arc<AtomicBool>,
) -> Result<LlmTurn, String> {
    let url = format!("{}/chat/completions", provider.base_url.trim_end_matches('/'));
    let mut body = json!({
        "model": model,
        "messages": to_openai_messages(system, history),
        "tools": tools,
        "stream": true,
        "stream_options": { "include_usage": true }
    });
    if matches!(thinking, "low" | "medium" | "high" | "max") {
        body["reasoning_effort"] = json!(if thinking == "max" { "high" } else { thinking });
    }
    if provider.kind == CORTECS {
        crate::cortecs::routing_fields(body.as_object_mut().expect("Objekt"));
    }

    let mut attempts = 0;
    let mut resp = loop {
        let r = providers::authorize(client.post(&url), provider, key)
            .timeout(Duration::from_secs(180))
            .json(&body)
            .send()
            .await
            .map_err(|e| format!("{} nicht erreichbar: {e}", provider.name))?;
        if r.status().is_success() {
            break r;
        }
        let status = r.status().as_u16();
        let err_text = r.text().await.unwrap_or_default();
        let lower = err_text.to_ascii_lowercase();
        // Nicht alle lokalen/kompatiblen Server kennen stream_options oder reasoning_effort.
        if status == 400 && attempts < 3 {
            let mut changed = false;
            if lower.contains("stream_options") && body.as_object_mut().and_then(|o| o.remove("stream_options")).is_some() {
                changed = true;
            }
            if (lower.contains("reasoning_effort") || lower.contains("reasoning"))
                && body.as_object_mut().and_then(|o| o.remove("reasoning_effort")).is_some()
            {
                changed = true;
            }
            if lower.contains("tools") && body.as_object_mut().and_then(|o| o.remove("tools")).is_some() {
                changed = true;
            }
            if changed {
                attempts += 1;
                continue;
            }
        }
        let v: Value = serde_json::from_str(&err_text).unwrap_or_default();
        let msg = v["error"]["message"]
            .as_str()
            .or(v["message"].as_str())
            .unwrap_or(&err_text);
        return Err(format!("{} HTTP {status}: {}", provider.name, truncate_chars(msg, 320)));
    };

    let mut turn = LlmTurn::default();
    let mut tc_map: BTreeMap<usize, ToolCallRecord> = BTreeMap::new();
    let mut buf: Vec<u8> = Vec::new();

    'stream: while let Some(chunk) = resp.chunk().await.map_err(|e| format!("Stream-Fehler: {e}"))? {
        if cancel.load(Ordering::SeqCst) {
            break;
        }
        buf.extend_from_slice(&chunk);
        for line in drain_sse_lines(&mut buf) {
            if process_openai_sse_line(&line, &mut turn, &mut tc_map, session_id, out) {
                break 'stream;
            }
        }
    }
    if !buf.is_empty() && !cancel.load(Ordering::SeqCst) {
        let trailing = String::from_utf8_lossy(&buf).trim().to_string();
        process_openai_sse_line(&trailing, &mut turn, &mut tc_map, session_id, out);
    }
    turn.tool_calls = tc_map.into_values().filter(|tc| !tc.name.is_empty()).collect();
    Ok(turn)
}

/// Extrahiert vollständige Zeilen aus einem rohen Byte-Puffer, ohne Mehrbyte-UTF-8-Zeichen
/// (wie Umlaute oder Emojis) an Chunk-Grenzen zu beschädigen.
fn drain_sse_lines(buf: &mut Vec<u8>) -> Vec<String> {
    let mut lines = Vec::new();
    let mut start = 0;
    while let Some(rel) = buf[start..].iter().position(|&b| b == b'\n') {
        let end = start + rel;
        let slice = if end > start && buf[end - 1] == b'\r' {
            &buf[start..end - 1]
        } else {
            &buf[start..end]
        };
        lines.push(String::from_utf8_lossy(slice).trim().to_string());
        start = end + 1;
    }
    if start > 0 {
        buf.drain(..start);
    }
    lines
}

fn process_openai_sse_line(
    line: &str,
    turn: &mut LlmTurn,
    tc_map: &mut BTreeMap<usize, ToolCallRecord>,
    session_id: Option<&str>,
    out: &RpcOut,
) -> bool {
    if line.is_empty() || line.starts_with(':') {
        return false;
    }
    let Some(data) = line.strip_prefix("data:").map(str::trim) else { return false };
    if data == "[DONE]" {
        return true;
    }
    let Ok(v) = serde_json::from_str::<Value>(data) else { return false };
    if let Some(u) = v.get("usage").filter(|u| u.is_object()) {
        turn.input_tokens = u["prompt_tokens"].as_u64().unwrap_or(turn.input_tokens);
        turn.output_tokens = u["completion_tokens"].as_u64().unwrap_or(turn.output_tokens);
    }
    let delta = &v["choices"][0]["delta"];
    if let Some(r) = delta["reasoning_content"].as_str().or(delta["reasoning"].as_str()) {
        if !r.is_empty() {
            turn.thought.push_str(r);
            if let Some(sid) = session_id {
                out.session_update(sid, json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": r } }));
            }
        }
    }
    if let Some(t) = delta["content"].as_str() {
        if !t.is_empty() {
            turn.text.push_str(t);
            if let Some(sid) = session_id {
                out.session_update(sid, json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": t } }));
            }
        }
    }
    if let Some(arr) = delta["tool_calls"].as_array() {
        for tc in arr {
            let idx = tc["index"].as_u64().unwrap_or(0) as usize;
            let entry = tc_map.entry(idx).or_insert_with(|| ToolCallRecord {
                id: random_id("call"),
                name: String::new(),
                arguments: String::new(),
            });
            if let Some(id) = tc["id"].as_str().filter(|s| !s.is_empty()) {
                entry.id = id.to_string();
            }
            if let Some(name) = tc["function"]["name"].as_str().filter(|s| !s.is_empty()) {
                entry.name.push_str(name);
            }
            if let Some(args) = tc["function"]["arguments"].as_str() {
                entry.arguments.push_str(args);
            }
        }
    }
    false
}

fn process_anthropic_sse_line(
    line: &str,
    turn: &mut LlmTurn,
    tc_map: &mut BTreeMap<usize, ToolCallRecord>,
    session_id: Option<&str>,
    out: &RpcOut,
) {
    let Some(data) = line.strip_prefix("data:").map(str::trim) else { return };
    let Ok(v) = serde_json::from_str::<Value>(data) else { return };
    match v["type"].as_str().unwrap_or("") {
        "message_start" => {
            turn.input_tokens = v["message"]["usage"]["input_tokens"].as_u64().unwrap_or(turn.input_tokens);
        }
        "message_delta" => {
            turn.output_tokens = v["usage"]["output_tokens"].as_u64().unwrap_or(turn.output_tokens);
        }
        "content_block_start" => {
            let idx = v["index"].as_u64().unwrap_or(0) as usize;
            let block = &v["content_block"];
            if block["type"] == "tool_use" {
                tc_map.insert(
                    idx,
                    ToolCallRecord {
                        id: block["id"].as_str().map(str::to_string).unwrap_or_else(|| random_id("call")),
                        name: block["name"].as_str().unwrap_or("").to_string(),
                        arguments: String::new(),
                    },
                );
            }
        }
        "content_block_delta" => {
            let idx = v["index"].as_u64().unwrap_or(0) as usize;
            let delta = &v["delta"];
            match delta["type"].as_str().unwrap_or("") {
                "thinking_delta" => {
                    if let Some(t) = delta["thinking"].as_str().filter(|s| !s.is_empty()) {
                        turn.thought.push_str(t);
                        if let Some(sid) = session_id {
                            out.session_update(sid, json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": t } }));
                        }
                    }
                }
                "text_delta" => {
                    if let Some(t) = delta["text"].as_str().filter(|s| !s.is_empty()) {
                        turn.text.push_str(t);
                        if let Some(sid) = session_id {
                            out.session_update(sid, json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": t } }));
                        }
                    }
                }
                "input_json_delta" => {
                    if let Some(part) = delta["partial_json"].as_str() {
                        if let Some(entry) = tc_map.get_mut(&idx) {
                            entry.arguments.push_str(part);
                        }
                    }
                }
                _ => {}
            }
        }
        _ => {}
    }
}

#[allow(clippy::too_many_arguments)]
async fn stream_anthropic(
    client: &reqwest::Client,
    provider: &Provider,
    key: Option<&str>,
    model: &str,
    system: &str,
    history: &[ChatMessage],
    thinking: &str,
    tools: Value,
    session_id: Option<&str>,
    out: &RpcOut,
    cancel: &Arc<AtomicBool>,
) -> Result<LlmTurn, String> {
    let url = format!("{}/messages", provider.base_url.trim_end_matches('/'));
    let budget: Option<u64> = match thinking {
        "medium" => Some(4096),
        "high" => Some(8192),
        "max" => Some(16384),
        _ => None,
    };
    let max_tokens = budget.map_or(8192, |b| b + 8192);
    let mut body = json!({
        "model": model,
        "system": system,
        "max_tokens": max_tokens,
        "messages": to_anthropic_messages(history),
        "tools": tools,
        "stream": true
    });
    if let Some(b) = budget {
        body["thinking"] = json!({ "type": "enabled", "budget_tokens": b });
    }

    let mut resp = providers::authorize(client.post(&url), provider, key)
        .timeout(Duration::from_secs(180))
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Anthropic nicht erreichbar: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let err_text = resp.text().await.unwrap_or_default();
        // Falls thinking nicht unterstützt wird, einmal ohne versuchen.
        if status == 400 && body.get("thinking").is_some() {
            body.as_object_mut().unwrap().remove("thinking");
            body["max_tokens"] = json!(8192);
            resp = providers::authorize(client.post(&url), provider, key)
                .timeout(Duration::from_secs(180))
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("Anthropic nicht erreichbar: {e}"))?;
        } else {
            let v: Value = serde_json::from_str(&err_text).unwrap_or_default();
            let msg = v["error"]["message"].as_str().unwrap_or(&err_text);
            return Err(format!("Anthropic HTTP {status}: {}", truncate_chars(msg, 320)));
        }
    }
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let err_text = resp.text().await.unwrap_or_default();
        return Err(format!("Anthropic HTTP {status}: {}", truncate_chars(&err_text, 320)));
    }

    let mut turn = LlmTurn::default();
    let mut tc_map: BTreeMap<usize, ToolCallRecord> = BTreeMap::new();
    let mut buf: Vec<u8> = Vec::new();

    while let Some(chunk) = resp.chunk().await.map_err(|e| format!("Stream-Fehler: {e}"))? {
        if cancel.load(Ordering::SeqCst) {
            break;
        }
        buf.extend_from_slice(&chunk);
        for line in drain_sse_lines(&mut buf) {
            process_anthropic_sse_line(&line, &mut turn, &mut tc_map, session_id, out);
        }
    }
    if !buf.is_empty() && !cancel.load(Ordering::SeqCst) {
        let trailing = String::from_utf8_lossy(&buf).trim().to_string();
        process_anthropic_sse_line(&trailing, &mut turn, &mut tc_map, session_id, out);
    }
    turn.tool_calls = tc_map.into_values().filter(|tc| !tc.name.is_empty()).collect();
    Ok(turn)
}

/// Führt einen nativen Subagenten mit eigenem, isoliertem Kontext aus (bis zu 12 Schritte).
#[allow(clippy::too_many_arguments)]
async fn run_native_subagent(
    client: &reqwest::Client,
    default_model_ref: &str,
    cwd: &str,
    session_id: &str,
    out: &RpcOut,
    cancel: &Arc<AtomicBool>,
    args: &Value,
    parent_plan_mode: bool,
) -> ToolOutcome {
    let name = args["name"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("subagent");
    let role = args["role"].as_str().map(str::trim).unwrap_or("explore");
    let task = args["task"].as_str().map(str::trim).unwrap_or("");
    if task.is_empty() {
        return ToolOutcome { text: "Fehler: task für Subagent fehlt".into(), ok: false, diff: None };
    }
    let read_only = parent_plan_mode || role != "coder";
    let chosen_ref = args["model"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(default_model_ref);
    let (provider, model_name) = providers::split_ref(chosen_ref);
    let api_key = providers::read_key(&provider.id);
    if api_key.is_none() && !provider.key_optional() {
        return ToolOutcome { text: format!("Subagent @{name}: Kein API-Schlüssel für {}.", provider.name), ok: false, diff: None };
    }
    // Pro Subagent-Provider eigenen gecachten Client holen, damit Proxy & VPN-Kill-Switch
    // auch dann greifen, wenn der Hauptagent lokal und der Subagent extern läuft (oder umgekehrt).
    let sub_client = match crate::network::build_http_client(180, provider.is_local()) {
        Ok(c) => c,
        Err(e) => return ToolOutcome { text: format!("Subagent @{name}: {e}"), ok: false, diff: None },
    };
    let _ = client;
    let system = format!(
        "Du bist der spezialisierte Subagent @{name} (Rolle: {role}) im Brise Native Harness.\n\
         Arbeitsverzeichnis: {cwd}\n\
         Modus: {}\n\
         Arbeite fokussiert und präzise an genau dieser Teilaufgabe und liefere am Ende einen klaren, verifizierten Bericht für den Hauptagenten.",
        if read_only { "nur lesend (Analyse/Recherche/Review)" } else { "lesend & schreibend (Umsetzung/Tests)" }
    );
    let mut history = vec![ChatMessage::User { text: task.to_string() }];
    let mut last_text = String::new();
    let tools_oa = openai_tools_for(false, read_only);
    let tools_an = anthropic_tools_for(false, read_only);

    for _ in 0..12 {
        if cancel.load(Ordering::SeqCst) {
            return ToolOutcome { text: format!("Subagent @{name} abgebrochen."), ok: false, diff: None };
        }
        let turn = if provider.kind == ANTHROPIC {
            stream_anthropic(&sub_client, &provider, api_key.as_deref(), &model_name, &system, &history, "low", tools_an.clone(), None, out, cancel).await
        } else {
            stream_openai(&sub_client, &provider, api_key.as_deref(), &model_name, &system, &history, "low", tools_oa.clone(), None, out, cancel).await
        };
        let turn = match turn {
            Ok(t) => t,
            Err(e) => return ToolOutcome { text: format!("Subagent @{name} fehlgeschlagen: {e}"), ok: false, diff: None },
        };
        if !turn.text.trim().is_empty() {
            last_text = turn.text.clone();
        }
        history.push(ChatMessage::Assistant {
            text: turn.text.clone(),
            thought: turn.thought.clone(),
            tool_calls: turn.tool_calls.clone(),
        });
        if turn.tool_calls.is_empty() {
            break;
        }
        for tc in &turn.tool_calls {
            let targs: Value = serde_json::from_str(&tc.arguments).unwrap_or_else(|_| json!({}));
            let res = if read_only && is_mutating_tool(&tc.name) {
                ToolOutcome { text: format!("Werkzeug {} im lesenden Subagenten nicht erlaubt.", tc.name), ok: false, diff: None }
            } else {
                execute_tool(&tc.name, &targs, cwd, session_id, out, cancel).await
            };
            history.push(ChatMessage::Tool {
                tool_call_id: tc.id.clone(),
                name: tc.name.clone(),
                content: res.text,
            });
        }
    }
    let summary = if last_text.trim().is_empty() { "Subagent ohne Textantwort beendet.".into() } else { truncate_chars(&last_text, 10_000) };
    ToolOutcome { text: format!("[Subagent @{name} ({role})]\n{summary}"), ok: true, diff: None }
}

// ---------- Turn-Ausführung ----------

fn extract_prompt_text(blocks: &[Value]) -> String {
    let mut parts = Vec::new();
    for b in blocks {
        match b["type"].as_str() {
            Some("text") => {
                if let Some(t) = b["text"].as_str() {
                    parts.push(t.to_string());
                }
            }
            Some("resource_link") => {
                if let Some(uri) = b["uri"].as_str() {
                    parts.push(format!("[Datei: {uri}]"));
                }
            }
            _ => {}
        }
    }
    parts.join("\n")
}

async fn run_prompt_turn(state: HarnessState, session_id: String, prompt_blocks: Vec<Value>) -> Result<Value, String> {
    let sess_arc = {
        let map = state.sessions.lock().await;
        map.get(&session_id).cloned().ok_or_else(|| format!("Session „{session_id}“ nicht gefunden"))?
    };

    let user_text = extract_prompt_text(&prompt_blocks);
    let (cwd, model_ref, mode, thinking, cancel) = {
        let mut s = sess_arc.lock().await;
        s.cancel.store(false, Ordering::SeqCst);
        if s.data.title == "Neue Session" {
            let clean = user_text.split("[Umgebung").next().unwrap_or(&user_text).trim();
            let first = clean.lines().next().unwrap_or("").trim();
            if !first.is_empty() {
                s.data.title = first.chars().take(56).collect();
            }
        }
        s.data.messages.push(ChatMessage::User { text: user_text.clone() });
        s.data.updated_at = iso_now();
        s.data.save();
        (s.data.cwd.clone(), s.data.model.clone(), s.data.mode.clone(), s.data.thinking.clone(), s.cancel.clone())
    };

    if model_ref.is_empty() || model_ref == "none" {
        let hint = "Noch kein KI-Anbieter oder lokaler Server konfiguriert.\n\n\
                    So legst du direkt los (ohne externen Harness):\n\
                    1. **Einstellungen → Anbieter & Schlüssel**: API-Key für OpenAI, Anthropic, Mistral, Gemini oder Cortecs hinterlegen.\n\
                    2. **Einstellungen → Verbindungen**: Lokalen Server wie **Ollama**, **LM Studio**, **vLLM** oder **Unsloth Studio** mit einem Klick verbinden.\n\
                    3. Oder unter **Einstellungen → Agenten** optional einen externen Harness (Mistral Vibe, Claude Code, Codex, Gemini CLI) als Fundament aktivieren.";
        state.out.session_update(
            &session_id,
            json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": hint } }),
        );
        return Ok(json!({ "stopReason": "end_turn" }));
    }

    let (provider, model_name) = providers::split_ref(&model_ref);
    let api_key = providers::read_key(&provider.id);
    if api_key.is_none() && !provider.key_optional() {
        return Err(format!("Kein API-Schlüssel für {} hinterlegt (Einstellungen → Anbieter & Schlüssel).", provider.name));
    }

    let client = crate::network::build_http_client(180, provider.is_local())?;
    let system = build_system_prompt(&cwd, &mode);
    let mut total_in = 0u64;
    let mut total_out = 0u64;

    for _step in 0..MAX_TOOL_STEPS {
        if cancel.load(Ordering::SeqCst) {
            return Ok(json!({
                "stopReason": "cancelled",
                "usage": { "inputTokens": total_in, "outputTokens": total_out, "totalTokens": total_in + total_out }
            }));
        }

        let (history, plan_mode) = {
            let s = sess_arc.lock().await;
            (s.data.messages.clone(), s.data.mode == "plan")
        };
        let turn = if provider.kind == ANTHROPIC {
            stream_anthropic(&client, &provider, api_key.as_deref(), &model_name, &system, &history, &thinking, anthropic_tools_for(true, plan_mode), Some(&session_id), &state.out, &cancel).await?
        } else {
            stream_openai(&client, &provider, api_key.as_deref(), &model_name, &system, &history, &thinking, openai_tools_for(true, plan_mode), Some(&session_id), &state.out, &cancel).await?
        };
        total_in += turn.input_tokens;
        total_out += turn.output_tokens;
        state.out.session_update(&session_id, json!({ "sessionUpdate": "usage_update", "used": total_in + total_out }));

        {
            let mut s = sess_arc.lock().await;
            s.data.messages.push(ChatMessage::Assistant {
                text: turn.text.clone(),
                thought: turn.thought.clone(),
                tool_calls: turn.tool_calls.clone(),
            });
            s.data.updated_at = iso_now();
            s.data.save();
        }

        if turn.tool_calls.is_empty() {
            break;
        }

        // Mehrere spawn_subagent-Aufrufe in einem Schritt nativ parallel ausführen!
        let all_subagents = turn.tool_calls.len() > 1 && turn.tool_calls.iter().all(|tc| tc.name == "spawn_subagent");
        if all_subagents {
            let parent_plan_mode = sess_arc.lock().await.data.mode == "plan";
            let mut futs = Vec::new();
            for tc in &turn.tool_calls {
                let args: Value = serde_json::from_str(&tc.arguments).unwrap_or_else(|_| json!({}));
                let title = tool_title(&tc.name, &args);
                state.out.session_update(
                    &session_id,
                    json!({
                        "sessionUpdate": "tool_call",
                        "toolCallId": tc.id,
                        "title": title,
                        "kind": "other",
                        "status": "in_progress",
                        "rawInput": args,
                        "_meta": { "subagent": true, "name": args["name"], "role": args["role"] }
                    }),
                );
                let client = client.clone();
                let model_ref = model_ref.clone();
                let cwd = cwd.clone();
                let session_id = session_id.clone();
                let out = state.out.clone();
                let cancel = cancel.clone();
                let tc_clone = tc.clone();
                futs.push(async move {
                    let outcome = run_native_subagent(&client, &model_ref, &cwd, &session_id, &out, &cancel, &args, parent_plan_mode).await;
                    (tc_clone, title, outcome)
                });
            }
            let results = futures_util::future::join_all(futs).await;
            for (tc, title, outcome) in results {
                state.out.session_update(
                    &session_id,
                    json!({
                        "sessionUpdate": "tool_call_update",
                        "toolCallId": tc.id,
                        "title": title,
                        "kind": "other",
                        "status": if outcome.ok { "completed" } else { "failed" },
                        "content": [{ "type": "content", "content": { "type": "text", "text": outcome.text } }]
                    }),
                );
                let mut s = sess_arc.lock().await;
                s.data.messages.push(ChatMessage::Tool {
                    tool_call_id: tc.id,
                    name: tc.name,
                    content: outcome.text,
                });
                s.data.updated_at = iso_now();
                s.data.save();
            }
            continue;
        }

        for (tc_idx, tc) in turn.tool_calls.iter().enumerate() {
            if cancel.load(Ordering::SeqCst) {
                // Für alle noch offenen Tool-Calls synthetische Abbruch-Antworten speichern,
                // damit OpenAI/Anthropic bei der nächsten Nachricht keinen HTTP-400-Fehler liefern.
                let mut s = sess_arc.lock().await;
                for remaining in &turn.tool_calls[tc_idx..] {
                    s.data.messages.push(ChatMessage::Tool {
                        tool_call_id: remaining.id.clone(),
                        name: remaining.name.clone(),
                        content: "Vom Nutzer abgebrochen.".into(),
                    });
                }
                s.data.updated_at = iso_now();
                s.data.save();
                return Ok(json!({
                    "stopReason": "cancelled",
                    "usage": { "inputTokens": total_in, "outputTokens": total_out, "totalTokens": total_in + total_out }
                }));
            }
            let args: Value = serde_json::from_str(&tc.arguments).unwrap_or_else(|_| json!({}));
            let title = tool_title(&tc.name, &args);
            let kind = tool_kind(&tc.name);

            state.out.session_update(
                &session_id,
                json!({
                    "sessionUpdate": "tool_call",
                    "toolCallId": tc.id,
                    "title": title,
                    "kind": kind,
                    "status": "in_progress",
                    "rawInput": args,
                    "_meta": if tc.name == "spawn_subagent" { json!({ "subagent": true, "name": args["name"], "role": args["role"] }) } else { Value::Null }
                }),
            );

            // Plan-Modus oder Freigabe-Prüfung (das Modell kann selbst `set_autonomy` aktivieren).
            let outcome = if tc.name == "spawn_subagent" {
                let parent_plan_mode = sess_arc.lock().await.data.mode == "plan";
                run_native_subagent(&client, &model_ref, &cwd, &session_id, &state.out, &cancel, &args, parent_plan_mode).await
            } else if tc.name == "set_autonomy" {
                let enabled = args["enabled"].as_bool().unwrap_or(false);
                let reason = args["reason"].as_str().map(str::trim).unwrap_or("");
                let cur_mode = {
                    let mut s = sess_arc.lock().await;
                    if s.data.mode != "plan" {
                        s.model_autonomous = enabled;
                    }
                    s.data.mode.clone()
                };
                if cur_mode == "plan" && enabled {
                    ToolOutcome {
                        text: "Im Plan-Modus kann die autonome Ausführung nicht aktiviert werden.".into(),
                        ok: false,
                        diff: None,
                    }
                } else {
                    let msg = if enabled {
                        if reason.is_empty() {
                            "Autonome Ausführung durch das Modell aktiviert.".into()
                        } else {
                            format!("Autonome Ausführung durch das Modell aktiviert: {reason}")
                        }
                    } else if reason.is_empty() {
                        "Autonome Ausführung beendet (zurück im Standard-Modus).".into()
                    } else {
                        format!("Autonome Ausführung beendet: {reason}")
                    };
                    ToolOutcome { text: msg, ok: true, diff: None }
                }
            } else {
                let mut allowed = true;
                let mut denied_msg = String::new();
                if is_mutating_tool(&tc.name) {
                    let (cur_mode, already_allowed, model_auto) = {
                        let s = sess_arc.lock().await;
                        (s.data.mode.clone(), s.always_allow.contains(&tc.name), s.model_autonomous)
                    };
                    if cur_mode == "plan" {
                        allowed = false;
                        denied_msg = format!("Werkzeug „{}“ ist im Plan-Modus gesperrt.", tc.name);
                    } else if !model_auto && !already_allowed {
                        let resp = state
                            .out
                            .request_client(
                                "session/request_permission",
                                json!({
                                    "sessionId": session_id,
                                    "toolCall": { "toolCallId": tc.id, "title": title, "kind": kind, "rawInput": args },
                                    "options": [
                                        { "optionId": "allow_once", "name": "Einmal erlauben", "kind": "allow_once" },
                                        { "optionId": "allow_always", "name": "In dieser Session immer erlauben", "kind": "allow_always" },
                                        { "optionId": "reject_once", "name": "Ablehnen", "kind": "reject_once" }
                                    ]
                                }),
                            )
                            .await;
                        match resp {
                            Ok(v) => {
                                let outcome = &v["result"]["outcome"];
                                let opt = outcome["optionId"].as_str().unwrap_or("");
                                if outcome["outcome"] == "selected" && opt == "allow_always" {
                                    sess_arc.lock().await.always_allow.insert(tc.name.clone());
                                } else if !(outcome["outcome"] == "selected" && opt == "allow_once") {
                                    allowed = false;
                                    denied_msg = "Vom Nutzer abgelehnt.".into();
                                }
                            }
                            Err(e) => {
                                allowed = false;
                                denied_msg = e;
                            }
                        }
                    }
                }
                if allowed {
                    execute_tool(&tc.name, &args, &cwd, &session_id, &state.out, &cancel).await
                } else {
                    ToolOutcome { text: denied_msg, ok: false, diff: None }
                }
            };

            let mut content = Vec::new();
            if let Some((path, old_text, new_text)) = outcome.diff {
                content.push(json!({ "type": "diff", "path": path, "oldText": old_text, "newText": new_text }));
            }
            content.push(json!({ "type": "content", "content": { "type": "text", "text": outcome.text } }));
            state.out.session_update(
                &session_id,
                json!({
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": tc.id,
                    "title": title,
                    "kind": kind,
                    "status": if outcome.ok { "completed" } else { "failed" },
                    "content": content
                }),
            );

            let mut s = sess_arc.lock().await;
            s.data.messages.push(ChatMessage::Tool {
                tool_call_id: tc.id.clone(),
                name: tc.name.clone(),
                content: outcome.text,
            });
            s.data.updated_at = iso_now();
            s.data.save();
        }
    }

    Ok(json!({
        "stopReason": if cancel.load(Ordering::SeqCst) { "cancelled" } else { "end_turn" },
        "usage": { "inputTokens": total_in, "outputTokens": total_out, "totalTokens": total_in + total_out }
    }))
}

// ---------- ACP-Server-Hauptschleife ----------

async fn handle_request(state: HarnessState, id: Value, method: String, params: Value) {
    match method.as_str() {
        "initialize" => {
            state.out.respond_ok(
                id,
                json!({
                    "protocolVersion": 1,
                    "agentInfo": {
                        "name": "brise-harness",
                        "title": "Brise (Eigener Harness)",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "agentCapabilities": {
                        "loadSession": true,
                        "promptCapabilities": { "image": false, "embeddedContext": true },
                        "sessionCapabilities": { "list": {}, "delete": {} }
                    }
                }),
            );
        }
        "session/new" => {
            let cwd = params["cwd"].as_str().unwrap_or(".").to_string();
            let models = discover_models().await;
            let default_model = models.first().map(|m| m.value.clone()).unwrap_or_else(|| "none".into());
            let sid = random_id("brise");
            let now = iso_now();
            let data = HarnessSession {
                session_id: sid.clone(),
                cwd,
                title: "Neue Session".into(),
                created_at: now.clone(),
                updated_at: now,
                model: default_model.clone(),
                mode: "default".into(),
                thinking: "medium".into(),
                messages: Vec::new(),
            };
            data.save();
            // Bereits aktive Live-Session nicht überschreiben, damit ihr Cancel-Token und
            // Freigaben (always_allow / model_autonomous) erhalten bleiben.
            let already_live = state.sessions.lock().await.contains_key(&sid);
            if !already_live {
                let cancel = Arc::new(AtomicBool::new(false));
                let live = Arc::new(AsyncMutex::new(LiveSession {
                    data,
                    cancel: cancel.clone(),
                    always_allow: HashSet::new(),
                    model_autonomous: false,
                }));
                state.cancels.lock().unwrap_or_else(|e| e.into_inner()).insert(sid.clone(), cancel);
                state.sessions.lock().await.insert(sid.clone(), live);
            }
            state.out.respond_ok(
                id,
                json!({
                    "sessionId": sid,
                    "modes": modes_payload("default"),
                    "configOptions": config_options_payload(&models, &default_model, "medium")
                }),
            );
        }
        "session/load" => {
            let sid = params["sessionId"].as_str().unwrap_or("").to_string();
            let cwd = params["cwd"].as_str().unwrap_or(".").to_string();
            let models = discover_models().await;
            let Some(data) = HarnessSession::load(&sid) else {
                state.out.respond_err(id, -32002, format!("Session „{sid}“ nicht gefunden"));
                return;
            };
            let replay = data.messages.clone();
            let cur_mode = data.mode.clone();
            let cur_model = data.model.clone();
            let cur_thinking = data.thinking.clone();
            let mut data = data;
            if data.cwd.is_empty() {
                data.cwd = cwd;
            }
            // Bereits aktive Live-Session nicht überschreiben, damit ihr Cancel-Token und
            // Freigaben (always_allow / model_autonomous) erhalten bleiben.
            let already_live = state.sessions.lock().await.contains_key(&sid);
            if !already_live {
                let cancel = Arc::new(AtomicBool::new(false));
                let live = Arc::new(AsyncMutex::new(LiveSession {
                    data,
                    cancel: cancel.clone(),
                    always_allow: HashSet::new(),
                    model_autonomous: false,
                }));
                state.cancels.lock().unwrap_or_else(|e| e.into_inner()).insert(sid.clone(), cancel);
                state.sessions.lock().await.insert(sid.clone(), live);
            }
            for m in replay {
                match m {
                    ChatMessage::User { text } => {
                        state.out.session_update(&sid, json!({ "sessionUpdate": "user_message_chunk", "content": { "type": "text", "text": text } }));
                    }
                    ChatMessage::Assistant { text, thought, .. } => {
                        if !thought.is_empty() {
                            state.out.session_update(&sid, json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": thought } }));
                        }
                        if !text.is_empty() {
                            state.out.session_update(&sid, json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": text } }));
                        }
                    }
                    ChatMessage::Tool { .. } => {}
                }
            }
            state.out.respond_ok(
                id,
                json!({
                    "sessionId": sid,
                    "modes": modes_payload(&cur_mode),
                    "configOptions": config_options_payload(&models, &cur_model, &cur_thinking)
                }),
            );
        }
        "session/list" => {
            let cwd = params["cwd"].as_str();
            state.out.respond_ok(id, json!({ "sessions": list_stored_sessions(cwd) }));
        }
        "session/delete" => {
            let sid = params["sessionId"].as_str().unwrap_or("");
            state.sessions.lock().await.remove(sid);
            state.cancels.lock().unwrap_or_else(|e| e.into_inner()).remove(sid);
            if let Some(p) = safe_session_file(sid) {
                let _ = std::fs::remove_file(p);
            }
            state.out.respond_ok(id, json!({ "deleted": true }));
        }
        "session/set_mode" => {
            let sid = params["sessionId"].as_str().unwrap_or("");
            let mode_id = params["modeId"].as_str().unwrap_or("default").to_string();
            if let Some(sess) = state.sessions.lock().await.get(sid).cloned() {
                let mut s = sess.lock().await;
                s.data.mode = mode_id.clone();
                s.data.save();
                state.out.session_update(sid, json!({ "sessionUpdate": "current_mode_update", "currentModeId": mode_id }));
                state.out.respond_ok(id, json!({ "modeId": mode_id }));
            } else {
                state.out.respond_err(id, -32002, "Session nicht gefunden");
            }
        }
        "session/set_config_option" => {
            let sid = params["sessionId"].as_str().unwrap_or("");
            let config_id = params["configId"].as_str().unwrap_or("");
            let value = params["value"].as_str().unwrap_or("").to_string();
            let models = discover_models().await;
            if let Some(sess) = state.sessions.lock().await.get(sid).cloned() {
                let mut s = sess.lock().await;
                match config_id {
                    "model" => s.data.model = value,
                    "thinking" => s.data.thinking = value,
                    _ => {}
                }
                s.data.save();
                let opts = config_options_payload(&models, &s.data.model, &s.data.thinking);
                state.out.respond_ok(id, json!({ "configOptions": opts }));
            } else {
                state.out.respond_err(id, -32002, "Session nicht gefunden");
            }
        }
        "session/prompt" => {
            let sid = params["sessionId"].as_str().unwrap_or("").to_string();
            let blocks = params["prompt"].as_array().cloned().unwrap_or_default();
            match run_prompt_turn(state.clone(), sid, blocks).await {
                Ok(res) => state.out.respond_ok(id, res),
                Err(e) => state.out.respond_err(id, -32000, e),
            }
        }
        other => {
            state.out.respond_err(id, -32601, format!("Methode nicht unterstützt: {other}"));
        }
    }
}

async fn serve() {
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(line) = rx.recv().await {
            if stdout.write_all(line.as_bytes()).await.is_err()
                || stdout.write_all(b"\n").await.is_err()
                || stdout.flush().await.is_err()
            {
                break;
            }
        }
    });

    let out = RpcOut {
        tx,
        pending: Arc::new(Mutex::new(HashMap::new())),
        next_req: Arc::new(AtomicU64::new(0)),
    };
    let state = HarnessState {
        sessions: Arc::new(AsyncMutex::new(HashMap::new())),
        cancels: Arc::new(Mutex::new(HashMap::new())),
        out: out.clone(),
    };

    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(line) else { continue };
        // Antwort des Clients auf eine unserer Anfragen (z. B. session/request_permission).
        if msg.get("method").is_none() {
            if let Some(id_str) = msg.get("id").and_then(Value::as_str) {
                if let Some(tx) = out.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(id_str) {
                    let _ = tx.send(msg);
                }
            }
            continue;
        }
        let method = msg["method"].as_str().unwrap_or("").to_string();
        let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));
        match msg.get("id").cloned() {
            Some(id) => {
                let st = state.clone();
                tokio::spawn(handle_request(st, id, method, params));
            }
            None => {
                // Notification (z. B. session/cancel) – lock-frei über die Cancel-Map, blockiert nie die Stdin-Schleife.
                if method == "session/cancel" {
                    if let Some(sid) = params["sessionId"].as_str() {
                        if let Some(flag) = state.cancels.lock().unwrap_or_else(|e| e.into_inner()).get(sid).cloned() {
                            flag.store(true, Ordering::SeqCst);
                        }
                    }
                }
            }
        }
    }
}

/// Startpunkt für `brise --harness-acp`.
pub fn run_acp() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("Tokio-Runtime für Brise-Harness");
    rt.block_on(serve());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_paths_cleanly() {
        let p = resolve_path("/tmp/proj", "src/../README.md");
        assert_eq!(p, PathBuf::from("/tmp/proj/README.md"));
        let abs = resolve_path("/tmp/proj", "/etc/hosts");
        assert_eq!(abs, PathBuf::from("/etc/hosts"));
    }

    #[test]
    fn formats_iso_epoch_correctly() {
        assert_eq!(format_epoch_iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_epoch_iso(1_700_000_000), "2023-11-14T22:13:20Z");
    }

    #[test]
    fn rejects_unsafe_session_ids() {
        assert!(safe_session_file("../escape").is_none());
        assert!(safe_session_file("a/b").is_none());
        assert!(safe_session_file("brise-1234abcd").is_some());
    }

    #[test]
    fn converts_anthropic_tool_results_into_single_user_turn() {
        let history = vec![
            ChatMessage::User { text: "hi".into() },
            ChatMessage::Assistant {
                text: "checking".into(),
                thought: String::new(),
                tool_calls: vec![
                    ToolCallRecord { id: "c1".into(), name: "read_file".into(), arguments: r#"{"path":"a"}"#.into() },
                    ToolCallRecord { id: "c2".into(), name: "read_file".into(), arguments: r#"{"path":"b"}"#.into() },
                ],
            },
            ChatMessage::Tool { tool_call_id: "c1".into(), name: "read_file".into(), content: "A".into() },
            ChatMessage::Tool { tool_call_id: "c2".into(), name: "read_file".into(), content: "B".into() },
        ];
        let msgs = to_anthropic_messages(&history);
        assert_eq!(msgs.len(), 3);
        assert_eq!(msgs[2]["role"], "user");
        assert_eq!(msgs[2]["content"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn utf8_byte_buffer_handles_split_umlauts_and_emojis() {
        // Multi-Byte UTF-8 („Größe 🚀“) mitten im Zeichen an Chunk-Grenzen aufspalten.
        let payload = "data: {\"content\":\"Größe 🚀\"}\r\ndata: [DONE]\n";
        let bytes = payload.as_bytes();
        // Split mitten in 'ö' (2 Bytes) und mitten in '🚀' (4 Bytes).
        let mut buf = Vec::new();
        let mut lines = Vec::new();
        for &b in bytes {
            buf.push(b);
            lines.extend(drain_sse_lines(&mut buf));
        }
        assert!(buf.is_empty());
        assert_eq!(lines, vec!["data: {\"content\":\"Größe 🚀\"}", "data: [DONE]"]);
    }
}
