//! Vespera — Tauri v2 shell. Wires the local server, downloads, updates,
//! extensions registry and the IPC commands the renderer bridge calls.

pub mod accounts;
pub mod default_browser;
pub mod downloads;
pub mod extensions;
pub mod guest;
pub mod passwords;
pub mod filters;
pub mod logs;
pub mod permissions;
pub mod prefs;
pub mod proc;
pub mod reader;
pub mod server;
pub mod state;
pub mod update;
pub mod window;

use prefs::Prefs;
use serde_json::{json, Value};
use state::AppState;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

/// The first http(s) address in a command line (what the OS passes when Vespera
/// is the default browser and the user opens a link). Skips the program name.
pub fn launch_url_from_args<S: AsRef<str>>(args: &[S]) -> Option<String> {
    args.iter()
        .skip(1)
        .map(|a| a.as_ref().trim().trim_matches('"'))
        .find(|a| {
            let lower = a.to_ascii_lowercase();
            (lower.starts_with("http://") || lower.starts_with("https://")) && url::Url::parse(a).is_ok()
        })
        .map(|a| a.to_string())
}

fn focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// Open a link from outside the app in a new tab of the running window.
fn open_external_url(app: &AppHandle, url: &str) {
    focus_main_window(app);
    let _ = app.emit("browser:new-tab", json!({ "url": url, "foreground": true }));
}

/// Windows taskbar identity: process AUMID must equal the shortcut AUMID
/// (installer-hooks.nsh) and the Tauri identifier, or pinning the app
/// creates a second, separate taskbar icon for the running window.
pub const APP_USER_MODEL_ID: &str = "app.vespera.browser";

#[cfg(target_os = "windows")]
fn set_app_user_model_id() {
    use windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
    let wide: Vec<u16> = APP_USER_MODEL_ID.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe { let _ = SetCurrentProcessExplicitAppUserModelID(wide.as_ptr()); }
}

pub fn run() {
    #[cfg(target_os = "windows")]
    set_app_user_model_id();
    let app = tauri::Builder::default()
        // Must be registered first: a second launch (for example clicking a
        // link while Vespera is the default browser) hands its address to the
        // running window instead of opening a second browser.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            match launch_url_from_args(&argv) {
                Some(url) => open_external_url(app, &url),
                None => focus_main_window(app),
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_handle = app.handle().clone();

            // Data locations: VESPERA_DATA wins for dev/test, then the
            // platform app-data directory.
            let data_dir = match std::env::var("VESPERA_DATA") {
                Ok(dir) if !dir.is_empty() => std::path::PathBuf::from(dir),
                _ => app_handle
                    .path()
                    .app_data_dir()
                    .map_err(|e| format!("Could not resolve the app data directory: {e}"))?
                    .to_path_buf(),
            };
            std::fs::create_dir_all(&data_dir).ok();

            let prefs_path = data_dir.join("preferences.json");
            let prefs = Prefs::load(&prefs_path);
            let registry = extensions::ExtensionRegistry::load(data_dir.join("extensions"));
            let extensions_state = std::sync::Arc::new(std::sync::Mutex::new(registry));

            let logs_dir = data_dir.join("logs");
            let log_path = logs_dir.join("vespera.log");
            let _ = std::fs::create_dir_all(&logs_dir);

            let downloads_dir = prefs
                .data
                .get("downloadPath")
                .and_then(Value::as_str)
                .filter(|p| !p.is_empty() && std::path::Path::new(p).exists())
                .map(|p| std::path::PathBuf::from(p))
                .unwrap_or_else(default_downloads_dir);
            let downloads_manager = downloads::DownloadManager::new(&data_dir, &downloads_dir, app_handle.clone());
            downloads::register_manager(std::sync::Arc::clone(&downloads_manager));

            let reader = std::sync::Arc::new(reader::ReaderEngine::new());
            let rules_snapshot = reader.rules_snapshot();

            // Accounts + sync store (JSON file in the app data dir).
            let accounts = std::sync::Arc::new(accounts::Accounts::open(&data_dir));

            let server_handle = server::start(
                std::sync::Arc::clone(&reader),
                std::sync::Arc::clone(&extensions_state),
                rules_snapshot.clone(),
                env!("CARGO_PKG_VERSION").to_string(),
                accounts,
            )
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;

            let state = AppState {
                data_dir: data_dir.clone(),
                prefs: std::sync::Mutex::new(prefs),
                prefs_path,
                logs: std::sync::Mutex::new(Vec::new()),
                log_path,
                downloads: downloads_manager,
                extensions: std::sync::Arc::clone(&extensions_state),
                reader,
                server_origin: std::sync::Mutex::new(server_handle.origin.clone()),
                rules_snapshot,
                launch_url: std::sync::Mutex::new(launch_url_from_args(&std::env::args().collect::<Vec<_>>())),
            };
            app_handle.manage(state);

            // Bundled frontend, NOT the local HTTP server: a remote
            // (127.0.0.1) origin gets no Tauri IPC without a remote-url
            // capability, which silently killed window.vespera, native
            // browser views and window controls in v1.1.0. The local
            // server now only backs /api (accounts/sync/reader) and the
            // browser-hosted web preview.
            let _ = WebviewWindowBuilder::new(&app_handle, "main", WebviewUrl::App("renderer/index.html".into()))
                .title("Vespera")
                .inner_size(1320.0, 860.0)
                .min_inner_size(720.0, 500.0)
                .decorations(false)
                .background_color(tauri::window::Color(10, 14, 28, 255))
                .disable_drag_drop_handler()
                .icon(tauri::image::Image::from_bytes(include_bytes!("../icons/128x128.png")).expect("vespera icon")).expect("window icon")
                .build();

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // window
            window_minimize,
            window_maximize,
            window_start_dragging,
            window_close,
            window_fullscreen_toggle,
            window_incognito,
            window_open_url,
            // prefs + app
            prefs_save,
            app_version,
            app_server_origin,
            app_read_log,
            app_log_path,
            app_open_logs,
            app_default_browser_status,
            app_default_browser,
            app_open_default_browser_settings,
            app_take_launch_url,
            tabs_memory,
            app_update_check,
            app_update_install,
            app_inspect_tab,
            // downloads
            downloads_list,
            downloads_start,
            downloads_action,
            downloads_clear,
            downloads_choose_folder,
            downloads_folder,
            // permissions
            permissions_list,
            permissions_reset,
            // extensions
            extensions_list,
            extensions_install,
            extensions_load_unpacked,
            extensions_install_store,
            extensions_enable,
            extensions_disable,
            extensions_remove,
            guest_create, guest_navigate, guest_bounds, guest_show, guest_hide, guest_close,
            guest_back, guest_forward, guest_reload, guest_stop, guest_eval, guest_zoom, guest_capture, guest_fullscreen_state,
            passwords_status, passwords_list, passwords_save, passwords_get, passwords_reveal,
            passwords_edit, passwords_delete, passwords_never, passwords_remove_never,
            passwords_is_never, passwords_export, passwords_import,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Vespera");

    app.run(|_app, _event| {
        // macOS delivers links opened with Vespera as the default browser as
        // an event, not as command-line arguments.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &_event {
            for url in urls {
                if matches!(url.scheme(), "http" | "https") {
                    open_external_url(_app, url.as_str());
                }
            }
        }
    });
}

fn default_downloads_dir() -> std::path::PathBuf {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_default();
    if home.is_empty() {
        return std::path::PathBuf::from("downloads");
    }
    std::path::PathBuf::from(home).join("Downloads")
}

// ---------------------------------------------------------------------------
// Commands — names mirror the channels the renderer bridge calls.
// ---------------------------------------------------------------------------

#[tauri::command]
fn window_minimize(calling_window: tauri::WebviewWindow) -> Result<(), String> {
    window::minimize(&calling_window)
}

#[tauri::command]
fn window_maximize(calling_window: tauri::WebviewWindow) -> Result<(), String> {
    window::maximize(&calling_window)
}

#[tauri::command]
fn window_start_dragging(calling_window: tauri::WebviewWindow) -> Result<(), String> {
    window::start_dragging(&calling_window)
}

#[tauri::command]
fn window_close(calling_window: tauri::WebviewWindow) -> Result<(), String> {
    window::close(&calling_window)
}

#[tauri::command]
fn window_fullscreen_toggle(calling_window: tauri::WebviewWindow) -> Result<(), String> {
    window::toggle_fullscreen(&calling_window)
}

// Async on purpose: building a window inside a synchronous command
// deadlocks / opens blank white on Windows.
#[tauri::command]
async fn window_incognito(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let seed = state.prefs.lock().unwrap().data.clone();
    window::incognito(&app, &seed)
}

#[tauri::command]
async fn window_open_url(app: AppHandle, url: String, private: bool) -> Result<(), String> {
    window::open_url(&app, &url, private)
}

#[tauri::command]
fn prefs_save(app: AppHandle, state: tauri::State<AppState>, value: Value) -> Result<Value, String> {
    if !value.is_object() {
        return Ok(json!({ "ok": true }));
    }
    let cfg = {
        let mut guard = state.prefs.lock().unwrap();
        guard.merge(&value);
        guard.persist().map_err(|e| e.to_string())?;
        filters::shields_config(&guard.data)
    };
    // Push the new Shields config into open guests immediately; the
    // panel's deferred reload then runs with the new settings too.
    guest::set_shields_config(&app, cfg);
    Ok(json!({ "ok": true }))
}

/// Origin of the bundled local /api server (accounts/sync/reader only).
#[tauri::command]
fn app_server_origin(state: tauri::State<AppState>) -> String {
    state.server_origin.lock().unwrap().clone()
}

#[tauri::command]
fn app_version() -> String {
    update::current_version()
}

#[tauri::command]
fn app_read_log(state: tauri::State<AppState>) -> String {
    logs::read_tail(&state.log_path, 400)
}

#[tauri::command]
fn app_log_path(state: tauri::State<AppState>) -> String {
    state.log_path.to_string_lossy().to_string()
}

#[tauri::command]
fn app_open_logs(state: tauri::State<AppState>) -> Value {
    match logs::open_dir(state.log_path.parent().unwrap_or(&state.data_dir)) {
        Ok(()) => json!({ "ok": true, "path": state.log_path.parent().unwrap_or(&state.data_dir).to_string_lossy() }),
        Err(message) => json!({ "ok": false, "message": message }),
    }
}

#[tauri::command]
fn app_default_browser_status() -> Value {
    default_browser::status()
}

#[tauri::command]
fn app_default_browser() -> Value {
    default_browser::register()
}

#[tauri::command]
fn app_open_default_browser_settings() -> Value {
    default_browser::open_settings()
}

/// The link Vespera was launched with (cold start as the default browser).
/// Returned once, then cleared.
#[tauri::command]
fn app_take_launch_url(state: tauri::State<AppState>) -> Option<String> {
    state.launch_url.lock().ok().and_then(|mut guard| guard.take())
}

#[tauri::command]
fn tabs_memory() -> Value {
    match window::tab_memory() {
        Ok(bytes) => json!({ "ok": true, "bytes": bytes }),
        Err(e) => json!({ "ok": false, "message": e }),
    }
}

#[tauri::command]
async fn app_update_check(app: AppHandle) -> Value {
    update::check(&app).await
}

#[tauri::command]
async fn app_update_install(app: AppHandle, release_info: Value) -> Value {
    update::install(&app, &release_info).await
}

#[tauri::command]
fn app_inspect_tab(calling_window: tauri::WebviewWindow) -> Value {
    match window::inspect_tab(&calling_window) {
        Ok(()) => json!({ "ok": true }),
        Err(message) => json!({ "ok": false, "message": message }),
    }
}

#[tauri::command]
fn downloads_list(state: tauri::State<AppState>, private: bool) -> Value {
    let guard = state.downloads.lock().unwrap();
    json!(guard.list(private))
}

#[tauri::command]
async fn downloads_start(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    url: String,
    private: bool,
    options: Option<Value>,
) -> Result<Value, String> {
    match url::Url::parse(&url) {
        Ok(parsed) if parsed.scheme() == "http" || parsed.scheme() == "https" => {},
        _ => return Ok(json!({ "ok": false, "message": "Only HTTP and HTTPS files can be downloaded." })),
    }
    let requested_name = options.as_ref().and_then(|value| value.get("name"))
        .and_then(Value::as_str).map(str::to_string);
    let filename = downloads::suggested_filename(&url, requested_name.as_deref());
    let (ask_location, folder) = {
        let prefs = state.prefs.lock().unwrap();
        let configured_ask = prefs.data.get("askDownloadLocation").and_then(Value::as_bool).unwrap_or(true);
        let ask = options.as_ref().and_then(|value| value.get("askLocation")).and_then(Value::as_bool).unwrap_or(configured_ask);
        let folder = match options.as_ref().and_then(|value| value.get("folder")) {
            Some(Value::String(path)) if !path.trim().is_empty() => Some(std::path::PathBuf::from(path)),
            Some(_) => None,
            None => prefs.data.get("downloadPath").and_then(Value::as_str)
                .filter(|path| !path.trim().is_empty())
                .map(std::path::PathBuf::from),
        };
        (ask, folder)
    };

    let target_path = if ask_location {
        let (sender, receiver) = std::sync::mpsc::channel();
        app.dialog()
            .file()
            .set_title("Save downloaded file")
            .set_file_name(filename.clone())
            .save_file(move |selection| {
                let _ = sender.send(selection);
            });
        let selection = match tauri::async_runtime::spawn_blocking(move || receiver.recv()).await {
            Ok(Ok(selection)) => selection,
            Ok(Err(error)) => return Ok(json!({ "ok": false, "message": error.to_string() })),
            Err(error) => return Ok(json!({ "ok": false, "message": error.to_string() })),
        };
        let Some(selection) = selection else { return Ok(json!({ "ok": false, "canceled": true })); };
        match selection.into_path() {
            Ok(path) => Some(path),
            Err(error) => return Ok(json!({ "ok": false, "message": error.to_string() })),
        }
    } else {
        folder.filter(|path| path.is_dir()).map(|path| path.join(&filename))
    };

    let mut guard = state.downloads.lock().unwrap();
    match guard.start(&url, private, target_path) {
        Ok(value) => Ok(value),
        Err(message) => Ok(json!({ "ok": false, "message": message })),
    }
}

#[tauri::command]
fn downloads_action(state: tauri::State<AppState>, action: String, id: String, private: bool) -> Value {
    let mut guard = state.downloads.lock().unwrap();
    match guard.action(&action, &id, private) {
        Ok(v) => v,
        Err(message) => json!({ "ok": false, "message": message }),
    }
}

#[tauri::command]
fn downloads_clear(state: tauri::State<AppState>, private: bool) -> Value {
    state.downloads.lock().unwrap().clear(private);
    json!({ "ok": true })
}

#[tauri::command]
async fn downloads_choose_folder(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<Value, String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title("Choose download folder")
        .pick_folder(move |selection| {
            let _ = sender.send(selection);
        });
    let selection = match tauri::async_runtime::spawn_blocking(move || receiver.recv()).await {
        Ok(Ok(selection)) => selection,
        Ok(Err(e)) => return Err(e.to_string()),
        Err(e) => return Err(e.to_string()),
    };
    let Some(path) = selection else {
        return Ok(json!({ "ok": false, "canceled": true }));
    };
    let path = path.into_path().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
    let mut guard = state.prefs.lock().unwrap();
    if let Some(obj) = guard.data.as_object_mut() {
        obj.insert("downloadPath".to_string(), Value::String(path.clone()));
    }
    guard.persist().map_err(|e| e.to_string())?;
    drop(guard);
    state.downloads.lock().unwrap().set_folder(std::path::PathBuf::from(&path));
    Ok(json!({ "ok": true, "path": path }))
}

#[tauri::command]
fn downloads_folder(state: tauri::State<AppState>) -> Value {
    let path = state.downloads.lock().unwrap().folder();
    json!({ "ok": true, "path": path.to_string_lossy() })
}

#[tauri::command]
fn permissions_list(state: tauri::State<AppState>) -> Value {
    let guard = state.prefs.lock().unwrap();
    let store = guard
        .data
        .get("sitePermissions")
        .cloned()
        .unwrap_or_else(|| Value::Object(Default::default()));
    permissions::summarize(&store)
}

#[tauri::command]
fn permissions_reset(state: tauri::State<AppState>) -> Value {
    let mut guard = state.prefs.lock().unwrap();
    if let Some(store) = guard.data.as_object_mut().and_then(|o| o.get_mut("sitePermissions")) {
        permissions::reset(store);
    }
    let _ = guard.persist();
    json!({ "ok": true })
}

fn disabled_ids(state: &AppState) -> Vec<String> {
    let guard = state.prefs.lock().unwrap();
    guard
        .data
        .get("disabledExtensionIds")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default()
}

fn store_disabled_ids(state: &AppState, ids: &[String]) {
    let mut guard = state.prefs.lock().unwrap();
    if let Some(obj) = guard.data.as_object_mut() {
        obj.insert("disabledExtensionIds".to_string(), json!(ids));
    }
    let _ = guard.persist();
}

/// Tell the UI about the current extension set.
fn sync_extensions(app: &AppHandle, state: &AppState) -> Vec<Value> {
    let disabled = disabled_ids(state);
    let (list, scripts) = {
        let registry = state.extensions.lock().unwrap();
        let origin = state.server_origin.lock().unwrap().clone();
        let scripts: Vec<String> = registry.injections(&disabled).iter().enumerate()
            .map(|(i, inj)| extensions::render_injection_js(inj, &origin, i)).collect();
        (registry.list(&disabled), scripts)
    };
    // Newly installed/enabled content scripts start on already-open pages
    // too (match-gated + double-run-guarded in-page). Disabling/removing
    // cannot un-run code already in a page; it stops on the next load.
    for script in &scripts {
        guest::eval_all(app, script);
    }
    let _ = app.emit("browser:extensions-changed", &list);
    list
}

/// Initialization scripts for a new guest: enabled extensions only.
fn extension_scripts(state: &AppState) -> Vec<String> {
    let disabled = disabled_ids(state);
    let registry = state.extensions.lock().unwrap();
    let origin = state.server_origin.lock().unwrap().clone();
    registry.injections(&disabled).iter().enumerate()
        .map(|(i, inj)| extensions::render_injection_js(inj, &origin, i)).collect()
}

fn install_outcome(app: &AppHandle, state: &AppState, outcome: Result<(String, String, Option<String>), String>) -> Value {
    match outcome {
        Ok((id, name, note)) => {
            // A (re)installed extension starts enabled.
            let mut disabled = disabled_ids(state);
            if disabled.iter().any(|d| d == &id) {
                disabled.retain(|d| d != &id);
                store_disabled_ids(state, &disabled);
            }
            state.log(format!("Extension installed: {name} ({id})"));
            let list = sync_extensions(app, state);
            // Permissions are only known once the package is unpacked, so
            // the pre-install confirm is by name/id; return them here so
            // the UI can show what was just granted (Extensions page).
            let installed = list.iter().find(|e| e["id"] == id.as_str()).cloned();
            json!({ "ok": true, "id": id, "name": name, "note": note, "extensions": list,
                    "permissions": installed.as_ref().map(|e| e["permissions"].clone()).unwrap_or_else(|| json!([])),
                    "hostPermissions": installed.as_ref().map(|e| e["hostPermissions"].clone()).unwrap_or_else(|| json!([])) })
        }
        Err(message) => {
            state.log(format!("Extension install failed: {message}"));
            json!({ "ok": false, "message": message })
        }
    }
}

/// Native file or folder picker. `None` means the user cancelled.
async fn pick_path(app: &AppHandle, folder: bool) -> Result<Option<std::path::PathBuf>, String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    let builder = app.dialog().file();
    if folder {
        builder
            .set_title("Choose an unpacked extension folder")
            .pick_folder(move |selection| {
                let _ = sender.send(selection);
            });
    } else {
        builder
            .set_title("Choose an extension package")
            .add_filter("Extension package", &["zip", "crx"])
            .pick_file(move |selection| {
                let _ = sender.send(selection);
            });
    }
    let selection = tauri::async_runtime::spawn_blocking(move || receiver.recv())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    match selection {
        Some(path) => Ok(Some(path.into_path().map_err(|e| e.to_string())?)),
        None => Ok(None),
    }
}

fn download_package(url: &str) -> Result<Vec<u8>, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .map_err(|e| format!("Could not start the download. ({e})"))?;
    let response = client
        .get(url)
        .send()
        .map_err(|e| format!("Could not download the extension. Check your connection. ({e})"))?;
    if !response.status().is_success() {
        return Err(format!("The download failed (HTTP {}). The extension may be unavailable.", response.status().as_u16()));
    }
    let bytes = response.bytes().map_err(|e| format!("The download was interrupted. ({e})"))?;
    if bytes.is_empty() {
        return Err("The store returned nothing for this extension. It may be unavailable or removed.".to_string());
    }
    if bytes.len() > 100 * 1024 * 1024 {
        return Err("The extension download is too large.".to_string());
    }
    Ok(bytes.to_vec())
}

#[tauri::command]
fn extensions_list(state: tauri::State<AppState>) -> Value {
    let disabled = disabled_ids(&state);
    let registry = state.extensions.lock().unwrap();
    json!(registry.list(&disabled))
}

#[tauri::command]
async fn extensions_install(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<Value, String> {
    let Some(path) = pick_path(&app, false).await? else {
        return Ok(json!({ "ok": false, "canceled": true }));
    };
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) => return Ok(json!({ "ok": false, "message": format!("Could not read that file. ({e})") })),
    };
    let outcome = state.extensions.lock().unwrap().install_package(&bytes, None);
    Ok(install_outcome(&app, &state, outcome))
}

#[tauri::command]
async fn extensions_load_unpacked(app: AppHandle, state: tauri::State<'_, AppState>) -> Result<Value, String> {
    let Some(path) = pick_path(&app, true).await? else {
        return Ok(json!({ "ok": false, "canceled": true }));
    };
    let outcome = state.extensions.lock().unwrap().install_folder(&path);
    Ok(install_outcome(&app, &state, outcome))
}

/// Install from the Chrome Web Store. The .crx is downloaded directly in
/// Rust (90s timeout in download_package) and unpacked into the extension
/// store — it never goes through the downloads manager, so no entry is
/// added to the downloads list. The renderer confirms with the user first
/// (extension:store-install event from guest.rs / store banner).
#[tauri::command]
async fn extensions_install_store(app: AppHandle, state: tauri::State<'_, AppState>, url: String) -> Result<Value, String> {
    let url = url.trim().to_string();
    let (download_url, id) = if let Some(id) = extensions::store_extension_id(&url) {
        (extensions::store_download_url(&id), Some(id))
    } else {
        let path = url.split(['?', '#']).next().unwrap_or("").to_ascii_lowercase();
        if url.starts_with("https://") && (path.ends_with(".zip") || path.ends_with(".crx")) {
            (url.clone(), None)
        } else {
            return Ok(json!({ "ok": false, "message": "Paste a Chrome Web Store link, or a direct https link to a .zip or .crx package." }));
        }
    };
    let bytes = match tauri::async_runtime::spawn_blocking(move || download_package(&download_url))
        .await
        .map_err(|e| e.to_string())?
    {
        Ok(bytes) => bytes,
        Err(message) => return Ok(json!({ "ok": false, "message": message })),
    };
    let outcome = state.extensions.lock().unwrap().install_package(&bytes, id.as_deref());
    Ok(install_outcome(&app, &state, outcome))
}

#[tauri::command]
fn extensions_enable(app: AppHandle, state: tauri::State<AppState>, id: String) -> Value {
    set_extension_enabled(&app, &state, &id, true)
}

#[tauri::command]
fn extensions_disable(app: AppHandle, state: tauri::State<AppState>, id: String) -> Value {
    set_extension_enabled(&app, &state, &id, false)
}

fn set_extension_enabled(app: &AppHandle, state: &AppState, id: &str, enabled: bool) -> Value {
    if !state.extensions.lock().unwrap().contains(id) {
        return json!({ "ok": false, "message": "That extension is not installed." });
    }
    let mut disabled = disabled_ids(state);
    if enabled {
        disabled.retain(|d| d != id);
    } else if !disabled.iter().any(|d| d == id) {
        disabled.push(id.to_string());
    }
    store_disabled_ids(state, &disabled);
    let list = sync_extensions(app, state);
    json!({ "ok": true, "extensions": list })
}

#[tauri::command]
fn extensions_remove(app: AppHandle, state: tauri::State<AppState>, id: String) -> Value {
    let removed = state.extensions.lock().unwrap().remove(&id);
    match removed {
        Ok(()) => {
            let mut disabled = disabled_ids(&state);
            if disabled.iter().any(|d| d == &id) {
                disabled.retain(|d| d != &id);
                store_disabled_ids(&state, &disabled);
            }
            let list = sync_extensions(&app, &state);
            json!({ "ok": true, "extensions": list })
        }
        Err(message) => json!({ "ok": false, "message": message }),
    }
}

// --- Guest tabs + passwords (1.1.0) ---
fn is_private_window(window:&tauri::Window)->bool{ window.label()=="private" }
#[tauri::command] async fn guest_create(app:AppHandle,calling_window:tauri::WebviewWindow,state:tauri::State<'_,AppState>,id:String,url:String,private:bool,bounds:Value)->Result<Value,String>{
    let cfg = filters::shields_config(&state.prefs.lock().unwrap().data);
    let scripts = if private { Vec::new() } else { extension_scripts(&state) };
    // The guest belongs to the CALLING window (main / private-N /
    // window-N): guessing "private"/"main" attached private guests to
    // the wrong window or none at all.
    let owner = calling_window.label().to_string();
    Ok(guest::create(app,state.data_dir.clone(),id,url,private,bounds,cfg,scripts,owner).await) }
#[tauri::command] fn guest_navigate(app:AppHandle,id:String,url:String)->Value{ guest::navigate(&app,&id,&url) }
#[tauri::command] fn guest_bounds(app:AppHandle,id:String,bounds:Value)->Value{ guest::bounds(&app,&id,&bounds) }
#[tauri::command] fn guest_show(app:AppHandle,id:String)->Value{ guest::show(&app,&id) }
#[tauri::command] fn guest_hide(app:AppHandle,id:String)->Value{ guest::hide(&app,&id) }
#[tauri::command] fn guest_close(app:AppHandle,id:String)->Value{ guest::close(&app,&id) }
#[tauri::command] fn guest_back(app:AppHandle,id:String)->Value{ guest::back(&app,&id) }
#[tauri::command] fn guest_forward(app:AppHandle,id:String)->Value{ guest::forward(&app,&id) }
#[tauri::command] fn guest_reload(app:AppHandle,id:String)->Value{ guest::reload(&app,&id) }
#[tauri::command] fn guest_stop(app:AppHandle,id:String)->Value{ guest::stop(&app,&id) }
#[tauri::command] fn guest_eval(app:AppHandle,id:String,script:String)->Value{ guest::eval(&app,&id,&script) }
#[tauri::command] fn guest_zoom(app:AppHandle,id:String,factor:f64)->Value{ guest::zoom(&app,&id,factor) }
#[tauri::command] async fn guest_capture(app:AppHandle,id:String)->Value{ guest::capture(&app,&id).await }
#[tauri::command] async fn guest_fullscreen_state(app:AppHandle,id:String)->Value{ guest::fullscreen_state(&app,&id).await }
fn pw(state:&tauri::State<AppState>)->passwords::Passwords{ passwords::Passwords::new(&state.data_dir) }
#[tauri::command] fn passwords_status(state:tauri::State<AppState>)->Value{ pw(&state).status() }
#[tauri::command] fn passwords_list(window:tauri::Window,state:tauri::State<AppState>)->Value{ if is_private_window(&window){return json!({"ok":false,"message":"Passwords are unavailable in private windows."});} pw(&state).list() }
#[tauri::command] fn passwords_save(window:tauri::Window,state:tauri::State<AppState>,origin:String,username:String,password:String)->Value{ if is_private_window(&window){return json!({"ok":false,"message":"Never saved in private windows."});} pw(&state).save(&origin,&username,&password) }
#[tauri::command] fn passwords_get(window:tauri::Window,state:tauri::State<AppState>,origin:String)->Value{ if is_private_window(&window){return json!({"ok":false,"entries":[]});} pw(&state).get_for_origin(&origin) }
#[tauri::command] fn passwords_reveal(window:tauri::Window,state:tauri::State<AppState>,id:String)->Value{ if is_private_window(&window){return json!({"ok":false});} pw(&state).reveal(&id) }
#[tauri::command] fn passwords_edit(window:tauri::Window,state:tauri::State<AppState>,id:String,username:Option<String>,password:Option<String>)->Value{ if is_private_window(&window){return json!({"ok":false});} pw(&state).edit(&id,username,password) }
#[tauri::command] fn passwords_delete(state:tauri::State<AppState>,id:String)->Value{ pw(&state).delete(&id) }
#[tauri::command] fn passwords_never(state:tauri::State<AppState>,origin:String)->Value{ pw(&state).never(&origin) }
#[tauri::command] fn passwords_remove_never(state:tauri::State<AppState>,origin:String)->Value{ pw(&state).remove_never(&origin) }
#[tauri::command] fn passwords_is_never(state:tauri::State<AppState>,origin:String)->Value{ pw(&state).is_never(&origin) }
#[tauri::command] fn passwords_export(window:tauri::Window,state:tauri::State<AppState>)->Value{ if is_private_window(&window){return json!({"ok":false});} pw(&state).export_csv() }
#[tauri::command] fn passwords_import(window:tauri::Window,state:tauri::State<AppState>,csv:String)->Value{ if is_private_window(&window){return json!({"ok":false});} pw(&state).import_csv(&csv) }
