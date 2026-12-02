import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ExternalLink,
  FileCode,
  Globe,
  Home,
  Maximize2,
  Monitor,
  Plus,
  RefreshCw,
  Send,
  Server,
  Shield,
  Smartphone,
  Star,
  Tablet,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { api } from "../../lib/acp";
import { useStore } from "../../lib/store";
import { Button, IconButton, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Spinner, Tip, clsx } from "../ui";

// ---------- Typen ----------

export interface LocalPort {
  port: number;
  url: string;
  label: string;
  title: string | null;
  source: string;
}

export interface PageSnapshot {
  url: string;
  status: number;
  title: string | null;
  contentType: string;
  text: string;
}

interface BrowserTab {
  id: string;
  title: string;
  target: string;
  history: string[];
  historyIndex: number;
  proxy: boolean;
}

interface BookmarkEntry {
  url: string;
  title: string;
  addedAt: number;
}

type ViewportId = "full" | "desktop" | "tablet" | "mobile";
type ZoomLevel = 0.75 | 1 | 1.25;

// ---------- Konstanten ----------

const BOOKMARKS_KEY = "brise:browser-bookmarks";

const VIEWPORTS: { id: ViewportId; label: string; width: number | null; icon: typeof Monitor }[] = [
  { id: "full", label: "Vollbild (100%)", width: null, icon: Maximize2 },
  { id: "desktop", label: "Desktop (1280px)", width: 1280, icon: Monitor },
  { id: "tablet", label: "Tablet (768px)", width: 768, icon: Tablet },
  { id: "mobile", label: "Mobil (390px)", width: 390, icon: Smartphone },
];

const ZOOMS: ZoomLevel[] = [0.75, 1, 1.25];

const QUICK_SHORTCUTS: { label: string; hint: string; url: string }[] = [
  { label: "Dev-Server", hint: "localhost:3000", url: "http://localhost:3000" },
  { label: "Vite", hint: "localhost:5173", url: "http://localhost:5173" },
  { label: "Unsloth Studio", hint: "localhost:8888", url: "http://localhost:8888" },
  { label: "Backend / API", hint: "localhost:8000", url: "http://localhost:8000" },
];

// ---------- URL-Hilfsfunktionen ----------

let tabCounter = 0;
const nextTabId = () => `btab-${++tabCounter}`;

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function isProjectHtmlFile(value: string): boolean {
  return !!value && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value) && /\.html?$/i.test(value);
}

function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  if (h === "::1" || h === "0.0.0.0") return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (/^192\.168(?:\.\d{1,3}){2}$/.test(h)) return true;
  if (/^10(?:\.\d{1,3}){3}$/.test(h)) return true;
  if (/^172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}$/.test(h)) return true;
  return false;
}

function isLocalUrl(value: string): boolean {
  if (!isHttpUrl(value)) return false;
  try {
    return isLocalHostname(new URL(value).hostname);
  } catch {
    return false;
  }
}

/** Normalisiert Benutzereingaben: Ports, lokale Adressen, LAN-IPs, Domains und Projekt-HTML-Dateien. */
function normalizeTarget(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  // Bereits vollständige http(s)-URL
  if (/^https?:\/\//i.test(trimmed)) return trimmed;

  // Reine Portnummer, optional mit Pfad (z. B. "5173" oder "3000/app")
  if (/^\d{1,5}(?:[/?#].*)?$/.test(trimmed)) {
    const portNum = Number.parseInt(trimmed, 10);
    if (portNum >= 1 && portNum <= 65535) {
      return `http://localhost:${trimmed}`;
    }
  }

  // Lokale Hosts & private Netzwerke ohne Schema
  if (
    /^localhost(?::\d+)?(?:[/?#].*)?$/i.test(trimmed) ||
    /^127(?:\.\d{1,3}){3}(?::\d+)?(?:[/?#].*)?$/.test(trimmed) ||
    /^0\.0\.0\.0(?::\d+)?(?:[/?#].*)?$/.test(trimmed) ||
    /^\[::1\](?::\d+)?(?:[/?#].*)?$/.test(trimmed) ||
    /^192\.168(?:\.\d{1,3}){2}(?::\d+)?(?:[/?#].*)?$/.test(trimmed) ||
    /^10(?:\.\d{1,3}){3}(?::\d+)?(?:[/?#].*)?$/.test(trimmed) ||
    /^172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}(?::\d+)?(?:[/?#].*)?$/.test(trimmed)
  ) {
    return `http://${trimmed}`;
  }

  // Relative HTML-Datei im Projekt (z. B. "index.html", "dist/index.html", "./demo.html")
  if (/\.html?$/i.test(trimmed)) {
    const looksLikeDomainPath =
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?::\d+)?\//i.test(trimmed) &&
      !trimmed.startsWith("./") &&
      !trimmed.startsWith("../");
    if (!looksLikeDomainPath) {
      return trimmed.replace(/^\.\//, "");
    }
  }

  // Sonstige Schemata beibehalten
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;

  // Reguläre Domain -> HTTPS
  return `https://${trimmed}`;
}

function defaultProxyFor(target: string): boolean {
  if (!target || isProjectHtmlFile(target)) return false;
  if (isLocalUrl(target)) return false;
  return isHttpUrl(target);
}

function deriveTitle(target: string, fallback?: string): string {
  if (fallback && fallback.trim()) return fallback.trim();
  if (!target) return "Neuer Tab";
  if (isProjectHtmlFile(target)) {
    return target.split(/[\\/]/).filter(Boolean).pop() ?? target;
  }
  try {
    const u = new URL(target);
    const host = u.host.replace(/^www\./i, "");
    const path = u.pathname && u.pathname !== "/" ? u.pathname : "";
    return `${host}${path}`;
  } catch {
    return target;
  }
}

function createTab(initialTarget = "", title?: string): BrowserTab {
  const normalized = normalizeTarget(initialTarget);
  return {
    id: nextTabId(),
    title: deriveTitle(normalized, title),
    target: normalized,
    history: normalized ? [normalized] : [],
    historyIndex: normalized ? 0 : -1,
    proxy: defaultProxyFor(normalized),
  };
}

function loadBookmarks(): BookmarkEntry[] {
  try {
    const raw = localStorage.getItem(BOOKMARKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (b): b is BookmarkEntry =>
        typeof b === "object" &&
        b !== null &&
        typeof (b as BookmarkEntry).url === "string" &&
        typeof (b as BookmarkEntry).title === "string",
    );
  } catch {
    return [];
  }
}

function saveBookmarks(items: BookmarkEntry[]) {
  try {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(items));
  } catch {
    /* localStorage optional */
  }
}

function stripTagsQuick(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------- Komponente ----------

/** Eingebauter Codex-ähnlicher Browser mit Tabs, Proxy-Modus, Viewport-Presets und Live-Portscan. */
export function BrowserPanel({ cwd }: { cwd: string }) {
  const previewUrl = useStore((s) => s.previewUrl);
  const insertIntoComposer = useStore((s) => s.insertIntoComposer);
  const activeSessionId = useStore((s) => s.activeSessionId);
  // Nur die primitive Anzahl abgeschlossener Datei-Edits abonnieren (kein 20-Hz-Re-Render beim Streaming).
  const completedEditsCount = useStore((s) => {
    const sess = s.activeSessionId ? s.sessions[s.activeSessionId] : undefined;
    if (!sess) return 0;
    let count = 0;
    for (const item of sess.items) {
      if (
        item.type === "tool" &&
        item.status === "completed" &&
        (item.diffs.length > 0 || item.kind === "edit" || item.kind === "delete" || item.kind === "move")
      ) {
        count += Math.max(1, item.diffs.length);
      }
    }
    return count;
  });

  const [tabs, setTabs] = useState<BrowserTab[]>(() => [createTab(previewUrl)]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0].id);
  const [draft, setDraft] = useState<string>(() => normalizeTarget(previewUrl));
  const [reloadSeq, setReloadSeq] = useState(0);

  const [viewport, setViewport] = useState<ViewportId>("full");
  const [zoom, setZoom] = useState<ZoomLevel>(1);
  const [autoReload, setAutoReload] = useState(true);

  const [ports, setPorts] = useState<LocalPort[]>([]);
  const [scanningPorts, setScanningPorts] = useState(false);
  const [bookmarks, setBookmarks] = useState<BookmarkEntry[]>(() => loadBookmarks());

  const [resolvedSrc, setResolvedSrc] = useState<string>("");
  const [srcDoc, setSrcDoc] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string>("");
  const [frameLoading, setFrameLoading] = useState(false);

  const [sendingToAgent, setSendingToAgent] = useState(false);
  const [sentToAgent, setSentToAgent] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const addressInputRef = useRef<HTMLInputElement>(null);
  const lastSyncedPreviewRef = useRef<string>(normalizeTarget(previewUrl));
  const tabsRef = useRef<BrowserTab[]>(tabs);
  const activeTabIdRef = useRef<string>(activeTabId);
  const mountedRef = useRef(true);
  const sentTimerRef = useRef<number | null>(null);
  tabsRef.current = tabs;
  activeTabIdRef.current = activeTabId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (sentTimerRef.current != null) window.clearTimeout(sentTimerRef.current);
    };
  }, []);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId],
  );

  // Adressleiste synchron halten, wenn der Tab oder das Ziel wechselt
  useEffect(() => {
    setDraft(activeTab.target);
  }, [activeTab.id, activeTab.target]);

  // Lokale Ports & SSH-Tunnel scannen
  const scanPorts = useCallback(async () => {
    setScanningPorts(true);
    try {
      const found = await invoke<LocalPort[]>("browser_scan_ports");
      if (mountedRef.current) setPorts(found);
    } catch {
      if (mountedRef.current) setPorts([]);
    } finally {
      if (mountedRef.current) setScanningPorts(false);
    }
  }, []);

  useEffect(() => {
    void scanPorts();
  }, [scanPorts]);

  // Tab-Titel automatisch mit erkannten Port-Titeln anreichern
  useEffect(() => {
    if (!ports.length) return;
    setTabs((prev) =>
      prev.map((tab) => {
        if (!tab.target) return tab;
        const match = ports.find((p) => p.url === tab.target || `${p.url}/` === tab.target);
        if (match?.title && tab.title === deriveTitle(tab.target)) {
          return { ...tab, title: match.title };
        }
        return tab;
      }),
    );
  }, [ports]);

  // Store-previewUrl beobachten (z. B. Klick auf localhost-Link im Chat oder brise_browser_open)
  useEffect(() => {
    const incoming = normalizeTarget(previewUrl);
    if (!incoming || incoming === lastSyncedPreviewRef.current) return;
    lastSyncedPreviewRef.current = incoming;

    const currentTabs = tabsRef.current;
    const existing = currentTabs.find((t) => t.target === incoming);
    if (existing) {
      setActiveTabId(existing.id);
      setReloadSeq((n) => n + 1);
      return;
    }

    const current = currentTabs.find((t) => t.id === activeTabIdRef.current) ?? currentTabs[0];
    if (current && !current.target) {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === current.id
            ? {
                ...t,
                target: incoming,
                title: deriveTitle(incoming),
                history: [...t.history.slice(0, t.historyIndex + 1), incoming],
                historyIndex: t.historyIndex + 1,
                proxy: defaultProxyFor(incoming),
              }
            : t,
        ),
      );
      setReloadSeq((n) => n + 1);
      return;
    }

    const fresh = createTab(incoming);
    setTabs((prev) => [...prev, fresh]);
    setActiveTabId(fresh.id);
  }, [previewUrl]);

  const syncStorePreview = useCallback((target: string) => {
    lastSyncedPreviewRef.current = target;
    if (useStore.getState().previewUrl !== target) {
      useStore.setState({ previewUrl: target });
    }
  }, []);

  // Navigation innerhalb des aktiven Tabs
  const navigateTo = useCallback(
    (rawTarget: string, opts?: { title?: string; newTab?: boolean }) => {
      const normalized = normalizeTarget(rawTarget);
      setStatusNotice(null);

      if (opts?.newTab) {
        const fresh = createTab(normalized, opts.title);
        setTabs((prev) => [...prev, fresh]);
        setActiveTabId(fresh.id);
        syncStorePreview(normalized);
        return;
      }

      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== activeTab.id) return tab;
          const sameAsCurrent = tab.target === normalized;
          const nextHistory = sameAsCurrent
            ? tab.history
            : [...tab.history.slice(0, tab.historyIndex + 1), normalized];
          const nextIndex = sameAsCurrent ? tab.historyIndex : nextHistory.length - 1;
          return {
            ...tab,
            target: normalized,
            title: deriveTitle(normalized, opts?.title),
            history: nextHistory,
            historyIndex: nextIndex,
            proxy: sameAsCurrent ? tab.proxy : defaultProxyFor(normalized),
          };
        }),
      );
      syncStorePreview(normalized);
      setReloadSeq((n) => n + 1);
    },
    [activeTab.id, syncStorePreview],
  );

  const goBack = useCallback(() => {
    if (activeTab.historyIndex <= 0) return;
    const nextIdx = activeTab.historyIndex - 1;
    const nextTarget = activeTab.history[nextIdx] ?? "";
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTab.id
          ? {
              ...t,
              target: nextTarget,
              title: deriveTitle(nextTarget),
              historyIndex: nextIdx,
              proxy: defaultProxyFor(nextTarget),
            }
          : t,
      ),
    );
    syncStorePreview(nextTarget);
    setReloadSeq((n) => n + 1);
  }, [activeTab, syncStorePreview]);

  const goForward = useCallback(() => {
    if (activeTab.historyIndex >= activeTab.history.length - 1) return;
    const nextIdx = activeTab.historyIndex + 1;
    const nextTarget = activeTab.history[nextIdx] ?? "";
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTab.id
          ? {
              ...t,
              target: nextTarget,
              title: deriveTitle(nextTarget),
              historyIndex: nextIdx,
              proxy: defaultProxyFor(nextTarget),
            }
          : t,
      ),
    );
    syncStorePreview(nextTarget);
    setReloadSeq((n) => n + 1);
  }, [activeTab, syncStorePreview]);

  const addTab = useCallback(() => {
    const fresh = createTab("");
    setTabs((prev) => [...prev, fresh]);
    setActiveTabId(fresh.id);
    syncStorePreview("");
    requestAnimationFrame(() => addressInputRef.current?.focus());
  }, [syncStorePreview]);

  const closeTab = useCallback(
    (id: string) => {
      const prev = tabsRef.current;
      if (prev.length <= 1) {
        const reset = createTab("");
        setTabs([reset]);
        setActiveTabId(reset.id);
        syncStorePreview("");
        return;
      }
      const idx = prev.findIndex((t) => t.id === id);
      const nextTabs = prev.filter((t) => t.id !== id);
      setTabs(nextTabs);
      if (id === activeTabIdRef.current) {
        const fallback = nextTabs[Math.max(0, idx - 1)] ?? nextTabs[0];
        setActiveTabId(fallback.id);
        syncStorePreview(fallback.target);
      }
    },
    [syncStorePreview],
  );

  const selectTab = useCallback(
    (tab: BrowserTab) => {
      setActiveTabId(tab.id);
      syncStorePreview(tab.target);
    },
    [syncStorePreview],
  );

  const toggleProxy = useCallback(() => {
    if (!isHttpUrl(activeTab.target)) return;
    setTabs((prev) =>
      prev.map((t) => (t.id === activeTab.id ? { ...t, proxy: !t.proxy } : t)),
    );
    setReloadSeq((n) => n + 1);
  }, [activeTab.id, activeTab.target]);

  // Zielinhalt laden (Proxy-URL, direkte URL oder lokale Projekt-HTML-Datei)
  useEffect(() => {
    let cancelled = false;
    const target = activeTab.target;

    setLoadError("");
    setResolvedSrc("");
    setSrcDoc(null);

    if (!target) {
      setFrameLoading(false);
      return;
    }

    if (isProjectHtmlFile(target)) {
      if (!cwd) {
        setLoadError("Kein aktives Projekt gewählt, um lokale HTML-Dateien zu laden.");
        setFrameLoading(false);
        return;
      }
      setFrameLoading(true);
      api
        .readFile(cwd, target)
        .then((content) => {
          if (cancelled) return;
          setSrcDoc(content);
          setFrameLoading(false);
        })
        .catch((err) => {
          if (cancelled) return;
          setLoadError(`Datei konnte nicht geladen werden: ${String(err)}`);
          setFrameLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }

    if (isHttpUrl(target)) {
      setFrameLoading(true);
      if (activeTab.proxy) {
        invoke<string>("browser_proxy_url", { url: target })
          .then((proxyUrl) => {
            if (cancelled) return;
            setResolvedSrc(proxyUrl);
          })
          .catch((err) => {
            if (cancelled) return;
            setLoadError(`Proxy-Fehler: ${String(err)}`);
            setFrameLoading(false);
          });
      } else {
        setResolvedSrc(target);
      }
      return () => {
        cancelled = true;
      };
    }

    setLoadError("Nicht unterstützte Adresse. Bitte eine http(s)-URL oder eine .html-Datei angeben.");
    setFrameLoading(false);
    return () => {
      cancelled = true;
    };
  }, [activeTab.target, activeTab.proxy, cwd, reloadSeq]);

  // Auto-Reload: überwacht abgeschlossene Datei-Änderungen der aktiven Session
  const prevSessionRef = useRef<string | null>(activeSessionId);
  const prevEditsRef = useRef<number>(completedEditsCount);

  useEffect(() => {
    if (prevSessionRef.current !== activeSessionId) {
      prevSessionRef.current = activeSessionId;
      prevEditsRef.current = completedEditsCount;
      return;
    }
    if (completedEditsCount <= prevEditsRef.current) {
      prevEditsRef.current = completedEditsCount;
      return;
    }
    prevEditsRef.current = completedEditsCount;

    if (!autoReload) return;
    if (!activeTab.target) return;
    if (!isLocalUrl(activeTab.target) && !isProjectHtmlFile(activeTab.target)) return;

    const timer = window.setTimeout(() => {
      setReloadSeq((n) => n + 1);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [completedEditsCount, activeSessionId, autoReload, activeTab.target]);

  // Lesezeichen
  const isBookmarked = useMemo(
    () => !!activeTab.target && bookmarks.some((b) => b.url === activeTab.target),
    [bookmarks, activeTab.target],
  );

  const toggleBookmark = useCallback(() => {
    if (!activeTab.target) return;
    setBookmarks((prev) => {
      const exists = prev.some((b) => b.url === activeTab.target);
      const next = exists
        ? prev.filter((b) => b.url !== activeTab.target)
        : [{ url: activeTab.target, title: activeTab.title || deriveTitle(activeTab.target), addedAt: Date.now() }, ...prev];
      saveBookmarks(next);
      return next;
    });
  }, [activeTab.target, activeTab.title]);

  const removeBookmark = useCallback((url: string) => {
    setBookmarks((prev) => {
      const next = prev.filter((b) => b.url !== url);
      saveBookmarks(next);
      return next;
    });
  }, []);

  // Snapshot an Agent senden
  const sendToAgent = useCallback(async () => {
    if (!activeTab.target || sendingToAgent) return;
    setSendingToAgent(true);
    setStatusNotice(null);
    try {
      if (isProjectHtmlFile(activeTab.target)) {
        const raw = srcDoc ?? (cwd ? await api.readFile(cwd, activeTab.target) : "");
        const excerpt = stripTagsQuick(raw).slice(0, 1400);
        const msg = [
          `Browser-Vorschau (@${activeTab.target}):`,
          excerpt ? `\n${excerpt}${excerpt.length >= 1400 ? " …" : ""}` : "",
        ]
          .join("")
          .trim();
        insertIntoComposer(msg);
      } else {
        const snap = await invoke<PageSnapshot>("browser_snapshot", { url: activeTab.target });
        if (snap.title) {
          setTabs((prev) => prev.map((t) => (t.id === activeTab.id ? { ...t, title: snap.title ?? t.title } : t)));
        }
        const cleanText = snap.text.trim().slice(0, 1600);
        const lines = [
          `Aktuelle Browser-Seite: ${snap.url}`,
          snap.title ? `Titel: ${snap.title}` : null,
          `Status: HTTP ${snap.status}`,
          cleanText ? `\nAuszug:\n${cleanText}${snap.text.length > 1600 ? " …" : ""}` : null,
        ].filter(Boolean);
        insertIntoComposer(lines.join("\n"));
      }
      setSentToAgent(true);
      if (sentTimerRef.current != null) window.clearTimeout(sentTimerRef.current);
      sentTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setSentToAgent(false);
      }, 1800);
    } catch (err) {
      setStatusNotice(`Snapshot fehlgeschlagen: ${String(err)}`);
    } finally {
      setSendingToAgent(false);
    }
  }, [activeTab.id, activeTab.target, cwd, insertIntoComposer, sendingToAgent, srcDoc]);

  const currentViewport = VIEWPORTS.find((v) => v.id === viewport) ?? VIEWPORTS[0];
  const canGoBack = activeTab.historyIndex > 0;
  const canGoForward = activeTab.historyIndex < activeTab.history.length - 1;
  const targetIsHttp = isHttpUrl(activeTab.target);
  const targetIsFile = isProjectHtmlFile(activeTab.target);
  const targetIsLocal = isLocalUrl(activeTab.target);

  return (
    <div className="flex h-full flex-col bg-bg text-fg">
      {/* 1. Tab-Leiste */}
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line bg-sidebar px-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab.id;
            const tabIsFile = isProjectHtmlFile(tab.target);
            return (
              <div
                key={tab.id}
                onClick={() => selectTab(tab)}
                role="tab"
                aria-selected={isActive}
                title={tab.target || "Neuer Tab"}
                className={clsx(
                  "group flex h-7 max-w-[190px] min-w-[96px] shrink-0 items-center gap-1.5 rounded-lg border px-2 text-[0.82em] transition-colors",
                  isActive
                    ? "border-line-strong bg-elev text-fg shadow-soft"
                    : "border-transparent text-muted hover:bg-hover hover:text-fg",
                )}
              >
                {!tab.target ? (
                  <Home className="h-3.5 w-3.5 shrink-0 text-muted" />
                ) : tabIsFile ? (
                  <FileCode className="h-3.5 w-3.5 shrink-0 text-accent" />
                ) : tab.proxy ? (
                  <Shield className="h-3.5 w-3.5 shrink-0 text-accent" />
                ) : (
                  <Globe className="h-3.5 w-3.5 shrink-0 text-muted" />
                )}
                <span className="min-w-0 flex-1 truncate">{tab.title}</span>
                <button
                  type="button"
                  aria-label="Tab schließen"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  className={clsx(
                    "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted transition-colors hover:bg-active hover:text-fg",
                    isActive ? "opacity-75 hover:opacity-100" : "opacity-0 group-hover:opacity-100",
                  )}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
        <IconButton label="Neuer Tab" size="sm" onClick={addTab} className="shrink-0">
          <Plus className="h-3.5 w-3.5" />
        </IconButton>
      </div>

      {/* 2. Navigations- & Adressleiste */}
      <div className="flex shrink-0 items-center gap-1 border-b border-line bg-panel px-2 py-1.5">
        <IconButton label="Zurück" size="sm" disabled={!canGoBack} onClick={goBack}>
          <ArrowLeft className="h-3.5 w-3.5" />
        </IconButton>
        <IconButton label="Vorwärts" size="sm" disabled={!canGoForward} onClick={goForward}>
          <ArrowRight className="h-3.5 w-3.5" />
        </IconButton>
        <IconButton
          label={activeTab.target ? "Neu laden" : "Server neu scannen"}
          size="sm"
          onClick={() => {
            if (activeTab.target) setReloadSeq((n) => n + 1);
            else void scanPorts();
          }}
        >
          <RefreshCw className={clsx("h-3.5 w-3.5", (frameLoading || scanningPorts) && "animate-spin")} />
        </IconButton>
        <IconButton
          label="Startseite"
          size="sm"
          active={!activeTab.target}
          onClick={() => navigateTo("")}
        >
          <Home className="h-3.5 w-3.5" />
        </IconButton>

        <form
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-line bg-elev px-2 focus-within:border-accent"
          onSubmit={(e) => {
            e.preventDefault();
            navigateTo(draft);
          }}
        >
          {targetIsFile ? (
            <FileCode className="h-3.5 w-3.5 shrink-0 text-accent" />
          ) : activeTab.proxy && targetIsHttp ? (
            <Shield className="h-3.5 w-3.5 shrink-0 text-accent" />
          ) : (
            <Globe className="h-3.5 w-3.5 shrink-0 text-muted" />
          )}
          <input
            ref={addressInputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            placeholder="localhost:3000, Port (z. B. 5173), URL oder index.html"
            spellCheck={false}
            className="h-7 min-w-0 flex-1 bg-transparent font-mono text-[0.83em] text-fg outline-none placeholder:font-sans placeholder:text-muted"
          />
          {draft && (
            <button
              type="button"
              aria-label="Eingabe leeren"
              onClick={() => {
                setDraft("");
                addressInputRef.current?.focus();
              }}
              className="inline-flex h-4 w-4 items-center justify-center rounded text-muted hover:text-fg"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </form>

        <IconButton
          label="Proxy-Modus: umgeht Einbettungssperren (X-Frame-Options)"
          size="sm"
          disabled={!targetIsHttp}
          active={targetIsHttp && activeTab.proxy}
          onClick={toggleProxy}
          className={clsx(targetIsHttp && activeTab.proxy && "text-accent")}
        >
          <Shield className="h-3.5 w-3.5" />
        </IconButton>

        <IconButton
          label={isBookmarked ? "Lesezeichen entfernen" : "Als Lesezeichen speichern"}
          size="sm"
          disabled={!activeTab.target}
          active={isBookmarked}
          onClick={toggleBookmark}
          className={clsx(isBookmarked && "text-warn")}
        >
          <Star className={clsx("h-3.5 w-3.5", isBookmarked && "fill-current")} />
        </IconButton>

        <Tip label="An Agent senden (Seiteninhalt in den Chat übernehmen)">
          <Button
            variant="subtle"
            size="sm"
            disabled={!activeTab.target || sendingToAgent}
            onClick={() => void sendToAgent()}
            className="h-7 px-2 text-[0.8em]"
          >
            {sendingToAgent ? (
              <Spinner className="h-3.5 w-3.5" />
            ) : sentToAgent ? (
              <Check className="h-3.5 w-3.5 text-ok" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">{sentToAgent ? "Gesendet" : "An Agent"}</span>
          </Button>
        </Tip>

        <IconButton
          label="Im externen Browser öffnen"
          size="sm"
          disabled={!targetIsHttp}
          onClick={() => {
            if (targetIsHttp) void openUrl(activeTab.target);
          }}
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </IconButton>
      </div>

      {/* 3. Viewport-, Zoom-, Auto-Reload- & Port-Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-panel/70 px-2.5 py-1 text-[0.8em]">
        {/* Viewport-Presets */}
        <div className="inline-flex items-center rounded-lg border border-line bg-elev p-0.5">
          {VIEWPORTS.map((vp) => {
            const Icon = vp.icon;
            const selected = viewport === vp.id;
            return (
              <Tip key={vp.id} label={vp.label}>
                <button
                  type="button"
                  onClick={() => setViewport(vp.id)}
                  className={clsx(
                    "inline-flex h-6 items-center gap-1 rounded-md px-1.5 transition-colors",
                    selected ? "bg-active text-fg font-medium" : "text-muted hover:text-fg",
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                </button>
              </Tip>
            );
          })}
        </div>

        {/* Zoom-Stufen */}
        <div className="inline-flex items-center rounded-lg border border-line bg-elev p-0.5 font-mono text-[0.92em]">
          {ZOOMS.map((z) => (
            <button
              key={z}
              type="button"
              onClick={() => setZoom(z)}
              className={clsx(
                "h-6 rounded-md px-1.5 tabular-nums transition-colors",
                zoom === z ? "bg-active text-fg font-medium" : "text-muted hover:text-fg",
              )}
            >
              {Math.round(z * 100)}%
            </button>
          ))}
        </div>

        {/* Auto-Reload */}
        <Tip label="Lädt lokale Seiten und HTML-Dateien automatisch neu, sobald der Agent Dateien ändert">
          <button
            type="button"
            onClick={() => setAutoReload((v) => !v)}
            className={clsx(
              "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 transition-colors",
              autoReload
                ? "border-accent/40 bg-accent-soft text-accent"
                : "border-line bg-elev text-muted hover:bg-hover hover:text-fg",
            )}
          >
            <Zap className="h-3 w-3" />
            <span>Auto-Reload</span>
            <span className={clsx("h-1.5 w-1.5 rounded-full", autoReload ? "bg-ok" : "bg-line-strong")} />
          </button>
        </Tip>

        <div className="flex-1" />

        {/* Erkannte lokale Ports Quick-Jump Pill */}
        <Menu>
          <MenuTrigger asChild>
            <button
              type="button"
              className={clsx(
                "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 transition-colors",
                ports.length > 0
                  ? "border-ok/35 bg-ok-soft text-ok hover:opacity-90"
                  : "border-line bg-elev text-muted hover:bg-hover hover:text-fg",
              )}
            >
              <span
                className={clsx(
                  "h-1.5 w-1.5 rounded-full",
                  ports.length > 0 ? "bg-ok pulse-dot" : "bg-muted",
                )}
              />
              <span className="tabular-nums font-medium">
                {ports.length === 1 ? "1 Server" : `${ports.length} Server`}
              </span>
              <ChevronDown className="h-3 w-3 opacity-70" />
            </button>
          </MenuTrigger>
          <MenuContent align="end" className="min-w-[260px]">
            <MenuLabel>Lokale Server &amp; SSH-Tunnel</MenuLabel>
            {ports.length === 0 ? (
              <div className="px-2.5 py-2 text-[0.86em] text-muted">
                Keine laufenden Ports erkannt.
              </div>
            ) : (
              ports.map((p) => (
                <MenuItem
                  key={`${p.source}-${p.port}`}
                  icon={<Server className="h-4 w-4" />}
                  hint={p.source === "ssh-tunnel" ? "SSH-Tunnel" : `:${p.port}`}
                  description={p.title ? `${p.label} · ${p.url}` : p.url}
                  onSelect={() => navigateTo(p.url, { title: p.title ?? p.label })}
                >
                  {p.title ?? p.label}
                </MenuItem>
              ))
            )}
            <MenuSeparator />
            <MenuItem
              icon={<RefreshCw className={clsx("h-4 w-4", scanningPorts && "animate-spin")} />}
              onSelect={() => void scanPorts()}
            >
              Ports neu scannen
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>

      {/* Optionaler Status-Hinweis (z. B. Snapshot-Fehler) */}
      {statusNotice && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-warn-soft px-3 py-1.5 text-[0.82em] text-warn">
          <span className="truncate">{statusNotice}</span>
          <button
            type="button"
            onClick={() => setStatusNotice(null)}
            className="shrink-0 rounded p-0.5 hover:bg-black/10"
            aria-label="Hinweis schließen"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* 4. Hauptbereich: Startseite oder Iframe */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {!activeTab.target ? (
          <StartPage
            ports={ports}
            scanningPorts={scanningPorts}
            bookmarks={bookmarks}
            onRefreshPorts={() => void scanPorts()}
            onOpen={(url, title) => navigateTo(url, { title })}
            onRemoveBookmark={removeBookmark}
          />
        ) : loadError ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-line bg-elev text-bad">
              <Globe className="h-5 w-5" />
            </div>
            <div className="max-w-md space-y-1">
              <div className="font-medium text-fg">Seite konnte nicht geladen werden</div>
              <p className="text-[0.88em] text-muted">{loadError}</p>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => setReloadSeq((n) => n + 1)}>
                <RefreshCw className="h-3.5 w-3.5" /> Erneut versuchen
              </Button>
              {targetIsHttp && (
                <Button variant="ghost" size="sm" onClick={() => void openUrl(activeTab.target)}>
                  <ExternalLink className="h-3.5 w-3.5" /> Im Browser öffnen
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex h-full flex-col">
            <div
              className={clsx(
                "relative min-h-0 flex-1",
                currentViewport.width !== null
                  ? "overflow-auto bg-sidebar p-4"
                  : zoom !== 1
                    ? "overflow-auto bg-white"
                    : "overflow-hidden bg-white",
              )}
            >
              {currentViewport.width !== null ? (
                <div
                  className="mx-auto flex h-full min-h-[420px] flex-col overflow-hidden rounded-xl border border-line-strong bg-elev shadow-soft"
                  style={{ width: `${Math.round(currentViewport.width * zoom)}px` }}
                >
                  <div className="flex h-7 shrink-0 items-center justify-between border-b border-line bg-panel px-3 text-[0.76em] text-muted">
                    <span className="font-medium text-fg-2">{currentViewport.label.split(" ")[0]}</span>
                    <span className="font-mono tabular-nums">
                      {currentViewport.width} × 100%
                      {zoom !== 1 ? ` · ${Math.round(zoom * 100)}%` : ""}
                    </span>
                  </div>
                  <div className="relative min-h-0 flex-1 overflow-hidden bg-white">
                    <BrowserFrame
                      frameKey={`${activeTab.id}-${resolvedSrc || "doc"}-${reloadSeq}`}
                      src={targetIsFile ? undefined : resolvedSrc}
                      srcDoc={targetIsFile ? srcDoc ?? undefined : undefined}
                      isFile={targetIsFile}
                      zoom={zoom}
                      widthPx={currentViewport.width}
                      onLoad={() => setFrameLoading(false)}
                    />
                  </div>
                </div>
              ) : (
                <BrowserFrame
                  frameKey={`${activeTab.id}-${resolvedSrc || "doc"}-${reloadSeq}`}
                  src={targetIsFile ? undefined : resolvedSrc}
                  srcDoc={targetIsFile ? srcDoc ?? undefined : undefined}
                  isFile={targetIsFile}
                  zoom={zoom}
                  widthPx={null}
                  onLoad={() => setFrameLoading(false)}
                />
              )}
            </div>

            {/* Dezente Statuszeile mit Proxy/Direkt-Schnellwechsel */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line bg-panel px-3 py-1 text-[0.78em] text-muted">
              <div className="flex min-w-0 items-center gap-2">
                {targetIsFile ? (
                  <>
                    <FileCode className="h-3.5 w-3.5 shrink-0 text-accent" />
                    <span className="truncate font-mono">{activeTab.target}</span>
                  </>
                ) : activeTab.proxy ? (
                  <>
                    <Shield className="h-3.5 w-3.5 shrink-0 text-accent" />
                    <span className="truncate">
                      Proxy-Modus aktiv (Einbettungssperren umgangen)
                    </span>
                  </>
                ) : (
                  <>
                    <Globe className="h-3.5 w-3.5 shrink-0 text-muted" />
                    <span className="truncate">
                      {targetIsLocal
                        ? "Direktverbindung zu lokalem Server"
                        : "Direktmodus – bleibt die Seite leer, aktiviere den Proxy-Modus"}
                    </span>
                  </>
                )}
              </div>
              {targetIsHttp && (
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={toggleProxy}
                    className="font-medium text-accent hover:underline"
                  >
                    {activeTab.proxy ? "Direkt laden" : "Mit Proxy laden"}
                  </button>
                  <span className="text-line-strong">·</span>
                  <button
                    type="button"
                    onClick={() => void openUrl(activeTab.target)}
                    className="hover:text-fg hover:underline"
                  >
                    Extern öffnen
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- Iframe-Renderer ----------

function BrowserFrame({
  frameKey,
  src,
  srcDoc,
  isFile,
  zoom,
  widthPx,
  onLoad,
}: {
  frameKey: string;
  src?: string;
  srcDoc?: string;
  isFile: boolean;
  zoom: ZoomLevel;
  widthPx: number | null;
  onLoad: () => void;
}) {
  if (!isFile && !src) {
    return (
      <div className="flex h-full items-center justify-center gap-2 bg-bg text-[0.88em] text-muted">
        <Spinner /> Lade Seite …
      </div>
    );
  }
  if (isFile && srcDoc === undefined) {
    return (
      <div className="flex h-full items-center justify-center gap-2 bg-bg text-[0.88em] text-muted">
        <Spinner /> Lese HTML-Datei …
      </div>
    );
  }

  const sandbox = isFile
    ? "allow-scripts allow-forms allow-popups allow-modals"
    : "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

  const style: CSSProperties =
    zoom === 1
      ? { width: widthPx ? `${widthPx}px` : "100%", height: "100%" }
      : {
          width: widthPx ? `${widthPx}px` : `${100 / zoom}%`,
          height: `${100 / zoom}%`,
          transform: `scale(${zoom})`,
          transformOrigin: "top left",
        };

  return (
    <iframe
      key={frameKey}
      title="Eingebauter Browser"
      src={isFile ? undefined : src}
      srcDoc={isFile ? srcDoc : undefined}
      sandbox={sandbox}
      onLoad={onLoad}
      style={style}
      className="block border-0 bg-white"
    />
  );
}

// ---------- Startseite (Neuer Tab) ----------

function StartPage({
  ports,
  scanningPorts,
  bookmarks,
  onRefreshPorts,
  onOpen,
  onRemoveBookmark,
}: {
  ports: LocalPort[];
  scanningPorts: boolean;
  bookmarks: BookmarkEntry[];
  onRefreshPorts: () => void;
  onOpen: (url: string, title?: string) => void;
  onRemoveBookmark: (url: string) => void;
}) {
  return (
    <div className="h-full overflow-y-auto bg-bg p-5">
      <div className="mx-auto max-w-2xl space-y-6">
        {/* Kopf */}
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-elev text-accent shadow-soft">
            <Globe className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-[1.08em] font-semibold text-fg">Eingebauter Browser</h2>
            <p className="text-[0.86em] text-muted">
              Prüfe laufende Dev-Server, SSH-Tunnel, lokale HTML-Dateien oder Dokumentationen direkt neben dem Chat.
            </p>
          </div>
        </div>

        {/* Lokale Server & SSH-Tunnel */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h3 className="text-[0.82em] font-semibold uppercase tracking-wide text-muted">
                Lokale Server &amp; SSH-Tunnel
              </h3>
              {ports.length > 0 && (
                <span className="rounded-full bg-ok-soft px-2 py-0.5 font-mono text-[0.75em] font-medium text-ok tabular-nums">
                  {ports.length} aktiv
                </span>
              )}
            </div>
            <Button variant="ghost" size="sm" onClick={onRefreshPorts} disabled={scanningPorts}>
              <RefreshCw className={clsx("h-3.5 w-3.5", scanningPorts && "animate-spin")} />
              Aktualisieren
            </Button>
          </div>

          {scanningPorts && ports.length === 0 ? (
            <div className="flex items-center gap-2 rounded-xl border border-line bg-elev px-4 py-5 text-[0.88em] text-muted">
              <Spinner /> Suche laufende lokale Server und SSH-Tunnel …
            </div>
          ) : ports.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line-strong bg-panel/60 px-4 py-5 text-center text-[0.86em] text-muted">
              Keine aktiven lokalen Server erkannt. Starte z. B. einen Dev-Server im Terminal oder gib oben eine Adresse bzw. Portnummer ein.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {ports.map((p) => (
                <button
                  key={`${p.source}-${p.port}`}
                  type="button"
                  onClick={() => onOpen(p.url, p.title ?? p.label)}
                  className="group flex items-start gap-3 rounded-xl border border-line bg-elev p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
                >
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-ok" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-fg">
                        {p.title || p.label}
                      </span>
                      {p.source === "ssh-tunnel" && (
                        <span className="shrink-0 rounded-md bg-accent-soft px-1.5 py-0.5 text-[0.72em] font-medium text-accent">
                          SSH-Tunnel
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[0.82em] text-muted">
                      <span className="rounded bg-panel px-1.5 py-px font-mono text-[0.92em] text-fg-2 border border-line">
                        :{p.port}
                      </span>
                      <span className="truncate">{p.title ? p.label : p.url}</span>
                    </div>
                  </div>
                  <ExternalLink className="mt-1 h-3.5 w-3.5 shrink-0 text-muted opacity-0 transition-opacity group-hover:opacity-100" />
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Lesezeichen */}
        <section className="space-y-2.5">
          <h3 className="text-[0.82em] font-semibold uppercase tracking-wide text-muted">
            Lesezeichen
          </h3>
          {bookmarks.length === 0 ? (
            <div className="rounded-xl border border-line bg-panel/50 px-4 py-3.5 text-[0.85em] text-muted">
              Noch keine Lesezeichen gespeichert. Klicke in der Adressleiste auf den Stern, um wichtige Seiten abzulegen.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {bookmarks.map((bm) => (
                <div
                  key={bm.url}
                  onClick={() => onOpen(bm.url, bm.title)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpen(bm.url, bm.title);
                    }
                  }}
                  className="group flex items-center gap-2.5 rounded-xl border border-line bg-elev px-3 py-2.5 transition-colors hover:border-line-strong hover:bg-hover"
                >
                  <Star className="h-3.5 w-3.5 shrink-0 fill-warn text-warn" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[0.9em] font-medium text-fg">{bm.title}</div>
                    <div className="truncate font-mono text-[0.78em] text-muted">{bm.url}</div>
                  </div>
                  <button
                    type="button"
                    aria-label="Lesezeichen löschen"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveBookmark(bm.url);
                    }}
                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted opacity-0 transition-opacity hover:bg-active hover:text-bad group-hover:opacity-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Schnellzugriff */}
        <section className="space-y-2.5">
          <h3 className="text-[0.82em] font-semibold uppercase tracking-wide text-muted">
            Schnellzugriff
          </h3>
          <div className="flex flex-wrap gap-2">
            {QUICK_SHORTCUTS.map((sc) => (
              <button
                key={sc.url}
                type="button"
                onClick={() => onOpen(sc.url, sc.label)}
                className="inline-flex items-center gap-2 rounded-xl border border-line bg-elev px-3 py-2 text-[0.85em] transition-colors hover:border-line-strong hover:bg-hover"
              >
                <span className="font-medium text-fg">{sc.label}</span>
                <span className="font-mono text-[0.88em] text-muted">{sc.hint}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
