// Native SSH-Verbindungen, Port-Tunnel und lokale Modell-/Studio-Dienste
// (Backend: src-tauri/src/connections.rs).

import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { useTerminalRequest } from "./backends";
import { EMPTY_PROVIDER, providersApi, useProviders } from "./providers";
import { useStore } from "./store";

export interface PortTunnel {
  id: string;
  label: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  serviceKind: "vllm" | "ollama" | "lmstudio" | "unsloth" | "llama_cpp" | "http" | "custom" | string;
  autoConnect: boolean;
}

export interface ProbeInfo {
  ok: boolean;
  hostname: string;
  os: string;
  gpus: string[];
  tools: string[];
  latencyMs: number;
  checkedAt: number;
  error?: string | null;
}

export interface SshConnection {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  identityFile: string;
  proxyJump: string;
  remoteCwd: string;
  tags: string[];
  tunnels: PortTunnel[];
  workerEnabled: boolean;
  lastProbe?: ProbeInfo | null;
}

export interface TunnelStatus {
  connectionId: string;
  tunnelId: string;
  localPort: number;
  remotePort: number;
  running: boolean;
  startedAt: number;
}

export interface SshExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface DiscoveredService {
  id: string;
  name: string;
  kind: string;
  baseUrl: string;
  webUrl: string | null;
  port: number;
  reachable: boolean;
  latencyMs: number | null;
  models: string[];
  alreadyConfigured: boolean;
  source: "local" | "ssh-tunnel" | string;
  hint: string;
}

export const EMPTY_SSH: SshConnection = {
  id: "",
  name: "",
  host: "",
  port: 22,
  user: "",
  identityFile: "",
  proxyJump: "",
  remoteCwd: "",
  tags: [],
  tunnels: [],
  workerEnabled: true,
  lastProbe: null,
};

export const TUNNEL_PRESETS: { label: string; remotePort: number; localPort: number; serviceKind: PortTunnel["serviceKind"] }[] = [
  { label: "Unsloth Studio", remotePort: 8888, localPort: 8888, serviceKind: "unsloth" },
  { label: "vLLM", remotePort: 8000, localPort: 8000, serviceKind: "vllm" },
  { label: "Ollama", remotePort: 11434, localPort: 11434, serviceKind: "ollama" },
  { label: "llama.cpp", remotePort: 8080, localPort: 8080, serviceKind: "llama_cpp" },
  { label: "LM Studio", remotePort: 1234, localPort: 1234, serviceKind: "lmstudio" },
  { label: "Web-App (3000)", remotePort: 3000, localPort: 3000, serviceKind: "http" },
];

export const connectionsApi = {
  list: () => invoke<SshConnection[]>("ssh_list"),
  save: (connection: SshConnection) => invoke<SshConnection>("ssh_save", { connection }),
  remove: (id: string) => invoke<void>("ssh_delete", { id }),
  importConfig: () => invoke<SshConnection[]>("ssh_import_config"),
  test: (id: string) => invoke<ProbeInfo>("ssh_test", { id }),
  tunnelStart: (connectionId: string, tunnelId: string) => invoke<TunnelStatus>("ssh_tunnel_start", { connectionId, tunnelId }),
  tunnelStop: (connectionId: string, tunnelId: string) => invoke<void>("ssh_tunnel_stop", { connectionId, tunnelId }),
  tunnelsStatus: () => invoke<TunnelStatus[]>("ssh_tunnels_status"),
  exec: (id: string, command: string, cwd?: string, timeoutSecs?: number) =>
    invoke<SshExecResult>("ssh_exec", { id, command, cwd: cwd ?? null, timeoutSecs: timeoutSecs ?? null }),
  terminalArgs: (id: string) => invoke<string[]>("ssh_terminal_args", { id }),
  scanLocal: () => invoke<DiscoveredService[]>("local_scan_services"),
  probeLocal: (address: string) => invoke<DiscoveredService>("local_probe_endpoint", { address }),
};

interface ConnectionsState {
  ssh: SshConnection[];
  tunnels: TunnelStatus[];
  local: DiscoveredService[];
  scanning: boolean;
  loaded: boolean;
  /** Gewählte Standard-Verbindung für neue Terminal-/Worker-Aktionen (null = Lokal). */
  activeConnectionId: string | null;
  refresh(): Promise<void>;
  scanLocal(): Promise<void>;
  setActiveConnection(id: string | null): void;
}

export const useConnections = create<ConnectionsState>((set) => ({
  ssh: [],
  tunnels: [],
  local: [],
  scanning: false,
  loaded: false,
  activeConnectionId: null,
  async refresh() {
    const [ssh, tunnels] = await Promise.all([
      connectionsApi.list().catch(() => null),
      connectionsApi.tunnelsStatus().catch(() => null),
    ]);
    set((s) => ({
      ssh: ssh ?? s.ssh,
      tunnels: tunnels ?? s.tunnels,
      loaded: true,
    }));
  },
  async scanLocal() {
    set({ scanning: true });
    try {
      const local = await connectionsApi.scanLocal();
      set({ local });
    } finally {
      set({ scanning: false });
    }
  },
  setActiveConnection(id) {
    set({ activeConnectionId: id });
  },
}));

/** Öffnet eine echte interaktive SSH-Sitzung im eingebauten Terminal von Brise. */
export async function openSshTerminal(conn: SshConnection) {
  const args = await connectionsApi.terminalArgs(conn.id);
  useTerminalRequest.getState().openExec(args, `SSH · ${conn.name}`);
}

/** Öffnet einen lokalen oder getunnelten Web-Dienst direkt im eingebauten Browser. */
export function openServiceInBrowser(url: string) {
  useStore.setState({ previewUrl: url, panel: "preview", view: "chat" });
}

/**
 * Ein-Klick-Verbindung eines lokalen oder SSH-getunnelten Modellservers
 * (wie in Unsloth Studio): legt den Anbieter an, lädt Modelle und schaltet ihn
 * auf Wunsch direkt für Vibe und den Arbeiter-Pool frei.
 */
export async function connectLocalService(
  svc: DiscoveredService,
  opts: { vibeExport?: boolean; addWorker?: boolean; connectionId?: string } = {},
) {
  const saved = await providersApi.save({
    ...EMPTY_PROVIDER,
    name: svc.name,
    baseUrl: svc.baseUrl,
    template: svc.kind,
    zdr: true,
    vibeExport: opts.vibeExport ?? true,
    vibeModels: svc.models.slice(0, 6),
    inputPrice: 0,
    outputPrice: 0,
    testModel: svc.models[0] ?? "",
  });
  await providersApi.models(saved.id, true).catch(() => {});
  await useProviders.getState().refresh();
  if (opts.addWorker && svc.models[0]) {
    const st = useStore.getState();
    const alias = `brise-${saved.id}-${svc.models[0]}`.replace(/[^a-zA-Z0-9._-]+/g, "-");
    const workers = st.prefs.orchestra.workers;
    if (!workers.some((w) => w.model === svc.models[0] || w.model === alias)) {
      st.setPrefs({
        orchestra: {
          ...st.prefs.orchestra,
          workers: [...workers, { backend: "vibe", model: svc.models[0], tier: 1, connection: opts.connectionId }],
        },
      });
    }
  }
  await useConnections.getState().scanLocal();
  return saved;
}
