import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronDown, Folder, FolderOpen, FolderPlus, Globe, KeyRound, LogIn, RefreshCw } from "lucide-react";
import { basename, useStore } from "../../lib/store";
import { Button, Logo, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Spinner, clsx } from "../ui";
import { pickProject } from "../layout/Sidebar";
import { BackendChoice } from "../agents/BackendChoice";

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center bg-bg p-6" data-tauri-drag-region>
      <div className="w-[min(460px,100%)] text-center fade-in">{children}</div>
    </div>
  );
}

export function StartScreen() {
  const phase = useStore((s) => s.phase);
  const error = useStore((s) => s.error);
  const { connect } = useStore.getState();

  return (
    <Shell>
      <div className="mb-6 flex justify-center">
        <Logo size={64} />
      </div>
      {phase === "connecting" && (
        <div className="flex items-center justify-center gap-2 text-muted">
          <Spinner /> Starte {useStore.getState().prefs.defaultBackend === "brise" ? "Brise-Harness" : useStore.getState().prefs.defaultBackend === "vibe" ? "Mistral Vibe" : "den Agenten"} …
        </div>
      )}
      {phase === "login" && <LoginStep />}
      {phase === "no-vibe" && <InstallStep />}
      {phase === "login" && <BackendChoice />}
      {phase === "error" && (
        <>
          <div className="mb-3 flex justify-center text-bad">
            <AlertTriangle className="h-6 w-6" />
          </div>
          <h1 className="text-[1.4em] font-semibold">Verbindung zum Agenten unterbrochen</h1>
          <pre className="mt-3 whitespace-pre-wrap rounded-lg bg-bad-soft p-3 text-left text-[0.85em] text-bad selectable">{error}</pre>
          <Button variant="primary" className="mt-5" onClick={() => connect()}>
            <RefreshCw className="h-4 w-4" /> Neu verbinden
          </Button>
        </>
      )}
    </Shell>
  );
}

/** Erster Start ohne Vibe: Agent wählen – Vibe installiert Brise selbst, die anderen per npm. */
function InstallStep() {
  const install = useStore((s) => s.install);
  const { connect } = useStore.getState();
  const log = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [install.lines.length]);
  return (
    <>
      <h1 className="text-[1.6em] font-semibold tracking-tight">Agenten verbinden</h1>
      <p className="mt-2 text-fg-2">
        Brise arbeitet mit Coding-Agenten deiner Wahl: Claude Code, Codex, Gemini CLI oder Mistral Vibe – auch mehreren nebeneinander. Wähle, womit du anfangen willst. Brise installiert den Agenten in einen eigenen Ordner, ein Terminal brauchst du dafür nicht.
      </p>
      {!install.running && install.lines.length === 0 && (
        <>
          <BackendChoice withVibe />
          <button className="mt-3 text-[0.86em] text-muted hover:text-fg" onClick={() => connect()}>
            Schon installiert? Erneut suchen
          </button>
        </>
      )}
      {(install.running || install.lines.length > 0) && (
        <div className="mt-6 text-left">
          <div className="mb-2 flex items-center gap-2 text-[0.92em]">
            {install.running ? <Spinner className="text-accent" /> : install.error ? <AlertTriangle className="h-4 w-4 text-bad" /> : <CheckCircle2 className="h-4 w-4 text-ok" />}
            <span>{install.running ? "Installiere … (beim ersten Mal 1–2 Minuten)" : install.error ? "Installation fehlgeschlagen" : "Fertig"}</span>
          </div>
          <pre ref={log} className="h-40 overflow-y-auto rounded-lg border border-line bg-code p-3 font-mono text-[0.75em] text-fg-2 selectable">
            {install.lines.join("\n")}
          </pre>
          {install.error && (
            <>
              <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-bad-soft p-2.5 text-[0.82em] text-bad selectable">{install.error}</pre>
              <Button variant="primary" className="mt-3" onClick={() => useStore.setState({ install: { running: false, lines: [] } })}>
                <ArrowLeft className="h-4 w-4" /> Zurück zur Auswahl
              </Button>
            </>
          )}
        </div>
      )}
      <p className="mt-6 text-[0.78em] text-muted">Mistral Vibe kommt als offizielles Paket „mistral-vibe“ über uv von Astral, Claude Code, Codex und Gemini CLI über npm (Node.js nötig). Systemdateien und PATH bleiben unverändert.</p>
    </>
  );
}

/** Vibe verbinden: Browser (Mistral-Konto) oder eingefügter Vibe-/API-Key – oder einen anderen Agenten wählen. */
function LoginStep() {
  const login = useStore((s) => s.login);
  const { doLogin, saveKey } = useStore.getState();
  const [tab, setTab] = useState<"browser" | "key">("browser");
  const [key, setKey] = useState("");
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ valid: boolean; message: string } | null>(null);

  const submitKey = async () => {
    setChecking(true);
    setResult(null);
    try {
      setResult(await saveKey(key));
    } catch (e) {
      setResult({ valid: false, message: String(e) });
    } finally {
      setChecking(false);
    }
  };

  return (
    <>
      <h1 className="text-[1.6em] font-semibold tracking-tight">Agenten verbinden</h1>
      <p className="mt-2 text-fg-2">
        Vibe ist als Standard eingestellt und braucht dafür deinen Mistral-Zugang (Vibe-Plan oder API-Key). Lieber Claude Code, Codex oder Gemini? Unten einen anderen Agenten wählen – API-Schlüssel weiterer Anbieter trägst du später unter Einstellungen → Anbieter & Schlüssel ein.
      </p>
      <div className="mx-auto mt-6 flex w-fit rounded-xl border border-line bg-panel p-1">
        {(
          [
            ["browser", "Im Browser anmelden", Globe],
            ["key", "Key einfügen", KeyRound],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={clsx("flex h-8 items-center gap-2 rounded-lg px-3.5 text-[0.9em]", tab === id ? "bg-elev text-fg shadow-soft" : "text-muted hover:text-fg")}
          >
            <Icon className="h-4 w-4" /> {label}
          </button>
        ))}
      </div>

      {tab === "browser" ? (
        <div className="mt-6">
          {login.waiting ? (
            <div className="space-y-3">
              <div className="flex items-center justify-center gap-2 text-muted">
                <Spinner /> Warte auf die Anmeldung im Browser …
              </div>
              {login.url && (
                <button className="text-[0.9em] text-accent hover:underline" onClick={() => openUrl(login.url!)}>
                  Browser hat sich nicht geöffnet? Hier klicken.
                </button>
              )}
            </div>
          ) : (
            <Button variant="primary" size="lg" onClick={doLogin}>
              <LogIn className="h-4 w-4" /> Vibe mit Mistral-Konto verbinden
            </Button>
          )}
          <p className="mt-3 text-[0.82em] text-muted">Empfohlen: Vibe nutzt dann das Kontingent deines Plans.</p>
          {login.error && <pre className="mt-4 whitespace-pre-wrap rounded-lg bg-bad-soft p-3 text-left text-[0.85em] text-bad selectable">{login.error}</pre>}
        </div>
      ) : (
        <div className="mt-6 text-left">
          <label className="mb-1.5 block text-[0.88em] font-medium">Vibe-Key oder API-Key</label>
          <input
            type="password"
            value={key}
            autoFocus
            onChange={(e) => (setKey(e.target.value), setResult(null))}
            onKeyDown={(e) => e.key === "Enter" && key && submitKey()}
            placeholder="Schlüssel einfügen …"
            className="h-10 w-full rounded-lg border border-line bg-elev px-3 font-mono text-[0.9em] outline-none focus:border-accent"
          />
          <p className="mt-2 text-[0.8em] text-muted">
            Vibe-Key: Mistral Studio → Code → Vibe CLI.{" "}
            <button className="text-accent hover:underline" onClick={() => openUrl("https://console.mistral.ai/")}>
              Studio öffnen
            </button>
            <br />
            Gespeichert wird im Schlüsselbund deines Systems – dort, wo auch Vibe selbst ihn ablegt.
          </p>
          {result && (
            <div className={clsx("mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-[0.88em]", result.valid ? "bg-ok-soft text-ok" : "bg-bad-soft text-bad")}>
              {result.valid ? <CheckCircle2 className="mt-0.5 h-4 w-4" /> : <AlertTriangle className="mt-0.5 h-4 w-4" />}
              {result.message}
            </div>
          )}
          <Button variant="primary" className="mt-4 w-full" size="lg" disabled={!key.trim() || checking} onClick={submitKey}>
            {checking ? <Spinner /> : <KeyRound className="h-4 w-4" />} Prüfen und speichern
          </Button>
        </div>
      )}
    </>
  );
}

export function DraftHero({ project }: { project: string }) {
  const send = useStore((s) => s.send);
  const quickActions = useStore((s) => s.quickActions);
  const projects = useStore((s) => s.projects);
  const { togglePanel, setView, openProject, set } = useStore.getState();
  return (
    <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-6">
      <Logo size={40} />
      <h1 className="mt-4 flex flex-wrap items-center justify-center gap-x-1.5 text-center text-[1.75em] font-medium tracking-tight">
        <span>Woran arbeiten wir in</span>
        <Menu>
          <MenuTrigger asChild>
            <button
              type="button"
              title="Projekt wechseln oder öffnen"
              className="group inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-fg underline decoration-line-strong underline-offset-4 transition-colors hover:bg-hover hover:text-accent hover:decoration-accent"
            >
              <span>{basename(project)}</span>
              <ChevronDown className="h-4 w-4 text-muted transition-transform group-hover:text-accent" />
            </button>
          </MenuTrigger>
          <MenuContent align="center" className="min-w-[260px]">
            <MenuLabel>Projekt wechseln</MenuLabel>
            {projects.map((p) => (
              <MenuItem
                key={p}
                icon={<Folder className="h-4 w-4" />}
                checked={p === project}
                description={p}
                onSelect={() => openProject(p)}
              >
                {basename(p)}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem icon={<FolderOpen className="h-4 w-4" />} onSelect={() => void pickProject()}>
              Projektordner öffnen …
            </MenuItem>
            <MenuItem icon={<FolderPlus className="h-4 w-4" />} onSelect={() => set({ newProjectOpen: true })}>
              Neues Projekt anlegen …
            </MenuItem>
          </MenuContent>
        </Menu>
        <span>?</span>
      </h1>
      <p className="mt-1.5 text-center text-[0.9em] text-muted">
        Stelle eine Aufgabe oder tippe <code className="rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[0.88em]">/plan</code>,{" "}
        <code className="rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[0.88em]">/swarm</code> oder{" "}
        <code className="rounded border border-line bg-panel px-1.5 py-0.5 font-mono text-[0.88em]">/goal</code> im Chat.
      </p>
      <div className="mt-5 flex flex-wrap justify-center gap-1.5">
        <button
          onClick={() => togglePanel("preview")}
          className="rounded-lg border border-line bg-panel px-3 py-1.5 text-[0.86em] text-fg-2 transition-colors hover:bg-hover hover:text-fg"
        >
          Browser öffnen
        </button>
        <button
          onClick={() => togglePanel("git")}
          className="rounded-lg border border-line bg-panel px-3 py-1.5 text-[0.86em] text-fg-2 transition-colors hover:bg-hover hover:text-fg"
        >
          Git &amp; Branches
        </button>
        <button
          onClick={() => setView("settings", "connections")}
          className="rounded-lg border border-line bg-panel px-3 py-1.5 text-[0.86em] text-fg-2 transition-colors hover:bg-hover hover:text-fg"
        >
          SSH &amp; Lokal
        </button>
        <button
          onClick={() => setView("plugins")}
          className="rounded-lg border border-line bg-panel px-3 py-1.5 text-[0.86em] text-fg-2 transition-colors hover:bg-hover hover:text-fg"
        >
          Plugin Store
        </button>
        <button
          onClick={() => setView("mod")}
          className="rounded-lg border border-line bg-panel px-3 py-1.5 text-[0.86em] text-fg-2 transition-colors hover:bg-hover hover:text-fg"
        >
          Mod Studio
        </button>
      </div>
      {quickActions.length > 0 && (
        <div className="mt-4 flex flex-wrap justify-center gap-1.5">
          {quickActions.map((s, n) => (
            <button key={n} onClick={() => void send(s.prompt, [])} title={s.prompt} className="rounded-full border border-line bg-elev px-3 py-1 text-[0.86em] text-fg-2 transition-colors hover:bg-hover hover:text-fg">
              {s.title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function NoProject() {
  const projects = useStore((s) => s.projects);
  const openProject = useStore((s) => s.openProject);
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6" data-tauri-drag-region>
      <Logo size={56} />
      <h1 className="mt-5 text-[1.7em] font-semibold tracking-tight">Willkommen bei Brise</h1>
      <p className="mt-1 text-muted">Leg ein neues Projekt an oder öffne einen vorhandenen Ordner.</p>
      <div className="mt-6 flex gap-2">
        <Button variant="primary" size="lg" onClick={() => useStore.getState().set({ newProjectOpen: true })}>
          <FolderPlus className="h-4 w-4" /> Neues Projekt
        </Button>
        <Button size="lg" onClick={pickProject}>
          <FolderOpen className="h-4 w-4" /> Ordner öffnen
        </Button>
      </div>
      {projects.length > 0 && (
        <div className="mt-8 w-full max-w-[460px]">
          <div className="mb-1.5 text-[0.78em] font-medium uppercase tracking-wide text-muted">Zuletzt</div>
          <div className="overflow-hidden rounded-xl border border-line bg-elev">
            {projects.slice(0, 6).map((p) => (
              <button key={p} onClick={() => openProject(p)} className="flex w-full items-center gap-3 border-b border-line px-4 py-2.5 text-left last:border-0 hover:bg-hover">
                <Globe className="h-4 w-4 text-muted" />
                <span className="font-medium">{basename(p)}</span>
                <span className="min-w-0 flex-1 truncate text-right text-[0.82em] text-muted">{p}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
