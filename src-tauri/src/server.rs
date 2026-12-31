//! Vespera local server — Rust port of server/server.js.
//!
//! Serves the browser UI (embedded at build time) and the small `/api/*`
//! surface the UI uses (accounts, sync, filters, Reader View). Websites
//! load in native child browser views, never through this server.
//! Binds to 127.0.0.1 only.

use crate::accounts::Accounts;
use crate::extensions::SharedRegistry;
use crate::reader::ReaderEngine;
use include_dir::{include_dir, Dir};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tiny_http::{Header, Response, Server, StatusCode};

static RENDERER: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../src/renderer");
static SHARED: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../src/shared");

/// Requests being served right now. Each request gets its own thread so one
/// slow website can no longer freeze the browser UI (which this server also serves).
static IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);
const MAX_WORKERS: usize = 64;

const BASE_PORT: u16 = 4600;
const PORT_SPAN: u16 = 10;

pub struct ServerHandle {
    pub port: u16,
    pub origin: String,
}

impl ServerHandle {
    pub fn url(&self, path: &str) -> String {
        format!("{}{}", self.origin, path)
    }
}

pub fn content_type(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" | "jsx" => "text/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "txt" => "text/plain; charset=utf-8",
        "md" => "text/markdown; charset=utf-8",
        "map" => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn sanitize_path(raw: &str) -> Option<String> {
    let mut path = raw.split('?').next().unwrap_or("").trim_matches('/').to_string();
    if path.is_empty() {
        path = "index.html".to_string();
    }
    if path.contains("..") || path.contains('\\') {
        return None;
    }
    Some(path)
}

/// Serve a file out of an embedded directory tree. `root` selects which
/// embedded tree (`RENDERER` for the UI, `SHARED` for the modules the UI
/// imports as `/shared/*`), `raw` is the request path relative to that root.
fn serve_from(root: &Dir<'_>, raw: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    let Some(rel) = sanitize_path(raw) else {
        return Response::from_string("Not found.").with_status_code(StatusCode(404));
    };
    match root.get_file(&rel) {
        Some(file) => Response::from_data(file.contents().to_vec())
            .with_header(Header::from_bytes(&b"content-type"[..], content_type(&rel).as_bytes()).unwrap())
            .with_header(Header::from_bytes(&b"cache-control"[..], b"no-cache").unwrap())
            .with_status_code(StatusCode(200)),
        None => Response::from_string("Not found.").with_status_code(StatusCode(404)),
    }
}

fn serve_static(path: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    // The renderer imports `../../shared/*.mjs`, which resolves to `/shared/*`
    // once the UI is served from `/`. Without this route every shared module
    // 404s, the ES module graph fails to load, and no UI code runs at all.
    if let Some(rest) = path.strip_prefix("/shared/") {
        return serve_from(&SHARED, rest);
    }
    serve_from(&RENDERER, path)
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Some(v) = std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Serve a file that belongs to an installed extension (`/ext/<id>/<file>`),
/// for `chrome.runtime.getURL`. HTML is never served as a page: extension
/// pages would otherwise run on the same origin as the browser UI.
fn serve_extension_file(extensions: &SharedRegistry, rest: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    let not_found = || Response::from_string("Not found.").with_status_code(StatusCode(404));
    let (id, rel) = match rest.split_once('/') {
        Some(parts) => parts,
        None => return not_found(),
    };
    let rel = percent_decode(rel);
    if rel.contains("..") {
        return not_found();
    }
    let file = match extensions.lock() {
        Ok(registry) => registry.resolve_file(id, &rel),
        Err(_) => None,
    };
    let Some(file) = file else { return not_found() };
    let Ok(data) = std::fs::read(&file) else { return not_found() };
    let name = file.to_string_lossy().to_string();
    let ctype = match content_type(&name) {
        "text/html; charset=utf-8" => "text/plain; charset=utf-8",
        other => other,
    };
    Response::from_data(data)
        .with_header(Header::from_bytes(&b"content-type"[..], ctype.as_bytes()).unwrap())
        .with_header(Header::from_bytes(&b"access-control-allow-origin"[..], b"*").unwrap())
        .with_header(Header::from_bytes(&b"cross-origin-resource-policy"[..], b"cross-origin").unwrap())
        .with_header(Header::from_bytes(&b"x-content-type-options"[..], b"nosniff").unwrap())
        .with_header(Header::from_bytes(&b"content-security-policy"[..], b"sandbox").unwrap())
        .with_header(Header::from_bytes(&b"cache-control"[..], b"no-cache").unwrap())
        .with_status_code(StatusCode(200))
}

/// Serve an extension page (`/ext-page/<id>/<file>`) for popup/options/
/// background iframes. HTML gets the chrome.* page shim injected first;
/// relative assets resolve under the same prefix. `__background.html` is
/// generated from the manifest. Pages run sandboxed (opaque origin) in the
/// UI, so they cannot reach the accounts API on this origin.
fn serve_extension_page(extensions: &SharedRegistry, origin: &str, rest: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    let not_found = || Response::from_string("Not found.").with_status_code(StatusCode(404));
    let (id, rel) = match rest.split_once('/') {
        Some(parts) => parts,
        None => return not_found(),
    };
    let rel = percent_decode(rel);
    if rel.contains("..") {
        return not_found();
    }
    let (ext, file) = match extensions.lock() {
        Ok(registry) => (registry.get(id).cloned(), registry.resolve_file(id, &rel)),
        Err(_) => (None, None),
    };
    let Some(ext) = ext else { return not_found() };
    let headers = |resp: Response<std::io::Cursor<Vec<u8>>>, ctype: &str| {
        resp.with_header(Header::from_bytes(&b"content-type"[..], ctype.as_bytes()).unwrap())
            .with_header(Header::from_bytes(&b"x-content-type-options"[..], b"nosniff").unwrap())
            .with_header(Header::from_bytes(&b"cache-control"[..], b"no-cache").unwrap())
            .with_status_code(StatusCode(200))
    };
    if rel == "__background.html" {
        return match crate::extensions::background_html(&ext, origin) {
            Some(html) => headers(Response::from_string(html), "text/html; charset=utf-8"),
            None => not_found(),
        };
    }
    let Some(file) = file else { return not_found() };
    let Ok(data) = std::fs::read(&file) else { return not_found() };
    let name = file.to_string_lossy().to_string();
    let ctype = content_type(&name);
    if ctype.starts_with("text/html") {
        let html = crate::extensions::render_extension_page(&ext, origin, &String::from_utf8_lossy(&data));
        return headers(Response::from_string(html), ctype);
    }
    headers(Response::from_data(data), ctype)
}

fn json_response(status: u16, value: serde_json::Value) -> Response<std::io::Cursor<Vec<u8>>> {
    let body = serde_json::to_string(&value).unwrap_or_else(|_| "{}".to_string());
    Response::from_string(body)
        .with_header(Header::from_bytes(&b"content-type"[..], b"application/json; charset=utf-8").unwrap())
        .with_header(Header::from_bytes(&b"cache-control"[..], b"no-store").unwrap())
        .with_header(Header::from_bytes(&b"access-control-allow-origin"[..], b"*").unwrap())
        .with_header(Header::from_bytes(&b"access-control-allow-headers"[..], b"content-type, authorization").unwrap())
        .with_header(Header::from_bytes(&b"access-control-allow-methods"[..], b"GET, POST, PATCH, PUT, OPTIONS").unwrap())
        .with_status_code(StatusCode(status))
}

/// Start the server on 127.0.0.1, trying the base port upward.
pub fn start(
    engine: Arc<ReaderEngine>,
    extensions: SharedRegistry,
    rules_snapshot: serde_json::Value,
    version: String,
    accounts: Arc<Accounts>,
) -> Result<ServerHandle, String> {
    let mut port = BASE_PORT;
    let server = loop {
        match Server::http(format!("127.0.0.1:{port}")) {
            Ok(server) => break server,
            Err(_) if port < BASE_PORT + PORT_SPAN => {
                port += 1;
                continue;
            }
            Err(e) => return Err(format!("Could not start the Vespera server: {e}")),
        }
    };
    let origin = format!("http://127.0.0.1:{port}");
    eprintln!("  Vespera server running → {origin}");

    let engine = Arc::clone(&engine);
    let origin_thread = origin.clone();
    let rules_snapshot = Arc::new(rules_snapshot);
    let version = Arc::new(version);
    let accounts = Arc::clone(&accounts);
    // The server lives for the whole app session; the handle is detached so a
    // dropped ServerHandle never blocks shutdown.
    let _ = std::thread::spawn(move || {
        for request in server.incoming_requests() {
            let engine = Arc::clone(&engine);
            let extensions = Arc::clone(&extensions);
            let rules_snapshot = Arc::clone(&rules_snapshot);
            let version = Arc::clone(&version);
            let accounts = Arc::clone(&accounts);
            let origin_thread = origin_thread.clone();
            let work = move || {
            let mut request = request;
            let response = (|| -> Response<std::io::Cursor<Vec<u8>>> {
                let path = request.url().split('?').next().unwrap_or("/").to_string();
                // Accounts + sync speak GET/POST/PATCH/PUT; route them before
                // the GET-only static handlers below.
                if request.method() == &tiny_http::Method::Options {
                    return json_response(204, json!({}));
                }
                if path.starts_with("/api/auth/") || path.starts_with("/api/sync") {
                    if let Some(response) = accounts.handle(&mut request) {
                        return response;
                    }
                }
                let method = request.method().clone();
                if method != tiny_http::Method::Get {
                    return Response::from_string("Method not allowed.").with_status_code(StatusCode(405));
                }
                if let Some(rest) = path.strip_prefix("/ext-page/") {
                    return serve_extension_page(&extensions, &origin_thread, rest);
                }
                if let Some(rest) = path.strip_prefix("/ext/") {
                    return serve_extension_file(&extensions, rest);
                }
                if path == "/api/health" {
                    return json_response(200, json!({
                        "ok": true,
                        "app": "vespera",
                        "version": *version,
                    }));
                }
                if path == "/api/filters" {
                    return json_response(200, (*rules_snapshot).clone());
                }
                if path == "/api/reader" {
                    let target = request
                        .url()
                        .split("url=")
                        .nth(1)
                        .map(|s| s.split('&').next().unwrap_or("").to_string())
                        .unwrap_or_default();
                    let target = url::Url::parse(&format!("http://local{target}"))
                        .ok()
                        .and_then(|u| u.query_pairs().find(|(k, _)| k == "url").map(|(_, v)| v.to_string()))
                        .unwrap_or_default();
                    if target.is_empty() {
                        return json_response(400, json!({ "error": "missing_url", "message": "Reader View needs a page address." }));
                    }
                    let sec_gpc = "1".to_string();
                    let result = engine.fetch_remote(&target, &sec_gpc, "1");
                    return match result {
                        Ok(result) => {
                            let ctype = result
                                .headers
                                .get("content-type")
                                .and_then(|v| v.to_str().ok())
                                .unwrap_or("")
                                .to_lowercase();
                            if !ctype.contains("html") {
                                return json_response(415, json!({ "error": "not_html", "message": "Reader View needs an article page." }));
                            }
                            let (title, text, final_url) = engine.extract_article(&String::from_utf8_lossy(&result.body), &result.final_url);
                            json_response(200, json!({ "title": title, "text": text, "url": final_url }))
                        }
                        Err(err) => json_response(502, json!({ "error": "reader_failed", "message": err })),
                    };
                }
                serve_static(&path)
            })();
            let _ = request.respond(response);
            };
            if IN_FLIGHT.load(Ordering::Relaxed) >= MAX_WORKERS {
                // Back-pressure: serve inline instead of spawning without limit.
                work();
            } else {
                IN_FLIGHT.fetch_add(1, Ordering::Relaxed);
                std::thread::spawn(move || {
                    work();
                    IN_FLIGHT.fetch_sub(1, Ordering::Relaxed);
                });
            }
        }
    });

    Ok(ServerHandle { port, origin })
}

#[allow(dead_code)]
fn read_request_body(request: &mut tiny_http::Request) -> String {
    let mut body = String::new();
    let _ = request.as_reader().read_to_string(&mut body);
    body
}
