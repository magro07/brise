//! Git-Anbindung über die git-Kommandozeile. Unter Windows bringt Brise bei
//! Bedarf MinGit (Git for Windows, portable) in den eigenen Datenordner mit.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter};

use crate::installer::data_dir;

type CmdResult<T> = Result<T, String>;

fn managed_git() -> PathBuf {
    data_dir().join("mingit").join("cmd").join("git.exe")
}

pub fn find_git() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "git.exe" } else { "git" };
    if let Some(paths) = std::env::var_os("PATH") {
        if let Some(p) = std::env::split_paths(&paths).map(|d| d.join(exe)).find(|p| p.is_file()) {
            return Some(p);
        }
    }
    let managed = managed_git();
    managed.is_file().then_some(managed)
}

/// Ordner, den Vibe zusätzlich im PATH braucht, wenn Git von Brise kommt.
pub fn extra_path() -> Option<PathBuf> {
    let managed = managed_git();
    (managed.is_file() && find_git().as_deref() == Some(managed.as_path())).then(|| managed.parent().unwrap().to_path_buf())
}

fn git(cwd: &Path) -> CmdResult<Command> {
    let bin = find_git().ok_or("Git ist nicht installiert.")?;
    let mut cmd = Command::new(bin);
    cmd.current_dir(cwd).env("GIT_TERMINAL_PROMPT", "0").env("LC_ALL", "C");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    Ok(cmd)
}

pub fn git_output(cwd: &Path, args: &[&str]) -> CmdResult<String> {
    let out = git(cwd)?.args(args).output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFile {
    path: String,
    /// Index- und Arbeitsbaum-Status aus `git status --porcelain` (z. B. "M", "A", "?")
    index: String,
    worktree: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    available: bool,
    is_repo: bool,
    branch: Option<String>,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    files: Vec<GitFile>,
}

#[tauri::command]
pub async fn git_status(cwd: String) -> GitStatus {
    tokio::task::spawn_blocking(move || {
        let root = PathBuf::from(&cwd);
        let empty = |available, is_repo| GitStatus { available, is_repo, branch: None, upstream: None, ahead: 0, behind: 0, files: vec![] };
        if find_git().is_none() {
            return empty(false, false);
        }
        let Ok(text) = git_output(&root, &["status", "--porcelain=v1", "--branch", "-z", "--untracked-files=all"]) else {
            return empty(true, false);
        };
        parse_status(&text)
    })
    .await
    .unwrap_or(GitStatus { available: false, is_repo: false, branch: None, upstream: None, ahead: 0, behind: 0, files: vec![] })
}

/// Zerlegt die Ausgabe von `git status --porcelain=v1 --branch -z`.
fn parse_status(text: &str) -> GitStatus {
    let mut status = GitStatus { available: true, is_repo: true, branch: None, upstream: None, ahead: 0, behind: 0, files: vec![] };
    let mut parts = text.split('\0').filter(|s| !s.is_empty()).peekable();
    while let Some(entry) = parts.next() {
        if let Some(head) = entry.strip_prefix("## ") {
            // "main...origin/main [ahead 1, behind 2]" oder "No commits yet on main"
            let head = head.trim_start_matches("No commits yet on ");
            let (names, track) = head.split_once(" [").map_or((head, ""), |(a, b)| (a, b));
            let (branch, upstream) = names.split_once("...").map_or((names, None), |(b, u)| (b, Some(u.to_string())));
            status.branch = Some(branch.to_string());
            status.upstream = upstream;
            for part in track.trim_end_matches(']').split(", ") {
                if let Some(n) = part.strip_prefix("ahead ") {
                    status.ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = part.strip_prefix("behind ") {
                    status.behind = n.parse().unwrap_or(0);
                }
            }
            continue;
        }
        if entry.len() < 4 {
            continue;
        }
        let (x, y) = (&entry[0..1], &entry[1..2]);
        let path = entry[3..].to_string();
        if x == "R" || x == "C" {
            parts.next(); // Ursprungspfad bei Umbenennungen
        }
        status.files.push(GitFile { path, index: x.trim().to_string(), worktree: y.trim().to_string() });
    }
    status
}

#[tauri::command]
pub async fn git_diff(cwd: String, path: String, staged: bool) -> CmdResult<String> {
    tokio::task::spawn_blocking(move || {
        let root = PathBuf::from(&cwd);
        let mut args = vec!["diff", "--no-color"];
        if staged {
            args.push("--cached");
        }
        args.extend(["--", path.as_str()]);
        git_output(&root, &args)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Inhalt einer Datei im letzten Commit (für den Vergleich im Editor).
#[tauri::command]
pub async fn git_show_head(cwd: String, path: String) -> CmdResult<String> {
    tokio::task::spawn_blocking(move || git_output(Path::new(&cwd), &["show", &format!("HEAD:{path}")]))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_run(cwd: String, action: String, paths: Option<Vec<String>>, arg: Option<String>) -> CmdResult<String> {
    tokio::task::spawn_blocking(move || {
        let root = PathBuf::from(&cwd);
        let paths = paths.unwrap_or_default();
        let p: Vec<&str> = paths.iter().map(String::as_str).collect();
        let with_paths = |base: &[&str]| -> Vec<String> { base.iter().map(|s| s.to_string()).chain(std::iter::once("--".into())).chain(p.iter().map(|s| s.to_string())).collect() };
        let args: Vec<String> = match action.as_str() {
            "init" => vec!["init".into()],
            "stage" => with_paths(&["add"]),
            "stage_all" => vec!["add".into(), "-A".into()],
            "unstage" => with_paths(&["restore", "--staged"]),
            "discard" => with_paths(&["restore"]),
            "commit" => vec!["commit".into(), "-m".into(), arg.ok_or("Commit-Nachricht fehlt")?],
            "checkout" => vec!["switch".into(), arg.ok_or("Branch fehlt")?],
            "create_branch" => vec!["switch".into(), "-c".into(), arg.ok_or("Branch fehlt")?],
            "push" => vec!["push".into()],
            "push_upstream" => vec!["push".into(), "-u".into(), "origin".into(), "HEAD".into()],
            "pull" => vec!["pull".into(), "--ff-only".into()],
            "fetch" => vec!["fetch".into()],
            "amend" => vec!["commit".into(), "--amend".into(), "-m".into(), arg.ok_or("Commit-Nachricht fehlt")?],
            "undo_commit" => vec!["reset".into(), "--soft".into(), "HEAD~1".into()],
            "stash_push" => {
                let mut a: Vec<String> = vec!["stash".into(), "push".into(), "-u".into()];
                if let Some(msg) = arg.filter(|m| !m.trim().is_empty()) {
                    a.extend(["-m".into(), msg]);
                }
                a
            }
            "stash_pop" => ["stash", "pop"].iter().map(|s| s.to_string()).chain(opt_ref(arg)?).collect(),
            "stash_drop" => ["stash", "drop"].iter().map(|s| s.to_string()).chain(opt_ref(arg)?).collect(),
            "delete_branch" => vec!["branch".into(), "-d".into(), safe_ref(arg, "Branch fehlt")?],
            "merge" => vec!["merge".into(), "--no-ff".into(), "--no-edit".into(), safe_ref(arg, "Branch fehlt")?],
            other => return Err(format!("Unbekannte Git-Aktion {other}")),
        };
        // Brise-Konto als Autor, wenn so eingestellt (profile.rs).
        let args: Vec<String> = if matches!(action.as_str(), "commit" | "amend" | "merge") { crate::profile::commit_identity().into_iter().chain(args).collect() } else { args };
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        git_output(&root, &refs)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_log(cwd: String, limit: Option<u32>) -> CmdResult<Vec<serde_json::Value>> {
    tokio::task::spawn_blocking(move || {
        let n = format!("-{}", limit.unwrap_or(30));
        let text = git_output(Path::new(&cwd), &["log", &n, "--date=iso-strict", "--pretty=format:%h%x1f%an%x1f%ad%x1f%s"]).unwrap_or_default();
        Ok(text
            .lines()
            .filter_map(|l| {
                let f: Vec<&str> = l.split('\u{1f}').collect();
                (f.len() == 4).then(|| json!({ "hash": f[0], "author": f[1], "date": f[2], "subject": f[3] }))
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_branches(cwd: String) -> CmdResult<Vec<String>> {
    tokio::task::spawn_blocking(move || Ok(git_output(Path::new(&cwd), &["branch", "--format=%(refname:short)"])?.lines().map(str::to_string).collect()))
        .await
        .map_err(|e| e.to_string())?
}

// ---------- Erweiterte Ansichten (Stash, Remotes, Commit-Details, Worktrees) ----------

/// Größte Diff-Ausgabe, die an die Oberfläche geht (Bytes).
const MAX_DIFF: usize = 400_000;

/// Ref-Argument ohne führenden Bindestrich, damit es nicht als Option gelesen wird.
fn safe_ref(arg: Option<String>, missing: &str) -> CmdResult<String> {
    let r = arg.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).ok_or_else(|| missing.to_string())?;
    if r.starts_with('-') {
        return Err(format!("Ungültiger Name {r}"));
    }
    Ok(r)
}

/// Optionales Ref-Argument (z. B. `stash@{1}`); leer bedeutet „Standard“.
fn opt_ref(arg: Option<String>) -> CmdResult<Option<String>> {
    match arg.filter(|s| !s.trim().is_empty()) {
        Some(a) => safe_ref(Some(a), "").map(Some),
        None => Ok(None),
    }
}

fn truncate_diff(mut s: String) -> String {
    if s.len() > MAX_DIFF {
        let mut cut = MAX_DIFF;
        while !s.is_char_boundary(cut) {
            cut -= 1;
        }
        s.truncate(cut);
        s.push_str("\n… (Diff gekürzt)\n");
    }
    s
}

/// `git stash list --format=%gd%x1f%gs%x1f%cI`
fn parse_stashes(text: &str) -> Vec<serde_json::Value> {
    text.lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\u{1f}').collect();
            (f.len() == 3).then(|| json!({ "ref": f[0], "message": f[1], "date": f[2] }))
        })
        .collect()
}

/// `git remote -v`: je Remote ein Eintrag (Fetch-URL bevorzugt).
fn parse_remotes(text: &str) -> Vec<serde_json::Value> {
    let mut out: Vec<(String, String)> = vec![];
    for l in text.lines() {
        let mut it = l.split_whitespace();
        let (Some(name), Some(url)) = (it.next(), it.next()) else { continue };
        if !out.iter().any(|(n, _)| n == name) {
            out.push((name.to_string(), url.to_string()));
        }
    }
    out.into_iter().map(|(name, url)| json!({ "name": name, "url": url })).collect()
}

/// `git diff --numstat`: Binärdateien („-“) zählen als 0.
fn parse_numstat(text: &str) -> Vec<serde_json::Value> {
    text.lines()
        .filter_map(|l| {
            let mut it = l.splitn(3, '\t');
            let (added, removed, path) = (it.next()?, it.next()?, it.next()?);
            Some(json!({ "path": path, "added": added.parse::<u64>().unwrap_or(0), "removed": removed.parse::<u64>().unwrap_or(0) }))
        })
        .collect()
}

/// `git show --name-status --format=`: bei Umbenennungen zählt der neue Pfad.
fn parse_name_status(text: &str) -> Vec<serde_json::Value> {
    text.lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\t').collect();
            let code = f.first()?.trim();
            let path = f.last().filter(|_| f.len() >= 2)?;
            Some(json!({ "status": code.chars().next().map(String::from).unwrap_or_default(), "path": path }))
        })
        .collect()
}

/// `git worktree list --porcelain`: Blöcke durch Leerzeilen getrennt.
fn parse_worktrees(text: &str) -> Vec<serde_json::Value> {
    let mut out = vec![];
    let mut cur: Option<serde_json::Value> = None;
    for line in text.lines().chain(std::iter::once("")) {
        if line.is_empty() {
            out.extend(cur.take());
            continue;
        }
        let (key, val) = line.split_once(' ').unwrap_or((line, ""));
        if key == "worktree" {
            out.extend(cur.take());
            cur = Some(json!({ "path": val, "branch": null, "head": null, "bare": false, "locked": false }));
            continue;
        }
        let Some(wt) = cur.as_mut() else { continue };
        match key {
            "HEAD" => wt["head"] = json!(val),
            "branch" => wt["branch"] = json!(val.strip_prefix("refs/heads/").unwrap_or(val)),
            "bare" => wt["bare"] = json!(true),
            "locked" => wt["locked"] = json!(true),
            _ => {}
        }
    }
    out
}

#[tauri::command]
pub async fn git_stashes(cwd: String) -> CmdResult<Vec<serde_json::Value>> {
    tokio::task::spawn_blocking(move || Ok(parse_stashes(&git_output(Path::new(&cwd), &["stash", "list", "--format=%gd%x1f%gs%x1f%cI"])?)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_remotes(cwd: String) -> CmdResult<Vec<serde_json::Value>> {
    tokio::task::spawn_blocking(move || Ok(parse_remotes(&git_output(Path::new(&cwd), &["remote", "-v"])?)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_commit_detail(cwd: String, hash: String) -> CmdResult<serde_json::Value> {
    tokio::task::spawn_blocking(move || {
        let root = Path::new(&cwd);
        let hash = safe_ref(Some(hash), "Commit fehlt")?;
        let meta = git_output(root, &["show", "-s", "--date=iso-strict", "--format=%H%x1f%an%x1f%ad%x1f%s%x1f%b", &hash, "--"])?;
        let f: Vec<&str> = meta.splitn(5, '\u{1f}').collect();
        if f.len() < 4 {
            return Err("Commit nicht lesbar".into());
        }
        // Bei Merge-Commits gegen den ersten Elternteil vergleichen.
        let stat = git_output(root, &["show", "-m", "--first-parent", "--stat", "--format=", &hash, "--"]).unwrap_or_default();
        let diff = git_output(root, &["show", "-m", "--first-parent", "--no-color", "--format=", &hash, "--"]).unwrap_or_default();
        let files = git_output(root, &["show", "-m", "--first-parent", "--name-status", "--format=", &hash, "--"]).unwrap_or_default();
        Ok(json!({
            "hash": f[0],
            "author": f[1],
            "date": f[2],
            "subject": f[3],
            "body": f.get(4).map(|b| b.trim()).unwrap_or(""),
            "stat": stat.trim(),
            "diff": truncate_diff(diff),
            "files": parse_name_status(&files),
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_worktrees(cwd: String) -> CmdResult<Vec<serde_json::Value>> {
    tokio::task::spawn_blocking(move || Ok(parse_worktrees(&git_output(Path::new(&cwd), &["worktree", "list", "--porcelain"])?)))
        .await
        .map_err(|e| e.to_string())?
}

/// Diffstat von `base...HEAD` (mit `base`) oder vom Arbeitsbaum gegenüber HEAD (ohne).
#[tauri::command]
pub async fn git_branch_diff_stat(cwd: String, base: Option<String>) -> CmdResult<serde_json::Value> {
    tokio::task::spawn_blocking(move || {
        let root = Path::new(&cwd);
        let base = opt_ref(base)?;
        let (ahead, numstat) = match &base {
            Some(b) => (ahead_of(root, b, "HEAD"), git_output(root, &["diff", "--numstat", "--no-renames", &format!("{b}...HEAD"), "--"])?),
            // Ohne Commits gibt es kein HEAD – dann bleibt die Liste leer.
            None => (0, git_output(root, &["diff", "--numstat", "--no-renames", "HEAD", "--"]).unwrap_or_default()),
        };
        Ok(json!({ "base": base, "ahead": ahead, "files": parse_numstat(&numstat) }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Installiert MinGit unter Windows (offizielles Release von git-for-windows).
#[tauri::command]
pub async fn install_git(app: AppHandle) -> CmdResult<()> {
    if !cfg!(windows) {
        return Err(if cfg!(target_os = "macos") {
            "Unter macOS bringt Apple Git mit: Im Terminal „xcode-select --install“ ausführen.".into()
        } else {
            "Bitte Git über die Paketverwaltung installieren (z. B. „sudo apt install git“ oder „sudo dnf install git“).".into()
        });
    }
    let _ = app.emit("install:progress", json!({ "stage": "git", "line": "Suche aktuelles MinGit …" }));
    let client = crate::network::build_http_client(120, false)?;
    let release: serde_json::Value = client
        .get("https://api.github.com/repos/git-for-windows/git/releases/latest")
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let arch = if std::env::consts::ARCH == "aarch64" { "arm64" } else { "64-bit" };
    let asset = release["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| a["name"].as_str().is_some_and(|n| n.starts_with("MinGit-") && n.ends_with(&format!("-{arch}.zip")) && !n.contains("busybox")))
        .ok_or("MinGit-Download nicht gefunden")?;
    let url = asset["browser_download_url"].as_str().ok_or("Keine Download-URL")?;
    let _ = app.emit("install:progress", json!({ "stage": "git", "line": format!("Lade {} …", asset["name"].as_str().unwrap_or("MinGit")) }));
    let bytes = client.get(url).send().await.map_err(|e| e.to_string())?.bytes().await.map_err(|e| e.to_string())?;
    let dest = data_dir().join("mingit");
    tokio::task::spawn_blocking(move || {
        let _ = std::fs::remove_dir_all(&dest);
        zip::ZipArchive::new(std::io::Cursor::new(bytes.to_vec()))
            .and_then(|mut z| z.extract(&dest))
            .map_err(|e| format!("Entpacken fehlgeschlagen: {e}"))
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = app.emit("install:progress", json!({ "stage": "done", "line": "Git ist installiert." }));
    Ok(())
}

#[tauri::command]
pub fn git_available() -> bool {
    find_git().is_some()
}

// ---------- Worktrees für Untersessions (siehe orchestra.rs) ----------

/// Wurzel des Repos, zu dem `cwd` gehört.
pub fn repo_root(cwd: &Path) -> Option<PathBuf> {
    git_output(cwd, &["rev-parse", "--show-toplevel"]).ok().map(|s| PathBuf::from(s.trim())).filter(|p| !p.as_os_str().is_empty())
}

/// Aktueller Branch; `None` ohne Commits oder bei losgelöstem HEAD.
pub fn current_branch(cwd: &Path) -> Option<String> {
    git_output(cwd, &["symbolic-ref", "--quiet", "--short", "HEAD"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Neuer Worktree auf neuem Branch, abgezweigt vom aktuellen Stand.
pub fn worktree_add(repo: &Path, path: &Path, branch: &str) -> CmdResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let path = path.to_string_lossy();
    git_output(repo, &["worktree", "add", "-b", branch, &path, "HEAD"]).map(|_| ())
}

/// Entfernt einen Worktree (nur, wenn er sauber ist) und danach den Branch, falls gemerged.
pub fn worktree_remove(repo: &Path, path: &Path, branch: &str) -> CmdResult<()> {
    git_output(repo, &["worktree", "remove", &path.to_string_lossy()])?;
    git_output(repo, &["branch", "-d", branch]).map(|_| ())
}

/// Commits auf `branch`, die `base` noch nicht hat.
pub fn ahead_of(cwd: &Path, base: &str, branch: &str) -> u32 {
    git_output(cwd, &["rev-list", "--count", &format!("{base}..{branch}")]).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0)
}

/// Laut `git status`: geänderte versionierte Dateien und nicht versionierte.
pub fn dirty_files(cwd: &Path) -> (Vec<String>, Vec<String>) {
    let (mut changed, mut untracked) = (vec![], vec![]);
    for l in git_output(cwd, &["status", "--porcelain=v1", "--untracked-files=normal"]).unwrap_or_default().lines().filter(|l| l.len() > 3) {
        if l.starts_with("??") { &mut untracked } else { &mut changed }.push(l[3..].to_string());
    }
    (changed, untracked)
}

/// Kurzfassung der Änderungen von `branch` gegenüber `base` (Commits und Diffstat).
pub fn branch_summary(cwd: &Path, base: &str, branch: &str) -> (Vec<String>, String) {
    let range = format!("{base}..{branch}");
    let commits = git_output(cwd, &["log", "--pretty=format:%h %s", "-20", &range]).unwrap_or_default().lines().map(str::to_string).collect();
    let stat = git_output(cwd, &["diff", "--shortstat", &format!("{base}...{branch}")]).unwrap_or_default().trim().to_string();
    (commits, stat)
}

/// Merged `branch` in den aktuellen Branch von `repo` (immer mit Merge-Commit).
/// Bei Konflikten wird der Merge abgebrochen; der Fehler nennt die Dateien.
pub fn merge_branch(repo: &Path, branch: &str, message: &str) -> CmdResult<String> {
    match git_output(repo, &["merge", "--no-ff", "--no-edit", "-m", message, branch]) {
        Ok(_) => Ok(git_output(repo, &["rev-parse", "--short", "HEAD"]).unwrap_or_default().trim().to_string()),
        Err(err) => {
            let conflicts = git_output(repo, &["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default();
            let _ = git_output(repo, &["merge", "--abort"]);
            let files: Vec<&str> = conflicts.lines().filter(|l| !l.is_empty()).collect();
            Err(if files.is_empty() { err } else { format!("Konflikte in {} – Merge abgebrochen", files.join(", ")) })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_parses_branch_tracking_and_files() {
        let text = "## main...origin/main [ahead 2, behind 1]\0M  src/a.rs\0 M b.txt\0?? new.md\0R  neu.rs\0alt.rs\0";
        let st = parse_status(text);
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.upstream.as_deref(), Some("origin/main"));
        assert_eq!((st.ahead, st.behind), (2, 1));
        let files: Vec<(&str, &str, &str)> = st.files.iter().map(|f| (f.path.as_str(), f.index.as_str(), f.worktree.as_str())).collect();
        assert_eq!(files, vec![("src/a.rs", "M", ""), ("b.txt", "", "M"), ("new.md", "?", "?"), ("neu.rs", "R", "")]);
    }

    #[test]
    fn status_without_commits() {
        let st = parse_status("## No commits yet on main\0");
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert!(st.upstream.is_none());
        assert!(st.files.is_empty());
    }

    #[test]
    fn worktree_porcelain() {
        let text = "worktree /repo\nHEAD 1111\nbranch refs/heads/main\n\nworktree /repo/.wt/feat\nHEAD 2222\nbranch refs/heads/feature/x\nlocked busy\n\nworktree /repo/.wt/det\nHEAD 3333\ndetached\n\nworktree /bare.git\nbare\n";
        let wt = parse_worktrees(text);
        assert_eq!(wt.len(), 4);
        assert_eq!(wt[0], json!({ "path": "/repo", "branch": "main", "head": "1111", "bare": false, "locked": false }));
        assert_eq!(wt[1]["branch"], "feature/x");
        assert_eq!(wt[1]["locked"], true);
        assert!(wt[2]["branch"].is_null());
        assert_eq!(wt[2]["head"], "3333");
        assert_eq!(wt[3]["bare"], true);
    }

    #[test]
    fn worktree_porcelain_without_trailing_blank() {
        let wt = parse_worktrees("worktree /a\nHEAD 1\nbranch refs/heads/x\nworktree /b\nHEAD 2\nbranch refs/heads/y");
        assert_eq!(wt.len(), 2);
        assert_eq!(wt[1]["path"], "/b");
    }

    #[test]
    fn numstat_with_binary_and_spaces() {
        let files = parse_numstat("3\t1\tsrc/a.rs\n-\t-\tlogo.png\n10\t0\tdir/with space.txt\n");
        assert_eq!(files.len(), 3);
        assert_eq!(files[0], json!({ "path": "src/a.rs", "added": 3, "removed": 1 }));
        assert_eq!(files[1], json!({ "path": "logo.png", "added": 0, "removed": 0 }));
        assert_eq!(files[2]["path"], "dir/with space.txt");
    }

    #[test]
    fn name_status_takes_new_path_on_rename() {
        let files = parse_name_status("M\tsrc/a.rs\nR100\told.rs\tnew.rs\nA\tb.txt\n");
        assert_eq!(files[0], json!({ "status": "M", "path": "src/a.rs" }));
        assert_eq!(files[1], json!({ "status": "R", "path": "new.rs" }));
        assert_eq!(files[2]["status"], "A");
    }

    #[test]
    fn stashes_and_remotes() {
        let st = parse_stashes("stash@{0}\u{1f}On main: wip\u{1f}2026-12-01T10:00:00+01:00\n");
        assert_eq!(st[0], json!({ "ref": "stash@{0}", "message": "On main: wip", "date": "2026-12-01T10:00:00+01:00" }));
        let r = parse_remotes("origin\tgit@github.com:a/b.git (fetch)\norigin\tgit@github.com:a/b.git (push)\nup\thttps://x/y (fetch)\n");
        assert_eq!(r, vec![json!({ "name": "origin", "url": "git@github.com:a/b.git" }), json!({ "name": "up", "url": "https://x/y" })]);
    }

    #[test]
    fn refs_reject_options() {
        assert!(safe_ref(Some("--force".into()), "x").is_err());
        assert!(safe_ref(Some("  ".into()), "fehlt").is_err());
        assert_eq!(safe_ref(Some(" feature/x ".into()), "x").unwrap(), "feature/x");
        assert_eq!(opt_ref(None).unwrap(), None);
        assert_eq!(opt_ref(Some("stash@{1}".into())).unwrap().as_deref(), Some("stash@{1}"));
    }

    #[test]
    fn diff_truncation_respects_char_boundaries() {
        let t = truncate_diff("ä".repeat(MAX_DIFF));
        assert!(t.len() <= MAX_DIFF + 40);
        assert!(t.ends_with("(Diff gekürzt)\n"));
    }
}
