// Swarm-Modus (inspiriert von Antigravity):
// Mehrere benannte Worker-Agenten arbeiten parallel an einem gemeinsamen Ziel
// und kommunizieren über ein öffentliches Message-Board mit @mentions.
// Jeder Worker ist eine echte Brise-Session (lokal oder mit eigenem Modell/Backend).

import { create } from "zustand";
import { api } from "./acp";
import { load, save } from "./persist";
import { useStore } from "./store";
import { useWorkmodels } from "./workmodels";

export type WorkerState = "working" | "waiting" | "done" | "error" | "stopped";

export interface SwarmWorker {
  /** Roster-Name (klein, z. B. "frontend", "backend", "reviewer"). */
  name: string;
  role: string;
  backend: string;
  model: string;
  thinking: string;
  connection?: string;
  brief: string;
  sessionId: string | null;
  cwd: string;
  state: WorkerState;
  lastSummary?: string;
  startedAt: number;
  updatedAt: number;
}

export interface BoardMessage {
  id: string;
  at: number;
  /** Absender: "user", "coordinator", "monitor" oder Roster-Name eines Workers. */
  from: string;
  /** Ziel: "all" oder Roster-Name(n). */
  mentions: string[];
  text: string;
  kind: "brief" | "update" | "done" | "error" | "chat" | "monitor";
}

export interface SwarmRun {
  id: string;
  title: string;
  goal: string;
  project: string;
  createdAt: number;
  monitorEnabled: boolean;
  workers: SwarmWorker[];
  board: BoardMessage[];
}

export interface SwarmPreset {
  id: string;
  name: string;
  description: string;
  workers: { name: string; role: string; workRole: "coder" | "quick" | "reviewer" | "researcher" | "creative"; briefHint: string }[];
}

export const SWARM_PRESETS: SwarmPreset[] = [
  {
    id: "fullstack",
    name: "Full-Stack Team",
    description: "Architektur/Backend, Frontend-UI und unabhängiger Reviewer parallel.",
    workers: [
      { name: "backend", role: "Backend & Logik", workRole: "coder", briefHint: "Übernimm Datenmodell, API/Backend-Logik und Unit-Tests." },
      { name: "frontend", role: "Frontend & UI", workRole: "creative", briefHint: "Übernimm UI-Komponenten, Zustandsverwaltung und sauberes Styling." },
      { name: "reviewer", role: "Reviewer & QA", workRole: "reviewer", briefHint: "Prüfe Architektur, Randfälle, Sicherheit und verifiziere Build & Tests." },
    ],
  },
  {
    id: "bughunt",
    name: "Bug-Hunt Swarm",
    description: "Zwei parallele Bug-Jäger plus dedizierter Fixer & Verifier.",
    workers: [
      { name: "hunter-1", role: "Codebase-Audit", workRole: "researcher", briefHint: "Suche systematisch nach Race Conditions, State-Bugs und Fehlerpfaden." },
      { name: "hunter-2", role: "Backend & Edge-Cases", workRole: "reviewer", briefHint: "Prüfe Backend, I/O, Fehlerbehandlung, Timeouts und Sicherheitslücken." },
      { name: "fixer", role: "Fix & Regressionstests", workRole: "coder", briefHint: "Behebe gemeldete Bugs sauber und ergänze Regressionstests." },
    ],
  },
  {
    id: "research",
    name: "Deep Research & Plan",
    description: "Parallele Recherche, Architektur-Design und Risiko-Prüfung.",
    workers: [
      { name: "explorer", role: "Code-Analyse", workRole: "researcher", briefHint: "Analysiere alle relevanten Module und Abhängigkeiten im Repository." },
      { name: "architect", role: "Lösungsentwurf", workRole: "coder", briefHint: "Entwirf die sauberste Implementierung mit konkreten Dateien und Schritten." },
      { name: "skeptic", role: "Risiko-Review", workRole: "reviewer", briefHint: "Hinterfrage Annahmen, identifiziere Risiken und schlage Gegenmaßnahmen vor." },
    ],
  },
];

let msgSeq = 0;
const mid = () => `m-${Date.now()}-${++msgSeq}`;

export function normalizeWorkerName(raw: string): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  if (!clean || clean === "all" || clean === "coordinator" || clean.startsWith("coordinator-")) {
    return `worker-${Math.floor(Math.random() * 90 + 10)}`;
  }
  return clean;
}

export function extractMentions(text: string): string[] {
  const found = new Set<string>();
  const re = /(^|\s)@([a-z0-9_-]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    found.add(m[2].toLowerCase());
  }
  return [...found];
}

interface SwarmState {
  swarms: SwarmRun[];
  activeId: string | null;
  createSwarm(title: string, goal: string, project: string): SwarmRun;
  selectSwarm(id: string): void;
  deleteSwarm(id: string): void;
  toggleMonitor(id: string): void;
  addWorker(
    swarmId: string,
    spec: { name: string; role: string; backend: string; model: string; thinking: string; connection?: string; brief: string },
  ): Promise<void>;
  spawnPreset(swarmId: string, preset: SwarmPreset): Promise<void>;
  postToBoard(swarmId: string, text: string, from?: string): Promise<void>;
  stopWorker(swarmId: string, workerName: string): Promise<void>;
  removeWorker(swarmId: string, workerName: string): void;
}

function persistSwarms(swarms: SwarmRun[]) {
  save("swarms", swarms.slice(0, 20));
}

function lastAssistantText(sessionId: string): string {
  const items = useStore.getState().sessions[sessionId]?.items ?? [];
  const ans = [...items].reverse().find((i) => i.type === "assistant");
  return ans?.type === "assistant" ? ans.text.trim() : "";
}

function loadInitialSwarms(): SwarmRun[] {
  // Nach einem Neustart laufen keine alten Worker-Turns mehr – offene Stati sauber auf "stopped" setzen.
  return load<SwarmRun[]>("swarms", []).map((sw) => ({
    ...sw,
    workers: (sw.workers ?? []).map((w) =>
      w.state === "working" || w.state === "waiting" ? { ...w, state: "stopped" as WorkerState } : w,
    ),
  }));
}

export const useSwarm = create<SwarmState>((set, get) => {
  const initialSwarms = loadInitialSwarms();
  const updateSwarm = (id: string, fn: (sw: SwarmRun) => SwarmRun) =>
    set((s) => {
      const swarms = s.swarms.map((sw) => (sw.id === id ? fn(sw) : sw));
      persistSwarms(swarms);
      return { swarms };
    });

  return {
    swarms: initialSwarms,
    activeId: initialSwarms[0]?.id ?? null,

    createSwarm(title, goal, project) {
      const sw: SwarmRun = {
        id: `sw-${Date.now().toString(36)}`,
        title: title.trim() || "Neuer Swarm",
        goal: goal.trim(),
        project,
        createdAt: Date.now(),
        monitorEnabled: true,
        workers: [],
        board: [
          {
            id: mid(),
            at: Date.now(),
            from: "coordinator",
            mentions: ["all"],
            kind: "brief",
            text: `Swarm „${title.trim() || "Neuer Swarm"}“ gestartet.\nZiel: ${goal.trim() || "(noch offen)"}`,
          },
        ],
      };
      set((s) => {
        const swarms = [sw, ...s.swarms];
        persistSwarms(swarms);
        return { swarms, activeId: sw.id };
      });
      return sw;
    },

    selectSwarm(id) {
      set({ activeId: id });
    },

    deleteSwarm(id) {
      set((s) => {
        const swarms = s.swarms.filter((x) => x.id !== id);
        persistSwarms(swarms);
        return { swarms, activeId: s.activeId === id ? (swarms[0]?.id ?? null) : s.activeId };
      });
    },

    toggleMonitor(id) {
      updateSwarm(id, (sw) => ({ ...sw, monitorEnabled: !sw.monitorEnabled }));
    },

    async addWorker(swarmId, spec) {
      const sw = get().swarms.find((x) => x.id === swarmId);
      if (!sw) return;
      let name = normalizeWorkerName(spec.name);
      let suffix = 2;
      while (sw.workers.some((w) => w.name === name)) {
        name = normalizeWorkerName(`${spec.name}-${suffix++}`);
      }

      const now = Date.now();
      const worker: SwarmWorker = {
        name,
        role: spec.role.trim() || "Worker",
        backend: spec.backend || useStore.getState().prefs.defaultBackend,
        model: spec.model.trim(),
        thinking: spec.thinking || "medium",
        connection: spec.connection || undefined,
        brief: spec.brief.trim(),
        sessionId: null,
        cwd: sw.project,
        state: "working",
        startedAt: now,
        updatedAt: now,
      };

      updateSwarm(swarmId, (cur) => ({
        ...cur,
        workers: [...cur.workers, worker],
        board: [
          ...cur.board,
          {
            id: mid(),
            at: now,
            from: "coordinator",
            mentions: [name],
            kind: "brief",
            text: `@${name} (${worker.role} · ${worker.backend}${worker.model ? `/${worker.model}` : ""}): ${worker.brief}`,
          },
        ],
      }));

      try {
        const st = useStore.getState();
        const sessionId = await st.createSession(sw.project, worker.backend, {
          model: worker.model || undefined,
          thinking: worker.thinking || undefined,
          title: `@${name} · ${sw.title}`,
        });
        updateSwarm(swarmId, (cur) => ({
          ...cur,
          workers: cur.workers.map((w) => (w.name === name ? { ...w, sessionId, state: "working", updatedAt: Date.now() } : w)),
        }));
        const swarmContext = `[Brise · Swarm „${sw.title}“]
Du bist der Swarm-Worker @${name} (Rolle: ${worker.role}).
Gemeinsames Swarm-Ziel: ${sw.goal}
Andere Worker im Swarm: ${get().swarms.find((x) => x.id === swarmId)?.workers.map((w) => `@${w.name} (${w.role})`).join(", ") || "keine"}
Arbeite fokussiert und eigenständig an deinem Bereich, prüfe dein Ergebnis (Build/Tests) und schließe mit einem klaren, knappen Bericht für das Swarm-Board ab.${worker.connection ? `\nHinweis: Für Remote-Aufgaben steht dir der SSH-Server „${worker.connection}“ via ssh_exec zur Verfügung.` : ""}
[Ende Swarm-Kontext]`;

        void useStore
          .getState()
          .send(worker.brief, [], {
            sessionId,
            author: `Swarm · @${name}`,
            keepModel: !!worker.model,
            prefix: swarmContext,
          })
          .then(() => {
            const summary = lastAssistantText(sessionId);
            const live = useStore.getState().sessions[sessionId];
            const lastErr = [...(live?.items ?? [])].reverse().find((i) => i.type === "notice" && i.tone === "error");
            const failed = !summary && !!lastErr;
            updateSwarm(swarmId, (cur) => {
              const wasStopped = cur.workers.find((w) => w.name === name)?.state === "stopped";
              const nextState: WorkerState = wasStopped ? "stopped" : failed ? "error" : "done";
              const nextWorkers = cur.workers.map((w) =>
                w.name === name
                  ? {
                      ...w,
                      state: nextState,
                      lastSummary: summary ? summary.slice(0, 600) : lastErr?.type === "notice" ? lastErr.text : "Turn beendet.",
                      updatedAt: Date.now(),
                    }
                  : w,
              );
              const nextBoard: BoardMessage[] = [
                ...cur.board,
                ...(wasStopped
                  ? []
                  : [
                      {
                        id: mid(),
                        at: Date.now(),
                        from: name,
                        mentions: ["coordinator"],
                        kind: (failed ? "error" : "done") as BoardMessage["kind"],
                        text: summary ? (summary.length > 900 ? `${summary.slice(0, 900)} …` : summary) : lastErr?.type === "notice" ? lastErr.text : "Aufgabe abgeschlossen.",
                      },
                    ]),
              ];
              // Monitor: melden, sobald alle Worker fertig sind.
              if (cur.monitorEnabled && nextWorkers.length > 1 && nextWorkers.every((w) => w.state === "done" || w.state === "stopped")) {
                nextBoard.push({
                  id: mid(),
                  at: Date.now(),
                  from: "monitor",
                  mentions: ["all"],
                  kind: "monitor",
                  text: `Alle ${nextWorkers.length} Worker im Swarm haben ihre Runden beendet. Prüfe die Ergebnisse und führe sie bei Bedarf zusammen.`,
                });
              }
              return { ...cur, workers: nextWorkers, board: nextBoard };
            });
          })
          .catch((err) => {
            updateSwarm(swarmId, (cur) => ({
              ...cur,
              workers: cur.workers.map((w) => (w.name === name ? { ...w, state: "error", lastSummary: String(err), updatedAt: Date.now() } : w)),
              board: [
                ...cur.board,
                { id: mid(), at: Date.now(), from: name, mentions: ["coordinator"], kind: "error", text: `Fehler beim Ausführen: ${err}` },
              ],
            }));
          });
      } catch (e) {
        updateSwarm(swarmId, (cur) => ({
          ...cur,
          workers: cur.workers.map((w) => (w.name === name ? { ...w, state: "error", lastSummary: String(e), updatedAt: Date.now() } : w)),
          board: [
            ...cur.board,
            { id: mid(), at: Date.now(), from: name, mentions: ["coordinator"], kind: "error", text: `Start fehlgeschlagen: ${e}` },
          ],
        }));
      }
    },

    async spawnPreset(swarmId, preset) {
      const sw = get().swarms.find((x) => x.id === swarmId);
      if (!sw) return;
      const roles = useWorkmodels.getState().config.roles;
      await Promise.all(
        preset.workers.map((pw) => {
          const assigned = roles[pw.workRole];
          return get().addWorker(swarmId, {
            name: pw.name,
            role: pw.role,
            backend: assigned?.backend || useStore.getState().prefs.defaultBackend,
            model: assigned?.model || "",
            thinking: assigned?.thinking || "medium",
            connection: assigned?.connection,
            brief: `${pw.briefHint}\n\nSwarm-Ziel: ${sw.goal}`,
          });
        }),
      );
    },

    async postToBoard(swarmId, text, from = "user") {
      const clean = text.trim();
      if (!clean) return;
      const sw = get().swarms.find((x) => x.id === swarmId);
      if (!sw) return;
      const mentions = extractMentions(clean);
      updateSwarm(swarmId, (cur) => ({
        ...cur,
        board: [...cur.board, { id: mid(), at: Date.now(), from, mentions, kind: "chat", text: clean }],
      }));
      const targets =
        mentions.includes("all")
          ? sw.workers.filter((w) => w.sessionId)
          : sw.workers.filter((w) => w.sessionId && mentions.includes(w.name.toLowerCase()));

      for (const w of targets) {
        if (!w.sessionId) continue;
        updateSwarm(swarmId, (cur) => ({
          ...cur,
          workers: cur.workers.map((x) => (x.name === w.name ? { ...x, state: "working", updatedAt: Date.now() } : x)),
        }));
        void useStore
          .getState()
          .send(`[Swarm-Board von ${from}]: ${clean}`, [], { sessionId: w.sessionId, author: `Swarm · ${from}`, keepModel: !!w.model })
          .then(() => {
            const summary = lastAssistantText(w.sessionId!);
            updateSwarm(swarmId, (cur) => {
              const wasStopped = cur.workers.find((x) => x.name === w.name)?.state === "stopped";
              return {
                ...cur,
                workers: cur.workers.map((x) =>
                  x.name === w.name ? { ...x, state: wasStopped ? "stopped" : "done", lastSummary: summary.slice(0, 600), updatedAt: Date.now() } : x,
                ),
                board: wasStopped
                  ? cur.board
                  : [
                      ...cur.board,
                      {
                        id: mid(),
                        at: Date.now(),
                        from: w.name,
                        mentions: [from],
                        kind: "done",
                        text: summary ? (summary.length > 900 ? `${summary.slice(0, 900)} …` : summary) : "Erledigt.",
                      },
                    ],
              };
            });
          })
          .catch((err) => {
            updateSwarm(swarmId, (cur) => ({
              ...cur,
              workers: cur.workers.map((x) => (x.name === w.name ? { ...x, state: "error", lastSummary: String(err), updatedAt: Date.now() } : x)),
              board: [
                ...cur.board,
                { id: mid(), at: Date.now(), from: w.name, mentions: [from], kind: "error", text: `Fehler beim Antworten: ${err}` },
              ],
            }));
          });
      }
    },

    async stopWorker(swarmId, workerName) {
      const sw = get().swarms.find((x) => x.id === swarmId);
      const w = sw?.workers.find((x) => x.name === workerName);
      if (w?.sessionId && useStore.getState().sessions[w.sessionId]?.running) {
        await api.cancel(w.sessionId).catch(() => {});
      }
      updateSwarm(swarmId, (cur) => ({
        ...cur,
        workers: cur.workers.map((x) => (x.name === workerName ? { ...x, state: "stopped", updatedAt: Date.now() } : x)),
        board: [
          ...cur.board,
          { id: mid(), at: Date.now(), from: "coordinator", mentions: [workerName], kind: "update", text: `@${workerName} wurde gestoppt.` },
        ],
      }));
    },

    removeWorker(swarmId, workerName) {
      updateSwarm(swarmId, (cur) => ({
        ...cur,
        workers: cur.workers.filter((x) => x.name !== workerName),
      }));
    },
  };
});

/** Startet einen Swarm direkt aus dem Composer (`/swarm <Ziel>`) und öffnet die Swarm-Ansicht. */
export function launchSwarmFromPrompt(goal: string, project: string) {
  const title = goal.trim().split("\n")[0].slice(0, 42) || "Swarm";
  useSwarm.getState().createSwarm(title, goal.trim(), project);
  useStore.getState().setView("swarm");
}
