// Brise Plugin Store: Typen, Tauri-Aufrufe und Zustand-Store
// (Backend: src-tauri/src/plugins.rs).

import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { api } from "./acp";
import type { Automation } from "./automations";
import { useStore } from "./store";

export type PluginKind = "mcp" | "skill" | "theme" | "automation";

export interface PluginEnvField {
  key: string;
  label: string;
  placeholder: string;
  secret: boolean;
  optional: boolean;
}

export interface PluginAutomationTemplate {
  name: string;
  time: string;
  prompt: string;
}

export interface PluginConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  markdown?: string;
  css?: string;
  swatches?: string[];
  automation?: PluginAutomationTemplate;
  [key: string]: unknown;
}

export interface PluginView {
  id: string;
  name: string;
  kind: PluginKind | string;
  description: string;
  author: string;
  version: string;
  category: string;
  icon: string;
  installed: boolean;
  enabled: boolean;
  builtinCatalog: boolean;
  installedAt: number | null;
  sourceUrl: string | null;
  requiredEnv: PluginEnvField[];
  env: Record<string, string>;
  config: PluginConfig;
  tags: string[];
}

export interface CustomPluginInput {
  name: string;
  kind: PluginKind;
  description: string;
  command?: string;
  args?: string[];
  skillMarkdown?: string;
  css?: string;
}

export const pluginsApi = {
  catalog: () => invoke<PluginView[]>("plugins_catalog"),
  install: (id: string, env?: Record<string, string>) =>
    invoke<PluginView>("plugin_install", { id, env: env ?? null }),
  installCustom: (input: CustomPluginInput) =>
    invoke<PluginView>("plugin_install_custom", {
      name: input.name,
      kind: input.kind,
      description: input.description,
      command: input.command ?? null,
      args: input.args ?? null,
      skillMarkdown: input.skillMarkdown ?? null,
      css: input.css ?? null,
    }),
  toggle: (id: string, enabled: boolean) =>
    invoke<PluginView>("plugin_toggle", { id, enabled }),
  uninstall: (id: string) =>
    invoke<void>("plugin_uninstall", { id }),
};

interface PluginsState {
  list: PluginView[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
  refresh(): Promise<void>;
}

export const usePlugins = create<PluginsState>((set) => ({
  list: [],
  loaded: false,
  loading: false,
  error: null,
  async refresh() {
    set({ loading: true, error: null });
    try {
      const list = await pluginsApi.catalog();
      set({ list, loaded: true, loading: false, error: null });
    } catch (e) {
      set({ loading: false, loaded: true, error: String(e) });
    }
  },
}));

/** Lädt custom.css direkt neu, damit Theme-Plugins ohne Verzögerung wirken. */
export async function applyPluginThemeLive(): Promise<void> {
  const custom = await api.readCustomization();
  useStore.getState().applyCustomization({
    ...custom,
    settings: { ...custom.settings, overrides: undefined },
  });
}

/** Übernimmt eine Automations-Vorlage aus einem Plugin in `prefs.automations`. */
export function upsertPluginAutomation(plugin: PluginView): boolean {
  const tpl = plugin.config?.automation;
  if (!tpl || !tpl.name || !tpl.prompt) return false;
  const st = useStore.getState();
  const project = st.activeProject ?? st.projects[0] ?? "";
  if (!project) return false;
  const autoId = `plugin:${plugin.id}`;
  const list = st.prefs.automations;
  const exists = list.some((a) => a.id === autoId);
  const next: Automation[] = exists
    ? list.map((a) =>
        a.id === autoId
          ? { ...a, name: tpl.name, prompt: tpl.prompt, time: tpl.time || a.time, project, enabled: plugin.enabled }
          : a,
      )
    : [
        ...list,
        {
          id: autoId,
          name: tpl.name,
          prompt: tpl.prompt,
          time: tpl.time || "08:30",
          project,
          enabled: true,
        },
      ];
  st.setPrefs({ automations: next });
  return true;
}

/** Schaltet die zugehörige Automation eines Plugins um. */
export function togglePluginAutomation(pluginId: string, enabled: boolean): void {
  const st = useStore.getState();
  const autoId = `plugin:${pluginId}`;
  if (!st.prefs.automations.some((a) => a.id === autoId)) return;
  st.setPrefs({
    automations: st.prefs.automations.map((a) => (a.id === autoId ? { ...a, enabled } : a)),
  });
}

/** Entfernt die zugehörige Automation eines deinstallierten Plugins. */
export function removePluginAutomation(pluginId: string): void {
  const st = useStore.getState();
  const autoId = `plugin:${pluginId}`;
  if (!st.prefs.automations.some((a) => a.id === autoId)) return;
  st.setPrefs({
    automations: st.prefs.automations.filter((a) => a.id !== autoId),
  });
}
