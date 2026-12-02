import { memo, useEffect, useMemo, useState } from "react";
import { ChevronRight, FolderTree, GitBranch, GitCompareArrows, Globe, ListChecks, MoreHorizontal, PanelLeftOpen, PanelRight, Server, Share2, SquarePlus, SquareTerminal, Trash2 } from "lucide-react";
import { api, type GitStatus } from "../../lib/acp";
import { useConnections } from "../../lib/connections";
import { shortcut } from "../../lib/platform";
import { basename, useStore, type Session } from "../../lib/store";
import { IconButton, Menu, MenuContent, MenuItem, MenuTrigger, clsx } from "../ui";
import { changedFiles } from "../panels/SidePanel";
import { askText, confirmAction } from "../../lib/dialogs";
import { AccountBadge } from "./AccountBadge";
import { WindowMenu } from "./WindowMenu";
import { useCollab } from "../../lib/collab";
import { CollabBadge } from "../collab/CollabBadge";

export const Header = memo(function Header({ session }: { session?: Session }) {
  const project = useStore((s) => s.activeProject);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const terminalOpen = useStore((s) => s.terminalOpen);
  const panel = useStore((s) => s.panel);
  const { set, togglePanel, deleteSession, newDraft, setView, renameSession } = useStore.getState();
  const cwd = session?.cwd ?? project;

  // Diff-Statistik nur neu berechnen, wenn sich die Anzahl der Tool-Diffs ändert – nicht bei jedem Text-Token.
  const diffSig = session?.items.reduce((n, i) => (i.type === "tool" ? n + i.diffs.length : n), 0) ?? 0;
  const { files, added, removed } = useMemo(() => {
    const list = changedFiles(session);
    return {
      files: list,
      added: list.reduce((n, f) => n + f.added, 0),
      removed: list.reduce((n, f) => n + f.removed, 0),
    };
  }, [session?.id, diffSig]);

  const sshCount = useConnections((s) => s.ssh.length);
  const activeTunnels = useConnections((s) => s.tunnels.filter((t) => t.running).length);

  const [git, setGit] = useState<GitStatus | null>(null);
  useEffect(() => {
    if (!cwd) {
      setGit(null);
      return;
    }
    let alive = true;
    const poll = () => api.gitStatus(cwd).then((s) => alive && setGit(s)).catch(() => {});
    void poll();
    const t = window.setInterval(poll, session?.running ? 4000 : 12000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [cwd, session?.running]);

  return (
    <header data-brise="header" className="relative flex h-11 shrink-0 items-center gap-2 border-b border-line px-3" data-tauri-drag-region>
      {!sidebarOpen && (
        <IconButton label={`Seitenleiste einblenden (${shortcut("B")})`} onClick={() => set({ sidebarOpen: true })}>
          <PanelLeftOpen className="h-4 w-4" />
        </IconButton>
      )}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[0.92em]" data-tauri-drag-region>
        {project && (
          <button
            className="shrink-0 rounded-md px-1.5 py-0.5 text-muted hover:bg-hover hover:text-fg"
            onClick={() => newDraft(project)}
            title={project}
          >
            {basename(project)}
          </button>
        )}
        {git?.isRepo && git.branch && (
          <button
            onClick={() => togglePanel("git")}
            title={`Git-Branch ${git.branch}${git.files.length ? ` · ${git.files.length} geänderte Dateien` : ""}`}
            className={clsx(
              "inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-1.5 font-mono text-[0.78em] transition-colors",
              panel === "git" ? "border-accent/50 bg-accent-soft text-accent" : "border-line bg-panel text-fg-2 hover:bg-hover",
            )}
          >
            <GitBranch className="h-3 w-3 text-muted" />
            <span className="max-w-[130px] truncate">{git.branch}</span>
            {git.files.length > 0 && <span className="rounded bg-warn-soft px-1 text-[0.9em] text-warn">{git.files.length}</span>}
            {git.ahead > 0 && <span className="text-ok">↑{git.ahead}</span>}
            {git.behind > 0 && <span className="text-warn">↓{git.behind}</span>}
          </button>
        )}
        {project && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted/70" />}
        <button
          className="min-w-0 truncate rounded-md px-1 py-0.5 text-left font-medium hover:bg-hover"
          title={session ? "Klicken zum Umbenennen" : undefined}
          onClick={async () => {
            if (!session || session.readOnly) return;
            const next = await askText("Session umbenennen", session.title ?? "");
            if (next?.trim()) void renameSession(session.id, next.trim());
          }}
        >
          {session ? (session.title ?? "Neue Session") : "Neue Session"}
        </button>
        {session?.readOnly && !session.guest && <span className="rounded bg-hover px-1.5 text-[0.75em] text-muted">Subagent</span>}
        {session?.guest && <CollabBadge session={session} />}
        {!session?.readOnly && !session?.guest && (session?.backend ?? "vibe") === "vibe" && <AccountBadge sessionId={session?.id} />}
      </div>

      {/* Aufgeräumte Codex-Aktionsleiste rechts */}
      <div className="flex shrink-0 items-center gap-1">
        {!session?.guest && <CollabBadge session={session} />}
        {files.length > 0 && (
          <button
            onClick={() => togglePanel("changes")}
            title="Session-Änderungen ansehen"
            className={clsx(
              "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 font-mono text-[0.78em] transition-colors",
              panel === "changes" ? "border-accent/50 bg-accent-soft text-accent" : "border-line bg-panel text-fg-2 hover:bg-hover",
            )}
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
            <span className="text-ok">+{added}</span>
            <span className="text-bad">−{removed}</span>
          </button>
        )}

        <button
          onClick={() => setView("settings", "connections")}
          title="Lokale & SSH-Verbindungen verwalten"
          className="hidden h-7 items-center gap-1.5 rounded-lg border border-line bg-panel px-2 text-[0.8em] text-fg-2 hover:bg-hover hover:text-fg md:inline-flex"
        >
          <span className={clsx("h-1.5 w-1.5 rounded-full", activeTunnels > 0 || sshCount > 0 ? "bg-ok" : "bg-muted")} />
          <Server className="h-3.5 w-3.5 text-muted" />
          <span>{activeTunnels > 0 ? `${activeTunnels} Tunnel` : sshCount > 0 ? `${sshCount} SSH` : "Lokal"}</span>
        </button>

        <div className="mx-0.5 flex items-center rounded-lg border border-line bg-panel p-0.5">
          <IconButton label="ToDo-Visualisierung" size="sm" active={panel === "tasks"} onClick={() => togglePanel("tasks")}>
            <ListChecks className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton label="Eingebauter Browser" size="sm" active={panel === "preview"} onClick={() => togglePanel("preview")}>
            <Globe className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton label="Dateien & Editor" size="sm" active={panel === "files"} onClick={() => togglePanel("files")}>
            <FolderTree className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton label={`Terminal (${shortcut("J")})`} size="sm" active={terminalOpen} onClick={() => set({ terminalOpen: !terminalOpen })}>
            <SquareTerminal className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton label="Detailpanel (Alt+B)" size="sm" active={!!panel} onClick={() => togglePanel()}>
            <PanelRight className="h-3.5 w-3.5" />
          </IconButton>
          <WindowMenu />
        </div>

        {session && !session.readOnly && (
          <Menu>
            <MenuTrigger asChild>
              <button className="flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg" aria-label="Sessionmenü">
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem icon={<Share2 />} onSelect={() => useCollab.setState({ shareFor: session.id })}>
                Session teilen …
              </MenuItem>
              <MenuItem
                icon={<Trash2 />}
                danger
                onSelect={async () => (await confirmAction("Diese Session endgültig löschen?", true)) && deleteSession(session.id)}
              >
                Session löschen
              </MenuItem>
            </MenuContent>
          </Menu>
        )}

        <IconButton label={`Neue Session (${shortcut("N")})`} size="sm" onClick={() => newDraft(project ?? undefined)}>
          <SquarePlus className="h-4 w-4" />
        </IconButton>
      </div>
    </header>
  );
});
