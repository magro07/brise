import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  Bot,
  Check,
  ChevronDown,
  Circle,
  CircleCheck,
  Clock,
  Columns3,
  FolderKanban,
  GitBranch,
  GripVertical,
  ListChecks,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Send,
  Target,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import { runGoal, useGoals } from "../../lib/goals";
import { STATUS_LABEL, liveStatus, useSubs, type SubSession, type SubStatus } from "../../lib/orchestra";
import { useStore, type Session } from "../../lib/store";
import { Ring, Spinner, clsx } from "../ui";

type TaskStatus = "pending" | "in_progress" | "completed";
type TaskPriority = "high" | "medium" | "low";
type ViewMode = "pipeline" | "board" | "list";
type ListFilter = "all" | "open" | "completed";

interface ProjectTodo {
  id: string;
  content: string;
  status: TaskStatus;
  priority: TaskPriority;
  createdAt: number;
}

interface UnifiedTask {
  id: string;
  content: string;
  status: TaskStatus;
  priority?: TaskPriority;
  source: "agent" | "project";
  readOnly: boolean;
  createdAt?: number;
}

const VIEW_STORAGE_KEY = "brise:todos:viewMode";

const PRIORITY_META: Record<TaskPriority, { label: string; badge: string; dot: string }> = {
  high: {
    label: "Hoch",
    badge: "border-bad/30 bg-bad-soft text-bad",
    dot: "bg-bad",
  },
  medium: {
    label: "Mittel",
    badge: "border-warn/30 bg-warn-soft text-warn",
    dot: "bg-warn",
  },
  low: {
    label: "Niedrig",
    badge: "border-line-strong bg-hover text-muted",
    dot: "bg-muted",
  },
};

const COLUMNS: { status: TaskStatus; label: string; dot: string; accent: string }[] = [
  { status: "pending", label: "Offen", dot: "bg-muted", accent: "text-muted" },
  { status: "in_progress", label: "In Arbeit", dot: "bg-accent", accent: "text-accent" },
  { status: "completed", label: "Erledigt", dot: "bg-ok", accent: "text-ok" },
];

function normalizeStatus(status?: string): TaskStatus {
  const s = (status ?? "").toLowerCase().trim();
  if (s === "completed" || s === "done" || s === "erledigt") return "completed";
  if (s === "in_progress" || s === "running" || s === "active" || s === "aktiv") return "in_progress";
  return "pending";
}

function normalizePriority(priority?: string): TaskPriority | undefined {
  if (!priority) return undefined;
  const p = priority.toLowerCase().trim();
  if (p === "high" || p === "hoch" || p === "p0" || p === "p1") return "high";
  if (p === "low" || p === "niedrig" || p === "p3") return "low";
  if (p === "medium" || p === "mittel" || p === "normal" || p === "p2") return "medium";
  return undefined;
}

function storageKey(cwd: string): string {
  return `brise:todos:${cwd}`;
}

function loadTodos(cwd: string): ProjectTodo[] {
  try {
    const raw = localStorage.getItem(storageKey(cwd));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && typeof item.content === "string")
      .map((item, idx) => ({
        id: typeof item.id === "string" && item.id ? item.id : `todo-${Date.now()}-${idx}`,
        content: String(item.content),
        status: normalizeStatus(typeof item.status === "string" ? item.status : undefined),
        priority: normalizePriority(typeof item.priority === "string" ? item.priority : undefined) ?? "medium",
        createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
      }));
  } catch {
    return [];
  }
}

function saveTodos(cwd: string, todos: ProjectTodo[]) {
  try {
    localStorage.setItem(storageKey(cwd), JSON.stringify(todos));
  } catch {
    // Speicherlimit oder deaktivierter localStorage – still ignorieren.
  }
}

function loadViewMode(): ViewMode {
  try {
    const v = localStorage.getItem(VIEW_STORAGE_KEY);
    if (v === "pipeline" || v === "board" || v === "list") return v;
  } catch {
    // ignorieren
  }
  return "pipeline";
}

function nextId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `todo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function isSubActive(status: SubStatus): boolean {
  return status === "starting" || status === "running" || status === "waiting";
}

function isSubDone(status: SubStatus): boolean {
  return status === "done" || status === "merged";
}

export function TodoVisual({ session, cwd }: { session?: Session; cwd: string }) {
  const [todos, setTodos] = useState<ProjectTodo[]>(() => loadTodos(cwd));
  const [view, setView] = useState<ViewMode>(() => loadViewMode());
  const [filter, setFilter] = useState<ListFilter>("all");
  const [draft, setDraft] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TaskStatus | null>(null);
  const [feedback, setFeedback] = useState<{ id: string; text: string } | null>(null);
  const [subsOpen, setSubsOpen] = useState(true);

  const prevCwd = useRef(cwd);
  const feedbackTimer = useRef<number | null>(null);

  useEffect(() => {
    if (prevCwd.current !== cwd) {
      prevCwd.current = cwd;
      setTodos(loadTodos(cwd));
      setEditingId(null);
      setEditText("");
    }
  }, [cwd]);

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, view);
    } catch {
      // ignorieren
    }
  }, [view]);

  useEffect(() => {
    return () => {
      if (feedbackTimer.current != null) window.clearTimeout(feedbackTimer.current);
    };
  }, []);

  const flash = useCallback((id: string, text: string) => {
    setFeedback({ id, text });
    if (feedbackTimer.current != null) window.clearTimeout(feedbackTimer.current);
    feedbackTimer.current = window.setTimeout(() => setFeedback(null), 1800);
  }, []);

  const updateTodos = useCallback(
    (updater: (prev: ProjectTodo[]) => ProjectTodo[]) => {
      setTodos((prev) => {
        const next = updater(prev);
        saveTodos(cwd, next);
        return next;
      });
    },
    [cwd],
  );

  const subs = useSubs(session?.id ?? "");
  const liveSessionsKey = useStore((s) =>
    Object.values(s.sessions)
      .map((x) => `${x.id}:${x.running ? 1 : 0}:${x.pending.length}`)
      .join("|"),
  );
  void liveSessionsKey;
  const liveSessions = useStore.getState().sessions;
  const activeGoal = useGoals((s) => (session ? s.active[session.id] : undefined));

  const agentTasks = useMemo<UnifiedTask[]>(
    () =>
      (session?.plan ?? []).map((entry, idx) => ({
        id: `agent-${idx}`,
        content: entry.content,
        status: normalizeStatus(entry.status),
        priority: normalizePriority(entry.priority),
        source: "agent",
        readOnly: true,
      })),
    [session?.plan],
  );

  const projectTasks = useMemo<UnifiedTask[]>(
    () =>
      todos.map((t) => ({
        id: t.id,
        content: t.content,
        status: t.status,
        priority: t.priority,
        source: "project",
        readOnly: false,
        createdAt: t.createdAt,
      })),
    [todos],
  );

  const allTasks = useMemo<UnifiedTask[]>(() => [...agentTasks, ...projectTasks], [agentTasks, projectTasks]);

  const counts = useMemo(() => {
    let pending = 0;
    let inProgress = 0;
    let completed = 0;
    for (const t of allTasks) {
      if (t.status === "completed") completed++;
      else if (t.status === "in_progress") inProgress++;
      else pending++;
    }
    const total = allTasks.length;
    const ratio = total > 0 ? completed / total : 0;
    return {
      total,
      pending,
      inProgress,
      completed,
      ratio,
      pct: Math.round(ratio * 100),
      completedPct: total > 0 ? (completed / total) * 100 : 0,
      inProgressPct: total > 0 ? (inProgress / total) * 100 : 0,
      pendingPct: total > 0 ? (pending / total) * 100 : 0,
    };
  }, [allTasks]);

  const completedProjectCount = useMemo(() => todos.filter((t) => t.status === "completed").length, [todos]);

  const addTodo = (e: FormEvent) => {
    e.preventDefault();
    const content = draft.trim();
    if (!content) return;
    const item: ProjectTodo = {
      id: nextId(),
      content,
      status: "pending",
      priority,
      createdAt: Date.now(),
    };
    updateTodos((prev) => [item, ...prev]);
    setDraft("");
  };

  const setStatus = useCallback(
    (id: string, status: TaskStatus) => {
      updateTodos((prev) => prev.map((t) => (t.id === id ? { ...t, status } : t)));
    },
    [updateTodos],
  );

  const cycleStatus = useCallback(
    (id: string) => {
      updateTodos((prev) =>
        prev.map((t) => {
          if (t.id !== id) return t;
          const next: TaskStatus = t.status === "pending" ? "in_progress" : t.status === "in_progress" ? "completed" : "pending";
          return { ...t, status: next };
        }),
      );
    },
    [updateTodos],
  );

  const toggleCompleted = useCallback(
    (id: string) => {
      updateTodos((prev) =>
        prev.map((t) => (t.id === id ? { ...t, status: t.status === "completed" ? "pending" : "completed" } : t)),
      );
    },
    [updateTodos],
  );

  const removeTodo = useCallback(
    (id: string) => {
      updateTodos((prev) => prev.filter((t) => t.id !== id));
      if (editingId === id) {
        setEditingId(null);
        setEditText("");
      }
    },
    [editingId, updateTodos],
  );

  const clearCompleted = useCallback(() => {
    updateTodos((prev) => prev.filter((t) => t.status !== "completed"));
  }, [updateTodos]);

  const startEdit = useCallback((task: UnifiedTask) => {
    if (task.readOnly) return;
    setEditingId(task.id);
    setEditText(task.content);
  }, []);

  const commitEdit = useCallback(() => {
    if (!editingId) return;
    const trimmed = editText.trim();
    if (trimmed) {
      updateTodos((prev) => prev.map((t) => (t.id === editingId ? { ...t, content: trimmed } : t)));
    }
    setEditingId(null);
    setEditText("");
  }, [editText, editingId, updateTodos]);

  const cancelEdit = useCallback(() => {
    setEditingId(null);
    setEditText("");
  }, []);

  const sendToAgent = useCallback(
    (task: UnifiedTask) => {
      useStore.getState().insertIntoComposer(task.content);
      flash(task.id, "Im Eingabefeld");
    },
    [flash],
  );

  const dispatchAsGoal = useCallback(
    (task: UnifiedTask) => {
      if (!task.readOnly) {
        setStatus(task.id, "in_progress");
      }
      const st = useStore.getState();
      const canDirectSend =
        st.phase === "ready" && (session ? !session.running && !session.readOnly : Boolean(st.activeProject));

      if (canDirectSend) {
        void runGoal(
          task.content,
          (roundText, rule, sid) =>
            useStore.getState().send(roundText, [], {
              sessionId: sid ?? session?.id,
              prefix: rule,
            }),
          session ? { sessionId: session.id } : {},
        );
        flash(task.id, "Als Ziel gestartet");
      } else {
        st.insertIntoComposer(`/goal ${task.content}`);
        flash(task.id, "/goal eingefügt");
      }
    },
    [flash, session, setStatus],
  );

  const handleDragStart = (e: DragEvent, task: UnifiedTask) => {
    if (task.readOnly) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData("text/plain", task.id);
    e.dataTransfer.effectAllowed = "move";
    setDraggedId(task.id);
  };

  const handleDragOver = (e: DragEvent, status: TaskStatus) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverCol !== status) setDragOverCol(status);
  };

  const handleDrop = (e: DragEvent, status: TaskStatus) => {
    e.preventDefault();
    const id = draggedId || e.dataTransfer.getData("text/plain");
    if (id && !id.startsWith("agent-")) {
      setStatus(id, status);
    }
    setDraggedId(null);
    setDragOverCol(null);
  };

  const handleDragEnd = () => {
    setDraggedId(null);
    setDragOverCol(null);
  };

  const filteredList = useMemo(() => {
    if (filter === "open") return allTasks.filter((t) => t.status !== "completed");
    if (filter === "completed") return allTasks.filter((t) => t.status === "completed");
    return allTasks;
  }, [allTasks, filter]);

  const goalActive =
    activeGoal && (activeGoal.status === "running" || activeGoal.status === "verifying" || activeGoal.status === "paused");

  return (
    <div className="space-y-3.5" data-brise="todo-visual">
      {/* Zusammenfassung mit Fortschrittsring & segmentiertem Balken */}
      <div className="rounded-2xl border border-line bg-elev p-3.5">
        <div className="flex items-center gap-3.5">
          <div className="relative flex h-[44px] w-[44px] shrink-0 items-center justify-center">
            <Ring value={counts.ratio} size={44} stroke={5} />
            <span className="pointer-events-none absolute text-[0.72em] font-semibold tabular-nums text-fg">
              {counts.pct}%
            </span>
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-fg">Aufgaben</span>
              <span className="rounded-full bg-hover px-1.5 py-0.5 text-[0.74em] font-medium tabular-nums text-fg-2">
                {counts.completed}/{counts.total}
              </span>
              {goalActive && (
                <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-accent/35 bg-accent-soft px-2 py-0.5 text-[0.72em] font-medium text-accent">
                  <Target className="h-3 w-3 shrink-0" />
                  <span className="tabular-nums">
                    Runde {activeGoal.round}/{activeGoal.maxRounds}
                  </span>
                </span>
              )}
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8em] text-muted">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-line-strong" />
                <span className="tabular-nums font-medium text-fg-2">{counts.pending}</span> Offen
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className={clsx("h-2 w-2 rounded-full bg-accent", counts.inProgress > 0 && "animate-pulse")} />
                <span className="tabular-nums font-medium text-fg-2">{counts.inProgress}</span> Aktiv
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-ok" />
                <span className="tabular-nums font-medium text-fg-2">{counts.completed}</span> Erledigt
              </span>
            </div>
          </div>
        </div>

        {/* Segmentierter Fortschrittsbalken */}
        <div
          className="mt-3 flex h-2 w-full overflow-hidden rounded-full bg-line"
          role="progressbar"
          aria-valuenow={counts.pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Aufgabenfortschritt"
        >
          {counts.completedPct > 0 && (
            <div
              className="h-full bg-ok transition-all duration-300"
              style={{ width: `${counts.completedPct}%` }}
              title={`${counts.completed} erledigt`}
            />
          )}
          {counts.inProgressPct > 0 && (
            <div
              className="h-full bg-accent transition-all duration-300"
              style={{ width: `${counts.inProgressPct}%` }}
              title={`${counts.inProgress} aktiv`}
            />
          )}
          {counts.pendingPct > 0 && (
            <div
              className="h-full bg-line-strong/70 transition-all duration-300"
              style={{ width: `${counts.pendingPct}%` }}
              title={`${counts.pending} offen`}
            />
          )}
        </div>

        {(agentTasks.length > 0 || projectTasks.length > 0) && (
          <div className="mt-2.5 flex items-center justify-between gap-2 text-[0.75em] text-muted">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex items-center gap-1">
                <Bot className="h-3 w-3 text-accent" />
                Agent-Plan: <strong className="font-medium tabular-nums text-fg-2">{agentTasks.length}</strong>
              </span>
              <span className="inline-flex items-center gap-1">
                <FolderKanban className="h-3 w-3 text-muted" />
                Projekt: <strong className="font-medium tabular-nums text-fg-2">{projectTasks.length}</strong>
              </span>
            </div>
            {completedProjectCount > 0 && (
              <button
                type="button"
                onClick={clearCompleted}
                className="rounded-md px-1.5 py-0.5 text-[0.95em] text-muted transition-colors hover:bg-hover hover:text-fg"
                title="Alle erledigten Projekt-ToDos entfernen"
              >
                Erledigte aufräumen
              </button>
            )}
          </div>
        )}
      </div>

      {/* Schnell-Eingabe für neue Projekt-ToDos */}
      <form onSubmit={addTodo} className="rounded-xl border border-line bg-elev p-2">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Neue Projekt-Aufgabe hinzufügen …"
            className="h-8 min-w-0 flex-1 rounded-lg border border-transparent bg-panel px-2.5 text-[0.88em] text-fg outline-none placeholder:text-muted focus:border-accent"
          />
          <button
            type="submit"
            disabled={!draft.trim()}
            title="Aufgabe hinzufügen"
            aria-label="Aufgabe hinzufügen"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-fg text-bg transition-opacity hover:opacity-85 disabled:pointer-events-none disabled:opacity-35"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-2 px-0.5">
          <span className="text-[0.74em] text-muted">Priorität</span>
          <div className="flex items-center gap-1">
            {(["high", "medium", "low"] as const).map((p) => {
              const meta = PRIORITY_META[p];
              const active = priority === p;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPriority(p)}
                  className={clsx(
                    "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[0.74em] font-medium transition-colors",
                    active ? meta.badge : "border-transparent text-muted hover:bg-hover hover:text-fg",
                  )}
                >
                  <span className={clsx("h-1.5 w-1.5 rounded-full", meta.dot)} />
                  {meta.label}
                </button>
              );
            })}
          </div>
        </div>
      </form>

      {/* Aktive Untersessions (Master/Orchestrator Live-Fortschritt) */}
      {subs.length > 0 && (
        <SubSessionsCard
          subs={subs}
          liveSessions={liveSessions}
          open={subsOpen}
          onToggle={() => setSubsOpen((v) => !v)}
        />
      )}

      {/* Ansichts-Umschalter: Pipeline / Board / Liste */}
      <div className="grid grid-cols-3 gap-0.5 rounded-xl border border-line bg-hover/70 p-0.5" role="tablist" aria-label="Darstellung">
        {(
          [
            { id: "pipeline", label: "Pipeline", icon: Workflow },
            { id: "board", label: "Board", icon: Columns3 },
            { id: "list", label: "Liste", icon: ListChecks },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = view === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setView(tab.id)}
              className={clsx(
                "flex h-7 items-center justify-center gap-1.5 rounded-[9px] text-[0.82em] font-medium transition-all",
                active ? "bg-elev text-fg shadow-soft" : "text-muted hover:text-fg",
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Hauptansicht */}
      {allTasks.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line-strong bg-elev/50 px-4 py-8 text-center">
          <ListChecks className="mx-auto h-6 w-6 text-muted/70" />
          <div className="mt-2 text-[0.9em] font-medium text-fg-2">Noch keine Aufgaben</div>
          <p className="mt-1 text-[0.8em] text-muted">
            Lege oben eigene Projekt-ToDos an oder starte eine mehrstufige Aufgabe – der Agent-Plan erscheint hier automatisch live.
          </p>
        </div>
      ) : view === "pipeline" ? (
        <PipelineView
          tasks={allTasks}
          editingId={editingId}
          editText={editText}
          feedback={feedback}
          onEditText={setEditText}
          onStartEdit={startEdit}
          onCommitEdit={commitEdit}
          onCancelEdit={cancelEdit}
          onCycleStatus={cycleStatus}
          onSetStatus={setStatus}
          onRemove={removeTodo}
          onSendToAgent={sendToAgent}
          onDispatchGoal={dispatchAsGoal}
        />
      ) : view === "board" ? (
        <BoardView
          tasks={allTasks}
          draggedId={draggedId}
          dragOverCol={dragOverCol}
          editingId={editingId}
          editText={editText}
          feedback={feedback}
          onEditText={setEditText}
          onStartEdit={startEdit}
          onCommitEdit={commitEdit}
          onCancelEdit={cancelEdit}
          onSetStatus={setStatus}
          onRemove={removeTodo}
          onSendToAgent={sendToAgent}
          onDispatchGoal={dispatchAsGoal}
          onDragStart={handleDragStart}
          onDragOver={handleDragOver}
          onDragLeave={() => setDragOverCol(null)}
          onDrop={handleDrop}
          onDragEnd={handleDragEnd}
        />
      ) : (
        <ListView
          tasks={filteredList}
          counts={counts}
          filter={filter}
          onFilter={setFilter}
          editingId={editingId}
          editText={editText}
          feedback={feedback}
          onEditText={setEditText}
          onStartEdit={startEdit}
          onCommitEdit={commitEdit}
          onCancelEdit={cancelEdit}
          onToggleCompleted={toggleCompleted}
          onSetStatus={setStatus}
          onRemove={removeTodo}
          onSendToAgent={sendToAgent}
          onDispatchGoal={dispatchAsGoal}
        />
      )}
    </div>
  );
}

// ---------- Aktive Untersessions ----------

function SubSessionsCard({
  subs,
  liveSessions,
  open,
  onToggle,
}: {
  subs: SubSession[];
  liveSessions: Record<string, Session>;
  open: boolean;
  onToggle: () => void;
}) {
  const selectSession = useStore((s) => s.selectSession);
  const statuses = subs.map((sub) => ({ sub, status: liveStatus(sub, liveSessions[sub.id]) }));
  const activeCount = statuses.filter((x) => isSubActive(x.status)).length;
  const doneCount = statuses.filter((x) => isSubDone(x.status)).length;
  const pct = subs.length > 0 ? Math.round((doneCount / subs.length) * 100) : 0;

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-elev">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-hover/60"
      >
        <GitBranch className="h-3.5 w-3.5 shrink-0 text-accent" />
        <span className="text-[0.84em] font-medium text-fg">Aktive Untersessions</span>
        <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[0.72em] font-medium tabular-nums text-accent">
          {activeCount > 0 ? `${activeCount} aktiv` : `${doneCount}/${subs.length} fertig`}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <div className="h-1.5 w-12 overflow-hidden rounded-full bg-line">
            <div className="h-full rounded-full bg-ok transition-all duration-300" style={{ width: `${pct}%` }} />
          </div>
          <ChevronDown className={clsx("h-3.5 w-3.5 text-muted transition-transform", open && "rotate-180")} />
        </div>
      </button>

      {open && (
        <div className="divide-y divide-line border-t border-line">
          {statuses.map(({ sub, status }) => {
            const running = status === "starting" || status === "running";
            const waiting = status === "waiting";
            const done = isSubDone(status);
            const failed = status === "error";
            return (
              <button
                key={sub.id}
                type="button"
                onClick={() => void selectSession(sub.id)}
                className="group flex w-full items-start gap-2.5 px-3 py-2 text-left transition-colors hover:bg-hover/70"
                title={`Untersession öffnen: ${sub.title || sub.task}`}
              >
                <span className="mt-0.5 shrink-0">
                  {running ? (
                    <Spinner className="h-3.5 w-3.5 text-accent" />
                  ) : waiting ? (
                    <Clock className="h-3.5 w-3.5 animate-pulse text-warn" />
                  ) : done ? (
                    <CircleCheck className="h-3.5 w-3.5 text-ok" />
                  ) : failed ? (
                    <AlertCircle className="h-3.5 w-3.5 text-bad" />
                  ) : (
                    <Circle className="h-3.5 w-3.5 text-muted" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[0.84em] font-medium text-fg">{sub.title || sub.task}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.74em] text-muted">
                    <span
                      className={clsx(
                        running && "text-accent",
                        waiting && "text-warn",
                        done && "text-ok",
                        failed && "text-bad",
                      )}
                    >
                      {STATUS_LABEL[status]}
                    </span>
                    <span className="tabular-nums">· {sub.turns} Schritte</span>
                    {sub.branch && <span className="truncate font-mono text-[0.95em]">· {sub.branch}</span>}
                  </div>
                </div>
                <ArrowUpRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted opacity-0 transition-opacity group-hover:opacity-100" />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------- Gemeinsame Teilkomponenten ----------

function SourceBadge({ source }: { source: "agent" | "project" }) {
  if (source === "agent") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-accent/25 bg-accent-soft px-1.5 py-px text-[0.72em] font-medium text-accent">
        <Bot className="h-2.5 w-2.5" />
        Agent
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-line bg-hover px-1.5 py-px text-[0.72em] font-medium text-fg-2">
      <FolderKanban className="h-2.5 w-2.5 text-muted" />
      Projekt
    </span>
  );
}

function PriorityPill({ priority }: { priority?: TaskPriority }) {
  if (!priority) return null;
  const meta = PRIORITY_META[priority];
  return (
    <span className={clsx("inline-flex items-center gap-1 rounded-md border px-1.5 py-px text-[0.72em] font-medium", meta.badge)}>
      <span className={clsx("h-1.5 w-1.5 rounded-full", meta.dot)} />
      {meta.label}
    </span>
  );
}

function InlineEdit({
  value,
  onChange,
  onCommit,
  onCancel,
}: {
  value: string;
  onChange: (v: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex items-center gap-1">
      <input
        autoFocus
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onCommit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        onBlur={onCommit}
        className="h-7 min-w-0 flex-1 rounded-md border border-accent bg-panel px-2 text-[0.86em] text-fg outline-none"
      />
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onCommit}
        title="Speichern"
        aria-label="Speichern"
        className="flex h-6 w-6 items-center justify-center rounded-md bg-accent text-accent-fg"
      >
        <Check className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onCancel}
        title="Abbrechen"
        aria-label="Abbrechen"
        className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function DispatchButtons({
  task,
  feedback,
  onSendToAgent,
  onDispatchGoal,
}: {
  task: UnifiedTask;
  feedback: { id: string; text: string } | null;
  onSendToAgent: (task: UnifiedTask) => void;
  onDispatchGoal: (task: UnifiedTask) => void;
}) {
  if (task.readOnly || task.status !== "pending") return null;
  const isFlashed = feedback?.id === task.id;
  if (isFlashed) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-ok-soft px-2 py-0.5 text-[0.74em] font-medium text-ok">
        <Check className="h-3 w-3" />
        {feedback.text}
      </span>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-1">
      <button
        type="button"
        onClick={() => onSendToAgent(task)}
        title="Aufgabe in das Eingabefeld übernehmen"
        className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-panel px-2 text-[0.74em] font-medium text-fg-2 transition-colors hover:border-line-strong hover:bg-hover hover:text-fg"
      >
        <Send className="h-2.5 w-2.5" />
        An Agent
      </button>
      <button
        type="button"
        onClick={() => onDispatchGoal(task)}
        title="Als autonomes /goal starten (oder einfügen, falls gerade aktiv)"
        className="inline-flex h-6 items-center gap-1 rounded-md border border-accent/35 bg-accent-soft px-2 text-[0.74em] font-medium text-accent transition-colors hover:bg-accent hover:text-accent-fg"
      >
        <Target className="h-2.5 w-2.5" />
        Als /goal
      </button>
    </div>
  );
}

// ---------- 1. Pipeline (Zeitstrahl) ----------

function PipelineView({
  tasks,
  editingId,
  editText,
  feedback,
  onEditText,
  onStartEdit,
  onCommitEdit,
  onCancelEdit,
  onCycleStatus,
  onSetStatus,
  onRemove,
  onSendToAgent,
  onDispatchGoal,
}: {
  tasks: UnifiedTask[];
  editingId: string | null;
  editText: string;
  feedback: { id: string; text: string } | null;
  onEditText: (v: string) => void;
  onStartEdit: (task: UnifiedTask) => void;
  onCommitEdit: () => void;
  onCancelEdit: () => void;
  onCycleStatus: (id: string) => void;
  onSetStatus: (id: string, status: TaskStatus) => void;
  onRemove: (id: string) => void;
  onSendToAgent: (task: UnifiedTask) => void;
  onDispatchGoal: (task: UnifiedTask) => void;
}) {
  return (
    <div className="space-y-0">
      {tasks.map((task, idx) => {
        const isFirst = idx === 0;
        const isLast = idx === tasks.length - 1;
        const prevCompleted = idx > 0 && tasks[idx - 1].status === "completed";
        const isCompleted = task.status === "completed";
        const isActive = task.status === "in_progress";
        const isEditing = editingId === task.id;

        return (
          <div key={task.id} className="group flex items-stretch gap-2.5">
            {/* Vertikale Zeitstrahl-Schiene + Knoten */}
            <div className="flex w-6 shrink-0 flex-col items-center">
              <div
                className={clsx(
                  "w-0.5 flex-none",
                  isFirst ? "h-3 bg-transparent" : prevCompleted ? "h-3 bg-ok/50" : "h-3 bg-line-strong",
                )}
              />
              <button
                type="button"
                disabled={task.readOnly}
                onClick={() => !task.readOnly && onCycleStatus(task.id)}
                title={
                  task.readOnly
                    ? "Vom Agenten verwaltet"
                    : isCompleted
                      ? "Wieder öffnen"
                      : isActive
                        ? "Als erledigt markieren"
                        : "In Arbeit setzen"
                }
                className={clsx(
                  "relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-all",
                  isCompleted
                    ? "border-ok/40 bg-ok-soft text-ok"
                    : isActive
                      ? "border-accent bg-accent-soft text-accent ring-2 ring-accent/20"
                      : "border-line-strong bg-elev text-muted",
                  !task.readOnly && "hover:scale-105 hover:border-accent",
                )}
              >
                {isCompleted ? (
                  <Check className="h-3.5 w-3.5 stroke-[2.5]" />
                ) : isActive ? (
                  <Spinner className="h-3.5 w-3.5 animate-spin text-accent" />
                ) : (
                  <span className="text-[0.68em] font-semibold tabular-nums">{idx + 1}</span>
                )}
              </button>
              <div
                className={clsx(
                  "w-0.5 flex-1 min-h-3",
                  isLast ? "bg-transparent" : isCompleted ? "bg-ok/50" : "bg-line-strong",
                )}
              />
            </div>

            {/* Schritt-Karte */}
            <div
              className={clsx(
                "mb-2 min-w-0 flex-1 rounded-xl border px-3 py-2 transition-colors",
                isActive
                  ? "border-accent/45 bg-accent-soft/20"
                  : isCompleted
                    ? "border-line bg-elev/60 opacity-80"
                    : "border-line bg-elev hover:border-line-strong",
              )}
            >
              {isEditing ? (
                <InlineEdit value={editText} onChange={onEditText} onCommit={onCommitEdit} onCancel={onCancelEdit} />
              ) : (
                <div
                  onDoubleClick={() => onStartEdit(task)}
                  className={clsx(
                    "break-words text-[0.88em] leading-snug selectable",
                    isCompleted && "text-muted line-through",
                    isActive && "font-medium text-fg",
                  )}
                >
                  {task.content}
                </div>
              )}

              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <SourceBadge source={task.source} />
                <PriorityPill priority={task.priority} />
                {isActive && (
                  <span className="inline-flex items-center gap-1 text-[0.72em] font-medium text-accent">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
                    In Arbeit
                  </span>
                )}

                {!task.readOnly && !isEditing && (
                  <div className="ml-auto flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                    {task.status !== "completed" ? (
                      <button
                        type="button"
                        onClick={() => onSetStatus(task.id, "completed")}
                        title="Erledigen"
                        aria-label="Erledigen"
                        className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-ok-soft hover:text-ok"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onSetStatus(task.id, "pending")}
                        title="Wieder öffnen"
                        aria-label="Wieder öffnen"
                        className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onStartEdit(task)}
                      title="Bearbeiten"
                      aria-label="Bearbeiten"
                      className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemove(task.id)}
                      title="Löschen"
                      aria-label="Löschen"
                      className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-bad-soft hover:text-bad"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>

              {!task.readOnly && task.status === "pending" && !isEditing && (
                <div className="mt-2 border-t border-line/70 pt-2">
                  <DispatchButtons
                    task={task}
                    feedback={feedback}
                    onSendToAgent={onSendToAgent}
                    onDispatchGoal={onDispatchGoal}
                  />
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------- 2. Board (Kanban) ----------

function BoardView({
  tasks,
  draggedId,
  dragOverCol,
  editingId,
  editText,
  feedback,
  onEditText,
  onStartEdit,
  onCommitEdit,
  onCancelEdit,
  onSetStatus,
  onRemove,
  onSendToAgent,
  onDispatchGoal,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
}: {
  tasks: UnifiedTask[];
  draggedId: string | null;
  dragOverCol: TaskStatus | null;
  editingId: string | null;
  editText: string;
  feedback: { id: string; text: string } | null;
  onEditText: (v: string) => void;
  onStartEdit: (task: UnifiedTask) => void;
  onCommitEdit: () => void;
  onCancelEdit: () => void;
  onSetStatus: (id: string, status: TaskStatus) => void;
  onRemove: (id: string) => void;
  onSendToAgent: (task: UnifiedTask) => void;
  onDispatchGoal: (task: UnifiedTask) => void;
  onDragStart: (e: DragEvent, task: UnifiedTask) => void;
  onDragOver: (e: DragEvent, status: TaskStatus) => void;
  onDragLeave: () => void;
  onDrop: (e: DragEvent, status: TaskStatus) => void;
  onDragEnd: () => void;
}) {
  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-2.5 @[560px]:grid-cols-3">
        {COLUMNS.map((col) => {
          const items = tasks.filter((t) => t.status === col.status);
          const isDropTarget = dragOverCol === col.status && Boolean(draggedId);
          return (
            <div
              key={col.status}
              onDragOver={(e) => onDragOver(e, col.status)}
              onDragLeave={onDragLeave}
              onDrop={(e) => onDrop(e, col.status)}
              className={clsx(
                "flex flex-col rounded-xl border bg-elev/60 p-2 transition-colors",
                isDropTarget ? "border-accent bg-accent-soft/25 ring-1 ring-accent/30" : "border-line",
              )}
            >
              {/* Spaltenkopf */}
              <div className="mb-2 flex items-center gap-2 px-1">
                <span className={clsx("h-2 w-2 rounded-full", col.dot)} />
                <span className="text-[0.82em] font-semibold text-fg">{col.label}</span>
                <span className="ml-auto rounded-full bg-hover px-1.5 py-px text-[0.72em] font-medium tabular-nums text-muted">
                  {items.length}
                </span>
              </div>

              {/* Karten */}
              {items.length === 0 ? (
                <div
                  className={clsx(
                    "rounded-lg border border-dashed px-2.5 py-4 text-center text-[0.76em] text-muted",
                    isDropTarget ? "border-accent/50 text-accent" : "border-line",
                  )}
                >
                  {isDropTarget ? "Hier ablegen" : "Keine Aufgaben"}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {items.map((task) => {
                    const isEditing = editingId === task.id;
                    const isDragging = draggedId === task.id;
                    return (
                      <div
                        key={task.id}
                        draggable={!task.readOnly && !isEditing}
                        onDragStart={(e) => onDragStart(e, task)}
                        onDragEnd={onDragEnd}
                        className={clsx(
                          "group rounded-lg border bg-elev p-2.5 transition-all",
                          task.status === "in_progress" ? "border-accent/40" : "border-line hover:border-line-strong",
                          isDragging && "opacity-40",
                          !task.readOnly && !isEditing && "cursor-grab active:cursor-grabbing",
                        )}
                      >
                        <div className="flex items-start gap-1.5">
                          {!task.readOnly && (
                            <GripVertical className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted/60 opacity-60 group-hover:opacity-100" />
                          )}
                          <div className="min-w-0 flex-1">
                            {isEditing ? (
                              <InlineEdit
                                value={editText}
                                onChange={onEditText}
                                onCommit={onCommitEdit}
                                onCancel={onCancelEdit}
                              />
                            ) : (
                              <div
                                onDoubleClick={() => onStartEdit(task)}
                                className={clsx(
                                  "break-words text-[0.84em] leading-snug selectable",
                                  task.status === "completed" && "text-muted line-through",
                                )}
                              >
                                {task.content}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="mt-2 flex flex-wrap items-center gap-1">
                          <SourceBadge source={task.source} />
                          <PriorityPill priority={task.priority} />
                        </div>

                        {/* 1-Klick Statuswechsel & autonome Aktionen */}
                        {!task.readOnly && !isEditing && (
                          <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-line/70 pt-1.5">
                            {col.status === "pending" && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onSetStatus(task.id, "in_progress")}
                                  title="In Arbeit verschieben"
                                  className="inline-flex h-6 items-center gap-1 rounded-md bg-hover px-1.5 text-[0.72em] font-medium text-fg-2 hover:bg-accent-soft hover:text-accent"
                                >
                                  <Play className="h-2.5 w-2.5" />
                                  Starten
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onSetStatus(task.id, "completed")}
                                  title="Als erledigt markieren"
                                  className="inline-flex h-6 items-center gap-1 rounded-md bg-hover px-1.5 text-[0.72em] font-medium text-fg-2 hover:bg-ok-soft hover:text-ok"
                                >
                                  <Check className="h-2.5 w-2.5" />
                                  Fertig
                                </button>
                              </>
                            )}
                            {col.status === "in_progress" && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onSetStatus(task.id, "completed")}
                                  title="Als erledigt markieren"
                                  className="inline-flex h-6 items-center gap-1 rounded-md bg-ok-soft px-1.5 text-[0.72em] font-medium text-ok hover:opacity-85"
                                >
                                  <Check className="h-2.5 w-2.5" />
                                  Erledigen
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onSetStatus(task.id, "pending")}
                                  title="Zurück nach Offen"
                                  className="inline-flex h-6 items-center gap-1 rounded-md bg-hover px-1.5 text-[0.72em] font-medium text-muted hover:text-fg"
                                >
                                  <RotateCcw className="h-2.5 w-2.5" />
                                  Offen
                                </button>
                              </>
                            )}
                            {col.status === "completed" && (
                              <button
                                type="button"
                                onClick={() => onSetStatus(task.id, "pending")}
                                title="Wieder öffnen"
                                className="inline-flex h-6 items-center gap-1 rounded-md bg-hover px-1.5 text-[0.72em] font-medium text-muted hover:text-fg"
                              >
                                <RotateCcw className="h-2.5 w-2.5" />
                                Wieder öffnen
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => onRemove(task.id)}
                              title="Löschen"
                              aria-label="Löschen"
                              className="ml-auto flex h-6 w-6 items-center justify-center rounded-md text-muted opacity-0 transition-opacity hover:bg-bad-soft hover:text-bad group-hover:opacity-100"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>

                            {col.status === "pending" && (
                              <div className="mt-0.5 w-full">
                                <DispatchButtons
                                  task={task}
                                  feedback={feedback}
                                  onSendToAgent={onSendToAgent}
                                  onDispatchGoal={onDispatchGoal}
                                />
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------- 3. Liste (Kompakte Checkliste) ----------

function ListView({
  tasks,
  counts,
  filter,
  onFilter,
  editingId,
  editText,
  feedback,
  onEditText,
  onStartEdit,
  onCommitEdit,
  onCancelEdit,
  onToggleCompleted,
  onSetStatus,
  onRemove,
  onSendToAgent,
  onDispatchGoal,
}: {
  tasks: UnifiedTask[];
  counts: { total: number; pending: number; inProgress: number; completed: number };
  filter: ListFilter;
  onFilter: (f: ListFilter) => void;
  editingId: string | null;
  editText: string;
  feedback: { id: string; text: string } | null;
  onEditText: (v: string) => void;
  onStartEdit: (task: UnifiedTask) => void;
  onCommitEdit: () => void;
  onCancelEdit: () => void;
  onToggleCompleted: (id: string) => void;
  onSetStatus: (id: string, status: TaskStatus) => void;
  onRemove: (id: string) => void;
  onSendToAgent: (task: UnifiedTask) => void;
  onDispatchGoal: (task: UnifiedTask) => void;
}) {
  const openCount = counts.pending + counts.inProgress;
  return (
    <div className="space-y-2">
      {/* Filter-Leiste */}
      <div className="flex items-center gap-1">
        {(
          [
            { id: "all", label: "Alle", count: counts.total },
            { id: "open", label: "Offen", count: openCount },
            { id: "completed", label: "Erledigt", count: counts.completed },
          ] as const
        ).map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => onFilter(f.id)}
            className={clsx(
              "inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-[0.76em] font-medium transition-colors",
              filter === f.id
                ? "border-line-strong bg-elev text-fg shadow-soft"
                : "border-transparent text-muted hover:bg-hover hover:text-fg",
            )}
          >
            <span>{f.label}</span>
            <span className="tabular-nums text-muted">{f.count}</span>
          </button>
        ))}
      </div>

      {tasks.length === 0 ? (
        <div className="rounded-xl border border-line bg-elev px-4 py-6 text-center text-[0.84em] text-muted">
          Keine Aufgaben in diesem Filter.
        </div>
      ) : (
        <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-elev">
          {tasks.map((task) => {
            const isCompleted = task.status === "completed";
            const isActive = task.status === "in_progress";
            const isEditing = editingId === task.id;
            return (
              <div key={task.id} className={clsx("group px-3 py-2 transition-colors hover:bg-hover/40", isActive && "bg-accent-soft/15")}>
                <div className="flex items-start gap-2.5">
                  <button
                    type="button"
                    disabled={task.readOnly}
                    onClick={() => !task.readOnly && onToggleCompleted(task.id)}
                    title={task.readOnly ? "Vom Agenten verwaltet" : isCompleted ? "Als offen markieren" : "Als erledigt markieren"}
                    aria-label={isCompleted ? "Als offen markieren" : "Als erledigt markieren"}
                    className={clsx("mt-0.5 shrink-0", !task.readOnly && "hover:opacity-80")}
                  >
                    {isCompleted ? (
                      <CircleCheck className="h-4 w-4 text-ok" />
                    ) : isActive ? (
                      <Spinner className="h-4 w-4 text-accent" />
                    ) : (
                      <Circle className="h-4 w-4 text-muted" />
                    )}
                  </button>

                  <div className="min-w-0 flex-1">
                    {isEditing ? (
                      <InlineEdit value={editText} onChange={onEditText} onCommit={onCommitEdit} onCancel={onCancelEdit} />
                    ) : (
                      <div
                        onDoubleClick={() => onStartEdit(task)}
                        className={clsx(
                          "break-words text-[0.86em] leading-snug selectable",
                          isCompleted && "text-muted line-through",
                          isActive && "font-medium text-fg",
                        )}
                      >
                        {task.content}
                      </div>
                    )}

                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <SourceBadge source={task.source} />
                      <PriorityPill priority={task.priority} />
                      {isActive && <span className="text-[0.72em] font-medium text-accent">In Arbeit</span>}
                    </div>
                  </div>

                  {!task.readOnly && !isEditing && (
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                      {task.status === "pending" && (
                        <button
                          type="button"
                          onClick={() => onSetStatus(task.id, "in_progress")}
                          title="In Arbeit setzen"
                          aria-label="In Arbeit setzen"
                          className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-accent-soft hover:text-accent"
                        >
                          <Play className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onStartEdit(task)}
                        title="Bearbeiten"
                        aria-label="Bearbeiten"
                        className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemove(task.id)}
                        title="Löschen"
                        aria-label="Löschen"
                        className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-bad-soft hover:text-bad"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>

                {!task.readOnly && task.status === "pending" && !isEditing && (
                  <div className="mt-2 pl-6">
                    <DispatchButtons
                      task={task}
                      feedback={feedback}
                      onSendToAgent={onSendToAgent}
                      onDispatchGoal={onDispatchGoal}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
