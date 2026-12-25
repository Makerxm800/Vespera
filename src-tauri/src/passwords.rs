//! Vespera password manager — encrypted at rest, never plaintext.
//! AES-256-GCM per entry; master key in OS keychain (keyring crate),
//! fallback 0600 key file with honest status flag.
use aes_gcm::{aead::{Aead, KeyInit}, Aes256Gcm, Nonce};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;

#[derive(Clone, Serialize, Deserialize)]
pub struct Entry { pub id: String, pub origin: String, pub username: String, pub nonce: String, pub cipher: String, pub created: u64, pub updated: u64 }
#[derive(Default, Serialize, Deserialize)]
struct Store { entries: Vec<Entry>, never: Vec<String> }

pub struct Passwords { path: PathBuf, key_path: PathBuf }
fn now() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }
pub fn normalize_origin(raw: &str) -> Option<String> {
    let u = url::Url::parse(raw).ok()?;
    if u.scheme() != "https" && u.scheme() != "http" { return None; }
    let host = u.host_str()?.to_lowercase();
    Some(match u.port() { Some(p) => format!("{}://{}:{}", u.scheme(), host, p), None => format!("{}://{}", u.scheme(), host) })
}
pub fn origin_matches(saved: &str, current: &str) -> bool {
    match (normalize_origin(saved), normalize_origin(current)) { (Some(a), Some(b)) => a == b, _ => false }
}
impl Passwords {
    pub fn new(data_dir: &std::path::Path) -> Self { Self { path: data_dir.join("passwords.json"), key_path: data_dir.join(".passwords-key") } }
    fn load(&self) -> Store { std::fs::read_to_string(&self.path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default() }
    fn store(&self, s: &Store) -> Result<(), String> {
        if let Some(p) = self.path.parent() { std::fs::create_dir_all(p).map_err(|e| e.to_string())?; }
        std::fs::write(&self.path, serde_json::to_string_pretty(s).unwrap()).map_err(|e| e.to_string())
    }
    fn key(&self) -> Result<([u8; 32], bool), String> { if let Some(parent)=self.key_path.parent(){ let _=std::fs::create_dir_all(parent); }
        if let Ok(s) = std::fs::read_to_string(&self.key_path) {
            if let Ok(bytes) = B64.decode(s.trim()) { if bytes.len()==32 { let mut k=[0u8;32]; k.copy_from_slice(&bytes); return Ok((k,false)); } }
        }
        if std::env::var("VESPERA_DISABLE_KEYRING").is_err() { if let Ok(entry) = keyring::Entry::new("Vespera", "password-manager-key") {
            if let Ok(secret) = entry.get_password() {
                if entry.get_password().ok().as_deref() != Some(secret.as_str()) { /* unstable keyring: fall through to key file */ }
                else
                if let Ok(bytes) = B64.decode(&secret) { if bytes.len() == 32 { let mut k=[0u8;32]; k.copy_from_slice(&bytes); return Ok((k, true)); } }
            }
            let mut k=[0u8;32]; getrandom::getrandom(&mut k).map_err(|e| e.to_string())?;
            // Only trust keychain if read-back matches (headless CI keyrings lie).
            if entry.set_password(&B64.encode(k)).is_ok()
                && entry.get_password().map(|v| v==B64.encode(k)).unwrap_or(false)
                && entry.get_password().map(|v| v==B64.encode(k)).unwrap_or(false) { return Ok((k, true)); }
        }
        } // Fallback: key file, owner-only on unix.
        if let Ok(s) = std::fs::read_to_string(&self.key_path) {
            if let Ok(bytes) = B64.decode(s.trim()) { if bytes.len()==32 { let mut k=[0u8;32]; k.copy_from_slice(&bytes); return Ok((k,false)); } }
        }
        let mut k=[0u8;32]; getrandom::getrandom(&mut k).map_err(|e| e.to_string())?;
        std::fs::write(&self.key_path, B64.encode(k)).map_err(|e| e.to_string())?;
        #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; let _ = std::fs::set_permissions(&self.key_path, std::fs::Permissions::from_mode(0o600)); }
        Ok((k, false))
    }
    fn encrypt(&self, plain: &str) -> Result<(String,String), String> {
        let (key,_) = self.key()?; let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
        let mut nonce=[0u8;12]; getrandom::getrandom(&mut nonce).map_err(|e| e.to_string())?;
        let ct = cipher.encrypt(Nonce::from_slice(&nonce), plain.as_bytes()).map_err(|_| "encryption failed".to_string())?;
        Ok((B64.encode(nonce), B64.encode(ct)))
    }
    fn decrypt(&self, e: &Entry) -> Result<String,String> {
        let (key,_) = self.key()?; let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
        let nonce = B64.decode(&e.nonce).map_err(|e| e.to_string())?;
        let ct = B64.decode(&e.cipher).map_err(|e| e.to_string())?;
        let pt = cipher.decrypt(Nonce::from_slice(&nonce), ct.as_ref()).map_err(|_| "decryption failed".to_string())?;
        String::from_utf8(pt).map_err(|e| e.to_string())
    }
    pub fn status(&self) -> Value { let keychain = self.key().map(|(_,k)| k).unwrap_or(false);
        json!({"ok":true,"encryption":"AES-256-GCM","keychain":keychain,"count":self.load().entries.len()}) }
    pub fn list(&self) -> Value { let s=self.load(); json!({"ok":true,
        "entries": s.entries.iter().map(|e| json!({"id":e.id,"origin":e.origin,"site":e.origin,"username":e.username,"password":"••••••••","created":e.created,"updated":e.updated})).collect::<Vec<_>>(),
        "never": s.never }) }
    pub fn save(&self, origin:&str, username:&str, password:&str) -> Value {
        let Some(origin)=normalize_origin(origin) else { return json!({"ok":false,"message":"Only http/https sites can save passwords."}); };
        if password.is_empty() { return json!({"ok":false,"message":"Empty password."}); }
        let mut s=self.load(); s.never.retain(|n| n!=&origin);
        let (nonce,cipher)=match self.encrypt(password){Ok(v)=>v,Err(e)=>return json!({"ok":false,"message":e})};
        if let Some(e)=s.entries.iter_mut().find(|e| e.origin==origin && e.username==username) {
            e.nonce=nonce; e.cipher=cipher; e.updated=now(); let id=e.id.clone();
            return match self.store(&s){Ok(())=>json!({"ok":true,"id":id,"updated":true}),Err(e)=>json!({"ok":false,"message":e})};
        }
        let id=format!("pw-{}-{}", now(), s.entries.len());
        s.entries.push(Entry{id:id.clone(),origin,username:username.to_string(),nonce,cipher,created:now(),updated:now()});
        match self.store(&s){Ok(())=>json!({"ok":true,"id":id,"updated":false}),Err(e)=>json!({"ok":false,"message":e})}
    }
    pub fn get_for_origin(&self, origin:&str) -> Value { let s=self.load();
        let out:Vec<Value>=s.entries.iter().filter(|e| origin_matches(&e.origin,origin))
            .filter_map(|e| self.decrypt(e).ok().map(|p| json!({"id":e.id,"origin":e.origin,"username":e.username,"password":p}))).collect();
        json!({"ok":true,"entries":out}) }
    pub fn reveal(&self, id:&str) -> Value { let s=self.load();
        match s.entries.iter().find(|e| e.id==id) { Some(e)=>match self.decrypt(e){Ok(p)=>json!({"ok":true,"password":p}),Err(m)=>json!({"ok":false,"message":m})},
        None=>json!({"ok":false,"message":"Not found."}) } }
    pub fn edit(&self, id:&str, username:Option<String>, password:Option<String>) -> Value { let mut s=self.load();
        let Some(e)=s.entries.iter_mut().find(|e| e.id==id) else { return json!({"ok":false,"message":"Not found."}); };
        if let Some(u)=username { e.username=u; }
        if let Some(p)=password { if !p.is_empty() { match self.encrypt(&p){Ok((n,c))=>{e.nonce=n;e.cipher=c;},Err(m)=>return json!({"ok":false,"message":m})} } }
        e.updated=now(); match self.store(&s){Ok(())=>json!({"ok":true}),Err(m)=>json!({"ok":false,"message":m})} }
    pub fn delete(&self, id:&str) -> Value { let mut s=self.load(); let before=s.entries.len(); s.entries.retain(|e| e.id!=id);
        match self.store(&s){Ok(())=>json!({"ok":s.entries.len()<before}),Err(m)=>json!({"ok":false,"message":m})} }
    pub fn never(&self, origin:&str) -> Value { let Some(o)=normalize_origin(origin) else { return json!({"ok":false}); };
        let mut s=self.load(); if !s.never.contains(&o){s.never.push(o);} match self.store(&s){Ok(())=>json!({"ok":true,"never":s.never}),Err(m)=>json!({"ok":false,"message":m})} }
    pub fn remove_never(&self, origin:&str) -> Value { let mut s=self.load(); s.never.retain(|n| Some(n.as_str())!=normalize_origin(origin).as_deref());
        match self.store(&s){Ok(())=>json!({"ok":true,"never":s.never}),Err(m)=>json!({"ok":false,"message":m})} }
    pub fn is_never(&self, origin:&str) -> Value { json!({"ok":true,"never":normalize_origin(origin).map(|o| self.load().never.contains(&o)).unwrap_or(false)}) }
    pub fn export_csv(&self) -> Value { let s=self.load(); let mut csv="name,url,username,password\n".to_string();
        for e in &s.entries { if let Ok(p)=self.decrypt(e){ csv.push_str(&format!("{},{},{},{}\n",e.origin,e.origin,e.username.replace(',',"%2C"),p.replace(',',"%2C"))); } }
        json!({"ok":true,"csv":csv,"warning":"Exported CSV contains readable passwords. Store it safely and delete it after import."}) }
    pub fn import_csv(&self, csv:&str) -> Value { let mut n=0;
        for line in csv.lines().skip(1) { let f:Vec<&str>=line.split(',').collect();
            if f.len()>=4 { let r=self.save(f[1].trim(),f[2].trim(),&f[3].trim().replace("%2C",",")); if r["ok"]==true {n+=1;} } }
        json!({"ok":true,"imported":n}) }
}
#[cfg(test)]
mod tests { use super::*;
    #[test] fn origin_matching(){ assert!(origin_matches("https://example.com/login","https://example.com/")); assert!(!origin_matches("https://example.com","https://evil-example.com")); assert!(!origin_matches("https://example.com","http://example.com")); }
    #[test] fn crypto_roundtrip_and_no_plaintext(){ let dir=std::env::temp_dir().join(format!("vespera-pw-test-{}",now()));
        std::env::set_var("VESPERA_DISABLE_KEYRING","1"); let pw=Passwords::new(&dir); assert_eq!(pw.save("https://example.com/login","haidar","s3cret!")["ok"],true);
        let raw=std::fs::read_to_string(dir.join("passwords.json")).unwrap(); assert!(!raw.contains("s3cret!"));
        let got=pw.get_for_origin("https://example.com/"); assert_eq!(got["entries"][0]["password"],"s3cret!");
        assert_eq!(pw.list()["entries"][0]["password"],"••••••••");
        pw.never("https://example.com"); assert_eq!(pw.is_never("https://example.com/x")["never"],true);
        let _=std::fs::remove_dir_all(dir); }
}
