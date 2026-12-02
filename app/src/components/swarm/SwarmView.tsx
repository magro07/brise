import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Columns2,
  ExternalLink,
  MessageSquare,
  Network,
  Plus,
  Send,
  Server,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Users,
} from "lucide-react";
import { useConnections } from "../../lib/connections";
import { basename, useStore } from "../../lib/store";
import { SWARM_PRESETS, useSwarm, type SwarmRun, type SwarmWorker, type WorkerState } from "../../lib/swarm";
import { BackendBadge } from "../agents/BackendPicker";
import { Button, Spinner, Switch, clsx } from "../ui";

const INPUT = "h-8 rounded-lg border border-line bg-bg px-2.5 text-[0.88em] outline-none focus:border-accent";

const STATE_META: Record<WorkerState, { label: string; tone: string }> = {
  working: { label: "arbeitet", tone: "bg-accent-soft text-accent" },
  waiting: { label: "wartet", tone: "bg-warn-soft text-warn" },
  done: { label: "fertig", tone: "bg-ok-soft text-ok" },
  error: { label: "Fehler", tone: "bg-bad-soft text-bad" },
  stopped: { label: "gestoppt", tone: "bg-hover text-muted" },
};

/** Antigravity-inspirierte Swarm-Leitzentrale: parallele Worker + gemeinsames Message-Board. */
export function SwarmView() {
  const swarms = useSwarm((s) => s.swarms);
  const activeId = useSwarm((s) => s.activeId);
  const { createSwarm, selectSwarm, deleteSwarm, toggleMonitor, addWorker, spawnPreset, postToBoard, stopWorker, removeWorker } = useSwarm.getState();
  const project = useStore((s) => s.activeProject);
  const setView = useStore((s) => s.setView);
  // Nur Status-Signatur der Swarm-Worker abonnieren statt des gesamten `s.sessions`-Objekts.
  const workerStatusKey = useStore((s) => {
    let key = "";
    for (const sw of swarms) {
      for (const w of sw.workers) {
        if (!w.sessionId) continue;
        const live = s.sessions[w.sessionId];
        if (live) key += `${w.sessionId}:${live.running ? 1 : 0}:${live.pending.length}|`;
      }
    }
    return key;
  });
  void workerStatusKey;
  const ssh = useConnections((s) => s.ssh);

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newGoal, setNewGoal] = useState("");

  const [addingWorker, setAddingWorker] = useState(false);
  const [wName, setWName] = useState("");
  const [wRole, setWRole] = useState("");
  const [wBackend, setWBackend] = useState(useStore.getState().prefs.defaultBackend);
  const [wModel, setWModel] = useState("");
  const [wThinking, setWThinking] = useState("medium");
  const [wConnection, setWConnection] = useState("");
  const [wBrief, setWBrief] = useState("");

  const [draft, setDraft] = useState("");
  const boardEnd = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void useConnections.getState().refresh();
  }, []);

  const active: SwarmRun | undefined = swarms.find((s) => s.id === activeId) ?? swarms[0];

  useEffect(() => {
    boardEnd.current?.scrollIntoView({ behavior: "smooth" });
  }, [active?.board.length]);

  const liveWorkerState = (w: SwarmWorker): WorkerState => {
    if (!w.sessionId) return w.state;
    const live = useStore.getState().sessions[w.sessionId];
    if (!live) return w.state;
    if (live.running) return live.pending.length ? "waiting" : "working";
    return w.state === "working" ? "done" : w.state;
  };

  const openWorkerTab = (w: SwarmWorker, split = false) => {
    if (!w.sessionId) return;
    setView("chat");
    if (split) useStore.getState().splitWith(w.sessionId);
    else useStore.getState().openTab(w.sessionId);
  };

  const handleCreate = () => {
    if (!newGoal.trim() || !project) return;
    createSwarm(newTitle.trim() || newGoal.trim().slice(0, 36), newGoal.trim(), project);
    setNewTitle("");
    setNewGoal("");
    setCreating(false);
  };

  const handleAddWorker = async () => {
    if (!active || !wName.trim() || !wBrief.trim()) return;
    setAddingWorker(false);
    await addWorker(active.id, {
      name: wName,
      role: wRole || "Worker",
      backend: wBackend,
      model: wModel,
      thinking: wThinking,
      connection: wConnection || undefined,
      brief: wBrief,
    });
    setWName("");
    setWRole("");
    setWBrief("");
  };

  const handlePost = async () => {
    if (!active || !draft.trim()) return;
    const msg = draft;
    setDraft("");
    await postToBoard(active.id, msg, "user");
  };

  return (
    <div className="flex min-h-0 flex-1 bg-bg">
      {/* Linke Swarm-Liste */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-panel">
        <div className="flex h-11 items-center gap-2 border-b border-line px-3">
          <button onClick={() => setView("chat")} className="flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg" title="Zurück zu Code">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <span className="flex flex-1 items-center gap-1.5 font-semibold tracking-tight">
            <Network className="h-4 w-4 text-accent" /> Swarm
          </span>
          <Button size="sm" variant="primary" disabled={!project} onClick={() => setCreating(true)}>
            <Plus className="h-3.5 w-3.5" /> Neu
          </Button>
        </div>

        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
          {swarms.length === 0 && (
            <div className="px-2 py-8 text-center text-[0.84em] text-muted">
              Noch kein Swarm. Starte einen neuen Swarm oder nutze <code className="rounded bg-elev px-1 font-mono">/swarm</code> im Chat.
            </div>
          )}
          {swarms.map((sw) => {
            const running = sw.workers.filter((w) => liveWorkerState(w) === "working").length;
            const done = sw.workers.filter((w) => liveWorkerState(w) === "done").length;
            return (
              <div
                key={sw.id}
                className={clsx(
                  "group flex items-start gap-2 rounded-xl border p-2.5 transition-colors",
                  active?.id === sw.id ? "border-accent/40 bg-elev" : "border-transparent hover:bg-hover",
                )}
              >
                <button className="min-w-0 flex-1 text-left" onClick={() => selectSwarm(sw.id)}>
                  <div className="truncate font-medium text-[0.9em]">{sw.title}</div>
                  <div className="mt-0.5 truncate text-[0.78em] text-muted">{basename(sw.project)}</div>
                  <div className="mt-1 flex items-center gap-1.5 text-[0.75em] text-muted">
                    <span>{sw.workers.length} Worker</span>
                    {running > 0 && <span className="text-accent">· {running} aktiv</span>}
                    {done > 0 && <span className="text-ok">· {done} fertig</span>}
                  </div>
                </button>
                <button
                  onClick={() => deleteSwarm(sw.id)}
                  className="opacity-0 text-muted hover:text-bad group-hover:opacity-100"
                  aria-label="Swarm löschen"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </aside>

      {/* Hauptbereich */}
      <div className="flex min-w-0 flex-1 flex-col">
        {creating || !active ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8">
            <div className="w-full max-w-xl rounded-2xl border border-line bg-elev p-6 shadow-soft">
              <div className="flex items-center gap-2 text-[1.2em] font-semibold">
                <Network className="h-5 w-5 text-accent" /> Neuen Agent-Swarm starten
              </div>
              <p className="mt-1 text-[0.88em] text-muted">
                Mehrere spezialisierte Worker-Agenten arbeiten parallel in {project ? basename(project) : "deinem Projekt"} und tauschen sich auf dem gemeinsamen Swarm-Board aus.
              </p>
              <div className="mt-4 space-y-2.5">
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Titel (z. B. Feature Checkout & Tests)"
                  className={clsx(INPUT, "w-full")}
                />
                <textarea
                  value={newGoal}
                  onChange={(e) => setNewGoal(e.target.value)}
                  rows={3}
                  placeholder="Beschreibe das gemeinsame Ziel des Swarms …"
                  className="w-full rounded-lg border border-line bg-bg p-2.5 text-[0.9em] outline-none focus:border-accent"
                />
                <div className="flex items-center gap-2 pt-1">
                  <Button variant="primary" disabled={!newGoal.trim() || !project} onClick={handleCreate}>
                    <Sparkles className="h-4 w-4" /> Swarm anlegen
                  </Button>
                  {active && (
                    <Button variant="ghost" onClick={() => setCreating(false)}>
                      Abbrechen
                    </Button>
                  )}
                  {!project && <span className="text-[0.84em] text-warn">Bitte zuerst ein Projekt öffnen.</span>}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Swarm-Kopfzeile */}
            <header className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <h1 className="truncate text-[1.15em] font-semibold tracking-tight">{active.title}</h1>
                  <span className="rounded-md bg-panel px-2 py-0.5 text-[0.78em] text-muted">{basename(active.project)}</span>
                </div>
                <p className="mt-0.5 truncate text-[0.86em] text-fg-2" title={active.goal}>
                  {active.goal}
                </p>
              </div>
              <label className="flex items-center gap-2 rounded-lg border border-line bg-panel px-2.5 py-1 text-[0.82em] text-fg-2">
                <Activity className="h-3.5 w-3.5 text-accent" />
                <span>Monitor</span>
                <Switch checked={active.monitorEnabled} onChange={() => toggleMonitor(active.id)} />
              </label>
              <Button size="sm" variant="primary" onClick={() => setAddingWorker(!addingWorker)}>
                <Plus className="h-3.5 w-3.5" /> Worker hinzufügen
              </Button>
            </header>

            <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
              {/* Links: Roster & Worker-Karten */}
              <div className="flex min-h-0 flex-col border-b border-line lg:col-span-5 lg:border-b-0 lg:border-r">
                <div className="flex items-center justify-between border-b border-line px-4 py-2 text-[0.82em] font-medium text-muted">
                  <span className="flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5" /> Roster ({active.workers.length})
                  </span>
                  <span>
                    {active.workers.filter((w) => liveWorkerState(w) === "done").length}/{active.workers.length} fertig
                  </span>
                </div>

                <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3.5">
                  {addingWorker && (
                    <div className="space-y-2 rounded-xl border border-accent/40 bg-panel p-3 fade-in">
                      <div className="font-medium text-[0.9em]">Neuer Swarm-Worker</div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <input value={wName} onChange={(e) => setWName(e.target.value)} placeholder="Name (z. B. frontend)" className={clsx(INPUT, "font-mono")} />
                        <input value={wRole} onChange={(e) => setWRole(e.target.value)} placeholder="Rolle (z. B. UI-Entwicklung)" className={INPUT} />
                        <select value={wBackend} onChange={(e) => setWBackend(e.target.value)} className={INPUT}>
                          <option value="brise">Brise (Eigener Harness)</option>
                          <option value="vibe">Mistral Vibe</option>
                          <option value="claude">Claude Code</option>
                          <option value="codex">Codex</option>
                          <option value="gemini">Gemini</option>
                        </select>
                        <input value={wModel} onChange={(e) => setWModel(e.target.value)} placeholder="Modell (optional)" className={clsx(INPUT, "font-mono")} />
                        <select value={wThinking} onChange={(e) => setWThinking(e.target.value)} className={INPUT}>
                          <option value="off">Denken: Standard</option>
                          <option value="low">Denken: niedrig</option>
                          <option value="medium">Denken: mittel</option>
                          <option value="high">Denken: hoch</option>
                          <option value="max">Denken: maximal</option>
                        </select>
                        <select value={wConnection} onChange={(e) => setWConnection(e.target.value)} className={INPUT}>
                          <option value="">Server: Lokal</option>
                          {ssh.map((c) => (
                            <option key={c.id} value={c.id}>
                              SSH: {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <textarea
                        value={wBrief}
                        onChange={(e) => setWBrief(e.target.value)}
                        rows={3}
                        placeholder="Briefing: Was besitzt dieser Worker und wann ist er fertig?"
                        className="w-full rounded-lg border border-line bg-bg p-2 text-[0.86em] outline-none focus:border-accent"
                      />
                      <div className="flex gap-2">
                        <Button size="sm" variant="primary" disabled={!wName.trim() || !wBrief.trim()} onClick={() => void handleAddWorker()}>
                          Starten
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setAddingWorker(false)}>
                          Abbrechen
                        </Button>
                      </div>
                    </div>
                  )}

                  {active.workers.length === 0 && !addingWorker && (
                    <div className="space-y-2">
                      <div className="text-[0.84em] text-muted">Schnellstart mit einer Team-Vorlage (nutzt deine Arbeitsmodelle):</div>
                      {SWARM_PRESETS.map((preset) => (
                        <div key={preset.id} className="rounded-xl border border-line bg-elev p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-[0.92em]">{preset.name}</span>
                            <Button size="sm" variant="primary" onClick={() => void spawnPreset(active.id, preset)}>
                              <Sparkles className="h-3.5 w-3.5" /> Starten
                            </Button>
                          </div>
                          <p className="mt-1 text-[0.82em] text-muted">{preset.description}</p>
                          <div className="mt-2 flex flex-wrap gap-1">
                            {preset.workers.map((pw) => (
                              <span key={pw.name} className="rounded bg-panel px-1.5 py-0.5 font-mono text-[0.76em] text-fg-2">
                                @{pw.name}
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {active.workers.map((w) => {
                    const state = liveWorkerState(w);
                    const meta = STATE_META[state];
                    return (
                      <div key={w.name} className="rounded-xl border border-line bg-elev p-3">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-accent">@{w.name}</span>
                          <span className="truncate text-[0.82em] text-muted">{w.role}</span>
                          <div className="flex-1" />
                          <span className={clsx("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.74em] font-medium", meta.tone)}>
                            {state === "working" && <Spinner className="h-2.5 w-2.5" />}
                            {meta.label}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.78em] text-muted">
                          <BackendBadge backend={w.backend} always />
                          {w.model && <span className="font-mono">{w.model}</span>}
                          {w.connection && (
                            <span className="inline-flex items-center gap-1 rounded bg-panel px-1.5 py-px">
                              <Server className="h-2.5 w-2.5 text-accent" /> {w.connection}
                            </span>
                          )}
                        </div>
                        <p className="mt-1.5 line-clamp-2 text-[0.84em] text-fg-2">{w.lastSummary || w.brief}</p>
                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                          <Button size="sm" variant="ghost" disabled={!w.sessionId} onClick={() => openWorkerTab(w, false)}>
                            <ExternalLink className="h-3 w-3" /> Tab
                          </Button>
                          <Button size="sm" variant="ghost" disabled={!w.sessionId} onClick={() => openWorkerTab(w, true)}>
                            <Columns2 className="h-3 w-3" /> Split
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setDraft((d) => `@${w.name} ${d.replace(/^@\S+\s*/, "")}`)}>
                            <MessageSquare className="h-3 w-3" /> @mention
                          </Button>
                          <div className="flex-1" />
                          {state === "working" ? (
                            <Button size="sm" variant="danger" onClick={() => void stopWorker(active.id, w.name)}>
                              <Square className="h-2.5 w-2.5 fill-current" /> Stopp
                            </Button>
                          ) : (
                            <button onClick={() => removeWorker(active.id, w.name)} className="text-muted hover:text-bad" aria-label="Entfernen">
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Rechts: Geteiltes Swarm Message-Board */}
              <div className="flex min-h-0 flex-col lg:col-span-7">
                <div className="flex items-center justify-between border-b border-line px-4 py-2 text-[0.82em] font-medium text-muted">
                  <span className="flex items-center gap-1.5">
                    <MessageSquare className="h-3.5 w-3.5" /> Swarm Message-Board
                  </span>
                  <span>@name an einen Worker · @all an alle</span>
                </div>

                <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4">
                  {active.board.map((m) => (
                    <div
                      key={m.id}
                      className={clsx(
                        "rounded-xl border px-3.5 py-2.5 text-[0.88em]",
                        m.kind === "monitor"
                          ? "border-accent/40 bg-accent-soft/40"
                          : m.kind === "error"
                            ? "border-bad/40 bg-bad-soft/40"
                            : m.kind === "done"
                              ? "border-ok/30 bg-elev"
                              : "border-line bg-panel",
                      )}
                    >
                      <div className="mb-1 flex items-center gap-2 text-[0.82em]">
                        <span className="font-mono font-semibold text-fg">
                          {m.from === "user" ? "Du" : m.from === "coordinator" ? "Koordinator" : m.from === "monitor" ? "Monitor" : `@${m.from}`}
                        </span>
                        {m.kind === "done" && <ShieldCheck className="h-3.5 w-3.5 text-ok" />}
                        {m.mentions.length > 0 && (
                          <span className="font-mono text-accent">{m.mentions.map((x) => `@${x}`).join(" ")}</span>
                        )}
                        <span className="ml-auto tabular-nums text-muted">
                          {new Date(m.at).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}
                        </span>
                      </div>
                      <div className="whitespace-pre-wrap text-fg-2 selectable">{m.text}</div>
                    </div>
                  ))}
                  <div ref={boardEnd} />
                </div>

                {/* Board-Eingabe */}
                <div className="border-t border-line p-3">
                  <div className="mb-1.5 flex flex-wrap gap-1">
                    <button
                      onClick={() => setDraft((d) => `@all ${d.replace(/^@\S+\s*/, "")}`)}
                      className="rounded-md border border-line bg-panel px-2 py-0.5 font-mono text-[0.76em] text-muted hover:bg-hover hover:text-fg"
                    >
                      @all
                    </button>
                    {active.workers.map((w) => (
                      <button
                        key={w.name}
                        onClick={() => setDraft((d) => `@${w.name} ${d.replace(/^@\S+\s*/, "")}`)}
                        className="rounded-md border border-line bg-panel px-2 py-0.5 font-mono text-[0.76em] text-accent hover:bg-accent-soft"
                      >
                        @{w.name}
                      </button>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && void handlePost()}
                      placeholder="Nachricht ans Swarm-Board (z. B. @frontend Bau die Karten, @all Status?) …"
                      className={clsx(INPUT, "h-9 flex-1")}
                    />
                    <Button variant="primary" disabled={!draft.trim()} onClick={() => void handlePost()}>
                      <Send className="h-3.5 w-3.5" /> Senden
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
