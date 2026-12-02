// Autonome Goals 2.0: Der Agent arbeitet selbstständig über mehrere Runden
// an einem Ziel, prüft sich vor Abschluss selbst (Tests/Build) und lässt sich
// jederzeit pausieren oder stoppen – fest gebunden an die richtige Session.

import { create } from "zustand";
import { useStore } from "./store";

const DONE = "ZIEL_ERREICHT";
const DEFAULT_MAX_ROUNDS = 15;

export interface ActiveGoal {
  sessionId: string;
  goal: string;
  round: number;
  maxRounds: number;
  status: "running" | "paused" | "verifying" | "done" | "stopped";
  autoVerify: boolean;
  verified: boolean;
  startedAt: number;
}

interface GoalControl {
  stopped: boolean;
  paused: boolean;
  resume?: () => void;
}

const controls = new Map<string, GoalControl>();

interface GoalsState {
  active: Record<string, ActiveGoal>;
  pause(sessionId: string): void;
  resume(sessionId: string): void;
  stop(sessionId: string): void;
  dismiss(sessionId: string): void;
}

export const useGoals = create<GoalsState>((set) => ({
  active: {},
  pause(sessionId) {
    const c = controls.get(sessionId);
    if (c) c.paused = true;
    set((s) => (s.active[sessionId] ? { active: { ...s.active, [sessionId]: { ...s.active[sessionId], status: "paused" } } } : {}));
  },
  resume(sessionId) {
    const c = controls.get(sessionId);
    if (c) {
      c.paused = false;
      c.resume?.();
      c.resume = undefined;
    }
    set((s) => (s.active[sessionId] ? { active: { ...s.active, [sessionId]: { ...s.active[sessionId], status: "running" } } } : {}));
  },
  stop(sessionId) {
    const c = controls.get(sessionId);
    if (c) {
      c.stopped = true;
      c.paused = false;
      c.resume?.();
      c.resume = undefined;
    }
    set((s) => (s.active[sessionId] ? { active: { ...s.active, [sessionId]: { ...s.active[sessionId], status: "stopped" } } } : {}));
    const live = useStore.getState().sessions[sessionId];
    if (live?.running) void useStore.getState().cancel();
  },
  dismiss(sessionId) {
    set((s) => {
      const next = { ...s.active };
      delete next[sessionId];
      return { active: next };
    });
  },
}));

const lastTurn = (sessionId: string) => {
  const items = useStore.getState().sessions[sessionId]?.items ?? [];
  const turn = [...items].reverse().find((i) => i.type === "turn");
  const answer = [...items].reverse().find((i) => i.type === "assistant");
  const prompt = items.map((i) => i.type).lastIndexOf("user");
  const worked = prompt >= 0 && items.slice(prompt).some((i) => i.type === "tool");
  return {
    stop: turn?.type === "turn" ? turn.stopReason : "",
    text: answer?.type === "assistant" ? answer.text : "",
    worked,
  };
};

async function waitWhilePaused(ctrl: GoalControl) {
  if (!ctrl.paused || ctrl.stopped) return;
  await new Promise<void>((resolve) => {
    ctrl.resume = resolve;
  });
}

export interface GoalOptions {
  maxRounds?: number;
  autoVerify?: boolean;
  /** Wenn bereits eine Ziel-Session bekannt ist (z. B. aus Automationen). */
  sessionId?: string;
}

export async function runGoal(
  rawGoal: string,
  send: (text: string, prefix: string, sessionId?: string, isFirstRound?: boolean) => Promise<string | null | void>,
  opts: GoalOptions = {},
) {
  // Optionales Flag `/goal --max=20 ...` auswerten.
  const maxMatch = /^--max=(\d+)\s+([\s\S]+)/.exec(rawGoal.trim());
  const prefs = useStore.getState().prefs;
  const goal = maxMatch ? maxMatch[2].trim() : rawGoal.trim();
  const maxRounds = Math.max(2, Math.min(40, maxMatch ? Number(maxMatch[1]) : (opts.maxRounds ?? prefs.goalMaxRounds ?? DEFAULT_MAX_ROUNDS)));
  const autoVerify = opts.autoVerify ?? prefs.goalAutoVerify ?? true;

  const rule = `Arbeite vollautonom am Ziel, ohne unnötige Rückfragen. Zerlege komplexe Arbeit mit dem todo-Werkzeug, teste deine Änderungen selbst (Build, Tests, Linter) und behebe gefundene Fehler sofort. Prüfe am Ende jeder Runde ehrlich, ob das Ziel komplett erreicht ist. Nur wenn es wirklich erreicht und verifiziert ist, schreibe als allerletzte Zeile ${DONE}.`;

  const returnedId = await send(goal, rule, opts.sessionId, true);
  const sessionId = returnedId || opts.sessionId || useStore.getState().activeSessionId;
  if (!sessionId) return;

  const ctrl: GoalControl = { stopped: false, paused: false };
  controls.set(sessionId, ctrl);

  const base: ActiveGoal = {
    sessionId,
    goal,
    round: 1,
    maxRounds,
    status: "running",
    autoVerify,
    verified: false,
    startedAt: Date.now(),
  };

  const setGoal = (patch: Partial<ActiveGoal>) =>
    useGoals.setState((s) => ({
      active: {
        ...s.active,
        [sessionId]: {
          ...(s.active[sessionId] ?? base),
          ...patch,
        },
      },
    }));

  setGoal({ round: 1, status: "running" });

  let verified = false;
  try {
    for (let round = 2; round <= maxRounds; round++) {
      if (ctrl.stopped) break;
      await waitWhilePaused(ctrl);
      if (ctrl.stopped) break;

      const { stop, text, worked } = lastTurn(sessionId);
      // Abgebrochen oder reine Frage ohne Werkzeuge -> nicht weiter schleifen.
      if (stop !== "end_turn" || !worked) {
        setGoal({ status: stop === "cancelled" ? "stopped" : "done" });
        return;
      }

      if (text.includes(DONE)) {
        if (autoVerify && !verified) {
          verified = true;
          setGoal({ round, status: "verifying", verified: true });
          const verifyPrompt = `Abschlussprüfung (Runde ${round}/${maxRounds}): Prüfe dein Ergebnis für „${goal}“ jetzt kritisch – lass Tests, Build oder relevante Checks laufen, suche nach übersehenen Randfällen oder Bugs. Falls etwas fehlt, behebe es direkt. Wenn alles grün und verifiziert ist, bestätige kurz und schließe mit ${DONE}.`;
          await send(verifyPrompt, rule, sessionId, false);
          continue;
        }
        setGoal({ status: "done" });
        return;
      }

      setGoal({ round, status: "running" });
      await send(`Weiter autonom am Ziel (Runde ${round} von ${maxRounds}): ${goal}`, rule, sessionId, false);
    }
    if (!ctrl.stopped) {
      setGoal({ status: "done" });
    }
  } finally {
    controls.delete(sessionId);
  }
}
