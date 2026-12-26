//! Guest tabs — a real native browser view per tab (Tauri unstable
//! multi-browser-view), persistent profile so site sign-in stays saved.
//! Normal mode shares one data_directory profile (cookies/localStorage
//! persist across restarts); private mode is incognito/ephemeral.
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl};
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};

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
  document.addEventListener('click', (e) => { if (e.ctrlKey || e.metaKey) modified(e); }, true);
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

fn label(id: &str) -> String { format!("guest-{}", id.chars().filter(|c| c.is_alphanumeric() || *c=='-' || *c=='_').collect::<String>()) }

pub async fn create(app: AppHandle, data_dir: std::path::PathBuf, id: String, url: String, private: bool, bounds: Value) -> Value {
    let parsed = match url::Url::parse(&url) { Ok(u) if u.scheme()=="http"||u.scheme()=="https"||u.scheme()=="about" => u,
        _ => return json!({"ok":false,"message":"Only http/https pages open in guest tabs."}) };
    let lbl = label(&id);
    if let Some(existing) = app.get_webview(&lbl) { let _ = existing.navigate(parsed); let _ = existing.show(); return json!({"ok":true,"reused":true}); }
    let Some(window) = app.get_window(if private {"private"} else {"main"}).or_else(|| app.get_window("main")) else {
        return json!({"ok":false,"message":"Main window not found."}); };
    let (x,y,w,h) = (bounds["x"].as_f64().unwrap_or(0.0), bounds["y"].as_f64().unwrap_or(120.0),
                      bounds["width"].as_f64().unwrap_or(1000.0).max(50.0), bounds["height"].as_f64().unwrap_or(700.0).max(50.0));
    let app_nav = app.clone(); let id_nav = id.clone();
    let app_load = app.clone(); let id_load = id.clone();
    let app_title = app.clone(); let id_title = id.clone();
    let app_new = app.clone();
    let mut builder = WebviewBuilder::new(&lbl, WebviewUrl::External(parsed))
        .user_agent(&clean_user_agent())
        .initialization_script(LOGIN_SCRIPT)
        .initialization_script(CONTEXT_SCRIPT)
        .on_navigation(move |url| {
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
        .on_page_load(move |_wv, payload| {
            let done = matches!(payload.event(), PageLoadEvent::Finished);
            let _ = app_load.emit("guest:loaded", json!({"id": id_load, "url": payload.url().to_string(), "done": done}));
        })
        .on_document_title_changed(move |_wv, title| {
            let _ = app_title.emit("guest:title", json!({"id": id_title, "title": title}));
        })
        .on_new_window(move |url, _features| {
            // OAuth/popups open as a new Vespera tab in the same profile/session.
            let _ = app_new.emit("browser:new-tab", json!({"url": url.to_string(), "foreground": true, "popup": true}));
            NewWindowResponse::Deny
        });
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
pub fn close(app:&AppHandle,id:&str)->Value{ match wv(app,id){Some(w)=>{let _=w.close();json!({"ok":true})},None=>json!({"ok":false})} }
pub fn back(app:&AppHandle,id:&str)->Value{ eval(app,id,"history.back()") }
pub fn forward(app:&AppHandle,id:&str)->Value{ eval(app,id,"history.forward()") }
pub fn reload(app:&AppHandle,id:&str)->Value{ match wv(app,id){Some(w)=>{let _=w.reload();json!({"ok":true})},None=>json!({"ok":false})} }
pub fn stop(app:&AppHandle,id:&str)->Value{ eval(app,id,"window.stop()") }
pub fn eval(app:&AppHandle,id:&str,script:&str)->Value{ match wv(app,id){Some(w)=>match w.eval(script){Ok(())=>json!({"ok":true}),Err(e)=>json!({"ok":false,"message":e.to_string()})},None=>json!({"ok":false})} }
pub fn zoom(app:&AppHandle,id:&str,factor:f64)->Value{ match wv(app,id){Some(w)=>{let _=w.set_zoom(factor);json!({"ok":true})},None=>json!({"ok":false})} }
pub fn clear_data(app:&AppHandle)->Value{ // Best-effort: clear browsing data on the main browser view (Tauri 2.9+ API guarded by compile)
    let _=app; json!({"ok":false,"message":"Clear site data per-site from Shields; full profile clear needs app restart."}) }
#[cfg(test)] mod tests{ use super::*; #[test] fn auth_hosts(){ assert!(is_auth_host("accounts.google.com")); assert!(!is_auth_host("tracker.example")); assert!(!clean_user_agent().contains("Electron")); } }
