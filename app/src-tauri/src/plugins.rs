//! Brise Plugin Store: kuratierter Katalog und benutzerdefinierte Plugins
//! (MCP-Server, Agent-Skills, Themes und Automationen).
//!
//! Persistiert installierte Plugins in `<data_dir>/plugins.json` und führt
//! echte Nebenwirkungen aus:
//! - `skill`: schreibt bzw. entfernt `<data_dir>/skills/plugin-<id>/SKILL.md`
//! - `theme`: aktualisiert `<data_dir>/custom/custom.css` (live durch `customize::watch`)
//! - `mcp`: liefert aktive Server-Definitionen via `active_mcp_entries()` für `agent.rs`
//! - `automation`: liefert eine Automations-Vorlage für das Frontend

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::installer::data_dir;

type CmdResult<T> = Result<T, String>;

const THEME_START_PREFIX: &str = "/* BRISE-PLUGIN-THEME:START:";
const THEME_END_MARKER: &str = "/* BRISE-PLUGIN-THEME:END */";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvField {
    pub key: String,
    pub label: String,
    pub placeholder: String,
    pub secret: bool,
    pub optional: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledPlugin {
    pub id: String,
    pub name: String,
    /// `"mcp"` | `"skill"` | `"theme"` | `"automation"`
    pub kind: String,
    pub description: String,
    pub author: String,
    pub version: String,
    pub category: String,
    pub enabled: bool,
    pub installed_at: u64,
    #[serde(default)]
    pub source_url: Option<String>,
    #[serde(default)]
    pub config: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginView {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub description: String,
    pub author: String,
    pub version: String,
    pub category: String,
    pub icon: String,
    pub installed: bool,
    pub enabled: bool,
    pub builtin_catalog: bool,
    pub installed_at: Option<u64>,
    pub source_url: Option<String>,
    pub required_env: Vec<EnvField>,
    pub env: HashMap<String, String>,
    pub config: Value,
    pub tags: Vec<String>,
}

struct EnvSpec {
    key: &'static str,
    label: &'static str,
    placeholder: &'static str,
    secret: bool,
    optional: bool,
}

enum CatalogPayload {
    Mcp {
        command: &'static str,
        args: &'static [&'static str],
        required_env: &'static [EnvSpec],
    },
    Skill {
        markdown: &'static str,
    },
    Theme {
        css: &'static str,
        swatches: &'static [&'static str],
    },
    Automation {
        name: &'static str,
        time: &'static str,
        prompt: &'static str,
    },
}

struct CatalogEntry {
    id: &'static str,
    name: &'static str,
    kind: &'static str,
    description: &'static str,
    author: &'static str,
    version: &'static str,
    category: &'static str,
    icon: &'static str,
    source_url: &'static str,
    tags: &'static [&'static str],
    payload: CatalogPayload,
}

const GITHUB_ENV: &[EnvSpec] = &[EnvSpec {
    key: "GITHUB_PERSONAL_ACCESS_TOKEN",
    label: "GitHub Personal Access Token",
    placeholder: "ghp_… (leer lassen für später)",
    secret: true,
    optional: false,
}];

const CONTEXT7_ENV: &[EnvSpec] = &[EnvSpec {
    key: "CONTEXT7_API_KEY",
    label: "Context7 API-Schlüssel (optional)",
    placeholder: "ctx7sk_… (optional für höheres Limit)",
    secret: true,
    optional: true,
}];

const POSTGRES_ENV: &[EnvSpec] = &[EnvSpec {
    key: "POSTGRES_URL",
    label: "PostgreSQL Verbindungs-URL",
    placeholder: "postgresql://user:pass@localhost:5432/db",
    secret: true,
    optional: false,
}];

const FILESYSTEM_ENV: &[EnvSpec] = &[EnvSpec {
    key: "MCP_FILESYSTEM_ROOT",
    label: "Freigegebenes Stammverzeichnis (optional)",
    placeholder: "/pfad/zum/ordner (Standard: Home)",
    secret: false,
    optional: true,
}];

const SKILL_CODE_REVIEW_MD: &str = r#"---
name: plugin-skill-code-review
description: Gründliches PR- und Architektur-Review mit Checkliste für Sicherheit, Korrektheit, Performance und Wartbarkeit.
license: Apache-2.0
---

# Code Review Pro

Führe strukturierte, konstruktive und präzise Code-Reviews für Pull Requests, Commits oder lokale Änderungen durch.

## Vorgehen
1. **Kontext erfassen**: Lies zuerst `git diff` bzw. die geänderten Dateien vollständig sowie direkt angrenzende Module und Tests.
2. **Korrektheit & Randfälle**: Prüfe Fehlerbehandlung, Null/None-Fälle, Off-by-one-Fehler, Race Conditions, State-Übergänge und Rückwärtskompatibilität.
3. **Sicherheit**: Prüfe Eingabevalidierung, Injection-Risiken (SQL, Shell, XSS, Pfad-Traversal), Authentifizierung/Autorisierung, Geheimnisse im Code und Berechtigungen.
4. **Architektur & Lesbarkeit**: Bewerte Verantwortlichkeiten, Kopplung, Duplizierung, Namensgebung und Konsistenz mit bestehenden Projektkonventionen.
5. **Performance & Ressourcen**: Achte auf N+1-Abfragen, unnötige Allokationen, blockierende I/O auf Hot-Paths und fehlende Bereinigung.
6. **Tests**: Prüfe, ob kritische Pfade und Fehlerfälle abgedeckt sind.

## Ausgabeformat
- **Zusammenfassung**: Kurze Gesamteinschätzung (1–3 Sätze).
- **Kritisch (Blocker)**: Fehler, Sicherheitslücken oder Datenverlustrisiken mit exakter Datei + Zeile und konkretem Lösungsvorschlag.
- **Wichtig (Empfohlen)**: Wartbarkeit, Performance, fehlende Tests.
- **Kleinigkeiten (Optional)**: Stil, Klarheit, Vereinfachungen.
"#;

const SKILL_BUG_HUNTER_MD: &str = r#"---
name: plugin-skill-bug-hunter
description: Systematische Fehlersuche mit Reproduktion, Root-Cause-Analyse, minimalem Fix und Regressionstests.
license: Apache-2.0
---

# Bug Hunter

Löse Bugs methodisch und nachhaltig statt Symptome zu überdecken.

## Vorgehen
1. **Reproduzieren**: Stelle den Fehler über Tests, CLI oder gezielte Protokolle zuverlässig nach, bevor du Code änderst.
2. **Eingrenzen**: Formuliere konkrete Hypothesen und verifiziere sie durch Lesen von Stacktraces, Git-Historie und Datenfluss.
3. **Ursache benennen (Root Cause)**: Identifiziere exakt, *warum* der unerwartete Zustand entsteht – nicht nur, wo er abstürzt.
4. **Minimaler Fix**: Ändere nur das Nötige, wahre bestehende Invarianten und vermeide Nebeneffekte.
5. **Regressionstest**: Schreibe einen Test, der vor dem Fix fehlschlägt und danach grün ist.
6. **Verifikation**: Führe die relevante Testsuite sowie Build/Typecheck aus und melde die Ergebnisse klar zurück.
"#;

const SKILL_TEST_WRITER_MD: &str = r#"---
name: plugin-skill-test-writer
description: Automatisierte Unit- und Integrationstests passend zu Projektkonventionen, Randfällen und Fehlerpfaden.
license: Apache-2.0
---

# Test Writer

Schreibe wartbare, aussagekräftige Tests, die sich an den vorhandenen Testmustern des Repositories orientieren.

## Vorgehen
1. **Konventionen erkennen**: Prüfe bestehende Testdateien, Test-Runner, Fixtures, Hilfsfunktionen und Namensschemata im Projekt.
2. **Testplan erstellen**: Decke ab:
   - Normale Hauptpfade (Happy Path)
   - Randwerte (leer, 0, Maximum, Sonderzeichen, Unicode)
   - Fehler- und Ablehnungspfade (ungültige Eingaben, fehlende Dateien, Timeouts)
   - Zustandsübergänge und Idempotenz
3. **Robuste Assertions**: Teste beobachtbares Verhalten und Verträge statt fragiler Implementierungsdetails. Vermeide unnötige Mocks, wenn reale oder In-Memory-Komponenten schnell laufen.
4. **Ausführen & Prüfen**: Starte die neuen und bestehenden Tests tatsächlich und stelle sicher, dass alle deterministisch und schnell durchlaufen.
"#;

const SKILL_REFACTOR_MD: &str = r#"---
name: plugin-skill-refactor
description: Sicheres schrittweises Refactoring mit Verhaltensgarantie, klaren Modulgrenzen und kontinuierlicher Verifikation.
license: Apache-2.0
---

# Safe Refactoring

Verbessere Struktur, Lesbarkeit und Wartbarkeit von Code ohne unbeabsichtigte Verhaltensänderungen.

## Regeln
1. **Sicherheitsnetz zuerst**: Prüfe vorhandene Tests oder ergänze fehlende Charakterisierungstests, bevor du umbaust.
2. **Kleine, reversible Schritte**: Zerlege große Umbauten in klare Etappen (z. B. Typen klären → Funktionen extrahieren → Duplikate zusammenführen → totes Material entfernen).
3. **Kein Scope-Creep**: Vermische Refactoring nicht mit neuen Features oder unangeforderten API-Brüchen.
4. **Kontinuierliche Verifikation**: Führe nach jedem wesentlichen Schritt Build, Linter/Typecheck und Tests aus.
5. **Klarer Abschlussbericht**: Fasse kurz zusammen, was vereinfacht wurde und welche Checks erfolgreich liefen.
"#;

const SKILL_DOCS_WRITER_MD: &str = r#"---
name: plugin-skill-docs-writer
description: Aktuelle README-Dateien, API-Dokumentation, Architektur-Entscheidungen (ADRs) und präzise Beispiele direkt aus dem Code.
license: Apache-2.0
---

# Docs & ADR Writer

Erstelle und aktualisiere technische Dokumentation direkt auf Basis des tatsächlichen Quellcodes.

## Leitlinien
1. **Code als Wahrheitsquelle**: Lies Signaturen, Konfigurationen, CLI-Flags und Endpunkte im Code – rate niemals Parameter oder Standardwerte.
2. **Klare Struktur**:
   - **README**: Zweck, Schnellstart, Voraussetzungen, Konfiguration, häufige Aufgaben.
   - **API-Docs**: Parameter, Typen, Rückgaben, Fehlerfälle und kopierbare Beispiele.
   - **ADRs**: Kontext, Entscheidung, Alternativen und Konsequenzen.
3. **Prägnant & aktuell**: Kurze Sätze, konsistente Terminologie, keine veralteten Pfade oder toten Links.
4. **Abgleich**: Verifiziere, dass alle genannten Befehle, Dateipfade und Beispiele im Repository existieren.
"#;

const THEME_CODEX_NOIR_CSS: &str = r#":root {
  --shell: #f2f4f8;
  --bg: #ffffff;
  --sidebar: #f7f8fb;
  --panel: #fafbfd;
  --elev: #ffffff;
  --hover: #eceff5;
  --active: #e2e8f0;
  --line: #e4e8f0;
  --line-strong: #cbd5e1;
  --fg: #09090b;
  --fg-2: #27272a;
  --muted: #64748b;
  --accent: #0070f3;
  --accent-fg: #ffffff;
  --accent-soft: #e6f2ff;
  --ok: #15803d;
  --ok-soft: #e7f7ed;
  --warn: #b45309;
  --warn-soft: #fef3c7;
  --bad: #dc2626;
  --bad-soft: #fee2e2;
  --code: #f4f6fa;
  --user: #eef2f7;
  --link: #0060df;
}
:root[data-theme="dark"] {
  --shell: #050507;
  --bg: #0a0a0d;
  --sidebar: #070709;
  --panel: #101015;
  --elev: #15151c;
  --hover: #1d1e28;
  --active: #252736;
  --line: #20222d;
  --line-strong: #323648;
  --fg: #f4f6fb;
  --fg-2: #d4d8e4;
  --muted: #8a92a6;
  --accent: #38bdf8;
  --accent-fg: #04131c;
  --accent-soft: #0c2638;
  --ok: #4ade80;
  --ok-soft: #102a1d;
  --warn: #fbbf24;
  --warn-soft: #2e220b;
  --bad: #f87171;
  --bad-soft: #311518;
  --code: #12131a;
  --user: #181a24;
  --link: #7dd3fc;
}"#;

const THEME_TOKYO_NIGHT_CSS: &str = r#":root {
  --shell: #d5d6db;
  --bg: #e1e2e7;
  --sidebar: #d8dae2;
  --panel: #e6e7ed;
  --elev: #eef0f6;
  --hover: #cfd2dc;
  --active: #c4c8da;
  --line: #c9cddb;
  --line-strong: #b4b9cc;
  --fg: #343b58;
  --fg-2: #4c5372;
  --muted: #6c7394;
  --accent: #2e7de9;
  --accent-fg: #ffffff;
  --accent-soft: #d7e4fb;
  --ok: #387068;
  --ok-soft: #d8ece9;
  --warn: #8c6c3e;
  --warn-soft: #f0e6d5;
  --bad: #c64343;
  --bad-soft: #f5dcdc;
  --code: #d8dae3;
  --user: #d3d6e2;
  --link: #2e7de9;
}
:root[data-theme="dark"] {
  --shell: #13141c;
  --bg: #1a1b26;
  --sidebar: #16161e;
  --panel: #1f2335;
  --elev: #24283b;
  --hover: #292e42;
  --active: #333952;
  --line: #292e42;
  --line-strong: #3b4261;
  --fg: #c0caf5;
  --fg-2: #a9b1d6;
  --muted: #787c99;
  --accent: #7aa2f7;
  --accent-fg: #15161e;
  --accent-soft: #1f2b49;
  --ok: #9ece6a;
  --ok-soft: #1f2e1f;
  --warn: #e0af68;
  --warn-soft: #332a1c;
  --bad: #f7768e;
  --bad-soft: #3a1f29;
  --code: #1f2335;
  --user: #24283b;
  --link: #7dcfff;
}"#;

const THEME_CATPPUCCIN_CSS: &str = r#":root {
  --shell: #dce0e8;
  --bg: #eff1f5;
  --sidebar: #e6e9ef;
  --panel: #f4f5f9;
  --elev: #ffffff;
  --hover: #e2e5ee;
  --active: #d5d9e6;
  --line: #ccd0da;
  --line-strong: #bcc0cc;
  --fg: #4c4f69;
  --fg-2: #5c5f77;
  --muted: #6c6f85;
  --accent: #8839ef;
  --accent-fg: #ffffff;
  --accent-soft: #ede2fd;
  --ok: #40a02b;
  --ok-soft: #e2f2df;
  --warn: #df8e1d;
  --warn-soft: #fbf0db;
  --bad: #d20f39;
  --bad-soft: #f9dde3;
  --code: #e6e9ef;
  --user: #e3e6ef;
  --link: #1e66f5;
}
:root[data-theme="dark"] {
  --shell: #11111b;
  --bg: #1e1e2e;
  --sidebar: #181825;
  --panel: #232336;
  --elev: #2a2b3d;
  --hover: #313244;
  --active: #3b3d52;
  --line: #313244;
  --line-strong: #45475a;
  --fg: #cdd6f4;
  --fg-2: #bac2de;
  --muted: #9399b2;
  --accent: #cba6f7;
  --accent-fg: #11111b;
  --accent-soft: #312545;
  --ok: #a6e3a1;
  --ok-soft: #1f3325;
  --warn: #f9e2af;
  --warn-soft: #38301e;
  --bad: #f38ba8;
  --bad-soft: #3c212b;
  --code: #242538;
  --user: #2d2f44;
  --link: #89b4fa;
}"#;

const THEME_EMERALD_TERMINAL_CSS: &str = r#":root {
  --shell: #eef5f2;
  --bg: #f8fbfa;
  --sidebar: #f1f7f4;
  --panel: #f5faf7;
  --elev: #ffffff;
  --hover: #e5f0eb;
  --active: #d7e8e0;
  --line: #d9e6df;
  --line-strong: #bdd5c9;
  --fg: #0f241d;
  --fg-2: #244036;
  --muted: #547267;
  --accent: #059669;
  --accent-fg: #ffffff;
  --accent-soft: #dcf7ec;
  --ok: #047857;
  --ok-soft: #d9f5e9;
  --warn: #b45309;
  --warn-soft: #fef3c7;
  --bad: #dc2626;
  --bad-soft: #fee2e2;
  --code: #edf5f1;
  --user: #e6f2ec;
  --link: #047857;
}
:root[data-theme="dark"] {
  --shell: #090e0d;
  --bg: #0e1614;
  --sidebar: #0b1110;
  --panel: #131e1b;
  --elev: #172521;
  --hover: #1e302b;
  --active: #253b35;
  --line: #1d2d28;
  --line-strong: #2d463f;
  --fg: #e2f2ec;
  --fg-2: #bdd8cf;
  --muted: #7ea396;
  --accent: #34d399;
  --accent-fg: #052016;
  --accent-soft: #0e3326;
  --ok: #4ade80;
  --ok-soft: #103121;
  --warn: #fbbf24;
  --warn-soft: #31260f;
  --bad: #fb7185;
  --bad-soft: #381821;
  --code: #121d1a;
  --user: #192924;
  --link: #6ee7b7;
}"#;

const CATALOG: &[CatalogEntry] = &[
    // ---------- MCP-Server ----------
    CatalogEntry {
        id: "mcp-github",
        name: "GitHub MCP",
        kind: "mcp",
        description: "Issues, Pull Requests, Repositories, Branches und Code-Suche direkt über die GitHub-API nutzen.",
        author: "Model Context Protocol",
        version: "1.2.0",
        category: "MCP-Server",
        icon: "github",
        source_url: "https://github.com/modelcontextprotocol/servers",
        tags: &["github", "git", "pr", "issues", "repos", "mcp"],
        payload: CatalogPayload::Mcp {
            command: "npx",
            args: &["-y", "@modelcontextprotocol/server-github"],
            required_env: GITHUB_ENV,
        },
    },
    CatalogEntry {
        id: "mcp-playwright",
        name: "Playwright Browser",
        kind: "mcp",
        description: "Echte Browser-Automatisierung für UI-Tests, Formular-Flows, DOM-Inspektion und Screenshots.",
        author: "Microsoft Playwright",
        version: "1.0.0",
        category: "MCP-Server",
        icon: "globe",
        source_url: "https://github.com/microsoft/playwright-mcp",
        tags: &["playwright", "browser", "e2e", "web", "testing", "mcp"],
        payload: CatalogPayload::Mcp {
            command: "npx",
            args: &["-y", "@playwright/mcp@latest"],
            required_env: &[],
        },
    },
    CatalogEntry {
        id: "mcp-context7",
        name: "Context7 Live-Docs",
        kind: "mcp",
        description: "Lädt aktuelle Bibliotheks- und Framework-Dokumentation samt Codebeispielen direkt in den Agenten-Kontext.",
        author: "Upstash",
        version: "1.1.0",
        category: "MCP-Server",
        icon: "book",
        source_url: "https://github.com/upstash/context7",
        tags: &["docs", "documentation", "context7", "libraries", "api", "mcp"],
        payload: CatalogPayload::Mcp {
            command: "npx",
            args: &["-y", "@upstash/context7-mcp@latest"],
            required_env: CONTEXT7_ENV,
        },
    },
    CatalogEntry {
        id: "mcp-postgres",
        name: "PostgreSQL Read/Query",
        kind: "mcp",
        description: "Tabellenschemata inspizieren und schreibgeschützte SQL-Abfragen auf PostgreSQL-Datenbanken ausführen.",
        author: "Model Context Protocol",
        version: "1.0.0",
        category: "MCP-Server",
        icon: "database",
        source_url: "https://github.com/modelcontextprotocol/servers",
        tags: &["postgres", "postgresql", "sql", "database", "datenbank", "mcp"],
        payload: CatalogPayload::Mcp {
            command: "npx",
            args: &["-y", "@modelcontextprotocol/server-postgres"],
            required_env: POSTGRES_ENV,
        },
    },
    CatalogEntry {
        id: "mcp-memory",
        name: "Persistentes Gedächtnis",
        kind: "mcp",
        description: "Lokaler Knowledge Graph als Langzeitgedächtnis für Architekturentscheidungen, Fakten und Beziehungen.",
        author: "Model Context Protocol",
        version: "1.0.0",
        category: "MCP-Server",
        icon: "brain",
        source_url: "https://github.com/modelcontextprotocol/servers",
        tags: &["memory", "knowledge", "graph", "gedächtnis", "kontext", "mcp"],
        payload: CatalogPayload::Mcp {
            command: "npx",
            args: &["-y", "@modelcontextprotocol/server-memory"],
            required_env: &[],
        },
    },
    CatalogEntry {
        id: "mcp-filesystem",
        name: "Dateisystem-Zugriff",
        kind: "mcp",
        description: "Erweiterter, kontrollierter Zugriff auf freigegebene Verzeichnisse und Dateien außerhalb des Projekts.",
        author: "Model Context Protocol",
        version: "1.0.0",
        category: "MCP-Server",
        icon: "folder",
        source_url: "https://github.com/modelcontextprotocol/servers",
        tags: &["filesystem", "files", "dateien", "ordner", "mcp"],
        payload: CatalogPayload::Mcp {
            command: "npx",
            args: &["-y", "@modelcontextprotocol/server-filesystem"],
            required_env: FILESYSTEM_ENV,
        },
    },
    CatalogEntry {
        id: "mcp-sequential-thinking",
        name: "Sequential Thinking",
        kind: "mcp",
        description: "Strukturiertes Schritt-für-Schritt-Denken mit dynamischen Hypothesen, Revisionen und Verzweigungen.",
        author: "Model Context Protocol",
        version: "1.0.0",
        category: "MCP-Server",
        icon: "sparkles",
        source_url: "https://github.com/modelcontextprotocol/servers",
        tags: &["thinking", "reasoning", "planung", "analyse", "mcp"],
        payload: CatalogPayload::Mcp {
            command: "npx",
            args: &["-y", "@modelcontextprotocol/server-sequential-thinking"],
            required_env: &[],
        },
    },
    CatalogEntry {
        id: "mcp-fetch",
        name: "Web Fetch",
        kind: "mcp",
        description: "Ruft Webseiten und Online-Dokumente über `uvx mcp-server-fetch` ab und bereitet sie sauber als Markdown auf.",
        author: "Model Context Protocol",
        version: "1.0.0",
        category: "MCP-Server",
        icon: "download",
        source_url: "https://github.com/modelcontextprotocol/servers",
        tags: &["fetch", "http", "web", "markdown", "uvx", "mcp"],
        payload: CatalogPayload::Mcp {
            command: "uvx",
            args: &["mcp-server-fetch"],
            required_env: &[],
        },
    },
    // ---------- Skills ----------
    CatalogEntry {
        id: "skill-code-review",
        name: "Code Review Pro",
        kind: "skill",
        description: "Gründliches PR- & Architektur-Review mit Checkliste für Sicherheit, Korrektheit, Performance und Tests.",
        author: "Brise Curated",
        version: "1.0.0",
        category: "Skills",
        icon: "shield",
        source_url: "https://brise.dev/plugins/skill-code-review",
        tags: &["review", "pr", "security", "qualität", "skill"],
        payload: CatalogPayload::Skill {
            markdown: SKILL_CODE_REVIEW_MD,
        },
    },
    CatalogEntry {
        id: "skill-bug-hunter",
        name: "Bug Hunter",
        kind: "skill",
        description: "Systematische Fehlersuche mit zuverlässiger Reproduktion, Root-Cause-Analyse und Regressionstests.",
        author: "Brise Curated",
        version: "1.0.0",
        category: "Skills",
        icon: "bug",
        source_url: "https://brise.dev/plugins/skill-bug-hunter",
        tags: &["bug", "debug", "root-cause", "fix", "skill"],
        payload: CatalogPayload::Skill {
            markdown: SKILL_BUG_HUNTER_MD,
        },
    },
    CatalogEntry {
        id: "skill-test-writer",
        name: "Test Writer",
        kind: "skill",
        description: "Erstellt automatisierte Unit- & Integrationstests nach Projektkonventionen inklusive Rand- und Fehlerfällen.",
        author: "Brise Curated",
        version: "1.0.0",
        category: "Skills",
        icon: "flask",
        source_url: "https://brise.dev/plugins/skill-test-writer",
        tags: &["tests", "unit", "integration", "qa", "skill"],
        payload: CatalogPayload::Skill {
            markdown: SKILL_TEST_WRITER_MD,
        },
    },
    CatalogEntry {
        id: "skill-refactor",
        name: "Safe Refactoring",
        kind: "skill",
        description: "Sicheres, schrittweises Refactoring mit Verhaltensgarantie, kleinteiligen Schritten und kontinuierlicher Prüfung.",
        author: "Brise Curated",
        version: "1.0.0",
        category: "Skills",
        icon: "wrench",
        source_url: "https://brise.dev/plugins/skill-refactor",
        tags: &["refactor", "clean-code", "architektur", "wartbarkeit", "skill"],
        payload: CatalogPayload::Skill {
            markdown: SKILL_REFACTOR_MD,
        },
    },
    CatalogEntry {
        id: "skill-docs-writer",
        name: "Docs & ADR Writer",
        kind: "skill",
        description: "Schreibt und pflegt präzise README-Dateien, API-Dokumentation und Architektur-Entscheidungen (ADRs).",
        author: "Brise Curated",
        version: "1.0.0",
        category: "Skills",
        icon: "file-text",
        source_url: "https://brise.dev/plugins/skill-docs-writer",
        tags: &["docs", "readme", "adr", "api", "dokumentation", "skill"],
        payload: CatalogPayload::Skill {
            markdown: SKILL_DOCS_WRITER_MD,
        },
    },
    // ---------- Themes ----------
    CatalogEntry {
        id: "theme-codex-noir",
        name: "Codex Noir",
        kind: "theme",
        description: "Ultra-Kontrast Codex Schwarz/Weiß mit klarem Eisblau-Akzent für maximal fokussiertes Arbeiten.",
        author: "Brise Design",
        version: "1.0.0",
        category: "Themes",
        icon: "moon",
        source_url: "https://brise.dev/plugins/theme-codex-noir",
        tags: &["theme", "codex", "noir", "dark", "kontrast", "eisblau"],
        payload: CatalogPayload::Theme {
            css: THEME_CODEX_NOIR_CSS,
            swatches: &["#0a0a0d", "#15151c", "#38bdf8", "#f4f6fb"],
        },
    },
    CatalogEntry {
        id: "theme-tokyo-night",
        name: "Tokyo Night",
        kind: "theme",
        description: "Beliebte Tokyo-Night-Farbpalette mit tiefem Nachtblau, klaren Akzenten und ruhigem Kontrast.",
        author: "Brise Design",
        version: "1.0.0",
        category: "Themes",
        icon: "palette",
        source_url: "https://brise.dev/plugins/theme-tokyo-night",
        tags: &["theme", "tokyo", "night", "dark", "blau"],
        payload: CatalogPayload::Theme {
            css: THEME_TOKYO_NIGHT_CSS,
            swatches: &["#1a1b26", "#24283b", "#7aa2f7", "#9ece6a"],
        },
    },
    CatalogEntry {
        id: "theme-catppuccin",
        name: "Catppuccin Mocha / Latte",
        kind: "theme",
        description: "Sanfte, augenschonende Catppuccin-Farben – harmonisch abgestimmt für Hell- (Latte) und Dunkelmodus (Mocha).",
        author: "Brise Design",
        version: "1.0.0",
        category: "Themes",
        icon: "palette",
        source_url: "https://brise.dev/plugins/theme-catppuccin",
        tags: &["theme", "catppuccin", "mocha", "latte", "pastell"],
        payload: CatalogPayload::Theme {
            css: THEME_CATPPUCCIN_CSS,
            swatches: &["#1e1e2e", "#313244", "#cba6f7", "#a6e3a1"],
        },
    },
    CatalogEntry {
        id: "theme-emerald-terminal",
        name: "Emerald Terminal",
        kind: "theme",
        description: "Smaragdgrüner Entwickler-Akzent mit ruhigen Schiefer-Oberflächen im modernen Terminal-Stil.",
        author: "Brise Design",
        version: "1.0.0",
        category: "Themes",
        icon: "terminal",
        source_url: "https://brise.dev/plugins/theme-emerald-terminal",
        tags: &["theme", "emerald", "grün", "terminal", "developer"],
        payload: CatalogPayload::Theme {
            css: THEME_EMERALD_TERMINAL_CSS,
            swatches: &["#0e1614", "#172521", "#34d399", "#059669"],
        },
    },
    // ---------- Automationen ----------
    CatalogEntry {
        id: "auto-daily-audit",
        name: "Täglicher Bug- & Sicherheits-Check",
        kind: "automation",
        description: "Prüft täglich die letzten Änderungen im Projekt auf Sicherheitsrisiken, potenzielle Bugs und problematische Muster.",
        author: "Brise Curated",
        version: "1.0.0",
        category: "Automationen",
        icon: "clock",
        source_url: "https://brise.dev/plugins/auto-daily-audit",
        tags: &["automation", "audit", "security", "bugs", "täglich"],
        payload: CatalogPayload::Automation {
            name: "Täglicher Bug- & Sicherheits-Check",
            time: "08:30",
            prompt: "Prüfe die Änderungen der letzten 24 Stunden (`git log -n 10 --stat` und `git diff`) sowie offensichtliche Sicherheits- und Bug-Risiken im Projekt. Erstelle einen knappen, priorisierten Bericht mit Datei- und Zeilenangaben und konkreten Verbesserungsvorschlägen.",
        },
    },
    CatalogEntry {
        id: "auto-test-watch",
        name: "Test- & Build-Wächter",
        kind: "automation",
        description: "Regelmäßige Test- und Build-Prüfung mit automatischer Fehleranalyse und gezielter Behebung.",
        author: "Brise Curated",
        version: "1.0.0",
        category: "Automationen",
        icon: "activity",
        source_url: "https://brise.dev/plugins/auto-test-watch",
        tags: &["automation", "tests", "build", "ci", "watch"],
        payload: CatalogPayload::Automation {
            name: "Test- & Build-Wächter",
            time: "09:00",
            prompt: "Führe die Test-Suite und den Build-/Typecheck dieses Projekts aus. Falls Fehler oder Warnungen auftreten, analysiere die Ursache, behebe eindeutige Regressionen sauber, führe die Prüfungen erneut aus und fasse das Ergebnis zusammen.",
        },
    },
];

// ---------- Hilfsfunktionen ----------

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn plugins_file() -> PathBuf {
    data_dir().join("plugins.json")
}

fn custom_css_file() -> PathBuf {
    data_dir().join("custom").join("custom.css")
}

fn plugin_skill_dir(id: &str) -> PathBuf {
    crate::skills::skills_dir().join(format!("plugin-{}", slugify(id)))
}

/// Normalisiert einen Namen oder eine ID zu einem sicheren Dateisystem-Slug (`a-z0-9-`).
pub fn slugify(input: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in input.trim().chars() {
        let mapped = match ch {
            'ä' | 'Ä' => "ae",
            'ö' | 'Ö' => "oe",
            'ü' | 'Ü' => "ue",
            'ß' => "ss",
            _ => "",
        };
        if !mapped.is_empty() {
            out.push_str(mapped);
            prev_dash = false;
            continue;
        }
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() {
            out.push(lower);
            prev_dash = false;
        } else if !out.is_empty() && !prev_dash {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "plugin".into()
    } else {
        trimmed.chars().take(48).collect::<String>().trim_end_matches('-').to_string()
    }
}

/// Erzeugt eine gültige `SKILL.md` mit YAML-Frontmatter (`name`, `description`).
/// Hat `markdown` bereits ein eigenes YAML-Frontmatter, wird es unverändert übernommen.
pub fn build_skill_markdown(id: &str, name: &str, description: &str, markdown: &str) -> String {
    let trimmed = markdown.trim();
    if trimmed.starts_with("---\n") || trimmed.starts_with("---\r\n") {
        let mut out = trimmed.to_string();
        if !out.ends_with('\n') {
            out.push('\n');
        }
        return out;
    }
    let skill_name = format!("plugin-{}", slugify(id));
    let safe_desc = description
        .replace('\r', " ")
        .replace('\n', " ")
        .replace('"', "'")
        .trim()
        .to_string();
    let heading = name.trim();
    let body = if trimmed.is_empty() {
        format!("# {heading}\n\n{safe_desc}\n")
    } else {
        trimmed.to_string()
    };
    format!(
        "---\nname: {skill_name}\ndescription: \"{safe_desc}\"\n---\n\n{body}\n"
    )
}

/// Fügt einen verwalteten Theme-CSS-Block ein, ersetzt ihn oder entfernt ihn,
/// ohne sonstiges nutzerdefiniertes CSS in `custom.css` zu verlieren.
pub fn merge_theme_css(existing: &str, active: Option<(&str, &str)>) -> String {
    let cleaned = strip_theme_block(existing);
    match active {
        Some((id, css)) if !css.trim().is_empty() => {
            let block = format!("{THEME_START_PREFIX}{id} */\n{}\n{THEME_END_MARKER}", css.trim());
            if cleaned.is_empty() {
                format!("{block}\n")
            } else {
                format!("{cleaned}\n\n{block}\n")
            }
        }
        _ => {
            if cleaned.is_empty() {
                String::new()
            } else {
                format!("{cleaned}\n")
            }
        }
    }
}

fn strip_theme_block(css: &str) -> String {
    let mut result = css.to_string();
    while let Some(start) = result.find(THEME_START_PREFIX) {
        if let Some(rel_end) = result[start..].find(THEME_END_MARKER) {
            let end = start + rel_end + THEME_END_MARKER.len();
            result.replace_range(start..end, "");
        } else {
            result.truncate(start);
            break;
        }
    }
    result.trim().to_string()
}

fn load_installed() -> Vec<InstalledPlugin> {
    let path = plugins_file();
    let Ok(bytes) = std::fs::read(&path) else {
        return Vec::new();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn save_installed(list: &[InstalledPlugin]) -> CmdResult<()> {
    let path = plugins_file();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Datenordner anlegen fehlgeschlagen: {e}"))?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_vec_pretty(list).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, json).map_err(|e| format!("plugins.json schreiben fehlgeschlagen: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("plugins.json speichern fehlgeschlagen: {e}"))?;
    Ok(())
}

fn write_skill_file(plugin: &InstalledPlugin) -> CmdResult<()> {
    let dir = plugin_skill_dir(&plugin.id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Skill-Ordner anlegen fehlgeschlagen: {e}"))?;
    let raw_md = plugin
        .config
        .get("markdown")
        .and_then(Value::as_str)
        .or_else(|| {
            find_catalog(&plugin.id).and_then(|c| match c.payload {
                CatalogPayload::Skill { markdown } => Some(markdown),
                _ => None,
            })
        })
        .unwrap_or("");
    let content = build_skill_markdown(&plugin.id, &plugin.name, &plugin.description, raw_md);
    std::fs::write(dir.join("SKILL.md"), content)
        .map_err(|e| format!("SKILL.md schreiben fehlgeschlagen: {e}"))?;
    Ok(())
}

fn remove_skill_file(id: &str) -> CmdResult<()> {
    let dir = plugin_skill_dir(id);
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| format!("Skill entfernen fehlgeschlagen: {e}"))?;
    }
    Ok(())
}

fn sync_theme_css(installed: &[InstalledPlugin]) -> CmdResult<()> {
    let active = installed
        .iter()
        .find(|p| p.kind == "theme" && p.enabled)
        .and_then(|p| {
            let css = p
                .config
                .get("css")
                .and_then(Value::as_str)
                .or_else(|| {
                    find_catalog(&p.id).and_then(|c| match c.payload {
                        CatalogPayload::Theme { css, .. } => Some(css),
                        _ => None,
                    })
                })?;
            Some((p.id.as_str(), css))
        });
    let file = custom_css_file();
    let existing = std::fs::read_to_string(&file).unwrap_or_default();
    let next = merge_theme_css(&existing, active);
    if !next.is_empty() || file.exists() {
        if let Some(parent) = file.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("Custom-Ordner anlegen fehlgeschlagen: {e}"))?;
        }
        std::fs::write(&file, next).map_err(|e| format!("custom.css schreiben fehlgeschlagen: {e}"))?;
    }
    Ok(())
}

fn find_catalog(id: &str) -> Option<&'static CatalogEntry> {
    CATALOG.iter().find(|entry| entry.id == id)
}

fn catalog_required_env(entry: &CatalogEntry) -> Vec<EnvField> {
    match &entry.payload {
        CatalogPayload::Mcp { required_env, .. } => required_env
            .iter()
            .map(|e| EnvField {
                key: e.key.into(),
                label: e.label.into(),
                placeholder: e.placeholder.into(),
                secret: e.secret,
                optional: e.optional,
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn catalog_config(entry: &CatalogEntry, env: &HashMap<String, String>) -> Value {
    match &entry.payload {
        CatalogPayload::Mcp { command, args, .. } => json!({
            "command": command,
            "args": args,
            "env": env,
        }),
        CatalogPayload::Skill { markdown } => json!({
            "markdown": markdown,
        }),
        CatalogPayload::Theme { css, swatches } => json!({
            "css": css,
            "swatches": swatches,
        }),
        CatalogPayload::Automation { name, time, prompt } => json!({
            "automation": {
                "name": name,
                "time": time,
                "prompt": prompt,
            }
        }),
    }
}

fn extract_env(config: &Value) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(obj) = config.get("env").and_then(Value::as_object) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                if !s.trim().is_empty() {
                    out.insert(k.clone(), s.to_string());
                }
            }
        }
    }
    out
}

fn view_from_catalog(entry: &CatalogEntry, installed: Option<&InstalledPlugin>) -> PluginView {
    let env = installed.map(|p| extract_env(&p.config)).unwrap_or_default();
    let config = installed
        .map(|p| p.config.clone())
        .unwrap_or_else(|| catalog_config(entry, &env));
    PluginView {
        id: entry.id.into(),
        name: entry.name.into(),
        kind: entry.kind.into(),
        description: entry.description.into(),
        author: entry.author.into(),
        version: entry.version.into(),
        category: entry.category.into(),
        icon: entry.icon.into(),
        installed: installed.is_some(),
        enabled: installed.is_some_and(|p| p.enabled),
        builtin_catalog: true,
        installed_at: installed.map(|p| p.installed_at),
        source_url: Some(entry.source_url.into()),
        required_env: catalog_required_env(entry),
        env,
        config,
        tags: entry.tags.iter().map(|t| (*t).into()).collect(),
    }
}

fn view_from_custom(plugin: &InstalledPlugin) -> PluginView {
    let icon = match plugin.kind.as_str() {
        "mcp" => "plug",
        "skill" => "sparkles",
        "theme" => "palette",
        "automation" => "clock",
        _ => "puzzle",
    };
    PluginView {
        id: plugin.id.clone(),
        name: plugin.name.clone(),
        kind: plugin.kind.clone(),
        description: plugin.description.clone(),
        author: plugin.author.clone(),
        version: plugin.version.clone(),
        category: plugin.category.clone(),
        icon: icon.into(),
        installed: true,
        enabled: plugin.enabled,
        builtin_catalog: false,
        installed_at: Some(plugin.installed_at),
        source_url: plugin.source_url.clone(),
        required_env: Vec::new(),
        env: extract_env(&plugin.config),
        config: plugin.config.clone(),
        tags: vec!["custom".into(), plugin.kind.clone()],
    }
}

fn category_for_kind(kind: &str) -> &'static str {
    match kind {
        "mcp" => "MCP-Server",
        "skill" => "Skills",
        "theme" => "Themes",
        "automation" => "Automationen",
        _ => "Sonstiges",
    }
}

// ---------- Integration mit agent.rs ----------

/// Liefert alle aktivierten MCP-Plugins im ACP-Format für `agent.rs` (`session/new` & `session/load`).
/// Format pro Eintrag: `{ "name": ..., "command": ..., "args": [...], "env": [...] }`.
pub fn active_mcp_entries() -> Vec<Value> {
    let installed = load_installed();
    let mut entries = Vec::new();
    for plugin in installed.into_iter().filter(|p| p.kind == "mcp" && p.enabled) {
        let Some(raw_cmd) = plugin.config.get("command").and_then(Value::as_str) else {
            continue;
        };
        let command = raw_cmd.trim();
        if command.is_empty() {
            continue;
        }
        let resolved_cmd = if command == "npx" {
            crate::skills::find_npx()
                .map(|p| p.display().to_string())
                .unwrap_or_else(|| "npx".into())
        } else {
            command.to_string()
        };

        let mut args: Vec<String> = plugin
            .config
            .get("args")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();

        let plugin_env = extract_env(&plugin.config);

        // Spezielle Argument-Konventionen für verbreitete MCP-Server berücksichtigen.
        if plugin.id == "mcp-postgres" {
            if let Some(url) = plugin_env.get("POSTGRES_URL").filter(|u| !u.trim().is_empty()) {
                if !args.iter().any(|a| a == url) {
                    args.push(url.clone());
                }
            }
        } else if plugin.id == "mcp-filesystem" && args.len() <= 2 {
            let root = plugin_env
                .get("MCP_FILESYSTEM_ROOT")
                .filter(|r| !r.trim().is_empty())
                .cloned()
                .or_else(|| dirs::home_dir().map(|h| h.display().to_string()));
            if let Some(root) = root {
                args.push(root);
            }
        }

        let mut env = crate::agent::child_env();
        for (k, v) in plugin_env {
            env.retain(|item| item.get("name").and_then(Value::as_str) != Some(k.as_str()));
            env.push(json!({ "name": k, "value": v }));
        }

        entries.push(json!({
            "name": plugin.id,
            "command": resolved_cmd,
            "args": args,
            "env": env,
        }));
    }
    entries
}

// ---------- Tauri-Commands ----------

/// Kuratierter Katalog zusammengeführt mit allen installierten und eigenen Plugins.
#[tauri::command]
pub fn plugins_catalog() -> CmdResult<Vec<PluginView>> {
    let installed = load_installed();
    let mut views: Vec<PluginView> = CATALOG
        .iter()
        .map(|entry| {
            let found = installed.iter().find(|p| p.id == entry.id);
            view_from_catalog(entry, found)
        })
        .collect();

    for plugin in &installed {
        if find_catalog(&plugin.id).is_none() {
            views.push(view_from_custom(plugin));
        }
    }
    Ok(views)
}

/// Installiert (oder aktualisiert) ein Katalog-Plugin inklusive optionaler Umgebungsvariablen.
#[tauri::command]
pub fn plugin_install(id: String, env: Option<HashMap<String, String>>) -> CmdResult<PluginView> {
    let clean_env: HashMap<String, String> = env
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(k, v)| {
            let k = k.trim().to_string();
            let v = v.trim().to_string();
            (!k.is_empty() && !v.is_empty()).then_some((k, v))
        })
        .collect();

    let mut installed = load_installed();

    if let Some(entry) = find_catalog(&id) {
        if entry.kind == "theme" {
            for other in &mut installed {
                if other.kind == "theme" && other.id != entry.id {
                    other.enabled = false;
                }
            }
        }
        let merged_env = if clean_env.is_empty() {
            installed
                .iter()
                .find(|p| p.id == entry.id)
                .map(|p| extract_env(&p.config))
                .unwrap_or_default()
        } else {
            clean_env
        };

        let plugin = InstalledPlugin {
            id: entry.id.into(),
            name: entry.name.into(),
            kind: entry.kind.into(),
            description: entry.description.into(),
            author: entry.author.into(),
            version: entry.version.into(),
            category: entry.category.into(),
            enabled: true,
            installed_at: now_ms(),
            source_url: Some(entry.source_url.into()),
            config: catalog_config(entry, &merged_env),
        };

        if plugin.kind == "skill" {
            write_skill_file(&plugin)?;
        }

        if let Some(existing) = installed.iter_mut().find(|p| p.id == plugin.id) {
            *existing = plugin.clone();
        } else {
            installed.push(plugin.clone());
        }

        if plugin.kind == "theme" {
            sync_theme_css(&installed)?;
        }

        save_installed(&installed)?;
        return Ok(view_from_catalog(entry, Some(&plugin)));
    }

    // Falls es ein bereits installiertes eigenes Plugin ist: Konfiguration (z. B. Env) aktualisieren.
    if let Some(idx) = installed.iter().position(|p| p.id == id) {
        if installed[idx].kind == "mcp" && !clean_env.is_empty() {
            if let Some(obj) = installed[idx].config.as_object_mut() {
                obj.insert("env".into(), json!(clean_env));
            }
        }
        installed[idx].enabled = true;
        let updated = installed[idx].clone();
        if updated.kind == "skill" {
            write_skill_file(&updated)?;
        }
        if updated.kind == "theme" {
            for (i, other) in installed.iter_mut().enumerate() {
                if i != idx && other.kind == "theme" {
                    other.enabled = false;
                }
            }
            sync_theme_css(&installed)?;
        }
        save_installed(&installed)?;
        return Ok(view_from_custom(&updated));
    }

    Err(format!("Unbekanntes Plugin „{id}“"))
}

/// Installiert ein benutzerdefiniertes Plugin (MCP-Server, Skill, Theme oder Automation).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn plugin_install_custom(
    name: String,
    kind: String,
    description: String,
    command: Option<String>,
    args: Option<Vec<String>>,
    skill_markdown: Option<String>,
    css: Option<String>,
) -> CmdResult<PluginView> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("Bitte einen Plugin-Namen angeben.".into());
    }
    let kind = kind.trim().to_ascii_lowercase();
    if !matches!(kind.as_str(), "mcp" | "skill" | "theme" | "automation") {
        return Err(format!("Ungültiger Plugin-Typ „{kind}“ (erlaubt: mcp, skill, theme, automation)."));
    }
    let description = {
        let d = description.trim();
        if d.is_empty() {
            format!("Benutzerdefiniertes {}-Plugin.", category_for_kind(&kind))
        } else {
            d.to_string()
        }
    };

    let config = match kind.as_str() {
        "mcp" => {
            let cmd = command
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("Für einen MCP-Server wird ein Startbefehl (z. B. npx oder uvx) benötigt.")?;
            let clean_args: Vec<String> = args
                .unwrap_or_default()
                .into_iter()
                .map(|a| a.trim().to_string())
                .filter(|a| !a.is_empty())
                .collect();
            json!({
                "command": cmd,
                "args": clean_args,
                "env": {},
            })
        }
        "skill" => {
            let md = skill_markdown
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("Für einen Skill wird Markdown-Inhalt benötigt.")?;
            json!({
                "markdown": md,
            })
        }
        "theme" => {
            let theme_css = css
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("Für ein Theme wird eigenes CSS benötigt.")?;
            json!({
                "css": theme_css,
                "swatches": ["#181818", "#242424", "#339cff", "#dfdfdf"],
            })
        }
        "automation" => {
            let prompt = skill_markdown
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(description.as_str());
            let time = command
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("08:30");
            json!({
                "automation": {
                    "name": name,
                    "time": time,
                    "prompt": prompt,
                }
            })
        }
        _ => unreachable!(),
    };

    let mut installed = load_installed();
    let base_id = format!("custom-{kind}-{}", slugify(&name));
    let mut id = base_id.clone();
    let mut suffix = 2u32;
    while installed.iter().any(|p| p.id == id) || find_catalog(&id).is_some() {
        id = format!("{base_id}-{suffix}");
        suffix += 1;
    }

    if kind == "theme" {
        for other in &mut installed {
            if other.kind == "theme" {
                other.enabled = false;
            }
        }
    }

    let plugin = InstalledPlugin {
        id,
        name,
        kind: kind.clone(),
        description,
        author: "Eigenes Plugin".into(),
        version: "1.0.0".into(),
        category: category_for_kind(&kind).into(),
        enabled: true,
        installed_at: now_ms(),
        source_url: None,
        config,
    };

    if plugin.kind == "skill" {
        write_skill_file(&plugin)?;
    }

    installed.push(plugin.clone());

    if plugin.kind == "theme" {
        sync_theme_css(&installed)?;
    }

    save_installed(&installed)?;
    Ok(view_from_custom(&plugin))
}

/// Aktiviert oder deaktiviert ein installiertes Plugin inklusive Nebenwirkungen.
#[tauri::command]
pub fn plugin_toggle(id: String, enabled: bool) -> CmdResult<PluginView> {
    let mut installed = load_installed();
    let Some(idx) = installed.iter().position(|p| p.id == id) else {
        return Err(format!("Plugin „{id}“ ist nicht installiert."));
    };

    let kind = installed[idx].kind.clone();
    if enabled && kind == "theme" {
        for (i, other) in installed.iter_mut().enumerate() {
            if i != idx && other.kind == "theme" {
                other.enabled = false;
            }
        }
    }
    installed[idx].enabled = enabled;
    let updated = installed[idx].clone();

    match kind.as_str() {
        "skill" => {
            if enabled {
                write_skill_file(&updated)?;
            } else {
                remove_skill_file(&updated.id)?;
            }
        }
        "theme" => {
            sync_theme_css(&installed)?;
        }
        _ => {}
    }

    save_installed(&installed)?;
    Ok(match find_catalog(&updated.id) {
        Some(entry) => view_from_catalog(entry, Some(&updated)),
        None => view_from_custom(&updated),
    })
}

/// Deinstalliert ein Plugin und räumt erzeugte Dateien/CSS sauber auf.
#[tauri::command]
pub fn plugin_uninstall(id: String) -> CmdResult<()> {
    let mut installed = load_installed();
    let Some(idx) = installed.iter().position(|p| p.id == id) else {
        return Err(format!("Plugin „{id}“ ist nicht installiert."));
    };
    let removed = installed.remove(idx);

    match removed.kind.as_str() {
        "skill" => remove_skill_file(&removed.id)?,
        "theme" => sync_theme_css(&installed)?,
        _ => {}
    }

    save_installed(&installed)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn catalog_is_valid_and_complete() {
        assert!(CATALOG.len() >= 16, "Katalog sollte mindestens 16 Plugins enthalten");
        let mut ids = HashSet::new();
        let mut kinds = HashSet::new();
        for entry in CATALOG {
            assert!(ids.insert(entry.id), "Doppelte Plugin-ID: {}", entry.id);
            assert!(!entry.name.trim().is_empty(), "Leerer Name für {}", entry.id);
            assert!(!entry.description.trim().is_empty(), "Leere Beschreibung für {}", entry.id);
            assert!(!entry.author.trim().is_empty(), "Leerer Autor für {}", entry.id);
            assert!(!entry.version.trim().is_empty(), "Leere Version für {}", entry.id);
            assert!(!entry.category.trim().is_empty(), "Leere Kategorie für {}", entry.id);
            assert!(
                matches!(entry.kind, "mcp" | "skill" | "theme" | "automation"),
                "Ungültiger Typ für {}: {}",
                entry.id,
                entry.kind
            );
            kinds.insert(entry.kind);

            match &entry.payload {
                CatalogPayload::Mcp { command, args, .. } => {
                    assert_eq!(entry.kind, "mcp");
                    assert!(!command.is_empty());
                    assert!(!args.is_empty());
                }
                CatalogPayload::Skill { markdown } => {
                    assert_eq!(entry.kind, "skill");
                    assert!(markdown.starts_with("---\n"));
                    assert!(markdown.contains("\nname: "));
                    assert!(markdown.contains("\ndescription: "));
                }
                CatalogPayload::Theme { css, swatches } => {
                    assert_eq!(entry.kind, "theme");
                    assert!(css.contains(":root"));
                    assert!(css.contains("--accent:"));
                    assert!(!swatches.is_empty());
                }
                CatalogPayload::Automation { name, time, prompt } => {
                    assert_eq!(entry.kind, "automation");
                    assert!(!name.is_empty());
                    assert_eq!(time.len(), 5);
                    assert!(!prompt.is_empty());
                }
            }
        }
        assert_eq!(kinds.len(), 4, "Alle 4 Plugin-Arten müssen vertreten sein");
    }

    #[test]
    fn slugify_handles_umlauts_symbols_and_paths() {
        assert_eq!(slugify("Mein MCP Server!"), "mein-mcp-server");
        assert_eq!(slugify("Täglicher Prüfer & Öl"), "taeglicher-pruefer-oel");
        assert_eq!(slugify("../../etc/passwd"), "etc-passwd");
        assert_eq!(slugify("   ---   "), "plugin");
        assert_eq!(slugify("skill-code-review"), "skill-code-review");
    }

    #[test]
    fn skill_markdown_generation_adds_or_preserves_frontmatter() {
        let generated = build_skill_markdown(
            "custom-skill-my-helper",
            "My Helper",
            "Hilft bei \"Tests\"\nund Checks.",
            "# Anleitung\n\nSchritt 1.",
        );
        assert!(generated.starts_with("---\nname: plugin-custom-skill-my-helper\n"));
        assert!(generated.contains("description: \"Hilft bei 'Tests' und Checks.\""));
        assert!(generated.contains("\n---\n\n# Anleitung\n\nSchritt 1.\n"));

        let existing = "---\nname: custom-name\ndescription: Eigene Beschreibung\n---\n\n# Inhalt";
        let preserved = build_skill_markdown("ignored", "Ignored", "Ignored", existing);
        assert!(preserved.starts_with("---\nname: custom-name\n"));
        assert!(preserved.ends_with("# Inhalt\n"));
    }

    #[test]
    fn merge_theme_css_updates_and_clears_without_clobbering_user_css() {
        let user_css = "body { letter-spacing: 0.01em; }";
        let with_theme = merge_theme_css(user_css, Some(("theme-codex-noir", ":root { --accent: #38bdf8; }")));
        assert!(with_theme.contains(user_css));
        assert!(with_theme.contains("BRISE-PLUGIN-THEME:START:theme-codex-noir"));
        assert!(with_theme.contains("--accent: #38bdf8"));

        let swapped = merge_theme_css(&with_theme, Some(("theme-tokyo-night", ":root { --accent: #7aa2f7; }")));
        assert!(swapped.contains(user_css));
        assert!(!swapped.contains("theme-codex-noir"));
        assert!(swapped.contains("theme-tokyo-night"));

        let cleared = merge_theme_css(&swapped, None);
        assert_eq!(cleared.trim(), user_css);

        let empty = merge_theme_css("/* BRISE-PLUGIN-THEME:START:a */\n:root{}\n/* BRISE-PLUGIN-THEME:END */\n", None);
        assert!(empty.is_empty());
    }
}
