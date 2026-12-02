// Orchestrator & Arbeitsmodelle (inspiriert von Antigravity):
// Differenzierte Rollen-Zuweisung für Planung, Umsetzung, Routine, Review,
// Recherche und Design/3D – jeweils mit eigenem Backend, Modell, Denkstufe
// und optionalem SSH-Worker-Server.

import { create } from "zustand";
import { load, save } from "./persist";
import { useStore } from "./store";

export type WorkRole = "orchestrator" | "coder" | "quick" | "reviewer" | "researcher" | "creative";

export type EffortLevel = "off" | "low" | "medium" | "high" | "max";

export interface RoleAssignment {
  role: WorkRole;
  backend: string;
  model: string;
  thinking: EffortLevel;
  /** Optional: SSH-Server-ID (connections.rs), leer = lokal. */
  connection?: string;
  enabled: boolean;
}

export interface WorkmodelsConfig {
  /** Orchestrator-Modus für neue Sessions standardmäßig anbieten / aktivieren. */
  enabled: boolean;
  /** Aktives Profil (für die Anzeige). */
  preset: "balanced" | "frontier" | "economy" | "zdr" | "custom";
  /** Automatisch delegieren, ohne pro Teilaufgabe auf „Neue Session“ zu warten. */
  autoDelegate: boolean;
  /** Nach der Umsetzung automatisch den Reviewer prüfen lassen. */
  autoReview: boolean;
  roles: Record<WorkRole, RoleAssignment>;
}

export interface RoleMeta {
  role: WorkRole;
  title: string;
  short: string;
  description: string;
  tier: number;
}

export const ROLE_LIST: RoleMeta[] = [
  {
    role: "orchestrator",
    title: "Orchestrator",
    short: "Planung",
    description: "Plant die Architektur, zerlegt Aufgaben in Arbeitspakete, delegiert an Arbeitsmodelle und führt Ergebnisse zusammen.",
    tier: 3,
  },
  {
    role: "coder",
    title: "Arbeitsmodell · Code",
    short: "Code",
    description: "Hauptmodell für Feature-Entwicklung, Bugfixes, Refactorings und Tests.",
    tier: 2,
  },
  {
    role: "quick",
    title: "Arbeitsmodell · Schnell",
    short: "Schnell",
    description: "Sehr schnelles oder lokales Modell für Routine, Formatierung, einfache Änderungen und kleine Hilfsaufgaben.",
    tier: 1,
  },
  {
    role: "reviewer",
    title: "Reviewer & Bug-Jäger",
    short: "Review",
    description: "Unabhängige Zweitmeinung für Code-Reviews, Fehlerjagd, Randfälle und Abnahme vor dem Merge.",
    tier: 3,
  },
  {
    role: "researcher",
    title: "Recherche & Analyse",
    short: "Analyse",
    description: "Liest große Codebasen, Dokumentation und Webquellen, erstellt strukturierte Zusammenfassungen.",
    tier: 2,
  },
  {
    role: "creative",
    title: "Design & 3D",
    short: "Design",
    description: "Spezialisiert auf UI-Entwürfe im Design-Modus, CSS/Layouts und 3D-Modelle.",
    tier: 2,
  },
];

export const PRESETS: Record<Exclude<WorkmodelsConfig["preset"], "custom">, { label: string; description: string; roles: Record<WorkRole, RoleAssignment> }> = {
  balanced: {
    label: "Ausgewogen",
    description: "Starker Orchestrator & Reviewer, schnelles Arbeitsmodell für Code & Routine.",
    roles: {
      orchestrator: { role: "orchestrator", backend: "vibe", model: "mistral-large-4", thinking: "high", enabled: true },
      coder: { role: "coder", backend: "vibe", model: "mistral-medium-3.5", thinking: "medium", enabled: true },
      quick: { role: "quick", backend: "vibe", model: "deepseek-v4-1-flash-1017", thinking: "low", enabled: true },
      reviewer: { role: "reviewer", backend: "vibe", model: "mistral-large-4", thinking: "high", enabled: true },
      researcher: { role: "researcher", backend: "vibe", model: "zai-glm-5-3-flash", thinking: "medium", enabled: true },
      creative: { role: "creative", backend: "vibe", model: "mistral-large-4", thinking: "medium", enabled: true },
    },
  },
  frontier: {
    label: "Maximum Power",
    description: "Höchste Qualität und Denktiefe in allen Rollen (z. B. Claude + Mistral Large).",
    roles: {
      orchestrator: { role: "orchestrator", backend: "claude", model: "opus", thinking: "max", enabled: true },
      coder: { role: "coder", backend: "claude", model: "sonnet", thinking: "high", enabled: true },
      quick: { role: "quick", backend: "vibe", model: "mistral-medium-3.5", thinking: "medium", enabled: true },
      reviewer: { role: "reviewer", backend: "codex", model: "", thinking: "high", enabled: true },
      researcher: { role: "researcher", backend: "vibe", model: "mistral-large-4", thinking: "high", enabled: true },
      creative: { role: "creative", backend: "claude", model: "sonnet", thinking: "high", enabled: true },
    },
  },
  economy: {
    label: "Sparsam / Lokal",
    description: "Günstige Flash-Modelle als Arbeitsmodelle, starkes Modell nur für Planung & Review.",
    roles: {
      orchestrator: { role: "orchestrator", backend: "vibe", model: "mistral-medium-3.5", thinking: "high", enabled: true },
      coder: { role: "coder", backend: "vibe", model: "deepseek-v4-1-flash-1017", thinking: "medium", enabled: true },
      quick: { role: "quick", backend: "vibe", model: "deepseek-v4-1-flash-1017", thinking: "off", enabled: true },
      reviewer: { role: "reviewer", backend: "vibe", model: "mistral-large-4", thinking: "medium", enabled: true },
      researcher: { role: "researcher", backend: "vibe", model: "deepseek-v4-1-flash-1017", thinking: "low", enabled: true },
      creative: { role: "creative", backend: "vibe", model: "mistral-medium-3.5", thinking: "low", enabled: true },
    },
  },
  zdr: {
    label: "Zero Data Retention",
    description: "Nur Cortecs ZDR oder lokale Modelle – keine Datenspeicherung bei Anbietern.",
    roles: {
      orchestrator: { role: "orchestrator", backend: "vibe", model: "cortecs-glm-5-3", thinking: "high", enabled: true },
      coder: { role: "coder", backend: "vibe", model: "cortecs-kimi-k2-7-code", thinking: "medium", enabled: true },
      quick: { role: "quick", backend: "vibe", model: "cortecs-mistral-medium-3-5", thinking: "low", enabled: true },
      reviewer: { role: "reviewer", backend: "vibe", model: "cortecs-glm-5-3", thinking: "high", enabled: true },
      researcher: { role: "researcher", backend: "vibe", model: "cortecs-qwen-3-8-27b", thinking: "medium", enabled: true },
      creative: { role: "creative", backend: "vibe", model: "cortecs-glm-5-3", thinking: "medium", enabled: true },
    },
  },
};

const DEFAULT_CONFIG: WorkmodelsConfig = {
  enabled: true,
  preset: "balanced",
  autoDelegate: false,
  autoReview: true,
  roles: PRESETS.balanced.roles,
};

function loadConfig(): WorkmodelsConfig {
  const raw = load<Partial<WorkmodelsConfig>>("workmodels", {});
  return {
    ...DEFAULT_CONFIG,
    ...raw,
    roles: {
      ...DEFAULT_CONFIG.roles,
      ...(raw.roles ?? {}),
    },
  };
}

interface WorkmodelsState {
  config: WorkmodelsConfig;
  /** Ist der Orchestrator-Modus für die aktuelle Session / den Entwurf eingeschaltet? */
  sessionMode: Record<string, boolean>;
  draftMode: boolean;
  setConfig(patch: Partial<WorkmodelsConfig>): void;
  setRole(role: WorkRole, patch: Partial<RoleAssignment>): void;
  applyPreset(preset: Exclude<WorkmodelsConfig["preset"], "custom">): void;
  toggleSessionMode(sessionId?: string): void;
  isActive(sessionId?: string): boolean;
}

/** Synchronisiert die Rollen-Zuweisungen in Brises Orchestra-Pool (Kurator + Arbeiter). */
export function syncWorkmodelsToOrchestra(cfg: WorkmodelsConfig) {
  const st = useStore.getState();
  const orch = cfg.roles.orchestrator;
  const workerRoles: { role: WorkRole; tier: number }[] = [
    { role: "quick", tier: 1 },
    { role: "coder", tier: 2 },
    { role: "researcher", tier: 2 },
    { role: "creative", tier: 2 },
    { role: "reviewer", tier: 3 },
  ];
  const workers: { backend: string; model: string; tier: number; connection?: string }[] = [];
  for (const { role, tier } of workerRoles) {
    const r = cfg.roles[role];
    if (!r?.enabled || !r.model.trim()) continue;
    if (!workers.some((w) => w.backend === r.backend && w.model === r.model && w.tier === tier)) {
      workers.push({ backend: r.backend, model: r.model, tier, connection: r.connection || undefined });
    }
  }
  st.setPrefs({
    orchestra: {
      ...st.prefs.orchestra,
      enabled: cfg.enabled || st.prefs.orchestra.enabled,
      confirmStart: !cfg.autoDelegate,
      curatorBackend: orch.backend || st.prefs.orchestra.curatorBackend,
      curatorModel: orch.model || st.prefs.orchestra.curatorModel,
      workers: workers.length ? workers : st.prefs.orchestra.workers,
    },
  });
}

export const useWorkmodels = create<WorkmodelsState>((set, get) => ({
  config: loadConfig(),
  sessionMode: {},
  draftMode: false,
  setConfig(patch) {
    const next = { ...get().config, ...patch };
    save("workmodels", next);
    set({ config: next });
    syncWorkmodelsToOrchestra(next);
  },
  setRole(role, patch) {
    const cur = get().config;
    const next: WorkmodelsConfig = {
      ...cur,
      preset: "custom",
      roles: {
        ...cur.roles,
        [role]: { ...cur.roles[role], ...patch, role },
      },
    };
    save("workmodels", next);
    set({ config: next });
    syncWorkmodelsToOrchestra(next);
  },
  applyPreset(preset) {
    const next: WorkmodelsConfig = {
      ...get().config,
      preset,
      roles: structuredClone(PRESETS[preset].roles),
    };
    save("workmodels", next);
    set({ config: next });
    syncWorkmodelsToOrchestra(next);
  },
  toggleSessionMode(sessionId) {
    if (!sessionId) {
      set((s) => ({ draftMode: !s.draftMode }));
      return;
    }
    set((s) => ({ sessionMode: { ...s.sessionMode, [sessionId]: !s.sessionMode[sessionId] } }));
  },
  isActive(sessionId) {
    if (!sessionId) return get().draftMode;
    return !!get().sessionMode[sessionId];
  },
}));

/**
 * Erzeugt die strukturierte Routing-Anweisung für eine Orchestrator-Session:
 * nennt dem Orchestrator alle differenzierten Arbeitsmodelle samt Rolle,
 * Backend, Denkstufe und optionalem SSH-Worker-Server.
 */
export function buildOrchestratorBrief(cfg: WorkmodelsConfig = useWorkmodels.getState().config): string {
  const lines = ROLE_LIST.filter((m) => m.role !== "orchestrator" && cfg.roles[m.role]?.enabled).map((m) => {
    const r = cfg.roles[m.role];
    const target = r.connection ? `, SSH-Server: ${r.connection}` : ", lokal";
    const model = r.model || "Standardmodell";
    return `- ${m.title} (${m.short}): backend="${r.backend}", model="${model}", thinking="${r.thinking}"${target} — ${m.description}`;
  });
  const reviewRule = cfg.autoReview
    ? "Lass größere Änderungen vor dem Abschluss bzw. Merge vom Reviewer-Arbeitsmodell gegenprüfen (oder per council_review)."
    : "Prüfe Ergebnisse selbst mit Tests und Diffs.";
  return `[Brise · Orchestrator & Arbeitsmodelle]
Du arbeitest im Orchestrator-Modus. Plane die Aufgabe zuerst sauber, zerlege komplexe Arbeit in klare Teilaufgaben und delegiere sie über start_session an die passenden Arbeitsmodelle:
${lines.join("\n")}
Regeln:
1. Wähle je Teilaufgabe bewusst die passende Rolle (Schnell für Routine, Code für Umsetzung, Analyse für Recherche, Design für UI/3D, Review für Prüfung) und nenne die Rolle kurz in reason.
2. Wenn ein SSH-Server zugewiesen oder sinnvoll ist (z. B. GPU/Remote-Build), nutze list_connections und ssh_exec.
3. ${reviewRule}
4. Beende nach dem Starten von Untersessions deinen Turn (nicht mit wait blockieren) – Brise meldet jedes Ergebnis automatisch zurück.
[Ende Orchestrator]`;
}

/** Startet eine neue Orchestrator-Session mit dem konfigurierten Orchestrator-Modell. */
export async function startOrchestratorSession(project: string) {
  const cfg = useWorkmodels.getState().config;
  syncWorkmodelsToOrchestra(cfg);
  const orch = cfg.roles.orchestrator;
  const st = useStore.getState();
  try {
    const id = await st.createSession(project, orch.backend || st.prefs.defaultBackend, {
      model: orch.model || undefined,
      thinking: orch.thinking,
      title: "Orchestrator",
    });
    useWorkmodels.setState((w) => ({ sessionMode: { ...w.sessionMode, [id]: true } }));
    const activeRoles = ROLE_LIST.filter((m) => m.role !== "orchestrator" && cfg.roles[m.role]?.enabled)
      .map((m) => `${m.short}: ${cfg.roles[m.role].model || cfg.roles[m.role].backend}`)
      .join(" · ");
    useStore.setState((x) => ({
      activeProject: project,
      view: "chat" as const,
      sessions: {
        ...x.sessions,
        [id]: {
          ...x.sessions[id],
          items: [
            ...x.sessions[id].items,
            {
              type: "notice" as const,
              id: `orchestrator-${id}`,
              tone: "info" as const,
              text: `Orchestrator-Session (${orch.backend}/${orch.model || "Standard"} · ${orch.thinking}). Arbeitsmodelle: ${activeRoles}.`,
            },
          ],
        },
      },
    }));
    useStore.getState().openTab(id);
  } catch (e) {
    useStore.setState({ error: `Orchestrator-Session konnte nicht starten: ${e}` });
  }
}
