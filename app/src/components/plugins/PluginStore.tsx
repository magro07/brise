import { useEffect, useMemo, useState, type ReactNode } from "react";
import * as RDialog from "@radix-ui/react-dialog";
import {
  Activity,
  AlertCircle,
  BookOpen,
  Brain,
  Bug,
  Check,
  CheckCircle2,
  Clock,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  FlaskConical,
  FolderOpen,
  GitBranch,
  Globe,
  KeyRound,
  Moon,
  Palette,
  Plug,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import {
  applyPluginThemeLive,
  pluginsApi,
  removePluginAutomation,
  togglePluginAutomation,
  upsertPluginAutomation,
  usePlugins,
  type PluginKind,
  type PluginView,
} from "../../lib/plugins";
import { useStore } from "../../lib/store";
import { Button, Spinner, Switch, clsx } from "../ui";

type FilterId = "all" | "installed" | "mcp" | "skill" | "theme" | "automation";

const FILTERS: { id: FilterId; label: string }[] = [
  { id: "all", label: "Alle" },
  { id: "installed", label: "Installiert" },
  { id: "mcp", label: "MCP-Server" },
  { id: "skill", label: "Skills" },
  { id: "theme", label: "Themes" },
  { id: "automation", label: "Automationen" },
];

const KIND_BADGE: Record<string, { label: string; className: string }> = {
  mcp: { label: "MCP-Server", className: "bg-accent-soft text-accent border-accent/20" },
  skill: { label: "Skill", className: "bg-ok-soft text-ok border-ok/20" },
  theme: { label: "Theme", className: "bg-warn-soft text-warn border-warn/20" },
  automation: { label: "Automation", className: "bg-hover text-fg-2 border-line-strong" },
};

const INPUT_CLS =
  "w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-[0.92em] text-fg placeholder:text-muted outline-none transition-colors focus:border-accent";

function pluginIcon(icon: string, kind: string): ReactNode {
  const cls = "h-4.5 w-4.5";
  switch (icon) {
    case "github":
      return <GitBranch className={cls} />;
    case "globe":
      return <Globe className={cls} />;
    case "book":
      return <BookOpen className={cls} />;
    case "database":
      return <Database className={cls} />;
    case "brain":
      return <Brain className={cls} />;
    case "folder":
      return <FolderOpen className={cls} />;
    case "sparkles":
      return <Sparkles className={cls} />;
    case "download":
      return <Download className={cls} />;
    case "shield":
      return <ShieldCheck className={cls} />;
    case "bug":
      return <Bug className={cls} />;
    case "flask":
      return <FlaskConical className={cls} />;
    case "wrench":
      return <Wrench className={cls} />;
    case "file-text":
      return <FileText className={cls} />;
    case "moon":
      return <Moon className={cls} />;
    case "palette":
      return <Palette className={cls} />;
    case "terminal":
      return <Terminal className={cls} />;
    case "clock":
      return <Clock className={cls} />;
    case "activity":
      return <Activity className={cls} />;
    case "plug":
      return <Plug className={cls} />;
    default:
      if (kind === "mcp") return <Plug className={cls} />;
      if (kind === "skill") return <Sparkles className={cls} />;
      if (kind === "theme") return <Palette className={cls} />;
      if (kind === "automation") return <Clock className={cls} />;
      return <Puzzle className={cls} />;
  }
}

function splitArgs(raw: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (const ch of raw) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        out.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) out.push(current);
  return out;
}

interface Notice {
  kind: "ok" | "err";
  text: string;
}

/** Vollbild-Ansicht für den Brise Plugin Store (MCP-Server, Skills, Themes, Automationen). */
export function PluginStoreView() {
  const list = usePlugins((s) => s.list);
  const loaded = usePlugins((s) => s.loaded);
  const loading = usePlugins((s) => s.loading);
  const storeError = usePlugins((s) => s.error);
  const refresh = usePlugins((s) => s.refresh);
  const activeProject = useStore((s) => s.activeProject);

  const [filter, setFilter] = useState<FilterId>("all");
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [customOpen, setCustomOpen] = useState(false);

  useEffect(() => {
    if (!loaded) void refresh();
  }, [loaded, refresh]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const counts = useMemo(() => {
    const c: Record<FilterId, number> = {
      all: list.length,
      installed: 0,
      mcp: 0,
      skill: 0,
      theme: 0,
      automation: 0,
    };
    for (const p of list) {
      if (p.installed) c.installed += 1;
      if (p.kind === "mcp") c.mcp += 1;
      else if (p.kind === "skill") c.skill += 1;
      else if (p.kind === "theme") c.theme += 1;
      else if (p.kind === "automation") c.automation += 1;
    }
    return c;
  }, [list]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return list.filter((p) => {
      if (filter === "installed" && !p.installed) return false;
      if (filter !== "all" && filter !== "installed" && p.kind !== filter) return false;
      if (!q) return true;
      const haystack = [p.name, p.description, p.author, p.category, p.id, ...p.tags]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [list, filter, query]);

  async function handleInstall(plugin: PluginView, env?: Record<string, string>) {
    setBusyId(plugin.id);
    try {
      const saved = await pluginsApi.install(plugin.id, env);
      await refresh();
      if (saved.kind === "theme") {
        await applyPluginThemeLive();
        setNotice({ kind: "ok", text: `Theme „${saved.name}“ aktiviert und live angewendet.` });
      } else if (saved.kind === "automation") {
        const added = upsertPluginAutomation(saved);
        setNotice({
          kind: "ok",
          text: added
            ? `Automation „${saved.name}“ installiert und für das aktive Projekt eingerichtet.`
            : `Automation „${saved.name}“ installiert. Öffne ein Projekt, um den Zeitplan zuzuordnen.`,
        });
      } else if (saved.kind === "skill") {
        setNotice({
          kind: "ok",
          text: `Skill „${saved.name}“ installiert (SKILL.md angelegt).`,
        });
      } else {
        setNotice({
          kind: "ok",
          text: `MCP-Server „${saved.name}“ installiert – ab der nächsten Session verfügbar.`,
        });
      }
    } catch (e) {
      setNotice({ kind: "err", text: `Installation fehlgeschlagen: ${e}` });
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggle(plugin: PluginView, enabled: boolean) {
    setBusyId(plugin.id);
    try {
      const updated = await pluginsApi.toggle(plugin.id, enabled);
      await refresh();
      if (updated.kind === "theme") {
        await applyPluginThemeLive();
        setNotice({
          kind: "ok",
          text: enabled
            ? `Theme „${updated.name}“ aktiviert.`
            : `Theme „${updated.name}“ deaktiviert – Standarddesign wiederhergestellt.`,
        });
      } else if (updated.kind === "automation") {
        if (enabled) upsertPluginAutomation(updated);
        else togglePluginAutomation(updated.id, false);
        setNotice({
          kind: "ok",
          text: enabled ? `Automation „${updated.name}“ aktiviert.` : `Automation „${updated.name}“ pausiert.`,
        });
      } else {
        setNotice({
          kind: "ok",
          text: enabled ? `„${updated.name}“ aktiviert.` : `„${updated.name}“ deaktiviert.`,
        });
      }
    } catch (e) {
      setNotice({ kind: "err", text: `Status konnte nicht geändert werden: ${e}` });
    } finally {
      setBusyId(null);
    }
  }

  async function handleUninstall(plugin: PluginView) {
    setBusyId(plugin.id);
    try {
      await pluginsApi.uninstall(plugin.id);
      await refresh();
      if (plugin.kind === "theme") {
        await applyPluginThemeLive();
      } else if (plugin.kind === "automation") {
        removePluginAutomation(plugin.id);
      }
      setNotice({ kind: "ok", text: `Plugin „${plugin.name}“ deinstalliert.` });
    } catch (e) {
      setNotice({ kind: "err", text: `Deinstallation fehlgeschlagen: ${e}` });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-bg">
      {/* Kopfzeile */}
      <div className="border-b border-line bg-bg/95 px-6 pb-4 pt-5">
        <div className="mx-auto max-w-[1060px] space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-soft text-accent">
                  <Puzzle className="h-4.5 w-4.5" />
                </div>
                <h1 className="text-[1.28em] font-semibold tracking-tight text-fg">Plugin Store</h1>
                <span className="rounded-full border border-line bg-panel px-2 py-0.5 text-[0.78em] font-medium text-muted">
                  {counts.installed} installiert
                </span>
              </div>
              <p className="mt-1 text-[0.92em] text-muted">
                Erweitere Brise mit kuratierten MCP-Servern, Agent-Skills, Themes und täglichen Automationen.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Button variant="secondary" size="md" onClick={() => void refresh()} disabled={loading}>
                <RefreshCw className={clsx("h-3.5 w-3.5", loading && "animate-spin")} />
                Aktualisieren
              </Button>
              <Button variant="primary" size="md" onClick={() => setCustomOpen(true)}>
                <Plus className="h-4 w-4" />
                Eigenes Plugin
              </Button>
            </div>
          </div>

          {/* Suche + Kategorie-Filter */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Plugins durchsuchen (z. B. GitHub, Playwright, Review, Tokyo Night …)"
                className="h-9 w-full rounded-lg border border-line bg-panel pl-9 pr-8 text-[0.93em] text-fg placeholder:text-muted outline-none transition-colors focus:border-accent focus:bg-elev"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Suche leeren"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:bg-hover hover:text-fg"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {FILTERS.map((f) => {
                const active = filter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFilter(f.id)}
                    className={clsx(
                      "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[0.86em] font-medium transition-colors",
                      active
                        ? "border-fg bg-fg text-bg"
                        : "border-line bg-panel text-fg-2 hover:border-line-strong hover:bg-hover hover:text-fg",
                    )}
                  >
                    <span>{f.label}</span>
                    <span
                      className={clsx(
                        "rounded-full px-1.5 text-[0.82em]",
                        active ? "bg-bg/20 text-bg" : "bg-hover text-muted",
                      )}
                    >
                      {counts[f.id]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Inhalt */}
      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-[1060px] space-y-4">
          {(notice || storeError) && (
            <div
              className={clsx(
                "flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-[0.9em] fade-in",
                notice?.kind === "ok"
                  ? "border-ok/30 bg-ok-soft text-ok"
                  : "border-bad/30 bg-bad-soft text-bad",
              )}
            >
              {notice?.kind === "ok" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0" />
              )}
              <span className="min-w-0 flex-1">{notice?.text ?? storeError}</span>
              {notice && (
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  className="rounded p-0.5 opacity-70 hover:opacity-100"
                  aria-label="Hinweis schließen"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {!loaded && loading ? (
            <div className="flex items-center justify-center gap-2 py-20 text-muted">
              <Spinner />
              <span>Lade Plugin-Katalog …</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong bg-panel px-6 py-16 text-center">
              <Puzzle className="h-8 w-8 text-muted" />
              <div className="mt-3 font-medium text-fg">
                {filter === "installed" && !query
                  ? "Noch keine Plugins installiert"
                  : "Keine passenden Plugins gefunden"}
              </div>
              <p className="mt-1 max-w-md text-[0.9em] text-muted">
                {filter === "installed" && !query
                  ? "Wähle ein Plugin aus dem Katalog aus oder lege direkt ein eigenes MCP-, Skill- oder Theme-Plugin an."
                  : "Passe deinen Suchbegriff oder den Kategorie-Filter an."}
              </p>
              <div className="mt-4 flex items-center gap-2">
                {(filter !== "all" || query) && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setFilter("all");
                      setQuery("");
                    }}
                  >
                    Filter zurücksetzen
                  </Button>
                )}
                <Button variant="primary" size="sm" onClick={() => setCustomOpen(true)}>
                  <Plus className="h-3.5 w-3.5" />
                  Eigenes Plugin
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
              {filtered.map((plugin) => (
                <PluginCard
                  key={plugin.id}
                  plugin={plugin}
                  busy={busyId === plugin.id}
                  hasActiveProject={Boolean(activeProject)}
                  onInstall={(env) => void handleInstall(plugin, env)}
                  onToggle={(enabled) => void handleToggle(plugin, enabled)}
                  onUninstall={() => void handleUninstall(plugin)}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Modal: Eigenes Plugin hinzufügen */}
      <CustomPluginDialog
        open={customOpen}
        onOpenChange={setCustomOpen}
        onCreated={async (created) => {
          await refresh();
          if (created.kind === "theme") {
            await applyPluginThemeLive();
            setNotice({ kind: "ok", text: `Eigenes Theme „${created.name}“ installiert und live aktiviert.` });
          } else if (created.kind === "automation") {
            upsertPluginAutomation(created);
            setNotice({ kind: "ok", text: `Eigene Automation „${created.name}“ installiert.` });
          } else {
            setNotice({ kind: "ok", text: `Eigenes Plugin „${created.name}“ installiert.` });
          }
        }}
      />
    </div>
  );
}

interface PluginCardProps {
  plugin: PluginView;
  busy: boolean;
  hasActiveProject: boolean;
  onInstall: (env?: Record<string, string>) => void;
  onToggle: (enabled: boolean) => void;
  onUninstall: () => void;
}

function PluginCard({ plugin, busy, hasActiveProject, onInstall, onToggle, onUninstall }: PluginCardProps) {
  const [configOpen, setConfigOpen] = useState(false);
  const [envDraft, setEnvDraft] = useState<Record<string, string>>(() => ({ ...plugin.env }));
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setEnvDraft({ ...plugin.env });
  }, [plugin.env, plugin.installed]);

  const badge = KIND_BADGE[plugin.kind] ?? KIND_BADGE.automation;
  const commandPreview =
    plugin.kind === "mcp" && plugin.config?.command
      ? [plugin.config.command, ...(plugin.config.args ?? [])].join(" ")
      : null;
  const swatches = plugin.kind === "theme" && Array.isArray(plugin.config?.swatches) ? plugin.config.swatches : [];
  const automation = plugin.kind === "automation" ? plugin.config?.automation : undefined;
  const hasEnvFields = plugin.requiredEnv.length > 0;
  const missingRequiredEnv = plugin.requiredEnv.filter((f) => !f.optional && !(envDraft[f.key] ?? "").trim());

  const submitInstall = () => {
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(envDraft)) {
      if (v.trim()) cleaned[k] = v.trim();
    }
    onInstall(Object.keys(cleaned).length ? cleaned : undefined);
    setConfigOpen(false);
  };

  return (
    <div
      className={clsx(
        "flex flex-col rounded-xl border bg-panel p-4 transition-colors",
        plugin.installed && plugin.enabled
          ? "border-accent/40 bg-elev shadow-soft"
          : "border-line hover:border-line-strong",
      )}
    >
      {/* Kopf der Karte */}
      <div className="flex items-start gap-3">
        <div
          className={clsx(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition-colors",
            plugin.installed && plugin.enabled
              ? "border-accent/30 bg-accent-soft text-accent"
              : "border-line bg-elev text-fg-2",
          )}
        >
          {pluginIcon(plugin.icon, plugin.kind)}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className="truncate font-semibold text-fg">{plugin.name}</h2>
            <span className={clsx("rounded-md border px-1.5 py-px text-[0.74em] font-medium", badge.className)}>
              {badge.label}
            </span>
            {!plugin.builtinCatalog && (
              <span className="rounded-md border border-line bg-elev px-1.5 py-px text-[0.74em] text-muted">
                Eigenes
              </span>
            )}
            {plugin.installed && plugin.enabled && (
              <span className="inline-flex items-center gap-1 rounded-md bg-ok-soft px-1.5 py-px text-[0.74em] font-medium text-ok">
                <Check className="h-3 w-3" />
                Aktiv
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[0.8em] text-muted">
            <span className="truncate">{plugin.author}</span>
            <span>·</span>
            <span className="font-mono">v{plugin.version}</span>
            {plugin.sourceUrl && (
              <>
                <span>·</span>
                <a
                  href={plugin.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-0.5 text-muted hover:text-accent"
                  title={plugin.sourceUrl}
                >
                  Quelle
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              </>
            )}
          </div>
        </div>

        {plugin.installed && (
          <div className="flex items-center pt-0.5">
            <Switch checked={plugin.enabled} disabled={busy} onChange={onToggle} />
          </div>
        )}
      </div>

      {/* Beschreibung */}
      <p className="mt-2.5 text-[0.9em] leading-relaxed text-fg-2">{plugin.description}</p>

      {/* Typ-spezifische Details */}
      <div className="mt-3 space-y-2">
        {commandPreview && (
          <div className="flex items-center gap-2 rounded-lg border border-line bg-code px-2.5 py-1.5 font-mono text-[0.78em] text-fg-2">
            <Terminal className="h-3.5 w-3.5 shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate select-text">{commandPreview}</span>
          </div>
        )}

        {hasEnvFields && (
          <div className="flex flex-wrap items-center gap-1.5 text-[0.78em]">
            <KeyRound className="h-3.5 w-3.5 shrink-0 text-muted" />
            {plugin.requiredEnv.map((f) => {
              const configured = Boolean((plugin.env[f.key] ?? "").trim());
              return (
                <span
                  key={f.key}
                  className={clsx(
                    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono",
                    configured
                      ? "border-ok/30 bg-ok-soft text-ok"
                      : f.optional
                        ? "border-line bg-elev text-muted"
                        : "border-warn/30 bg-warn-soft text-warn",
                  )}
                >
                  {f.key}
                  {configured ? " ✓" : f.optional ? " (optional)" : ""}
                </span>
              );
            })}
          </div>
        )}

        {swatches.length > 0 && (
          <div className="flex items-center gap-2 pt-0.5">
            <span className="text-[0.78em] text-muted">Farbpalette:</span>
            <div className="flex items-center gap-1.5">
              {swatches.map((hex, idx) => (
                <span
                  key={`${hex}-${idx}`}
                  title={hex}
                  className="h-4 w-4 rounded-full border border-line-strong shadow-xs"
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          </div>
        )}

        {automation && (
          <div className="rounded-lg border border-line bg-bg/70 px-2.5 py-2 text-[0.82em] text-muted">
            <div className="flex items-center gap-1.5 font-medium text-fg-2">
              <Clock className="h-3.5 w-3.5 text-accent" />
              <span>Täglich um {automation.time} Uhr</span>
              {!hasActiveProject && !plugin.installed && (
                <span className="ml-auto text-[0.88em] text-warn">Projekt erforderlich</span>
              )}
            </div>
            <p className="mt-1 line-clamp-2 text-muted">{automation.prompt}</p>
          </div>
        )}

        {plugin.kind === "skill" && (
          <div className="flex items-center gap-1.5 text-[0.78em] text-muted">
            <Sparkles className="h-3.5 w-3.5 text-ok" />
            <span>
              {plugin.installed && plugin.enabled
                ? "SKILL.md aktiv im Brise-Skill-Verzeichnis"
                : "Legt eine SKILL.md für Agenten-Sessions an"}
            </span>
          </div>
        )}
      </div>

      {/* Inline-Konfiguration für MCP-Umgebungsvariablen */}
      {hasEnvFields && configOpen && (
        <div className="mt-3 space-y-2.5 rounded-xl border border-line bg-bg p-3 fade-in">
          <div className="flex items-center justify-between">
            <span className="text-[0.82em] font-medium text-fg">Umgebungsvariablen</span>
            <span className="text-[0.76em] text-muted">Optional – auch leer installierbar</span>
          </div>
          {plugin.requiredEnv.map((field) => {
            const isShown = Boolean(revealed[field.key]);
            return (
              <div key={field.key} className="space-y-1">
                <label className="flex items-center justify-between text-[0.8em] text-fg-2">
                  <span>{field.label}</span>
                  <span className="font-mono text-[0.9em] text-muted">{field.key}</span>
                </label>
                <div className="relative">
                  <input
                    type={field.secret && !isShown ? "password" : "text"}
                    value={envDraft[field.key] ?? ""}
                    onChange={(e) => setEnvDraft((prev) => ({ ...prev, [field.key]: e.target.value }))}
                    placeholder={field.placeholder}
                    className={clsx(INPUT_CLS, "font-mono text-[0.84em]", field.secret && "pr-9")}
                  />
                  {field.secret && (
                    <button
                      type="button"
                      onClick={() => setRevealed((prev) => ({ ...prev, [field.key]: !prev[field.key] }))}
                      aria-label={isShown ? "Verbergen" : "Anzeigen"}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:text-fg"
                    >
                      {isShown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          <div className="flex items-center justify-end gap-2 pt-1">
            <Button size="sm" variant="ghost" onClick={() => setConfigOpen(false)}>
              Schließen
            </Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={submitInstall}>
              {busy ? <Spinner /> : null}
              {plugin.installed ? "Speichern" : "Mit Variablen installieren"}
            </Button>
          </div>
        </div>
      )}

      {/* Aktionsleiste */}
      <div className="mt-auto flex items-center justify-between gap-2 pt-4">
        <div className="text-[0.78em] text-muted">
          {plugin.installed ? (
            plugin.kind === "mcp" ? (
              plugin.enabled ? "Aktiv ab nächster Session" : "Pausiert"
            ) : plugin.kind === "theme" ? (
              plugin.enabled ? "Live aktiv" : "Installiert (inaktiv)"
            ) : plugin.enabled ? (
              "Installiert & aktiv"
            ) : (
              "Deaktiviert"
            )
          ) : missingRequiredEnv.length > 0 ? (
            "Schlüssel optional vorab eintragen"
          ) : (
            "Bereit zur Installation"
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {hasEnvFields && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => setConfigOpen((v) => !v)}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {plugin.installed ? "Konfigurieren" : "Schlüssel"}
            </Button>
          )}

          {plugin.installed ? (
            <Button size="sm" variant="danger" disabled={busy} onClick={onUninstall}>
              {busy ? <Spinner /> : <Trash2 className="h-3.5 w-3.5" />}
              Deinstallieren
            </Button>
          ) : (
            <Button size="sm" variant="primary" disabled={busy} onClick={submitInstall}>
              {busy ? <Spinner /> : <Download className="h-3.5 w-3.5" />}
              Installieren
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

interface CustomPluginDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (plugin: PluginView) => Promise<void>;
}

const CUSTOM_KINDS: { id: PluginKind; label: string; hint: string; icon: ReactNode }[] = [
  { id: "mcp", label: "MCP-Server", hint: "Beliebiger stdio-MCP-Befehl", icon: <Plug className="h-4 w-4" /> },
  { id: "skill", label: "Skill", hint: "Eigene SKILL.md-Anweisungen", icon: <Sparkles className="h-4 w-4" /> },
  { id: "theme", label: "Theme CSS", hint: "Farben & Stil live anpassen", icon: <Palette className="h-4 w-4" /> },
];

function CustomPluginDialog({ open, onOpenChange, onCreated }: CustomPluginDialogProps) {
  const [kind, setKind] = useState<PluginKind>("mcp");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [command, setCommand] = useState("npx");
  const [argsText, setArgsText] = useState("-y @modelcontextprotocol/server-everything");
  const [skillMarkdown, setSkillMarkdown] = useState(
    "# Mein eigener Skill\n\nBeschreibe hier Schritt für Schritt, worauf der Agent achten soll.\n",
  );
  const [css, setCss] = useState(
    `:root {\n  --accent: #6366f1;\n  --accent-soft: #eef2ff;\n}\n:root[data-theme="dark"] {\n  --accent: #818cf8;\n  --accent-soft: #1e1b4b;\n}`,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setName("");
    setDescription("");
    setError(null);
  };

  const canSubmit =
    name.trim().length > 0 &&
    ((kind === "mcp" && command.trim().length > 0) ||
      (kind === "skill" && skillMarkdown.trim().length > 0) ||
      (kind === "theme" && css.trim().length > 0));

  async function submit() {
    if (!canSubmit || saving) return;
    setSaving(true);
    setError(null);
    try {
      const created = await pluginsApi.installCustom({
        name: name.trim(),
        kind,
        description: description.trim(),
        command: kind === "mcp" ? command.trim() : undefined,
        args: kind === "mcp" ? splitArgs(argsText) : undefined,
        skillMarkdown: kind === "skill" ? skillMarkdown : undefined,
        css: kind === "theme" ? css : undefined,
      });
      await onCreated(created);
      reset();
      onOpenChange(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <RDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(null);
        onOpenChange(next);
      }}
    >
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] fade-in" />
        <RDialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[86vh] w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-line bg-elev shadow-pop fade-in">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <div>
              <RDialog.Title className="text-[1.05em] font-semibold text-fg">
                Eigenes Plugin hinzufügen
              </RDialog.Title>
              <RDialog.Description className="text-[0.86em] text-muted">
                Installiere einen eigenen MCP-Server, Skill oder ein CSS-Theme direkt in Brise.
              </RDialog.Description>
            </div>
            <RDialog.Close asChild>
              <button
                type="button"
                aria-label="Schließen"
                className="rounded-lg p-1.5 text-muted hover:bg-hover hover:text-fg"
              >
                <X className="h-4 w-4" />
              </button>
            </RDialog.Close>
          </div>

          <div className="space-y-4 overflow-y-auto px-5 py-4">
            {/* Typ-Auswahl */}
            <div className="grid grid-cols-3 gap-2">
              {CUSTOM_KINDS.map((item) => {
                const active = kind === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setKind(item.id);
                      setError(null);
                    }}
                    className={clsx(
                      "flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors",
                      active
                        ? "border-accent bg-accent-soft text-fg"
                        : "border-line bg-panel text-fg-2 hover:border-line-strong hover:bg-hover",
                    )}
                  >
                    <span className={active ? "text-accent" : "text-muted"}>{item.icon}</span>
                    <span className="text-[0.9em] font-medium">{item.label}</span>
                    <span className="text-[0.76em] text-muted">{item.hint}</span>
                  </button>
                );
              })}
            </div>

            {/* Name & Beschreibung */}
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-[0.84em] font-medium text-fg-2">Name *</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={
                    kind === "mcp"
                      ? "z. B. SQLite MCP"
                      : kind === "skill"
                        ? "z. B. Rust Performance Audit"
                        : "z. B. Nord Frost"
                  }
                  className={INPUT_CLS}
                />
              </div>

              <div className="space-y-1">
                <label className="text-[0.84em] font-medium text-fg-2">Beschreibung</label>
                <input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Kurze Beschreibung, was das Plugin tut"
                  className={INPUT_CLS}
                />
              </div>
            </div>

            {/* Typ-spezifische Felder */}
            {kind === "mcp" && (
              <div className="space-y-3 rounded-xl border border-line bg-panel p-3.5">
                <div className="space-y-1">
                  <label className="text-[0.84em] font-medium text-fg-2">Befehl *</label>
                  <input
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="npx, uvx, node oder absoluter Pfad"
                    className={clsx(INPUT_CLS, "font-mono text-[0.88em]")}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[0.84em] font-medium text-fg-2">Argumente</label>
                  <input
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                    placeholder="-y @modelcontextprotocol/server-..."
                    className={clsx(INPUT_CLS, "font-mono text-[0.88em]")}
                  />
                  <p className="text-[0.76em] text-muted">
                    Leerzeichengetrennt; Pfade mit Leerzeichen in Anführungszeichen setzen.
                  </p>
                </div>
              </div>
            )}

            {kind === "skill" && (
              <div className="space-y-1">
                <label className="text-[0.84em] font-medium text-fg-2">Skill-Markdown (SKILL.md) *</label>
                <textarea
                  rows={8}
                  value={skillMarkdown}
                  onChange={(e) => setSkillMarkdown(e.target.value)}
                  placeholder="# Mein Skill&#10;&#10;Anweisungen für den Agenten …"
                  className={clsx(INPUT_CLS, "min-h-[160px] resize-y font-mono text-[0.84em] leading-relaxed")}
                />
                <p className="text-[0.76em] text-muted">
                  YAML-Frontmatter (<code className="font-mono">name</code>, <code className="font-mono">description</code>) wird automatisch ergänzt, falls es fehlt.
                </p>
              </div>
            )}

            {kind === "theme" && (
              <div className="space-y-1">
                <label className="text-[0.84em] font-medium text-fg-2">Theme-CSS *</label>
                <textarea
                  rows={8}
                  value={css}
                  onChange={(e) => setCss(e.target.value)}
                  placeholder=':root { --accent: #38bdf8; }&#10;:root[data-theme="dark"] { --bg: #0a0a0d; }'
                  className={clsx(INPUT_CLS, "min-h-[160px] resize-y font-mono text-[0.84em] leading-relaxed")}
                />
                <p className="text-[0.76em] text-muted">
                  Nutze Brises CSS-Variablen (<code className="font-mono">--bg</code>, <code className="font-mono">--panel</code>, <code className="font-mono">--accent</code>, <code className="font-mono">--fg</code> …). Wirkt sofort live.
                </p>
              </div>
            )}

            {error && (
              <div className="flex items-center gap-2 rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-[0.86em] text-bad">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3.5">
            <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>
              Abbrechen
            </Button>
            <Button variant="primary" disabled={!canSubmit || saving} onClick={() => void submit()}>
              {saving ? <Spinner /> : <Download className="h-4 w-4" />}
              Sofort installieren
            </Button>
          </div>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
