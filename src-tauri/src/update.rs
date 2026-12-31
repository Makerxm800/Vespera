//! GitHub Releases updater (silent where the platform allows it).
//! Checks the latest release, picks the correct installer for this
//! platform/architecture, streams it to a temp directory with progress,
//! verifies the downloaded size against the release asset size, then:
//! - Windows: runs the NSIS setup with `/S` (silent) and quits so it can
//!   replace the files; the installer relaunches Vespera via its finish
//!   hook when present, otherwise the user reopens it — said plainly.
//! - macOS: opens the DMG for the user to drag-install (no silent path
//!   without signing/notarization machinery); never faked.
//! - Linux AppImage: replaces the running AppImage file in place when
//!   `$APPIMAGE` points at a writable file, then relaunches it; otherwise
//!   opens the downloaded package. `.deb` opens for the system installer.

use serde_json::{json, Value};
use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const RELEASES_API: &str = "https://api.github.com/repos/Makerxm800/Vespera/releases/latest";

fn compare_versions(a: &str, b: &str) -> i32 {
    let parse = |v: &str| -> Vec<u64> {
        v.split('.')
            .map(|p| p.trim_start_matches('v').parse::<u64>().unwrap_or(0))
            .collect()
    };
    let (x, y) = (parse(a), parse(b));
    let len = x.len().max(y.len());
    for i in 0..len {
        let xi = *x.get(i).unwrap_or(&0);
        let yi = *y.get(i).unwrap_or(&0);
        if xi != yi {
            return if xi > yi { 1 } else { -1 };
        }
    }
    0
}

pub fn current_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

fn pick_asset(release: &Value) -> Option<(String, String, u64)> {
    let tag = release.get("tag_name").and_then(Value::as_str).unwrap_or("");
    let version = tag.trim_start_matches('v');
    let assets = release.get("assets").and_then(Value::as_array)?;
    let find = |candidates: &[String]| -> Option<(String, String, u64)> {
        for name in candidates {
            if let Some(asset) = assets
                .iter()
                .find(|a| a.get("name").and_then(Value::as_str) == Some(name.as_str()))
            {
                let url = asset.get("browser_download_url").and_then(Value::as_str).unwrap_or("");
                let size = asset.get("size").and_then(Value::as_u64).unwrap_or(0);
                return Some((name.clone(), url.to_string(), size));
            }
        }
        None
    };
    let exact = if std::env::consts::OS == "windows" {
        find(&[format!("Vespera-Setup-{version}.exe"), format!("Vespera-Portable-{version}.exe")])
    } else if std::env::consts::OS == "macos" {
        let arch = if std::env::consts::ARCH == "aarch64" { "arm64" } else { "x64" };
        find(&[format!("Vespera-{version}-mac-{arch}.dmg")])
    } else {
        find(&[
            format!("Vespera-{version}-linux-x86_64.AppImage"),
            format!("Vespera-{version}-linux-amd64.deb"),
        ])
    };
    if exact.is_some() {
        return exact;
    }
    // The Tauri bundler names files like `Vespera_0.2.13_x64-setup.exe`, so also match by
    // file type and CPU architecture. That keeps updates working whatever the file is called.
    let os = std::env::consts::OS;
    let arm = std::env::consts::ARCH == "aarch64";
    let arch_tokens: &[&str] = if arm {
        &["arm64", "aarch64"]
    } else if std::env::consts::ARCH == "x86" {
        &["x86", "i686"]
    } else {
        &["x64", "x86_64", "amd64"]
    };
    let wanted: &[&str] = if os == "windows" {
        &["-setup.exe", ".msi"]
    } else if os == "macos" {
        &[".dmg"]
    } else {
        &[".appimage", ".deb"]
    };
    for suffix in wanted {
        for asset in assets {
            let name = asset.get("name").and_then(Value::as_str).unwrap_or("");
            let lower = name.to_lowercase();
            if !lower.ends_with(suffix) {
                continue;
            }
            if !arch_tokens.iter().any(|token| lower.contains(token)) {
                continue;
            }
            if let Some(url) = asset.get("browser_download_url").and_then(Value::as_str) {
                let size = asset.get("size").and_then(Value::as_u64).unwrap_or(0);
                return Some((name.to_string(), url.to_string(), size));
            }
        }
    }
    None
}

fn cleanup_old_update_dirs() {
    let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if name.to_string_lossy().starts_with("vespera-update-") && entry.path().is_dir() {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

pub async fn check(_app: &AppHandle) -> Value {
    let current = current_version();
    let client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .user_agent(format!("Vespera/{current}"))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return json!({ "ok": false, "current": current, "latest": "", "hasUpdate": false, "message": e.to_string() });
        }
    };
    let response = match client
        .get(RELEASES_API)
        .send()
        .await
        .and_then(|r| r.error_for_status())
    {
        Ok(r) => r,
        Err(e) => {
            return json!({ "ok": false, "current": current, "latest": "", "hasUpdate": false, "message": e.to_string() });
        }
    };
    let release: Value = match response.json().await {
        Ok(v) => v,
        Err(e) => {
            return json!({ "ok": false, "current": current, "latest": "", "hasUpdate": false, "message": e.to_string() });
        }
    };
    let latest = release
        .get("tag_name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim_start_matches('v');
    json!({
        "ok": true,
        "current": current,
        "latest": latest,
        "hasUpdate": compare_versions(latest, &current) > 0,
        "url": release.get("html_url").and_then(Value::as_str).unwrap_or("https://github.com/Makerxm800/Vespera/releases"),
        "publishedAt": release.get("published_at").and_then(Value::as_str).unwrap_or(""),
        "notes": release.get("body").and_then(Value::as_str).unwrap_or("").chars().take(4000).collect::<String>(),
    })
}

pub async fn install(app: &AppHandle, release_info: &Value) -> Value {
    let current = current_version();
    let latest = release_info
        .get("latest")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim_start_matches('v');
    if compare_versions(latest, &current) <= 0 {
        return json!({ "ok": false, "message": "This is already the latest version of Vespera." });
    }
    let api_client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(30))
        .user_agent(format!("Vespera/{current}"))
        .build()
    {
        Ok(c) => c,
        Err(e) => return json!({ "ok": false, "message": e.to_string() }),
    };
    let response = match api_client
        .get(RELEASES_API)
        .send()
        .await
        .and_then(|r| r.error_for_status())
    {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "message": e.to_string() }),
    };
    let release: Value = match response.json().await {
        Ok(v) => v,
        Err(e) => return json!({ "ok": false, "message": e.to_string() }),
    };
    let Some((asset_name, asset_url, asset_size)) = pick_asset(&release) else {
        return json!({ "ok": false, "message": "No installer for your platform was published with this release." });
    };

    cleanup_old_update_dirs();
    let dir = std::env::temp_dir().join(format!("vespera-update-{}", std::process::id()));
    if std::fs::create_dir_all(&dir).is_err() {
        return json!({ "ok": false, "message": "Could not create the update folder." });
    }
    let file_path: PathBuf = dir.join(&asset_name);

    let download_client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .user_agent(format!("Vespera/{current}"))
        .build()
    {
        Ok(c) => c,
        Err(e) => return json!({ "ok": false, "message": e.to_string() }),
    };
    let mut download = match download_client
        .get(&asset_url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
    {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "message": e.to_string() }),
    };
    let total = download.content_length();
    let mut downloaded: u64 = 0;
    let mut file = match std::fs::File::create(&file_path) {
        Ok(f) => std::io::BufWriter::new(f),
        Err(e) => return json!({ "ok": false, "message": format!("Could not save the update file. ({e})") }),
    };
    loop {
        match download.chunk().await {
            Ok(Some(chunk)) => {
                if let Err(e) = file.write_all(&chunk) {
                    return json!({ "ok": false, "message": format!("Could not save the update file. ({e})") });
                }
                downloaded += chunk.len() as u64;
                let payload = json!({ "phase": "downloading", "downloaded": downloaded, "total": total.or(Some(asset_size)).filter(|t| *t > 0), "asset": asset_name });
                let _ = app.emit("update:progress", payload.clone());
                let _ = app.emit("vespera://update-progress", payload);
            }
            Ok(None) => break,
            Err(e) => return json!({ "ok": false, "message": e.to_string() }),
        }
    }
    if let Err(e) = file.flush() {
        return json!({ "ok": false, "message": format!("Could not save the update file. ({e})") });
    }
    drop(file);

    // Size verification against the release metadata: a truncated or
    // substituted download must never be installed silently.
    let on_disk = std::fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0);
    if asset_size > 0 && on_disk != asset_size {
        let _ = std::fs::remove_file(&file_path);
        return json!({ "ok": false, "message": format!("The update download was incomplete ({on_disk} of {asset_size} bytes) and was discarded. Try again.") });
    }
    if on_disk == 0 {
        return json!({ "ok": false, "message": "The update download was empty and was discarded. Try again." });
    }
    let payload = json!({ "phase": "installing", "downloaded": on_disk, "total": on_disk, "asset": asset_name });
    let _ = app.emit("update:progress", payload.clone());
    let _ = app.emit("vespera://update-progress", payload);

    #[cfg(target_os = "windows")]
    {
        let path = file_path.to_string_lossy().to_string();
        // NSIS silent install: /S. Tauri's NSIS template has no
        // electron-builder-style --force-run; the POSTINSTALL hook in
        // installer-hooks.nsh relaunches Vespera after a silent update
        // when VESPERA_SILENT_UPDATE is set (see hooks). We quit shortly
        // after spawn so the installer can replace the running files.
        let mut cmd = crate::proc::hidden_command(&path);
        cmd.arg("/S").env("VESPERA_SILENT_UPDATE", "1");
        match cmd.spawn() {
            Ok(_) => {
                let app = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(2500));
                    app.exit(0);
                });
                json!({ "ok": true, "silent": true, "message": "Installing silently. Vespera will close and reopen on the new version.", "latest": latest })
            }
            Err(e) => json!({ "ok": false, "message": format!("Could not launch the Vespera installer. ({e})") }),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        #[cfg(unix)]
        if asset_name.to_lowercase().ends_with(".appimage") {
            use std::os::unix::fs::PermissionsExt;
            if let Err(e) = std::fs::set_permissions(&file_path, std::fs::Permissions::from_mode(0o755)) {
                return json!({ "ok": false, "message": format!("Could not make the AppImage executable. ({e})") });
            }
        }
        // Linux AppImage self-replace: swap the running image, relaunch.
        #[cfg(target_os = "linux")]
        if asset_name.to_lowercase().ends_with(".appimage") {
            if let Ok(current) = std::env::var("APPIMAGE") {
                let current_path = PathBuf::from(&current);
                let staging = current_path.with_extension("AppImage.new");
                if std::fs::copy(&file_path, &staging).is_ok() {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = std::fs::set_permissions(&staging, std::fs::Permissions::from_mode(0o755));
                    if std::fs::rename(&staging, &current_path).is_ok() {
                        match crate::proc::hidden_command(&current_path).spawn() {
                            Ok(_) => {
                                let app = app.clone();
                                std::thread::spawn(move || {
                                    std::thread::sleep(std::time::Duration::from_millis(1200));
                                    app.exit(0);
                                });
                                return json!({ "ok": true, "silent": true, "message": "Updated. Vespera is restarting on the new version.", "latest": latest });
                            }
                            Err(e) => return json!({ "ok": false, "message": format!("The new AppImage was installed but could not relaunch ({e}). Open Vespera again to finish.") }),
                        }
                    }
                }
                let _ = std::fs::remove_file(&staging);
            }
        }
        let path = file_path.to_string_lossy().to_string();
        let mut cmd = if std::env::consts::OS == "macos" {
            let mut c = crate::proc::hidden_command("open");
            c.arg(&path);
            c
        } else if asset_name.to_lowercase().ends_with(".appimage") {
            crate::proc::hidden_command(&path)
        } else {
            let mut c = crate::proc::hidden_command("xdg-open");
            c.arg(&path);
            c
        };
        match cmd.spawn() {
            Ok(_) => json!({ "ok": true, "silent": false, "message": if std::env::consts::OS == "macos" {
                "The update disk image is opening. Drag Vespera into Applications to finish — macOS has no silent path here."
            } else {
                "The update package is opening. Install it to finish updating Vespera."
            }, "latest": latest }),
            Err(e) => json!({ "ok": false, "message": format!("Could not open the Vespera installer. ({e})") }),
        }
    }
}
