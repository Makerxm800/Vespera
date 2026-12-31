//! Guest tabs — a real native browser view per tab (Tauri unstable
//! multi-browser-view), persistent profile so site sign-in stays saved.
//! Normal mode shares one data_directory profile (cookies/localStorage
//! persist across restarts); private mode is incognito/ephemeral.
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};

pub fn clean_user_agent() -> String {
    // No Electron/Vespera token: embedded-browser tokens are what make
    // Google and others refuse sign-in. Platform-matched browser view UA.
    #[cfg(target_os = "windows")]
    return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36".into();
    #[cfg(target_os = "macos")]
    return "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15".into();
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    return "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15".into();
}
pub const AUTH_HOSTS: &[&str] = &["accounts.google.com","login.microsoftonline.com","appleid.apple.com","github.com","login.live.com","auth.openai.com","accounts.youtube.com"];
pub fn is_auth_host(host: &str) -> bool { AUTH_HOSTS.iter().any(|h| host == *h || host.ends_with(&format!(".{h}"))) }

const CONTEXT_SCRIPT: &str = r#"
(() => { if (window.__vesperaContextHook) return; window.__vesperaContextHook = true;
  const send = (scheme, payload) => { try {
    const data = btoa(unescape(encodeURIComponent(JSON.stringify(payload)))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    const a = document.createElement('a'); a.href = scheme + '://menu/' + data; a.style.display='none';
    document.body.appendChild(a); a.click(); a.remove();
  } catch {} };
  // Ctrl/Cmd-click and middle-click a link: open in a new Vespera tab
  // (background), like Helium/Chrome, instead of navigating this tab.
  const modified = (e) => {
    const link = e.target.closest?.('a[href]');
    if (!link || !/^https?:/i.test(link.href)) return;
    e.preventDefault(); e.stopPropagation();
    send('vespera-newtab', { url: link.href, gesture: e.type === 'auxclick' ? 'middle' : 'ctrl' });
  };
  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a[download][href]');
    if (link && /^https?:/i.test(link.href) && !e.ctrlKey && !e.metaKey) {
      e.preventDefault(); e.stopPropagation();
      send('vespera-download', { url: link.href, name: link.getAttribute('download') || '' });
      return;
    }
    if (e.ctrlKey || e.metaKey) modified(e);
  }, true);
  document.addEventListener('auxclick', (e) => { if (e.button === 1) modified(e); }, true);
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault(); e.stopPropagation();
    try {
      const link = e.target.closest?.('a[href]');
      const img = e.target.closest?.('img[src]');
      const data = btoa(unescape(encodeURIComponent(JSON.stringify({
        x: e.clientX, y: e.clientY,
        link: link ? link.href : '', image: img ? img.src : '',
        selection: String(window.getSelection() || '').slice(0, 2000),
      }))));
      const a = document.createElement('a'); a.href = 'vespera-context://menu/' + data; a.style.display='none';
      document.body.appendChild(a); a.click(); a.remove();
    } catch {}
  }, true);
})();
"#;

// HTML5 fullscreen (YouTube etc.): the element only fills the child
// browser view, so Vespera's tab/toolbar bars stayed visible around the
// video. Report fullscreenchange to Rust, which puts the host window in
// native fullscreen; the renderer then hides its chrome and expands the
// guest to the whole window. Esc exits the element natively in the
// engine, which fires this again with active=false and restores all.
const FULLSCREEN_SCRIPT: &str = r#"
(() => { if (window.__vesperaFullscreenHook) return; window.__vesperaFullscreenHook = true;
  let last = null;
  const report = () => { try {
    const active = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    if (active === last) return; last = active;
    const data = btoa(unescape(encodeURIComponent(JSON.stringify({ active }))))
      .replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    const a = document.createElement('a'); a.href = 'vespera-fullscreen://state/' + data; a.style.display='none';
    document.body.appendChild(a); a.click(); a.remove();
  } catch {} };
  document.addEventListener('fullscreenchange', report, true);
  document.addEventListener('webkitfullscreenchange', report, true);
})();
"#;
const LOGIN_SCRIPT: &str = r#"
(() => { if (window.__vesperaLoginHook) return; window.__vesperaLoginHook = true;
  document.addEventListener('submit', (e) => { try {
    const form = e.target; const pw = form.querySelector('input[type="password"]');
    if (!pw || !pw.value) return;
    const user = form.querySelector('input[type="email"],input[name*="user" i],input[name*="email" i],input[type="text"]');
    const data = btoa(unescape(encodeURIComponent(JSON.stringify({origin: location.origin, username: user ? user.value : '', password: pw.value}))));
    const a = document.createElement('a'); a.href = 'vespera-login://candidate/' + data; a.style.display='none';
    document.body.appendChild(a); a.click(); a.remove();
  } catch {} }, true);
})();
"#;

// Chrome Web Store pages only offer "Add to Chrome" (the label follows the
// detected engine — Edge/Helium/Brave builds see their own name) and Google
// refuses installs outside Chrome. Rewrite that button to "Add to Vespera"
// and route the click through the vespera-extension:// scheme, which
// on_navigation intercepts below: the renderer then shows Vespera's own
// confirm dialog and installs via the Rust .crx download (no entry in the
// downloads list, nothing downloaded before the user confirms).
//
// Honest limit: native WebView2 dialogs (passkey prompts, credential UI)
// and any Edge branding inside them are OS/engine UI. An initialization
// script cannot rebrand them, and Vespera does not fake it.
const WEB_STORE_SCRIPT: &str = r#"
(() => { if (window.__vesperaWebStoreHook) return; window.__vesperaWebStoreHook = true;
  const host = location.hostname.toLowerCase();
  const isStore = host === 'chromewebstore.google.com'
    || (host === 'chrome.google.com' && location.pathname.startsWith('/webstore'));
  if (!isStore) return;
  const ADD_RE = /add to (chrome|edge|helium|brave|chromium|arc|opera|vivaldi)/i;
  const storeId = () => {
    const m = location.pathname.match(/\/([a-p]{32})(?:[/?#]|$)/i)
      || location.href.match(/\b([a-p]{32})\b/i);
    return m ? m[1].toLowerCase() : '';
  };
  const rewrite = (el) => {
    const id = storeId(); if (!id) return;
    el.dataset.vesperaStoreInstall = id;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node; while ((node = walker.nextNode())) {
      if (ADD_RE.test(node.nodeValue)) node.nodeValue = node.nodeValue.replace(ADD_RE, 'Add to Vespera');
    }
    for (const attr of ['aria-label', 'title']) {
      const v = el.getAttribute && el.getAttribute(attr);
      if (v && ADD_RE.test(v)) el.setAttribute(attr, v.replace(ADD_RE, 'Add to Vespera'));
    }
  };
  const scan = () => {
    if (!storeId()) return;
    document.querySelectorAll('button, a, [role="button"]').forEach((el) => {
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (ADD_RE.test(text) || el.dataset.vesperaStoreInstall) rewrite(el);
    });
  };
  let queued = false;
  const queueScan = () => { if (queued) return; queued = true;
    requestAnimationFrame(() => { queued = false; scan(); }); };
  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('[data-vespera-store-install], button, a, [role="button"]');
    if (!el) return;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!el.dataset.vesperaStoreInstall && !ADD_RE.test(text)) return;
    const id = el.dataset.vesperaStoreInstall || storeId();
    if (!/^[a-p]{32}$/.test(id)) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    location.href = 'vespera-extension://' + id;
  }, true);
  // The store is a SPA: the button appears/changes after load and on
  // in-page navigation to another extension.
  new MutationObserver(queueScan).observe(document.documentElement,
    { childList: true, subtree: true, characterData: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan);
  scan();
})();
"#;

/// Extension id from a vespera-extension://<id> navigation, if valid
/// (Chrome Web Store ids are 32 letters a-p).
pub fn store_install_id(url: &url::Url) -> Option<String> {
    if url.scheme() != "vespera-extension" { return None; }
    let candidate = url.host_str().map(|h| h.to_string())
        .or_else(|| url.path_segments().and_then(|mut s| s.next_back()).map(|s| s.to_string()))?;
    let id = candidate.to_ascii_lowercase();
    (id.len() == 32 && id.chars().all(|c| ('a'..='p').contains(&c))).then_some(id)
}

/// Shields page-level blocking script (cosmetic + request guard + counts).
/// Injected at document start into every guest, private included; the
/// script itself checks the global switch, per-site allowlist and auth
/// hosts from its config on every document, so one baked config is safe
/// across navigations. See the script header for honest limits (no true
/// network interception exists in Tauri/wry cross-platform).
const SHIELDS_SCRIPT: &str = include_str!("../assets/shields-inject.js");

/// Latest Shields config (from prefs) + live guest ids, so a prefs save
/// can push the new config into open guests and every finished page load
/// re-applies it — toggling Shields/allowlist then applies on the reload
/// the panel performs, without recreating the guest view.
static SHIELDS_CONFIG: std::sync::Mutex<Option<Value>> = std::sync::Mutex::new(None);
static GUEST_IDS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
/// guest id -> host window was already fullscreen (F11) before the page
/// element went fullscreen, so exiting the video must not un-fullscreen
/// a window the user put there themselves.
static FULLSCREEN_WAS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, bool>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

fn shields_update_script(cfg: &Value) -> String {
    format!("window.__vesperaShieldsConfig={cfg};window.__vesperaShields&&window.__vesperaShields.update(window.__vesperaShieldsConfig);")
}

/// Store the newest config and push it into every live guest now.
pub fn set_shields_config(app: &AppHandle, cfg: Value) {
    if let Ok(mut guard) = SHIELDS_CONFIG.lock() { *guard = Some(cfg.clone()); }
    let ids = GUEST_IDS.lock().map(|g| g.clone()).unwrap_or_default();
    for id in ids { let _ = eval(app, &id, &shields_update_script(&cfg)); }
}

fn label(id: &str) -> String { format!("guest-{}", id.chars().filter(|c| c.is_alphanumeric() || *c=='-' || *c=='_').collect::<String>()) }

pub async fn create(app: AppHandle, data_dir: std::path::PathBuf, id: String, url: String, private: bool, bounds: Value, shields_cfg: Value, extension_scripts: Vec<String>, owner_label: String) -> Value {
    let parsed = match url::Url::parse(&url) { Ok(u) if u.scheme()=="http"||u.scheme()=="https"||u.scheme()=="about" => u,
        _ => return json!({"ok":false,"message":"Only http/https pages open in guest tabs."}) };
    let lbl = label(&id);
    if let Some(existing) = app.get_webview(&lbl) {
        if let Ok(mut ids) = GUEST_IDS.lock() { if !ids.contains(&id) { ids.push(id.clone()); } }
        set_shields_config(&app, shields_cfg);
        let _ = existing.navigate(parsed); let _ = existing.show(); return json!({"ok":true,"reused":true});
    }
    let Some(window) = app.get_window(&owner_label).or_else(|| app.get_window("main")) else {
        return json!({"ok":false,"message":"Browser window not found."}); };
    let (x,y,w,h) = (bounds["x"].as_f64().unwrap_or(0.0), bounds["y"].as_f64().unwrap_or(120.0),
                      bounds["width"].as_f64().unwrap_or(1000.0).max(50.0), bounds["height"].as_f64().unwrap_or(700.0).max(50.0));
    let app_nav = app.clone(); let id_nav = id.clone(); let owner_label = window.label().to_string();
    let app_load = app.clone(); let id_load = id.clone();
    let app_title = app.clone(); let id_title = id.clone();
    let app_new = app.clone();
    let app_dl = app.clone();
    if let Ok(mut guard) = SHIELDS_CONFIG.lock() { *guard = Some(shields_cfg.clone()); }
    if let Ok(mut ids) = GUEST_IDS.lock() { if !ids.contains(&id) { ids.push(id.clone()); } }
    let mut builder = WebviewBuilder::new(&lbl, WebviewUrl::External(parsed))
        .user_agent(&clean_user_agent())
        .initialization_script(format!("window.__vesperaShieldsConfig={shields_cfg};"))
        .initialization_script(SHIELDS_SCRIPT)
        .initialization_script(LOGIN_SCRIPT)
        .initialization_script(CONTEXT_SCRIPT)
        .initialization_script(FULLSCREEN_SCRIPT)
        .initialization_script(WEB_STORE_SCRIPT)
        .on_navigation(move |url| {
            if url.scheme() == "vespera-extension" {
                // "Add to Vespera" on a Web Store page: hand the id to the
                // renderer for its confirm dialog; cancel the navigation
                // so the store page stays put and nothing downloads yet.
                if let Some(ext_id) = store_install_id(url) {
                    let _ = app_nav.emit("extension:store-install", json!({"id": ext_id}));
                }
                return false;
            }
            if url.scheme() == "vespera-shields" {
                // Blocked/hidden counts from the injected Shields script.
                if let Some(data) = url.path_segments().and_then(|mut s| s.next_back()) {
                    use base64::Engine as _;
                    if let Ok(bytes) = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(data) {
                        if let Ok(v) = serde_json::from_slice::<Value>(&bytes) {
                            let kind = v["kind"].as_str().unwrap_or("");
                            if ["ad", "tracker", "cosmetic", "link", "reset"].contains(&kind) {
                                let _ = app_nav.emit("shield:stat", json!({
                                    "id": id_nav, "kind": kind,
                                    "domain": v["domain"], "host": v["host"],
                                    "count": v["count"].as_u64().unwrap_or(1).min(1000),
                                }));
                            }
                        }
                    }
                }
                return false;
            }
            if url.scheme() == "vespera-fullscreen" {
                if let Some(data) = url.path_segments().and_then(|mut s| s.next_back()) {
                    use base64::Engine as _;
                    if let Ok(bytes) = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(data) {
                        if let Ok(v) = serde_json::from_slice::<Value>(&bytes) {
                            let active = v["active"].as_bool().unwrap_or(false);
                            if let Some(win) = app_nav.get_webview_window(&owner_label) {
                                if active {
                                    let was = win.is_fullscreen().unwrap_or(false);
                                    if let Ok(mut m) = FULLSCREEN_WAS.lock() { m.insert(id_nav.clone(), was); }
                                    if !was { let _ = win.set_fullscreen(true); }
                                } else {
                                    let was = FULLSCREEN_WAS.lock().ok()
                                        .and_then(|mut m| m.remove(&id_nav)).unwrap_or(false);
                                    if !was { let _ = win.set_fullscreen(false); }
                                }
                                let window_fs = win.is_fullscreen().unwrap_or(active);
                                let _ = win.emit("guest:fullscreen", json!({"id": id_nav, "active": active}));
                                let _ = win.emit("browser:fullscreen", window_fs);
                            }
                        }
                    }
                }
                return false;
            }
            if url.scheme() == "vespera-download" {
                if let Some(data) = url.path_segments().and_then(|mut s| s.next_back()) {
                    use base64::Engine as _;
                    if let Ok(bytes) = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(data) {
                        if let Ok(v) = serde_json::from_slice::<Value>(&bytes) {
                            let _ = app_nav.emit("browser:download", json!({
                                "url": v["url"], "name": v["name"],
                            }));
                        }
                    }
                }
                return false;
            }
            if url.scheme() == "vespera-context" {
                if let Some(data) = url.path_segments().and_then(|mut s| s.next_back()) {
                    let _ = app_nav.emit("guest:context", json!({"id": id_nav, "data": data}));
                }
                return false;
            }
            if url.scheme() == "vespera-newtab" {
                if let Some(data) = url.path_segments().and_then(|mut s| s.next_back()) {
                    use base64::Engine as _;
                    if let Ok(bytes) = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(data) {
                        if let Ok(v) = serde_json::from_slice::<Value>(&bytes) {
                            let _ = app_nav.emit("browser:new-tab", json!({
                                "url": v["url"], "foreground": false,
                                "gesture": v["gesture"], "sourceTabId": id_nav,
                            }));
                        }
                    }
                }
                return false;
            }
            if url.scheme() == "vespera-login" {
                // Intercepted before any network/log: hand candidate to UI only.
                if let Some(data) = url.path_segments().and_then(|mut s| s.next_back()) {
                    let _ = app_nav.emit("guest:login-candidate", json!({"id": id_nav, "data": data}));
                }
                return false;
            }
            if url.scheme() == "mailto" || url.scheme() == "tel" || url.scheme() == "sms" {
                let _ = app_nav.emit("browser:external", json!({"url": url.to_string()})); return false;
            }
            let _ = app_nav.emit("guest:navigated", json!({"id": id_nav, "url": url.to_string()}));
            url.scheme() == "http" || url.scheme() == "https" || url.scheme() == "about"
        })
        .on_page_load(move |wv, payload| {
            let done = matches!(payload.event(), PageLoadEvent::Finished);
            if done {
                // Re-apply the newest Shields config: the baked-in one is
                // from guest creation, so a toggle + panel reload would
                // otherwise keep running the old settings.
                if let Ok(guard) = SHIELDS_CONFIG.lock() {
                    if let Some(cfg) = guard.as_ref() {
                        let _ = wv.eval(shields_update_script(cfg));
                    }
                }
            }
            let _ = app_load.emit("guest:loaded", json!({"id": id_load, "url": payload.url().to_string(), "done": done}));
        })
        .on_document_title_changed(move |_wv, title| {
            let _ = app_title.emit("guest:title", json!({"id": id_title, "title": title}));
        })
        .on_download(move |_wv, event| {
            // Hand every native download to Vespera's download manager so it
            // gets progress, speed, pause/resume and the top-right popover
            // instead of the engine's invisible default handling.
            if let DownloadEvent::Requested { url, destination } = event {
                let name = destination.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
                let _ = app_dl.emit("browser:download", json!({ "url": url.to_string(), "name": name }));
                return false; // cancel the engine download; manager re-fetches
            }
            true
        })
        .on_new_window(move |url, _features| {
            // OAuth/popups open as a new Vespera tab in the same profile/session.
            let _ = app_new.emit("browser:new-tab", json!({"url": url.to_string(), "foreground": true, "popup": true}));
            NewWindowResponse::Deny
        });
    // Enabled extensions' content scripts (match-gated in-page). Private
    // guests get none: extensions are unavailable in private windows.
    if !private {
        for script in &extension_scripts {
            builder = builder.initialization_script(script.as_str());
        }
    }
    if private { builder = builder.incognito(true); }
    else {
        let profile = data_dir.join("profile");
        let _ = std::fs::create_dir_all(&profile);
        builder = builder.data_directory(profile);
    }
    match window.add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(w, h)) {
        Ok(_) => json!({"ok":true}),
        Err(e) => json!({"ok":false,"message":e.to_string()}),
    }
}
fn wv(app:&AppHandle,id:&str)->Option<tauri::Webview>{ app.get_webview(&label(id)) }
pub fn navigate(app:&AppHandle,id:&str,url:&str)->Value{ match url::Url::parse(url){ Ok(u)=>match wv(app,id){Some(w)=>match w.navigate(u){Ok(())=>json!({"ok":true}),Err(e)=>json!({"ok":false,"message":e.to_string()})},None=>json!({"ok":false,"message":"No guest tab."})}, Err(e)=>json!({"ok":false,"message":e.to_string()}) } }
pub fn bounds(app:&AppHandle,id:&str,b:&Value)->Value{ let Some(w)=wv(app,id) else {return json!({"ok":false});};
    let _=w.set_position(LogicalPosition::new(b["x"].as_f64().unwrap_or(0.0),b["y"].as_f64().unwrap_or(0.0)));
    let _=w.set_size(LogicalSize::new(b["width"].as_f64().unwrap_or(800.0).max(10.0),b["height"].as_f64().unwrap_or(600.0).max(10.0)));
    json!({"ok":true}) }
pub fn show(app:&AppHandle,id:&str)->Value{ match wv(app,id){Some(w)=>{let _=w.show();json!({"ok":true})},None=>json!({"ok":false})} }
pub fn hide(app:&AppHandle,id:&str)->Value{ match wv(app,id){Some(w)=>{let _=w.hide();json!({"ok":true})},None=>json!({"ok":false})} }
pub fn close(app:&AppHandle,id:&str)->Value{ if let Ok(mut ids)=GUEST_IDS.lock(){ ids.retain(|g| g!=id); } if let Ok(mut m)=FULLSCREEN_WAS.lock(){ m.remove(id); } match wv(app,id){Some(w)=>{let _=w.close();json!({"ok":true})},None=>json!({"ok":false})} }
pub fn back(app:&AppHandle,id:&str)->Value{ eval(app,id,"history.back()") }
pub fn forward(app:&AppHandle,id:&str)->Value{ eval(app,id,"history.forward()") }
pub fn reload(app:&AppHandle,id:&str)->Value{ match wv(app,id){Some(w)=>{let _=w.reload();json!({"ok":true})},None=>json!({"ok":false})} }
pub fn stop(app:&AppHandle,id:&str)->Value{ eval(app,id,"window.stop()") }
pub fn eval(app:&AppHandle,id:&str,script:&str)->Value{ match wv(app,id){Some(w)=>match w.eval(script){Ok(())=>json!({"ok":true}),Err(e)=>json!({"ok":false,"message":e.to_string()})},None=>json!({"ok":false})} }
pub fn zoom(app:&AppHandle,id:&str,factor:f64)->Value{ match wv(app,id){Some(w)=>{let _=w.set_zoom(factor);json!({"ok":true})},None=>json!({"ok":false})} }
/// Real tab-hover thumbnail of the native guest page. The capture script
/// serialises the visible page inside the guest (layout/text/colours,
/// form values redacted, images as sized blocks) and returns an SVG data
/// URL via eval_with_callback — plain guest_eval returns no value, which
/// is why native tabs used to fall back to a letter tile. A dedicated
/// command, so the login/eval paths are untouched. Bounded: a page that
/// never answers resolves ok:false and the UI shows favicon + title.
const CAPTURE_SCRIPT: &str = include_str!("../assets/guest-capture.js");
pub async fn capture(app:&AppHandle,id:&str)->Value{
    let Some(w)=wv(app,id) else {return json!({"ok":false,"message":"No guest tab."})};
    let (sender, receiver) = std::sync::mpsc::channel::<String>();
    if w.eval_with_callback(CAPTURE_SCRIPT, move |result| { let _ = sender.send(result); }).is_err() {
        return json!({"ok":false,"message":"Capture is not available for this page."});
    }
    let raw = tauri::async_runtime::spawn_blocking(move || {
        receiver.recv_timeout(std::time::Duration::from_millis(2500)).ok()
    }).await.ok().flatten();
    // eval_with_callback JSON-serialises the script result (a string).
    let image = raw.as_deref()
        .and_then(|s| serde_json::from_str::<String>(s).ok())
        .unwrap_or_default();
    if image.starts_with("data:image/svg+xml") && image.len() <= 600_000 {
        json!({"ok":true,"image":image})
    } else {
        json!({"ok":false,"message":"This page could not be captured."})
    }
}
/// Pollable HTML5 fullscreen state. The fullscreenchange anchor report
/// can be swallowed inside a fullscreen element (YouTube), leaving the
/// browser bars visible; the renderer polls this for the visible guest
/// and hides chrome / expands the guest itself.
pub async fn fullscreen_state(app:&AppHandle,id:&str)->Value{
    let Some(w)=wv(app,id) else {return json!({"ok":false,"active":false})};
    let (sender, receiver) = std::sync::mpsc::channel::<String>();
    let script = "Boolean(document.fullscreenElement || document.webkitFullscreenElement)";
    if w.eval_with_callback(script, move |result| { let _ = sender.send(result); }).is_err() {
        return json!({"ok":false,"active":false});
    }
    let raw = tauri::async_runtime::spawn_blocking(move || {
        receiver.recv_timeout(std::time::Duration::from_millis(900)).ok()
    }).await.ok().flatten();
    let active = raw.as_deref().map(|s| s.trim() == "true").unwrap_or(false);
    json!({"ok":true,"active":active})
}
/// Push a script into every live guest (newly installed/enabled extension
/// content scripts; the script itself match-gates and double-run-guards).
pub fn eval_all(app: &AppHandle, script: &str) {
    let ids = GUEST_IDS.lock().map(|g| g.clone()).unwrap_or_default();
    for id in ids { let _ = eval(app, &id, script); }
}
pub fn clear_data(app:&AppHandle)->Value{ // Best-effort: clear browsing data on the main browser view (Tauri 2.9+ API guarded by compile)
    let _=app; json!({"ok":false,"message":"Clear site data per-site from Shields; full profile clear needs app restart."}) }
#[cfg(test)] mod tests{ use super::*;
    #[test] fn auth_hosts(){ assert!(is_auth_host("accounts.google.com")); assert!(!is_auth_host("tracker.example")); assert!(!clean_user_agent().contains("Electron")); }
    #[test] fn store_install_ids(){ let id="cjpalhdlnbpafiamejdnhcphjbkeiagm";
        assert_eq!(store_install_id(&url::Url::parse(&format!("vespera-extension://{id}")).unwrap()), Some(id.to_string()));
        assert_eq!(store_install_id(&url::Url::parse("vespera-extension://not-an-id").unwrap()), None);
        assert_eq!(store_install_id(&url::Url::parse(&format!("https://chromewebstore.google.com/detail/x/{id}")).unwrap()), None); }
}
