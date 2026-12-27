//! GitHub Releases updater.
//! Checks the latest release, picks the installer for the current platform,
//! streams it to a temp directory, and launches it (quitting afterwards on
//! Windows so the installer can replace the files).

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

fn pick_asset_for(release: &Value, os: &str, arch: &str) -> Option<(String, String)> {
    let tag = release
        .get("tag_name")
        .and_then(Value::as_str)
        .unwrap_or("");
    let version = tag.trim_start_matches('v');
    let assets = release.get("assets").and_then(Value::as_array)?;
    let find = |candidates: &[String]| -> Option<(String, String)> {
        for name in candidates {
            if let Some(asset) = assets
                .iter()
                .find(|a| a.get("name").and_then(Value::as_str) == Some(name.as_str()))
            {
                let url = asset
                    .get("browser_download_url")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                return Some((name.clone(), url.to_string()));
            }
        }
        None
    };
    let exact = if os == "windows" {
        None
    } else if os == "macos" {
        let arch = if arch == "aarch64" { "arm64" } else { "x64" };
        find(&[
            format!("Vespera-{version}-mac-{arch}.dmg"),
            format!("Vespera-{version}-mac-universal.dmg"),
        ])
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
    let wanted: &[&str] = if os == "windows" {
        &["-setup.exe"]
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
            let matches_arch = if os == "windows" && arch == "x86" {
                lower.contains("_x86-") || lower.contains("-x86-")
            } else if os == "windows" {
                matches!(arch, "x86_64" | "x86" | "amd64")
                    && (lower.contains("_x64-")
                        || lower.contains("x86_64")
                        || lower.contains("amd64"))
            } else if arch == "aarch64" {
                lower.contains("arm64") || lower.contains("aarch64") || lower.contains("universal")
            } else {
                lower.contains("x64")
                    || lower.contains("x86_64")
                    || lower.contains("amd64")
                    || lower.contains("universal")
            };
            if !matches_arch {
                continue;
            }
            if let Some(url) = asset.get("browser_download_url").and_then(Value::as_str) {
                return Some((name.to_string(), url.to_string()));
            }
        }
    }
    None
}

fn pick_asset(release: &Value) -> Option<(String, String)> {
    pick_asset_for(release, std::env::consts::OS, std::env::consts::ARCH)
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
    let has_update = compare_versions(latest, &current) > 0;
    json!({
        "ok": true,
        "current": current,
        "latest": latest,
        "hasUpdate": has_update,
        "assetAvailable": !has_update || pick_asset(&release).is_some(),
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
    let Some((asset_name, asset_url)) = pick_asset(&release) else {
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
        Err(e) => {
            return json!({ "ok": false, "message": format!("Could not save the update file. ({e})") })
        }
    };
    loop {
        match download.chunk().await {
            Ok(Some(chunk)) => {
                if let Err(e) = file.write_all(&chunk) {
                    return json!({ "ok": false, "message": format!("Could not save the update file. ({e})") });
                }
                downloaded += chunk.len() as u64;
                let _ = app.emit(
                    "vespera://update-progress",
                    json!({ "downloaded": downloaded, "total": total }),
                );
            }
            Ok(None) => break,
            Err(e) => return json!({ "ok": false, "message": e.to_string() }),
        }
    }
    if let Err(e) = file.flush() {
        return json!({ "ok": false, "message": format!("Could not save the update file. ({e})") });
    }
    drop(file);

    #[cfg(target_os = "windows")]
    {
        let path = file_path.to_string_lossy().to_string();
        return match std::process::Command::new(&path).arg("/S").spawn() {
            Ok(_) => {
                // Let the silent installer take over the files, then leave the app.
                let app = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(2500));
                    app.exit(0);
                });
                json!({ "ok": true, "message": "Vespera will close while the new build is installed.", "latest": latest })
            }
            Err(e) => {
                json!({ "ok": false, "message": format!("Could not launch the Vespera installer. ({e})") })
            }
        };
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        #[cfg(unix)]
        if asset_name.to_lowercase().ends_with(".appimage") {
            use std::os::unix::fs::PermissionsExt;
            if let Err(e) =
                std::fs::set_permissions(&file_path, std::fs::Permissions::from_mode(0o755))
            {
                return json!({ "ok": false, "message": format!("Could not make the AppImage executable. ({e})") });
            }
        }

        let path = file_path.to_string_lossy().to_string();
        let mut cmd = if std::env::consts::OS == "macos" {
            let mut c = std::process::Command::new("open");
            c.arg(&path);
            c
        } else if asset_name.to_lowercase().ends_with(".appimage") {
            std::process::Command::new(&path)
        } else {
            let mut c = std::process::Command::new("xdg-open");
            c.arg(&path);
            c
        };
        return match cmd.spawn() {
            Ok(_) => {
                json!({ "ok": true, "message": "The Vespera installer is opening. Install it to update Vespera.", "latest": latest })
            }
            Err(e) => {
                json!({ "ok": false, "message": format!("Could not open the Vespera installer. ({e})") })
            }
        };
    }
}

#[cfg(test)]
mod tests {
    use super::pick_asset_for;
    use serde_json::json;

    #[test]
    fn windows_update_asset_matches_the_running_architecture() {
        let release = json!({
            "tag_name": "v1.4.0",
            "assets": [
                { "name": "Vespera_1.4.0_x64-setup.exe", "browser_download_url": "https://example.test/x64.exe" },
                { "name": "Vespera_1.4.0_x86-setup.exe", "browser_download_url": "https://example.test/x86.exe" }
            ]
        });

        assert_eq!(
            pick_asset_for(&release, "windows", "x86").map(|asset| asset.0),
            Some("Vespera_1.4.0_x86-setup.exe".to_string())
        );
        assert_eq!(
            pick_asset_for(&release, "windows", "x86_64").map(|asset| asset.0),
            Some("Vespera_1.4.0_x64-setup.exe".to_string())
        );
    }

    #[test]
    fn windows_update_does_not_treat_portable_or_other_architectures_as_installers() {
        let release = json!({
            "tag_name": "v1.4.0",
            "assets": [
                { "name": "Vespera_1.4.0_x64-setup.exe", "browser_download_url": "https://example.test/x64.exe" },
                { "name": "Vespera_1.4.0_x86-portable.exe", "browser_download_url": "https://example.test/portable.exe" }
            ]
        });

        assert!(pick_asset_for(&release, "windows", "x86").is_none());
    }
}
