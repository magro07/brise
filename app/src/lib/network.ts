// Native Proxy/VPN-Privatsphäre-Engine und SearXNG-Websuche
// (Backend: src-tauri/src/network.rs).

import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";

export interface NetworkConfig {
  proxyEnabled: boolean;
  proxyUrl: string;
  proxyUsername: string;
  proxyPassword: string;
  bypassLocal: boolean;
  noProxy: string;
  vpnKillSwitch: boolean;
  searxngEnabled: boolean;
  searxngUrl: string;
  searxngLanguage: string;
}

export interface VpnStatus {
  active: boolean;
  interfaces: string[];
  kind: string;
  note: string;
}

export interface ProxyTestResult {
  ok: boolean;
  exitIp: string | null;
  latencyMs: number;
  viaProxy: boolean;
  vpnActive: boolean;
  message: string;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  engine: string;
}

export const DEFAULT_NETWORK_CONFIG: NetworkConfig = {
  proxyEnabled: false,
  proxyUrl: "",
  proxyUsername: "",
  proxyPassword: "",
  bypassLocal: true,
  noProxy: "",
  vpnKillSwitch: false,
  searxngEnabled: true,
  searxngUrl: "",
  searxngLanguage: "de-DE",
};

export const PROXY_PRESETS: { label: string; url: string; hint: string }[] = [
  { label: "Tor (127.0.0.1:9050)", url: "socks5h://127.0.0.1:9050", hint: "SOCKS5h über Tor (DNS über Tor, via ALL_PROXY für Agenten)" },
  { label: "Privoxy (127.0.0.1:8118)", url: "http://127.0.0.1:8118", hint: "Lokaler HTTP-Proxy / Bridge vor Tor" },
  { label: "Lokaler HTTP-Proxy (127.0.0.1:8080)", url: "http://127.0.0.1:8080", hint: "mitmproxy, Squid oder lokaler HTTP-Proxy" },
];

export const SEARXNG_LANGUAGES: { value: string; label: string }[] = [
  { value: "de-DE", label: "Deutsch (de-DE)" },
  { value: "en-US", label: "Englisch (en-US)" },
  { value: "auto", label: "Automatisch (auto)" },
];

export const networkApi = {
  getConfig: () => invoke<NetworkConfig>("network_get_config"),
  saveConfig: (config: NetworkConfig) => invoke<NetworkConfig>("network_save_config", { config }),
  vpnStatus: () => invoke<VpnStatus>("network_vpn_status"),
  testProxy: () => invoke<ProxyTestResult>("network_test_proxy"),
  searxngDetect: () => invoke<string[]>("searxng_detect"),
  searxngSearch: (query: string, categories?: string, maxResults?: number) =>
    invoke<SearchResult[]>("searxng_search", {
      query,
      categories: categories ?? null,
      maxResults: maxResults ?? null,
    }),
};

interface NetworkState {
  config: NetworkConfig;
  vpn: VpnStatus | null;
  loaded: boolean;
  refresh(): Promise<void>;
  refreshVpn(): Promise<VpnStatus | null>;
  save(config: NetworkConfig): Promise<NetworkConfig>;
}

export const useNetwork = create<NetworkState>((set) => ({
  config: DEFAULT_NETWORK_CONFIG,
  vpn: null,
  loaded: false,
  async refresh() {
    const [config, vpn] = await Promise.all([
      networkApi.getConfig().catch(() => null),
      networkApi.vpnStatus().catch(() => null),
    ]);
    set((s) => ({
      config: config ?? s.config,
      vpn: vpn ?? s.vpn,
      loaded: true,
    }));
  },
  async refreshVpn() {
    const vpn = await networkApi.vpnStatus().catch(() => null);
    if (vpn) set({ vpn });
    return vpn;
  },
  async save(config) {
    const saved = await networkApi.saveConfig(config);
    set({ config: saved });
    return saved;
  },
}));
