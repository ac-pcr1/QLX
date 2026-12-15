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
use super::fx::fx_level;
use super::output::all_frames;
use super::params::range_of;
use super::resolve::{entry_value, gm_level, overlay_level, ResolveOpts};
use super::bus::recipe_edit;
use super::edit::{check_place, place_edit};
use super::show::{load_show, load_show_file, EntryVal, ShowLoad};

const VERSION: &str = env!("CARGO_PKG_VERSION");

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

    let eng = Arc::clone(&engine);
    let doc_a = Arc::clone(&doc);
    let seq_a = Arc::clone(&show_seq);
    let warn_a = Arc::clone(&warnings);
    let show_path_a = show_path.clone();
    let listener_accept = listener.try_clone().map_err(|e| e.to_string())?;
    thread::spawn(move || {
        for stream in listener_accept.incoming() {
            let Ok(mut stream) = stream else { continue };
            let eng = Arc::clone(&eng);
            let doc_a = Arc::clone(&doc_a);
            let seq_a = Arc::clone(&seq_a);
            let warn_a = Arc::clone(&warn_a);
            let show_path_a = show_path_a.clone();
            thread::spawn(move || {
                let _ = handle_connection(
                    &mut stream,
                    &eng,
                    &doc_a,
                    &seq_a,
                    &warn_a,
                    &show_path_a,
                    started,
                    port,
                );
            });
        }
    });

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
    }
}

fn handle_connection(
    stream: &mut TcpStream,
    engine: &Arc<Mutex<LookEngine>>,
    doc: &Arc<Mutex<Value>>,
    show_seq: &Arc<Mutex<u64>>,
    warnings: &Arc<Mutex<Vec<String>>>,
    show_path: &Path,
    started: f64,
    port: u16,
) -> Result<(), String> {
    let mut buf = [0u8; 65536];
    let n = stream.read(&mut buf).map_err(|e| e.to_string())?;
    if n == 0 {
        return Ok(());
    }
    let raw = String::from_utf8_lossy(&buf[..n]);
    let (method, path, body) = parse_http(&raw)?;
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
        if let Some((status, ctype, bytes)) = crate::assets::serve(&path, VERSION) {
            return write_raw(stream, status, ctype, &bytes, method == "HEAD");
        }
    }
    let (status, json) = dispatch(
        &method, &path, body, engine, doc, show_seq, warnings, show_path, started, port,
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
        "GET /api/look" => (200, api_look(engine, doc, show_seq)),
        "GET /api/show" => (200, doc.lock().unwrap().clone()),
        "GET /api/state" => (200, api_state(engine)),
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
            let space = q
                .get("space")
                .cloned()
                .unwrap_or_else(|| {
                    let eng = engine.lock().unwrap();
                    eng.show.spaces.keys().cloned().collect::<Vec<_>>().join(",")
                });
            let stage = q.get("stage").map(|s| s == "1").unwrap_or(false);
            (200, api_levels(engine, &space, stage))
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

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

fn api_look(engine: &Arc<Mutex<LookEngine>>, doc: &Arc<Mutex<Value>>, show_seq: &Arc<Mutex<u64>>) -> Value {
    let eng = engine.lock().unwrap();
    let seq = *show_seq.lock().unwrap();
    let (profile_names, live) = {
        let d = doc.lock().unwrap();
        (d.get("profiles").cloned().unwrap_or(Value::Null), super::live::live_fixtures(&d))
    };
    let fixtures: Map<String, Value> = eng
        .show
        .fixtures
        .iter()
        .map(|(id, F)| {
            let mut params: Vec<&String> = F.params.iter().collect();
            params.sort();
            let mut o = json!({
                "label": F.label,
                "space": F.space,
                "universe": F.universe,
                "address": F.address,
                "footprint": F.mode.footprint,
                "profile": F.profile,
                "type": profile_names.get(&F.profile).and_then(|p| p.get("name")).and_then(|v| v.as_str()).unwrap_or(&F.profile),
                "params": params,
            });
            if live.contains(id) {
                o.as_object_mut().unwrap().insert("live".into(), Value::Bool(true));
            }
            if let Some((x, y)) = F.map {
                o.as_object_mut().unwrap().insert("map".into(), json!({ "x": x, "y": y }));
            }
            (id.clone(), o)
        })
        .collect();
    let spaces: Vec<Value> = eng
        .show
        .spaces
        .values()
        .map(|S| {
            json!({
                "id": S.id,
                "name": S.name,
                "hasSafe": !S.safe.is_empty(),
                "fixtures": S.fixtures,
            })
        })
        .collect();
    let looks: Map<String, Value> = eng
        .show
        .looks
        .iter()
        .map(|(id, L)| {
            (
                id.clone(),
                json!({ "id": id, "name": L.name, "space": L.space, "number": 1 }),
            )
        })
        .collect();
    let overlays: Map<String, Value> = eng
        .show
        .overlays
        .iter()
        .map(|(id, O)| {
            (
                id.clone(),
                json!({ "id": id, "name": O.name, "space": O.space, "number": 1 }),
            )
        })
        .collect();
    let fx: Map<String, Value> = eng
        .show
        .fx
        .iter()
        .map(|(id, X)| {
            (
                id.clone(),
                json!({
                    "id": id,
                    "name": X.name,
                    "space": X.space,
                    "type": X.type_,
                    "number": X.number.unwrap_or(1.0),
                }),
            )
        })
        .collect();
    let bus_recipes: Map<String, Value> = eng
        .show
        .effects_bus
        .recipes
        .iter()
        .map(|(id, R)| {
            (
                id.clone(),
                json!({
                    "name": R.fx.name,
                    "space": R.fx.space,
                    "kind": R.kind,
                    "type": R.fx.type_,
                }),
            )
        })
        .collect();
    let presets: Map<String, Value> = eng
        .show
        .presets
        .iter()
        .map(|(id, P)| (id.clone(), json!({ "id": id, "name": P.name })))
        .collect();
    let state_spaces: Map<String, Value> = eng
        .runtime
        .spaces
        .iter()
        .map(|(id, rt)| {
            (
                id.clone(),
                json!({
                    "look": rt.base.as_ref().and_then(|b| b.look.clone()),
                    "onAir": rt.on_air,
                    "safe": rt.safe,
                    "blackout": rt.blackout,
                    "gm": gm_level(rt, eng.now()),
                    "fxgm": super::bus::fxgm_level(rt, eng.now()),
                }),
            )
        })
        .collect();
    json!({
        "show": {
            "name": eng.show.name,
            "seq": seq,
            "spaces": spaces,
            "fixtures": fixtures,
            "looks": looks,
            "overlays": overlays,
            "fx": fx,
            "effectsBus": { "recipes": bus_recipes },
            "presets": presets,
        },
        "state": { "spaces": state_spaces, "seq": eng.runtime.seq },
        "version": VERSION,
    })
}

fn api_state(engine: &Arc<Mutex<LookEngine>>) -> Value {
    let eng = engine.lock().unwrap();
    // Minimal runtime dump
    let mut spaces = Map::new();
    for (id, rt) in &eng.runtime.spaces {
        spaces.insert(
            id.clone(),
            json!({
                "look": rt.base.as_ref().and_then(|b| b.look.clone()),
                "overlays": rt.overlays.iter().map(|i| i.overlay.clone()).collect::<Vec<_>>(),
                "fx": rt.fx.iter().map(|i| i.fx.clone()).collect::<Vec<_>>(),
                "onAir": rt.on_air,
                "safe": rt.safe,
                "blackout": rt.blackout,
            }),
        );
    }
    json!({ "seq": eng.runtime.seq, "spaces": spaces })
}

fn api_levels(engine: &Arc<Mutex<LookEngine>>, spaces: &str, _stage: bool) -> Value {
    let eng = engine.lock().unwrap();
    let resolved = eng.resolved(None);
    let mut out = Map::new();
    for sp in spaces.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if let Some(st) = resolved.get(sp) {
            let mut fixtures = Map::new();
            for (f, vals) in st {
                let mut o = Map::new();
                for (p, v) in vals {
                    if p == "_cm" {
                        continue;
                    }
                    o.insert(p.clone(), json!(v));
                }
                fixtures.insert(f.clone(), Value::Object(o));
            }
            out.insert(sp.to_string(), Value::Object(fixtures));
        }
    }
    // Also expose DMX frames summary for tests that want wire levels
    let _frames = all_frames(&eng.show, &resolved);
    json!({ "spaces": out })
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
