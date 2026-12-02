// Automationen 2.0: Zeitgesteuerte oder wiederkehrende autonome Aufträge
// (täglich, stündlich, Intervall oder manuell – optional als volle Goal-Schleife).

import { runGoal } from "./goals";
import { useStore } from "./store";

export type ScheduleKind = "daily" | "interval" | "manual";

export type Automation = {
  id: string;
  name: string;
  prompt: string;
  project: string;
  /** Uhrzeit "HH:MM" für schedule === "daily". */
  time: string;
  /** Zeitplan: täglich, Intervall oder nur manuell. */
  schedule?: ScheduleKind;
  /** Minuten zwischen Läufen bei schedule === "interval". */
  intervalMinutes?: number;
  /** Agent-Backend (leer = Standard-Backend). */
  backend?: string;
  /** Als autonome Multi-Runden-Goal-Schleife ausführen. */
  autonomous?: boolean;
  /** Letzter Tag "YYYY-MM-DD" (Rückwärtskompatibilität). */
  lastRun?: string;
  /** Zeitstempel des letzten Laufs in ms. */
  lastRunAt?: number;
  lastStatus?: "running" | "ok" | "error";
  lastSessionId?: string;
  enabled: boolean;
};

const today = () => new Date().toLocaleDateString("sv");
const nowHm = () => new Date().toTimeString().slice(0, 5);

/** Verhindert doppelte gleichzeitige Ausführung derselben Automation. */
const inFlight = new Set<string>();

function updateAutomation(id: string, patch: Partial<Automation>) {
  const st = useStore.getState();
  st.setPrefs({
    automations: st.prefs.automations.map((x) => (x.id === id ? { ...x, ...patch } : x)),
  });
}

export async function runAutomation(a: Automation) {
  if (inFlight.has(a.id)) return;
  const st = useStore.getState();
  if (st.phase !== "ready") return;
  if (!a.project) {
    st.set({ error: `Automation „${a.name}“: Kein Projekt hinterlegt.` });
    return;
  }
  inFlight.add(a.id);
  updateAutomation(a.id, { lastStatus: "running" });
  try {
    const backend = a.backend || st.prefs.defaultBackend;
    const id = await st.createSession(a.project, backend, { title: `⚡ ${a.name}` });
    // Erst nach erfolgreichem Session-Start als gelaufen markieren.
    updateAutomation(a.id, { lastRun: today(), lastRunAt: Date.now(), lastSessionId: id });
    if (a.autonomous) {
      await runGoal(
        a.prompt,
        (text, rule, sid) => useStore.getState().send(text, [], { sessionId: sid ?? id, prefix: rule }),
        { sessionId: id },
      );
    } else {
      await useStore.getState().send(a.prompt, [], { sessionId: id });
    }
    updateAutomation(a.id, { lastStatus: "ok" });
  } catch (e) {
    updateAutomation(a.id, { lastStatus: "error" });
    useStore.getState().set({ error: `Automation „${a.name}“: ${e}` });
  } finally {
    inFlight.delete(a.id);
  }
}

function isDue(a: Automation): boolean {
  if (!a.enabled || inFlight.has(a.id)) return false;
  const kind: ScheduleKind = a.schedule ?? "daily";
  if (kind === "manual") return false;
  if (kind === "interval") {
    const mins = Math.max(5, a.intervalMinutes ?? 60);
    return !a.lastRunAt || Date.now() - a.lastRunAt >= mins * 60_000;
  }
  return a.lastRun !== today() && a.time <= nowHm();
}

export function initAutomations() {
  const check = () => {
    // Erst ausführen, wenn Brise verbunden und bereit ist (verhindert Fehlstarts beim Boot).
    if (useStore.getState().phase !== "ready") return;
    for (const a of useStore.getState().prefs.automations) {
      if (isDue(a)) void runAutomation(a);
    }
  };
  const t = window.setInterval(check, 30_000);
  // Auch sofort prüfen, sobald Brise in „ready“ wechselt.
  const unsub = useStore.subscribe((st, prev) => {
    if (st.phase === "ready" && prev.phase !== "ready") check();
  });
  check();
  return () => {
    window.clearInterval(t);
    unsub();
  };
}
