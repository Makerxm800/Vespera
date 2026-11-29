//! Accounts + sync API — Rust port of the Node reference implementation
//! (`server/lib/auth.js`, `server/lib/db.js`, `server/routes/auth.js`,
//! `server/routes/sync.js`).
//!
//! Local-first: users and their synced collections live in a JSON file in the
//! app data directory, passwords are scrypt-hashed, and sessions are
//! HMAC-SHA256-signed stateless tokens. Nothing ever leaves the machine.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tiny_http::{Response, StatusCode};

type HmacSha256 = Hmac<Sha256>;

const TOKEN_TTL_MS: u64 = 1000 * 60 * 60 * 24 * 30; // 30 days
const SYNC_PARTS: [&str; 4] = ["bookmarks", "settings", "history", "preferences"];
const MAX_BODY: u64 = 5 * 1024 * 1024;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn random_bytes(len: usize) -> Vec<u8> {
    let mut buf = vec![0u8; len];
    if getrandom::getrandom(&mut buf).is_err() {
        // Extremely unlikely; fall back to the clock so the caller still gets
        // unique-enough bytes instead of panicking.
        let nanos = now_ms();
        for (i, b) in buf.iter_mut().enumerate() {
            *b = ((nanos >> (i % 8 * 8)) as u8).wrapping_add(i as u8);
        }
    }
    buf
}

fn default_db() -> Value {
    json!({
        "users": [],
        "collections": {},
        "revokedTokens": {},
        "meta": { "version": 1 }
    })
}

fn sanitize_display_name(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(40)
        .collect();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

/// Public-safe user shape (mirrors Node's `publicUser` — never leaks
/// hash/salt/tokenVersion).
fn public_user(u: &Value) -> Value {
    json!({
        "id": u.get("id").cloned().unwrap_or(Value::Null),
        "email": u.get("email").cloned().unwrap_or(Value::Null),
        "displayName": u.get("displayName").cloned().unwrap_or(Value::Null),
        "avatarHue": u.get("avatarHue").cloned().unwrap_or(Value::Null),
        "isAdmin": u.get("isAdmin").and_then(Value::as_bool).unwrap_or(false),
        "createdAt": u.get("createdAt").cloned().unwrap_or(Value::Null),
    })
}

fn js(status: u16, value: Value) -> Response<std::io::Cursor<Vec<u8>>> {
    let body = serde_json::to_string(&value).unwrap_or_else(|_| "{}".to_string());
    Response::from_string(body)
        .with_header(
            tiny_http::Header::from_bytes(&b"content-type"[..], b"application/json; charset=utf-8")
                .unwrap(),
        )
        .with_header(tiny_http::Header::from_bytes(&b"cache-control"[..], b"no-store").unwrap())
        .with_status_code(StatusCode(status))
}

/// scrypt password hashing — mirrors Node's
/// `crypto.scryptSync(password, saltHex, 64, { N: 16384, r: 8, p: 1 })`.
/// Node passes the hex salt as a *string*, so scrypt hashes over its ASCII
/// bytes; we do the same to keep hashes interchangeable.
fn hash_password(password: &str, salt_hex: &str) -> Result<String, String> {
    let params = scrypt::Params::default();
    let mut out = [0u8; 64]; // 64-byte output, matching Node's keylen 64
    scrypt::scrypt(password.as_bytes(), salt_hex.as_bytes(), &params, &mut out)
        .map_err(|e| format!("Could not hash the password. ({e})"))?;
    Ok(hex_encode(&out))
}

fn verify_password(password: &str, salt_hex: &str, expected_hex: &str) -> bool {
    let Ok(actual) = hash_password(password, salt_hex) else {
        return false;
    };
    // Compare hex as bytes; lengths differ → wrong password.
    actual.len() == expected_hex.len()
        && actual.as_bytes().iter().zip(expected_hex.as_bytes()).all(|(a, b)| a == b)
}

fn iso_now() -> String {
    // Enough for the last-write-wins comparisons the UI performs; avoids
    // pulling in a full date crate for one timestamp.
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = secs / 86_400;
    let rem = secs % 86_400;
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // Civil-from-days (Howard Hinnant's algorithm) → YYYY-MM-DD.
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mth = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if mth <= 2 { y + 1 } else { y };
    format!("{y:04}-{mth:02}-{d:02}T{h:02}:{m:02}:{s:02}Z")
}

/// Read and parse a JSON request body (limit 5 MB). Empty body → `{}`.
fn read_json(request: &mut tiny_http::Request) -> Option<Value> {
    let mut raw = String::new();
    request
        .as_reader()
        .take(MAX_BODY + 1)
        .read_to_string(&mut raw)
        .ok()?;
    if raw.trim().is_empty() {
        return Some(json!({}));
    }
    serde_json::from_str(&raw).ok()
}

pub struct Accounts {
    path: PathBuf,
    secret: String,
    data: Mutex<Value>,
    /// Simple in-memory rate limiter: key -> recent hit timestamps (ms).
    attempts: Mutex<HashMap<String, Vec<u64>>>,
}

impl Accounts {
    pub fn open(data_dir: &Path) -> Self {
        let path = data_dir.join("accounts.json");
        let data = match std::fs::read_to_string(&path) {
            Ok(raw) => serde_json::from_str::<Value>(&raw)
                .ok()
                .filter(|v| v.is_object())
                .unwrap_or_else(default_db),
            Err(_) => default_db(),
        };
        Accounts {
            path,
            secret: Self::load_secret(data_dir),
            data: Mutex::new(data),
            attempts: Mutex::new(HashMap::new()),
        }
    }

    /// Persistent HMAC secret for session tokens (created on first run).
    fn load_secret(data_dir: &Path) -> String {
        let file = data_dir.join("secret.key");
        if let Ok(existing) = std::fs::read_to_string(&file) {
            let trimmed = existing.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        let secret = hex_encode(&random_bytes(32));
        let _ = std::fs::create_dir_all(data_dir);
        let _ = std::fs::write(&file, &secret);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600));
        }
        secret
    }

    fn persist(&self, data: &Value) {
        if let Some(parent) = self.path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let tmp = self.path.with_extension("json.tmp");
        if let Ok(text) = serde_json::to_string_pretty(data) {
            if std::fs::write(&tmp, text).is_ok() {
                let _ = std::fs::rename(&tmp, &self.path);
            }
        }
    }

    /// Rate limit: 15 attempts per 60s window per key (register/login),
    /// matching Node's `rateLimit({ windowMs: 60000, max: 15 })`.
    fn allow(&self, key: &str) -> bool {
        const WINDOW_MS: u64 = 60_000;
        const MAX: usize = 15;
        let now = now_ms();
        let mut attempts = match self.attempts.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let hits = attempts.entry(key.to_string()).or_default();
        hits.retain(|t| now.saturating_sub(*t) < WINDOW_MS);
        if hits.len() >= MAX {
            return false;
        }
        hits.push(now);
        true
    }

    // ---- tokens ----------------------------------------------------------

    fn sign(&self, payload: &Value) -> String {
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(payload).unwrap_or_default());
        let mut mac = HmacSha256::new_from_slice(self.secret.as_bytes())
            .expect("HMAC accepts any key length");
        mac.update(body.as_bytes());
        let sig = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        format!("{body}.{sig}")
    }

    fn verify_token(&self, token: &str) -> Option<Value> {
        let (body, sig) = token.split_once('.')?;
        let mut mac = HmacSha256::new_from_slice(self.secret.as_bytes()).ok()?;
        mac.update(body.as_bytes());
        mac.verify_slice(&URL_SAFE_NO_PAD.decode(sig).ok()?).ok()?;
        let payload: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).ok()?).ok()?;
        let exp = payload.get("exp").and_then(Value::as_u64)?;
        if now_ms() > exp {
            return None;
        }
        Some(payload)
    }

    fn issue_token(&self, user: &Value) -> String {
        let now = now_ms();
        self.sign(&json!({
            "sub": user.get("id").cloned().unwrap_or(Value::Null),
            "jti": URL_SAFE_NO_PAD.encode(random_bytes(12)),
            "tv": user.get("tokenVersion").and_then(Value::as_u64).unwrap_or(1),
            "exp": now + TOKEN_TTL_MS,
            "iat": now,
        }))
    }

    /// Resolve an already-extracted `Authorization: Bearer …` value to a user.
    /// Takes the owned token string (not request headers) so callers can keep
    /// using `&mut request` for body reads without borrow conflicts.
    pub fn authenticate(&self, auth: Option<&str>) -> Option<Value> {
        let token = auth?;
        let payload = self.verify_token(token)?;
        let sub = payload.get("sub").and_then(Value::as_str)?;
        let tv = payload.get("tv").and_then(Value::as_u64).unwrap_or(1);

        let data = match self.data.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(jti) = payload.get("jti").and_then(Value::as_str) {
            let revoked = data
                .get("revokedTokens")
                .and_then(Value::as_object)
                .map(|r| r.contains_key(jti))
                .unwrap_or(false);
            if revoked {
                return None;
            }
        }
        let user = data
            .get("users")
            .and_then(Value::as_array)?
            .iter()
            .find(|u| u.get("id").and_then(Value::as_str) == Some(sub))?
            .clone();
        if user.get("tokenVersion").and_then(Value::as_u64).unwrap_or(1) != tv {
            return None;
        }
        Some(user)
    }

    // ---- store helpers ---------------------------------------------------

    fn find_user_by_email(data: &Value, email: &str) -> Option<Value> {
        data.get("users")?
            .as_array()?
            .iter()
            .find(|u| {
                u.get("email")
                    .and_then(Value::as_str)
                    .map(|e| e.eq_ignore_ascii_case(email))
                    .unwrap_or(false)
            })
            .cloned()
    }

    /// The user's collection object, creating it on first use.
    fn collection_for<'a>(&self, data: &'a mut Value, user_id: &str) -> &'a mut Value {
        let collections = data
            .as_object_mut()
            .expect("accounts db is an object")
            .entry("collections".to_string())
            .or_insert_with(|| json!({}));
        if !collections.is_object() {
            *collections = json!({});
        }
        let collections = collections.as_object_mut().unwrap();
        collections
            .entry(user_id.to_string())
            .or_insert_with(|| json!({ "bookmarks": null, "settings": null, "history": null, "preferences": null }))
    }

    // ---- request handling ------------------------------------------------

    /// Handle `/api/auth/*` and `/api/sync*`. Returns `None` when the path is
    /// not one of ours so the caller can 404.
    pub fn handle(
        &self,
        request: &mut tiny_http::Request,
    ) -> Option<Response<std::io::Cursor<Vec<u8>>>> {
        let path = request
            .url()
            .split('?')
            .next()
            .unwrap_or("/")
            .trim_end_matches('/')
            .to_string();
        let method = request.method().as_str().to_string();
        // Own the Authorization header value up front: `request.headers()`
        // borrows `request`, and we need `&mut request` below to read bodies.
        let auth: Option<String> = request.headers().iter().find(|h| h.field.equiv("authorization")).and_then(|h| {
            let value = h.value.to_string();
            value.strip_prefix("Bearer ").map(str::to_string)
        });
        let auth = auth.as_deref();

        if method == "POST" && path == "/api/auth/register" {
            return Some(self.register(request));
        }
        if method == "POST" && path == "/api/auth/login" {
            return Some(self.login(request));
        }
        if method == "GET" && path == "/api/auth/me" {
            return Some(match self.authenticate(auth) {
                Some(user) => js(200, json!({ "user": public_user(&user) })),
                None => js(401, json!({ "error": "unauthorized" })),
            });
        }
        if method == "POST" && path == "/api/auth/logout" {
            return Some(self.logout(request, auth));
        }
        if method == "PATCH" && path == "/api/auth/profile" {
            return Some(self.update_profile(request, auth));
        }
        if method == "GET" && path == "/api/sync" {
            return Some(match self.authenticate(auth) {
                Some(user) => self.sync_all(&user),
                None => js(401, json!({ "error": "unauthorized" })),
            });
        }
        if path.starts_with("/api/sync/") {
            let part = path.trim_start_matches("/api/sync/").to_string();
            if method == "GET" {
                return Some(match self.authenticate(auth) {
                    Some(user) => self.sync_get(&user, &part),
                    None => js(401, json!({ "error": "unauthorized" })),
                });
            }
            if method == "PUT" {
                return Some(match self.authenticate(auth) {
                    Some(user) => self.sync_put(request, &user, &part),
                    None => js(401, json!({ "error": "unauthorized" })),
                });
            }
        }
        None
    }

    fn register(&self, request: &mut tiny_http::Request) -> Response<std::io::Cursor<Vec<u8>>> {
        if !self.allow("register") {
            return js(
                429,
                json!({
                    "error": "too_many_attempts",
                    "message": "Too many attempts. Please wait a minute and try again."
                }),
            );
        }
        let Some(body) = read_json(request) else {
            return js(400, json!({ "error": "invalid_body" }));
        };
        let email = body
            .get("email")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_lowercase()
            .trim()
            .to_string();
        let password = body.get("password").and_then(Value::as_str).unwrap_or_default();
        let display_name = sanitize_display_name(
            body.get("displayName").and_then(Value::as_str).unwrap_or_default(),
            "",
        );

        let email_ok = email.len() <= 254
            && email.contains('@')
            && email.split('@').next().map(|l| !l.is_empty()).unwrap_or(false)
            && email
                .rsplit_once('@')
                .map(|(_l, d)| !d.is_empty() && d.contains('.') && !d.starts_with('.') && !d.ends_with('.'))
                .unwrap_or(false);
        if !email_ok {
            return js(400, json!({ "error": "invalid_email", "message": "Please enter a valid email address." }));
        }
        if password.len() < 8 || password.len() > 128 {
            return js(
                400,
                json!({ "error": "weak_password", "message": "Use a password between 8 and 128 characters." }),
            );
        }

        let mut data = match self.data.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        if Self::find_user_by_email(&data, &email).is_some() {
            return js(
                409,
                json!({ "error": "email_taken", "message": "An account with this email already exists." }),
            );
        }
        let salt = hex_encode(&random_bytes(16));
        let Ok(hash) = hash_password(password, &salt) else {
            return js(500, json!({ "error": "hash_failed", "message": "Could not create the account." }));
        };
        let first_account = data
            .get("users")
            .and_then(Value::as_array)
            .map(|u| u.is_empty())
            .unwrap_or(true);
        let local_part = email.split('@').next().unwrap_or("Vespera user");
        let user = json!({
            "id": format!("u_{}", URL_SAFE_NO_PAD.encode(random_bytes(9))),
            "email": email,
            "displayName": if display_name.is_empty() { local_part.to_string() } else { display_name },
            "passwordHash": hash,
            "salt": salt,
            "tokenVersion": 1,
            "avatarHue": (random_bytes(1)[0] as u32) % 360,
            "isAdmin": first_account, // the first account on this device owns it
            "createdAt": iso_now(),
        });

        {
            let users = data
                .as_object_mut()
                .unwrap()
                .entry("users".to_string())
                .or_insert_with(|| json!([]));
            if !users.is_array() {
                *users = json!([]);
            }
            users.as_array_mut().unwrap().push(user.clone());
            // Fresh accounts start with Node's default collections.
            let user_id = user.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            let collections = data
                .as_object_mut()
                .unwrap()
                .entry("collections".to_string())
                .or_insert_with(|| json!({}));
            if !collections.is_object() {
                *collections = json!({});
            }
            if let Some(map) = collections.as_object_mut() {
                map.entry(user_id).or_insert_with(|| {
                    json!({ "bookmarks": { "items": [] }, "settings": {}, "history": { "items": [] } })
                });
            }
        }
        self.persist(&data);
        drop(data);

        js(201, json!({ "token": self.issue_token(&user), "user": public_user(&user) }))
    }

    fn login(&self, request: &mut tiny_http::Request) -> Response<std::io::Cursor<Vec<u8>>> {
        if !self.allow("login") {
            return js(
                429,
                json!({
                    "error": "too_many_attempts",
                    "message": "Too many attempts. Please wait a minute and try again."
                }),
            );
        }
        let Some(body) = read_json(request) else {
            return js(400, json!({ "error": "invalid_body" }));
        };
        let email = body.get("email").and_then(Value::as_str).unwrap_or_default();
        let password = body.get("password").and_then(Value::as_str).unwrap_or_default();
        let user = {
            let data = match self.data.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            Self::find_user_by_email(&data, email)
        };
        let valid = match &user {
            Some(u) => {
                let salt = u.get("salt").and_then(Value::as_str).unwrap_or_default();
                let hash = u.get("passwordHash").and_then(Value::as_str).unwrap_or_default();
                password.len() <= 128 && verify_password(password, salt, hash)
            }
            None => false,
        };
        match (user, valid) {
            (Some(user), true) => js(200, json!({ "token": self.issue_token(&user), "user": public_user(&user) })),
            _ => js(401, json!({ "error": "bad_credentials", "message": "Incorrect email or password." })),
        }
    }

    fn logout(
        &self,
        request: &mut tiny_http::Request,
        auth: Option<&str>,
    ) -> Response<std::io::Cursor<Vec<u8>>> {
        let body = read_json(request).unwrap_or_else(|| json!({}));
        let all = body.get("all").and_then(Value::as_bool).unwrap_or(false);
        let payload = auth.and_then(|t| self.verify_token(t));
        // Resolve the user BEFORE taking the data lock below — authenticate()
        // locks the same non-reentrant mutex and would otherwise deadlock.
        let user = self.authenticate(auth);

        if let Some(user) = user {
            let mut data = match self.data.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            let users = data
                .as_object_mut()
                .and_then(|o| o.get_mut("users"))
                .and_then(Value::as_array_mut);
            if all {
                // Sign out everywhere: bump the token version so every
                // outstanding token fails its `tv` check.
                if let Some(users) = users {
                    for u in users.iter_mut() {
                        if u.get("id") == user.get("id") {
                            let tv = u.get("tokenVersion").and_then(Value::as_u64).unwrap_or(1) + 1;
                            u["tokenVersion"] = json!(tv);
                        }
                    }
                }
            } else if let Some(jti) = payload.as_ref().and_then(|p| p.get("jti")).and_then(Value::as_str) {
                // Sign out this session only: revoke this token's id.
                let exp = payload
                    .as_ref()
                    .and_then(|p| p.get("exp"))
                    .cloned()
                    .unwrap_or_else(|| json!(now_ms() + TOKEN_TTL_MS));
                let revoked = data
                    .as_object_mut()
                    .map(|o| {
                        o.entry("revokedTokens".to_string()).or_insert_with(|| json!({}))
                    })
                    .filter(|v| v.is_object());
                if let Some(revoked) = revoked.and_then(Value::as_object_mut) {
                    revoked.insert(jti.to_string(), exp);
                }
            }
            self.persist(&data);
        }
        js(200, json!({ "ok": true, "all": all }))
    }

    fn update_profile(
        &self,
        request: &mut tiny_http::Request,
        auth: Option<&str>,
    ) -> Response<std::io::Cursor<Vec<u8>>> {
        let Some(user) = self.authenticate(auth) else {
            return js(401, json!({ "error": "unauthorized" }));
        };
        let Some(body) = read_json(request) else {
            return js(400, json!({ "error": "invalid_body" }));
        };

        let mut patch: Value = json!({});
        if let Some(name) = body.get("displayName") {
            let current = user.get("displayName").and_then(Value::as_str).unwrap_or_default();
            let cleaned = sanitize_display_name(name.as_str().unwrap_or_default(), current);
            patch["displayName"] = json!(cleaned);
        }
        if let Some(hue) = body.get("avatarHue") {
            let hue = hue.as_f64().unwrap_or(0.0).clamp(0.0, 359.0);
            patch["avatarHue"] = json!(hue as u64);
        }
        let mut changed_password = false;
        if let Some(password) = body.get("password").and_then(Value::as_str).filter(|p| !p.is_empty())
        {
            if password.len() < 8 || password.len() > 128 {
                return js(
                    400,
                    json!({ "error": "weak_password", "message": "Use a password between 8 and 128 characters." }),
                );
            }
            let salt = hex_encode(&random_bytes(16));
            let Ok(hash) = hash_password(password, &salt) else {
                return js(500, json!({ "error": "hash_failed", "message": "Could not update the password." }));
            };
            patch["salt"] = json!(salt);
            patch["passwordHash"] = json!(hash);
            changed_password = true;
        }

        let updated = {
            let mut data = match self.data.lock() {
                Ok(guard) => guard,
                Err(poisoned) => poisoned.into_inner(),
            };
            let users = data
                .as_object_mut()
                .and_then(|o| o.get_mut("users"))
                .and_then(Value::as_array_mut);
            let Some(target) = users.and_then(|us| {
                us.iter_mut().find(|u| u.get("id") == user.get("id"))
            }) else {
                return js(401, json!({ "error": "unauthorized" }));
            };
            if let Some(obj) = patch.as_object() {
                for (k, v) in obj {
                    target[k.clone()] = v.clone();
                }
            }
            if changed_password {
                let tv = target.get("tokenVersion").and_then(Value::as_u64).unwrap_or(1) + 1;
                target["tokenVersion"] = json!(tv);
            }
            let updated = target.clone();
            self.persist(&data);
            updated
        };

        let mut response = json!({ "user": public_user(&updated) });
        if changed_password {
            // Old tokens are now invalid; hand the client a fresh one.
            response["token"] = json!(self.issue_token(&updated));
        }
        js(200, response)
    }

    // ---- sync ------------------------------------------------------------

    fn sync_all(&self, user: &Value) -> Response<std::io::Cursor<Vec<u8>>> {
        let data = match self.data.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let user_id = user.get("id").and_then(Value::as_str).unwrap_or_default();
        let c = data
            .get("collections")
            .and_then(Value::as_object)
            .and_then(|m| m.get(user_id))
            .cloned()
            .unwrap_or_else(|| json!({}));
        let pick = |k: &str| c.get(k).cloned().unwrap_or(Value::Null);
        js(
            200,
            json!({
                "collections": {
                    "bookmarks": pick("bookmarks"),
                    "settings": pick("settings"),
                    "history": pick("history"),
                    "preferences": pick("preferences"),
                },
                "updatedAt": c.get("updatedAt").cloned().unwrap_or(Value::Null),
            }),
        )
    }

    fn sync_get(&self, user: &Value, part: &str) -> Response<std::io::Cursor<Vec<u8>>> {
        if !SYNC_PARTS.contains(&part) {
            return js(400, json!({ "error": "unknown_part" }));
        }
        let data = match self.data.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let user_id = user.get("id").and_then(Value::as_str).unwrap_or_default();
        let c = data
            .get("collections")
            .and_then(Value::as_object)
            .and_then(|m| m.get(user_id))
            .cloned()
            .unwrap_or_else(|| json!({}));
        js(
            200,
            json!({
                "part": part,
                "value": c.get(part).cloned().unwrap_or(Value::Null),
                "updatedAt": c.get("updatedAt").cloned().unwrap_or(Value::Null),
            }),
        )
    }

    fn sync_put(
        &self,
        request: &mut tiny_http::Request,
        user: &Value,
        part: &str,
    ) -> Response<std::io::Cursor<Vec<u8>>> {
        if !SYNC_PARTS.contains(&part) {
            return js(400, json!({ "error": "unknown_part" }));
        }
        let Some(body) = read_json(request) else {
            return js(400, json!({ "error": "invalid_body" }));
        };
        if !body.is_object() || !body.as_object().map(|o| o.contains_key("value")).unwrap_or(false)
        {
            return js(400, json!({ "error": "invalid_body" }));
        }
        let value = body.get("value").cloned().unwrap_or(Value::Null);
        let user_id = user.get("id").and_then(Value::as_str).unwrap_or_default().to_string();

        let mut data = match self.data.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let stored = {
            let c = self.collection_for(&mut data, &user_id);
            if !c.is_object() {
                *c = json!({});
            }
            let obj = c.as_object_mut().unwrap();
            obj.insert(part.to_string(), value.clone());
            obj.insert("updatedAt".to_string(), json!(iso_now()));
            value
        };
        self.persist(&data);
        js(200, json!({ "part": part, "value": stored, "ok": true }))
    }
}
