import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Bug,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  FileText,
  FlaskConical,
  GitBranch,
  Layers,
  Moon,
  Palette,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  Wand2,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { api } from "../../lib/acp";
import { useStore, type Theme } from "../../lib/store";
import { Button, Spinner, Switch, clsx } from "../ui";

// ---------- Typen ----------

export type QuickActionIcon =
  | "bug"
  | "test"
  | "docs"
  | "refactor"
  | "feature"
  | "explain"
  | "git"
  | "perf"
  | "security";

export interface QuickAction {
  title: string;
  description: string;
  prompt: string;
  icon: string;
}

export interface ModProfile {
  id: string;
  name: string;
  description: string;
  css: string;
  accent: string | null;
  fontSize: number | null;
  theme: string | null;
  quickActions: QuickAction[];
  updatedAt: number;
}

type ModTab = "design" | "css" | "actions" | "profiles";
type RadiusScale = "compact" | "normal" | "rounded";
type DensityScale = "kompakt" | "standard" | "luftig";

interface TokenPalette {
  accent: string;
  bg: string;
  sidebar: string;
  panel: string;
  elev: string;
  fg: string;
  line: string;
}

interface StarterPreset {
  id: string;
  name: string;
  tagline: string;
  theme: "light" | "dark";
  radius: RadiusScale;
  density: DensityScale;
  tokens: TokenPalette;
  extraCss?: string;
}

interface Notice {
  kind: "ok" | "err";
  text: string;
}

// ---------- Konstanten & Voreinstellungen ----------

const TOKEN_START = "/* === BRISE MOD TOKENS START === */";
const TOKEN_END = "/* === BRISE MOD TOKENS END === */";

const LIGHT_DEFAULTS: TokenPalette = {
  accent: "#0285ff",
  bg: "#ffffff",
  sidebar: "#f9f9fb",
  panel: "#fbfbfc",
  elev: "#ffffff",
  fg: "#141417",
  line: "#e9e9ee",
};

const DARK_DEFAULTS: TokenPalette = {
  accent: "#3b9eff",
  bg: "#111114",
  sidebar: "#0e0e11",
  panel: "#151519",
  elev: "#1b1b20",
  fg: "#ececf0",
  line: "#23232a",
};

const TOKEN_FIELDS: { key: keyof TokenPalette; cssVar: string; label: string; hint: string }[] = [
  { key: "accent", cssVar: "--accent", label: "Akzent", hint: "Buttons, Fokus, aktive Elemente" },
  { key: "bg", cssVar: "--bg", label: "Hintergrund", hint: "Hauptfläche der Ansicht" },
  { key: "sidebar", cssVar: "--sidebar", label: "Seitenleiste", hint: "Projekt- & Session-Leiste" },
  { key: "panel", cssVar: "--panel", label: "Panel", hint: "Sekundäre Bereiche & Chips" },
  { key: "elev", cssVar: "--elev", label: "Karten", hint: "Erhöhte Flächen & Composer" },
  { key: "fg", cssVar: "--fg", label: "Text", hint: "Primäre Schriftfarbe" },
  { key: "line", cssVar: "--line", label: "Linien", hint: "Rahmen & Trennlinien" },
];

const STARTER_PRESETS: StarterPreset[] = [
  {
    id: "codex-minimal",
    name: "Codex Minimal",
    tagline: "Klares, reduziertes Hell-Design mit scharfen Kontrasten.",
    theme: "light",
    radius: "normal",
    density: "standard",
    tokens: {
      accent: "#0285ff",
      bg: "#ffffff",
      sidebar: "#f7f7f9",
      panel: "#fafafc",
      elev: "#ffffff",
      fg: "#111114",
      line: "#e6e6ec",
    },
  },
  {
    id: "midnight-glass",
    name: "Midnight Glass",
    tagline: "Tiefes Mitternachtsblau mit sanften Glasflächen.",
    theme: "dark",
    radius: "rounded",
    density: "standard",
    tokens: {
      accent: "#638cff",
      bg: "#090b12",
      sidebar: "#0c0f19",
      panel: "#111524",
      elev: "#161b2e",
      fg: "#eef1fa",
      line: "#232a42",
    },
    extraCss: `[data-brise="sidebar"],
[data-brise="side-panel"] {
  background: color-mix(in srgb, var(--sidebar) 84%, transparent);
  backdrop-filter: blur(14px);
}
[data-brise="composer"] > div {
  backdrop-filter: blur(10px);
}`,
  },
  {
    id: "warm-editorial",
    name: "Warm Editorial",
    tagline: "Papierwarme Cremetöne mit ruhigem Terrakotta-Akzent.",
    theme: "light",
    radius: "normal",
    density: "luftig",
    tokens: {
      accent: "#c25e2a",
      bg: "#faf7f2",
      sidebar: "#f3eee6",
      panel: "#f6f2ea",
      elev: "#fffdf9",
      fg: "#241f1a",
      line: "#e5ddd0",
    },
  },
  {
    id: "cyberpunk-neon",
    name: "Cyberpunk Neon",
    tagline: "Kontrastreiches Synth-Dark mit Neon-Magenta-Leuchten.",
    theme: "dark",
    radius: "compact",
    density: "kompakt",
    tokens: {
      accent: "#ff2e97",
      bg: "#090712",
      sidebar: "#0e0a1c",
      panel: "#130f26",
      elev: "#1a1433",
      fg: "#f4eeff",
      line: "#2f2354",
    },
    extraCss: `[data-brise="composer"]:focus-within {
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 55%, transparent), 0 0 22px color-mix(in srgb, var(--accent) 18%, transparent);
  border-radius: 1rem;
}`,
  },
  {
    id: "forest-mono",
    name: "Forest Mono",
    tagline: "Ruhiges Dunkelgrün mit Smaragd-Akzent für lange Sessions.",
    theme: "dark",
    radius: "normal",
    density: "standard",
    tokens: {
      accent: "#2ec27e",
      bg: "#0c1310",
      sidebar: "#090f0c",
      panel: "#101a15",
      elev: "#15231c",
      fg: "#e7f3ec",
      line: "#21352b",
    },
  },
  {
    id: "high-contrast",
    name: "High Contrast",
    tagline: "Maximale Lesbarkeit mit klaren Kanten und Signal-Akzent.",
    theme: "dark",
    radius: "compact",
    density: "standard",
    tokens: {
      accent: "#ffd60a",
      bg: "#000000",
      sidebar: "#060606",
      panel: "#0b0b0b",
      elev: "#121212",
      fg: "#ffffff",
      line: "#52525b",
    },
  },
];

const SELECTOR_SNIPPETS: { selector: string; label: string; snippet: string }[] = [
  {
    selector: '[data-brise="sidebar"]',
    label: "Seitenleiste",
    snippet: `[data-brise="sidebar"] {\n  background: color-mix(in srgb, var(--sidebar) 88%, transparent);\n  backdrop-filter: blur(12px);\n}\n`,
  },
  {
    selector: '[data-brise="header"]',
    label: "Kopfzeile",
    snippet: `[data-brise="header"] {\n  background: var(--panel);\n  border-bottom-color: var(--line-strong);\n}\n`,
  },
  {
    selector: '[data-brise="composer"]',
    label: "Composer",
    snippet: `[data-brise="composer"] {\n  transition: transform 150ms ease;\n}\n`,
  },
  {
    selector: '[data-brise="conversation"]',
    label: "Konversation",
    snippet: `[data-brise="conversation"] {\n  background: var(--bg);\n}\n`,
  },
  {
    selector: '[data-brise="side-panel"]',
    label: "Seitenpanel",
    snippet: `[data-brise="side-panel"] {\n  background: var(--panel);\n}\n`,
  },
  {
    selector: '[data-brise="terminal"]',
    label: "Terminal",
    snippet: `[data-brise="terminal"] {\n  border-top: 2px solid color-mix(in srgb, var(--accent) 40%, var(--line));\n}\n`,
  },
  {
    selector: '[data-brise="user-message"]',
    label: "Nutzer-Nachricht",
    snippet: `[data-brise="user-message"] > div {\n  border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--line));\n}\n`,
  },
  {
    selector: '[data-brise="assistant-message"]',
    label: "KI-Antwort",
    snippet: `[data-brise="assistant-message"] {\n  line-height: 1.65;\n}\n`,
  },
  {
    selector: '[data-brise="tool-group"]',
    label: "Werkzeug-Gruppe",
    snippet: `[data-brise="tool-group"] {\n  border-left: 2px solid color-mix(in srgb, var(--accent) 45%, transparent);\n  padding-left: 0.5rem;\n}\n`,
  },
];

const AI_MOD_EXAMPLES = [
  "Mach die Seitenleiste transparenter, färbe Buttons smaragdgrün und leg eine Schnellaktion 'Tests fixen' an",
  "Gib Brise ein warmes, ruhiges Papier-Theme mit weichen Ecken und größerer Schrift",
  "Erstelle einen ultrakompakten Fokus-Modus mit dunklem Graphit-Ton und blauer Akzentlinie",
];

const QUICK_ACTION_ICONS: { id: QuickActionIcon; label: string }[] = [
  { id: "bug", label: "Bug" },
  { id: "test", label: "Test" },
  { id: "docs", label: "Doku" },
  { id: "refactor", label: "Refactor" },
  { id: "feature", label: "Feature" },
  { id: "explain", label: "Erklären" },
  { id: "git", label: "Git" },
  { id: "perf", label: "Tempo" },
  { id: "security", label: "Sicherheit" },
];

const QUICK_ACTION_STARTERS: QuickAction[] = [
  {
    title: "Tests fixen",
    description: "Fehlgeschlagene Tests im Projekt finden und beheben",
    prompt: "Führe die Test-Suite aus, analysiere alle fehlgeschlagenen Tests und behebe die Ursachen sauber.",
    icon: "test",
  },
  {
    title: "Code-Review",
    description: "Aktuelle Git-Änderungen auf Bugs & Stil prüfen",
    prompt: "Prüfe den aktuellen Git-Diff gründlich auf Fehler, Randfälle, Performance und Lesbarkeit.",
    icon: "security",
  },
  {
    title: "Kurz erklären",
    description: "Architektur und Einstiegspunkte zusammenfassen",
    prompt: "Erkläre mir knapp die Architektur dieses Projekts und die wichtigsten Einstiegspunkte.",
    icon: "explain",
  },
];

const INPUT_CLS =
  "w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-[0.92em] text-fg placeholder:text-muted outline-none transition-colors focus:border-accent";

// ---------- Hilfsfunktionen ----------

function renderActionIcon(icon: string, className = "h-4 w-4"): ReactNode {
  switch (icon) {
    case "bug":
      return <Bug className={className} />;
    case "test":
      return <FlaskConical className={className} />;
    case "docs":
      return <FileText className={className} />;
    case "refactor":
      return <Wrench className={className} />;
    case "feature":
      return <Sparkles className={className} />;
    case "explain":
      return <BookOpen className={className} />;
    case "git":
      return <GitBranch className={className} />;
    case "perf":
      return <Zap className={className} />;
    case "security":
      return <ShieldCheck className={className} />;
    default:
      return <Sparkles className={className} />;
  }
}

function normalizeHex(raw: string, fallback: string): string {
  const s = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    const [, r, g, b] = s;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  const rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) {
    const toHex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, "0");
    return `#${toHex(rgb[1])}${toHex(rgb[2])}${toHex(rgb[3])}`;
  }
  return fallback;
}

function resolveTheme(theme: Theme): "light" | "dark" {
  if (theme === "dark") return "dark";
  if (theme === "light") return "light";
  if (typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

function readLiveTokens(resolved: "light" | "dark"): TokenPalette {
  const defaults = resolved === "dark" ? DARK_DEFAULTS : LIGHT_DEFAULTS;
  if (typeof window === "undefined") return { ...defaults };
  const style = getComputedStyle(document.documentElement);
  return {
    accent: normalizeHex(style.getPropertyValue("--accent"), defaults.accent),
    bg: normalizeHex(style.getPropertyValue("--bg"), defaults.bg),
    sidebar: normalizeHex(style.getPropertyValue("--sidebar"), defaults.sidebar),
    panel: normalizeHex(style.getPropertyValue("--panel"), defaults.panel),
    elev: normalizeHex(style.getPropertyValue("--elev"), defaults.elev),
    fg: normalizeHex(style.getPropertyValue("--fg"), defaults.fg),
    line: normalizeHex(style.getPropertyValue("--line"), defaults.line),
  };
}

function buildTokenCss(
  theme: "light" | "dark",
  tokens: TokenPalette,
  radius: RadiusScale,
  density: DensityScale,
  fontSize: number,
  extraCss?: string,
): string {
  const selector = theme === "dark" ? ':root[data-theme="dark"]' : ':root, :root[data-theme="light"]';
  const radiusLines =
    radius === "compact"
      ? [
          "  --radius-md: 0.25rem;",
          "  --radius-lg: 0.375rem;",
          "  --radius-xl: 0.5rem;",
          "  --radius-2xl: 0.625rem;",
        ]
      : radius === "rounded"
        ? [
            "  --radius-md: 0.625rem;",
            "  --radius-lg: 0.875rem;",
            "  --radius-xl: 1.25rem;",
            "  --radius-2xl: 1.5rem;",
          ]
        : [];

  const radiusOverride =
    radius === "compact"
      ? `\nmain, [data-brise="sidebar"] { border-radius: 0.5rem; }\n[data-brise="composer"] > div { border-radius: 0.625rem; }`
      : radius === "rounded"
        ? `\nmain, [data-brise="sidebar"] { border-radius: 1.25rem; }\n[data-brise="composer"] > div { border-radius: 1.5rem; }`
        : "";

  const densityOverride =
    density === "kompakt"
      ? `\nbody { line-height: 1.44; }\n[data-brise="header"] { height: 2.45rem; }\n[data-brise="sidebar"] { width: 248px; }`
      : density === "luftig"
        ? `\nbody { line-height: 1.66; }\n[data-brise="header"] { height: 3.1rem; }\n[data-brise="sidebar"] { width: 284px; }`
        : "";

  const extra = extraCss?.trim() ? `\n${extraCss.trim()}` : "";

  return [
    TOKEN_START,
    `${selector} {`,
    `  --accent: ${tokens.accent};`,
    `  --accent-soft: color-mix(in srgb, ${tokens.accent} 15%, ${tokens.bg});`,
    `  --bg: ${tokens.bg};`,
    `  --sidebar: ${tokens.sidebar};`,
    `  --shell: color-mix(in srgb, ${tokens.sidebar} 85%, ${theme === "dark" ? "#000000" : "#e5e7eb"});`,
    `  --panel: ${tokens.panel};`,
    `  --elev: ${tokens.elev};`,
    `  --fg: ${tokens.fg};`,
    `  --fg-2: color-mix(in srgb, ${tokens.fg} 78%, ${tokens.bg});`,
    `  --muted: color-mix(in srgb, ${tokens.fg} 52%, ${tokens.bg});`,
    `  --line: ${tokens.line};`,
    `  --line-strong: color-mix(in srgb, ${tokens.line} 70%, ${tokens.fg});`,
    `  --hover: color-mix(in srgb, ${tokens.fg} 6%, ${tokens.elev});`,
    `  --active: color-mix(in srgb, ${tokens.fg} 11%, ${tokens.elev});`,
    `  --app-font-size: ${fontSize}px;`,
    ...radiusLines,
    `}`,
    radiusOverride.trim(),
    densityOverride.trim(),
    extra.trim(),
    TOKEN_END,
  ]
    .filter(Boolean)
    .join("\n");
}

function mergeTokenBlock(existingCss: string, tokenBlock: string): string {
  const startIdx = existingCss.indexOf(TOKEN_START);
  const endIdx = existingCss.indexOf(TOKEN_END);
  if (startIdx !== -1 && endIdx !== -1 && endIdx >= startIdx) {
    const before = existingCss.slice(0, startIdx).trimEnd();
    const after = existingCss.slice(endIdx + TOKEN_END.length).trimStart();
    return [before, tokenBlock, after].filter(Boolean).join("\n\n");
  }
  const rest = existingCss.trim();
  return rest ? `${tokenBlock}\n\n${rest}` : tokenBlock;
}

function stripTokenBlock(existingCss: string): string {
  const startIdx = existingCss.indexOf(TOKEN_START);
  const endIdx = existingCss.indexOf(TOKEN_END);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) return existingCss;
  const before = existingCss.slice(0, startIdx).trimEnd();
  const after = existingCss.slice(endIdx + TOKEN_END.length).trimStart();
  return [before, after].filter(Boolean).join("\n\n");
}

function makeProfileId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const suffix = Math.random().toString(36).slice(2, 7);
  return slug ? `${slug}-${suffix}` : `mod-${suffix}`;
}

function formatDate(ts: number): string {
  if (!ts) return "Gerade eben";
  try {
    return new Intl.DateTimeFormat("de-DE", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ts));
  } catch {
    return "";
  }
}

// ---------- Hauptkomponente ----------

export function ModStudioView() {
  const prefs = useStore((s) => s.prefs);
  const setPrefs = useStore((s) => s.setPrefs);
  const storeQuickActions = useStore((s) => s.quickActions);
  const applyCustomization = useStore((s) => s.applyCustomization);
  const send = useStore((s) => s.send);
  const setView = useStore((s) => s.setView);
  const activeProject = useStore((s) => s.activeProject);

  const resolvedTheme = resolveTheme(prefs.theme);

  const [tab, setTab] = useState<ModTab>("design");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // KI-Mod-Leiste
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiSending, setAiSending] = useState(false);

  // Live-Customization-Zustand
  const [settingsBlob, setSettingsBlob] = useState<Record<string, unknown>>({});
  const [cssText, setCssText] = useState("");
  const [savedCss, setSavedCss] = useState("");
  const [livePreview, setLivePreview] = useState(true);
  const cssAreaRef = useRef<HTMLTextAreaElement | null>(null);

  // Visueller Modder (Tab 1)
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [tokens, setTokens] = useState<TokenPalette>(() => readLiveTokens(resolvedTheme));
  const [radius, setRadius] = useState<RadiusScale>("normal");
  const [density, setDensity] = useState<DensityScale>("standard");
  const [fontSize, setFontSize] = useState<number>(prefs.fontSize || 14);

  // Schnellaktionen (Tab 3)
  const [actionsDraft, setActionsDraft] = useState<QuickAction[]>([]);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [actionForm, setActionForm] = useState<QuickAction>({
    title: "",
    description: "",
    prompt: "",
    icon: "feature",
  });

  // Mod-Profile (Tab 4)
  const [profiles, setProfiles] = useState<ModProfile[]>([]);
  const [profileName, setProfileName] = useState("");
  const [profileDesc, setProfileDesc] = useState("");
  const [importJson, setImportJson] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Hinweis nach 5 Sekunden automatisch ausblenden
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [notice]);

  // Schriftgröße aus Store synchronisieren
  useEffect(() => {
    setFontSize(prefs.fontSize || 14);
  }, [prefs.fontSize]);

  // Initial laden: Customization + Mod-Profile
  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cust, profs] = await Promise.all([
        api.readCustomization(),
        invoke<ModProfile[]>("list_mod_profiles").catch(() => [] as ModProfile[]),
      ]);
      setSettingsBlob(cust.settings ?? {});
      setCssText(cust.css ?? "");
      setSavedCss(cust.css ?? "");
      const qa = Array.isArray(cust.settings?.quickActions)
        ? (cust.settings.quickActions as QuickAction[])
        : useStore.getState().quickActions;
      setActionsDraft(qa);
      setProfiles(Array.isArray(profs) ? profs : []);
      window.requestAnimationFrame(() => {
        setTokens(readLiveTokens(resolveTheme(useStore.getState().prefs.theme)));
      });
    } catch (e) {
      setNotice({ kind: "err", text: `Anpassungen konnten nicht geladen werden: ${e}` });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // Store-QuickActions übernehmen, wenn sie extern (z. B. per KI) geändert wurden
  useEffect(() => {
    setActionsDraft(storeQuickActions);
  }, [storeQuickActions]);

  // Hilfsfunktion: CSS speichern und sofort live anwenden
  const persistCss = useCallback(
    async (nextCss: string, silent = false) => {
      try {
        await invoke<void>("save_custom_css", { css: nextCss });
        setSavedCss(nextCss);
        applyCustomization({
          settings: { ...settingsBlob, quickActions: actionsDraft, overrides: undefined },
          css: nextCss,
        });
        if (!silent) {
          setNotice({ kind: "ok", text: "Live-CSS gespeichert und sofort angewendet." });
        }
      } catch (e) {
        setNotice({ kind: "err", text: `CSS konnte nicht gespeichert werden: ${e}` });
      }
    },
    [actionsDraft, applyCustomization, settingsBlob],
  );

  // Live-Vorschau im CSS-Editor (gedrosselt)
  useEffect(() => {
    if (tab !== "css" || !livePreview || loading) return;
    if (cssText === savedCss) return;
    const t = window.setTimeout(() => {
      void persistCss(cssText, true);
    }, 220);
    return () => window.clearTimeout(t);
  }, [cssText, livePreview, loading, persistCss, savedCss, tab]);

  const hasTokenBlock = useMemo(
    () => cssText.includes(TOKEN_START) && cssText.includes(TOKEN_END),
    [cssText],
  );

  const cssLineCount = useMemo(
    () => (cssText.trim() ? cssText.split("\n").length : 0),
    [cssText],
  );

  // ---------- Aktionen ----------

  async function handleResetAll() {
    setBusy(true);
    try {
      await invoke<void>("save_custom_css", { css: "" });
      setPrefs({ accent: null, fontSize: 14 });
      const fresh = await api.readCustomization().catch(() => ({
        settings: settingsBlob,
        css: "",
      }));
      applyCustomization({
        settings: { ...fresh.settings, overrides: undefined },
        css: "",
      });
      setSettingsBlob(fresh.settings ?? {});
      setCssText("");
      setSavedCss("");
      setActivePresetId(null);
      setRadius("normal");
      setDensity("standard");
      setFontSize(14);
      window.requestAnimationFrame(() => {
        setTokens(readLiveTokens(resolveTheme(useStore.getState().prefs.theme)));
      });
      setNotice({ kind: "ok", text: "Alle visuellen Mods und Custom-CSS wurden zurückgesetzt." });
    } catch (e) {
      setNotice({ kind: "err", text: `Zurücksetzen fehlgeschlagen: ${e}` });
    } finally {
      setBusy(false);
    }
  }

  async function handleAiMod() {
    const request = aiPrompt.trim();
    if (!request || aiSending) return;
    if (!activeProject) {
      setNotice({
        kind: "err",
        text: "Öffne zuerst ein Projekt, damit der KI-Agent den Mod für dich ausführen kann.",
      });
      return;
    }
    setAiSending(true);
    try {
      const structured = [
        "Bitte modde meine Brise-Oberfläche direkt live mithilfe der `brise-app` MCP-Werkzeuge (`brise_set_setting`, `brise_set_custom_css`, `brise_set_quick_actions`).",
        "",
        `Aktueller Stand: Theme=${resolvedTheme}, Schriftgröße=${fontSize}px, Akzent=${prefs.accent ?? "Standard"}.`,
        "",
        "Gewünschter Mod:",
        request,
        "",
        "Wende die Änderungen direkt an (ohne nur Code vorzuschlagen) und fasse danach kurz zusammen, was du angepasst hast.",
      ].join("\n");
      setAiPrompt("");
      setView("chat");
      await send(structured, []);
    } catch (e) {
      setNotice({ kind: "err", text: `KI-Mod konnte nicht gestartet werden: ${e}` });
    } finally {
      setAiSending(false);
    }
  }

  async function handleApplyPreset(preset: StarterPreset) {
    setBusy(true);
    try {
      setPrefs({ theme: preset.theme, accent: preset.tokens.accent, fontSize });
      const block = buildTokenCss(preset.theme, preset.tokens, preset.radius, preset.density, fontSize, preset.extraCss);
      const merged = mergeTokenBlock(cssText, block);
      setTokens({ ...preset.tokens });
      setRadius(preset.radius);
      setDensity(preset.density);
      setActivePresetId(preset.id);
      setCssText(merged);
      await persistCss(merged, true);
      setNotice({ kind: "ok", text: `Preset „${preset.name}“ live angewendet.` });
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyTokens() {
    setBusy(true);
    try {
      setPrefs({ accent: tokens.accent, fontSize });
      const block = buildTokenCss(resolvedTheme, tokens, radius, density, fontSize);
      const merged = mergeTokenBlock(cssText, block);
      setCssText(merged);
      setActivePresetId(null);
      await persistCss(merged, true);
      setNotice({ kind: "ok", text: "Token-Mod als Live-CSS angewendet." });
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveTokenMod() {
    setBusy(true);
    try {
      const stripped = stripTokenBlock(cssText);
      setPrefs({ accent: null, fontSize: 14 });
      setCssText(stripped);
      setActivePresetId(null);
      setRadius("normal");
      setDensity("standard");
      setFontSize(14);
      await persistCss(stripped, true);
      window.requestAnimationFrame(() => {
        setTokens(readLiveTokens(resolvedTheme));
      });
      setNotice({ kind: "ok", text: "Token-Mod entfernt (eigenes Custom-CSS blieb erhalten)." });
    } finally {
      setBusy(false);
    }
  }

  function insertSnippet(snippet: string) {
    const el = cssAreaRef.current;
    if (!el) {
      const next = cssText.trim() ? `${cssText.trimEnd()}\n\n${snippet}` : snippet;
      setCssText(next);
      return;
    }
    const start = el.selectionStart ?? cssText.length;
    const end = el.selectionEnd ?? cssText.length;
    const prefix = cssText.slice(0, start);
    const suffix = cssText.slice(end);
    const padBefore = prefix && !prefix.endsWith("\n\n") ? (prefix.endsWith("\n") ? "\n" : "\n\n") : "";
    const padAfter = suffix && !suffix.startsWith("\n") ? "\n" : "";
    const next = `${prefix}${padBefore}${snippet}${padAfter}${suffix}`;
    setCssText(next);
    const cursor = (prefix + padBefore + snippet).length;
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(cursor, cursor);
    });
  }

  // ---------- Schnellaktionen CRUD ----------

  async function persistQuickActions(nextActions: QuickAction[], message: string) {
    setBusy(true);
    try {
      await invoke<void>("save_quick_actions", { actions: nextActions });
      setActionsDraft(nextActions);
      const nextSettings = { ...settingsBlob, quickActions: nextActions };
      setSettingsBlob(nextSettings);
      applyCustomization({
        settings: { ...nextSettings, overrides: undefined },
        css: savedCss,
      });
      setNotice({ kind: "ok", text: message });
    } catch (e) {
      setNotice({ kind: "err", text: `Schnellaktionen konnten nicht gespeichert werden: ${e}` });
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveActionForm() {
    const title = actionForm.title.trim();
    const prompt = actionForm.prompt.trim();
    if (!title || !prompt) {
      setNotice({ kind: "err", text: "Bitte gib mindestens einen Titel und einen Prompt an." });
      return;
    }
    const entry: QuickAction = {
      title,
      description: actionForm.description.trim(),
      prompt,
      icon: actionForm.icon || "feature",
    };
    const next =
      editingIdx !== null
        ? actionsDraft.map((a, idx) => (idx === editingIdx ? entry : a))
        : [...actionsDraft, entry];
    await persistQuickActions(
      next,
      editingIdx !== null ? `Schnellaktion „${title}“ aktualisiert.` : `Schnellaktion „${title}“ hinzugefügt.`,
    );
    setEditingIdx(null);
    setActionForm({ title: "", description: "", prompt: "", icon: "feature" });
  }

  function startEditAction(idx: number) {
    const item = actionsDraft[idx];
    if (!item) return;
    setEditingIdx(idx);
    setActionForm({ ...item });
  }

  async function handleDeleteAction(idx: number) {
    const removed = actionsDraft[idx];
    const next = actionsDraft.filter((_, i) => i !== idx);
    if (editingIdx === idx) {
      setEditingIdx(null);
      setActionForm({ title: "", description: "", prompt: "", icon: "feature" });
    } else if (editingIdx !== null && editingIdx > idx) {
      setEditingIdx(editingIdx - 1);
    }
    await persistQuickActions(next, `Schnellaktion „${removed?.title ?? ""}“ entfernt.`);
  }

  async function handleMoveAction(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= actionsDraft.length) return;
    const next = [...actionsDraft];
    [next[idx], next[target]] = [next[target], next[idx]];
    await persistQuickActions(next, "Reihenfolge der Schnellaktionen gespeichert.");
  }

  // ---------- Mod-Profile CRUD & Teilen ----------

  async function reloadProfiles() {
    const list = await invoke<ModProfile[]>("list_mod_profiles").catch(() => [] as ModProfile[]);
    setProfiles(Array.isArray(list) ? list : []);
  }

  async function handleSaveProfile() {
    const name = profileName.trim();
    if (!name) {
      setNotice({ kind: "err", text: "Bitte gib deinem Mod-Profil einen Namen." });
      return;
    }
    setBusy(true);
    try {
      const profile: ModProfile = {
        id: makeProfileId(name),
        name,
        description: profileDesc.trim(),
        css: cssText,
        accent: prefs.accent,
        fontSize: prefs.fontSize,
        theme: prefs.theme,
        quickActions: actionsDraft,
        updatedAt: Date.now(),
      };
      await invoke<ModProfile>("save_mod_profile", { profile });
      await reloadProfiles();
      setProfileName("");
      setProfileDesc("");
      setNotice({ kind: "ok", text: `Mod-Profil „${name}“ gespeichert.` });
    } catch (e) {
      setNotice({ kind: "err", text: `Profil konnte nicht gespeichert werden: ${e}` });
    } finally {
      setBusy(false);
    }
  }

  async function applyProfileAndSync(profile: ModProfile, successMsg: string) {
    await invoke<void>("apply_mod_profile", { id: profile.id });
    const prefUpdates: Partial<typeof prefs> = {};
    if (profile.theme === "light" || profile.theme === "dark" || profile.theme === "system") {
      prefUpdates.theme = profile.theme;
    }
    if (profile.accent !== undefined) {
      prefUpdates.accent = profile.accent;
    }
    if (typeof profile.fontSize === "number" && profile.fontSize >= 10 && profile.fontSize <= 24) {
      prefUpdates.fontSize = profile.fontSize;
    }
    if (Object.keys(prefUpdates).length > 0) {
      setPrefs(prefUpdates);
    }
    const fresh = await api.readCustomization();
    setSettingsBlob(fresh.settings ?? {});
    setCssText(fresh.css ?? "");
    setSavedCss(fresh.css ?? "");
    const qa = Array.isArray(fresh.settings?.quickActions)
      ? (fresh.settings.quickActions as QuickAction[])
      : profile.quickActions;
    setActionsDraft(qa);
    applyCustomization({
      settings: { ...fresh.settings, overrides: undefined },
      css: fresh.css ?? "",
    });
    window.requestAnimationFrame(() => {
      setTokens(readLiveTokens(resolveTheme(useStore.getState().prefs.theme)));
    });
    setNotice({ kind: "ok", text: successMsg });
  }

  async function handleApplyProfile(profile: ModProfile) {
    setBusy(true);
    try {
      await applyProfileAndSync(profile, `Mod-Profil „${profile.name}“ aktiviert.`);
    } catch (e) {
      setNotice({ kind: "err", text: `Profil konnte nicht angewendet werden: ${e}` });
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteProfile(profile: ModProfile) {
    setBusy(true);
    try {
      await invoke<void>("delete_mod_profile", { id: profile.id });
      await reloadProfiles();
      setNotice({ kind: "ok", text: `Mod-Profil „${profile.name}“ gelöscht.` });
    } catch (e) {
      setNotice({ kind: "err", text: `Profil konnte nicht gelöscht werden: ${e}` });
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyProfileJson(profile: ModProfile) {
    try {
      await navigator.clipboard.writeText(JSON.stringify(profile, null, 2));
      setCopiedId(profile.id);
      window.setTimeout(() => setCopiedId((cur) => (cur === profile.id ? null : cur)), 2000);
      setNotice({ kind: "ok", text: `JSON für „${profile.name}“ in die Zwischenablage kopiert.` });
    } catch (e) {
      setNotice({ kind: "err", text: `Kopieren fehlgeschlagen: ${e}` });
    }
  }

  async function handleImportProfileJson() {
    const raw = importJson.trim();
    if (!raw) return;
    setBusy(true);
    try {
      const parsed = JSON.parse(raw) as Partial<ModProfile>;
      if (!parsed || typeof parsed !== "object" || typeof parsed.name !== "string" || !parsed.name.trim()) {
        throw new Error("Ungültiges Mod-JSON: Feld 'name' fehlt.");
      }
      const quickActions: QuickAction[] = Array.isArray(parsed.quickActions)
        ? parsed.quickActions
            .filter((a): a is QuickAction => Boolean(a && typeof a.title === "string" && typeof a.prompt === "string"))
            .map((a) => ({
              title: a.title,
              description: typeof a.description === "string" ? a.description : "",
              prompt: a.prompt,
              icon: typeof a.icon === "string" ? a.icon : "feature",
            }))
        : [];
      const profile: ModProfile = {
        id: typeof parsed.id === "string" && parsed.id.trim() ? parsed.id.trim() : makeProfileId(parsed.name),
        name: parsed.name.trim(),
        description: typeof parsed.description === "string" ? parsed.description.trim() : "",
        css: typeof parsed.css === "string" ? parsed.css : "",
        accent: typeof parsed.accent === "string" ? parsed.accent : null,
        fontSize: typeof parsed.fontSize === "number" ? parsed.fontSize : null,
        theme: typeof parsed.theme === "string" ? parsed.theme : null,
        quickActions,
        updatedAt: Date.now(),
      };
      const saved = await invoke<ModProfile>("save_mod_profile", { profile });
      await reloadProfiles();
      await applyProfileAndSync(saved, `Mod-Profil „${saved.name}“ importiert und live angewendet.`);
      setImportJson("");
    } catch (e) {
      setNotice({ kind: "err", text: `Import fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  }

  // ---------- Render ----------

  const tabs: { id: ModTab; label: string; icon: ReactNode; badge?: number | string }[] = [
    { id: "design", label: "Design & Tokens", icon: <Palette className="h-3.5 w-3.5" /> },
    {
      id: "css",
      label: "CSS-Editor",
      icon: <Code2 className="h-3.5 w-3.5" />,
      badge: cssLineCount > 0 ? `${cssLineCount} Z.` : undefined,
    },
    {
      id: "actions",
      label: "Schnellaktionen",
      icon: <Zap className="h-3.5 w-3.5" />,
      badge: actionsDraft.length > 0 ? actionsDraft.length : undefined,
    },
    {
      id: "profiles",
      label: "Mod-Profile",
      icon: <Layers className="h-3.5 w-3.5" />,
      badge: profiles.length > 0 ? profiles.length : undefined,
    },
  ];

  return (
    <div data-brise="mod-studio" className="flex min-w-0 flex-1 flex-col overflow-hidden bg-bg">
      {/* Kopfzeile */}
      <div className="border-b border-line bg-bg/95 px-6 pb-4 pt-5">
        <div className="mx-auto max-w-[1060px] space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-soft text-accent">
                  <Wand2 className="h-4.5 w-4.5" />
                </div>
                <h1 className="text-[1.28em] font-semibold tracking-tight text-fg">Brise Mod Studio</h1>
                <span
                  className={clsx(
                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[0.78em] font-medium",
                    savedCss.trim() || prefs.accent
                      ? "border-accent/30 bg-accent-soft text-accent"
                      : "border-line bg-panel text-muted",
                  )}
                >
                  <span
                    className={clsx(
                      "h-1.5 w-1.5 rounded-full",
                      savedCss.trim() || prefs.accent ? "bg-accent" : "bg-muted",
                    )}
                  />
                  {savedCss.trim() || prefs.accent ? "Live-Mod aktiv" : "Standard-Design"}
                </span>
              </div>
              <p className="mt-1 text-[0.92em] text-muted">
                Passe Oberfläche, CSS, Schnellaktionen und eigene Mod-Profile live an – per Regler, Code oder KI-Prompt.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Button variant="secondary" size="md" onClick={() => void handleResetAll()} disabled={busy}>
                <RotateCcw className="h-3.5 w-3.5" />
                Zurücksetzen
              </Button>
              <Button variant="primary" size="md" onClick={() => setView("chat")}>
                <ArrowLeft className="h-3.5 w-3.5" />
                Zurück zu Code
              </Button>
            </div>
          </div>

          {/* KI-Mod-Prompt-Leiste */}
          <div className="rounded-xl border border-line bg-panel p-3 shadow-soft">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[0.86em] font-medium text-fg">
                <Sparkles className="h-3.5 w-3.5 text-accent" />
                <span>Brise per KI modden</span>
                <span className="hidden text-[0.88em] font-normal text-muted sm:inline">
                  – nutzt automatisch <code className="rounded bg-code px-1 py-0.5 font-mono text-[0.9em]">brise-app</code> MCP
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {AI_MOD_EXAMPLES.map((ex, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => setAiPrompt(ex)}
                    className="rounded-md border border-line bg-elev px-2 py-0.5 text-[0.76em] text-muted transition-colors hover:border-line-strong hover:text-fg"
                  >
                    Beispiel {i + 1}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleAiMod();
                  }
                }}
                placeholder="z. B. Mach die Seitenleiste transparenter, färbe Buttons smaragdgrün und leg eine Schnellaktion 'Tests fixen' an …"
                className="h-9 flex-1 rounded-lg border border-line bg-bg px-3 text-[0.92em] text-fg placeholder:text-muted outline-none transition-colors focus:border-accent"
              />
              <Button
                variant="primary"
                size="md"
                className="h-9 shrink-0"
                disabled={!aiPrompt.trim() || aiSending}
                onClick={() => void handleAiMod()}
              >
                {aiSending ? <Spinner /> : <Sparkles className="h-3.5 w-3.5" />}
                Per KI modden
              </Button>
            </div>
          </div>

          {/* 4 Tabs */}
          <div className="flex flex-wrap items-center gap-1.5">
            {tabs.map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={clsx(
                    "inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[0.87em] font-medium transition-colors",
                    active
                      ? "border-fg bg-fg text-bg"
                      : "border-line bg-panel text-fg-2 hover:border-line-strong hover:bg-hover hover:text-fg",
                  )}
                >
                  {t.icon}
                  <span>{t.label}</span>
                  {t.badge !== undefined && (
                    <span
                      className={clsx(
                        "rounded-full px-1.5 text-[0.8em]",
                        active ? "bg-bg/20 text-bg" : "bg-hover text-muted",
                      )}
                    >
                      {t.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Inhaltsbereich */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[1060px] space-y-5 pb-8">
          {/* Statusmeldung */}
          {notice && (
            <div
              className={clsx(
                "flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-[0.88em] fade-in",
                notice.kind === "ok"
                  ? "border-ok/30 bg-ok-soft text-ok"
                  : "border-bad/30 bg-bad-soft text-bad",
              )}
            >
              {notice.kind === "ok" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0" />
              )}
              <span className="flex-1 selectable">{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Hinweis schließen"
                className="rounded p-0.5 opacity-70 hover:opacity-100"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-muted">
              <Spinner />
              <span>Lade Mod Studio …</span>
            </div>
          ) : tab === "design" ? (
            /* ================= TAB 1: DESIGN & TOKENS ================= */
            <div className="space-y-6">
              {/* Starter Mod Presets */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[1.02em] font-semibold text-fg">Starter-Mod-Presets</h2>
                    <p className="text-[0.86em] text-muted">
                      Ein Klick schreibt saubere CSS-Token-Overrides und wendet den Look sofort live an.
                    </p>
                  </div>
                  <div className="inline-flex items-center gap-1 rounded-lg border border-line bg-panel p-0.5 text-[0.82em]">
                    <button
                      type="button"
                      onClick={() => {
                        setPrefs({ theme: "light" });
                        window.requestAnimationFrame(() => setTokens(readLiveTokens("light")));
                      }}
                      className={clsx(
                        "inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-colors",
                        resolvedTheme === "light" ? "bg-elev font-medium text-fg shadow-soft" : "text-muted hover:text-fg",
                      )}
                    >
                      <Sun className="h-3.5 w-3.5" /> Hell
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPrefs({ theme: "dark" });
                        window.requestAnimationFrame(() => setTokens(readLiveTokens("dark")));
                      }}
                      className={clsx(
                        "inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-colors",
                        resolvedTheme === "dark" ? "bg-elev font-medium text-fg shadow-soft" : "text-muted hover:text-fg",
                      )}
                    >
                      <Moon className="h-3.5 w-3.5" /> Dunkel
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {STARTER_PRESETS.map((preset) => {
                    const isActive = activePresetId === preset.id;
                    const swatches = [
                      preset.tokens.bg,
                      preset.tokens.sidebar,
                      preset.tokens.panel,
                      preset.tokens.elev,
                      preset.tokens.fg,
                      preset.tokens.accent,
                    ];
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={busy}
                        onClick={() => void handleApplyPreset(preset)}
                        className={clsx(
                          "group flex flex-col rounded-xl border p-3.5 text-left transition-all",
                          isActive
                            ? "border-accent bg-accent-soft/40 shadow-soft"
                            : "border-line bg-elev hover:border-line-strong hover:bg-hover/40",
                        )}
                      >
                        {/* Mini-Vorschau der Oberfläche */}
                        <div
                          className="mb-3 flex h-16 w-full overflow-hidden rounded-lg border"
                          style={{
                            backgroundColor: preset.tokens.bg,
                            borderColor: preset.tokens.line,
                          }}
                        >
                          <div
                            className="flex w-1/3 flex-col gap-1.5 border-r p-2"
                            style={{
                              backgroundColor: preset.tokens.sidebar,
                              borderColor: preset.tokens.line,
                            }}
                          >
                            <div
                              className="h-1.5 w-3/4 rounded-full opacity-75"
                              style={{ backgroundColor: preset.tokens.fg }}
                            />
                            <div
                              className="h-1.5 w-1/2 rounded-full opacity-30"
                              style={{ backgroundColor: preset.tokens.fg }}
                            />
                            <div
                              className="mt-auto h-2 w-2/3 rounded-sm"
                              style={{ backgroundColor: preset.tokens.accent }}
                            />
                          </div>
                          <div className="flex flex-1 flex-col justify-between p-2">
                            <div className="flex items-center justify-between">
                              <div
                                className="h-1.5 w-1/2 rounded-full opacity-70"
                                style={{ backgroundColor: preset.tokens.fg }}
                              />
                              <div
                                className="h-2.5 w-2.5 rounded-full"
                                style={{ backgroundColor: preset.tokens.accent }}
                              />
                            </div>
                            <div
                              className="h-5 rounded-md border px-1.5 py-1"
                              style={{
                                backgroundColor: preset.tokens.elev,
                                borderColor: preset.tokens.line,
                              }}
                            >
                              <div
                                className="h-1.5 w-2/5 rounded-full opacity-40"
                                style={{ backgroundColor: preset.tokens.fg }}
                              />
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-fg">{preset.name}</span>
                          <span className="rounded-md border border-line bg-panel px-1.5 py-0.5 text-[0.74em] text-muted">
                            {preset.theme === "dark" ? "Dunkel" : "Hell"}
                          </span>
                        </div>
                        <p className="mt-1 text-[0.83em] leading-snug text-muted">{preset.tagline}</p>

                        <div className="mt-3 flex items-center justify-between gap-2 pt-1">
                          <div className="flex items-center gap-1">
                            {swatches.map((hex, i) => (
                              <span
                                key={`${preset.id}-${i}`}
                                title={hex}
                                className="h-3.5 w-3.5 rounded-full border border-line-strong"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </div>
                          <span className="text-[0.78em] font-medium text-accent opacity-80 group-hover:opacity-100">
                            {isActive ? "Aktiv ✓" : "Anwenden →"}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Live Token Controls */}
              <section className="rounded-xl border border-line bg-panel p-5">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <SlidersHorizontal className="h-4 w-4 text-accent" />
                      <h2 className="text-[1.02em] font-semibold text-fg">
                        Live-Token-Regler ({resolvedTheme === "dark" ? "Dunkles Theme" : "Helles Theme"})
                      </h2>
                    </div>
                    <p className="mt-0.5 text-[0.86em] text-muted">
                      Passe einzelne Design-Variablen, Rundungen, Dichte und Schriftgröße direkt an.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy || (!hasTokenBlock && !prefs.accent)}
                      onClick={() => void handleRemoveTokenMod()}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Token-Mod entfernen
                    </Button>
                    <Button variant="primary" size="sm" disabled={busy} onClick={() => void handleApplyTokens()}>
                      <Check className="h-3.5 w-3.5" />
                      Als Live-CSS anwenden
                    </Button>
                  </div>
                </div>

                {/* Farb-Picker */}
                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {TOKEN_FIELDS.map((field) => (
                    <div
                      key={field.key}
                      className="flex flex-col gap-2 rounded-lg border border-line bg-elev p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[0.88em] font-medium text-fg">{field.label}</span>
                        <code className="rounded bg-code px-1.5 py-0.5 font-mono text-[0.75em] text-muted">
                          {field.cssVar}
                        </code>
                      </div>
                      <div className="flex items-center gap-2">
                        <label className="relative h-8 w-10 shrink-0 cursor-pointer overflow-hidden rounded-md border border-line-strong">
                          <input
                            type="color"
                            aria-label={`${field.label} wählen`}
                            value={normalizeHex(tokens[field.key], "#0285ff")}
                            onChange={(e) =>
                              setTokens((prev) => ({ ...prev, [field.key]: e.target.value }))
                            }
                            className="absolute -inset-2 h-12 w-14 cursor-pointer border-0 bg-transparent p-0"
                          />
                        </label>
                        <input
                          value={tokens[field.key]}
                          onChange={(e) =>
                            setTokens((prev) => ({ ...prev, [field.key]: e.target.value }))
                          }
                          className="h-8 min-w-0 flex-1 rounded-md border border-line bg-bg px-2 font-mono text-[0.84em] text-fg outline-none focus:border-accent"
                        />
                      </div>
                      <span className="text-[0.76em] text-muted">{field.hint}</span>
                    </div>
                  ))}
                </div>

                {/* Geometrie & Typografie */}
                <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
                  {/* Ecken-Radius */}
                  <div className="rounded-lg border border-line bg-elev p-3.5">
                    <div className="mb-2 text-[0.86em] font-medium text-fg">Ecken-Radius</div>
                    <div className="grid grid-cols-3 gap-1 rounded-lg border border-line bg-panel p-1">
                      {(
                        [
                          { id: "compact", label: "Kompakt" },
                          { id: "normal", label: "Normal" },
                          { id: "rounded", label: "Rund" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setRadius(opt.id)}
                          className={clsx(
                            "rounded-md py-1 text-[0.82em] font-medium transition-colors",
                            radius === opt.id
                              ? "bg-fg text-bg"
                              : "text-fg-2 hover:bg-hover hover:text-fg",
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Dichte */}
                  <div className="rounded-lg border border-line bg-elev p-3.5">
                    <div className="mb-2 text-[0.86em] font-medium text-fg">Dichte</div>
                    <div className="grid grid-cols-3 gap-1 rounded-lg border border-line bg-panel p-1">
                      {(
                        [
                          { id: "kompakt", label: "Kompakt" },
                          { id: "standard", label: "Standard" },
                          { id: "luftig", label: "Luftig" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDensity(opt.id)}
                          className={clsx(
                            "rounded-md py-1 text-[0.82em] font-medium transition-colors",
                            density === opt.id
                              ? "bg-fg text-bg"
                              : "text-fg-2 hover:bg-hover hover:text-fg",
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Schriftgröße */}
                  <div className="rounded-lg border border-line bg-elev p-3.5">
                    <div className="mb-2 flex items-center justify-between text-[0.86em]">
                      <span className="font-medium text-fg">Schriftgröße</span>
                      <span className="rounded-md bg-panel px-2 py-0.5 font-mono text-[0.84em] text-fg-2">
                        {fontSize} px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={12}
                      max={18}
                      step={1}
                      value={fontSize}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setFontSize(v);
                        setPrefs({ fontSize: v });
                      }}
                      className="mt-1.5 w-full accent-[var(--accent)]"
                    />
                    <div className="mt-1 flex justify-between text-[0.74em] text-muted">
                      <span>12 px</span>
                      <span>15 px</span>
                      <span>18 px</span>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          ) : tab === "css" ? (
            /* ================= TAB 2: CSS-EDITOR ================= */
            <div className="space-y-4">
              {/* Selektor-Bausteine */}
              <div className="rounded-xl border border-line bg-panel p-4">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[0.98em] font-semibold text-fg">Selektor-Bausteine</h2>
                    <p className="text-[0.83em] text-muted">
                      Klicke einen Bereich an, um ein fertiges CSS-Snippet direkt an der Cursor-Position einzufügen.
                    </p>
                  </div>
                  <span className="font-mono text-[0.78em] text-muted">custom.css</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {SELECTOR_SNIPPETS.map((item) => (
                    <button
                      key={item.selector}
                      type="button"
                      onClick={() => insertSnippet(item.snippet)}
                      title={`${item.selector} einfügen`}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-elev px-2.5 py-1 text-[0.82em] text-fg-2 transition-colors hover:border-accent/50 hover:bg-accent-soft/40 hover:text-fg"
                    >
                      <Plus className="h-3 w-3 text-accent" />
                      <span className="font-medium">{item.label}</span>
                      <code className="font-mono text-[0.88em] text-muted">{item.selector}</code>
                    </button>
                  ))}
                </div>
              </div>

              {/* Editor-Karte */}
              <div className="overflow-hidden rounded-xl border border-line bg-elev shadow-soft">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-panel px-4 py-2.5">
                  <div className="flex items-center gap-3">
                    <div className="flex items-center gap-2">
                      <Switch checked={livePreview} onChange={setLivePreview} />
                      <span className="text-[0.86em] font-medium text-fg">Live-Vorschau</span>
                    </div>
                    <span className="text-[0.8em] text-muted">
                      {cssText === savedCss ? "Gespeichert" : livePreview ? "Synchronisiere …" : "Ungespeicherte Änderungen"}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!cssText}
                      onClick={() => {
                        setCssText("");
                        void persistCss("", false);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Leeren
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={cssText === savedCss}
                      onClick={() => void persistCss(cssText, false)}
                    >
                      <Save className="h-3.5 w-3.5" />
                      Speichern & anwenden
                    </Button>
                  </div>
                </div>

                <textarea
                  ref={cssAreaRef}
                  value={cssText}
                  onChange={(e) => setCssText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Tab") {
                      e.preventDefault();
                      const el = e.currentTarget;
                      const start = el.selectionStart;
                      const end = el.selectionEnd;
                      const next = `${cssText.slice(0, start)}  ${cssText.slice(end)}`;
                      setCssText(next);
                      window.requestAnimationFrame(() => {
                        el.setSelectionRange(start + 2, start + 2);
                      });
                    }
                  }}
                  spellCheck={false}
                  rows={18}
                  placeholder={`/* Schreibe eigenes CSS für Brise – Änderungen werden direkt live sichtbar.\n   Nutze z. B. :root { --accent: #10b981; } oder [data-brise="sidebar"] { ... } */`}
                  className="block w-full resize-y bg-code p-4 font-mono text-[0.88em] leading-relaxed text-fg placeholder:text-muted outline-none selectable"
                />

                <div className="flex items-center justify-between border-t border-line bg-panel px-4 py-1.5 text-[0.78em] text-muted">
                  <span>Tipp: Nutze Tab für Einrückung. Variablen wie <code className="font-mono">--accent</code>, <code className="font-mono">--bg</code>, <code className="font-mono">--sidebar</code> gelten global.</span>
                  <span className="font-mono">{cssLineCount} Zeilen · {cssText.length} Zeichen</span>
                </div>
              </div>
            </div>
          ) : tab === "actions" ? (
            /* ================= TAB 3: SCHNELLAKTIONEN ================= */
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              {/* Formular */}
              <div className="rounded-xl border border-line bg-panel p-4 lg:col-span-5">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-[0.98em] font-semibold text-fg">
                    {editingIdx !== null ? "Schnellaktion bearbeiten" : "Neue Schnellaktion"}
                  </h2>
                  {editingIdx !== null && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setEditingIdx(null);
                        setActionForm({ title: "", description: "", prompt: "", icon: "feature" });
                      }}
                    >
                      Abbrechen
                    </Button>
                  )}
                </div>

                <div className="space-y-3">
                  <div>
                    <label className="mb-1 block text-[0.82em] font-medium text-fg-2">Titel</label>
                    <input
                      value={actionForm.title}
                      onChange={(e) => setActionForm((p) => ({ ...p, title: e.target.value }))}
                      placeholder="z. B. Tests fixen"
                      className={INPUT_CLS}
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-[0.82em] font-medium text-fg-2">Kurzbeschreibung</label>
                    <input
                      value={actionForm.description}
                      onChange={(e) => setActionForm((p) => ({ ...p, description: e.target.value }))}
                      placeholder="z. B. Alle fehlschlagenden Tests reparieren"
                      className={INPUT_CLS}
                    />
                  </div>

                  <div>
                    <label className="mb-1.5 block text-[0.82em] font-medium text-fg-2">Symbol</label>
                    <div className="grid grid-cols-3 gap-1.5">
                      {QUICK_ACTION_ICONS.map((ic) => {
                        const active = actionForm.icon === ic.id;
                        return (
                          <button
                            key={ic.id}
                            type="button"
                            onClick={() => setActionForm((p) => ({ ...p, icon: ic.id }))}
                            className={clsx(
                              "flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[0.82em] transition-colors",
                              active
                                ? "border-accent bg-accent-soft text-accent font-medium"
                                : "border-line bg-elev text-fg-2 hover:bg-hover hover:text-fg",
                            )}
                          >
                            {renderActionIcon(ic.id, "h-3.5 w-3.5 shrink-0")}
                            <span className="truncate">{ic.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[0.82em] font-medium text-fg-2">Prompt</label>
                    <textarea
                      rows={4}
                      value={actionForm.prompt}
                      onChange={(e) => setActionForm((p) => ({ ...p, prompt: e.target.value }))}
                      placeholder="Welcher Auftrag soll beim Klick auf der Startseite sofort gestartet werden?"
                      className={clsx(INPUT_CLS, "resize-y leading-relaxed")}
                    />
                  </div>

                  <Button
                    variant="primary"
                    size="md"
                    className="w-full"
                    disabled={busy || !actionForm.title.trim() || !actionForm.prompt.trim()}
                    onClick={() => void handleSaveActionForm()}
                  >
                    <Save className="h-3.5 w-3.5" />
                    {editingIdx !== null ? "Änderungen speichern" : "Schnellaktion speichern"}
                  </Button>
                </div>
              </div>

              {/* Liste der Schnellaktionen */}
              <div className="space-y-3 lg:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[0.98em] font-semibold text-fg">Startseiten-Schnellaktionen</h2>
                    <p className="text-[0.83em] text-muted">
                      Diese Aktionen erscheinen direkt auf Brises Startbildschirm bei neuen Sessions.
                    </p>
                  </div>
                  <span className="rounded-full border border-line bg-panel px-2.5 py-0.5 text-[0.78em] text-muted">
                    {actionsDraft.length} aktiv
                  </span>
                </div>

                {actionsDraft.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line-strong bg-panel/60 p-6 text-center">
                    <Zap className="mx-auto h-6 w-6 text-muted" />
                    <p className="mt-2 font-medium text-fg">Noch keine eigenen Schnellaktionen</p>
                    <p className="mt-1 text-[0.85em] text-muted">
                      Lege links eine Aktion an oder starte mit einer Vorlage:
                    </p>
                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                      {QUICK_ACTION_STARTERS.map((starter) => (
                        <Button
                          key={starter.title}
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            void persistQuickActions(
                              [...actionsDraft, starter],
                              `Vorlage „${starter.title}“ hinzugefügt.`,
                            )
                          }
                        >
                          <Plus className="h-3.5 w-3.5" />
                          {starter.title}
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {actionsDraft.map((item, idx) => (
                      <div
                        key={`${item.title}-${idx}`}
                        className={clsx(
                          "rounded-xl border p-3.5 transition-colors",
                          editingIdx === idx
                            ? "border-accent bg-accent-soft/30"
                            : "border-line bg-elev hover:border-line-strong",
                        )}
                      >
                        <div className="flex items-start gap-3">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-panel text-accent border border-line">
                            {renderActionIcon(item.icon, "h-4 w-4")}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-fg">{item.title}</span>
                              <span className="rounded bg-panel px-1.5 py-0.5 font-mono text-[0.72em] text-muted">
                                {item.icon}
                              </span>
                            </div>
                            {item.description && (
                              <p className="mt-0.5 text-[0.84em] text-muted">{item.description}</p>
                            )}
                            <p className="mt-1.5 line-clamp-2 rounded-md border border-line bg-panel px-2.5 py-1.5 text-[0.82em] text-fg-2 selectable">
                              {item.prompt}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              disabled={idx === 0 || busy}
                              onClick={() => void handleMoveAction(idx, -1)}
                              aria-label="Nach oben"
                              className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg disabled:opacity-30"
                            >
                              <ChevronUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === actionsDraft.length - 1 || busy}
                              onClick={() => void handleMoveAction(idx, 1)}
                              aria-label="Nach unten"
                              className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg disabled:opacity-30"
                            >
                              <ChevronDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => startEditAction(idx)}
                              aria-label="Bearbeiten"
                              className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDeleteAction(idx)}
                              aria-label="Löschen"
                              className="rounded-md p-1.5 text-muted hover:bg-bad-soft hover:text-bad"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* ================= TAB 4: MOD-PROFILE ================= */
            <div className="space-y-5">
              {/* Aktuelles Setup speichern */}
              <section className="rounded-xl border border-line bg-panel p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-[0.98em] font-semibold text-fg">Aktuelles Setup als Mod-Profil sichern</h2>
                    <p className="text-[0.84em] text-muted">
                      Bündelt dein aktuelles CSS, Akzentfarbe, Theme, Schriftgröße und alle Schnellaktionen.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[0.78em] text-muted">
                    <span className="rounded-md border border-line bg-elev px-2 py-0.5">
                      Theme: {prefs.theme}
                    </span>
                    <span className="rounded-md border border-line bg-elev px-2 py-0.5">
                      {prefs.fontSize} px
                    </span>
                    <span className="rounded-md border border-line bg-elev px-2 py-0.5">
                      {cssLineCount} CSS-Zeilen
                    </span>
                    <span className="rounded-md border border-line bg-elev px-2 py-0.5">
                      {actionsDraft.length} Aktionen
                    </span>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                  <input
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    placeholder="Profilname (z. B. Fokus-Nacht)"
                    className={clsx(INPUT_CLS, "sm:col-span-4")}
                  />
                  <input
                    value={profileDesc}
                    onChange={(e) => setProfileDesc(e.target.value)}
                    placeholder="Kurzbeschreibung (optional)"
                    className={clsx(INPUT_CLS, "sm:col-span-5")}
                  />
                  <Button
                    variant="primary"
                    size="md"
                    className="sm:col-span-3"
                    disabled={busy || !profileName.trim()}
                    onClick={() => void handleSaveProfile()}
                  >
                    <Save className="h-3.5 w-3.5" />
                    Profil speichern
                  </Button>
                </div>
              </section>

              {/* Gespeicherte Profile */}
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-[0.98em] font-semibold text-fg">Gespeicherte Mod-Profile</h2>
                  <span className="text-[0.82em] text-muted">{profiles.length} gespeichert</span>
                </div>

                {profiles.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line-strong bg-panel/60 p-6 text-center">
                    <Layers className="mx-auto h-6 w-6 text-muted" />
                    <p className="mt-2 font-medium text-fg">Noch keine Mod-Profile vorhanden</p>
                    <p className="mt-1 text-[0.85em] text-muted">
                      Speichere dein aktuelles Setup oben oder importiere ein geteiltes Mod-JSON weiter unten.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {profiles.map((prof) => (
                      <div
                        key={prof.id}
                        className="flex flex-col justify-between rounded-xl border border-line bg-elev p-4 shadow-soft"
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                {prof.accent && (
                                  <span
                                    className="h-3 w-3 shrink-0 rounded-full border border-line-strong"
                                    style={{ backgroundColor: prof.accent }}
                                    title={`Akzent: ${prof.accent}`}
                                  />
                                )}
                                <h3 className="truncate font-semibold text-fg">{prof.name}</h3>
                              </div>
                              {prof.description && (
                                <p className="mt-0.5 text-[0.84em] text-muted">{prof.description}</p>
                              )}
                            </div>
                            <span className="shrink-0 text-[0.76em] text-muted">
                              {formatDate(prof.updatedAt)}
                            </span>
                          </div>

                          <div className="mt-3 flex flex-wrap gap-1.5 text-[0.76em] text-muted">
                            {prof.theme && (
                              <span className="rounded-md border border-line bg-panel px-2 py-0.5">
                                Theme: {prof.theme}
                              </span>
                            )}
                            {prof.fontSize && (
                              <span className="rounded-md border border-line bg-panel px-2 py-0.5">
                                {prof.fontSize} px
                              </span>
                            )}
                            <span className="rounded-md border border-line bg-panel px-2 py-0.5">
                              {prof.css.trim() ? `${prof.css.split("\n").length} Z. CSS` : "Kein CSS"}
                            </span>
                            <span className="rounded-md border border-line bg-panel px-2 py-0.5">
                              {prof.quickActions.length} Schnellaktionen
                            </span>
                          </div>
                        </div>

                        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={busy}
                            onClick={() => void handleApplyProfile(prof)}
                          >
                            <Play className="h-3 w-3" />
                            Anwenden
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void handleCopyProfileJson(prof)}
                          >
                            {copiedId === prof.id ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-ok" />
                                Kopiert
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" />
                                JSON kopieren
                              </>
                            )}
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            className="ml-auto"
                            disabled={busy}
                            onClick={() => void handleDeleteProfile(prof)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Löschen
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Mod-JSON importieren */}
              <section className="rounded-xl border border-line bg-panel p-4">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[0.98em] font-semibold text-fg">Mod-JSON importieren</h2>
                    <p className="text-[0.83em] text-muted">
                      Füge ein exportiertes Mod-Profil-JSON ein – es wird gespeichert und sofort live angewendet.
                    </p>
                  </div>
                </div>
                <textarea
                  rows={5}
                  value={importJson}
                  onChange={(e) => setImportJson(e.target.value)}
                  spellCheck={false}
                  placeholder='{"name": "Mein Mod", "description": "...", "css": ":root { --accent: #10b981; }", "accent": "#10b981", "fontSize": 14, "theme": "dark", "quickActions": []}'
                  className="w-full resize-y rounded-lg border border-line bg-code p-3 font-mono text-[0.83em] text-fg placeholder:text-muted outline-none focus:border-accent selectable"
                />
                <div className="mt-2.5 flex justify-end gap-2">
                  {importJson.trim() && (
                    <Button variant="ghost" size="sm" onClick={() => setImportJson("")}>
                      Leeren
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    size="md"
                    disabled={busy || !importJson.trim()}
                    onClick={() => void handleImportProfileJson()}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Importieren & anwenden
                  </Button>
                </div>
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
