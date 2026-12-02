import { useEffect } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ArrowRight, Brain, Code2, Crown, Palette, Search, Server, ShieldCheck, Sparkles, Zap } from "lucide-react";
import { useConnections } from "../../lib/connections";
import { THINKING_LABEL, useStore, type Session } from "../../lib/store";
import {
  PRESETS,
  ROLE_LIST,
  startOrchestratorSession,
  useWorkmodels,
  type EffortLevel,
  type WorkRole,
} from "../../lib/workmodels";
import { Button, Switch, Tip, clsx } from "../ui";
import { Card, Row } from "../settings/Settings";

const BACKENDS = [
  ["brise", "Brise (Eigener Harness)"],
  ["vibe", "Mistral Vibe"],
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["gemini", "Gemini"],
] as const;

const EFFORTS: EffortLevel[] = ["off", "low", "medium", "high", "max"];

const ROLE_ICON: Record<WorkRole, typeof Crown> = {
  orchestrator: Crown,
  coder: Code2,
  quick: Zap,
  reviewer: ShieldCheck,
  researcher: Search,
  creative: Palette,
};

const INPUT = "h-8 rounded-lg border border-line bg-bg px-2 text-[0.88em] outline-none focus:border-accent disabled:opacity-50";

/** Einstellungen → Modelle & Automatik: Orchestrator & differenzierte Arbeitsmodelle. */
export function WorkmodelsSettings() {
  const cfg = useWorkmodels((s) => s.config);
  const { setConfig, setRole, applyPreset } = useWorkmodels.getState();
  const templates = useStore((s) => s.templates);
  const project = useStore((s) => s.activeProject);
  const ssh = useConnections((s) => s.ssh);

  useEffect(() => {
    void useConnections.getState().refresh();
  }, []);

  return (
    <Card
      title="Orchestrator & Arbeitsmodelle"
      description="Wie in Antigravity: Trenne Planung (Orchestrator) und Ausführung (differenzierte Arbeitsmodelle für Code, Routine, Review, Recherche und Design) – pro Rolle mit eigenem Backend, Modell, Denkstufe und optionalem SSH-Worker."
    >
      <Row
        title="Orchestrator & Arbeitsmodelle aktivieren"
        description="Stellt den Orchestrator-Modus im Eingabefeld bereit und synchronisiert alle Rollen automatisch mit dem Arbeiter-Pool."
        control={<Switch checked={cfg.enabled} onChange={(enabled) => setConfig({ enabled })} />}
      />
      <Row
        title="Automatisch delegieren"
        description="Der Orchestrator startet Arbeitsmodelle direkt ohne manuelle Bestätigungskarte."
        control={<Switch checked={cfg.autoDelegate} disabled={!cfg.enabled} onChange={(autoDelegate) => setConfig({ autoDelegate })} />}
      />
      <Row
        title="Automatischer Reviewer-Check"
        description="Weist den Orchestrator an, fertige Teilaufgaben vor dem Merge vom Reviewer-Modell gegenprüfen zu lassen."
        control={<Switch checked={cfg.autoReview} disabled={!cfg.enabled} onChange={(autoReview) => setConfig({ autoReview })} />}
      />

      <div className="px-4 py-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[0.86em] font-medium text-fg-2">Schnellprofile</span>
          <div className="flex flex-wrap gap-1.5">
            {(Object.entries(PRESETS) as [keyof typeof PRESETS, (typeof PRESETS)[keyof typeof PRESETS]][]).map(([id, p]) => (
              <button
                key={id}
                onClick={() => applyPreset(id)}
                title={p.description}
                className={clsx(
                  "h-7 rounded-lg border px-2.5 text-[0.82em] transition-colors",
                  cfg.preset === id ? "border-accent bg-accent-soft font-medium text-accent" : "border-line bg-panel text-fg-2 hover:bg-hover hover:text-fg",
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {/* Visuelle Rollen-Pipeline */}
        <div className="mb-3 flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-panel px-3 py-2 text-[0.8em]">
          <span className="inline-flex items-center gap-1 rounded-md bg-accent-soft px-2 py-0.5 font-medium text-accent">
            <Crown className="h-3 w-3" /> {cfg.roles.orchestrator.model || cfg.roles.orchestrator.backend}
          </span>
          <ArrowRight className="h-3.5 w-3.5 text-muted" />
          {ROLE_LIST.filter((m) => m.role !== "orchestrator" && cfg.roles[m.role]?.enabled).map((m) => {
            const r = cfg.roles[m.role];
            const Icon = ROLE_ICON[m.role];
            return (
              <span key={m.role} className="inline-flex items-center gap-1 rounded-md border border-line bg-elev px-2 py-0.5 text-fg-2">
                <Icon className="h-3 w-3 text-muted" />
                <span className="font-medium">{m.short}:</span>
                <span className="font-mono text-[0.92em]">{r.model || r.backend}</span>
                {r.connection && <Server className="h-2.5 w-2.5 text-accent" />}
              </span>
            );
          })}
        </div>

        {/* Differenzierte Rollen-Tabelle */}
        <div className="space-y-2">
          {ROLE_LIST.map((meta) => {
            const r = cfg.roles[meta.role];
            const Icon = ROLE_ICON[meta.role];
            const lockedRole = meta.role === "orchestrator" || meta.role === "coder";
            return (
              <div
                key={meta.role}
                className={clsx(
                  "rounded-xl border border-line bg-panel/60 p-2.5 transition-opacity",
                  !r.enabled && "opacity-55",
                )}
              >
                <div className="mb-1.5 flex items-center gap-2">
                  <Icon className={clsx("h-4 w-4 shrink-0", meta.role === "orchestrator" ? "text-accent" : "text-muted")} />
                  <span className="font-medium text-[0.92em]">{meta.title}</span>
                  <span className="min-w-0 flex-1 truncate text-[0.8em] text-muted">{meta.description}</span>
                  {!lockedRole && (
                    <Switch checked={r.enabled} disabled={!cfg.enabled} onChange={(enabled) => setRole(meta.role, { enabled })} />
                  )}
                </div>
                <div className="grid grid-cols-12 gap-1.5">
                  <select
                    value={r.backend}
                    disabled={!cfg.enabled || !r.enabled}
                    onChange={(e) => setRole(meta.role, { backend: e.target.value })}
                    className={clsx(INPUT, "col-span-3")}
                    aria-label={`${meta.title} Backend`}
                  >
                    {BACKENDS.map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <input
                    value={r.model}
                    disabled={!cfg.enabled || !r.enabled}
                    list={`wm-models-${r.backend}`}
                    onChange={(e) => setRole(meta.role, { model: e.target.value.trim() })}
                    placeholder="Modell-Alias (leer = Standard)"
                    className={clsx(INPUT, "col-span-4 font-mono")}
                    aria-label={`${meta.title} Modell`}
                  />
                  <select
                    value={r.thinking}
                    disabled={!cfg.enabled || !r.enabled}
                    onChange={(e) => setRole(meta.role, { thinking: e.target.value as EffortLevel })}
                    className={clsx(INPUT, "col-span-2")}
                    aria-label={`${meta.title} Denkstufe`}
                  >
                    {EFFORTS.map((lv) => (
                      <option key={lv} value={lv}>
                        {THINKING_LABEL[lv] ?? lv}
                      </option>
                    ))}
                  </select>
                  <select
                    value={r.connection ?? ""}
                    disabled={!cfg.enabled || !r.enabled}
                    onChange={(e) => setRole(meta.role, { connection: e.target.value || undefined })}
                    className={clsx(INPUT, "col-span-3")}
                    aria-label={`${meta.title} Server`}
                  >
                    <option value="">Lokal</option>
                    {ssh.map((c) => (
                      <option key={c.id} value={c.id}>
                        SSH: {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            );
          })}
        </div>

        {BACKENDS.map(([b]) => (
          <datalist key={b} id={`wm-models-${b}`}>
            {(templates[b]?.config.find((o) => o.id === "model")?.options ?? []).map((o) => (
              <option key={o.value} value={o.value}>
                {o.name}
              </option>
            ))}
          </datalist>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <Button size="sm" variant="primary" disabled={!cfg.enabled || !project} onClick={() => project && void startOrchestratorSession(project)}>
          <Crown className="h-3.5 w-3.5" /> Orchestrator-Session starten
        </Button>
        <span className="text-[0.84em] text-muted">
          Tipp: Im Composer kannst du den Orchestrator-Modus für jede Session jederzeit per Klick aktivieren.
        </span>
      </div>
    </Card>
  );
}

/** Kompakter Composer-Umschalter für Orchestrator & Arbeitsmodelle (wie in Antigravity). */
export function OrchestratorPill({ session }: { session?: Session }) {
  const cfg = useWorkmodels((s) => s.config);
  const active = useWorkmodels((s) => (session?.id ? !!s.sessionMode[session.id] : s.draftMode));
  const { toggleSessionMode, applyPreset } = useWorkmodels.getState();
  const setView = useStore((s) => s.setView);
  if (!cfg.enabled) return null;

  return (
    <Popover.Root>
      <Tip label="Orchestrator & Arbeitsmodelle konfigurieren" side="top">
        <Popover.Trigger asChild>
          <button
            type="button"
            className={clsx(
              "inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[0.84em] transition-colors",
              active ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-hover hover:text-fg",
            )}
            aria-label="Orchestrator-Modus"
          >
            <Brain className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden @[540px]:inline">{active ? "Orchestrator" : "Rollen"}</span>
          </button>
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Content side="top" align="start" sideOffset={8} className="z-50 w-[330px] rounded-2xl border border-line bg-elev p-3 shadow-pop fade-in">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 font-medium text-[0.94em]">
                <Sparkles className="h-3.5 w-3.5 text-accent" /> Orchestrator-Modus
              </div>
              <div className="text-[0.8em] text-muted">Delegiert Teilaufgaben an spezialisierte Arbeitsmodelle.</div>
            </div>
            <Switch checked={active} onChange={() => toggleSessionMode(session?.id)} />
          </div>

          <div className="mt-2.5 flex gap-1">
            {(Object.entries(PRESETS) as [keyof typeof PRESETS, (typeof PRESETS)[keyof typeof PRESETS]][]).map(([id, p]) => (
              <button
                key={id}
                onClick={() => applyPreset(id)}
                className={clsx(
                  "flex-1 rounded-md border py-1 text-[0.76em] transition-colors",
                  cfg.preset === id ? "border-accent bg-accent-soft font-medium text-accent" : "border-line bg-panel text-muted hover:text-fg",
                )}
              >
                {p.label.split(" ")[0]}
              </button>
            ))}
          </div>

          <div className="mt-2.5 space-y-1 border-t border-line pt-2 text-[0.82em]">
            {ROLE_LIST.filter((m) => cfg.roles[m.role]?.enabled).map((m) => {
              const r = cfg.roles[m.role];
              const Icon = ROLE_ICON[m.role];
              return (
                <div key={m.role} className="flex items-center gap-2 py-0.5">
                  <Icon className={clsx("h-3.5 w-3.5 shrink-0", m.role === "orchestrator" ? "text-accent" : "text-muted")} />
                  <span className="w-16 shrink-0 text-muted">{m.short}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-fg-2">{r.model || r.backend}</span>
                  <span className="text-[0.88em] text-muted">{THINKING_LABEL[r.thinking] ?? r.thinking}</span>
                </div>
              );
            })}
          </div>

          <button
            onClick={() => setView("settings", "models")}
            className="mt-2 w-full rounded-lg border border-line bg-panel py-1.5 text-center text-[0.82em] text-fg-2 hover:bg-hover hover:text-fg"
          >
            Rollen &amp; Arbeitsmodelle anpassen …
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
