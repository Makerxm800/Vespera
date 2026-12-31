//! Download manager — streams HTTP(S) files to the downloads folder and
//! emits `download:started` / `download:updated` / `download:done` events.
//!
//! Pause/cancel are real: the worker checks the record status between
//! chunks. Pause keeps the partial file and resume continues it with a
//! Range request when the server allows (otherwise it restarts cleanly).
//! Cancel removes the partial file. Private-window downloads are never
//! written to the on-disk records file.

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[derive(Clone)]
pub struct DownloadRecord {
    pub id: String,
    pub name: String,
    pub url: String,
    pub path: String,
    pub size: u64,
    pub received: u64,
    pub status: String,
    pub at: u64,
    pub can_resume: bool,
    pub is_private: bool,
    pub error: String,
}

impl DownloadRecord {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "url": self.url,
            "path": self.path,
            "size": self.size,
            "received": self.received,
            "status": self.status,
            "at": self.at,
            "canResume": self.can_resume,
            "error": self.error,
        })
    }
}

pub struct DownloadManager {
    pub records: Vec<DownloadRecord>,
    records_path: PathBuf,
    downloads_dir: PathBuf,
    emitter: AppHandle,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn random_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("dl-{nanos:x}-{:x}", std::process::id())
}

fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || (c as u32) < 0x20 {
                '_'
            } else {
                c
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_end_matches('.').to_string();
    // Windows reserved device names cannot be file names.
    let stem = cleaned.split('.').next().unwrap_or("").to_ascii_uppercase();
    let cleaned = if cleaned.is_empty() || matches!(cleaned.as_str(), "." | "..") {
        "download".to_string()
    } else if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL"
        | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
        | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9") {
        format!("{cleaned}_")
    } else {
        cleaned
    };
    cleaned.chars().take(150).collect()
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&text[i + 1..i + 3], 16) {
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

fn safe_filename(url: &str) -> String {
    let name = url::Url::parse(url)
        .ok()
        .map(|u| percent_decode(u.path().rsplit('/').next().unwrap_or("download")))
        .unwrap_or_else(|| "download".to_string());
    sanitize_filename(&name)
}

pub fn suggested_filename(url: &str, requested: Option<&str>) -> String {
    requested
        .filter(|name| !name.trim().is_empty())
        .map(sanitize_filename)
        .unwrap_or_else(|| safe_filename(url))
}

/// Filename from a Content-Disposition header, if the server sent one.
fn disposition_filename(header: &str) -> Option<String> {
    for part in header.split(';').skip(1) {
        let part = part.trim();
        if let Some(rest) = part.strip_prefix("filename*=") {
            // RFC 5987: charset'lang'percent-encoded
            let encoded = rest.rsplit('\'').next().unwrap_or(rest).trim_matches('"');
            let name = sanitize_filename(&percent_decode(encoded));
            if name != "download" { return Some(name); }
        } else if let Some(rest) = part.strip_prefix("filename=") {
            let name = sanitize_filename(rest.trim().trim_matches('"'));
            if name != "download" { return Some(name); }
        }
    }
    None
}

/// `name (1).ext`, `name (2).ext`, … instead of silently overwriting.
fn unique_path(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let parent = path.parent().map(Path::to_path_buf).unwrap_or_default();
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("download");
    let ext = path.extension().and_then(|s| s.to_str());
    for n in 1..1000 {
        let candidate = match ext {
            Some(ext) => parent.join(format!("{stem} ({n}).{ext}")),
            None => parent.join(format!("{stem} ({n})")),
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    path.to_path_buf()
}

enum Outcome {
    Completed { received: u64, size: u64 },
    Paused { received: u64, size: u64 },
    Cancelled,
    Failed(String),
}

impl DownloadManager {
    pub fn new(
        data_dir: &Path,
        downloads_dir: &Path,
        emitter: AppHandle,
    ) -> Arc<Mutex<Self>> {
        let records_path = data_dir.join("downloads.json");
        let records = match fs::read_to_string(&records_path) {
            Ok(raw) => serde_json::from_str::<Vec<Value>>(&raw)
                .unwrap_or_default()
                .into_iter()
                .map(|v| DownloadRecord {
                    id: v.get("id").and_then(Value::as_str).unwrap_or_default().to_string(),
                    name: v.get("name").and_then(Value::as_str).unwrap_or_default().to_string(),
                    url: v.get("url").and_then(Value::as_str).unwrap_or_default().to_string(),
                    path: v.get("path").and_then(Value::as_str).unwrap_or_default().to_string(),
                    size: v.get("size").and_then(Value::as_u64).unwrap_or(0),
                    received: v.get("received").and_then(Value::as_u64).unwrap_or(0),
                    // Old in-flight records are interrupts after a restart;
                    // their partial file can still be resumed.
                    status: match v.get("status").and_then(Value::as_str).unwrap_or("") {
                        "progressing" | "paused" => "interrupted".to_string(),
                        other => other.to_string(),
                    },
                    at: v.get("at").and_then(Value::as_u64).unwrap_or(0),
                    can_resume: true,
                    is_private: false,
                    error: String::new(),
                })
                .filter(|r| !r.id.is_empty())
                .collect(),
            Err(_) => Vec::new(),
        };
        Arc::new(Mutex::new(DownloadManager {
            records,
            records_path,
            downloads_dir: downloads_dir.to_path_buf(),
            emitter,
        }))
    }

    fn persist(&self) {
        if let Some(parent) = self.records_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        // Private downloads never touch disk.
        let values: Vec<Value> = self.records.iter()
            .filter(|r| !r.is_private)
            .map(|r| r.to_json())
            .collect();
        let _ = fs::write(&self.records_path, serde_json::to_string(&values).unwrap_or_default());
    }

    pub fn list(&self, is_private: bool) -> Vec<Value> {
        self.records
            .iter()
            .filter(|r| r.is_private == is_private)
            .map(|r| r.to_json())
            .collect()
    }

    pub fn start(&mut self, url: &str, is_private: bool, selected_path: Option<PathBuf>) -> Result<Value, String> {
        self.start_inner(url, is_private, selected_path, None, 0)
    }

    fn start_inner(
        &mut self,
        url: &str,
        is_private: bool,
        selected_path: Option<PathBuf>,
        reuse_id: Option<String>,
        resume_from: u64,
    ) -> Result<Value, String> {
        let parsed = url::Url::parse(url)
            .map_err(|_| "Only HTTP and HTTPS files can be downloaded.".to_string())?;
        if parsed.scheme() != "http" && parsed.scheme() != "https" {
            return Err("Only HTTP and HTTPS files can be downloaded.".to_string());
        }
        // Same file already downloading: don't start a second copy.
        if reuse_id.is_none() {
            if let Some(existing) = self.records.iter().find(|r| {
                r.is_private == is_private && r.status == "progressing" && r.url == url
            }) {
                return Ok(json!({ "ok": true, "id": existing.id, "duplicate": true }));
            }
        }
        let default_name = safe_filename(url);
        let user_chose_path = selected_path.is_some();
        let target_path = match selected_path {
            // A path the user picked in the save dialog is used as-is
            // (the dialog already confirmed any overwrite), except when
            // resuming into the partial file at that path.
            Some(path) => path,
            None => unique_path(&self.downloads_dir.join(&default_name)),
        };
        let name = target_path.file_name().and_then(|value| value.to_str())
            .filter(|value| !value.is_empty())
            .unwrap_or(&default_name)
            .to_string();
        if let Some(parent) = target_path.parent() { let _ = fs::create_dir_all(parent); }

        let record_id = reuse_id.unwrap_or_else(random_id);
        if let Some(entry) = self.records.iter_mut().find(|r| r.id == record_id) {
            entry.name = name.clone();
            entry.path = target_path.to_string_lossy().to_string();
            entry.status = "progressing".to_string();
            entry.error = String::new();
            entry.can_resume = true;
            if resume_from == 0 { entry.received = 0; }
        } else {
            self.records.insert(0, DownloadRecord {
                id: record_id.clone(),
                name: name.clone(),
                url: url.to_string(),
                path: target_path.to_string_lossy().to_string(),
                size: 0,
                received: 0,
                status: "progressing".to_string(),
                at: now_ms(),
                can_resume: true,
                is_private,
                error: String::new(),
            });
            self.records.truncate(100);
        }
        self.persist();
        if let Some(entry) = self.records.iter().find(|r| r.id == record_id) {
            let _ = self.emitter.emit("download:started", entry.to_json());
        }

        // No total timeout: large files may legitimately take minutes.
        // A stalled connection still fails on connect instead of hanging.
        let client = reqwest::blocking::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::limited(8))
            .build()
            .map_err(|e| format!("Download client failed: {e}"))?;
        let emitter = self.emitter.clone();
        let records_path = self.records_path.clone();
        let record_url = url.to_string();
        let downloads_dir = self.downloads_dir.clone();
        let record_id = record_id.clone();
        let result_id = record_id.clone();

        std::thread::spawn(move || {
            let manager = {
                let guard = managers().lock().unwrap();
                guard.get(&records_path.to_string_lossy().to_string()).cloned()
            };
            let status_of = |manager: &Option<Arc<Mutex<DownloadManager>>>| -> String {
                manager.as_ref()
                    .and_then(|m| m.lock().ok())
                    .and_then(|g| g.records.iter().find(|r| r.id == record_id).map(|r| r.status.clone()))
                    .unwrap_or_else(|| "progressing".to_string())
            };
            let mut target_path = target_path;
            let outcome = (|| -> Outcome {
                let mut request = client.get(&record_url);
                if resume_from > 0 {
                    request = request.header(reqwest::header::RANGE, format!("bytes={resume_from}-"));
                }
                let mut resp = match request.send() {
                    Ok(resp) => resp,
                    Err(e) => return Outcome::Failed(format!("The file could not be downloaded. ({e})")),
                };
                if !resp.status().is_success() {
                    return Outcome::Failed(format!("The server returned {} for this file.", resp.status()));
                }
                let resumed = resume_from > 0 && resp.status() == reqwest::StatusCode::PARTIAL_CONTENT;
                let mut received: u64 = if resumed { resume_from } else { 0 };
                let total = resp.content_length().map(|len| if resumed { resume_from + len } else { len }).unwrap_or(0);

                // Server-provided filename wins when the user did not pick
                // a path and the URL name is generic.
                if !user_chose_path && resume_from == 0 {
                    if let Some(cd) = resp.headers().get(reqwest::header::CONTENT_DISPOSITION)
                        .and_then(|v| v.to_str().ok())
                        .and_then(disposition_filename)
                    {
                        let candidate = unique_path(&downloads_dir.join(&cd));
                        if candidate != target_path {
                            target_path = candidate;
                            if let Some(m) = &manager {
                                if let Ok(mut guard) = m.lock() {
                                    if let Some(entry) = guard.records.iter_mut().find(|r| r.id == record_id) {
                                        entry.name = cd;
                                        entry.path = target_path.to_string_lossy().to_string();
                                    }
                                    guard.persist();
                                }
                            }
                        }
                    }
                }

                let mut file = match if resumed {
                    fs::OpenOptions::new().append(true).open(&target_path)
                } else {
                    fs::File::create(&target_path)
                } {
                    Ok(file) => file,
                    Err(e) => return Outcome::Failed(format!("Could not write the file. ({e})")),
                };
                use std::io::{Read, Write};
                let mut last_emit = now_ms();
                let mut buffer = [0u8; 64 * 1024];
                loop {
                    match status_of(&manager).as_str() {
                        "paused" => {
                            let _ = file.flush();
                            return Outcome::Paused { received, size: total };
                        }
                        "cancelled" => {
                            drop(file);
                            let _ = fs::remove_file(&target_path);
                            return Outcome::Cancelled;
                        }
                        _ => {}
                    }
                    let count = match resp.read(&mut buffer) {
                        Ok(count) => count,
                        Err(e) => return Outcome::Failed(format!("Download interrupted. ({e})")),
                    };
                    if count == 0 {
                        break;
                    }
                    if let Err(e) = file.write_all(&buffer[..count]) {
                        return Outcome::Failed(format!("Could not write the file. ({e})"));
                    }
                    received += count as u64;
                    if now_ms() - last_emit > 400 {
                        last_emit = now_ms();
                        if let Some(m) = &manager {
                            if let Ok(mut guard) = m.lock() {
                                if let Some(entry) = guard.records.iter_mut().find(|r| r.id == record_id) {
                                    entry.received = received;
                                    if total > 0 { entry.size = total; }
                                    let snapshot = entry.to_json();
                                    drop(guard);
                                    let _ = emitter.emit("download:updated", snapshot);
                                }
                            }
                        }
                    }
                }
                let _ = file.flush();
                Outcome::Completed { received, size: if total > 0 { total } else { received } }
            })();

            let Some(manager) = manager else { return };
            let snapshot = {
                let mut guard = manager.lock().unwrap();
                let Some(entry) = guard.records.iter_mut().find(|r| r.id == record_id) else { return };
                match outcome {
                    Outcome::Completed { received, size } => {
                        entry.received = received;
                        entry.size = size;
                        entry.path = target_path.to_string_lossy().to_string();
                        entry.status = "completed".to_string();
                        entry.can_resume = false;
                        entry.error = String::new();
                    }
                    Outcome::Paused { received, size } => {
                        entry.received = received;
                        if size > 0 { entry.size = size; }
                        entry.status = "paused".to_string();
                        entry.can_resume = true;
                    }
                    Outcome::Cancelled => {
                        entry.status = "cancelled".to_string();
                        entry.can_resume = false;
                    }
                    Outcome::Failed(err) => {
                        // Keep whatever partial bytes landed so Retry can resume.
                        entry.received = fs::metadata(&target_path).map(|m| m.len()).unwrap_or(entry.received);
                        entry.status = "interrupted".to_string();
                        entry.can_resume = true;
                        entry.error = err;
                    }
                }
                let snapshot = entry.to_json();
                guard.persist();
                snapshot
            };
            let _ = emitter.emit("download:done", snapshot);
        });

        Ok(json!({ "ok": true, "id": result_id }))
    }

    pub fn action(&mut self, action: &str, id: &str, is_private: bool) -> Result<Value, String> {
        let record = self
            .records
            .iter()
            .find(|r| r.id == id && r.is_private == is_private)
            .cloned()
            .ok_or_else(|| "This download is no longer in the list.".to_string())?;

        match action {
            "open" | "show" => {
                if record.status != "completed" || record.path.is_empty() || !Path::new(&record.path).exists() {
                    return Err("The file has been moved, deleted, or is not finished.".to_string());
                }
                let target = record.path.clone();
                let result = if action == "show" {
                    // Reveal in the file manager, selected — not "open it".
                    match std::env::consts::OS {
                        "windows" => crate::proc::hidden_command("explorer")
                            .arg(format!("/select,{target}")).spawn(),
                        "macos" => crate::proc::hidden_command("open").arg("-R").arg(&target).spawn(),
                        _ => {
                            let parent = Path::new(&target).parent()
                                .map(|p| p.to_string_lossy().to_string())
                                .unwrap_or_else(|| target.clone());
                            crate::proc::hidden_command("xdg-open").arg(parent).spawn()
                        }
                    }
                } else {
                    let opener = match std::env::consts::OS {
                        "windows" => "explorer",
                        "macos" => "open",
                        _ => "xdg-open",
                    };
                    crate::proc::hidden_command(opener).arg(&target).spawn()
                };
                result.map_err(|e| format!("Could not open the file. ({e})"))?;
                Ok(json!({ "ok": true }))
            }
            "pause" => {
                if record.status != "progressing" {
                    return Err("This download is not running.".to_string());
                }
                if let Some(entry) = self.records.iter_mut().find(|r| r.id == id) {
                    entry.status = "paused".to_string();
                    entry.can_resume = true;
                }
                self.persist();
                Ok(json!({ "ok": true }))
            }
            "cancel" => {
                let was_running = record.status == "progressing";
                if let Some(entry) = self.records.iter_mut().find(|r| r.id == id) {
                    entry.status = "cancelled".to_string();
                    entry.can_resume = false;
                }
                self.persist();
                if !was_running {
                    // No worker will clean up: remove the partial file now.
                    if !record.path.is_empty() {
                        let _ = fs::remove_file(&record.path);
                    }
                    if let Some(entry) = self.records.iter().find(|r| r.id == id) {
                        let _ = self.emitter.emit("download:done", entry.to_json());
                    }
                }
                Ok(json!({ "ok": true }))
            }
            "resume" | "retry" => {
                if !matches!(record.status.as_str(), "paused" | "interrupted" | "cancelled") {
                    return Err("This download cannot be resumed. Please retry it.".to_string());
                }
                if record.url.is_empty() {
                    return Err("This download cannot be resumed. Please retry it.".to_string());
                }
                let partial = if record.path.is_empty() {
                    0
                } else {
                    fs::metadata(&record.path).map(|m| m.len()).unwrap_or(0)
                };
                let selected = if record.path.is_empty() { None } else { Some(PathBuf::from(&record.path)) };
                self.start_inner(&record.url, record.is_private, selected, Some(record.id.clone()), partial)
            }
            "remove" => {
                if matches!(record.status.as_str(), "progressing" | "paused") {
                    return Err("Cancel the download before removing it.".to_string());
                }
                self.records.retain(|r| r.id != id);
                self.persist();
                Ok(json!({ "ok": true }))
            }
            _ => Err("Unknown download action.".to_string()),
        }
    }

    /// Clear finished entries; running/paused downloads keep going.
    pub fn clear(&mut self, is_private: bool) {
        self.records.retain(|r| {
            r.is_private != is_private || matches!(r.status.as_str(), "progressing" | "paused")
        });
        self.persist();
    }

    pub fn folder(&self) -> PathBuf {
        self.downloads_dir.clone()
    }

    pub fn set_folder(&mut self, path: PathBuf) {
        self.downloads_dir = path;
    }
}

/// Every live DownloadManager keyed by its records path, so background
/// download threads can find the manager that owns a record.
static MANAGERS: OnceLock<Mutex<std::collections::HashMap<String, Arc<Mutex<DownloadManager>>>>> = OnceLock::new();

fn managers() -> &'static Mutex<std::collections::HashMap<String, Arc<Mutex<DownloadManager>>>> {
    MANAGERS.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

pub fn register_manager(manager: Arc<Mutex<DownloadManager>>) {
    let key = manager
        .lock()
        .map(|m| m.records_path.to_string_lossy().to_string())
        .unwrap_or_default();
    if let Ok(mut guard) = managers().lock() {
        guard.insert(key, manager);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disposition_filename_parses_both_forms() {
        assert_eq!(disposition_filename("attachment; filename=\"report final.pdf\"").as_deref(), Some("report final.pdf"));
        assert_eq!(disposition_filename("attachment; filename*=UTF-8''caf%C3%A9.txt").as_deref(), Some("café.txt"));
        assert_eq!(disposition_filename("attachment"), None);
    }

    #[test]
    fn sanitize_blocks_reserved_and_traversal_names() {
        assert_eq!(sanitize_filename("../../etc/passwd"), ".._.._etc_passwd");
        assert_eq!(sanitize_filename("CON.txt"), "CON.txt_");
        assert_eq!(sanitize_filename(""), "download");
        assert_eq!(safe_filename("https://example.com/a/my%20file.zip?x=1"), "my file.zip");
    }

    #[test]
    fn unique_path_numbers_duplicates() {
        let dir = std::env::temp_dir().join(format!("vespera-dl-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let first = dir.join("file.txt");
        fs::write(&first, b"x").unwrap();
        assert_eq!(unique_path(&first), dir.join("file (1).txt"));
        assert_eq!(unique_path(&dir.join("new.txt")), dir.join("new.txt"));
        let _ = fs::remove_dir_all(&dir);
    }
}
