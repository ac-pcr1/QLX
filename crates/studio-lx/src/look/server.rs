//! Look HTTP server (port of core of `src/look/server.js`).
//!
//! In-process request handling plus an optional TCP listener. OSC / RossTalk /
//! static panel assets are out of the first slice except where needed for smoke
//! parity on the look-engine API surface.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};

use super::engine::{ExecResult, LookEngine};
use super::hub::{Hub, LevelSub};
use super::fx::fx_level;
use super::params::range_of;
use super::resolve::{entry_value, overlay_level, ResolveOpts};
use super::bus::recipe_edit;
use super::edit::{check_place, place_edit};
use super::show::{load_show, load_show_file, EntryVal, ShowLoad};

const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Everything a connection or the pump thread needs.
#[derive(Clone)]
struct Shared {
    engine: Arc<Mutex<LookEngine>>,
    doc: Arc<Mutex<Value>>,
    show_seq: Arc<Mutex<u64>>,
    warnings: Arc<Mutex<Vec<String>>>,
    show_path: PathBuf,
    started: f64,
    port: u16,
    hub: Arc<Hub>,
}

#[derive(Clone, Default)]
pub struct LookServerOpts {
    pub show: Option<PathBuf>,
    pub port: u16,
    pub host: String,
    pub quiet: bool,
    /// Disable writing a trigger log file.
    pub log: bool,
}

impl LookServerOpts {
    pub fn for_tests(show: impl AsRef<Path>) -> Self {
        Self {
            show: Some(show.as_ref().to_path_buf()),
            port: 0,
            host: "127.0.0.1".into(),
            quiet: true,
            log: false,
        }
    }
}

pub struct LookServer {
    pub engine: Arc<Mutex<LookEngine>>,
    pub doc: Arc<Mutex<Value>>,
    pub show_path: PathBuf,
    pub port: u16,
    pub addr: SocketAddr,
    listener: Option<TcpListener>,
    pub hub: Arc<Hub>,
    stop: Arc<std::sync::atomic::AtomicBool>,
    show_seq: Arc<Mutex<u64>>,
    warnings: Arc<Mutex<Vec<String>>>,
    started: f64,
}

/// Start a look server. With `port: 0` binds an ephemeral port.
pub fn start_look_server(opts: LookServerOpts) -> Result<LookServer, String> {
    let show_path = opts
        .show
        .clone()
        .ok_or_else(|| "look server needs --show".to_string())?;
    let loaded = load_show_file(&show_path)?;
    if !loaded.errors.is_empty() {
        return Err(loaded.errors.join("\n"));
    }
    let ShowLoad {
        show,
        doc,
        warnings,
        ..
    } = loaded;
    let engine = LookEngine::new(show);
    let host = if opts.host.is_empty() {
        "127.0.0.1"
    } else {
        opts.host.as_str()
    };
    let listener = TcpListener::bind((host, opts.port)).map_err(|e| e.to_string())?;
    listener.set_nonblocking(false).ok();
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    let port = addr.port();
    let started = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0);

    let engine = Arc::new(Mutex::new(engine));
    let doc = Arc::new(Mutex::new(doc));
    let show_seq = Arc::new(Mutex::new(1u64));
    let warnings = Arc::new(Mutex::new(warnings));

    let hub = Hub::new();
    let sh = Shared {
        engine: Arc::clone(&engine),
        doc: Arc::clone(&doc),
        show_seq: Arc::clone(&show_seq),
        warnings: Arc::clone(&warnings),
        show_path: show_path.clone(),
        started,
        port,
        hub: Arc::clone(&hub),
    };
    let listener_accept = listener.try_clone().map_err(|e| e.to_string())?;
    {
        let sh = sh.clone();
        thread::spawn(move || {
            for stream in listener_accept.incoming() {
                let Ok(mut stream) = stream else { continue };
                let sh = sh.clone();
                thread::spawn(move || {
                    let _ = handle_connection(&mut stream, &sh);
                });
            }
        });
    }
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let sh = sh.clone();
        let stop = Arc::clone(&stop);
        thread::spawn(move || pump(&sh, &stop));
    }

    if !opts.quiet {
        eprintln!("QLX look server on http://{addr}");
    }

    Ok(LookServer {
        engine,
        doc,
        show_path,
        port,
        addr,
        listener: Some(listener),
        hub,
        stop,
        show_seq,
        warnings,
        started,
    })
}

impl LookServer {
    /// In-process request (no TCP). `method` e.g. `"GET"`, path e.g. `"/api/look"`.
    pub fn request(&self, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        dispatch(
            method,
            path,
            body.unwrap_or(Value::Object(Map::new())),
            &self.engine,
            &self.doc,
            &self.show_seq,
            &self.warnings,
            &self.show_path,
            self.started,
            self.port,
        )
    }

    pub fn close(mut self) {
        // Dropping the listener stops new accepts; accept thread exits on error.
        self.listener.take();
        self.stop.store(true, std::sync::atomic::Ordering::SeqCst);
        self.hub.close_all();
    }
}

/// Read one request: headers, then the body up to Content-Length. `None` if the client went away.
fn read_request(stream: &mut TcpStream) -> Option<Vec<u8>> {
    const MAX: usize = 80 << 20;
    let mut buf: Vec<u8> = Vec::with_capacity(4096);
    let mut tmp = [0u8; 16384];
    let head_end = loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i + 4;
        }
        if buf.len() > 64 * 1024 {
            return None;
        }
        let n = stream.read(&mut tmp).ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&tmp[..n]);
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let want = header_value(&head, "content-length").and_then(|v| v.parse::<usize>().ok()).unwrap_or(0).min(MAX);
    while buf.len() < head_end + want {
        let n = stream.read(&mut tmp).ok()?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    Some(buf)
}

fn handle_connection(stream: &mut TcpStream, sh: &Shared) -> Result<(), String> {
    let Some(bytes) = read_request(stream) else { return Ok(()) };
    let raw = String::from_utf8_lossy(&bytes);
    let (method, path, body) = parse_http(&raw)?;
    // WebSocket: the panel's live feed.
    if method == "GET"
        && path.split('?').next() == Some("/ws")
        && header_value(&raw, "upgrade").map_or(false, |u| u.eq_ignore_ascii_case("websocket"))
    {
        let Some(key) = header_value(&raw, "sec-websocket-key") else {
            return write_response(stream, 400, &json!({"ok": false, "message": "BAD UPGRADE"}));
        };
        let resp = format!(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
            crate::ws::accept_key(key)
        );
        stream.write_all(resp.as_bytes()).map_err(|e| e.to_string())?;
        return serve_socket(stream, sh);
    }
    // Cross-site write guard: refuse state-changing requests with Sec-Fetch-Site
    // other than same-origin or none (header absent is allowed).
    if method != "GET" && method != "HEAD" {
        if let Some(site) = header_value(&raw, "sec-fetch-site") {
            if site != "same-origin" && site != "none" {
                write_response(stream, 403, &json!({"ok": false, "message": "CROSS SITE"}))?;
                return Ok(());
            }
        }
    }
    // Panel files (public/), embedded in the binary. GET only; everything else is the JSON API.
    if method == "GET" || method == "HEAD" {
        let (p, q) = query_map(&path);
        if p == "/manifest.webmanifest" {
            let m = manifest(&sh.doc.lock().unwrap(), &q);
            return write_raw(stream, 200, "application/manifest+json; charset=utf-8", m.to_string().as_bytes(), method == "HEAD");
        }
        if let Some((status, ctype, bytes)) = crate::assets::serve(&path, &format!("{VERSION}")) {
            return write_raw(stream, status, ctype, &bytes, method == "HEAD");
        }
    }
    let (status, json) = dispatch(
        &method, &path, body, &sh.engine, &sh.doc, &sh.show_seq, &sh.warnings, &sh.show_path, sh.started, sh.port,
    );
    write_response(stream, status, &json)
}

fn write_raw(stream: &mut TcpStream, status: u16, ctype: &str, body: &[u8], head: bool) -> Result<(), String> {
    let reason = if status == 200 { "OK" } else { "Not Found" };
    let h = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(h.as_bytes()).map_err(|e| e.to_string())?;
    if !head {
        stream.write_all(body).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// The web app manifest. A kiosk's own (`?kiosk=id&key=...`) opens that kiosk; the key goes in the start address
/// only when it is right, because an iPad home-screen app doesn't share Safari's storage.
fn manifest(doc: &Value, q: &HashMap<String, String>) -> Value {
    let id = q.get("kiosk").filter(|s| !s.is_empty());
    let kiosk = id.and_then(|id| doc.get("kiosks").and_then(|k| k.get(id.as_str())));
    let valid_id = id.filter(|s| s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'));
    let key_ok = false; // kiosk keys arrive with the access store (not ported yet), so a key is never echoed
    let start = match valid_id {
        Some(id) => format!("/kiosk/{id}{}", if key_ok { format!("?key={}", q.get("key").cloned().unwrap_or_default()) } else { String::new() }),
        None => "/".into(),
    };
    let label = match id {
        Some(id) => format!("QLX {}", kiosk.and_then(|k| k.get("name")).and_then(|n| n.as_str()).filter(|s| !s.is_empty()).unwrap_or(id).to_uppercase()),
        None => "QLX".into(),
    };
    json!({
        "name": label, "short_name": label.chars().take(12).collect::<String>(),
        "id": id.map(|i| format!("/kiosk/{i}")).unwrap_or_else(|| "/".into()), "start_url": start, "scope": "/",
        "display": "fullscreen", "display_override": ["fullscreen", "standalone"], "orientation": "any",
        "background_color": "#07090b", "theme_color": "#07090b",
        "icons": [
            { "src": "/look/icons/qlx-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
            { "src": "/look/icons/qlx-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable" },
        ],
    })
}

/// One WebSocket client: hello, then its subscriptions, until it goes away.
fn serve_socket(stream: &mut TcpStream, sh: &Shared) -> Result<(), String> {
    let id = sh.hub.add(stream).map_err(|e| e.to_string())?;
    sh.hub.send(id, &json!({ "type": "hello", "version": VERSION }));
    let reader = stream.try_clone().map_err(|e| e.to_string())?;
    crate::ws::read_loop(reader, |m| {
        match m.get("type").and_then(|t| t.as_str()) {
            Some("levels") => {
                let spaces: Vec<String> = m.get("spaces").and_then(|v| v.as_array()).map(|a| a.iter().take(50).map(|s| s.as_str().map(String::from).unwrap_or_else(|| s.to_string())).collect()).unwrap_or_default();
                let sub = if spaces.is_empty() { None } else { Some(LevelSub { spaces, stage: m.get("stage").and_then(|v| v.as_bool()) == Some(true), programmer: m.get("programmer").and_then(|v| v.as_bool()) == Some(true) }) };
                sh.hub.set_levels(id, sub);
            }
            // the show summary and state now, for a client that cannot fetch /api/look (another origin)
            Some("show") => {
                let look = api_look(&sh.engine, &sh.doc, &sh.show_seq, &sh.warnings, &saved_info(&sh.show_path));
                sh.hub.send(id, &json!({ "type": "show", "show": look["show"] }));
                sh.hub.send(id, &json!({ "type": "state", "state": look["state"] }));
            }
            _ => {}
        }
    });
    sh.hub.remove(id);
    Ok(())
}

/// The 100 ms pump (Node `setInterval`): tick the engine, push state when it changes (and at least twice a second),
/// push the show when its sequence changes, push levels to subscribers.
fn pump(sh: &Shared, stop: &std::sync::atomic::AtomicBool) {
    let (mut last_seq, mut last_show, mut last_state_at) = (u64::MAX, 0u64, 0f64);
    let mut last_log = sh.engine.lock().unwrap().log.len();
    while !stop.load(std::sync::atomic::Ordering::SeqCst) {
        thread::sleep(std::time::Duration::from_millis(100));
        let now = now_ms();
        let (seq, show_seq) = {
            let mut e = sh.engine.lock().unwrap();
            e.tick(None);
            (e.runtime.seq, *sh.show_seq.lock().unwrap())
        };
        if sh.hub.is_empty() {
            last_seq = u64::MAX; // a client that connects later gets state straight away
            last_log = sh.engine.lock().unwrap().log.len();
            continue;
        }
        if show_seq != last_show {
            if last_show != 0 {
                let look = api_look(&sh.engine, &sh.doc, &sh.show_seq, &sh.warnings, &saved_info(&sh.show_path));
                sh.hub.broadcast_all(&json!({ "type": "show", "show": look["show"] }));
                last_seq = u64::MAX;
            }
            last_show = show_seq;
        }
        if seq != last_seq || now - last_state_at >= 500.0 {
            last_seq = seq;
            last_state_at = now;
            let look = api_look(&sh.engine, &sh.doc, &sh.show_seq, &sh.warnings, &saved_info(&sh.show_path));
            sh.hub.broadcast_all(&json!({ "type": "state", "state": look["state"] }));
        }
        // trigger log entries since last pass
        {
            let e = sh.engine.lock().unwrap();
            for entry in e.log.iter().skip(last_log) {
                sh.hub.broadcast_events(&json!({ "type": "event", "event": entry }));
            }
            last_log = e.log.len();
        }
        for (id, sub) in sh.hub.subscriptions() {
            let msg = levels_message(&sh.engine, &sub, show_seq);
            sh.hub.send(id, &msg);
        }
    }
}

fn levels_message(engine: &Arc<Mutex<LookEngine>>, sub: &LevelSub, show_seq: u64) -> Value {
    let eng = engine.lock().unwrap();
    let now = eng.now();
    let spaces: Vec<&String> = sub.spaces.iter().filter(|s| eng.show.spaces.contains_key(*s)).collect();
    if sub.programmer {
        let mut out = Map::new();
        for id in spaces {
            // An Edit readout, not the live DMX: untouched fields come from the base and overlays.
            let S = &eng.show.spaces[id];
            let mut rt = eng.runtime.spaces.get(id).cloned().unwrap_or_default();
            rt.manual.clear();
            rt.safe = false;
            rt.gm = None;
            rt.blackout = false;
            let opts = ResolveOpts { preview: true, fx: false, ..ResolveOpts::default() };
            let values = super::resolve::resolve_space(&eng.show, S, &rt, now, &opts);
            out.insert(id.clone(), fix_values_json(&values));
        }
        return json!({ "type": "programmerLevels", "seq": show_seq, "spaces": out });
    }
    let names: Vec<String> = spaces.iter().map(|s| (*s).clone()).collect();
    let out = levels_spaces(&eng, &names, sub.stage);
    json!({ "type": "levels", "stage": sub.stage, "spaces": out })
}

/// Swatches (`{i, c}`) per space, as the panel draws them. `stage` previews what the stage view shows.
fn levels_spaces(eng: &LookEngine, spaces: &[String], stage: bool) -> Value {
    let now = eng.now();
    let opts = ResolveOpts { preview: stage, ..ResolveOpts::default() };
    let resolved = super::resolve::resolve(&eng.show, &eng.runtime, now, &opts);
    let mut out = Map::new();
    for id in spaces.iter().filter(|s| eng.show.spaces.contains_key(*s)) {
        out.insert(id.clone(), super::swatch::space_swatches(&eng.show.spaces[id].fixtures, resolved.get(id)));
    }
    Value::Object(out)
}

fn fix_values_json(space: &super::resolve::SpaceState) -> Value {
    let mut o = Map::new();
    for (f, vals) in space {
        let mut m = Map::new();
        for (p, v) in vals {
            if p == "_cm" {
                if let Some(cm) = super::resolve::cm_from_tag(*v) {
                    m.insert("_cm".into(), json!(cm));
                }
            } else {
                m.insert(p.clone(), json!(v));
            }
        }
        o.insert(f.clone(), Value::Object(m));
    }
    Value::Object(o)
}

fn header_value<'a>(raw: &'a str, name: &str) -> Option<&'a str> {
    for line in raw.lines().skip(1) {
        if line.is_empty() || line == "\r" {
            break;
        }
        let line = line.trim_end_matches('\r');
        if let Some((k, v)) = line.split_once(':') {
            if k.eq_ignore_ascii_case(name) {
                return Some(v.trim());
            }
        }
    }
    None
}

fn parse_http(raw: &str) -> Result<(String, String, Value), String> {
    let mut lines = raw.split("\r\n");
    let req = lines.next().ok_or("empty request")?;
    let mut parts = req.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let path = parts.next().unwrap_or("/").to_string();
    let mut content_length = 0usize;
    for line in lines.by_ref() {
        if line.is_empty() {
            break;
        }
        if let Some(v) = line
            .split_once(':')
            .filter(|(k, _)| k.eq_ignore_ascii_case("content-length"))
            .map(|(_, v)| v.trim().parse().unwrap_or(0))
        {
            content_length = v;
        }
    }
    let body_str = {
        // body follows blank line
        if let Some(idx) = raw.find("\r\n\r\n") {
            let b = &raw[idx + 4..];
            if content_length > 0 {
                b.chars().take(content_length).collect::<String>()
            } else {
                b.to_string()
            }
        } else {
            String::new()
        }
    };
    let body = if body_str.trim().is_empty() {
        Value::Object(Map::new())
    } else {
        serde_json::from_str(&body_str).unwrap_or(Value::Object(Map::new()))
    };
    Ok((method, path, body))
}

fn write_response(stream: &mut TcpStream, status: u16, body: &Value) -> Result<(), String> {
    let text = serde_json::to_string(body).unwrap_or_else(|_| "{}".into());
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        _ => "Error",
    };
    let resp = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    stream.write_all(resp.as_bytes()).map_err(|e| e.to_string())
}

fn query_map(path: &str) -> (String, HashMap<String, String>) {
    let (p, q) = path.split_once('?').unwrap_or((path, ""));
    let mut map = HashMap::new();
    for pair in q.split('&').filter(|s| !s.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        map.insert(
            urlencoding_decode(k),
            urlencoding_decode(v),
        );
    }
    (p.to_string(), map)
}

fn urlencoding_decode(s: &str) -> String {
    let mut out = String::new();
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '+' => out.push(' '),
            '%' => {
                let h1 = chars.next().unwrap_or('0');
                let h2 = chars.next().unwrap_or('0');
                let hex = format!("{h1}{h2}");
                if let Ok(b) = u8::from_str_radix(&hex, 16) {
                    out.push(b as char);
                }
            }
            _ => out.push(c),
        }
    }
    out
}

fn dispatch(
    method: &str,
    path_full: &str,
    body: Value,
    engine: &Arc<Mutex<LookEngine>>,
    doc: &Arc<Mutex<Value>>,
    show_seq: &Arc<Mutex<u64>>,
    warnings: &Arc<Mutex<Vec<String>>>,
    show_path: &Path,
    started: f64,
    port: u16,
) -> (u16, Value) {
    let (path, q) = query_map(path_full);
    let key = format!("{method} {path}");
    match key.as_str() {
        "GET /api/look" => (200, api_look(engine, doc, show_seq, warnings, &saved_info(show_path))),
        "GET /api/show" => (200, doc.lock().unwrap().clone()),
        "GET /api/state" => {
            let eng = engine.lock().unwrap();
            (200, super::summary::runtime_state(&eng, *show_seq.lock().unwrap(), &saved_info(show_path)))
        }
        "GET /api/health" => {
            let eng = engine.lock().unwrap();
            let warns = warnings.lock().unwrap().len();
            (
                200,
                json!({
                    "started": started,
                    "version": VERSION,
                    "now": now_ms(),
                    "sacn": { "disabled": true },
                    "tsl": { "disabled": true },
                    "clients": 0,
                    "showFile": show_path.display().to_string(),
                    "warnings": warns,
                    "ports": { "http": port },
                    "show": { "name": eng.show.name },
                }),
            )
        }
        "GET /api/about" => {
            let eng = engine.lock().unwrap();
            (
                200,
                json!({
                    "ok": true,
                    "version": VERSION,
                    "ports": { "http": port },
                    "show": { "name": eng.show.name },
                    "update": { "message": "UPDATE CHECK OFF" },
                }),
            )
        }
        "GET /api/levels" => {
            let eng = engine.lock().unwrap();
            let spaces: Vec<String> = match q.get("space").filter(|s| !s.is_empty()) {
                Some(s) => s.split(',').map(String::from).collect(),
                None => eng.show.spaces.keys().cloned().collect(),
            };
            let stage = q.get("stage").map(|s| s == "1").unwrap_or(false);
            (200, json!({ "spaces": levels_spaces(&eng, &spaces, stage) }))
        }
        "GET /api/library" => {
            let kind = q.get("kind").map(|s| s.as_str()).unwrap_or("");
            let id = q.get("id").map(|s| s.as_str()).unwrap_or("");
            let seq = *show_seq.lock().unwrap();
            (200, api_library(engine, kind, id, seq))
        }
        "GET /api/log" => {
            let n = q
                .get("n")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(200)
                .min(500);
            let eng = engine.lock().unwrap();
            let start = eng.log.len().saturating_sub(n);
            (200, Value::Array(eng.log[start..].to_vec()))
        }
        "POST /api/command" => (200, api_command(engine, doc, show_seq, warnings, show_path, &body)),
        "POST /api/about/check" => {
            (
                200,
                json!({ "ok": true, "version": VERSION, "update": { "message": "UPDATE CHECK OFF" } }),
            )
        }
        _ => (404, json!({ "ok": false, "message": "NOT FOUND" })),
    }
}

/// The save readout: when the show file was last written. (Revision counting comes with show saving.)
pub(crate) fn saved_info(show_path: &Path) -> Value {
    let at = std::fs::metadata(show_path).and_then(|m| m.modified()).ok().map(|t| {
        let ms = t.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
        iso_ms(ms)
    });
    json!({ "at": at, "ok": true, "message": null, "rev": 1, "pending": 0, "savedAs": null, "savedAt": null })
}

/// `2026-12-15T09:29:47.081Z` from epoch milliseconds (UTC), like JS `toISOString`.
pub(crate) fn iso_ms(ms: i64) -> String {
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    // civil from days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z", rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000)
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

fn api_look(engine: &Arc<Mutex<LookEngine>>, doc: &Arc<Mutex<Value>>, show_seq: &Arc<Mutex<u64>>, warnings: &Arc<Mutex<Vec<String>>>, saved: &Value) -> Value {
    let eng = engine.lock().unwrap();
    let seq = *show_seq.lock().unwrap();
    let d = doc.lock().unwrap();
    let w = warnings.lock().unwrap();
    json!({
        "show": super::summary::show_summary(&eng, &d, seq, &w),
        "state": super::summary::runtime_state(&eng, seq, saved),
        "version": VERSION,
    })
}

fn api_library(engine: &Arc<Mutex<LookEngine>>, kind: &str, id: &str, seq: u64) -> Value {
    let eng = engine.lock().unwrap();
    let channels = |entries: &[super::show::Entry]| -> Vec<Value> {
        let mut by: HashMap<String, Map<String, Value>> = HashMap::new();
        for e in entries {
            let value = entry_value(&eng.show, e);
            let entry = by.entry(e.f.clone()).or_default();
            if value.is_none() && entry.get(&e.p).and_then(|v| v.get("value")).is_some() {
                continue;
            }
            let mut row = json!({ "name": e.p, "value": value });
            if let EntryVal::Preset(pid) = &e.v {
                if let Some(P) = eng.show.presets.get(pid) {
                    row.as_object_mut()
                        .unwrap()
                        .insert("palette".into(), json!(P.name));
                }
            }
            entry.insert(e.p.clone(), row);
        }
        let mut list: Vec<Value> = by
            .into_iter()
            .map(|(fixture, params)| {
                json!({
                    "fixture": fixture,
                    "params": params.into_values().collect::<Vec<_>>(),
                })
            })
            .collect();
        list.sort_by(|a, b| {
            a.get("fixture")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .cmp(b.get("fixture").and_then(|v| v.as_str()).unwrap_or(""))
        });
        list
    };
    match kind {
        "look" => {
            let Some(L) = eng.show.looks.get(id) else {
                return json!({ "ok": false, "message": "NO SUCH LIBRARY ITEM" });
            };
            json!({ "ok": true, "seq": seq, "channels": channels(&L.entries) })
        }
        "overlay" => {
            let Some(O) = eng.show.overlays.get(id) else {
                return json!({ "ok": false, "message": "NO SUCH LIBRARY ITEM" });
            };
            json!({ "ok": true, "seq": seq, "channels": channels(&O.entries) })
        }
        "fx" => {
            let Some(X) = eng.show.fx.get(id) else {
                return json!({ "ok": false, "message": "NO SUCH LIBRARY ITEM" });
            };
            if X.type_ == "chase" {
                let steps: Vec<Value> = X
                    .steps
                    .iter()
                    .map(|s| json!(channels(&s.entries)))
                    .collect();
                return json!({ "ok": true, "seq": seq, "steps": steps });
            }
            let p = X.param.as_deref().unwrap_or("intensity");
            let (min, max) = range_of(p);
            let mut out = json!({
                "ok": true,
                "seq": seq,
                "targets": X.fixtures,
                "param": p,
                "min": min,
                "max": max,
            });
            if X.mode.as_deref() == Some("rel") {
                out.as_object_mut()
                    .unwrap()
                    .insert("size".into(), json!(X.size));
            } else {
                out.as_object_mut()
                    .unwrap()
                    .insert("low".into(), json!(X.low));
                out.as_object_mut()
                    .unwrap()
                    .insert("high".into(), json!(X.high));
            }
            out
        }
        _ => json!({ "ok": false, "message": "NO SUCH LIBRARY ITEM" }),
    }
}

/// `place`: the show document with the new plan positions, checked by compiling it, swapped in and saved (as Node's
/// engine edit + onShowChange). Playback state carries on: no space, fixture or look changes.
fn run_recipe(
    eng: &mut LookEngine,
    cmd: &Value,
    doc: &Arc<Mutex<Value>>,
    show_seq: &Arc<Mutex<u64>>,
    warnings: &Arc<Mutex<Vec<String>>>,
    show_path: &Path,
) -> ExecResult {
    let refuse = |message: String| ExecResult {
        ok: false,
        message,
        ignored: false,
    };
    if let Some(r) = cmd.get("recipe") {
        if !r.is_null() {
            if let Ok(s) = serde_json::to_string(r) {
                if s.len() > 200_000 {
                    return refuse("RECIPE IS TOO LARGE".into());
                }
            }
        }
    }
    let current = doc.lock().unwrap().clone();
    let (next, mut message) = match recipe_edit(&current, cmd) {
        Ok(r) => r,
        Err(m) => return refuse(m),
    };
    let loaded = load_show(next);
    if let Some(e) = loaded.errors.first() {
        return refuse(format!("REFUSED: {}", e.to_uppercase()));
    }
    eng.show = loaded.show;
    eng.runtime.seq += 1;
    *show_seq.lock().unwrap() += 1;
    *warnings.lock().unwrap() = loaded.warnings;
    if let Err(e) = write_json_atomic(show_path, &loaded.doc) {
        message = format!("{message} · NOT SAVED: {e}");
    }
    *doc.lock().unwrap() = loaded.doc;
    ExecResult {
        ok: true,
        message,
        ignored: false,
    }
}

fn run_place(
    eng: &mut LookEngine,
    cmd: &Value,
    doc: &Arc<Mutex<Value>>,
    show_seq: &Arc<Mutex<u64>>,
    warnings: &Arc<Mutex<Vec<String>>>,
    show_path: &Path,
) -> ExecResult {
    let refuse = |message: String| ExecResult { ok: false, message, ignored: false };
    if let Some(problem) = check_place(&eng.show, cmd) {
        return refuse(problem.to_uppercase());
    }
    let positions = cmd.get("positions").and_then(|v| v.as_object()).cloned().unwrap_or_default();
    let current = doc.lock().unwrap().clone();
    let (next, mut message) = match place_edit(&current, &positions) {
        Ok(r) => r,
        Err(m) => return refuse(m),
    };
    let loaded = load_show(next);
    if let Some(e) = loaded.errors.first() {
        return refuse(format!("REFUSED: {}", e.to_uppercase()));
    }
    eng.show = loaded.show;
    eng.runtime.seq += 1;
    *show_seq.lock().unwrap() += 1;
    *warnings.lock().unwrap() = loaded.warnings;
    if let Err(e) = write_json_atomic(show_path, &loaded.doc) {
        message = format!("{message} · NOT SAVED: {e}");
    }
    *doc.lock().unwrap() = loaded.doc;
    ExecResult { ok: true, message, ignored: false }
}

fn write_json_atomic(path: &Path, value: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text + "\n").map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn api_command(
    engine: &Arc<Mutex<LookEngine>>,
    doc: &Arc<Mutex<Value>>,
    show_seq: &Arc<Mutex<u64>>,
    warnings: &Arc<Mutex<Vec<String>>>,
    show_path: &Path,
    body: &Value,
) -> Value {
    let cmds: Vec<Value> = if let Some(arr) = body.get("cmds").and_then(|v| v.as_array()) {
        arr.clone()
    } else if let Some(c) = body.get("cmd") {
        vec![c.clone()]
    } else {
        return json!({ "ok": false, "message": "NO COMMAND" });
    };
    if cmds.is_empty() {
        return json!({ "ok": false, "message": "NO COMMAND" });
    }
    let mut eng = engine.lock().unwrap();
    let mut last = ExecResult {
        ok: true,
        message: String::new(),
        ignored: false,
    };
    for c in &cmds {
        last = if c.get("op").and_then(|v| v.as_str()) == Some("place") {
            run_place(&mut eng, c, doc, show_seq, warnings, show_path)
        } else if c.get("op").and_then(|v| v.as_str()) == Some("recipe") {
            run_recipe(&mut eng, c, doc, show_seq, warnings, show_path)
        } else {
            eng.exec(c)
        };
        if !last.ok {
            break;
        }
    }
    json!({ "ok": last.ok, "message": last.message, "ignored": last.ignored })
}

// keep fx_level available for status-style helpers
#[allow(dead_code)]
fn _fx_lvl(eng: &LookEngine, id: &str, now: f64) -> Option<f64> {
    let X = eng.show.fx.get(id)?;
    let rt = eng.rt_ref(&X.space)?;
    let i = rt.fx.iter().find(|i| i.fx == id)?;
    Some(fx_level(X, i, now))
}

#[allow(dead_code)]
fn _ov_lvl(eng: &LookEngine, id: &str, now: f64) -> Option<f64> {
    let O = eng.show.overlays.get(id)?;
    let rt = eng.rt_ref(&O.space)?;
    let i = rt.overlays.iter().find(|i| i.overlay == id)?;
    Some(overlay_level(O, i, now))
}

#[allow(dead_code)]
fn _opts() -> ResolveOpts {
    ResolveOpts::default()
}
