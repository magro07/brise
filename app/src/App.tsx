import { handleShortcut } from "./lib/shortcuts";
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, type PermissionRequest } from "./lib/acp";
import { useStore } from "./lib/store";
import { Button, TooltipProvider, clsx } from "./components/ui";
import { TabBar } from "./components/layout/Tabs";
import { Sidebar } from "./components/layout/Sidebar";
import { Header } from "./components/layout/Header";
import { CommandPalette } from "./components/layout/CommandPalette";
import { Conversation } from "./components/chat/Conversation";
import { Composer } from "./components/composer/Composer";
import { GoalStrip, PermissionPrompt, TaskStrip } from "./components/composer/Pinned";
import { SidePanel } from "./components/panels/SidePanel";
import { TerminalPanel } from "./components/tools/Terminal";
import { Rail } from "./components/layout/Rail";
import { DraftHero, NoProject, StartScreen } from "./components/screens/Screens";
import { NewProjectDialog } from "./components/screens/NewProject";
import { getVersion } from "@tauri-apps/api/app";
import { TextPrompt, Tour } from "./components/screens/Tour";
import { ProfileDialog } from "./components/profile/ProfileDialog";
import { useProfile } from "./lib/profile";
import { initCollab } from "./lib/collab";
import { initPolicy } from "./lib/policy";
import { ShareDialog } from "./components/collab/ShareDialog";
import { JoinDialog } from "./components/collab/JoinDialog";
import { TeamDialog } from "./components/collab/TeamDialog";
import { GuestPane } from "./components/collab/GuestComposer";
import { useWindows } from "./lib/windows";
import { NewWorkDialog } from "./components/workbench/parts";
const SettingsView = lazy(() => import("./components/settings/Settings").then((m) => ({ default: m.SettingsView })));
const DesignView = lazy(() => import("./components/design/DesignView").then((m) => ({ default: m.DesignView })));
const PluginStoreView = lazy(() => import("./components/plugins/PluginStore").then((m) => ({ default: m.PluginStoreView })));
const ModStudioView = lazy(() => import("./components/modding/ModStudio").then((m) => ({ default: m.ModStudioView })));
const SwarmView = lazy(() => import("./components/swarm/SwarmView").then((m) => ({ default: m.SwarmView })));
const ModelView = lazy(() => import("./components/model3d/ModelView").then((m) => ({ default: m.ModelView })));
import { SecretPrompt } from "./components/secrets/SecretPrompt";
import { initSecrets, useSecretRequest } from "./lib/secrets";
import { initOrchestra } from "./lib/orchestra";
import { OrchStrip } from "./components/orchestra/Orchestra";
import { initComputer } from "./lib/computer";
import { initAutomations } from "./lib/automations";
import { useConnections } from "./lib/connections";
import { ComputerBanner } from "./components/computer/Computer";

/** Backend-Events abonnieren und einmal mit Vibe verbinden. */
function useBackend() {
  useEffect(() => {
    useProfile.getState().load();
    const s = useStore.getState;
    let disposed = false;
    const unlisten: (() => void)[] = [];
    Promise.all([
      listen<{ sessionId: string; update: unknown }>("acp:update", (e) => s().onUpdate(e.payload.sessionId, e.payload.update)),
      listen<{ key: string; request: PermissionRequest }>("acp:permission", (e) => s().onPermission(e.payload.key, e.payload.request)),
      listen<{ key: string; optionId: string | null }>("acp:permission-closed", (e) => s().onPermissionClosed(e.payload.key, e.payload.optionId)),
      listen<{ url: string }>("acp:login-url", (e) => useStore.setState((st) => ({ login: { ...st.login, url: e.payload.url } }))),
      listen<{ generation: number; backend?: string }>("acp:closed", (e) => s().onClosed(e.payload.generation, e.payload.backend)),
      listen<{ backend: string; status: { kind?: string; label?: string; detail?: string } }>("acp:backend-auth", (e) => s().onBackendAuth(e.payload.backend, e.payload.status)),
      listen<{ method: string; params: unknown }>("acp:notification", (e) => s().onNotification(e.payload.method, e.payload.params)),
      listen<{ stage: string; line: string }>("install:progress", (e) =>
        useStore.setState((st) => ({ install: { ...st.install, lines: [...st.install.lines.slice(-200), e.payload.line] } })),
      ),
      listen<{ settings: Record<string, unknown>; css: string }>("custom:changed", (e) => s().applyCustomization(e.payload)),
      listen<{ cwd: string; done: number; total: number }>("index:progress", (e) =>
        useStore.setState((st) => ({ indexing: { ...st.indexing, [e.payload.cwd]: { done: e.payload.done, total: e.payload.total } } })),
      ),
    ]).then((fns) => {
      if (disposed) fns.forEach((f) => f());
      else unlisten.push(...fns);
    });
    // Laufende Turns sauber beenden: Ein abgewürgter Turn blockiert später das Laden.
    const stopClose = getCurrentWindow().onCloseRequested(async () => {
      const running = Object.values(s().sessions).filter((x) => x.running);
      await Promise.allSettled(running.map((x) => api.cancel(x.id)));
      if (running.length) await new Promise((done) => setTimeout(done, 1000));
    });
    s().connect(true);
    void useConnections.getState().refresh();
    const stopCollab = initCollab();
    const stopSecrets = initSecrets();
    const stopPolicy = initPolicy();
    const stopOrchestra = initOrchestra();
    const stopComputer = initComputer();
    const stopAutomations = initAutomations();
    api.readCustomization().then((c) => s().applyCustomization({ ...c, settings: { ...c.settings, overrides: undefined } }));
    api.startupProject().then((p) => {
      if (p) s().openProject(p);
    });
    return () => {
      disposed = true;
      unlisten.forEach((f) => f());
      void stopClose.then((f) => f());
      stopCollab();
      stopSecrets();
      stopPolicy();
      stopOrchestra();
      stopComputer();
      stopAutomations();
    };
  }, []);
}

function useShortcuts() {
  useEffect(() => {
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);
}

/** Hinweis, wenn Mistral seit dem letzten Start neue Modelle anbietet (für Vibe). */
function NewModelsBanner() {
  const models = useStore((s) => s.newModels);
  const [busy, setBusy] = useState(false);
  if (!models.length) return null;
  const dismiss = () => useStore.setState({ newModels: [] });
  return (
    <div className="mb-2 flex items-center gap-3 rounded-xl border border-accent/40 bg-accent-soft px-3 py-2 text-[0.88em] fade-in">
      <Sparkles className="h-4 w-4 shrink-0 text-accent" />
      <span className="min-w-0 flex-1">
        <b>{models.length === 1 ? "Neues Modell" : `${models.length} neue Modelle`} bei Mistral:</b> {models.map((m) => m.id).join(", ")}
      </span>
      <Button
        size="sm"
        variant="primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          for (const m of models) await api.addModel(m.id).catch(() => {});
          dismiss();
          const project = useStore.getState().activeProject;
          if (project) useStore.getState().resetPrepared(project);
        }}
      >
        Hinzufügen
      </Button>
      <button className="text-muted hover:text-fg" onClick={dismiss}>
        Später
      </button>
    </div>
  );
}

function Workspace() {
  const project = useStore((s) => s.activeProject);
  // Nur primitive Felder der aktiven Session abonnieren, damit Workspace beim Streaming nicht im 50-ms-Takt neu rendert.
  const hasSession = useStore((s) => !!(s.activeSessionId && s.sessions[s.activeSessionId]));
  const activeCwd = useStore((s) => (s.activeSessionId ? s.sessions[s.activeSessionId]?.cwd : undefined) ?? s.activeProject);
  const error = useStore((s) => s.error);
  const set = useStore((s) => s.set);
  const phase = useStore((s) => s.phase);
  const prepare = useStore((s) => s.prepare);
  const panes = useStore((s) => s.panes);
  const paneWeights = useWindows((s) => s.paneWeights);
  const setPaneWeights = useWindows((s) => s.setPaneWeights);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  useEffect(() => {
    if (project && !hasSession && phase === "ready") prepare(project);
  }, [project, hasSession, phase, prepare]);

  // Beim ersten Mal durch die App führen – erst nach dem Konto-Dialog.
  const profileDialog = useProfile((s) => s.dialog);
  useEffect(() => {
    const st = useStore.getState();
    if (project && phase === "ready" && !profileDialog && !st.prefs.tourDone && st.tourStep == null) {
      const t = setTimeout(() => useStore.setState({ tourStep: 0 }), 900);
      return () => clearTimeout(t);
    }
    // Nach einem Update zeigt Brise einmal, was neu ist.
    if (project && phase === "ready" && !profileDialog && st.prefs.tourDone && st.tourStep == null) {
      let stale = false;
      void getVersion().then((v) => {
        // Die Tour gehört zur Reihe 0.4; Fehlerbehebungen zeigen sie nicht erneut.
        const line = (x: string) => x.split(".").slice(0, 2).join(".");
        if (stale || line(v) === line(useStore.getState().prefs.seenVersion)) return;
        useStore.setState({ tourKind: "new", tourStep: 0 });
      });
      return () => {
        stale = true;
      };
    }
  }, [project, phase, profileDialog]);

  if (!project) return <NoProject />;
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <Header />
        {error && (
          <div className="mx-4 mt-2 flex items-center gap-2 rounded-lg bg-bad-soft px-3 py-2 text-[0.88em] text-bad">
            <span className="flex-1 selectable">{error}</span>
            <button onClick={() => set({ error: undefined })}>×</button>
          </div>
        )}
        <div className="flex min-h-0 flex-1">
          {panes.map((_, i) => {
            const weight = paneWeights.length === panes.length ? paneWeights[i] : 1;
            return (
              <div key={i} className="relative flex min-w-[260px] flex-col" style={{ flex: `${weight} 1 0%` }}>
                <PaneView index={i} project={project} last={i === panes.length - 1} />
                {i < panes.length - 1 && (
                  <div
                    title="Split-Breite ziehen (Doppelklick zum Angleichen)"
                    onDoubleClick={() => useWindows.getState().equalizePanes()}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      dragCleanupRef.current?.();
                      const container = e.currentTarget.parentElement?.parentElement;
                      if (!container) return;
                      const totalW = container.getBoundingClientRect().width || 1;
                      const startX = e.clientX;
                      const base = paneWeights.length === panes.length ? [...paneWeights] : panes.map(() => 1);
                      const sum = base.reduce((a, b) => a + b, 0);
                      const prevSelect = document.body.style.userSelect;
                      const prevCursor = document.body.style.cursor;
                      document.body.style.userSelect = "none";
                      document.body.style.cursor = "col-resize";
                      const move = (ev: MouseEvent) => {
                        const delta = ((ev.clientX - startX) / totalW) * sum;
                        const next = [...base];
                        const minW = 0.25 * (sum / panes.length);
                        const totalPair = base[i] + base[i + 1];
                        const clampedA = Math.min(totalPair - minW, Math.max(minW, base[i] + delta));
                        next[i] = clampedA;
                        next[i + 1] = Math.max(minW, totalPair - clampedA);
                        setPaneWeights(next);
                      };
                      const up = () => {
                        document.body.style.userSelect = prevSelect;
                        document.body.style.cursor = prevCursor;
                        window.removeEventListener("mousemove", move);
                        window.removeEventListener("mouseup", up);
                        window.removeEventListener("blur", up);
                        dragCleanupRef.current = null;
                      };
                      dragCleanupRef.current = up;
                      window.addEventListener("mousemove", move);
                      window.addEventListener("mouseup", up);
                      window.addEventListener("blur", up);
                    }}
                    className="absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize hover:bg-accent/35"
                  />
                )}
              </div>
            );
          })}
        </div>
        <TerminalPanel cwd={activeCwd ?? project} />
      </div>
      <SidePanel />
    </div>
  );
}

/** Ein Bereich: Tabs, Konversation (oder Startseite) und eigener Composer. */
function PaneView({ index, project, last }: { index: number; project: string; last: boolean }) {
  const pane = useStore((s) => s.panes[index]);
  const multiple = useStore((s) => s.panes.length > 1);
  const session = useStore((s) => (pane?.active ? s.sessions[pane.active] : undefined));
  const focusPane = useStore((s) => s.focusPane);
  const focused = useStore((s) => s.focusedPane === index);
  const pending = session?.pending[0];
  const secretRequest = useSecretRequest(session?.id, session?.cwd);
  const showTabs = multiple || (pane?.tabs.length ?? 0) > 1;
  return (
    <div className={clsx("flex min-w-0 flex-1 flex-col", !last && "border-r border-line")} onMouseDownCapture={() => focusPane(index)} onFocusCapture={() => focusPane(index)}>
      {showTabs && <TabBar index={index} />}
      {session ? <Conversation session={session} /> : <DraftHero project={project} />}
      <div className="mx-auto w-full max-w-[768px] px-4 pb-4">
        {index === 0 && <NewModelsBanner />}
        {session && <GoalStrip session={session} />}
        {session && <TaskStrip session={session} />}
        {session && <OrchStrip session={session} />}
        {session?.guest ? (
          <GuestPane session={session} />
        ) : session && pending ? (
          <PermissionPrompt session={session} pending={pending} focused={focused} />
        ) : session && secretRequest ? (
          <SecretPrompt key={secretRequest.id} request={secretRequest} />
        ) : (
          <Composer session={session} project={session?.cwd ?? project} focused={focused} />
        )}
      </div>
    </div>
  );
}

export default function App() {
  const phase = useStore((s) => s.phase);
  const view = useStore((s) => s.view);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  useBackend();
  useShortcuts();

  return (
    <TooltipProvider>
      {phase !== "ready" ? (
        <StartScreen />
      ) : (
        <div className="flex h-full flex-col bg-[var(--shell)]">
          <ComputerBanner />
          <div className="flex min-h-0 flex-1 gap-1.5 py-1.5 pr-1.5">
          <Rail />
          {sidebarOpen && <Sidebar />}
          <main className="flex min-w-0 flex-1 overflow-hidden rounded-xl border border-line bg-bg shadow-soft">
          {view === "settings" ? (
            <Suspense fallback={<div className="flex flex-1 items-center justify-center text-muted">Lade Einstellungen …</div>}>
              <SettingsView />
            </Suspense>
          ) : view === "swarm" ? (
            <Suspense fallback={<div className="flex flex-1 items-center justify-center text-muted">Lade Swarm …</div>}>
              <SwarmView />
            </Suspense>
          ) : view === "plugins" ? (
            <Suspense fallback={<div className="flex flex-1 items-center justify-center text-muted">Lade Plugins …</div>}>
              <PluginStoreView />
            </Suspense>
          ) : view === "mod" ? (
            <Suspense fallback={<div className="flex flex-1 items-center justify-center text-muted">Lade Mod-Studio …</div>}>
              <ModStudioView />
            </Suspense>
          ) : view === "design" ? (
            <Suspense fallback={<div className="flex flex-1 items-center justify-center text-muted">Lade Design-Modus …</div>}>
              <DesignView />
            </Suspense>
          ) : view === "3d" ? (
            <Suspense fallback={<div className="flex flex-1 items-center justify-center text-muted">Lade 3D-Modus …</div>}>
              <ModelView />
            </Suspense>
          ) : (
            <Workspace />
          )}
          </main>
          </div>
        </div>
      )}
      <CommandPalette />
      <NewProjectDialog />
      <TextPrompt />
      <NewWorkDialog />
      <ShareDialog />
      <JoinDialog />
      <TeamDialog />
      <Tour />
      <ProfileDialog />
    </TooltipProvider>
  );
}
