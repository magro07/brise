import { memo, useEffect, useRef, useState } from "react";
import { shortcut } from "../../lib/platform";
import { listen } from "@tauri-apps/api/event";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { openUrl } from "@tauri-apps/plugin-opener";
import "@xterm/xterm/css/xterm.css";
import { Plus, SquareTerminal, X } from "lucide-react";
import { api } from "../../lib/acp";
import { basename, useStore } from "../../lib/store";
import { useTerminalRequest } from "../../lib/backends";
import { IconButton, clsx } from "../ui";

function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function theme() {
  const dark = document.documentElement.dataset.theme === "dark";
  return {
    background: cssVar("--panel"),
    foreground: cssVar("--fg"),
    cursor: cssVar("--accent"),
    selectionBackground: dark ? "#3a4a6a" : "#cddcfb",
    black: dark ? "#2a2a28" : "#1d1c1a",
    brightBlack: "#85827b",
  };
}

/** Ein Terminal-Tab: xterm.js an ein PTY im Backend gekoppelt. */
function TermView({
  cwd,
  visible,
  onExit,
  onTitle,
  command,
  args,
}: {
  cwd: string;
  visible: boolean;
  onExit: () => void;
  onTitle: (t: string) => void;
  command?: string;
  args?: string[];
}) {
  const box = useRef<HTMLDivElement>(null);
  const fit = useRef<FitAddon | null>(null);
  const term = useRef<XTerm | null>(null);
  const id = useRef<number | null>(null);
  const onExitRef = useRef(onExit);
  const onTitleRef = useRef(onTitle);
  onExitRef.current = onExit;
  onTitleRef.current = onTitle;

  useEffect(() => {
    const xterm = new XTerm({
      fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
      fontSize: 13,
      cursorBlink: true,
      allowProposedApi: true,
      theme: theme(),
      scrollback: 5000,
    });
    const fitAddon = new FitAddon();
    xterm.loadAddon(fitAddon);
    xterm.loadAddon(new WebLinksAddon((_, uri) => openUrl(uri)));
    xterm.open(box.current!);
    fitAddon.fit();
    term.current = xterm;
    fit.current = fitAddon;

    let disposed = false;
    const unlisten: (() => void)[] = [];
    // Vor termOpen abonnieren und erste Ausgaben zwischenspeichern, bis die ID feststeht.
    const early = new Map<number, string[]>();
    const earlyExit = new Set<number>();
    (async () => {
      try {
        unlisten.push(
          await listen<{ id: number; data: string }>("term:data", (e) => {
            if (disposed) return;
            if (id.current == null) {
              const list = early.get(e.payload.id) ?? [];
              list.push(e.payload.data);
              early.set(e.payload.id, list);
            } else if (e.payload.id === id.current) {
              xterm.write(e.payload.data);
            }
          }),
        );
        unlisten.push(
          await listen<{ id: number }>("term:exit", (e) => {
            if (disposed) return;
            if (id.current == null) earlyExit.add(e.payload.id);
            else if (e.payload.id === id.current) onExitRef.current();
          }),
        );
        const termId = await api.termOpen(cwd, Math.max(2, xterm.cols), Math.max(2, xterm.rows), args);
        if (disposed) return void api.termClose(termId);
        id.current = termId;
        const buffered = early.get(termId);
        early.clear();
        if (buffered) for (const chunk of buffered) xterm.write(chunk);
        if (earlyExit.has(termId)) {
          earlyExit.clear();
          onExitRef.current();
          return;
        }
        earlyExit.clear();
        // Kurz warten, bis die Shell ihren Prompt geschrieben hat.
        if (command) setTimeout(() => !disposed && id.current === termId && void api.termWrite(termId, `${command}\r`), 400);
      } catch (e) {
        if (!disposed) xterm.writeln(`\r\n[Terminal-Fehler: ${e}]`);
      }
    })();
    const input = xterm.onData((d) => id.current && void api.termWrite(id.current, d));
    const title = xterm.onTitleChange((t) => onTitleRef.current(t));
    const resize = xterm.onResize(({ cols, rows }) => id.current && void api.termResize(id.current, cols, rows));
    // Farben mitziehen, wenn das Theme wechselt.
    const observer = new MutationObserver(() => (xterm.options.theme = theme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    return () => {
      disposed = true;
      observer.disconnect();
      input.dispose();
      title.dispose();
      resize.dispose();
      unlisten.forEach((f) => f());
      if (id.current) void api.termClose(id.current);
      xterm.dispose();
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    const el = box.current!;
    const ro = new ResizeObserver(() => {
      try {
        fit.current?.fit();
      } catch {
        /* während des Ausblendens */
      }
    });
    ro.observe(el);
    term.current?.focus();
    return () => ro.disconnect();
  }, [visible]);

  return <div ref={box} className={clsx("h-full w-full px-2 pt-1", !visible && "hidden")} />;
}

interface Tab {
  key: number;
  title: string;
  cwd: string;
  command?: string;
  args?: string[];
}

let tabCounter = 0;

/** Terminal-Bereich unter dem Chat (Strg+ö / Strg+`). */
export const TerminalPanel = memo(function TerminalPanel({ cwd }: { cwd: string }) {
  const open = useStore((s) => s.terminalOpen);
  const set = useStore((s) => s.set);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [height, setHeight] = useState(280);

  const add = (opts?: { command?: string; args?: string[]; title?: string }) => {
    const key = ++tabCounter;
    setTabs((t) => [
      ...t,
      {
        key,
        cwd,
        title: opts?.title ?? (opts?.command ? "Anmeldung" : basename(cwd)),
        command: opts?.command,
        args: opts?.args,
      },
    ]);
    setActive(key);
  };
  const requestSeq = useTerminalRequest((s) => s.seq);
  useEffect(() => {
    const req = useTerminalRequest.getState().take();
    if (req) add(req);
  }, [requestSeq]);
  const close = (key: number) => {
    setTabs((t) => {
      const rest = t.filter((x) => x.key !== key);
      setActive((cur) => (cur === key ? (rest[rest.length - 1]?.key ?? null) : cur));
      if (!rest.length) set({ terminalOpen: false });
      return rest;
    });
  };

  useEffect(() => {
    if (open && tabs.length === 0 && !useTerminalRequest.getState().launch) add();
  }, [open]);

  if (!tabs.length) return null;
  return (
    <div data-brise="terminal" className={clsx("flex shrink-0 flex-col border-t border-line bg-panel", !open && "hidden")} style={{ height }}>
      <div
        className="h-1 cursor-row-resize hover:bg-accent/40"
        onMouseDown={(e) => {
          e.preventDefault();
          const startY = e.clientY;
          const startH = height;
          const move = (ev: MouseEvent) => setHeight(Math.min(700, Math.max(120, startH + startY - ev.clientY)));
          const up = () => {
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
          };
          window.addEventListener("mousemove", move);
          window.addEventListener("mouseup", up);
        }}
      />
      <div className="flex h-8 items-center gap-1 px-2">
        <SquareTerminal className="mx-1 h-3.5 w-3.5 text-muted" />
        {tabs.map((t) => (
          <div
            key={t.key}
            className={clsx("group flex h-6 items-center gap-1 rounded-md pl-2 pr-1 text-[0.82em]", active === t.key ? "bg-active text-fg" : "text-muted hover:bg-hover")}
          >
            <button onClick={() => setActive(t.key)} className="max-w-[180px] truncate">
              {t.title}
            </button>
            <button className="opacity-0 hover:text-fg group-hover:opacity-100" onClick={() => close(t.key)} aria-label="Terminal schließen">
              <X className="h-3 w-3" />
            </button>
          </div>
        ))}
        <IconButton label="Neues Terminal" size="sm" onClick={() => add()}>
          <Plus className="h-3.5 w-3.5" />
        </IconButton>
        <div className="flex-1" />
        <IconButton label={`Ausblenden (${shortcut("J")})`} size="sm" onClick={() => set({ terminalOpen: false })}>
          <X className="h-3.5 w-3.5" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1">
        {tabs.map((t) => (
          <TermView
            key={t.key}
            cwd={t.cwd}
            visible={open && active === t.key}
            command={t.command}
            args={t.args}
            onExit={() => close(t.key)}
            onTitle={(title) => setTabs((all) => all.map((x) => (x.key === t.key ? { ...x, title: title || x.title } : x)))}
          />
        ))}
      </div>
    </div>
  );
});
