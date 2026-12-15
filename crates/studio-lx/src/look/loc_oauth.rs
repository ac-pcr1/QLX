//! Cloud locations that sign in: Google Drive (a person's account by device flow, or a service account), OneDrive
//! (Microsoft Graph, device flow) and Dropbox (PKCE, code pasted back). Port of the OAuth backends in Node's
//! `src/look/locations.js`. Each location's `authUrl`, `apiUrl`, `contentUrl` and `pollMs` can be overridden, as in
//! Node, so a test can point it at a local mock.
use super::locations::{is_show_file, LErr, FileInfo};
use super::store::enc;
use crate::util::{b64_encode, now_ms};
use serde_json::{json, Map, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn err(m: impl Into<String>) -> LErr { let m = m.into(); LErr { code: m.clone(), message: m } }
fn errc(m: impl Into<String>, c: &str) -> LErr { LErr { message: m.into(), code: c.into() } }
fn truthy(v: &Value) -> bool { crate::util::truthy(v) }
fn js_s(v: &Value) -> String { match v { Value::String(s) => s.clone(), Value::Null => String::new(), o => qlx_cli::util::js_str(o) } }

fn b64url(b: &[u8]) -> String { b64_encode(b).replace('+', "-").replace('/', "_").trim_end_matches('=').to_string() }

/// `URLSearchParams`-style form encoding.
pub fn form(pairs: &[(&str, String)]) -> String {
    let e = |s: &str| -> String {
        let mut o = String::new();
        for b in s.bytes() {
            if b.is_ascii_alphanumeric() || b"*-._".contains(&b) { o.push(b as char); } else if b == b' ' { o.push('+'); } else { o.push_str(&format!("%{b:02X}")); }
        }
        o
    };
    pairs.iter().map(|(k, v)| format!("{}={}", e(k), e(v))).collect::<Vec<_>>().join("&")
}

fn agent(timeout: Duration) -> ureq::Agent {
    let _ = rustls::crypto::ring::default_provider().install_default();
    ureq::Agent::new_with_config(ureq::Agent::config_builder().http_status_as_error(false).max_redirects(0).timeout_global(Some(timeout)).build())
}

type Headers = Vec<(String, String)>;
/// One request: (status, body). Network trouble is an error with code NetworkError.
fn http(method: &str, url: &str, headers: &Headers, body: Option<Vec<u8>>, secs: u64) -> Result<(u16, Vec<u8>), LErr> {
    let net = |e: String| errc(format!("{method} {}", e), "NetworkError");
    let mut b = ureq::http::Request::builder().method(method).uri(url);
    for (k, v) in headers { b = b.header(k.as_str(), v.as_str()); }
    let ag = agent(Duration::from_secs(secs));
    let r = match body {
        Some(d) => ag.run(b.body(d).map_err(|e| net(e.to_string()))?),
        None => ag.run(b.body(()).map_err(|e| net(e.to_string()))?),
    }.map_err(|e| net(e.to_string()))?;
    let st = r.status().as_u16();
    Ok((st, r.into_body().with_config().limit(u64::MAX).read_to_vec().unwrap_or_default()))
}

/// The reason an API gave for an error, as a short word.
pub fn api_reason(j: &Value) -> String {
    if j.is_null() { return String::new(); }
    let e = &j["error"];
    let mut pick: Vec<Value> = vec![];
    if let Some(a) = e["details"].as_array() { pick.extend(a.iter().map(|d| d["reason"].clone())); }
    if let Some(a) = e["errors"].as_array() { pick.extend(a.iter().map(|d| d["reason"].clone())); }
    pick.push(e["code"].clone());
    pick.push(e["status"].clone());
    pick.push(j["error_summary"].clone());
    pick.push(e.clone());
    for v in pick {
        if let Some(s) = v.as_str() {
            let t = s.trim();
            if (2..=80).contains(&t.chars().count()) && t.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '.' || c == '/' || c == ':' || c == '-') {
                return t.trim_end_matches(|c| c == '/' || c == '.').to_string();
            }
        }
    }
    String::new()
}
fn hint(reason: &str) -> Option<&'static str> {
    Some(match reason {
        "SERVICE_DISABLED" | "accessNotConfigured" => "TURN ON THE GOOGLE DRIVE API IN THE CLOUD PROJECT",
        "ACCESS_TOKEN_SCOPE_INSUFFICIENT" | "insufficientPermissions" => "SIGN-IN LACKS DRIVE ACCESS: DISCONNECT, CONNECT",
        "appNotAuthorizedToFile" => "NOT A FILE QLX MADE",
        "storageQuotaExceeded" => "DRIVE IS FULL",
        "insufficientFilePermissions" => "NO WRITE ACCESS TO THAT FOLDER",
        _ => return None,
    })
}
fn fail(status: u16, body: &[u8], what: &str) -> LErr {
    let j: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let reason = api_reason(&j);
    let tail = match hint(&reason).or_else(|| hint(&reason.to_lowercase())) { Some(h) => format!(" {reason}: {h}"), None if !reason.is_empty() => format!(" {reason}"), None => String::new() };
    let m: String = format!("{what}: {status}{tail}").chars().take(160).collect();
    errc(m, if status == 404 { "NOT_FOUND" } else if status == 403 { "ACCESS_DENIED" } else { "API" })
}

/// The service account's key: the account's e-mail, its key pair, and the token URL it names.
pub struct SaKey { pub email: String, pair: ring::signature::RsaKeyPair, pub token_uri: Option<String> }
pub fn read_service_account_key(file: &str) -> Result<SaKey, LErr> {
    let t = std::fs::read_to_string(file).map_err(|e| errc(if e.kind() == std::io::ErrorKind::NotFound { "KEY FILE NOT FOUND" } else { "KEY FILE CAN'T BE READ" }, "KEY_FILE"))?;
    let j: Value = serde_json::from_str(&t).map_err(|_| errc("KEY FILE CAN'T BE READ", "KEY_FILE"))?;
    if j["type"] != "service_account" || !truthy(&j["client_email"]) || !truthy(&j["private_key"]) { return Err(errc("NOT A SERVICE ACCOUNT KEY", "KEY_FILE")); }
    let pem = js_s(&j["private_key"]);
    let bad = || errc("KEY FILE: PRIVATE KEY UNREADABLE", "KEY_FILE");
    let body: String = pem.lines().filter(|l| !l.starts_with("-----")).collect::<Vec<_>>().join("");
    let der = crate::util::b64_decode(&body);
    let pair = if pem.contains("RSA PRIVATE KEY") { ring::signature::RsaKeyPair::from_der(&der) } else { ring::signature::RsaKeyPair::from_pkcs8(&der) }.map_err(|_| bad())?;
    Ok(SaKey { email: js_s(&j["client_email"]), pair, token_uri: j["token_uri"].as_str().filter(|s| !s.is_empty()).map(String::from) })
}
/// The signed JWT a service account trades for an access token (RFC 7523, Google's jwt-bearer grant).
pub fn service_account_jwt(k: &SaKey, scope: &str, aud: &str, now_ms: f64) -> Result<String, LErr> {
    let iat = (now_ms / 1000.0).floor() as i64;
    let head = format!("{}.{}", b64url(br#"{"alg":"RS256","typ":"JWT"}"#),
        b64url(json!({ "iss": k.email, "scope": scope, "aud": aud, "iat": iat, "exp": iat + 3600 }).to_string().as_bytes()));
    let mut sig = vec![0u8; k.pair.public().modulus_len()];
    k.pair.sign(&ring::signature::RSA_PKCS1_SHA256, &ring::rand::SystemRandom::new(), head.as_bytes(), &mut sig).map_err(|_| errc("KEY FILE: PRIVATE KEY UNREADABLE", "KEY_FILE"))?;
    Ok(format!("{head}.{}", b64url(&sig)))
}

#[derive(Default)]
struct State {
    /// refresh, access, expiresAt, account, folderId
    tokens: Map<String, Value>,
    /// A sign-in in progress (`signin` in the panel).
    auth: Option<Value>,
    verifier: Option<String>,
    checked: bool,
    /// Bumped to cancel a running device-flow poll.
    gen: u64,
    sa_key: Option<Arc<SaKey>>,
}

pub struct Oauth {
    pub kind: String, l: Map<String, Value>, id: String, token_file: Option<PathBuf>, env: std::collections::HashMap<String, String>,
    /// The app's own Google client (id, secret), when it ships one.
    builtin: Option<(String, String)>, log: Arc<dyn Fn(&str) + Send + Sync>, st: Mutex<State>,
}

impl Oauth {
    pub fn new(kind: &str, l: &Map<String, Value>, token_dir: Option<&PathBuf>, env: &std::collections::HashMap<String, String>, builtin: Option<(String, String)>, log: Arc<dyn Fn(&str) + Send + Sync>) -> Arc<Self> {
        let id = js_s(&l["id"]);
        let o = Arc::new(Self { kind: kind.into(), l: l.clone(), token_file: token_dir.map(|d| d.join(format!("{id}.json"))), id, env: env.clone(), builtin, log, st: Mutex::new(State::default()) });
        let sa = o.sa();
        o.st.lock().unwrap().tokens = if sa { Map::new() } else { o.load_tokens() };
        o
    }
    fn s(&self, k: &str) -> Option<String> { self.l.get(k).filter(|v| truthy(v)).map(js_s) }
    pub fn sa(&self) -> bool { self.kind == "gdrive" && self.s("keyFile").is_some() }
    pub fn no_signin(&self) -> bool { self.sa() }
    fn load_tokens(&self) -> Map<String, Value> {
        let from_env = self.env.get(&format!("QLX_LOCATION_{}_REFRESH_TOKEN", self.id.to_uppercase().replace('-', "_"))).filter(|v| !v.is_empty()).cloned();
        let mut t: Map<String, Value> = self.token_file.as_ref().and_then(|f| std::fs::read_to_string(f).ok()).and_then(|x| serde_json::from_str::<Value>(&x).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default();
        if let Some(r) = from_env { if !t.get("refresh").map_or(false, truthy) { t = Map::new(); t.insert("refresh".into(), json!(r)); } }
        t
    }
    fn save_tokens(&self, st: &State) {
        if self.sa() { return; }
        let Some(f) = &self.token_file else { return };
        if let Some(d) = f.parent() { let _ = std::fs::create_dir_all(d); #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; let _ = std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o700)); } }
        let keep: Map<String, Value> = st.tokens.iter().filter(|(k, _)| *k != "access" && *k != "expiresAt").map(|(k, v)| (k.clone(), v.clone())).collect();
        let tmp = PathBuf::from(format!("{}.{}.tmp", f.display(), std::process::id()));
        let text = serde_json::ser::to_string_pretty(&Value::Object(keep)).unwrap_or_default();
        // indent of one space, as Node
        let text = text.lines().map(|l| { let n = l.len() - l.trim_start().len(); format!("{}{}", " ".repeat(n / 2), l.trim_start()) }).collect::<Vec<_>>().join("\n");
        if std::fs::write(&tmp, text).is_ok() {
            #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)); }
            let _ = std::fs::rename(&tmp, f);
        }
    }
    fn sa_key(&self) -> Result<Arc<SaKey>, LErr> {
        if let Some(k) = self.st.lock().unwrap().sa_key.clone() { return Ok(k); }
        let k = Arc::new(read_service_account_key(&self.s("keyFile").unwrap_or_default())?);
        self.st.lock().unwrap().sa_key = Some(k.clone());
        Ok(k)
    }
    pub fn missing(&self) -> Option<String> {
        match self.kind.as_str() {
            "gdrive" => {
                if self.sa() {
                    if let Err(e) = self.sa_key() { return Some(e.message); }
                    return if self.s("folderId").is_some() { None } else { Some("NO FOLDER ID".into()) };
                }
                let (id, secret) = self.client();
                if id.is_none() { Some("NO CLIENT ID".into()) } else if secret.is_none() { Some("NO CLIENT SECRET".into()) } else { None }
            }
            "onedrive" => if self.s("clientId").is_some() { None } else { Some("NO CLIENT ID".into()) },
            _ => if self.s("appKey").is_some() { None } else { Some("NO APP KEY".into()) },
        }
    }
    /// Google's OAuth client: the location's own, else the app's.
    fn client(&self) -> (Option<String>, Option<String>) {
        if let Some(id) = self.s("clientId") { return (Some(id), self.s("clientSecret")); }
        match &self.builtin { Some((i, s)) => (Some(i.clone()), Some(s.clone())), None => (None, None) }
    }
    fn using_builtin(&self) -> bool { self.kind == "gdrive" && !self.sa() && self.s("clientId").is_none() && self.builtin.is_some() }
    pub fn connected(&self) -> bool { if self.sa() { self.missing().is_none() } else { truthy(self.st.lock().unwrap().tokens.get("refresh").unwrap_or(&Value::Null)) } }
    pub fn ready(&self) -> Option<String> { self.missing().or_else(|| if self.connected() { None } else { Some("NOT CONNECTED".into()) }) }
    pub fn where_(&self) -> String {
        match self.kind.as_str() {
            "gdrive" => if self.sa() { format!("Google Drive: folder {} (service account)", self.s("folderId").unwrap_or_else(|| "?".into())) } else { format!("Google Drive: My Drive/{}", self.s("folder").unwrap_or_else(|| "QLX".into())) },
            "onedrive" => match self.s("folder") { None => "OneDrive: Apps folder".into(), Some(f) => format!("OneDrive: {f}") },
            _ => { let d = self.dbx_dir(); format!("Dropbox: Apps folder{}", if d.is_empty() { String::new() } else { format!("/{d}") }) }
        }
    }
    pub fn auth_info(&self) -> Value {
        if self.sa() { return json!({ "connected": self.connected(), "account": self.sa_key().ok().map(|k| k.email.clone()), "serviceAccount": true }); }
        let mut st = self.st.lock().unwrap();
        if st.auth.as_ref().map_or(false, |a| a.get("mode").is_some() && now_ms() > a["expiresAt"].as_f64().unwrap_or(f64::INFINITY)) {
            st.auth = Some(json!({ "state": "expired", "message": "CODE EXPIRED" }));
        }
        let mut o = json!({ "connected": truthy(st.tokens.get("refresh").unwrap_or(&Value::Null)), "account": st.tokens.get("account").filter(|v| truthy(v)).cloned().unwrap_or(Value::Null) });
        if let Some(a) = &st.auth { o["signin"] = a.clone(); }
        if self.using_builtin() { o["builtinClient"] = json!(true); }
        o
    }
    // ---- URLs ----
    fn auth2(&self) -> String { self.s("authUrl").unwrap_or_else(|| "https://oauth2.googleapis.com".into()) }
    fn gbase(&self) -> String { self.s("apiUrl").unwrap_or_else(|| "https://www.googleapis.com".into()) }
    fn login(&self) -> String { format!("{}/{}/oauth2/v2.0", self.s("authUrl").unwrap_or_else(|| "https://login.microsoftonline.com".into()), enc(&self.s("tenant").unwrap_or_else(|| "common".into()))) }
    fn graph(&self) -> String { format!("{}/me/drive", self.s("apiUrl").unwrap_or_else(|| "https://graph.microsoft.com/v1.0".into())) }
    fn dbx_www(&self) -> String { self.s("authUrl").unwrap_or_else(|| "https://www.dropbox.com".into()) }
    fn dbx_api(&self) -> String { self.s("apiUrl").unwrap_or_else(|| "https://api.dropboxapi.com".into()) }
    fn dbx_content(&self) -> String { self.s("contentUrl").unwrap_or_else(|| "https://content.dropboxapi.com".into()) }
    fn dbx_dir(&self) -> String { self.s("folder").unwrap_or_default().split(|c| c == '\\' || c == '/').filter(|x| !x.is_empty()).collect::<Vec<_>>().join("/") }
    fn dbx_path(&self, name: &str) -> String { let p = [self.dbx_dir(), name.to_string()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("/"); if p.is_empty() { String::new() } else { format!("/{p}") } }
    fn od_app_folder(&self) -> bool { self.s("folder").is_none() }
    fn od_segs(&self) -> String { self.s("folder").unwrap_or_default().split(|c| c == '\\' || c == '/').filter(|x| !x.is_empty()).map(enc).collect::<Vec<_>>().join("/") }
    fn od_scope(&self) -> String { format!("{} offline_access", if self.od_app_folder() { "Files.ReadWrite.AppFolder" } else { "Files.ReadWrite" }) }
    fn token_url(&self) -> Result<String, LErr> {
        Ok(match self.kind.as_str() {
            "gdrive" => if self.sa() && self.s("authUrl").is_none() { self.sa_key()?.token_uri.clone().unwrap_or_else(|| format!("{}/token", self.auth2())) } else { format!("{}/token", self.auth2()) },
            "onedrive" => format!("{}/token", self.login()),
            _ => format!("{}/oauth2/token", self.dbx_api()),
        })
    }
    fn refresh_params(&self) -> Vec<(&'static str, String)> {
        let refresh = js_s(self.st.lock().unwrap().tokens.get("refresh").unwrap_or(&Value::Null));
        match self.kind.as_str() {
            "gdrive" => { let (i, s) = self.client(); vec![("client_id", i.unwrap_or_default()), ("client_secret", s.unwrap_or_default()), ("refresh_token", refresh), ("grant_type", "refresh_token".into())] }
            "onedrive" => vec![("client_id", self.s("clientId").unwrap_or_default()), ("refresh_token", refresh), ("grant_type", "refresh_token".into()), ("scope", self.od_scope())],
            _ => vec![("client_id", self.s("appKey").unwrap_or_default()), ("refresh_token", refresh), ("grant_type", "refresh_token".into())],
        }
    }
    // ---- tokens ----
    fn post(&self, url: &str, params: &[(&str, String)]) -> Result<(u16, Value), LErr> {
        let h: Headers = vec![("content-type".into(), "application/x-www-form-urlencoded".into()), ("accept".into(), "application/json".into())];
        let (st, b) = http("POST", url, &h, Some(form(params).into_bytes()), 15)?;
        Ok((st, serde_json::from_slice(&b).unwrap_or(json!({}))))
    }
    fn got_tokens(&self, j: &Value) {
        let mut st = self.st.lock().unwrap();
        st.tokens.insert("access".into(), j["access_token"].clone());
        let ex = super::locations::num_of(&j["expires_in"]).filter(|n| *n != 0.0).unwrap_or(3600.0);
        st.tokens.insert("expiresAt".into(), json!(now_ms() + ex * 1000.0));
        if truthy(&j["refresh_token"]) { st.tokens.insert("refresh".into(), j["refresh_token"].clone()); }
        self.save_tokens(&st);
    }
    fn access_token(&self, force: bool) -> Result<String, LErr> {
        let cached = { let st = self.st.lock().unwrap(); st.tokens.get("access").filter(|v| truthy(v)).map(js_s).filter(|_| st.tokens.get("expiresAt").and_then(|v| v.as_f64()).map_or(false, |e| e - now_ms() > 60_000.0)) };
        if !force { if let Some(t) = cached { return Ok(t); } }
        if self.sa() {
            let k = self.sa_key()?;
            let aud = self.token_url()?;
            let scope = self.s("scope").unwrap_or_else(|| "https://www.googleapis.com/auth/drive".into());
            let (status, j) = self.post(&aud, &[("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer".into()), ("assertion", service_account_jwt(&k, &scope, &aud, now_ms())?)])?;
            if !(200..300).contains(&status) || !truthy(&j["access_token"]) {
                let code = if truthy(&j["error"]) { js_s(&j["error"]) } else { format!("HTTP{status}") };
                return Err(errc(format!("SERVICE ACCOUNT TOKEN {code}").to_uppercase(), &code));
            }
            let ex = super::locations::num_of(&j["expires_in"]).filter(|n| *n != 0.0).unwrap_or(3600.0);
            let mut st = self.st.lock().unwrap();
            st.tokens = Map::new();
            st.tokens.insert("access".into(), j["access_token"].clone());
            st.tokens.insert("expiresAt".into(), json!(now_ms() + ex * 1000.0));
            return Ok(js_s(&j["access_token"]));
        }
        if !self.connected() { return Err(err("NOT CONNECTED")); }
        let (status, j) = self.post(&self.token_url()?, &self.refresh_params())?;
        if !(200..300).contains(&status) || !truthy(&j["access_token"]) {
            let code = if truthy(&j["error"]) { js_s(&j["error"]) } else { format!("HTTP{status}") };
            if code == "invalid_grant" {
                let mut st = self.st.lock().unwrap();
                st.tokens = Map::new();
                self.save_tokens(&st);
                if let Some(f) = &self.token_file { let _ = std::fs::remove_file(f); }
                return Err(errc("SIGN-IN EXPIRED: CONNECT AGAIN", "invalid_grant"));
            }
            return Err(errc(format!("TOKEN {code}").to_uppercase(), &code));
        }
        self.got_tokens(&j);
        Ok(js_s(&j["access_token"]))
    }
    /// A request with the bearer token; on 401 the token is refreshed once.
    fn api(&self, method: &str, url: &str, headers: &[(&str, &str)], body: Option<Vec<u8>>) -> Result<(u16, Vec<u8>), LErr> {
        let mut retry = true;
        let mut force = false;
        loop {
            let tok = self.access_token(force)?;
            let mut h: Headers = headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
            h.push(("authorization".into(), format!("Bearer {tok}")));
            let (st, b) = http(method, url, &h, body.clone(), 60)?;
            if st == 401 && retry { retry = false; force = true; continue; }
            return Ok((st, b));
        }
    }
    fn json_call(&self, method: &str, url: &str, headers: &[(&str, &str)], body: Option<Vec<u8>>, what: &str) -> Result<Value, LErr> {
        let (st, b) = self.api(method, url, headers, body)?;
        if !(200..300).contains(&st) { return Err(fail(st, &b, what)); }
        Ok(serde_json::from_slice(&b).unwrap_or(Value::Null))
    }
    pub fn disconnect(&self) {
        let mut st = self.st.lock().unwrap();
        st.gen += 1;
        st.auth = None;
        if self.sa() { st.tokens = Map::new(); return; }
        st.tokens = Map::new();
        self.save_tokens(&st);
        if let Some(f) = &self.token_file { let _ = std::fs::remove_file(f); }
    }
    pub fn stop(&self) { self.st.lock().unwrap().gen += 1; }

    // ---- sign-in ----
    pub fn connect(self: &Arc<Self>) -> Result<Value, LErr> {
        match self.kind.as_str() {
            "gdrive" => {
                if self.sa() { return Err(err("SERVICE ACCOUNT: NO SIGN-IN NEEDED")); }
                let (id, secret) = self.client();
                let (id, secret) = (id.unwrap_or_default(), secret.unwrap_or_default());
                self.device_start(&format!("{}/device/code", self.auth2()), &[("client_id", id.clone()), ("scope", "https://www.googleapis.com/auth/drive.file".into())],
                    vec![("client_id", id), ("client_secret", secret), ("grant_type", "urn:ietf:params:oauth:grant-type:device_code".into())])
            }
            "onedrive" => {
                let id = self.s("clientId").unwrap_or_default();
                self.device_start(&format!("{}/devicecode", self.login()), &[("client_id", id.clone()), ("scope", self.od_scope())],
                    vec![("client_id", id), ("grant_type", "urn:ietf:params:oauth:grant-type:device_code".into())])
            }
            _ => {
                let mut r = [0u8; 48];
                getrandom::getrandom(&mut r).map_err(|e| err(e.to_string()))?;
                let verifier = b64url(&r);
                use sha2::{Digest, Sha256};
                let challenge = b64url(&Sha256::digest(verifier.as_bytes()));
                let url = format!("{}/oauth2/authorize?{}", self.dbx_www(), form(&[("client_id", self.s("appKey").unwrap_or_default()), ("response_type", "code".into()), ("token_access_type", "offline".into()),
                    ("code_challenge", challenge), ("code_challenge_method", "S256".into())]));
                { let mut st = self.st.lock().unwrap(); st.auth = Some(json!({ "mode": "paste", "state": "pending", "url": url, "expiresAt": now_ms() + 600_000.0 })); st.verifier = Some(verifier); }
                Ok(self.auth_info())
            }
        }
    }
    /// Device flow (Google, Microsoft): ask for a code, then poll the token URL in the background.
    fn device_start(self: &Arc<Self>, url: &str, params: &[(&str, String)], poll_params: Vec<(&'static str, String)>) -> Result<Value, LErr> {
        let (status, j) = self.post(url, params)?;
        if !(200..300).contains(&status) || !truthy(&j["device_code"]) {
            let e = if truthy(&j["error"]) { js_s(&j["error"]) } else { status.to_string() };
            return Err(err(format!("SIGN-IN NOT STARTED: {e}").to_uppercase()));
        }
        let expires = super::locations::num_of(&j["expires_in"]).filter(|n| *n != 0.0).unwrap_or(900.0);
        let my_gen = {
            let mut st = self.st.lock().unwrap();
            st.gen += 1;
            st.auth = Some(json!({ "mode": "device", "state": "pending", "url": if truthy(&j["verification_url"]) { j["verification_url"].clone() } else { j["verification_uri"].clone() },
                "code": j["user_code"], "expiresAt": now_ms() + expires * 1000.0 }));
            st.gen
        };
        let interval = super::locations::num_of(&j["interval"]).filter(|n| *n != 0.0).unwrap_or(5.0);
        let mut wait = self.l.get("pollMs").map(|v| super::locations::num_of(v).unwrap_or(f64::NAN)).filter(|n| !n.is_nan()).unwrap_or(interval * 1000.0).max(10.0);
        let me = self.clone();
        let device_code = js_s(&j["device_code"]);
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(wait as u64));
            {
                let mut st = me.st.lock().unwrap();
                if st.gen != my_gen { return; }
                let live = st.auth.as_ref().map_or(false, |a| a["mode"] == "device");
                if !live || now_ms() > st.auth.as_ref().and_then(|a| a["expiresAt"].as_f64()).unwrap_or(0.0) {
                    if st.auth.as_ref().map_or(false, |a| a.get("mode").is_some()) { st.auth = Some(json!({ "state": "expired", "message": "CODE EXPIRED" })); }
                    return;
                }
            }
            let mut p: Vec<(&str, String)> = poll_params.iter().map(|(k, v)| (*k, v.clone())).collect();
            p.push(("device_code", device_code.clone()));
            let t = match me.post(&me.token_url().unwrap_or_default(), &p) { Ok(x) => x, Err(_) => (0, json!({ "error": "network" })) };
            if truthy(&t.1["access_token"]) {
                me.got_tokens(&t.1);
                let _ = me.after_sign_in();
                let mut st = me.st.lock().unwrap();
                if st.gen == my_gen { st.auth = None; }
                (me.log)(&format!("location {}: connected", me.id));
                return;
            }
            let e = js_s(&t.1["error"]);
            if e == "slow_down" { wait += 5000.0; }
            if !e.is_empty() && !["authorization_pending", "slow_down", "network"].contains(&e.as_str()) {
                let mut st = me.st.lock().unwrap();
                if st.gen == my_gen { st.auth = Some(json!({ "state": "error", "message": format!("SIGN-IN {e}").to_uppercase() })); }
                return;
            }
        });
        Ok(self.auth_info())
    }
    fn after_sign_in(&self) -> Result<(), LErr> {
        match self.kind.as_str() {
            "gdrive" => { self.st.lock().unwrap().checked = false; }
            "onedrive" => {
                let (st, b) = self.api("GET", &format!("{}?$select=owner", self.graph()), &[], None)?;
                if (200..300).contains(&st) {
                    let j: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
                    let mut s = self.st.lock().unwrap();
                    s.tokens.insert("account".into(), j["owner"]["user"]["displayName"].clone());
                    self.save_tokens(&s);
                }
            }
            _ => {}
        }
        Ok(())
    }
    pub fn finish(&self, code: &Value) -> Result<Value, LErr> {
        if self.kind != "dropbox" { return Err(err("NOTHING TO FINISH")); }
        let verifier = { let st = self.st.lock().unwrap(); if st.auth.as_ref().map_or(true, |a| a["mode"] != "paste") { None } else { st.verifier.clone() } };
        let Some(verifier) = verifier else { return Err(err("CONNECT FIRST")) };
        let c = js_s(code).trim().to_string();
        if c.is_empty() { return Err(err("CODE REQUIRED")); }
        let (status, j) = self.post(&self.token_url()?, &[("code", c), ("grant_type", "authorization_code".into()), ("client_id", self.s("appKey").unwrap_or_default()), ("code_verifier", verifier)])?;
        if !(200..300).contains(&status) || !truthy(&j["access_token"]) {
            let e = if truthy(&j["error"]) { js_s(&j["error"]) } else { status.to_string() };
            let m = format!("SIGN-IN {e}").to_uppercase();
            if let Some(a) = self.st.lock().unwrap().auth.as_mut() { a["message"] = json!(m); }
            return Err(err(m));
        }
        self.got_tokens(&j);
        { let mut st = self.st.lock().unwrap(); st.auth = None; st.verifier = None; }
        if let Ok((s, b)) = self.api("POST", &format!("{}/2/users/get_current_account", self.dbx_api()), &[], None) {
            if (200..300).contains(&s) {
                let a: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
                let mut st = self.st.lock().unwrap();
                let acct = if truthy(&a["email"]) { a["email"].clone() } else { a["name"]["display_name"].clone() };
                st.tokens.insert("account".into(), if truthy(&acct) { acct } else { Value::Null });
                self.save_tokens(&st);
            }
        }
        Ok(self.auth_info())
    }

    // ---- files ----
    pub fn list(&self) -> Result<Vec<FileInfo>, LErr> {
        match self.kind.as_str() {
            "gdrive" => Ok(self.g_files()?.into_iter().filter(|f| is_show_file(&js_s(&f["name"]))).map(|f| FileInfo { name: js_s(&f["name"]), size: super::locations::num_of(&f["size"]).unwrap_or(0.0) as u64, modified: js_s(&f["modifiedTime"]) }).collect()),
            "onedrive" => self.od_list(),
            _ => self.dbx_list(),
        }
    }
    pub fn read(&self, name: &str) -> Result<Vec<u8>, LErr> {
        match self.kind.as_str() {
            "gdrive" => {
                let f = self.g_files()?.into_iter().find(|x| js_s(&x["name"]) == name).ok_or_else(|| errc("NO SUCH FILE", "NOT_FOUND"))?;
                let q = self.g_q(vec![("alt", "media".into())]);
                let (st, b) = self.api("GET", &format!("{}/drive/v3/files/{}?{q}", self.gbase(), enc(&js_s(&f["id"]))), &[], None)?;
                if !(200..300).contains(&st) { return Err(fail(st, &b, "READ")); }
                Ok(b)
            }
            "onedrive" => {
                let (st, b) = self.api("GET", &format!("{}/content", self.od_item(name)), &[], None)?;
                if !(200..300).contains(&st) { return Err(fail(st, &b, "READ")); }
                Ok(b)
            }
            _ => {
                let (st, b) = self.api("POST", &format!("{}/2/files/download", self.dbx_content()), &[("dropbox-api-arg", &dbx_arg(&json!({ "path": self.dbx_path(name) })))], None)?;
                if !(200..300).contains(&st) { return Err(fail(st, &b, "READ")); }
                Ok(b)
            }
        }
    }
    pub fn write(&self, name: &str, body: &[u8]) -> Result<(), LErr> {
        match self.kind.as_str() {
            "gdrive" => {
                if let Some(f) = self.g_files()?.into_iter().find(|x| js_s(&x["name"]) == name) {
                    let q = self.g_q(vec![("uploadType", "media".into()), ("fields", "id".into())]);
                    self.json_call("PATCH", &format!("{}/upload/drive/v3/files/{}?{q}", self.gbase(), enc(&js_s(&f["id"]))), &[("content-type", "application/json")], Some(body.to_vec()), "WRITE")?;
                    return Ok(());
                }
                let mut r = [0u8; 16];
                getrandom::getrandom(&mut r).map_err(|e| err(e.to_string()))?;
                let b = format!("qlx-{}", r.iter().map(|x| format!("{x:02x}")).collect::<String>());
                let meta = json!({ "name": name, "parents": [self.g_folder()?], "mimeType": "application/json" });
                let mut mp = format!("--{b}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n--{b}\r\ncontent-type: application/json\r\n\r\n").into_bytes();
                mp.extend_from_slice(body);
                mp.extend_from_slice(format!("\r\n--{b}--\r\n").as_bytes());
                let q = self.g_q(vec![("uploadType", "multipart".into()), ("fields", "id".into())]);
                self.json_call("POST", &format!("{}/upload/drive/v3/files?{q}", self.gbase()), &[("content-type", &format!("multipart/related; boundary={b}"))], Some(mp), "WRITE")?;
                Ok(())
            }
            "onedrive" => {
                let (st, b) = self.api("PUT", &format!("{}/content", self.od_item(name)), &[("content-type", "application/json")], Some(body.to_vec()))?;
                if !(200..300).contains(&st) { return Err(fail(st, &b, "WRITE")); }
                Ok(())
            }
            _ => {
                let (st, b) = self.api("POST", &format!("{}/2/files/upload", self.dbx_content()), &[("content-type", "application/octet-stream"),
                    ("dropbox-api-arg", &dbx_arg(&json!({ "path": self.dbx_path(name), "mode": "overwrite", "mute": true })))], Some(body.to_vec()))?;
                if !(200..300).contains(&st) { return Err(fail(st, &b, "WRITE")); }
                Ok(())
            }
        }
    }

    // Google Drive
    fn g_q(&self, mut o: Vec<(&str, String)>) -> String {
        if self.sa() { o.push(("supportsAllDrives", "true".into())); }
        form(&o)
    }
    fn g_folder(&self) -> Result<String, LErr> {
        let base = self.gbase();
        if self.sa() {
            let id = self.s("folderId").unwrap_or_default();
            if self.st.lock().unwrap().checked { return Ok(id); }
            let q = self.g_q(vec![("fields", "id,trashed,mimeType".into())]);
            let (st, b) = self.api("GET", &format!("{base}/drive/v3/files/{}?{q}", enc(&id)), &[], None)?;
            if !(200..300).contains(&st) { return Err(fail(st, &b, "FOLDER")); }
            let j: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
            if truthy(&j["trashed"]) || j["mimeType"] != "application/vnd.google-apps.folder" { return Err(errc("FOLDER ID IS NOT A FOLDER", "NOT_FOUND")); }
            self.st.lock().unwrap().checked = true;
            return Ok(id);
        }
        let (known, checked) = { let st = self.st.lock().unwrap(); (st.tokens.get("folderId").filter(|v| truthy(v)).map(js_s), st.checked) };
        if let Some(fid) = &known {
            if checked { return Ok(fid.clone()); }
            let (st, b) = self.api("GET", &format!("{base}/drive/v3/files/{}?fields=id,trashed", enc(fid)), &[], None)?;
            if (200..300).contains(&st) {
                let j: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
                if !truthy(&j["trashed"]) { self.st.lock().unwrap().checked = true; return Ok(fid.clone()); }
            }
        }
        let fname = self.s("folder").unwrap_or_else(|| "QLX".into());
        let esc: String = fname.chars().flat_map(|c| if c == '\'' || c == '\\' { vec!['\\', c] } else { vec![c] }).collect();
        let q = format!("name='{esc}' and mimeType='application/vnd.google-apps.folder' and 'root' in parents and trashed=false");
        let found = self.json_call("GET", &format!("{base}/drive/v3/files?{}", form(&[("q", q), ("fields", "files(id)".into()), ("spaces", "drive".into())])), &[], None, "FOLDER")?;
        let id = match found["files"][0]["id"].as_str() {
            Some(i) => i.to_string(),
            None => js_s(&self.json_call("POST", &format!("{base}/drive/v3/files?fields=id"), &[("content-type", "application/json")],
                Some(json!({ "name": fname, "mimeType": "application/vnd.google-apps.folder", "parents": ["root"] }).to_string().into_bytes()), "FOLDER")?["id"]),
        };
        let mut st = self.st.lock().unwrap();
        st.tokens.insert("folderId".into(), json!(id));
        st.checked = true;
        self.save_tokens(&st);
        Ok(id)
    }
    fn g_files(&self) -> Result<Vec<Value>, LErr> {
        let parent = self.g_folder()?;
        let mut out = vec![];
        let mut page: Option<String> = None;
        loop {
            let mut o: Vec<(&str, String)> = vec![("q", format!("'{parent}' in parents and trashed=false")), ("fields", "nextPageToken,files(id,name,size,modifiedTime)".into()), ("pageSize", "1000".into()), ("spaces", "drive".into())];
            if self.sa() { o.push(("includeItemsFromAllDrives", "true".into())); o.push(("corpora", "allDrives".into())); }
            if self.sa() { o.push(("supportsAllDrives", "true".into())); }
            if let Some(p) = &page { o.push(("pageToken", p.clone())); }
            let j = self.json_call("GET", &format!("{}/drive/v3/files?{}", self.gbase(), form(&o)), &[], None, "LIST")?;
            if let Some(a) = j["files"].as_array() { out.extend(a.iter().cloned()); }
            page = j["nextPageToken"].as_str().filter(|s| !s.is_empty()).map(String::from);
            if page.is_none() { break; }
        }
        Ok(out)
    }
    // OneDrive
    fn od_item(&self, name: &str) -> String {
        if self.od_app_folder() { format!("{}/special/approot:/{}:", self.graph(), enc(name)) } else { format!("{}/root:/{}/{}:", self.graph(), self.od_segs(), enc(name)) }
    }
    fn od_list(&self) -> Result<Vec<FileInfo>, LErr> {
        let mut url = Some(format!("{}?$select=name,size,lastModifiedDateTime,file&$top=200", if self.od_app_folder() { format!("{}/special/approot/children", self.graph()) } else { format!("{}/root:/{}:/children", self.graph(), self.od_segs()) }));
        let mut out = vec![];
        while let Some(u) = url.take() {
            let (st, b) = self.api("GET", &u, &[], None)?;
            if st == 404 { return Ok(vec![]); }
            if !(200..300).contains(&st) { return Err(fail(st, &b, "LIST")); }
            let j: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
            for x in j["value"].as_array().cloned().unwrap_or_default() {
                if truthy(&x["file"]) && is_show_file(&js_s(&x["name"])) { out.push(FileInfo { name: js_s(&x["name"]), size: super::locations::num_of(&x["size"]).unwrap_or(0.0) as u64, modified: js_s(&x["lastModifiedDateTime"]) }); }
            }
            url = j["@odata.nextLink"].as_str().filter(|s| !s.is_empty()).map(String::from);
        }
        Ok(out)
    }
    // Dropbox
    fn dbx_rpc(&self, endpoint: &str, args: &Value, what: &str) -> Result<Value, LErr> {
        let (st, b) = self.api("POST", &format!("{}/2/{endpoint}", self.dbx_api()), &[("content-type", "application/json")], Some(args.to_string().into_bytes()))?;
        if st == 409 {
            let j: Value = serde_json::from_slice(&b).unwrap_or(Value::Null);
            let sum = if truthy(&j["error_summary"]) { js_s(&j["error_summary"]) } else { "conflict".into() };
            return Err(errc(format!("{what}: {sum}"), if sum.contains("not_found") { "NOT_FOUND" } else { "API" }));
        }
        if !(200..300).contains(&st) { return Err(fail(st, &b, what)); }
        Ok(serde_json::from_slice(&b).unwrap_or(Value::Null))
    }
    fn dbx_list(&self) -> Result<Vec<FileInfo>, LErr> {
        let mut out = vec![];
        let mut j = match self.dbx_rpc("files/list_folder", &json!({ "path": self.dbx_path(""), "limit": 2000 }), "LIST") { Ok(j) => j, Err(e) if e.code == "NOT_FOUND" => return Ok(vec![]), Err(e) => return Err(e) };
        loop {
            for x in j["entries"].as_array().cloned().unwrap_or_default() {
                if x[".tag"] == "file" && is_show_file(&js_s(&x["name"])) { out.push(FileInfo { name: js_s(&x["name"]), size: super::locations::num_of(&x["size"]).unwrap_or(0.0) as u64, modified: js_s(&x["server_modified"]) }); }
            }
            if !truthy(&j["has_more"]) { break; }
            j = self.dbx_rpc("files/list_folder/continue", &json!({ "cursor": j["cursor"] }), "LIST")?;
        }
        Ok(out)
    }
}

/// Dropbox's Dropbox-API-Arg header: JSON with non-ASCII as \uXXXX.
fn dbx_arg(o: &Value) -> String {
    let mut s = String::new();
    for c in o.to_string().chars() {
        if (c as u32) >= 0x7f { let mut b = [0u16; 2]; for u in c.encode_utf16(&mut b) { s.push_str(&format!("\\u{:04x}", u)); } } else { s.push(c); }
    }
    s
}
