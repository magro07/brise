// Fenster- und Arbeitsbereich-Verwaltung: Layout-Vorlagen (Fokus/Zen, Codex,
// Code + Browser, IDE, Split), eigene gespeicherte Layouts und native
// Tauri-Fensteraktionen (Neues Fenster, Immer im Vordergrund, Vollbild).

import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { load, save } from "./persist";
import { useStore, type PanelTab } from "./store";

export interface WindowInfo {
  label: string;
  alwaysOnTop: boolean;
  fullscreen: boolean;
  maximized: boolean;
  count: number;
}

export interface WorkspaceLayout {
  id: string;
  name: string;
  description: string;
  sidebarOpen: boolean;
  panel: PanelTab | null;
  terminalOpen: boolean;
  panes: number;
  builtin?: boolean;
}

export const BUILTIN_LAYOUTS: WorkspaceLayout[] = [
  {
    id: "codex",
    name: "Codex Standard",
    description: "Seitenleiste, Chat und Änderungen rechts",
    sidebarOpen: true,
    panel: "changes",
    terminalOpen: false,
    panes: 1,
    builtin: true,
  },
  {
    id: "focus",
    name: "Fokus (Zen)",
    description: "Nur der Chat ohne Seitenleiste und Panels",
    sidebarOpen: false,
    panel: null,
    terminalOpen: false,
    panes: 1,
    builtin: true,
  },
  {
    id: "browser",
    name: "Code & Browser",
    description: "Chat links und eingebauter Live-Browser rechts",
    sidebarOpen: false,
    panel: "preview",
    terminalOpen: false,
    panes: 1,
    builtin: true,
  },
  {
    id: "ide",
    name: "IDE Vollansicht",
    description: "Seitenleiste, Chat, Datei-Editor und Terminal unten",
    sidebarOpen: true,
    panel: "files",
    terminalOpen: true,
    panes: 1,
    builtin: true,
  },
  {
    id: "git-review",
    name: "Git & ToDos",
    description: "Seitenleiste, Chat und natives Git-Panel",
    sidebarOpen: true,
    panel: "git",
    terminalOpen: false,
    panes: 1,
    builtin: true,
  },
  {
    id: "split",
    name: "Multi-Pane (Split)",
    description: "Zwei Sessions nebeneinander ohne Ablenkung",
    sidebarOpen: false,
    panel: null,
    terminalOpen: false,
    panes: 2,
    builtin: true,
  },
];

export const windowsApi = {
  info: () => invoke<WindowInfo>("window_info"),
  newWindow: (title?: string) => invoke<string>("window_new", { title: title ?? null }),
  setAlwaysOnTop: (enabled: boolean) => invoke<boolean>("window_set_always_on_top", { enabled }),
  toggleFullscreen: () => invoke<boolean>("window_toggle_fullscreen"),
  toggleMaximize: () => invoke<boolean>("window_toggle_maximize"),
  center: () => invoke<void>("window_center"),
};

interface WindowsState {
  info: WindowInfo | null;
  customLayouts: WorkspaceLayout[];
  activeLayoutId: string | null;
  /** Relative Breiten der Split-Bereiche (leer = gleichmäßig). */
  paneWeights: number[];
  refreshInfo(): Promise<void>;
  applyLayout(layout: WorkspaceLayout): void;
  saveCurrentLayout(name: string): void;
  deleteLayout(id: string): void;
  setPaneWeights(weights: number[]): void;
  equalizePanes(): void;
}

export const useWindows = create<WindowsState>((set, get) => ({
  info: null,
  customLayouts: load<WorkspaceLayout[]>("customLayouts", []),
  activeLayoutId: null,
  paneWeights: [],
  async refreshInfo() {
    const info = await windowsApi.info().catch(() => null);
    if (info) set({ info });
  },
  applyLayout(layout) {
    const st = useStore.getState();
    let panes = [...st.panes];
    while (panes.length < layout.panes && panes.length < 3) {
      panes.push({ tabs: [], active: null });
    }
    if (layout.panes === 1 && panes.length > 1) {
      const mergedTabs = [...new Set(panes.flatMap((p) => p.tabs))];
      panes = [{ tabs: mergedTabs, active: st.activeSessionId ?? mergedTabs[0] ?? null }];
    }
    useStore.setState({
      view: "chat",
      sidebarOpen: layout.sidebarOpen,
      panel: layout.panel,
      terminalOpen: layout.terminalOpen,
      panes,
      focusedPane: Math.min(st.focusedPane, panes.length - 1),
    });
    set({ activeLayoutId: layout.id, paneWeights: [] });
  },
  saveCurrentLayout(name) {
    const clean = name.trim();
    if (!clean) return;
    const st = useStore.getState();
    const layout: WorkspaceLayout = {
      id: `custom-${Date.now()}`,
      name: clean,
      description: `${st.sidebarOpen ? "Sidebar" : "ohne Sidebar"} · ${st.panel ?? "kein Panel"}${st.terminalOpen ? " · Terminal" : ""}`,
      sidebarOpen: st.sidebarOpen,
      panel: st.panel,
      terminalOpen: st.terminalOpen,
      panes: st.panes.length,
    };
    const next = [...get().customLayouts, layout];
    save("customLayouts", next);
    set({ customLayouts: next, activeLayoutId: layout.id });
  },
  deleteLayout(id) {
    const next = get().customLayouts.filter((l) => l.id !== id);
    save("customLayouts", next);
    set({ customLayouts: next });
  },
  setPaneWeights(weights) {
    set({ paneWeights: weights });
  },
  equalizePanes() {
    set({ paneWeights: [] });
  },
}));
