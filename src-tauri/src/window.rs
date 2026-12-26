//! Window controls, private windows, tab inspect and process memory.

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

fn main_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window("main")
}

pub fn minimize(app: &AppHandle) -> Result<(), String> {
    main_window(app)
        .ok_or_else(|| "No main window.".to_string())?
        .minimize()
        .map_err(|e| e.to_string())
}

pub fn maximize(app: &AppHandle) -> Result<(), String> {
    let win = main_window(app).ok_or_else(|| "No main window.".to_string())?;
    if win.is_maximized().map_err(|e| e.to_string())? {
        win.unmaximize().map_err(|e| e.to_string())?;
        app.emit("window:maximized", false).map_err(|e| e.to_string())?;
    } else {
        win.maximize().map_err(|e| e.to_string())?;
        app.emit("window:maximized", true).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn close(app: &AppHandle) -> Result<(), String> {
    main_window(app)
        .ok_or_else(|| "No main window.".to_string())?
        .close()
        .map_err(|e| e.to_string())
}

pub fn toggle_fullscreen(app: &AppHandle) -> Result<(), String> {
    let win = main_window(app).ok_or_else(|| "No main window.".to_string())?;
    let next = !win.is_fullscreen().map_err(|e| e.to_string())?;
    win.set_fullscreen(next).map_err(|e| e.to_string())?;
    app.emit("browser:fullscreen", next).map_err(|e| e.to_string())?;
    Ok(())
}

/// Open a private window (fresh session, no persisted state).
pub fn incognito(app: &AppHandle) -> Result<(), String> {
    // Bundled frontend like the main window (remote origins get no IPC);
    // private flag is injected before any renderer script runs.
    let _ = WebviewWindowBuilder::new(app, "private", WebviewUrl::App("renderer/index.html".into()))
        .initialization_script("window.__VESPERA_PRIVATE__ = true;")
        .title("Vespera — Private")
        .inner_size(1320.0, 860.0)
        .min_inner_size(720.0, 500.0)
        .decorations(false)
        .disable_drag_drop_handler()
        .build();
    Ok(())
}

/// Open the developer tools for the page (Tauri browser views expose devtools for
/// the window; every tab's page runs in its own browser view).
pub fn inspect_tab(app: &AppHandle) -> Result<(), String> {
    let win = main_window(app).ok_or_else(|| "That tab has no web page to inspect.".to_string())?;
    win.open_devtools();
    Ok(())
}

/// Resident memory for Vespera's native process. Tauri's sandboxed iframe tabs
/// do not expose per-tab memory, so the UI must label this as an app-process estimate.
pub fn tab_memory() -> Result<u64, String> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    let pid = Pid::from_u32(std::process::id());
    let mut system = System::new();
    let pids = [pid];
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&pids),
        true,
        ProcessRefreshKind::nothing().with_memory(),
    );
    system
        .process(pid)
        .map(|process| process.memory())
        .ok_or_else(|| "Could not read Vespera's process memory.".to_string())
}

#[allow(dead_code)]
pub fn memory_summary() -> serde_json::Value {
    json!({ "ok": true, "bytes": tab_memory().unwrap_or(0) })
}

/// Open a new normal (or private) Vespera window, optionally at a URL.
/// The renderer calls this as window_open_url; it was never registered,
/// so "New window" silently did nothing.
pub fn open_url(app: &AppHandle, url: &str, private: bool) -> Result<(), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let label = format!("window-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("renderer/index.html".into()))
        .title(if private { "Vespera — Private" } else { "Vespera" })
        .inner_size(1320.0, 860.0)
        .min_inner_size(720.0, 500.0)
        .decorations(false)
        .disable_drag_drop_handler();
    if private {
        builder = builder.initialization_script("window.__VESPERA_PRIVATE__ = true;");
    } else if url.starts_with("http://") || url.starts_with("https://") {
        let escaped = url.replace('\\', "\\\\").replace('"', "\\\"");
        builder = builder.initialization_script(&format!(
            "window.__VESPERA_LAUNCH_URL__ = \"{escaped}\";"
        ));
    }
    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}
