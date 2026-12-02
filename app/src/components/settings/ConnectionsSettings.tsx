import { useEffect, useState } from "react";
import {
  ArrowRightLeft,
  CheckCircle2,
  Cpu,
  Download,
  Globe,
  HardDrive,
  Laptop,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Server,
  Square,
  Terminal,
  Trash2,
  Wifi,
  X,
  Pencil,
} from "lucide-react";
import {
  EMPTY_SSH,
  TUNNEL_PRESETS,
  connectLocalService,
  connectionsApi,
  openServiceInBrowser,
  openSshTerminal,
  useConnections,
  type DiscoveredService,
  type PortTunnel,
  type SshConnection,
  type SshExecResult,
} from "../../lib/connections";
import { confirmAction } from "../../lib/dialogs";
import { Button, Spinner, Switch, clsx } from "../ui";
import { Card } from "./Settings";

const INPUT = "h-8 w-full rounded-lg border border-line bg-bg px-2.5 text-[0.9em] outline-none focus:border-accent";

function Pill({ children, tone = "plain" }: { children: React.ReactNode; tone?: "plain" | "ok" | "warn" | "bad" | "accent" }) {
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

/** Einstellungen → Verbindungen & SSH (inspiriert von Unsloth Studio). */
export function ConnectionsSettings() {
  const ssh = useConnections((s) => s.ssh);
  const tunnels = useConnections((s) => s.tunnels);
  const local = useConnections((s) => s.local);
  const scanning = useConnections((s) => s.scanning);
  const { refresh, scanLocal } = useConnections.getState();

  const [tab, setTab] = useState<"local" | "ssh" | "tunnels">("local");
  const [editing, setEditing] = useState<SshConnection | null>(null);
  const [importing, setImporting] = useState<SshConnection[] | null>(null);

  useEffect(() => {
    void refresh();
    void scanLocal();
  }, [refresh, scanLocal]);

  const activeTunnels = tunnels.filter((t) => t.running);
  const reachableLocal = local.filter((l) => l.reachable);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-[0.92em] text-fg-2">
          Verbinde lokale Modellserver (Ollama, LM Studio, vLLM, Unsloth Studio, llama.cpp) mit einem Klick oder binde entfernte GPU- und Build-Server nativ per SSH als Worker, Terminal und Port-Tunnel an.
        </p>
        <div className="flex gap-1 rounded-xl border border-line bg-panel p-1">
          {(
            [
              ["local", `Lokal (${reachableLocal.length})`, Laptop],
              ["ssh", `SSH & Server (${ssh.length})`, Server],
              ["tunnels", `Tunnel (${activeTunnels.length})`, ArrowRightLeft],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={clsx(
                "flex h-7 items-center gap-1.5 rounded-lg px-3 text-[0.86em] transition-colors",
                tab === id ? "bg-elev font-medium text-fg shadow-soft" : "text-muted hover:text-fg",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {tab === "local" && <LocalConnectionsView local={local} scanning={scanning} onRescan={scanLocal} />}

      {tab === "ssh" && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" onClick={() => setEditing({ ...EMPTY_SSH })}>
              <Plus className="h-3.5 w-3.5" /> SSH-Server hinzufügen
            </Button>
            <Button
              size="sm"
              onClick={async () => {
                const found = await connectionsApi.importConfig().catch(() => [] as SshConnection[]);
                setImporting(found);
              }}
            >
              <Download className="h-3.5 w-3.5" /> Aus ~/.ssh/config importieren
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void refresh()}>
              <RefreshCw className="h-3.5 w-3.5" /> Aktualisieren
            </Button>
          </div>

          {importing && (
            <Card title="Aus ~/.ssh/config gefunden" description="Wähle Hosts aus, die als Brise-Server übernommen werden sollen.">
              {importing.length === 0 ? (
                <div className="px-4 py-3 text-[0.9em] text-muted">Keine Einträge in ~/.ssh/config gefunden.</div>
              ) : (
                importing.map((c) => {
                  const exists = ssh.some((x) => x.host === c.host && x.user === c.user && x.port === c.port);
                  return (
                    <div key={`${c.name}-${c.host}`} className="flex items-center gap-3 px-4 py-2.5">
                      <Server className="h-4 w-4 text-muted" />
                      <div className="min-w-0 flex-1">
                        <div className="font-medium">{c.name}</div>
                        <div className="font-mono text-[0.82em] text-muted">
                          {c.user ? `${c.user}@` : ""}
                          {c.host}:{c.port}
                          {c.proxyJump ? ` via ${c.proxyJump}` : ""}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant={exists ? "ghost" : "primary"}
                        disabled={exists}
                        onClick={async () => {
                          await connectionsApi.save({ ...c, id: "" });
                          await refresh();
                        }}
                      >
                        {exists ? "Vorhanden" : "Übernehmen"}
                      </Button>
                    </div>
                  );
                })
              )}
              <div className="px-4 py-2">
                <Button size="sm" variant="ghost" onClick={() => setImporting(null)}>
                  Schließen
                </Button>
              </div>
            </Card>
          )}

          {editing && (
            <Card title={editing.id ? `${editing.name} bearbeiten` : "Neue SSH-Verbindung"}>
              <SshEditor
                initial={editing}
                onDone={async () => {
                  setEditing(null);
                  await refresh();
                }}
              />
            </Card>
          )}

          {ssh.length === 0 && !editing ? (
            <Card title="SSH-Server & Remote-Worker">
              <div className="px-5 py-8 text-center">
                <Server className="mx-auto h-8 w-8 text-muted/70" />
                <div className="mt-2 font-medium">Noch keine SSH-Server verbunden</div>
                <p className="mx-auto mt-1 max-w-md text-[0.88em] text-muted">
                  Verbinde einen Linux-/GPU-Server (z. B. Homelab, RunPod, AWS oder Arbeitsrechner) für Remote-Worker, SSH-Terminals und automatische Port-Tunnel für vLLM, Ollama oder Unsloth Studio.
                </p>
              </div>
            </Card>
          ) : (
            <div className="space-y-4">
              {ssh.map((conn) => (
                <SshServerCard
                  key={conn.id}
                  conn={conn}
                  tunnels={tunnels.filter((t) => t.connectionId === conn.id)}
                  onEdit={() => setEditing(conn)}
                  onChanged={async () => {
                    await refresh();
                    await scanLocal();
                  }}
                />
              ))}
            </div>
          )}
        </>
      )}

      {tab === "tunnels" && (
        <Card
          title="Aktive SSH-Port-Tunnel"
          description="Weitergeleitete Remote-Dienste sind lokal unter 127.0.0.1 erreichbar und können direkt als Modell-Anbieter oder im eingebauten Browser geöffnet werden."
        >
          {activeTunnels.length === 0 ? (
            <div className="px-4 py-6 text-center text-[0.9em] text-muted">
              Keine aktiven Tunnel. Starte einen Tunnel bei einer SSH-Verbindung (z. B. vLLM :8000, Ollama :11434 oder Unsloth Studio :8888).
            </div>
          ) : (
            activeTunnels.map((t) => {
              const conn = ssh.find((c) => c.id === t.connectionId);
              const def = conn?.tunnels.find((x) => x.id === t.tunnelId);
              return (
                <div key={`${t.connectionId}:${t.tunnelId}`} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <span className="h-2 w-2 rounded-full bg-ok" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 font-medium">
                      {conn?.name ?? t.connectionId} · {def?.label || `Port ${t.remotePort}`}
                      <Pill tone="ok">verbunden</Pill>
                    </div>
                    <div className="font-mono text-[0.82em] text-muted">
                      127.0.0.1:{t.localPort} → {def?.remoteHost || "127.0.0.1"}:{t.remotePort}
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => openServiceInBrowser(`http://localhost:${t.localPort}`)}>
                    <Globe className="h-3.5 w-3.5" /> Browser
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      await connectionsApi.tunnelStop(t.connectionId, t.tunnelId);
                      await refresh();
                      await scanLocal();
                    }}
                  >
                    <Square className="h-3 w-3" /> Stoppen
                  </Button>
                </div>
              );
            })
          )}
        </Card>
      )}
    </>
  );
}

/** Lokale Modell- & Studio-Dienste mit 1-Klick-Verbindung (Unsloth Studio Referenz). */
function LocalConnectionsView({
  local,
  scanning,
  onRescan,
}: {
  local: DiscoveredService[];
  scanning: boolean;
  onRescan: () => Promise<void>;
}) {
  const [customAddr, setCustomAddr] = useState("");
  const [probing, setProbing] = useState(false);
  const [probed, setProbed] = useState<DiscoveredService | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const quickConnect = async (svc: DiscoveredService) => {
    setBusyId(svc.id);
    setNotice(null);
    try {
      await connectLocalService(svc, { vibeExport: true, addWorker: true });
      setNotice(`„${svc.name}“ wurde verbunden, Modelle geladen und für Vibe + Arbeiter-Pool freigegeben.`);
      setProbed(null);
    } catch (e) {
      setNotice(`Fehler beim Verbinden: ${e}`);
    } finally {
      setBusyId(null);
    }
  };

  const probeCustom = async () => {
    if (!customAddr.trim()) return;
    setProbing(true);
    setProbeError(null);
    setProbed(null);
    try {
      setProbed(await connectionsApi.probeLocal(customAddr.trim()));
    } catch (e) {
      setProbeError(String(e));
    } finally {
      setProbing(false);
    }
  };

  return (
    <>
      <Card
        title="Schnelle lokale / LAN-Verbindung"
        description="Gib einen lokalen Port (z. B. 8888, 11434, 8000) oder eine LAN-Adresse (z. B. 192.168.1.50:8000) ein – Brise prüft den Endpunkt und lädt alle Modelle automatisch."
      >
        <div className="space-y-2.5 px-4 py-3">
          <div className="flex gap-2">
            <input
              value={customAddr}
              onChange={(e) => setCustomAddr(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void probeCustom()}
              placeholder="localhost:8888, 11434 oder 192.168.1.50:8000/v1"
              className={clsx(INPUT, "font-mono")}
            />
            <Button size="sm" variant="primary" disabled={probing || !customAddr.trim()} onClick={() => void probeCustom()}>
              {probing ? <Spinner /> : <Wifi className="h-3.5 w-3.5" />} Prüfen &amp; Laden
            </Button>
          </div>
          {probeError && <div className="text-[0.86em] text-bad selectable">{probeError}</div>}
          {probed && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-ok/40 bg-ok-soft/40 px-3 py-2 text-[0.88em]">
              <CheckCircle2 className="h-4 w-4 text-ok" />
              <span className="font-medium">{probed.baseUrl}</span>
              <span className="text-muted">· {probed.latencyMs} ms · {probed.models.length} Modelle</span>
              <div className="flex-1" />
              <Button size="sm" variant="primary" disabled={busyId === probed.id} onClick={() => void quickConnect(probed)}>
                {busyId === probed.id ? <Spinner /> : <Plus className="h-3.5 w-3.5" />} Jetzt verbinden
              </Button>
            </div>
          )}
        </div>
      </Card>

      {notice && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-accent/40 bg-accent-soft px-3.5 py-2 text-[0.88em]">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-accent" />
          <span className="flex-1">{notice}</span>
          <button onClick={() => setNotice(null)} className="text-muted hover:text-fg">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <Card
        title="Erkannte lokale Server & Studio-Dienste"
        description="Brise sucht lokal nach Ollama, LM Studio, vLLM, Unsloth Studio, llama.cpp und aktiven SSH-Tunneln."
      >
        <div className="flex items-center justify-between px-4 py-2.5 text-[0.86em] text-muted">
          <span>
            {local.filter((s) => s.reachable).length} erreichbar · {local.length} geprüft
          </span>
          <Button size="sm" variant="ghost" disabled={scanning} onClick={() => void onRescan()}>
            <RefreshCw className={clsx("h-3.5 w-3.5", scanning && "animate-spin")} /> Neu scannen
          </Button>
        </div>
        {local.map((svc) => (
          <div key={svc.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <span className={clsx("h-2.5 w-2.5 shrink-0 rounded-full", svc.reachable ? "bg-ok" : "bg-line-strong")} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5 font-medium">
                {svc.name}
                {svc.reachable ? (
                  <Pill tone="ok">Erreichbar{svc.latencyMs != null ? ` · ${svc.latencyMs} ms` : ""}</Pill>
                ) : (
                  <Pill>Port :{svc.port} inaktiv</Pill>
                )}
                {svc.source === "ssh-tunnel" && <Pill tone="accent">SSH-Tunnel</Pill>}
                {svc.alreadyConfigured && <Pill tone="accent">Verbunden</Pill>}
              </div>
              <div className="mt-0.5 truncate text-[0.82em] text-muted">
                <span className="font-mono">{svc.baseUrl}</span> · {svc.hint}
              </div>
              {svc.models.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {svc.models.slice(0, 6).map((m) => (
                    <span key={m} className="rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[0.76em] text-fg-2">
                      {m}
                    </span>
                  ))}
                  {svc.models.length > 6 && <span className="text-[0.76em] text-muted">+{svc.models.length - 6} weitere</span>}
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {svc.webUrl && svc.reachable && (
                <Button size="sm" variant="ghost" onClick={() => openServiceInBrowser(svc.webUrl!)}>
                  <Globe className="h-3.5 w-3.5" /> Öffnen
                </Button>
              )}
              <Button
                size="sm"
                variant={svc.reachable && !svc.alreadyConfigured ? "primary" : "secondary"}
                disabled={busyId === svc.id}
                onClick={() => void quickConnect(svc)}
              >
                {busyId === svc.id ? <Spinner /> : <Radio className="h-3.5 w-3.5" />}
                {svc.alreadyConfigured ? "Aktualisieren" : "Verbinden"}
              </Button>
            </div>
          </div>
        ))}
      </Card>
    </>
  );
}

function SshServerCard({
  conn,
  tunnels,
  onEdit,
  onChanged,
}: {
  conn: SshConnection;
  tunnels: { tunnelId: string; running: boolean; localPort: number; remotePort: number }[];
  onEdit: () => void;
  onChanged: () => Promise<void>;
}) {
  const [testing, setTesting] = useState(false);
  const [tunnelBusy, setTunnelBusy] = useState<string | null>(null);
  const [execOpen, setExecOpen] = useState(false);
  const [cmd, setCmd] = useState("");
  const [execBusy, setExecBusy] = useState(false);
  const [execOut, setExecOut] = useState<SshExecResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const probe = conn.lastProbe;

  const runTest = async () => {
    setTesting(true);
    setError(null);
    try {
      await connectionsApi.test(conn.id);
      await onChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setTesting(false);
    }
  };

  const toggleTunnel = async (t: PortTunnel, isRunning: boolean) => {
    setTunnelBusy(t.id);
    setError(null);
    try {
      if (isRunning) await connectionsApi.tunnelStop(conn.id, t.id);
      else await connectionsApi.tunnelStart(conn.id, t.id);
      await onChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setTunnelBusy(null);
    }
  };

  const addPresetTunnel = async (preset: (typeof TUNNEL_PRESETS)[number]) => {
    const next: SshConnection = {
      ...conn,
      tunnels: [
        ...conn.tunnels,
        {
          id: "",
          label: preset.label,
          localPort: preset.localPort,
          remoteHost: "127.0.0.1",
          remotePort: preset.remotePort,
          serviceKind: preset.serviceKind,
          autoConnect: false,
        },
      ],
    };
    await connectionsApi.save(next);
    await onChanged();
  };

  const runCommand = async () => {
    if (!cmd.trim()) return;
    setExecBusy(true);
    setError(null);
    try {
      setExecOut(await connectionsApi.exec(conn.id, cmd.trim()));
    } catch (e) {
      setError(String(e));
    } finally {
      setExecBusy(false);
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-elev">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <span className={clsx("h-2.5 w-2.5 shrink-0 rounded-full", probe?.ok ? "bg-ok" : probe ? "bg-bad" : "bg-line-strong")} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 font-medium">
            {conn.name}
            {probe?.ok && <Pill tone="ok">Online · {probe.latencyMs} ms</Pill>}
            {probe && !probe.ok && <Pill tone="bad">Fehler</Pill>}
            {conn.workerEnabled && <Pill tone="accent">Worker aktiv</Pill>}
            {probe?.gpus?.map((g) => (
              <Pill key={g} tone="ok">
                <Cpu className="h-3 w-3" /> {g}
              </Pill>
            ))}
          </div>
          <div className="mt-0.5 truncate font-mono text-[0.82em] text-muted">
            {conn.user ? `${conn.user}@` : ""}
            {conn.host}:{conn.port}
            {conn.remoteCwd ? ` · ${conn.remoteCwd}` : ""}
            {conn.proxyJump ? ` · via ${conn.proxyJump}` : ""}
            {probe?.os ? ` · ${probe.os}` : ""}
          </div>
          {probe?.tools && probe.tools.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {probe.tools.map((t) => (
                <span key={t} className="rounded bg-panel px-1.5 py-0.5 font-mono text-[0.74em] text-muted">
                  {t}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button size="sm" variant="ghost" disabled={testing} onClick={() => void runTest()}>
            {testing ? <Spinner /> : <CheckCircle2 className="h-3.5 w-3.5" />} Prüfen
          </Button>
          <Button size="sm" onClick={() => void openSshTerminal(conn)}>
            <Terminal className="h-3.5 w-3.5" /> Terminal
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setExecOpen(!execOpen)}>
            <Play className="h-3.5 w-3.5" /> Befehl
          </Button>
          <Button size="sm" variant="ghost" onClick={onEdit} aria-label="Bearbeiten">
            <Pencil className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label="Entfernen"
            onClick={async () => {
              if (!(await confirmAction(`SSH-Verbindung „${conn.name}“ entfernen? Laufende Tunnel werden beendet.`, true))) return;
              await connectionsApi.remove(conn.id);
              await onChanged();
            }}
          >
            <Trash2 className="h-3.5 w-3.5 text-muted hover:text-bad" />
          </Button>
        </div>
      </div>

      {probe?.error && <div className="border-t border-line bg-bad-soft/60 px-4 py-2 text-[0.84em] text-bad selectable">{probe.error}</div>}
      {error && <div className="border-t border-line bg-bad-soft/60 px-4 py-2 text-[0.84em] text-bad selectable">{error}</div>}

      {execOpen && (
        <div className="space-y-2 border-t border-line bg-panel px-4 py-3">
          <div className="flex gap-2">
            <input
              value={cmd}
              onChange={(e) => setCmd(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void runCommand()}
              placeholder="z. B. nvidia-smi, git status, docker ps …"
              className={clsx(INPUT, "font-mono")}
            />
            <Button size="sm" variant="primary" disabled={execBusy || !cmd.trim()} onClick={() => void runCommand()}>
              {execBusy ? <Spinner /> : <Play className="h-3.5 w-3.5" />} Ausführen
            </Button>
          </div>
          {execOut && (
            <div className="space-y-1">
              <div className="text-[0.78em] text-muted">
                Exit-Code {execOut.exitCode} · {execOut.durationMs} ms
              </div>
              {(execOut.stdout || execOut.stderr) && (
                <pre className="max-h-48 overflow-auto rounded-lg border border-line bg-code p-2.5 font-mono text-[0.8em] whitespace-pre-wrap selectable">
                  {execOut.stdout}
                  {execOut.stderr ? `\n[stderr]\n${execOut.stderr}` : ""}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      <div className="border-t border-line bg-panel/60 px-4 py-2.5">
        <div className="mb-2 flex flex-wrap items-center gap-2 text-[0.82em] text-muted">
          <ArrowRightLeft className="h-3.5 w-3.5" />
          <span className="font-medium text-fg-2">Port-Tunnel (Remote GPU / Modelle / Web-UI)</span>
          <div className="flex-1" />
          {TUNNEL_PRESETS.slice(0, 4).map((p) => (
            <button
              key={p.label}
              onClick={() => void addPresetTunnel(p)}
              className="rounded-md border border-line bg-elev px-2 py-0.5 text-[0.9em] text-fg-2 hover:bg-hover hover:text-fg"
            >
              + {p.label} :{p.remotePort}
            </button>
          ))}
        </div>
        {conn.tunnels.length === 0 ? (
          <div className="text-[0.82em] text-muted">Noch keine Port-Tunnel angelegt. Klicke oben auf eine Vorlage (z. B. Unsloth Studio, vLLM oder Ollama).</div>
        ) : (
          <div className="space-y-1.5">
            {conn.tunnels.map((t) => {
              const running = tunnels.some((x) => x.tunnelId === t.id && x.running);
              return (
                <div key={t.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-elev px-3 py-1.5 text-[0.86em]">
                  <span className={clsx("h-2 w-2 rounded-full", running ? "bg-ok" : "bg-line-strong")} />
                  <span className="font-medium">{t.label || `Port ${t.remotePort}`}</span>
                  <span className="font-mono text-[0.88em] text-muted">
                    localhost:{t.localPort} → {t.remoteHost}:{t.remotePort}
                  </span>
                  <div className="flex-1" />
                  {running && (
                    <Button size="sm" variant="ghost" onClick={() => openServiceInBrowser(`http://localhost:${t.localPort}`)}>
                      <Globe className="h-3.5 w-3.5" /> Browser
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant={running ? "danger" : "primary"}
                    disabled={tunnelBusy === t.id}
                    onClick={() => void toggleTunnel(t, running)}
                  >
                    {tunnelBusy === t.id ? <Spinner /> : running ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                    {running ? "Stoppen" : "Tunnel starten"}
                  </Button>
                  <button
                    className="text-muted hover:text-bad"
                    aria-label="Tunnel entfernen"
                    onClick={async () => {
                      if (running) await connectionsApi.tunnelStop(conn.id, t.id);
                      await connectionsApi.save({ ...conn, tunnels: conn.tunnels.filter((x) => x.id !== t.id) });
                      await onChanged();
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function SshEditor({ initial, onDone }: { initial: SshConnection; onDone: () => void }) {
  const [c, setC] = useState<SshConnection>({ ...initial });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await connectionsApi.save(c);
      onDone();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 p-4">
      <div className="grid grid-cols-2 gap-2.5">
        <label className="text-[0.86em] text-muted">
          Anzeigename
          <input value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} placeholder="z. B. GPU-Rig (RTX 4090)" className={clsx(INPUT, "mt-1")} />
        </label>
        <label className="text-[0.86em] text-muted">
          Host / IP / SSH-Alias
          <input value={c.host} onChange={(e) => setC({ ...c, host: e.target.value })} placeholder="192.168.1.50 oder gpu-rig" className={clsx(INPUT, "mt-1 font-mono")} />
        </label>
        <label className="text-[0.86em] text-muted">
          Benutzername
          <input value={c.user} onChange={(e) => setC({ ...c, user: e.target.value })} placeholder="root, ubuntu, max …" className={clsx(INPUT, "mt-1 font-mono")} />
        </label>
        <label className="text-[0.86em] text-muted">
          Port
          <input type="number" min={1} max={65535} value={c.port} onChange={(e) => setC({ ...c, port: Number(e.target.value) || 22 })} className={clsx(INPUT, "mt-1 font-mono")} />
        </label>
        <label className="text-[0.86em] text-muted">
          SSH-Schlüsseldatei (optional)
          <input value={c.identityFile} onChange={(e) => setC({ ...c, identityFile: e.target.value })} placeholder="~/.ssh/id_ed25519 (sonst ssh-agent)" className={clsx(INPUT, "mt-1 font-mono")} />
        </label>
        <label className="text-[0.86em] text-muted">
          ProxyJump (optional)
          <input value={c.proxyJump} onChange={(e) => setC({ ...c, proxyJump: e.target.value })} placeholder="bastion@jump.example.com" className={clsx(INPUT, "mt-1 font-mono")} />
        </label>
        <label className="col-span-2 text-[0.86em] text-muted">
          Standard-Arbeitsordner auf dem Server (optional)
          <input value={c.remoteCwd} onChange={(e) => setC({ ...c, remoteCwd: e.target.value })} placeholder="~/workspace oder /workspace" className={clsx(INPUT, "mt-1 font-mono")} />
        </label>
      </div>
      <div className="flex items-center justify-between rounded-lg border border-line bg-panel px-3 py-2">
        <div>
          <div className="text-[0.9em] font-medium">Als Worker für Agenten freigeben</div>
          <div className="text-[0.8em] text-muted">Erlaubt der Master-Session und autonomen Agenten, Befehle über ssh_exec auf diesem Server auszuführen.</div>
        </div>
        <Switch checked={c.workerEnabled} onChange={(workerEnabled) => setC({ ...c, workerEnabled })} />
      </div>
      {error && <div className="text-[0.86em] text-bad selectable">{error}</div>}
      <div className="flex gap-2">
        <Button size="sm" variant="primary" disabled={busy || !c.host.trim()} onClick={() => void submit()}>
          {busy ? <Spinner /> : <HardDrive className="h-3.5 w-3.5" />} Speichern
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Abbrechen
        </Button>
      </div>
    </div>
  );
}
