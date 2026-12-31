//! Window controls, private windows, tab inspect and process memory.

use serde_json::json;
use tauri::{AppHandle, Emitter, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

// Window controls act on the CALLING window (Tauri injects it into the
// command), not always "main": in a private / second window the buttons
// used to minimize, maximize and close the main window instead.
pub fn minimize(window: &WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

pub fn maximize(window: &WebviewWindow) -> Result<(), String> {
    if window.is_maximized().map_err(|e| e.to_string())? {
        window.unmaximize().map_err(|e| e.to_string())?;
        window
            .emit("window:maximized", false)
            .map_err(|e| e.to_string())?;
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        window
            .emit("window:maximized", true)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn start_dragging(window: &WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

pub fn close(window: &WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

pub fn toggle_fullscreen(window: &WebviewWindow) -> Result<(), String> {
    let next = !window.is_fullscreen().map_err(|e| e.to_string())?;
    window.set_fullscreen(next).map_err(|e| e.to_string())?;
    window
        .emit("browser:fullscreen", next)
        .map_err(|e| e.to_string())?;
    Ok(())
}

static WINDOW_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn next_label(prefix: &str) -> String {
    format!("{prefix}-{}", WINDOW_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
}

/// Open a private window (fresh session, no persisted state).
/// Called from an ASYNC command: building a window inside a synchronous
/// command deadlocks / paints blank white on Windows. Every private
/// window gets its own label (the fixed "private" label made the second
/// open fail silently), build errors are returned instead of swallowed,
/// and the window paints the app background colour, never white, while
/// the UI loads. Settings seed read-only from normal prefs.
pub fn incognito(app: &AppHandle, prefs_seed: &serde_json::Value) -> Result<(), String> {
    let seed = serde_json::to_string(prefs_seed).unwrap_or_else(|_| "{}".into())
        .replace("</", "<\\/");
    let label = next_label("private");
    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("renderer/index.html".into()))
        .initialization_script(format!(
            "window.__VESPERA_PRIVATE__ = true; window.__VESPERA_PREFS_SEED__ = {seed};"))
        .title("Vespera — Private")
        .inner_size(1320.0, 860.0)
        .min_inner_size(720.0, 500.0)
        .decorations(false)
        .background_color(tauri::window::Color(10, 14, 28, 255))
        .disable_drag_drop_handler()
        .build()
        .map_err(|e| format!("Could not open a private window: {e}"))?;
    let _ = win.show();
    let _ = win.set_focus();
    Ok(())
}

/// Open the developer tools for the page (Tauri browser views expose devtools for
/// the window; every tab's page runs in its own browser view).
pub fn inspect_tab(window: &WebviewWindow) -> Result<(), String> {
    window.open_devtools();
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
    let label = next_label(if private { "private" } else { "window" });
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("renderer/index.html".into()))
        .title(if private { "Vespera — Private" } else { "Vespera" })
        .inner_size(1320.0, 860.0)
        .min_inner_size(720.0, 500.0)
        .decorations(false)
        .background_color(tauri::window::Color(10, 14, 28, 255))
        .disable_drag_drop_handler();
    if private {
        builder = builder.initialization_script("window.__VESPERA_PRIVATE__ = true;");
    } else if url.starts_with("http://") || url.starts_with("https://") {
        let escaped = url.replace('\\', "\\\\").replace('"', "\\\"");
        builder = builder.initialization_script(&format!(
            "window.__VESPERA_LAUNCH_URL__ = \"{escaped}\";"
        ));
    }
    let win = builder.build().map_err(|e| format!("Could not open a new window: {e}"))?;
    let _ = win.show();
    let _ = win.set_focus();
    Ok(())
}
