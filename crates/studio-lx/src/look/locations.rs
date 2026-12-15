//! QLX locations: remote places SAVE AS and OPEN can use for show files, beside the station's own folder.
//! Port of Node's `src/look/locations.js`.
//!
//! Kinds: `folder` (a folder on this computer: a mapped share, or a desktop sync client's folder: Google Drive for
//! desktop, OneDrive, Dropbox: the sync client does the upload), `s3` (an S3 or S3-compatible bucket and prefix,
//! SigV4 from `store.rs`). `gdrive`, `onedrive` and `dropbox` (sign-in over their own APIs) are read and edited in
//! SETUP but are NOT built into this server: use the sync folder of that service instead.
//!
//! Config (never in the repo): `<data folder>/locations.json`, or `QLX_LOCATIONS_FILE`, plus `QLX_LOCATIONS` (JSON).
//! A value `env:NAME` is read from that environment variable.
use super::store::{CredentialChain, Credentials, S3Store};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const KINDS: [&str; 5] = ["folder", "s3", "gdrive", "onedrive", "dropbox"];
const SUFFIX: &str = ".qlx.json";
pub const SYNC_FOLDER_DEFAULT: &str = "QLX";
const NOT_BUILT: &str = "NOT BUILT INTO THIS SERVER: USE A SYNC FOLDER";

pub type Env = HashMap<String, String>;

#[derive(Debug, Clone)]
pub struct LErr { pub message: String, pub code: String }
fn err(m: impl Into<String>) -> LErr { let m = m.into(); LErr { code: m.clone(), message: m } }
fn errc(m: impl Into<String>, c: &str) -> LErr { LErr { message: m.into(), code: c.into() } }

/// JS `String(v)` for the values a config holds.
fn js_s(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Number(n) => crate::util::num(n.as_f64().unwrap_or(0.0)).to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Array(_) => String::new(),
        Value::Object(_) => "[object Object]".into(),
    }
}
fn truthy(v: &Value) -> bool { crate::util::truthy(v) }
fn is_id(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 32 && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit()) && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'_' || *c == b'-')
}

/// A show name as a file name: letters (any script), digits, space . _ - ( ), at most 64, ending .qlx.json.
pub fn show_file_name(name: &str) -> Option<String> {
    let lower = name.to_lowercase();
    let cut = if lower.ends_with(".qlx.json") { name.len() - 9 } else if lower.ends_with(".json") { name.len() - 5 } else { name.len() };
    let base: String = name[..cut].chars().map(|c| if c.is_alphabetic() || c.is_numeric() || "_ .()-".contains(c) || c.is_whitespace() { c } else { '\u{0}' }).collect();
    // runs of disallowed characters become one "-"
    let mut out = String::new();
    let mut prev_bad = false;
    for c in base.chars() {
        if c == '\u{0}' { if !prev_bad { out.push('-'); } prev_bad = true; } else { out.push(c); prev_bad = false; }
    }
    // \s+ -> one space
    let mut sp = String::new();
    let mut prev_ws = false;
    for c in out.chars() {
        if c.is_whitespace() { if !prev_ws { sp.push(' '); } prev_ws = true; } else { sp.push(c); prev_ws = false; }
    }
    let trimmed = sp.trim_matches(|c: char| c.is_whitespace() || c == '.' || c == '-');
    let base: String = trimmed.chars().take(64).collect();
    if base.chars().any(|c| c.is_alphabetic() || c.is_numeric()) { Some(format!("{base}{SUFFIX}")) } else { None }
}
pub fn is_show_file(n: &str) -> bool { n.ends_with(SUFFIX) && !n.contains('/') && !n.contains('\\') && !n.starts_with('.') }

/// A full folder path on this machine (Windows C:\ or \\server\share\, or / elsewhere), no .. parts.
pub fn local_folder_ok(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.chars().count() > 260 { return false; }
    let b = s.as_bytes();
    let drive = b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/');
    let rest = if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' { &s[2..] } else { s };
    if rest.chars().any(|c| (c as u32) < 32 || "<>\"|?*".contains(c)) { return false; }
    let unc = s.starts_with("\\\\") && { let t = &s[2..]; let mut it = t.splitn(2, |c| c == '\\' || c == '/'); it.next().map_or(false, |a| !a.is_empty()) && it.next().map_or(false, |r| !r.is_empty() && !r.starts_with(|c| c == '\\' || c == '/')) };
    if !(drive || unc || s.starts_with('/')) { return false; }
    !s.split(|c| c == '\\' || c == '/').any(|x| x == "..")
}
/// The folder inside each sync root: 1 to 4 names, / or \ between them, no drive, no .., nothing Windows refuses.
pub fn sync_folder_parts(raw: &str) -> Option<Vec<String>> {
    let s = raw.trim();
    let b = s.as_bytes();
    if s.is_empty() || s.chars().count() > 200 || (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':') || s.starts_with('\\') || s.starts_with('/') { return None; }
    let parts: Vec<String> = s.split(|c| c == '\\' || c == '/').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect();
    if parts.is_empty() || parts.len() > 4 { return None; }
    for x in &parts {
        if x == "." || x == ".." || x.chars().count() > 64 || x.chars().any(|c| (c as u32) < 32 || "<>:\"|?*".contains(c)) || x.ends_with('.') || x.ends_with(' ') { return None; }
    }
    Some(parts)
}

// ---- config ----

fn deref(v: &Value, env: &Env) -> Value {
    match v { Value::String(s) if s.starts_with("env:") => json!(env.get(&s[4..]).cloned().unwrap_or_default()), o => o.clone() }
}

pub struct Conf {
    pub file: Option<PathBuf>, pub locations: Vec<Map<String, Value>>, pub detect: bool, pub sync_folder: String,
    pub local_folder: Option<String>, pub autosave: Option<String>, pub problems: Vec<String>,
}

pub fn locations_config(env: &Env, dir: Option<&Path>) -> Conf {
    let mut problems = vec![];
    let mut conf = json!({});
    let file = env.get("QLX_LOCATIONS_FILE").filter(|v| !v.is_empty()).map(PathBuf::from).or_else(|| dir.map(|d| d.join("locations.json")));
    if let Some(f) = file.as_ref().filter(|f| f.exists()) {
        match std::fs::read_to_string(f).map_err(|e| e.to_string()).and_then(|t| serde_json::from_str::<Value>(&t).map_err(|e| e.to_string())) {
            Ok(v) => conf = v,
            Err(e) => problems.push(format!("{}: {e}", f.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default())),
        }
    }
    let list_of = |v: &Value| -> Vec<Value> {
        if let Some(a) = v.as_array() { a.clone() } else if let Some(a) = v["locations"].as_array() { a.clone() } else { vec![] }
    };
    let mut list = list_of(&conf);
    let file_ids: Vec<String> = list.iter().map(|x| js_s(&x["id"]).to_lowercase()).collect();
    let _ = file_ids;
    let mut detect_override: Option<Value> = None;
    if let Some(t) = env.get("QLX_LOCATIONS").filter(|v| !v.is_empty()) {
        match serde_json::from_str::<Value>(t) {
            Ok(x) => {
                list.extend(list_of(&x));
                if !x["detect"].is_null() { detect_override = Some(x["detect"].clone()); }
            }
            Err(e) => problems.push(format!("QLX_LOCATIONS: {e}")),
        }
    }
    let mut out: Vec<Map<String, Value>> = vec![];
    let mut seen = HashSet::new();
    for raw in &list {
        let Some(o) = raw.as_object() else { continue };
        let l: Map<String, Value> = o.iter().map(|(k, v)| (k.clone(), deref(v, env))).collect();
        let id = if truthy(&l.get("id").cloned().unwrap_or(Value::Null)) { js_s(&l["id"]).to_lowercase() } else { String::new() };
        if !is_id(&id) {
            problems.push(format!("location id {}: a-z 0-9 _ -", serde_json::to_string(l.get("id").unwrap_or(&Value::Null)).unwrap_or_default()));
            continue;
        }
        let kind = l.get("kind").and_then(|k| k.as_str()).unwrap_or("");
        if !KINDS.contains(&kind) {
            problems.push(format!("location {id}: kind {} unknown", serde_json::to_string(l.get("kind").unwrap_or(&Value::Null)).unwrap_or_default()));
            continue;
        }
        if !seen.insert(id.clone()) { problems.push(format!("location {id}: listed twice")); continue; }
        let mut m = l.clone();
        m.insert("id".into(), json!(id));
        out.push(m);
    }
    let cdetect = detect_override.or_else(|| conf.get("detect").filter(|v| !v.is_null()).cloned());
    let detect = match cdetect { Some(v) => truthy(&v), None => env.get("QLX_LOCATIONS_DETECT").filter(|v| !v.is_empty()).map_or(true, |v| v != "0") };
    let nn = |v: &Value| if v.is_null() { None } else { Some(v.clone()) };
    let want_sub = nn(&conf["syncFolder"]).map(|v| (serde_json::to_string(&v).unwrap_or_default(), js_s(&v))).or_else(|| env.get("QLX_SYNC_FOLDER").map(|s| (serde_json::to_string(s).unwrap_or_default(), s.clone())));
    let mut sync_folder = SYNC_FOLDER_DEFAULT.to_string();
    if let Some((q, s)) = want_sub {
        if sync_folder_parts(&s).is_none() { problems.push(format!("syncFolder {q}: 1 to 4 folder names, no drive or ..")); } else { sync_folder = s.trim().to_string(); }
    }
    let want_local = nn(&conf["localFolder"]).map(|v| (serde_json::to_string(&v).unwrap_or_default(), js_s(&v))).or_else(|| env.get("QLX_LOCAL_FOLDER").map(|s| (serde_json::to_string(s).unwrap_or_default(), s.clone())));
    let mut local_folder = None;
    if let Some((q, s)) = want_local {
        if !local_folder_ok(&s) { problems.push(format!("localFolder {q}: a full folder path")); } else { local_folder = Some(s.trim().to_string()); }
    }
    let want_auto = nn(&conf["autosave"]).map(|v| (serde_json::to_string(&v).unwrap_or_default(), js_s(&v))).or_else(|| env.get("QLX_AUTOSAVE_LOCATION").map(|s| (serde_json::to_string(s).unwrap_or_default(), s.clone())));
    let mut autosave = None;
    if let Some((q, s)) = want_auto {
        if is_id(&s.to_lowercase()) { autosave = Some(s.to_lowercase()); } else { problems.push(format!("autosave {q}: a location id")); }
    }
    Conf { file, locations: out, detect, sync_folder, local_folder, autosave, problems }
}

// ---- desktop sync folders on this computer ----

/// `[{ id, kind: "folder", sync, label, root, path }]`: root is the sync client's folder, path its QLX subfolder.
pub fn detect_sync_folders(env: &Env, platform: &str, sub: &str) -> Vec<Map<String, Value>> {
    let win = platform == "windows";
    let sep = if win { "\\" } else { "/" };
    let home = env.get("HOME").or_else(|| env.get("USERPROFILE")).cloned().unwrap_or_default();
    let join = |parts: &[&str]| parts.iter().filter(|p| !p.is_empty()).map(|s| s.to_string()).collect::<Vec<_>>().join(sep);
    let sub_parts = sync_folder_parts(sub).unwrap_or_else(|| vec![SYNC_FOLDER_DEFAULT.into()]);
    let mut found: Vec<Map<String, Value>> = vec![];
    let mut roots: HashSet<String> = HashSet::new();
    let mut add = |sync: &str, label: String, root: Option<String>, found: &mut Vec<Map<String, Value>>| {
        let Some(root) = root.filter(|r| !r.is_empty()) else { return };
        if roots.contains(&root) || !Path::new(&root).exists() { return; }
        roots.insert(root.clone());
        let n = found.iter().filter(|f| f["sync"] == sync).count();
        let mut parts: Vec<&str> = vec![root.as_str()];
        parts.extend(sub_parts.iter().map(|s| s.as_str()));
        let mut m = Map::new();
        m.insert("id".into(), json!(format!("{sync}-sync{}", if n > 0 { format!("-{}", n + 1) } else { String::new() })));
        m.insert("kind".into(), json!("folder"));
        m.insert("sync".into(), json!(sync));
        m.insert("label".into(), json!(label));
        m.insert("root".into(), json!(root));
        m.insert("path".into(), json!(join(&parts)));
        found.push(m);
    };
    let cloud: Vec<String> = if platform == "macos" {
        std::fs::read_dir(join(&[&home, "Library", "CloudStorage"])).map(|r| r.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().to_string()).collect()).unwrap_or_default()
    } else { vec![] };
    let acct = |n: &str| -> String { let rest = n.split_once('-').map_or(n, |x| x.1); let rest = if n.contains('-') { rest } else { "" }; rest.to_uppercase() };
    let tag = |base: &str, a: String| if a.is_empty() { base.to_string() } else { format!("{base} \u{b7} {a}") };
    for n in cloud.iter().filter(|n| n.to_lowercase().starts_with("googledrive")) {
        add("gdrive", tag("GOOGLE DRIVE", acct(n)), Some(join(&[&home, "Library", "CloudStorage", n, "My Drive"])), &mut found);
    }
    if win { for l in "GDEFHIJKLMNOPQRSTUVWXYZ".chars() { add("gdrive", "GOOGLE DRIVE".into(), Some(format!("{l}:\\My Drive")), &mut found); } }
    add("gdrive", "GOOGLE DRIVE".into(), Some(join(&[&home, "Google Drive"])), &mut found);
    let ev = |k: &str| env.get(k).or_else(|| env.get(&k.to_uppercase())).cloned();
    if win {
        add("onedrive", "ONEDRIVE \u{b7} WORK".into(), ev("OneDriveCommercial"), &mut found);
        add("onedrive", "ONEDRIVE".into(), ev("OneDriveConsumer"), &mut found);
        add("onedrive", "ONEDRIVE".into(), ev("OneDrive"), &mut found);
    }
    for n in cloud.iter().filter(|n| n.to_lowercase().starts_with("onedrive")) {
        add("onedrive", tag("ONEDRIVE", acct(n)), Some(join(&[&home, "Library", "CloudStorage", n])), &mut found);
    }
    let infos: Vec<String> = if win { ["APPDATA", "LOCALAPPDATA"].iter().filter_map(|k| env.get(*k)).map(|d| join(&[d, "Dropbox", "info.json"])).collect() } else { vec![join(&[&home, ".dropbox", "info.json"])] };
    for f in infos {
        let j: Value = std::fs::read_to_string(&f).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
        if let Some(p) = j["personal"]["path"].as_str().filter(|p| !p.is_empty()) { add("dropbox", "DROPBOX".into(), Some(p.into()), &mut found); }
        if let Some(p) = j["business"]["path"].as_str().filter(|p| !p.is_empty()) { add("dropbox", "DROPBOX \u{b7} WORK".into(), Some(p.into()), &mut found); }
    }
    for n in cloud.iter().filter(|n| n.to_lowercase().starts_with("dropbox")) {
        add("dropbox", "DROPBOX".into(), Some(join(&[&home, "Library", "CloudStorage", n])), &mut found);
    }
    found
}

// ---- reachability probe ----

/// `tcp://host:port`, `dns:host`, or an http(s) URL (any HTTP status counts). Empty = reachable.
pub fn probe(spec: &str, timeout: Duration) -> bool {
    use std::net::ToSocketAddrs;
    let s = spec.trim();
    if s.is_empty() { return true; }
    let low = s.to_lowercase();
    if low.starts_with("tcp://") {
        let rest = &s[6..];
        let hp = rest.split('/').next().unwrap_or("");
        let (host, port) = match hp.rsplit_once(':') { Some((h, p)) => (h, p.parse::<u16>().unwrap_or(443)), None => (hp, 443) };
        let Ok(addrs) = (host.trim_matches(|c| c == '[' || c == ']'), port).to_socket_addrs() else { return false };
        return addrs.into_iter().any(|a| std::net::TcpStream::connect_timeout(&a, timeout).is_ok());
    }
    if low.starts_with("dns:") {
        let h = s[4..].trim_start_matches("//");
        return (h, 0).to_socket_addrs().map_or(false, |mut a| a.next().is_some());
    }
    if low.starts_with("http://") || low.starts_with("https://") {
        let ag: ureq::Agent = ureq::Agent::config_builder().timeout_global(Some(timeout)).http_status_as_error(false).max_redirects(0).build().into();
        return ag.head(s).call().is_ok();
    }
    false
}

// ---- backends ----

pub struct FileInfo { pub name: String, pub size: u64, pub modified: String }

struct Oauth {
    kind: String, l: Map<String, Value>, token_file: Option<PathBuf>, env: Env, builtin_gdrive: bool,
}

enum Backend {
    Folder { dir: PathBuf, root: Option<PathBuf> },
    S3 { client: S3Store, p: String },
    Oauth(Oauth),
}

impl Oauth {
    fn s(&self, k: &str) -> Option<String> { self.l.get(k).filter(|v| truthy(v)).map(js_s) }
    fn sa(&self) -> bool { self.kind == "gdrive" && self.s("keyFile").is_some() }
    /// A service account key: the account's e-mail, or the reason it can't be read.
    fn sa_key(&self) -> Result<String, String> {
        let f = self.s("keyFile").unwrap_or_default();
        let t = std::fs::read_to_string(&f).map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "KEY FILE NOT FOUND".to_string() } else { "KEY FILE CAN'T BE READ".to_string() })?;
        let j: Value = serde_json::from_str(&t).map_err(|_| "KEY FILE CAN'T BE READ".to_string())?;
        if j["type"] != "service_account" || !truthy(&j["client_email"]) || !truthy(&j["private_key"]) { return Err("NOT A SERVICE ACCOUNT KEY".into()); }
        Ok(js_s(&j["client_email"]))
    }
    fn missing(&self) -> Option<String> {
        match self.kind.as_str() {
            "gdrive" => {
                if self.sa() {
                    if let Err(e) = self.sa_key() { return Some(e); }
                    return if self.s("folderId").is_some() { None } else { Some("NO FOLDER ID".into()) };
                }
                if self.s("clientId").is_none() && !self.builtin_gdrive { return Some("NO CLIENT ID".into()); }
                if self.s("clientId").is_some() && self.s("clientSecret").is_none() { return Some("NO CLIENT SECRET".into()); }
                None
            }
            "onedrive" => if self.s("clientId").is_some() { None } else { Some("NO CLIENT ID".into()) },
            _ => if self.s("appKey").is_some() { None } else { Some("NO APP KEY".into()) },
        }
    }
    fn tokens(&self) -> Value {
        let mut t = self.token_file.as_ref().and_then(|f| std::fs::read_to_string(f).ok()).and_then(|x| serde_json::from_str::<Value>(&x).ok()).unwrap_or(json!({}));
        let id = js_s(&self.l["id"]).to_uppercase().replace('-', "_");
        if let Some(r) = self.env.get(&format!("QLX_LOCATION_{id}_REFRESH_TOKEN")).filter(|v| !v.is_empty()) {
            if !truthy(&t["refresh"]) { t = json!({ "refresh": r }); }
        }
        t
    }
    fn connected(&self) -> bool { if self.sa() { self.missing().is_none() } else { truthy(&self.tokens()["refresh"]) } }
    fn ready(&self) -> Option<String> { self.missing().or_else(|| Some(NOT_BUILT.into())) }
    fn where_(&self) -> String {
        match self.kind.as_str() {
            "gdrive" => if self.sa() { format!("Google Drive: folder {} (service account)", self.s("folderId").unwrap_or_else(|| "?".into())) } else { format!("Google Drive: My Drive/{}", self.s("folder").unwrap_or_else(|| "QLX".into())) },
            "onedrive" => match self.s("folder") { None => "OneDrive: Apps folder".into(), Some(f) => format!("OneDrive: {f}") },
            _ => {
                let d = self.s("folder").unwrap_or_default().split(|c| c == '\\' || c == '/').filter(|x| !x.is_empty()).collect::<Vec<_>>().join("/");
                format!("Dropbox: Apps folder{}", if d.is_empty() { String::new() } else { format!("/{d}") })
            }
        }
    }
    fn auth_info(&self) -> Value {
        if self.sa() { return json!({ "connected": self.connected(), "account": self.sa_key().ok(), "serviceAccount": true }); }
        let mut o = json!({ "connected": self.connected(), "account": self.tokens().get("account").filter(|v| truthy(v)).cloned().unwrap_or(Value::Null) });
        if self.kind == "gdrive" && self.builtin_gdrive && self.s("clientId").is_none() { o["builtinClient"] = json!(true); }
        o
    }
    fn disconnect(&self) {
        if self.sa() { return; }
        if let Some(f) = &self.token_file { let _ = std::fs::remove_file(f); }
    }
}

impl Backend {
    fn where_(&self) -> String {
        match self {
            Backend::Folder { dir, .. } => dir.display().to_string(),
            Backend::S3 { client, p } => format!("s3://{}/{p}", client.bucket),
            Backend::Oauth(o) => o.where_(),
        }
    }
    fn ready(&self) -> Option<String> {
        match self {
            Backend::Folder { dir, root } => if root.as_ref().unwrap_or(dir).exists() { None } else { Some("NOT FOUND".into()) },
            Backend::S3 { client, .. } => if client.bucket.is_empty() { Some("NO BUCKET".into()) } else { None },
            Backend::Oauth(o) => o.ready(),
        }
    }
    fn list(&self) -> Result<Vec<FileInfo>, LErr> {
        match self {
            Backend::Folder { dir, root } => {
                let rd = match std::fs::read_dir(dir) {
                    Ok(r) => r,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound && root.is_some() => return Ok(vec![]),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(errc(format!("ENOENT: no such file or directory, scandir '{}'", dir.display()), "ENOENT")),
                    Err(e) => return Err(errc(e.to_string(), "EIO")),
                };
                let mut out = vec![];
                for e in rd.filter_map(|e| e.ok()) {
                    let name = e.file_name().to_string_lossy().to_string();
                    if !is_show_file(&name) { continue; }
                    let m = e.metadata().map_err(|x| errc(x.to_string(), "EIO"))?;
                    let ms = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0.0, |d| d.as_millis() as f64);
                    out.push(FileInfo { name, size: m.len(), modified: crate::util::iso(ms) });
                }
                Ok(out)
            }
            Backend::S3 { client, p } => {
                let objs = client.list(p).map_err(|e| errc(e.message.clone(), &e.code))?;
                Ok(objs.into_iter().map(|o| FileInfo { name: o.key[p.len().min(o.key.len())..].to_string(), size: o.size, modified: crate::util::iso(o.modified_ms) }).filter(|f| is_show_file(&f.name)).collect())
            }
            Backend::Oauth(_) => Err(errc(NOT_BUILT, "NOT_SUPPORTED")),
        }
    }
    fn read(&self, name: &str) -> Result<Vec<u8>, LErr> {
        match self {
            Backend::Folder { dir, .. } => std::fs::read(dir.join(name)).map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { errc(format!("ENOENT: no such file or directory, open '{}'", dir.join(name).display()), "ENOENT") } else { errc(e.to_string(), "EIO") }),
            Backend::S3 { client, p } => client.get(&format!("{p}{name}")).map_err(|e| errc(e.message.clone(), &e.code)),
            Backend::Oauth(_) => Err(errc(NOT_BUILT, "NOT_SUPPORTED")),
        }
    }
    fn write(&self, name: &str, body: &[u8]) -> Result<(), LErr> {
        match self {
            Backend::Folder { dir, root } => {
                if root.is_some() { std::fs::create_dir_all(dir).map_err(|e| errc(e.to_string(), "EIO"))?; }
                let tmp = dir.join(format!(".{name}.{}.tmp", std::process::id()));
                std::fs::write(&tmp, body).map_err(|e| errc(e.to_string(), "EIO"))?;
                std::fs::rename(&tmp, dir.join(name)).map_err(|e| errc(e.to_string(), "EIO"))
            }
            Backend::S3 { client, p } => client.put(&format!("{p}{name}"), body).map_err(|e| errc(e.message.clone(), &e.code)),
            Backend::Oauth(_) => Err(errc(NOT_BUILT, "NOT_SUPPORTED")),
        }
    }
}

pub struct Item { pub id: String, pub kind: String, pub label: String, pub sync: Option<String>, pub probe: Option<String>, backend: Backend }

fn kind_label(k: &str) -> &'static str { match k { "folder" => "FOLDER", "s3" => "S3", "gdrive" => "GOOGLE DRIVE", "onedrive" => "ONEDRIVE", _ => "DROPBOX" } }

/// Fields per kind, for SETUP > LOCATIONS (and its checks). secret: never sent back to the panel.
fn fields() -> Value {
    json!({
        "folder": [{ "key": "path", "label": "PATH", "required": true }],
        "s3": [{ "key": "bucket", "label": "BUCKET", "required": true }, { "key": "prefix", "label": "PREFIX" }, { "key": "region", "label": "REGION" }, { "key": "endpoint", "label": "ENDPOINT" },
            { "key": "profile", "label": "AWS PROFILE" }, { "key": "accessKeyId", "label": "ACCESS KEY ID" }, { "key": "secretAccessKey", "label": "SECRET ACCESS KEY", "secret": true }],
        "gdrive": [{ "key": "clientId", "label": "CLIENT ID", "required": true, "unless": "keyFile", "builtin": true, "advanced": true },
            { "key": "clientSecret", "label": "CLIENT SECRET", "secret": true, "required": true, "unless": "keyFile", "builtin": true, "advanced": true },
            { "key": "folder", "label": "FOLDER", "advanced": true }, { "key": "keyFile", "label": "SERVICE ACCOUNT KEY FILE", "advanced": true },
            { "key": "folderId", "label": "FOLDER ID", "requiredWith": "keyFile", "advanced": true }],
        "onedrive": [{ "key": "clientId", "label": "APPLICATION ID", "required": true }, { "key": "tenant", "label": "TENANT" }, { "key": "folder", "label": "FOLDER" }],
        "dropbox": [{ "key": "appKey", "label": "APP KEY", "required": true }, { "key": "folder", "label": "FOLDER" }],
    })
}
fn kind_fields(kind: &str) -> Vec<Value> { fields()[kind].as_array().cloned().unwrap_or_default() }
fn allowed(kind: &str) -> Vec<String> {
    let mut v: Vec<String> = ["id", "kind", "label", "probe"].iter().map(|s| s.to_string()).collect();
    v.extend(kind_fields(kind).iter().map(|f| f["key"].as_str().unwrap_or("").to_string()));
    v
}
fn secret_keys(kind: &str) -> Vec<String> { kind_fields(kind).iter().filter(|f| f["secret"] == true).map(|f| f["key"].as_str().unwrap_or("").to_string()).collect() }

struct St {
    items: Vec<Arc<Item>>, problems: Vec<String>, sync_folder: String, local_folder: Option<String>, autosave: Option<String>,
}

pub struct Locations {
    env: Env, dir: Option<PathBuf>, pub token_dir: Option<PathBuf>, st: Mutex<St>,
    probes: Mutex<HashMap<String, (bool, Instant)>>, probe_ttl: Duration, warn: Box<dyn Fn(&str) + Send + Sync>,
    builtin_gdrive: bool, platform: String,
}

impl Locations {
    pub fn new(env: Env, dir: Option<PathBuf>, warn: Box<dyn Fn(&str) + Send + Sync>) -> Self {
        let builtin_gdrive = (env.get("QLX_GDRIVE_CLIENT_ID").map_or(false, |v| !v.trim().is_empty()) && env.get("QLX_GDRIVE_CLIENT_SECRET").map_or(false, |v| !v.trim().is_empty()))
            || env.get("QLX_OAUTH_CLIENTS").and_then(|f| std::fs::read_to_string(f).ok()).and_then(|t| serde_json::from_str::<Value>(&t).ok())
                .map_or(false, |j| ["clientId", "clientSecret"].iter().all(|k| j["gdrive"][*k].as_str().map_or(false, |s| !s.trim().is_empty())));
        let l = Self {
            token_dir: dir.as_ref().map(|d| d.join(".locations")), dir, env, builtin_gdrive,
            st: Mutex::new(St { items: vec![], problems: vec![], sync_folder: SYNC_FOLDER_DEFAULT.into(), local_folder: None, autosave: None }),
            probes: Mutex::new(HashMap::new()), probe_ttl: Duration::from_secs(60), warn,
            platform: std::env::consts::OS.to_string(),
        };
        l.load();
        l
    }
    pub fn load(&self) {
        let c = locations_config(&self.env, self.dir.as_deref());
        for p in &c.problems { (self.warn)(&format!("locations: {p}")); }
        let configured: Vec<Arc<Item>> = c.locations.iter().filter_map(|l| self.make(l)).collect();
        let taken: HashSet<String> = configured.iter().map(|x| x.id.clone()).collect();
        let found: Vec<Arc<Item>> = if c.detect {
            detect_sync_folders(&self.env, &self.platform, &c.sync_folder).into_iter().filter(|l| !taken.contains(l["id"].as_str().unwrap_or(""))).filter_map(|l| self.make(&l)).collect()
        } else { vec![] };
        let mut items = configured;
        items.extend(found);
        *self.st.lock().unwrap() = St { items, problems: c.problems, sync_folder: c.sync_folder, local_folder: c.local_folder, autosave: c.autosave };
        self.probes.lock().unwrap().clear();
    }
    fn make(&self, l: &Map<String, Value>) -> Option<Arc<Item>> {
        let id = js_s(&l["id"]);
        let kind = l.get("kind").and_then(|k| k.as_str()).unwrap_or("").to_string();
        let s = |k: &str| l.get(k).filter(|v| truthy(v)).map(js_s);
        let built: Result<Backend, String> = match kind.as_str() {
            "folder" => match s("path") { Some(p) => Ok(Backend::Folder { dir: PathBuf::from(p), root: s("root").map(PathBuf::from) }), None => Err("no path".into()) },
            "s3" => {
                let region = s("region").unwrap_or_else(|| "us-east-1".into());
                let endpoint = s("endpoint").unwrap_or_default().trim_end_matches('/').to_string();
                let bucket = s("bucket").unwrap_or_default();
                let path_style = match l.get("pathStyle") { Some(Value::Bool(b)) => *b, Some(v) if !v.is_null() => truthy(v), _ => !endpoint.is_empty() || bucket.contains('.') };
                let mut chain = CredentialChain::new(self.env.clone(), &region, s("profile"));
                if let (Some(k), Some(sec)) = (s("accessKeyId"), s("secretAccessKey")) {
                    chain = chain.with_fixed(Credentials { access_key_id: k, secret_access_key: sec, session_token: s("sessionToken"), expires_ms: f64::INFINITY });
                }
                let client_region = s("region").or_else(|| self.env.get("AWS_REGION").cloned()).unwrap_or_else(|| "us-east-1".into());
                let prefix = s("prefix").unwrap_or_default().trim_matches('/').to_string();
                let p = if prefix.is_empty() { String::new() } else { format!("{prefix}/") };
                Ok(Backend::S3 { client: S3Store::new(&bucket, &client_region, &endpoint, path_style, chain), p })
            }
            _ => Ok(Backend::Oauth(Oauth { kind: kind.clone(), l: l.clone(), token_file: self.token_dir.as_ref().map(|d| d.join(format!("{id}.json"))), env: self.env.clone(), builtin_gdrive: self.builtin_gdrive })),
        };
        match built {
            Ok(backend) => Some(Arc::new(Item {
                id: id.clone(), kind: kind.clone(), label: s("label").unwrap_or_else(|| kind_label(&kind).to_string()).to_uppercase().chars().take(40).collect(),
                sync: s("sync"), probe: s("probe"), backend,
            })),
            Err(e) => { if s("probe").is_none() { (self.warn)(&format!("locations: {id}: {e}")); } None }
        }
    }
    pub fn problems(&self) -> Vec<String> { self.st.lock().unwrap().problems.clone() }
    pub fn local_folder(&self) -> Option<String> { self.st.lock().unwrap().local_folder.clone() }
    pub fn autosave(&self) -> Option<String> { self.st.lock().unwrap().autosave.clone() }
    pub fn get(&self, id: &str) -> Option<Arc<Item>> { self.st.lock().unwrap().items.iter().find(|x| x.id == id).cloned() }
    pub fn config_file(&self) -> Option<PathBuf> {
        self.env.get("QLX_LOCATIONS_FILE").filter(|v| !v.is_empty()).map(PathBuf::from).or_else(|| self.dir.as_ref().map(|d| d.join("locations.json")))
    }
    fn reachable_key(&self, key: &str, probe_spec: &Option<String>) -> bool {
        let Some(spec) = probe_spec else { return true };
        if let Some((ok, at)) = self.probes.lock().unwrap().get(key) { if at.elapsed() < self.probe_ttl { return *ok; } }
        let ok = probe(spec, Duration::from_millis(2500));
        self.probes.lock().unwrap().insert(key.into(), (ok, Instant::now()));
        ok
    }
    fn reachable(&self, x: &Item) -> bool { self.reachable_key(&x.id, &x.probe) }
    fn info(&self, x: &Item) -> Value {
        if !self.reachable(x) { return json!({ "id": x.id, "hidden": true }); }
        let why = x.backend.ready();
        let (auth, signin) = match &x.backend {
            Backend::Oauth(o) => (Some(o.auth_info()), if o.missing().is_some() { json!("config") } else if o.sa() { Value::Null } else { json!("oauth") }),
            _ => (None, Value::Null),
        };
        let mut o = json!({ "id": x.id, "kind": x.kind, "label": x.label, "sync": x.sync, "where": x.backend.where_(), "available": why.is_none(), "reason": why, "signin": signin });
        if let Some(a) = auth { o["auth"] = a; }
        o
    }
    /// Every location that can be used or set up here. One whose probe isn't answering is left out.
    pub fn list(&self) -> Vec<Value> {
        let items = self.st.lock().unwrap().items.clone();
        items.iter().map(|x| self.info(x)).filter(|i| i["hidden"] != true).collect()
    }
    fn use_(&self, id: &str) -> Result<Arc<Item>, LErr> {
        let x = self.get(id).ok_or_else(|| err("NO SUCH LOCATION"))?;
        let i = self.info(&x);
        if i["hidden"] == true { return Err(err("NO SUCH LOCATION")); }
        if let Some(why) = x.backend.ready() { return Err(err(why)); }
        Ok(x)
    }
    pub fn files(&self, id: &str) -> Result<Vec<Value>, LErr> {
        let x = self.use_(id)?;
        let mut v = x.backend.list()?;
        v.sort_by(|a, b| b.modified.cmp(&a.modified));
        Ok(v.into_iter().map(|f| json!({ "name": f.name, "size": f.size, "modified": f.modified })).collect())
    }
    /// Write a show. An existing file needs `replace` (else code EXISTS).
    pub fn save(&self, id: &str, name: &str, doc: &Value, replace: bool) -> Result<Value, LErr> {
        let file = show_file_name(name).ok_or_else(|| err("NAME REQUIRED"))?;
        let x = self.use_(id)?;
        if !replace && x.backend.list()?.iter().any(|f| f.name == file) { return Err(err("EXISTS")); }
        let mut buf = Vec::new();
        {
            use serde::Serialize;
            let fmt = serde_json::ser::PrettyFormatter::with_indent(b" ");
            let mut ser = serde_json::Serializer::with_formatter(&mut buf, fmt);
            doc.serialize(&mut ser).map_err(|e| err(e.to_string()))?;
        }
        x.backend.write(&file, &buf)?;
        Ok(json!({ "file": file, "label": x.label, "where": x.backend.where_() }))
    }
    pub fn open(&self, id: &str, name: &str) -> Result<Value, LErr> {
        if !is_show_file(name) { return Err(err("NO SUCH FILE")); }
        let x = self.use_(id)?;
        let buf = x.backend.read(name)?;
        serde_json::from_slice(&buf).map_err(|_| err("NOT A SHOW FILE"))
    }
    pub fn read(&self, id: &str, name: &str) -> Result<Vec<u8>, LErr> {
        if !is_show_file(name) { return Err(err("NO SUCH FILE")); }
        self.use_(id)?.backend.read(name)
    }
    fn oauth(&self, id: &str) -> Result<Arc<Item>, LErr> {
        let x = self.get(id).ok_or_else(|| err("NO SUCH LOCATION"))?;
        match &x.backend {
            Backend::Oauth(o) => { if let Some(m) = o.missing() { return Err(err(m)); } }
            _ => return Err(err("NO SIGN-IN FOR THIS LOCATION")),
        }
        Ok(x)
    }
    pub fn connect(&self, id: &str) -> Result<Value, LErr> {
        let x = self.oauth(id)?;
        if let Backend::Oauth(o) = &x.backend { if o.sa() { return Err(err("SERVICE ACCOUNT: NO SIGN-IN NEEDED")); } }
        Err(errc(NOT_BUILT, "NOT_SUPPORTED"))
    }
    pub fn finish(&self, id: &str, _code: &Value) -> Result<Value, LErr> {
        let _ = self.oauth(id)?;
        Err(err("NOTHING TO FINISH"))
    }
    pub fn disconnect(&self, id: &str) -> Result<Value, LErr> {
        let x = self.oauth(id)?;
        if let Backend::Oauth(o) = &x.backend { o.disconnect(); return Ok(o.auth_info()); }
        Ok(Value::Null)
    }

    // ---- config editing (SETUP > LOCATIONS, Setup PIN). The file keeps "env:" values as written. ----
    fn read_config(&self) -> Result<(Option<PathBuf>, Map<String, Value>), LErr> {
        let file = self.config_file();
        let mut j = Value::Object(Map::new());
        if let Some(f) = file.as_ref().filter(|f| f.exists()) {
            j = std::fs::read_to_string(f).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).ok_or_else(|| err("LOCATIONS.JSON CAN'T BE READ: FIX OR REMOVE IT"))?;
        }
        let mut m = match j { Value::Array(a) => { let mut m = Map::new(); m.insert("locations".into(), Value::Array(a)); m } Value::Object(m) => m, _ => Map::new() };
        if !m.get("locations").map_or(false, |l| l.is_array()) { m.insert("locations".into(), json!([])); }
        Ok((file, m))
    }
    fn write_config(&self, j: &Map<String, Value>) -> Result<(), LErr> {
        let file = self.config_file().ok_or_else(|| err("NO CONFIG FOLDER"))?;
        if let Some(d) = file.parent() { let _ = std::fs::create_dir_all(d); }
        let tmp = PathBuf::from(format!("{}.{}.tmp", file.display(), std::process::id()));
        let text = format!("{}\n", serde_json::to_string_pretty(&Value::Object(j.clone())).map_err(|e| err(e.to_string()))?);
        std::fs::write(&tmp, text).map_err(|e| errc(e.to_string(), "EIO"))?;
        #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)); }
        std::fs::rename(&tmp, &file).map_err(|e| errc(e.to_string(), "EIO"))?;
        self.load();
        Ok(())
    }
    /// What SETUP shows: config entries with secrets masked, the ones from QLX_LOCATIONS (read only), sync folders found.
    pub fn config_view_shown(&self) -> Result<Value, LErr> {
        let mut v = self.config_view()?;
        let locs: Vec<Value> = v["locations"].as_array().cloned().unwrap_or_default();
        let kept: Vec<Value> = locs.into_iter().filter(|l| {
            let probe = l.get("probe").filter(|p| truthy(p)).map(js_s);
            if probe.is_none() { return true; }
            let id = js_s(&l["id"]).to_lowercase();
            match self.get(&id) { Some(x) => self.reachable(&x), None => self.reachable_key(&format!("_cfg:{}", js_s(&l["id"])), &probe) }
        }).collect();
        let env: Vec<Value> = v["fromEnv"].as_array().cloned().unwrap_or_default().into_iter().filter(|x| self.get(x["id"].as_str().unwrap_or("")).map_or(true, |i| self.reachable(&i))).collect();
        v["locations"] = Value::Array(kept);
        v["fromEnv"] = Value::Array(env);
        Ok(v)
    }
    fn config_view(&self) -> Result<Value, LErr> {
        let (file, j) = self.read_config()?;
        let locs: Vec<Value> = j["locations"].as_array().cloned().unwrap_or_default();
        let (sync_folder, local_folder, autosave, items) = { let s = self.st.lock().unwrap(); (s.sync_folder.clone(), s.local_folder.clone(), s.autosave.clone(), s.items.clone()) };
        let mask = |l: &Value| -> Value {
            let kind = js_s(&l["kind"]);
            let sk = secret_keys(&kind);
            let mut o = Map::new();
            for (k, v) in l.as_object().cloned().unwrap_or_default() {
                let masked = sk.contains(&k) && !v.as_str().map_or(false, |s| s.starts_with("env:"));
                o.insert(k, if masked { json!("") } else { v });
            }
            let mut set = Map::new();
            for k in &sk { if truthy(&l[k.as_str()]) { set.insert(k.clone(), json!(true)); } }
            o.insert("secretSet".into(), Value::Object(set));
            Value::Object(o)
        };
        let file_ids: HashSet<String> = locs.iter().map(|l| js_s(&l["id"]).to_lowercase()).collect();
        let env_on = |k: &str| self.env.get(k).map_or(false, |v| !v.is_empty());
        let detect = match j.get("detect") { Some(v) if !v.is_null() => v.clone(), _ => json!(self.env.get("QLX_LOCATIONS_DETECT").filter(|v| !v.is_empty()).map_or(true, |v| v != "0")) };
        let builtin: Map<String, Value> = if self.builtin_gdrive { [("gdrive".to_string(), json!(true))].into_iter().collect() } else { Map::new() };
        let detected: Vec<Value> = detect_sync_folders(&self.env, &self.platform, &sync_folder).into_iter().map(|l| json!({ "id": l["id"], "sync": l["sync"], "label": l["label"], "path": l["path"] })).collect();
        Ok(json!({
            "file": file.map(|f| f.display().to_string()), "detect": detect, "kinds": fields(), "builtin": builtin,
            "syncFolder": sync_folder, "syncFolderDefault": SYNC_FOLDER_DEFAULT, "syncFolderFromEnv": j.get("syncFolder").map_or(true, |v| v.is_null()) && env_on("QLX_SYNC_FOLDER"),
            "localFolder": local_folder, "localFolderFromEnv": j.get("localFolder").map_or(true, |v| v.is_null()) && env_on("QLX_LOCAL_FOLDER"),
            "autosave": autosave, "autosaveFromEnv": j.get("autosave").map_or(true, |v| v.is_null()) && env_on("QLX_AUTOSAVE_LOCATION"),
            "locations": locs.iter().filter(|l| l.is_object()).map(mask).collect::<Vec<_>>(),
            "fromEnv": items.iter().filter(|x| x.sync.is_none() && !file_ids.contains(&x.id)).map(|x| json!({ "id": x.id, "kind": x.kind, "label": x.label })).collect::<Vec<_>>(),
            "detected": detected,
        }))
    }
    /// A config entry from the panel: known fields only, trimmed; a blank secret keeps the one already saved.
    fn clean(&self, raw: &Value, prev: Option<&Value>) -> Result<Map<String, Value>, LErr> {
        let kind = { let k = js_s(&raw["kind"]); if truthy(&raw["kind"]) { k } else if let Some(p) = prev.filter(|p| truthy(&p["kind"])) { js_s(&p["kind"]) } else { String::new() } };
        if !KINDS.contains(&kind.as_str()) { return Err(err("PICK A TYPE")); }
        let keep = allowed(&kind);
        let mut l = Map::new();
        l.insert("kind".into(), json!(kind));
        if let Some(o) = raw.as_object() {
            for (k, v) in o {
                if keep.contains(k) && k != "kind" && !v.is_null() && !js_s(v).trim().is_empty() {
                    l.insert(k.clone(), json!(js_s(v).trim().chars().take(500).collect::<String>()));
                }
            }
        }
        for k in secret_keys(&kind) {
            let cleared = match &raw["clear"] { Value::Array(a) => a.iter().any(|x| x.as_str() == Some(k.as_str())), Value::String(s) => s.contains(k.as_str()), _ => false };
            if !l.get(&k).map_or(false, truthy) {
                if let Some(pv) = prev.map(|p| &p[k.as_str()]).filter(|v| truthy(v)) { if !cleared { l.insert(k.clone(), pv.clone()); } }
            }
        }
        let has = |l: &Map<String, Value>, k: &str| l.get(k).map_or(false, truthy);
        for f in kind_fields(&kind) {
            let key = f["key"].as_str().unwrap_or("");
            let label = f["label"].as_str().unwrap_or("");
            let builtin_ok = f["builtin"] == true && (kind == "gdrive" && self.builtin_gdrive) && !has(&l, "clientId");
            let unless_ok = f["unless"].as_str().map_or(false, |u| has(&l, u));
            if f["required"] == true && !has(&l, key) && !unless_ok && !builtin_ok { return Err(err(format!("{label} REQUIRED"))); }
            if let Some(rw) = f["requiredWith"].as_str() { if has(&l, rw) && !has(&l, key) { return Err(err(format!("{label} REQUIRED"))); } }
        }
        if let Some(p) = l.get("probe").and_then(|p| p.as_str()) {
            let low = p.to_lowercase();
            let nows = !p.chars().any(|c| c.is_whitespace());
            let ok = nows && ((low.starts_with("tcp://") && { let r = &p[6..]; !r.starts_with('/') && r.split('/').next().and_then(|hp| hp.rsplit_once(':')).map_or(false, |(h, port)| !h.is_empty() && !port.is_empty() && port.chars().all(|c| c.is_ascii_digit())) && !r.split('/').next().unwrap_or("").is_empty() })
                || (low.starts_with("dns:") && p.len() > 4) || ((low.starts_with("http://") || low.starts_with("https://")) && p.len() > if low.starts_with("https") { 8 } else { 7 }));
            if !ok { return Err(err("PROBE: tcp://host:port, dns:host OR http(s)://\u{2026}")); }
        }
        if let Some(lab) = l.get("label").and_then(|v| v.as_str()).map(|s| s.chars().take(40).collect::<String>()) { l.insert("label".into(), json!(lab)); }
        l.shift_remove("id");
        Ok(l)
    }
    pub fn edit_config(&self, b: &Value) -> Result<Value, LErr> {
        let (_, mut j) = self.read_config()?;
        let op = b["op"].as_str().unwrap_or("");
        let id = if b["id"].is_null() { None } else { Some(js_s(&b["id"]).to_lowercase()) };
        let idx = |j: &Map<String, Value>, i: &str| j["locations"].as_array().and_then(|a| a.iter().position(|l| js_s(&l["id"]).to_lowercase() == i));
        match op {
            "detect" => { j.insert("detect".into(), json!(truthy(&b["detect"]))); self.write_config(&j)?; Ok(json!({ "ok": true })) }
            "syncFolder" => {
                let v = if b["syncFolder"].is_null() { String::new() } else { js_s(&b["syncFolder"]).trim().to_string() };
                if v.is_empty() || v == SYNC_FOLDER_DEFAULT { j.shift_remove("syncFolder"); }
                else if sync_folder_parts(&v).is_none() { return Err(errc("FOLDER: 1 TO 4 NAMES, NO DRIVE LETTER OR ..", "BAD_FOLDER")); }
                else { j.insert("syncFolder".into(), json!(v)); }
                self.write_config(&j)?;
                Ok(json!({ "ok": true, "syncFolder": self.st.lock().unwrap().sync_folder.clone() }))
            }
            "localFolder" => {
                let v = if b["localFolder"].is_null() { String::new() } else { js_s(&b["localFolder"]).trim().to_string() };
                if v.is_empty() { j.shift_remove("localFolder"); }
                else if !local_folder_ok(&v) { return Err(errc("LOCAL FOLDER: A FULL FOLDER PATH", "BAD_FOLDER")); }
                else { j.insert("localFolder".into(), json!(v)); }
                self.write_config(&j)?;
                Ok(json!({ "ok": true, "localFolder": self.local_folder() }))
            }
            "autosave" => {
                let v = if b["autosave"].is_null() { String::new() } else { js_s(&b["autosave"]).trim().to_lowercase() };
                if v.is_empty() { j.shift_remove("autosave"); }
                else if self.get(&v).is_none() { return Err(err("NO SUCH LOCATION")); }
                else { j.insert("autosave".into(), json!(v)); }
                self.write_config(&j)?;
                Ok(json!({ "ok": true, "autosave": self.autosave() }))
            }
            "remove" => {
                let want = id.clone().unwrap_or_default();
                let i = idx(&j, &want).ok_or_else(|| err("NO SUCH LOCATION"))?;
                let lid = js_s(&j["locations"][i]["id"]);
                if let Some(x) = self.get(&lid) { if let Backend::Oauth(o) = &x.backend { o.disconnect(); } }
                if j.get("autosave").and_then(|a| a.as_str()) == Some(lid.to_lowercase().as_str()) { j.shift_remove("autosave"); }
                j.get_mut("locations").and_then(|l| l.as_array_mut()).map(|a| a.remove(i));
                self.write_config(&j)?;
                Ok(json!({ "ok": true, "id": want }))
            }
            "add" | "edit" => {
                let loc = &b["loc"];
                let prev_i = if op == "edit" { let want = id.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| js_s(&loc["id"])); idx(&j, &want) } else { None };
                if op == "edit" && prev_i.is_none() { return Err(err("NO SUCH LOCATION")); }
                let prev = prev_i.map(|i| j["locations"][i].clone());
                let l = self.clean(loc, prev.as_ref())?;
                let new_id = if let Some(p) = &prev { js_s(&p["id"]) } else {
                    let seed = if truthy(&loc["id"]) { js_s(&loc["id"]) } else if let Some(lab) = l.get("label").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) { lab.to_string() } else { js_s(&l["kind"]) };
                    let mut s = String::new();
                    let mut dash = false;
                    for c in seed.to_lowercase().chars() { if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' { s.push(c); dash = false; } else if !dash { s.push('-'); dash = true; } }
                    let s: String = s.trim_matches('-').chars().take(24).collect();
                    let base = if s.is_empty() { js_s(&l["kind"]) } else { s };
                    let mut taken: HashSet<String> = j["locations"].as_array().map(|a| a.iter().map(|x| js_s(&x["id"]).to_lowercase()).collect()).unwrap_or_default();
                    taken.extend(self.st.lock().unwrap().items.iter().map(|x| x.id.clone()));
                    let mut nid = base.clone();
                    let mut n = 2;
                    while taken.contains(&nid) { nid = format!("{base}-{n}"); n += 1; }
                    nid
                };
                let keep = allowed(&js_s(&l["kind"]));
                let mut entry = Map::new();
                entry.insert("id".into(), json!(new_id));
                for (k, v) in &l { entry.insert(k.clone(), v.clone()); }
                if let Some(p) = prev.as_ref().and_then(|p| p.as_object()) { for (k, v) in p { if !keep.contains(k) && k != "kind" { entry.insert(k.clone(), v.clone()); } } }
                let arr = j.get_mut("locations").and_then(|l| l.as_array_mut()).unwrap();
                match prev_i { Some(i) => arr[i] = Value::Object(entry), None => arr.push(Value::Object(entry)) }
                self.write_config(&j)?;
                Ok(json!({ "ok": true, "id": new_id }))
            }
            _ => Err(err("UNKNOWN OP")),
        }
    }
    /// TEST before saving: reachable, configured, and a listing.
    pub fn test(&self, raw: &Value, id: Option<&str>) -> Result<Value, LErr> {
        let (_, j) = self.read_config()?;
        let prev = id.and_then(|i| j["locations"].as_array().and_then(|a| a.iter().find(|l| js_s(&l["id"]).to_lowercase() == i)).cloned());
        let l = self.clean(raw, prev.as_ref())?;
        let tid = id.unwrap_or("_test").to_string();
        let mut t = Map::new();
        t.insert("id".into(), json!(tid));
        for (k, v) in &l { t.insert(k.clone(), deref(v, &self.env)); }
        t.insert("id".into(), json!(tid));
        let x = self.make(&t).ok_or_else(|| err("CAN'T BUILD THAT LOCATION"))?;
        if !self.reachable_key(&format!("_test:{tid}"), &x.probe) { return Ok(json!({ "ok": false, "message": "PROBE NOT ANSWERING" })); }
        if let Some(why) = x.backend.ready() {
            let ok = why == "NOT CONNECTED";
            return Ok(json!({ "ok": ok, "message": if ok { "CONFIG OK \u{b7} CONNECT AFTER SAVE".to_string() } else { why }, "where": x.backend.where_() }));
        }
        match x.backend.list() {
            Ok(files) => Ok(json!({ "ok": true, "message": format!("OK \u{b7} {} SHOW{}", files.len(), if files.len() == 1 { "" } else { "S" }), "where": x.backend.where_() })),
            Err(e) => Ok(json!({ "ok": false, "message": e.message.to_uppercase().chars().take(160).collect::<String>() })),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("qlx-loc-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn names_and_folders() {
        assert_eq!(show_file_name("My Show: 1/2").as_deref(), Some("My Show- 1-2.qlx.json"));
        assert_eq!(show_file_name("a.QLX.JSON").as_deref(), Some("a.qlx.json"));
        assert_eq!(show_file_name("  ..x..  ").as_deref(), Some("x.qlx.json"));
        assert_eq!(show_file_name("!!!"), None);
        assert!(is_show_file("a.qlx.json") && !is_show_file(".a.qlx.json") && !is_show_file("a/b.qlx.json"));
        assert_eq!(sync_folder_parts("a\\b").unwrap(), vec!["a", "b"]);
        assert!(sync_folder_parts("../x").is_none() && sync_folder_parts("C:\\x").is_none() && sync_folder_parts("a/b/c/d/e").is_none());
        assert!(local_folder_ok("/srv/qlx") && local_folder_ok("C:\\QLX") && local_folder_ok("\\\\srv\\share\\x"));
        assert!(!local_folder_ok("rel") && !local_folder_ok("/a/../b") && !local_folder_ok("/a?b"));
    }

    #[test]
    fn folder_location_saves_lists_and_edits_config() {
        let dir = tmp("cfg");
        let share = dir.join("share");
        let mut env = Env::new();
        env.insert("QLX_LOCATIONS_DETECT".into(), "0".into());
        let l = Locations::new(env, Some(dir.clone()), Box::new(|_| {}));
        let r = l.edit_config(&json!({ "op": "add", "loc": { "kind": "folder", "label": "Show share", "path": share.display().to_string() } })).unwrap();
        assert_eq!(r["id"], "show-share");
        // the folder isn't there yet
        assert_eq!(l.files("show-share").unwrap_err().message, "NOT FOUND");
        std::fs::create_dir_all(&share).unwrap();
        let doc = json!({ "name": "x", "a": [1, 2] });
        let s = l.save("show-share", "Night 1", &doc, false).unwrap();
        assert_eq!(s["file"], "Night 1.qlx.json");
        assert_eq!(l.save("show-share", "Night 1", &doc, false).unwrap_err().code, "EXISTS");
        assert!(l.save("show-share", "Night 1", &doc, true).is_ok());
        assert_eq!(l.files("show-share").unwrap().len(), 1);
        assert_eq!(l.open("show-share", "Night 1.qlx.json").unwrap(), doc);
        assert_eq!(std::fs::read_to_string(share.join("Night 1.qlx.json")).unwrap(), "{\n \"name\": \"x\",\n \"a\": [\n  1,\n  2\n ]\n}");
        assert_eq!(l.open("show-share", "../x").unwrap_err().message, "NO SUCH FILE");
        // secrets are masked in the view and kept on edit
        l.edit_config(&json!({ "op": "add", "loc": { "kind": "s3", "id": "net", "bucket": "b", "secretAccessKey": "SECRET" } })).unwrap();
        let v = l.config_view().unwrap();
        let net = v["locations"].as_array().unwrap().iter().find(|x| x["id"] == "net").unwrap().clone();
        assert_eq!(net["secretAccessKey"], "");
        assert_eq!(net["secretSet"]["secretAccessKey"], true);
        l.edit_config(&json!({ "op": "edit", "id": "net", "loc": { "kind": "s3", "bucket": "b2" } })).unwrap();
        assert!(std::fs::read_to_string(dir.join("locations.json")).unwrap().contains("SECRET"));
        assert_eq!(l.edit_config(&json!({ "op": "autosave", "autosave": "nope" })).unwrap_err().message, "NO SUCH LOCATION");
        l.edit_config(&json!({ "op": "autosave", "autosave": "show-share" })).unwrap();
        assert_eq!(l.autosave().as_deref(), Some("show-share"));
        l.edit_config(&json!({ "op": "remove", "id": "show-share" })).unwrap();
        assert_eq!(l.autosave(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_folders_are_found() {
        let home = tmp("home");
        std::fs::create_dir_all(home.join("Google Drive")).unwrap();
        let mut env = Env::new();
        env.insert("HOME".into(), home.display().to_string());
        let f = detect_sync_folders(&env, "linux", "QLX");
        assert_eq!(f.len(), 1);
        assert_eq!(f[0]["id"], "gdrive-sync");
        assert!(f[0]["path"].as_str().unwrap().ends_with("Google Drive/QLX"));
        let _ = std::fs::remove_dir_all(&home);
    }
}
