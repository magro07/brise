import { useState } from "react";
import { Bot, Clock, ExternalLink, Play, Plus, Trash2, Zap } from "lucide-react";
import { runAutomation, type Automation, type ScheduleKind } from "../../lib/automations";
import { basename, useStore } from "../../lib/store";
import { Button, Spinner, Switch, clsx } from "../ui";

const FIELD = "h-8 rounded-lg border border-line bg-bg px-2 text-[0.88em] outline-none focus:border-accent";

/** Autonome und zeitgesteuerte Aufgaben anlegen & verwalten. */
export function AutomationsCard() {
  const list = useStore((s) => s.prefs.automations);
  const projects = useStore((s) => s.projects);
  const activeProject = useStore((s) => s.activeProject);
  const setPrefs = useStore((s) => s.setPrefs);
  const openTab = useStore((s) => s.openTab);
  const setView = useStore((s) => s.setView);

  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [schedule, setSchedule] = useState<ScheduleKind>("daily");
  const [time, setTime] = useState("07:00");
  const [intervalMinutes, setIntervalMinutes] = useState(60);
  const [project, setProject] = useState(activeProject ?? projects[0] ?? "");
  const [autonomous, setAutonomous] = useState(true);

  const effectiveProject = project || activeProject || projects[0] || "";
  const save = (next: Automation[]) => setPrefs({ automations: next });

  return (
    <div className="mb-6 overflow-hidden rounded-xl border border-line bg-elev">
      <div className="border-b border-line px-4 py-3">
        <div className="flex items-center gap-2 font-medium">
          <Zap className="h-4 w-4 text-accent" /> Autonome Automationen
        </div>
        <p className="mt-0.5 text-[0.84em] text-muted">
          Aufträge laufen täglich, im Intervall oder manuell als eigene Session – optional vollautonom als mehrstufige Goal-Schleife mit Selbstprüfung.
        </p>
      </div>

      {list.length > 0 && (
        <div className="divide-y divide-line">
          {list.map((a) => {
            const kind = a.schedule ?? "daily";
            const timing = kind === "daily" ? `Täglich ${a.time}` : kind === "interval" ? `Alle ${a.intervalMinutes ?? 60} Min.` : "Manuell";
            return (
              <div key={a.id} className="flex flex-wrap items-center gap-2.5 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 font-medium text-[0.92em]">
                    <span>{a.name}</span>
                    <span className="inline-flex items-center gap-1 rounded bg-hover px-1.5 py-px text-[0.76em] text-muted">
                      <Clock className="h-2.5 w-2.5" /> {timing}
                    </span>
                    {a.autonomous && (
                      <span className="inline-flex items-center gap-1 rounded bg-accent-soft px-1.5 py-px text-[0.76em] text-accent">
                        <Bot className="h-2.5 w-2.5" /> Autonom
                      </span>
                    )}
                    {a.lastStatus === "running" && <Spinner className="h-3 w-3 text-accent" />}
                    {a.lastStatus === "ok" && <span className="text-[0.76em] text-ok">✓</span>}
                    {a.lastStatus === "error" && <span className="text-[0.76em] text-bad">Fehler</span>}
                  </div>
                  <div className="truncate text-[0.8em] text-muted">
                    {basename(a.project)} · {a.prompt}
                  </div>
                </div>
                {a.lastSessionId && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setView("chat");
                      openTab(a.lastSessionId!);
                    }}
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> Session
                  </Button>
                )}
                <Button size="sm" variant="ghost" disabled={a.lastStatus === "running"} onClick={() => void runAutomation(a)}>
                  <Play className="h-3.5 w-3.5" /> Jetzt
                </Button>
                <button className="text-muted hover:text-bad" onClick={() => save(list.filter((x) => x.id !== a.id))} aria-label="Löschen">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
                <Switch checked={a.enabled} onChange={(v) => save(list.map((x) => (x.id === a.id ? { ...x, enabled: v } : x)))} />
              </div>
            );
          })}
        </div>
      )}

      <div className="space-y-2 border-t border-line bg-panel/60 p-3.5">
        <div className="flex flex-wrap gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (z. B. Nightly Bug-Hunt)" className={clsx(FIELD, "w-48")} />
          <select value={schedule} onChange={(e) => setSchedule(e.target.value as ScheduleKind)} className={FIELD}>
            <option value="daily">Täglich</option>
            <option value="interval">Intervall</option>
            <option value="manual">Nur manuell</option>
          </select>
          {schedule === "daily" && <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className={FIELD} />}
          {schedule === "interval" && (
            <label className="flex items-center gap-1 text-[0.84em] text-muted">
              alle
              <input
                type="number"
                min={5}
                max={1440}
                value={intervalMinutes}
                onChange={(e) => setIntervalMinutes(Math.max(5, Number(e.target.value) || 60))}
                className={clsx(FIELD, "w-20")}
              />
              Min.
            </label>
          )}
          <select value={effectiveProject} onChange={(e) => setProject(e.target.value)} className={clsx(FIELD, "min-w-[140px] flex-1")}>
            {projects.length === 0 && <option value="">Kein Projekt</option>}
            {projects.map((p) => (
              <option key={p} value={p}>
                {basename(p)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Auftrag an den Agenten (z. B. Tests laufen lassen, Fehler suchen und beheben)"
            className={clsx(FIELD, "min-w-[220px] flex-1")}
          />
          <label className="flex items-center gap-1.5 text-[0.84em] text-fg-2">
            <input type="checkbox" checked={autonomous} onChange={(e) => setAutonomous(e.target.checked)} className="accent-[var(--accent)]" />
            Autonom (Goal)
          </label>
          <Button
            size="sm"
            variant="primary"
            disabled={!name.trim() || !prompt.trim() || !effectiveProject}
            onClick={() => {
              save([
                ...list,
                {
                  id: crypto.randomUUID(),
                  name: name.trim(),
                  prompt: prompt.trim(),
                  project: effectiveProject,
                  time,
                  schedule,
                  intervalMinutes,
                  autonomous,
                  enabled: true,
                },
              ]);
              setName("");
              setPrompt("");
            }}
          >
            <Plus className="h-3.5 w-3.5" /> Anlegen
          </Button>
        </div>
      </div>
    </div>
  );
}
