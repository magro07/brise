import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  CloudDownload,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  History,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import { api, type GitStatus } from "../../lib/acp";
import { helperProvider, useStore } from "../../lib/store";
import { relativeTime } from "../../lib/format";
import { Button, IconButton, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Spinner, Switch, clsx } from "../ui";
import { askText, confirmAction } from "../../lib/dialogs";
import { CouncilDiffButton } from "../settings/CouncilSettings";

// ---------- Typen der neuen Git-Befehle (direkt per invoke, unabhängig von acp.ts) ----------

interface Commit {
  hash: string;
  author: string;
  date: string;
  subject: string;
}
interface CommitDetail extends Commit {
  body: string;
  stat: string;
  diff: string;
  files: { status: string; path: string }[];
}
interface Stash {
  ref: string;
  message: string;
  date: string;
}
interface Remote {
  name: string;
  url: string;
}
interface Worktree {
  path: string;
  branch: string | null;
  head: string | null;
  bare: boolean;
  locked: boolean;
}
interface NumStat {
  path: string;
  added: number;
  removed: number;
}
interface DiffStat {
  base: string | null;
  ahead: number;
  files: NumStat[];
}

const gitx = {
  stashes: (cwd: string) => invoke<Stash[]>("git_stashes", { cwd }),
  remotes: (cwd: string) => invoke<Remote[]>("git_remotes", { cwd }),
  commitDetail: (cwd: string, hash: string) => invoke<CommitDetail>("git_commit_detail", { cwd, hash }),
  worktrees: (cwd: string) => invoke<Worktree[]>("git_worktrees", { cwd }),
  diffStat: (cwd: string, base?: string) => invoke<DiffStat>("git_branch_diff_stat", { cwd, base: base ?? null }),
};

/** „owner/repo“ aus einer GitHub-Remote-URL (https oder ssh), sonst null. */
function githubRepo(url: string): string | null {
  const m = url.trim().match(/github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return m ? `${m[1]}/${m[2]}` : null;
}

type Tab = "changes" | "history" | "branches" | "stash";
const TABS: { id: Tab; label: string }[] = [
  { id: "changes", label: "Änderungen" },
  { id: "history", label: "Verlauf" },
  { id: "branches", label: "Branches" },
  { id: "stash", label: "Stash" },
];

const STATUS_LABEL: Record<string, [string, string]> = {
  M: ["M", "text-warn"],
  A: ["A", "text-ok"],
  D: ["D", "text-bad"],
  R: ["R", "text-accent"],
  C: ["C", "text-accent"],
  "?": ["U", "text-ok"],
  U: ["!", "text-bad"],
};
const STATUS_TITLE: Record<string, string> = { M: "geändert", A: "neu", D: "gelöscht", R: "umbenannt", C: "kopiert", "?": "nicht versioniert", U: "Konflikt" };

function splitPath(path: string): [string, string] {
  const name = path.split("/").pop() ?? path;
  return [name, path.slice(0, path.length - name.length)];
}

function StatusBadge({ code }: { code: string }) {
  const [label, color] = STATUS_LABEL[code] ?? [code || "·", "text-muted"];
  return (
    <span className={clsx("w-3 shrink-0 text-center font-mono text-[0.75em] font-semibold", color)} title={STATUS_TITLE[code] ?? code}>
      {label}
    </span>
  );
}

function Counts({ stat }: { stat?: NumStat }) {
  if (!stat || (!stat.added && !stat.removed)) return null;
  return (
    <span className="shrink-0 font-mono text-[0.72em] tabular-nums">
      {stat.added > 0 && <span className="text-ok">+{stat.added}</span>}
      {stat.added > 0 && stat.removed > 0 && " "}
      {stat.removed > 0 && <span className="text-bad">−{stat.removed}</span>}
    </span>
  );
}

function FileRow({
  path,
  code,
  staged,
  stat,
  onToggle,
  onDiscard,
  onOpen,
}: {
  path: string;
  code: string;
  staged: boolean;
  stat?: NumStat;
  onToggle: () => void;
  onDiscard?: () => void;
  onOpen: () => void;
}) {
  const [name, dir] = splitPath(path);
  return (
    <div className="group flex h-7 items-center gap-2 rounded-md px-2 hover:bg-hover">
      <StatusBadge code={code} />
      <button className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[0.86em]" onClick={onOpen} title="Vergleich öffnen">
        <span className="truncate">{name}</span>
        <span className="truncate text-[0.88em] text-muted">{dir}</span>
      </button>
      <span className="group-hover:hidden">
        <Counts stat={stat} />
      </span>
      <div className="hidden items-center group-hover:flex">
        {onDiscard && (
          <IconButton label="Änderung verwerfen" size="sm" onClick={onDiscard}>
            <Undo2 className="h-3.5 w-3.5" />
          </IconButton>
        )}
        <IconButton label={staged ? "Aus dem Commit nehmen" : "Für Commit vormerken"} size="sm" onClick={onToggle}>
          {staged ? <Minus className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
        </IconButton>
      </div>
    </div>
  );
}

/** Farbiger Unified-Diff (nur Anzeige). */
function DiffView({ diff }: { diff: string }) {
  const lines = useMemo(() => diff.split("\n"), [diff]);
  if (!diff.trim()) return <div className="px-2 py-1 text-[0.8em] text-muted">Kein Textdiff (z. B. Binärdatei oder leerer Commit).</div>;
  return (
    <pre className="selectable max-h-[28rem] overflow-auto rounded-md border border-line bg-bg py-1 font-mono text-[0.74em] leading-[1.45]">
      {lines.map((l, i) => {
        const cls = l.startsWith("diff --git")
          ? "mt-1 border-t border-line pt-1 font-semibold text-fg"
          : l.startsWith("+++") || l.startsWith("---") || l.startsWith("index ") || l.startsWith("new file") || l.startsWith("deleted file")
            ? "text-muted"
            : l.startsWith("@@")
              ? "text-accent"
              : l.startsWith("+")
                ? "bg-ok-soft text-ok"
                : l.startsWith("-")
                  ? "bg-bad-soft text-bad"
                  : "text-fg-2";
        return (
          <div key={i} className={clsx("whitespace-pre px-2", cls)}>
            {l || " "}
          </div>
        );
      })}
    </pre>
  );
}

/** Ausschnitt des Commit-Diffs für genau eine Datei. */
function fileDiff(diff: string, path: string): string {
  const chunks = diff.split(/^(?=diff --git )/m);
  return chunks.find((c) => c.startsWith("diff --git ") && (c.includes(` b/${path}\n`) || c.split("\n")[0].endsWith(` b/${path}`))) ?? "";
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="mb-2">
      <div className="flex items-center px-2 py-1 text-[0.72em] font-medium uppercase tracking-wide text-muted">
        <span className="flex-1">{title}</span>
        {action && <span className="normal-case tracking-normal text-accent hover:underline">{action}</span>}
      </div>
      {children}
    </div>
  );
}

function Empty({ icon, children }: { icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 px-2 py-3 text-[0.88em] text-muted">
      {icon}
      {children}
    </div>
  );
}

/** Git-Arbeitsbereich: Änderungen, Verlauf, Branches/Worktrees, Stash. */
export function GitPanel({ cwd }: { cwd: string }) {
  const running = useStore((s) => Object.values(s.sessions).some((x) => x.running && x.cwd === cwd));
  const openFile = useStore((s) => s.openFile);
  const openProject = useStore((s) => s.openProject);
  const [tab, setTab] = useState<Tab>("changes");
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [remotes, setRemotes] = useState<Remote[]>([]);
  const [stats, setStats] = useState<Record<string, NumStat>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const targetCwd = cwd;
    try {
      const st = await api.gitStatus(targetCwd);
      if (!mountedRef.current || cwdRef.current !== targetCwd) return;
      setStatus(st);
      if (!st.isRepo) return;
      const [br, rm, ds] = await Promise.all([
        api.gitBranches(targetCwd).catch(() => [] as string[]),
        gitx.remotes(targetCwd).catch(() => [] as Remote[]),
        gitx.diffStat(targetCwd).catch(() => ({ base: null, ahead: 0, files: [] as NumStat[] })),
      ]);
      if (!mountedRef.current || cwdRef.current !== targetCwd) return;
      setBranches(br);
      setRemotes(rm);
      setStats(Object.fromEntries(ds.files.map((f) => [f.path, f])));
    } finally {
      inFlightRef.current = false;
    }
  }, [cwd]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), running ? 3000 : 8000);
    return () => clearInterval(t);
  }, [refresh, running]);

  const run = useCallback(
    async (label: string, fn: () => Promise<unknown>) => {
      setBusy(label);
      setError(null);
      try {
        await fn();
        await refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
      }
    },
    [refresh],
  );

  if (!status) return <div className="flex items-center gap-2 p-4 text-muted"><Spinner /> Lese Git-Status …</div>;

  if (!status.available) {
    return (
      <div className="p-6 text-center">
        <p className="text-fg-2">Git ist auf diesem Rechner nicht installiert.</p>
        <Button variant="primary" className="mt-3" disabled={!!busy} onClick={() => run("install", api.installGit)}>
          {busy ? <Spinner /> : null} Git installieren
        </Button>
        {error && <p className="mt-3 text-[0.86em] text-fg-2">{error}</p>}
      </div>
    );
  }

  if (!status.isRepo) {
    return (
      <div className="p-6 text-center">
        <p className="text-fg-2">Dieser Ordner ist noch kein Git-Repository. Mit Git kannst du jede Änderung des Agenten nachvollziehen und rückgängig machen.</p>
        <Button variant="primary" className="mt-3" onClick={() => run("init", () => api.git(cwd, "init"))}>
          Repository anlegen
        </Button>
      </div>
    );
  }

  const origin = remotes.find((r) => r.name === "origin") ?? remotes[0];
  const repo = origin ? githubRepo(origin.url) : null;
  const changeCount = status.files.length;

  return (
    <div className="flex h-full flex-col">
      {/* Kopfzeile: Branch, Sync, GitHub */}
      <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
        <Menu>
          <MenuTrigger asChild>
            <button className="flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-[0.88em] font-medium hover:bg-hover">
              <GitBranch className="h-3.5 w-3.5 shrink-0 text-muted" />
              <span className="truncate">{status.branch ?? "–"}</span>
              <ChevronDown className="h-3 w-3 shrink-0 text-muted" />
            </button>
          </MenuTrigger>
          <MenuContent>
            <MenuLabel>Branch wechseln</MenuLabel>
            {branches.map((b) => (
              <MenuItem key={b} checked={b === status.branch} onSelect={() => run("checkout", () => api.git(cwd, "checkout", undefined, b))}>
                {b}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem
              icon={<Plus />}
              onSelect={async () => {
                const name = await askText("Neuer Branch", "z. B. feature/login");
                if (name?.trim()) run("branch", () => api.git(cwd, "create_branch", undefined, name.trim()));
              }}
            >
              Neuer Branch …
            </MenuItem>
          </MenuContent>
        </Menu>
        {(status.ahead > 0 || status.behind > 0) && (
          <span className="flex items-center gap-1 font-mono text-[0.76em] tabular-nums text-muted" title={status.upstream ? `gegenüber ${status.upstream}` : undefined}>
            {status.ahead > 0 && (
              <span className="flex items-center text-accent">
                <ArrowUp className="h-3 w-3" />
                {status.ahead}
              </span>
            )}
            {status.behind > 0 && (
              <span className="flex items-center text-warn">
                <ArrowDown className="h-3 w-3" />
                {status.behind}
              </span>
            )}
          </span>
        )}
        <div className="flex-1" />
        <IconButton label="Fetch" size="sm" disabled={!!busy || !remotes.length} onClick={() => run("fetch", () => api.git(cwd, "fetch"))}>
          <CloudDownload className="h-3.5 w-3.5" />
        </IconButton>
        <IconButton label="Pull (nur Fast-Forward)" size="sm" disabled={!!busy || !status.upstream} onClick={() => run("pull", () => api.git(cwd, "pull"))}>
          <ArrowDown className="h-3.5 w-3.5" />
        </IconButton>
        <IconButton
          label={status.upstream ? "Push" : "Push (Upstream anlegen)"}
          size="sm"
          disabled={!!busy || !remotes.length}
          onClick={async () =>
            (await confirmAction(status.upstream ? `Commits nach ${status.upstream} pushen?` : "Branch nach origin pushen und als Upstream setzen?")) &&
            run("push", () => api.git(cwd, status.upstream ? "push" : "push_upstream"))
          }
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </IconButton>
        {repo && status.branch && (
          <IconButton
            label="Auf GitHub vergleichen / Pull Request"
            size="sm"
            onClick={() => openUrl(`https://github.com/${repo}/compare/${status.branch!.split("/").map(encodeURIComponent).join("/")}?expand=1`)}
          >
            <GitPullRequest className="h-3.5 w-3.5" />
          </IconButton>
        )}
        <IconButton label="Aktualisieren" size="sm" onClick={refresh}>
          <RefreshCw className={clsx("h-3.5 w-3.5", busy && "animate-spin")} />
        </IconButton>
      </div>

      {/* Segmentierte Tabs */}
      <div className="px-2 pt-2">
        <div className="flex rounded-lg bg-elev p-0.5 text-[0.8em]">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={clsx(
                "flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 transition-colors",
                tab === t.id ? "bg-bg font-medium text-fg shadow-sm" : "text-muted hover:text-fg",
              )}
            >
              {t.label}
              {t.id === "changes" && changeCount > 0 && <span className="rounded-full bg-accent-soft px-1.5 text-[0.85em] tabular-nums text-accent">{changeCount}</span>}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {error && (
          <pre className="mb-2 whitespace-pre-wrap rounded-lg bg-bad-soft p-2 text-[0.8em] text-bad selectable" onClick={() => setError(null)} title="Klicken zum Schließen">
            {error}
          </pre>
        )}
        {tab === "changes" && <ChangesTab cwd={cwd} status={status} stats={stats} busy={busy} run={run} openFile={openFile} />}
        {tab === "history" && <HistoryTab cwd={cwd} branch={status.branch} />}
        {tab === "branches" && <BranchesTab cwd={cwd} status={status} branches={branches} busy={busy} run={run} openProject={openProject} />}
        {tab === "stash" && <StashTab cwd={cwd} dirty={changeCount > 0} busy={busy} run={run} />}
      </div>
    </div>
  );
}

type Run = (label: string, fn: () => Promise<unknown>) => Promise<void>;

// ---------- Änderungen ----------

function ChangesTab({
  cwd,
  status,
  stats,
  busy,
  run,
  openFile,
}: {
  cwd: string;
  status: GitStatus;
  stats: Record<string, NumStat>;
  busy: string | null;
  run: Run;
  openFile: (path: string, diff?: boolean, cwd?: string) => void;
}) {
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [last, setLast] = useState<Commit | null>(null);

  useEffect(() => {
    api
      .gitLog(cwd, 1)
      .then((l) => setLast(l[0] ?? null))
      .catch(() => setLast(null));
  }, [cwd, status]);

  const staged = status.files.filter((f) => f.index && f.index !== "?");
  const unstaged = status.files.filter((f) => f.worktree || f.index === "?");
  const totals = Object.values(stats).reduce((a, s) => ({ added: a.added + s.added, removed: a.removed + s.removed }), { added: 0, removed: 0 });

  const toggleAmend = (v: boolean) => {
    setAmend(v);
    if (v && !message.trim() && last) setMessage(last.subject);
  };

  const commit = () =>
    run("commit", async () => {
      if (!staged.length && !amend) await api.git(cwd, "stage_all");
      await api.git(cwd, amend ? "amend" : "commit", undefined, message.trim());
      setMessage("");
      setAmend(false);
    });

  return (
    <>
      {status.files.length === 0 ? (
        <Empty icon={<Check className="h-4 w-4 text-ok" />}>Keine offenen Änderungen</Empty>
      ) : (
        <div className="flex items-center gap-2 px-2 pb-1 text-[0.78em] text-muted">
          <span>
            {status.files.length} {status.files.length === 1 ? "Datei" : "Dateien"}
          </span>
          <Counts stat={{ path: "", ...totals }} />
        </div>
      )}
      {staged.length > 0 && (
        <Section title={`Vorgemerkt (${staged.length})`} action={<button onClick={() => run("unstage", () => api.git(cwd, "unstage", staged.map((f) => f.path)))}>alle zurücknehmen</button>}>
          {staged.map((f) => (
            <FileRow
              key={`s-${f.path}`}
              path={f.path}
              code={f.index}
              staged
              stat={stats[f.path]}
              onToggle={() => run("unstage", () => api.git(cwd, "unstage", [f.path]))}
              onOpen={() => openFile(f.path, true, cwd)}
            />
          ))}
        </Section>
      )}
      {unstaged.length > 0 && (
        <Section title={`Änderungen (${unstaged.length})`} action={<button onClick={() => run("stage", () => api.git(cwd, "stage_all"))}>alle vormerken</button>}>
          {unstaged.map((f) => (
            <FileRow
              key={`u-${f.path}`}
              path={f.path}
              code={f.index === "?" ? "?" : f.worktree}
              staged={false}
              stat={stats[f.path]}
              onToggle={() => run("stage", () => api.git(cwd, "stage", [f.path]))}
              onDiscard={
                f.index === "?"
                  ? undefined
                  : async () =>
                      (await confirmAction(`Änderungen an ${f.path} verwerfen? Das lässt sich nicht rückgängig machen.`, true)) &&
                      run("discard", () => api.git(cwd, "discard", [f.path]))
              }
              onOpen={() => openFile(f.path, true, cwd)}
            />
          ))}
        </Section>
      )}

      {(status.files.length > 0 || amend) && (
        <div className="mt-2 rounded-xl border border-line bg-elev p-2 focus-within:border-accent/60">
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && message.trim() && !busy) commit();
            }}
            rows={3}
            placeholder={amend ? "Neue Nachricht für den letzten Commit …" : "Commit-Nachricht …"}
            className="w-full resize-none bg-transparent px-1 text-[0.9em] outline-none placeholder:text-muted"
          />
          <div className="flex items-center gap-1.5">
            <IconButton
              label="Nachricht vorschlagen"
              size="sm"
              disabled={!!busy}
              onClick={() =>
                run("msg", async () => {
                  if (!staged.length) await api.git(cwd, "stage_all");
                  const helper = helperProvider(cwd);
                  if (!helper) throw new Error("Dieses Projekt nutzt nur Modelle ohne Datenspeicherung – dafür fehlt ein passender Anbieter (Cortecs, lokal oder als ZDR markiert).");
                  setMessage(await api.commitMessage(cwd, helper.model, helper.provider));
                })
              }
            >
              {busy === "msg" ? <Spinner /> : <Sparkles className="h-3.5 w-3.5" />}
            </IconButton>
            {last && (
              <label className="flex items-center gap-1.5 text-[0.78em] text-muted" title="Letzten Commit ersetzen">
                <Switch checked={amend} onChange={toggleAmend} disabled={!!busy} />
                Amend
              </label>
            )}
            <div className="flex-1" />
            <Button size="sm" variant="primary" disabled={!message.trim() || !!busy} onClick={commit}>
              {busy === "commit" ? <Spinner /> : <GitCommitHorizontal className="h-3.5 w-3.5" />}
              {amend ? "Amend" : staged.length ? "Commit" : "Alles committen"}
            </Button>
          </div>
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {status.files.length > 0 && <CouncilDiffButton cwd={cwd} />}
        {last && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!!busy}
            onClick={async () =>
              (await confirmAction(`Letzten Commit „${last.subject}“ zurücknehmen? Die Änderungen bleiben vorgemerkt erhalten.`)) &&
              run("undo", () => api.git(cwd, "undo_commit"))
            }
          >
            <RotateCcw className="h-3.5 w-3.5" /> Letzten Commit zurücknehmen
          </Button>
        )}
      </div>
    </>
  );
}

// ---------- Verlauf ----------

function HistoryTab({ cwd, branch }: { cwd: string; branch: string | null }) {
  const [limit, setLimit] = useState(40);
  const [log, setLog] = useState<Commit[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    api
      .gitLog(cwd, limit)
      .then(setLog)
      .catch(() => setLog([]));
  }, [cwd, limit, branch]);

  if (!log) return <Empty icon={<Spinner />}>Lade Verlauf …</Empty>;
  if (!log.length) return <Empty icon={<History className="h-4 w-4" />}>Noch keine Commits</Empty>;

  return (
    <div>
      {log.map((c) => (
        <CommitRow key={c.hash} cwd={cwd} commit={c} open={open === c.hash} onToggle={() => setOpen(open === c.hash ? null : c.hash)} />
      ))}
      {log.length >= limit && (
        <button className="mt-1 w-full rounded-md py-1 text-[0.8em] text-accent hover:bg-hover" onClick={() => setLimit(limit + 40)}>
          Ältere Commits laden
        </button>
      )}
    </div>
  );
}

function CommitRow({ cwd, commit, open, onToggle }: { cwd: string; commit: Commit; open: boolean; onToggle: () => void }) {
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);

  useEffect(() => {
    if (!open || detail) return;
    gitx
      .commitDetail(cwd, commit.hash)
      .then(setDetail)
      .catch((e) => setError(String(e)));
  }, [open, detail, cwd, commit.hash]);

  const diff = detail ? (file ? fileDiff(detail.diff, file) : detail.diff) : "";

  return (
    <div className={clsx("rounded-md", open && "mb-1 bg-elev")}>
      <button className="flex w-full items-baseline gap-2 rounded-md px-2 py-1 text-left text-[0.84em] hover:bg-hover" onClick={onToggle}>
        {open ? <ChevronDown className="h-3 w-3 shrink-0 self-center text-muted" /> : <ChevronRight className="h-3 w-3 shrink-0 self-center text-muted" />}
        <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
        <span className="shrink-0 font-mono text-[0.85em] text-muted">{commit.hash}</span>
        <span className="w-16 shrink-0 text-right text-[0.85em] text-muted">{relativeTime(commit.date)}</span>
      </button>
      {open && (
        <div className="px-2 pb-2">
          {error && <div className="py-1 text-[0.8em] text-bad">{error}</div>}
          {!detail && !error && <Empty icon={<Spinner />}>Lade Commit …</Empty>}
          {detail && (
            <>
              <div className="py-1 text-[0.78em] text-muted">
                {detail.author} · <span className="font-mono">{detail.hash.slice(0, 12)}</span>
              </div>
              {detail.body && <p className="selectable mb-1 whitespace-pre-wrap text-[0.8em] text-fg-2">{detail.body}</p>}
              <div className="mb-1">
                {detail.files.map((f) => {
                  const [name, dir] = splitPath(f.path);
                  return (
                    <button
                      key={f.path}
                      onClick={() => setFile(file === f.path ? null : f.path)}
                      className={clsx("flex h-6 w-full items-center gap-2 rounded px-1 text-left text-[0.8em] hover:bg-hover", file === f.path && "bg-hover")}
                    >
                      <StatusBadge code={f.status} />
                      <span className="truncate">{name}</span>
                      <span className="truncate text-muted">{dir}</span>
                    </button>
                  );
                })}
              </div>
              {file && (
                <div className="mb-1 flex items-center text-[0.75em] text-muted">
                  <span className="flex-1 truncate">{file}</span>
                  <button className="text-accent hover:underline" onClick={() => setFile(null)}>
                    alle Dateien
                  </button>
                </div>
              )}
              <DiffView diff={diff} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- Branches & Worktrees ----------

function BranchesTab({
  cwd,
  status,
  branches,
  busy,
  run,
  openProject,
}: {
  cwd: string;
  status: GitStatus;
  branches: string[];
  busy: string | null;
  run: Run;
  openProject: (path: string) => void;
}) {
  const [worktrees, setWorktrees] = useState<Worktree[]>([]);
  const [ahead, setAhead] = useState<Record<string, number>>({});

  useEffect(() => {
    gitx
      .worktrees(cwd)
      .then(setWorktrees)
      .catch(() => setWorktrees([]));
  }, [cwd, branches]);

  // Wie viele Commits HEAD jeweils vor dem anderen Branch liegt (für die Merge-Entscheidung).
  useEffect(() => {
    let alive = true;
    Promise.all(
      branches
        .filter((b) => b !== status.branch)
        .map((b) =>
          gitx
            .diffStat(cwd, b)
            .then((d) => [b, d.ahead] as const)
            .catch(() => [b, 0] as const),
        ),
    ).then((pairs) => alive && setAhead(Object.fromEntries(pairs)));
    return () => {
      alive = false;
    };
  }, [cwd, branches, status.branch]);

  const worktreeOf = (b: string) => worktrees.find((w) => w.branch === b && w.path.replace(/\/$/, "") !== cwd.replace(/\/$/, ""));

  return (
    <>
      <Section
        title={`Lokale Branches (${branches.length})`}
        action={
          <button
            onClick={async () => {
              const name = await askText("Neuer Branch", "z. B. feature/login");
              if (name?.trim()) run("branch", () => api.git(cwd, "create_branch", undefined, name.trim()));
            }}
          >
            + neu
          </button>
        }
      >
        {branches.map((b) => {
          const current = b === status.branch;
          const wt = worktreeOf(b);
          return (
            <div key={b} className="group flex h-7 items-center gap-2 rounded-md px-2 hover:bg-hover">
              <GitBranch className={clsx("h-3.5 w-3.5 shrink-0", current ? "text-accent" : "text-muted")} />
              <span className={clsx("min-w-0 flex-1 truncate text-[0.86em]", current && "font-medium")}>{b}</span>
              {wt && <span className="shrink-0 rounded bg-hover px-1 text-[0.7em] text-muted">Worktree</span>}
              {current ? (
                <Check className="h-3.5 w-3.5 text-accent" />
              ) : (
                <div className="hidden items-center group-hover:flex">
                  <IconButton label="Wechseln" size="sm" disabled={!!busy || !!wt} onClick={() => run("checkout", () => api.git(cwd, "checkout", undefined, b))}>
                    <ArrowDown className="h-3.5 w-3.5 rotate-[-90deg]" />
                  </IconButton>
                  <IconButton
                    label={`In ${status.branch ?? "aktuellen Branch"} mergen`}
                    size="sm"
                    disabled={!!busy || !status.branch}
                    onClick={async () => (await confirmAction(`${b} in ${status.branch} mergen (mit Merge-Commit)?`)) && run("merge", () => api.git(cwd, "merge", undefined, b))}
                  >
                    <GitMerge className="h-3.5 w-3.5" />
                  </IconButton>
                  <IconButton
                    label="Löschen"
                    size="sm"
                    disabled={!!busy || !!wt}
                    onClick={async () =>
                      (await confirmAction(`Branch ${b} löschen? Git lehnt das ab, wenn er noch nicht gemerged ist.`, true)) &&
                      run("delete", () => api.git(cwd, "delete_branch", undefined, b))
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
              )}
              {!current && (ahead[b] ?? 0) > 0 && (
                <span className="shrink-0 font-mono text-[0.72em] text-muted group-hover:hidden" title={`${status.branch} hat ${ahead[b]} Commits, die ${b} fehlen`}>
                  ↑{ahead[b]}
                </span>
              )}
            </div>
          );
        })}
      </Section>

      {worktrees.length > 1 && (
        <Section title={`Worktrees (${worktrees.length})`}>
          {worktrees.map((w) => {
            const here = w.path.replace(/\/$/, "") === cwd.replace(/\/$/, "");
            return (
              <div key={w.path} className="group flex items-center gap-2 rounded-md px-2 py-1 hover:bg-hover">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-[0.84em]">
                    <GitBranch className="h-3 w-3 shrink-0 text-muted" />
                    <span className={clsx("truncate", here && "font-medium")}>{w.bare ? "(bare)" : (w.branch ?? `losgelöst @ ${w.head?.slice(0, 7) ?? "?"}`)}</span>
                    {w.locked && <span className="rounded bg-warn-soft px-1 text-[0.75em] text-warn">gesperrt</span>}
                    {here && <span className="text-[0.75em] text-accent">aktuell</span>}
                  </div>
                  <div className="truncate font-mono text-[0.72em] text-muted" title={w.path}>
                    {w.path}
                  </div>
                </div>
                {!here && !w.bare && (
                  <IconButton label="Als Projekt öffnen" size="sm" onClick={() => openProject(w.path)}>
                    <FolderOpen className="h-3.5 w-3.5" />
                  </IconButton>
                )}
              </div>
            );
          })}
        </Section>
      )}
    </>
  );
}

// ---------- Stash ----------

function StashTab({ cwd, dirty, busy, run }: { cwd: string; dirty: boolean; busy: string | null; run: Run }) {
  const [stashes, setStashes] = useState<Stash[] | null>(null);
  const [message, setMessage] = useState("");

  const load = useCallback(() => {
    gitx
      .stashes(cwd)
      .then(setStashes)
      .catch(() => setStashes([]));
  }, [cwd]);

  useEffect(load, [load]);

  const act = (label: string, fn: () => Promise<unknown>) => run(label, fn).then(load);

  return (
    <>
      <div className="mb-2 flex items-center gap-1.5 rounded-xl border border-line bg-elev p-1.5 focus-within:border-accent/60">
        <input
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && dirty && !busy) act("stash", () => api.git(cwd, "stash_push", undefined, message.trim())).then(() => setMessage(""));
          }}
          placeholder={dirty ? "Beschreibung (optional) …" : "Keine Änderungen zum Ablegen"}
          disabled={!dirty}
          className="min-w-0 flex-1 bg-transparent px-1 text-[0.86em] outline-none placeholder:text-muted"
        />
        <Button size="sm" variant="primary" disabled={!dirty || !!busy} onClick={() => act("stash", () => api.git(cwd, "stash_push", undefined, message.trim())).then(() => setMessage(""))}>
          {busy === "stash" ? <Spinner /> : <Archive className="h-3.5 w-3.5" />} Ablegen
        </Button>
      </div>

      {!stashes ? (
        <Empty icon={<Spinner />}>Lade Stashes …</Empty>
      ) : !stashes.length ? (
        <Empty icon={<Archive className="h-4 w-4" />}>Keine abgelegten Änderungen</Empty>
      ) : (
        <Section title={`Abgelegt (${stashes.length})`}>
          {stashes.map((s) => (
            <div key={s.ref} className="group flex h-8 items-center gap-2 rounded-md px-2 hover:bg-hover">
              <span className="shrink-0 font-mono text-[0.72em] text-muted">{s.ref.replace(/^stash@\{(\d+)\}$/, "#$1")}</span>
              <span className="min-w-0 flex-1 truncate text-[0.84em]" title={s.message}>
                {s.message.replace(/^On [^:]+: /, "")}
              </span>
              <span className="shrink-0 text-[0.75em] text-muted group-hover:hidden">{relativeTime(s.date)}</span>
              <div className="hidden items-center group-hover:flex">
                <IconButton label="Anwenden und entfernen (Pop)" size="sm" disabled={!!busy} onClick={() => act("pop", () => api.git(cwd, "stash_pop", undefined, s.ref))}>
                  <Undo2 className="h-3.5 w-3.5" />
                </IconButton>
                <IconButton
                  label="Verwerfen (Drop)"
                  size="sm"
                  disabled={!!busy}
                  onClick={async () => (await confirmAction(`Stash „${s.message}“ endgültig verwerfen?`, true)) && act("drop", () => api.git(cwd, "stash_drop", undefined, s.ref))}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </IconButton>
              </div>
            </div>
          ))}
        </Section>
      )}
    </>
  );
}
