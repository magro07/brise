// Hilfen rund um Agent-Backends für die Oberfläche: Kurznamen, Farben und
// Capabilities. Was ein Backend nicht kann, blenden die Komponenten aus.

import { create } from "zustand";
import type { BackendCaps } from "./acp";
import { draftBackendOf, useStore, type Session } from "./store";

export const BACKEND_SHORT: Record<string, string> = { brise: "Brise", vibe: "Vibe", claude: "Claude", codex: "Codex", gemini: "Gemini" };

/** Kurzname des Backends für Fließtext, ohne bekanntes Backend neutral „Der Agent“. */
export const agentName = (backend: string | undefined) => (backend && BACKEND_SHORT[backend]) || "Der Agent";

/** Farbton je Backend für Badges (Tailwind-Klassen mit Design-Tokens). */
export const BACKEND_TONE: Record<string, string> = {
  brise: "bg-accent-soft text-accent",
  vibe: "bg-[color-mix(in_srgb,#f59e0b_16%,var(--bg))] text-[#d97706]",
  claude: "bg-[color-mix(in_srgb,#d97757_16%,var(--bg))] text-[#c4643f]",
  codex: "bg-hover text-fg-2",
  gemini: "bg-[color-mix(in_srgb,#4f7cf0_16%,var(--bg))] text-[#3d68d8]",
};

const NO_CAPS: BackendCaps = { vibeExtensions: false, voice: false, settingsSchema: false, skills: false, models: false, autoModel: false };
const BRISE_CAPS: BackendCaps = { vibeExtensions: false, voice: false, settingsSchema: false, skills: true, models: false, autoModel: false };
const VIBE_CAPS: BackendCaps = { vibeExtensions: true, voice: true, settingsSchema: true, skills: true, models: true, autoModel: true };

/** Capabilities eines Backends (aus der Verbindung, sonst aus der Liste). */
export function useCaps(backend: string | undefined): BackendCaps {
  return useStore((s) => {
    const id = backend ?? draftBackendOf(s);
    return s.agents[id]?.caps ?? s.backends.find((b) => b.id === id)?.caps ?? (id === "vibe" ? VIBE_CAPS : id === "brise" ? BRISE_CAPS : NO_CAPS);
  });
}

/** Backend der Session bzw. – ohne Session – das gewählte für die nächste. */
export function useSessionBackend(session?: Session): string {
  return useStore((s) => session?.backend ?? draftBackendOf(s));
}

/** Sprache (Voxtral) läuft über Vibe – auch für Sessions anderer Backends. */
export function useVoiceAvailable(): boolean {
  return useStore((s) => !!s.agents.vibe?.caps.voice && !!s.agents.vibe?.auth?.authenticated);
}

/** Badges lohnen sich erst, wenn mehr als ein Backend im Spiel ist. */
export function useMultiBackend(): boolean {
  return useStore((s) => {
    const used = new Set<string>([s.prefs.defaultBackend, ...Object.keys(s.agents), ...Object.values(s.sessions).map((x) => x.backend)]);
    return used.size > 1;
  });
}

export interface TerminalLaunch {
  command?: string;
  args?: string[];
  title?: string;
}

/** Befehl, den das eingebaute Terminal in einem neuen Tab ausführen soll (z. B. Anmeldung oder SSH). */
export const useTerminalRequest = create<{
  seq: number;
  command: string | null;
  launch: TerminalLaunch | null;
  run(command: string): void;
  openExec(args: string[], title?: string): void;
  take(): TerminalLaunch | null;
}>((set, get) => ({
  seq: 0,
  command: null,
  launch: null,
  run: (command) => set((s) => ({ seq: s.seq + 1, command, launch: { command, title: "Anmeldung" } })),
  openExec: (args, title) => {
    useStore.setState({ terminalOpen: true, view: "chat" });
    set((s) => ({ seq: s.seq + 1, command: null, launch: { args, title: title ?? args[0] } }));
  },
  // Genau einmal ausführen: Ein neu aufgebautes Terminal (Projekt-, Ansichts- oder
  // Bereichswechsel) darf eine alte Anmeldung nicht erneut starten.
  take: () => {
    const { launch } = get();
    if (launch) set({ command: null, launch: null });
    return launch;
  },
}));
