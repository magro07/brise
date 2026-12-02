import { useEffect, useMemo, useState, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Radio,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Wifi,
} from "lucide-react";
import {
  DEFAULT_NETWORK_CONFIG,
  PROXY_PRESETS,
  SEARXNG_LANGUAGES,
  networkApi,
  useNetwork,
  type NetworkConfig,
  type ProxyTestResult,
  type SearchResult,
} from "../../lib/network";
import { Button, Spinner, Switch, clsx } from "../ui";
import { Card, Row } from "./Settings";

const INPUT = "h-8 w-full rounded-lg border border-line bg-bg px-2.5 text-[0.9em] outline-none focus:border-accent";

function Pill({ children, tone = "plain" }: { children: ReactNode; tone?: "plain" | "ok" | "warn" | "bad" | "accent" }) {
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.75em] font-medium",
        tone === "ok" && "bg-ok-soft text-ok",
        tone === "warn" && "bg-warn-soft text-warn",
        tone === "bad" && "bg-bad-soft text-bad",
        tone === "accent" && "bg-accent-soft text-accent",
        tone === "plain" && "bg-hover text-fg-2",
      )}
    >
      {children}
    </span>
  );
}

/** Einstellungen → Verbindungen → Proxy, VPN & SearXNG. */
export function NetworkPrivacySettings() {
  const stored = useNetwork((s) => s.config);
  const vpn = useNetwork((s) => s.vpn);
  const loaded = useNetwork((s) => s.loaded);
  const { refresh, refreshVpn, save } = useNetwork.getState();

  const [draft, setDraft] = useState<NetworkConfig>(DEFAULT_NETWORK_CONFIG);
  const [showPassword, setShowPassword] = useState(false);

  const [vpnRefreshing, setVpnRefreshing] = useState(false);
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTest, setProxyTest] = useState<ProxyTestResult | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [detecting, setDetecting] = useState(false);
  const [detectedUrls, setDetectedUrls] = useState<string[] | null>(null);
  const [testQuery, setTestQuery] = useState("Rust Tauri");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchResult[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (loaded) setDraft(stored);
  }, [loaded, stored]);

  const isDirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(stored), [draft, stored]);
  const isSocksUrl = /^socks/i.test(draft.proxyUrl.trim());

  const persist = async (next: NetworkConfig, silent = false) => {
    setSaving(true);
    setSaveError(null);
    if (!silent) setSaveNotice(null);
    try {
      const saved = await save(next);
      setDraft(saved);
      if (!silent) setSaveNotice("Netzwerk- & Privatsphäre-Einstellungen gespeichert.");
      return saved;
    } catch (e) {
      setSaveError(String(e));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshVpn = async () => {
    setVpnRefreshing(true);
    try {
      await refreshVpn();
    } finally {
      setVpnRefreshing(false);
    }
  };

  const handleToggleKillSwitch = async (vpnKillSwitch: boolean) => {
    const next = { ...draft, vpnKillSwitch };
    setDraft(next);
    await persist(next, true);
  };

  const handleTestProxy = async () => {
    setTestingProxy(true);
    setProxyTest(null);
    setSaveError(null);
    try {
      if (isDirty) {
        const saved = await persist(draft, true);
        if (!saved) return;
      }
      const [res] = await Promise.all([networkApi.testProxy(), refreshVpn()]);
      setProxyTest(res);
    } catch (e) {
      setProxyTest({
        ok: false,
        exitIp: null,
        latencyMs: 0,
        viaProxy: draft.proxyEnabled && !!draft.proxyUrl.trim(),
        vpnActive: vpn?.active ?? false,
        message: String(e),
      });
    } finally {
      setTestingProxy(false);
    }
  };

  const handleDetectSearxng = async () => {
    setDetecting(true);
    setSearchError(null);
    try {
      const found = await networkApi.searxngDetect();
      setDetectedUrls(found);
      if (found.length > 0 && !draft.searxngUrl.trim()) {
        const next = { ...draft, searxngUrl: found[0], searxngEnabled: true };
        setDraft(next);
        await persist(next, true);
      }
    } catch (e) {
      setSearchError(String(e));
    } finally {
      setDetecting(false);
    }
  };

  const handleTestSearch = async () => {
    if (!testQuery.trim()) return;
    setSearching(true);
    setSearchError(null);
    setSearchResults(null);
    try {
      if (isDirty) {
        const saved = await persist(draft, true);
        if (!saved) return;
      }
      const results = await networkApi.searxngSearch(testQuery.trim(), undefined, 5);
      setSearchResults(results);
    } catch (e) {
      setSearchError(String(e));
    } finally {
      setSearching(false);
    }
  };

  return (
    <>
      {saveError && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-bad/40 bg-bad-soft px-3.5 py-2.5 text-[0.88em] text-bad">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex-1 selectable">{saveError}</span>
        </div>
      )}
      {saveNotice && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-ok/40 bg-ok-soft/60 px-3.5 py-2 text-[0.88em] text-ok">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span className="flex-1">{saveNotice}</span>
        </div>
      )}

      {/* 1. VPN & Privatsphäre-Schutz */}
      <Card
        title="VPN & Privatsphäre-Schutz"
        description="Erkennt aktive VPN-Schnittstellen (WireGuard, OpenVPN, Tailscale, Mullvad, Proton, ZeroTier) und schützt externe Anfragen vor ungewolltem Abfluss."
      >
        <Row
          title={
            <span className="flex flex-wrap items-center gap-2">
              {vpn?.active ? (
                <ShieldCheck className="h-4 w-4 text-ok" />
              ) : (
                <ShieldAlert className="h-4 w-4 text-muted" />
              )}
              <span>VPN-Status</span>
              {vpn === null ? (
                <Pill>Prüfe …</Pill>
              ) : vpn.active ? (
                <Pill tone="ok">VPN aktiv{vpn.kind ? ` · ${vpn.kind}` : ""}</Pill>
              ) : (
                <Pill tone={draft.vpnKillSwitch ? "bad" : "plain"}>Kein VPN aktiv</Pill>
              )}
            </span>
          }
          description={
            <div className="space-y-1">
              <div>{vpn?.note ?? "Prüfe Netzwerkschnittstellen …"}</div>
              {vpn && vpn.interfaces.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {vpn.interfaces.map((iface) => (
                    <span key={iface} className="rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[0.82em] text-fg-2">
                      {iface}
                    </span>
                  ))}
                </div>
              )}
            </div>
          }
          control={
            <Button size="sm" variant="ghost" disabled={vpnRefreshing} onClick={() => void handleRefreshVpn()}>
              <RefreshCw className={clsx("h-3.5 w-3.5", vpnRefreshing && "animate-spin")} /> Aktualisieren
            </Button>
          }
        />

        <Row
          title="VPN-Kill-Switch"
          description="Blockiert alle externen API- und Web-Anfragen, solange keine aktive VPN-Verbindung erkannt wird. Lokale Modelle (Ollama, LM Studio, vLLM, localhost) bleiben immer nutzbar."
          warn={draft.vpnKillSwitch && vpn !== null && !vpn.active}
          control={<Switch checked={draft.vpnKillSwitch} onChange={(v) => void handleToggleKillSwitch(v)} />}
        />

        <div className="space-y-2.5 px-4 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium">Verbindung &amp; Exit-IP testen</div>
              <div className="mt-0.5 text-[0.86em] text-muted">
                Prüft über <span className="font-mono">api.ipify.org</span>, welche öffentliche IP nach außen sichtbar ist und ob Proxy/VPN greifen.
              </div>
            </div>
            <Button size="sm" variant="secondary" disabled={testingProxy} onClick={() => void handleTestProxy()}>
              {testingProxy ? <Spinner /> : <Wifi className="h-3.5 w-3.5" />} Verbindung &amp; Exit-IP testen
            </Button>
          </div>

          {proxyTest && (
            <div
              className={clsx(
                "rounded-lg border px-3 py-2.5 text-[0.86em]",
                proxyTest.ok ? "border-ok/40 bg-ok-soft/40" : "border-bad/40 bg-bad-soft/60",
              )}
            >
              <div className="flex flex-wrap items-center gap-2">
                {proxyTest.ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />
                ) : (
                  <AlertTriangle className="h-4 w-4 shrink-0 text-bad" />
                )}
                {proxyTest.exitIp && (
                  <span className="font-mono font-semibold selectable">{proxyTest.exitIp}</span>
                )}
                <Pill tone={proxyTest.viaProxy ? "accent" : "plain"}>{proxyTest.viaProxy ? "Über Proxy" : "Direkt"}</Pill>
                <Pill tone={proxyTest.vpnActive ? "ok" : "plain"}>{proxyTest.vpnActive ? "VPN aktiv" : "Kein VPN"}</Pill>
                {proxyTest.latencyMs > 0 && <span className="text-muted">{proxyTest.latencyMs} ms</span>}
              </div>
              <div className={clsx("mt-1 selectable", proxyTest.ok ? "text-fg-2" : "text-bad")}>{proxyTest.message}</div>
            </div>
          )}
        </div>
      </Card>

      {/* 2. Proxy-Verbindung */}
      <Card
        title="Proxy-Verbindung (HTTP / HTTPS / SOCKS5 / Tor)"
        description="Leitet externe HTTP-Anfragen sowie Agenten-Kindprozesse (HTTP_PROXY, HTTPS_PROXY, ALL_PROXY, NO_PROXY) über deinen eigenen Proxy oder Tor."
      >
        <Row
          title="Proxy aktivieren"
          description="Aktiviert die konfigurierte Proxy-Route für ausgehende Verbindungen."
          control={
            <Switch
              checked={draft.proxyEnabled}
              onChange={(proxyEnabled) => setDraft({ ...draft, proxyEnabled })}
            />
          }
        />

        <div className="space-y-3 px-4 py-3.5">
          <div>
            <label className="block text-[0.86em] font-medium text-fg-2">
              Proxy-URL
              <input
                value={draft.proxyUrl}
                onChange={(e) => setDraft({ ...draft, proxyUrl: e.target.value })}
                placeholder="http://127.0.0.1:8118, http://proxy.internal:3128 oder socks5h://127.0.0.1:9050"
                className={clsx(INPUT, "mt-1 font-mono")}
              />
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-[0.8em] text-muted">Vorlagen:</span>
              {PROXY_PRESETS.map((preset) => (
                <button
                  key={preset.url}
                  type="button"
                  title={preset.hint}
                  onClick={() => setDraft({ ...draft, proxyEnabled: true, proxyUrl: preset.url })}
                  className={clsx(
                    "rounded-md border px-2 py-0.5 text-[0.8em] transition-colors",
                    draft.proxyUrl.trim() === preset.url
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-line bg-panel text-fg-2 hover:bg-hover hover:text-fg",
                  )}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            {isSocksUrl && (
              <div className="mt-2 rounded-lg border border-warn/40 bg-warn-soft/50 px-3 py-2 text-[0.82em] text-fg-2">
                Hinweis: <span className="font-mono">socks5://</span> / <span className="font-mono">socks5h://</span> wird über{" "}
                <span className="font-mono">ALL_PROXY</span> an Agenten-Prozesse übergeben. Für direkte Brise-HTTP-Anfragen (z. B. Exit-IP-Test oder externe SearXNG-Suche) nutze eine HTTP-Bridge wie Privoxy (<span className="font-mono">http://127.0.0.1:8118</span>).
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <label className="text-[0.86em] text-muted">
              Benutzername (optional)
              <input
                value={draft.proxyUsername}
                onChange={(e) => setDraft({ ...draft, proxyUsername: e.target.value })}
                placeholder="optional"
                autoComplete="off"
                className={clsx(INPUT, "mt-1 font-mono")}
              />
            </label>
            <label className="text-[0.86em] text-muted">
              Passwort (optional)
              <div className="relative mt-1">
                <input
                  type={showPassword ? "text" : "password"}
                  value={draft.proxyPassword}
                  onChange={(e) => setDraft({ ...draft, proxyPassword: e.target.value })}
                  placeholder="optional"
                  autoComplete="off"
                  className={clsx(INPUT, "pr-8 font-mono")}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Passwort verbergen" : "Passwort anzeigen"}
                  className="absolute right-2 top-2 text-muted hover:text-fg"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </label>
          </div>
        </div>

        <Row
          title="Lokale Server nie über Proxy"
          description="Umgeht den Proxy automatisch für localhost, 127.0.0.1, ::1, private LAN-Netze (10.x, 172.16–31.x, 192.168.x) und .local-Adressen."
          control={
            <Switch
              checked={draft.bypassLocal}
              onChange={(bypassLocal) => setDraft({ ...draft, bypassLocal })}
            />
          }
        />

        <div className="space-y-3 px-4 py-3.5">
          <label className="block text-[0.86em] text-muted">
            Zusätzliche Ausnahmen (<span className="font-mono">NO_PROXY</span>, kommagetrennt)
            <input
              value={draft.noProxy}
              onChange={(e) => setDraft({ ...draft, noProxy: e.target.value })}
              placeholder="z. B. .corp.internal, git.firma.de, 100.64.0.1"
              className={clsx(INPUT, "mt-1 font-mono")}
            />
          </label>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="primary" disabled={saving} onClick={() => void persist(draft)}>
              {saving ? <Spinner /> : <Save className="h-3.5 w-3.5" />} Speichern
            </Button>
            {isDirty && <span className="text-[0.82em] text-muted">Ungespeicherte Änderungen</span>}
          </div>
        </div>
      </Card>

      {/* 3. Websuche mit SearXNG */}
      <Card
        title="Websuche mit SearXNG"
        description="Datenschutzfreundliche Metasuche über deine eigene oder lokale SearXNG-Instanz – ohne Tracking und ohne kommerzielle Such-API-Schlüssel."
      >
        <Row
          title="SearXNG-Websuche aktivieren"
          description="Nutzt die unten angegebene oder lokal erkannte SearXNG-Instanz für Websuchen."
          control={
            <Switch
              checked={draft.searxngEnabled}
              onChange={(searxngEnabled) => setDraft({ ...draft, searxngEnabled })}
            />
          }
        />

        <div className="space-y-3 px-4 py-3.5">
          <div>
            <div className="mb-1 text-[0.86em] font-medium text-fg-2">SearXNG-URL</div>
            <div className="flex gap-2">
              <input
                value={draft.searxngUrl}
                onChange={(e) => setDraft({ ...draft, searxngUrl: e.target.value })}
                placeholder="http://127.0.0.1:8080 oder https://search.example.org"
                className={clsx(INPUT, "font-mono")}
              />
              <Button size="sm" variant="secondary" disabled={detecting} onClick={() => void handleDetectSearxng()}>
                {detecting ? <Spinner /> : <Radio className="h-3.5 w-3.5" />} Lokal suchen
              </Button>
            </div>
            {detectedUrls !== null && (
              <div className="mt-2">
                {detectedUrls.length === 0 ? (
                  <div className="text-[0.82em] text-muted">
                    Keine lokale SearXNG-Instanz auf den Standard-Ports (8080, 8888, 8081, 8090, 4000, 8000, 8880) gefunden.
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5 text-[0.82em]">
                    <span className="text-ok">Gefunden:</span>
                    {detectedUrls.map((u) => (
                      <button
                        key={u}
                        type="button"
                        onClick={() => setDraft({ ...draft, searxngUrl: u, searxngEnabled: true })}
                        className={clsx(
                          "rounded-md border px-2 py-0.5 font-mono transition-colors",
                          draft.searxngUrl.trim() === u
                            ? "border-ok bg-ok-soft text-ok"
                            : "border-line bg-panel text-fg-2 hover:bg-hover hover:text-fg",
                        )}
                      >
                        {u}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <label className="text-[0.86em] text-muted">
              Suchsprache
              <select
                value={draft.searxngLanguage || "de-DE"}
                onChange={(e) => setDraft({ ...draft, searxngLanguage: e.target.value })}
                className="mt-1 block h-8 min-w-[200px] rounded-lg border border-line bg-bg px-2 text-[0.92em] text-fg outline-none focus:border-accent"
              >
                {SEARXNG_LANGUAGES.map((lang) => (
                  <option key={lang.value} value={lang.value}>
                    {lang.label}
                  </option>
                ))}
              </select>
            </label>
            <Button size="sm" variant="primary" disabled={saving} onClick={() => void persist(draft)}>
              {saving ? <Spinner /> : <Save className="h-3.5 w-3.5" />} Speichern
            </Button>
          </div>
        </div>

        <div className="space-y-2.5 bg-panel/50 px-4 py-3.5">
          <div className="text-[0.86em] font-medium text-fg-2">Live-Suchtest</div>
          <div className="flex gap-2">
            <input
              value={testQuery}
              onChange={(e) => setTestQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void handleTestSearch()}
              placeholder="Suchbegriff eingeben …"
              className={INPUT}
            />
            <Button size="sm" variant="secondary" disabled={searching || !testQuery.trim()} onClick={() => void handleTestSearch()}>
              {searching ? <Spinner /> : <Search className="h-3.5 w-3.5" />} Suche testen
            </Button>
          </div>

          {searchError && (
            <div className="flex items-start gap-2 rounded-lg border border-bad/40 bg-bad-soft/60 px-3 py-2 text-[0.84em] text-bad">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="selectable">{searchError}</span>
            </div>
          )}

          {searchResults !== null && (
            <div className="space-y-2">
              {searchResults.length === 0 ? (
                <div className="text-[0.84em] text-muted">Keine Treffer für „{testQuery}“ erhalten.</div>
              ) : (
                searchResults.map((item, idx) => (
                  <div key={`${item.url}-${idx}`} className="rounded-lg border border-line bg-elev px-3 py-2">
                    <div className="flex items-start gap-2">
                      <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void openUrl(item.url)}
                            className="inline-flex items-center gap-1 text-left text-[0.9em] font-medium text-accent hover:underline"
                          >
                            <span className="truncate">{item.title}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </button>
                          {item.engine && <Pill>{item.engine}</Pill>}
                        </div>
                        <div className="truncate font-mono text-[0.76em] text-muted">{item.url}</div>
                        {item.snippet && <p className="mt-1 line-clamp-2 text-[0.84em] text-fg-2">{item.snippet}</p>}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </Card>
    </>
  );
}
