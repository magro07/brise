//! Fenster-Verwaltung: mehrere Brise-Fenster öffnen, „Immer im Vordergrund“,
//! Vollbild und Fenster-Status für die Oberfläche.

use std::sync::atomic::{AtomicU32, Ordering};

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

type CmdResult<T> = Result<T, String>;

static NEXT_WIN: AtomicU32 = AtomicU32::new(2);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub label: String,
    pub always_on_top: bool,
    pub fullscreen: bool,
    pub maximized: bool,
    pub count: usize,
}

#[tauri::command]
pub fn window_info(window: tauri::WebviewWindow, app: AppHandle) -> WindowInfo {
    WindowInfo {
        label: window.label().to_string(),
        always_on_top: window.is_always_on_top().unwrap_or(false),
        fullscreen: window.is_fullscreen().unwrap_or(false),
        maximized: window.is_maximized().unwrap_or(false),
        count: app.webview_windows().len(),
    }
}

#[tauri::command]
pub fn window_new(app: AppHandle, title: Option<String>) -> CmdResult<String> {
    let n = NEXT_WIN.fetch_add(1, Ordering::SeqCst);
    let label = format!("brise-{n}");
    let win_title = title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| format!("Brise #{n}"));
    WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title(&win_title)
        .inner_size(1320.0, 860.0)
        .min_inner_size(840.0, 560.0)
        .build()
        .map_err(|e| format!("Neues Fenster konnte nicht geöffnet werden: {e}"))?;
    Ok(label)
}

#[tauri::command]
pub fn window_set_always_on_top(window: tauri::WebviewWindow, enabled: bool) -> CmdResult<bool> {
    window.set_always_on_top(enabled).map_err(|e| e.to_string())?;
    Ok(enabled)
}

#[tauri::command]
pub fn window_toggle_fullscreen(window: tauri::WebviewWindow) -> CmdResult<bool> {
    let next = !window.is_fullscreen().unwrap_or(false);
    window.set_fullscreen(next).map_err(|e| e.to_string())?;
    Ok(next)
}

#[tauri::command]
pub fn window_toggle_maximize(window: tauri::WebviewWindow) -> CmdResult<bool> {
    if window.is_maximized().unwrap_or(false) {
        window.unmaximize().map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
pub fn window_center(window: tauri::WebviewWindow) -> CmdResult<()> {
    window.center().map_err(|e| e.to_string())
}
