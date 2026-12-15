//! What survives a restart: the trigger log file (`<show>.log.jsonl`, rolled at 5 MB), the saved state
//! (`<show>.state.json`) and the PATHS moves (`<show>.paths.json`). Port of `log-file.js` and `paths.js`.
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use crate::util::iso;

pub const LOG_MAX_BYTES: u64 = 5 * 1024 * 1024;
pub const LOG_KEEP: usize = 3;

/// `2026-12-15T10:00:00.123Z` to epoch milliseconds.
pub fn parse_iso(s: &str) -> Option<f64> {
    let b = s.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[10] != b'T' { return None; }
    let n = |a: usize, z: usize| s.get(a..z)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (n(0, 4)?, n(5, 7)?, n(8, 10)?, n(11, 13)?, n(14, 16)?, n(17, 19)?);
    let ms = if b.get(19) == Some(&b'.') { let f: String = s[20..].chars().take_while(|c| c.is_ascii_digit()).take(3).collect(); format!("{f:0<3}").parse::<i64>().ok()? } else { 0 };
    let (y2, m2) = if mo <= 2 { (y - 1, mo + 9) } else { (y, mo - 3) };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * m2 + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some((((days * 24 + h) * 60 + mi) * 60 + se) as f64 * 1000.0 + ms as f64)
}

fn to_line(e: &Value) -> String {
    let mut e = e.clone();
    if let Some(at) = e.get("at").and_then(|a| a.as_f64()) { e["at"] = json!(iso(at)); }
    format!("{e}\n")
}

fn from_line(line: &str) -> Option<Value> {
    let mut e: Value = serde_json::from_str(line).ok()?;
    let at = parse_iso(e.get("at")?.as_str()?)?;
    e["at"] = json!(at);
    Some(e)
}

fn read_entries(file: &Path, max: u64) -> Vec<Value> {
    let Ok(mut f) = fs::File::open(file) else { return vec![] };
    let size = f.metadata().map(|m| m.len()).unwrap_or(0);
    let start = size.saturating_sub(max);
    let mut buf = Vec::new();
    if f.seek(SeekFrom::Start(start)).is_err() || f.read_to_end(&mut buf).is_err() { return vec![]; }
    let text = String::from_utf8_lossy(&buf);
    let mut lines = text.split('\n');
    if start > 0 { lines.next(); }
    lines.filter(|l| !l.is_empty()).filter_map(from_line).collect()
}

/// The trigger log on disk.
pub struct TriggerLog {
    pub file: PathBuf,
    size: u64,
    max: u64,
    keep: usize,
}

impl TriggerLog {
    pub fn open(file: &Path) -> TriggerLog { Self::with(file, LOG_MAX_BYTES, LOG_KEEP) }
    pub fn with(file: &Path, max: u64, keep: usize) -> TriggerLog {
        let size = fs::metadata(file).map(|m| m.len()).unwrap_or(0);
        let mut t = TriggerLog { file: file.to_path_buf(), size, max, keep };
        if size > max { t.roll(); }
        t
    }
    fn rolled(&self, n: usize) -> PathBuf { PathBuf::from(format!("{}.{n}", self.file.display())) }
    fn roll(&mut self) {
        self.size = 0;
        let _ = fs::remove_file(self.rolled(self.keep));
        for n in (1..self.keep).rev() { if self.rolled(n).exists() { let _ = fs::rename(self.rolled(n), self.rolled(n + 1)); } }
        let _ = fs::rename(&self.file, self.rolled(1));
    }
    pub fn write(&mut self, e: &Value) {
        let line = to_line(e);
        let bytes = line.len() as u64;
        if self.size > 0 && self.size + bytes > self.max { self.roll(); }
        if let Some(d) = self.file.parent() { let _ = fs::create_dir_all(d); }
        if fs::OpenOptions::new().create(true).append(true).open(&self.file).and_then(|mut f| f.write_all(line.as_bytes())).is_ok() { self.size += bytes; }
    }
    /// Oldest first: the rolled files, then the live one.
    pub fn all(&self) -> Vec<Value> {
        let mut out = Vec::new();
        for n in (1..=self.keep).rev() { out.extend(read_entries(&self.rolled(n), self.max)); }
        out.extend(read_entries(&self.file, self.max));
        out
    }
    pub fn tail(&self, n: usize) -> Vec<Value> {
        let mut out = read_entries(&self.file, self.max);
        let mut k = 1;
        while out.len() < n && k <= self.keep {
            let mut older = read_entries(&self.rolled(k), self.max);
            older.append(&mut out);
            out = older;
            k += 1;
        }
        let skip = out.len().saturating_sub(n);
        out.split_off(skip)
    }
}

fn csv_cell(v: Option<&Value>) -> String {
    let mut s = match v { None | Some(Value::Null) => String::new(), Some(Value::String(s)) => s.clone(), Some(o) => o.to_string() };
    if s.starts_with(|c| "=+-@\t\r".contains(c)) { s = format!("'{s}"); }
    if s.contains(|c| "\",\r\n".contains(c)) { format!("\"{}\"", s.replace('"', "\"\"")) } else { s }
}

/// Log rows (as `GET /api/log` shapes them) as CSV for a spreadsheet.
pub fn log_csv(rows: &[Value]) -> String {
    let mut out = String::from("\u{feff}time,input,from,command,result,ok,space,operator,ip,mode,setup,device\r\n");
    for r in rows {
        let who = r.get("who");
        let w = |k: &str| csv_cell(who.and_then(|w| w.get(k)));
        let cells = [
            iso(r["at"].as_f64().unwrap_or(0.0)), csv_cell(r.get("input")), csv_cell(r.get("by")), csv_cell(r.get("line")), csv_cell(r.get("message")),
            if r["ok"] == json!(true) { "yes".into() } else { "no".into() }, csv_cell(r.get("space")), w("operator"), w("ip"), w("mode"),
            match who { Some(w) => if w["setup"] == json!(true) { "yes".into() } else { "no".into() }, None => String::new() }, w("device"),
        ];
        out.push_str(&cells.join(","));
        out.push_str("\r\n");
    }
    out
}

// ---- PATHS ----

pub fn movable(id: &str) -> Option<(&'static str, Option<&'static str>, &'static str)> {
    match id {
        "state" => Some(("file", Some(".json"), "STATE")),
        "log" => Some(("file", Some(".jsonl"), "TRIGGER LOG")),
        "history" => Some(("folder", None, "SHOW HISTORY")),
        "shows" => Some(("folder", None, "SHOWS FOLDER")),
        _ => None,
    }
}

/// `path` made absolute against `base` without touching the disk (`..` folded away).
pub fn resolve(base: &Path, p: &str) -> PathBuf {
    let joined = if Path::new(p).is_absolute() { PathBuf::from(p) } else { base.join(p) };
    let mut out = PathBuf::new();
    for c in joined.components() {
        match c {
            std::path::Component::ParentDir => { out.pop(); }
            std::path::Component::CurDir => {}
            c => out.push(c.as_os_str()),
        }
    }
    out
}

pub fn absolute(p: &Path) -> PathBuf { resolve(&std::env::current_dir().unwrap_or_default(), &p.to_string_lossy()) }

/// A new path for one row: resolved against the show's folder, checked, its folder made and written to once.
pub fn check_new_path(id: &str, raw: &str, base: &Path, others: &[PathBuf], forbid: &[PathBuf]) -> Result<PathBuf, String> {
    let Some((kind, ext, _)) = movable(id) else { return Err("THIS PATH CAN'T MOVE".into()) };
    let s = raw.trim();
    if s.is_empty() { return Err("PATH REQUIRED".into()); }
    if s.len() > 1024 || s.contains('\0') { return Err("BAD PATH".into()); }
    let p = resolve(base, s);
    let low = |x: &Path| x.to_string_lossy().to_lowercase();
    if kind == "file" && !low(&p).ends_with(ext.unwrap()) { return Err(format!("MUST END {}", ext.unwrap().to_uppercase())); }
    if others.iter().any(|o| low(o) == low(&p)) { return Err("ANOTHER QLX FILE USES THAT PATH".into()); }
    let sep = std::path::MAIN_SEPARATOR;
    if forbid.iter().any(|f| low(&p) == low(f) || low(&p).starts_with(&format!("{}{sep}", low(f)))) { return Err("NOT INSIDE THE QLX PROGRAM FOLDER".into()); }
    let dir = if kind == "folder" { p.clone() } else { p.parent().map(|d| d.to_path_buf()).unwrap_or_default() };
    if kind == "file" && p.is_dir() { return Err("THAT IS A FOLDER".into()); }
    if kind == "folder" && p.is_file() { return Err("THAT IS A FILE".into()); }
    let werr = |e: std::io::Error| format!("CAN'T WRITE THERE: {}", e.raw_os_error().map_or(e.to_string(), |_| e.kind().to_string().to_uppercase()));
    fs::create_dir_all(&dir).map_err(werr)?;
    let probe = dir.join(format!(".qlx-write-test-{}", std::process::id()));
    fs::write(&probe, "ok").map_err(werr)?;
    let _ = fs::remove_file(&probe);
    Ok(p)
}

pub fn read_paths(file: &Path) -> serde_json::Map<String, Value> {
    fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

/// The browser is on the QLX machine itself: a loopback connection, not forwarded, not in a container.
pub fn same_machine(ip: &str, forwarded: bool) -> bool {
    let loop_ = matches!(ip, "127.0.0.1" | "::1" | "::ffff:127.0.0.1");
    loop_ && !forwarded && !Path::new("/.dockerenv").exists() && std::env::var_os("QLX_IN_CONTAINER").is_none()
}

pub fn has_desktop() -> bool {
    cfg!(any(windows, target_os = "macos")) || std::env::var_os("DISPLAY").is_some() || std::env::var_os("WAYLAND_DISPLAY").is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_round_trips_and_the_log_rolls() {
        for ms in [0.0, 1.0e12 + 123.0, 1_797_000_000_456.0] { assert_eq!(parse_iso(&iso(ms)), Some(ms)); }
        let dir = std::env::temp_dir().join(format!("qlx-log-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let f = dir.join("a.log.jsonl");
        let mut t = TriggerLog::with(&f, 300, 2);
        for i in 0..20 { t.write(&json!({ "at": 1.0e12 + i as f64, "input": "T", "by": "x", "ok": true, "message": format!("m{i}") })); }
        let all = t.all();
        assert!(all.len() < 20 && all.last().unwrap()["message"] == "m19");
        assert_eq!(t.tail(3).len(), 3);
        assert!(dir.join("a.log.jsonl.1").exists());
        let _ = fs::remove_dir_all(&dir);
    }
}

use std::sync::{Arc, Mutex};

/// The files a running server keeps: state, trigger log and the PATHS moves.
pub struct Persist {
    pub on: bool,
    pub paths_file: PathBuf,
    pub moved: Mutex<serde_json::Map<String, Value>>,
    pub state_file: Mutex<PathBuf>,
    pub log_file: Mutex<PathBuf>,
    pub log: Arc<Mutex<Option<TriggerLog>>>,
    pub saved_seq: Mutex<u64>,
    /// `--state` / `--log` given at start: these rows can't move.
    pub start_state: bool,
    pub start_log: bool,
}

impl Persist {
    pub fn new(show_path: &Path, base: &str, on: bool, state: Option<PathBuf>, log: Option<PathBuf>, no_log: bool) -> Persist {
        let paths_file = PathBuf::from(format!("{base}.paths.json"));
        let moved = read_paths(&paths_file);
        let dir = absolute(show_path).parent().map(|d| d.to_path_buf()).unwrap_or_default();
        let moved_path = |id: &str| moved.get(id).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(|s| resolve(&dir, s));
        let state_file = state.clone().or_else(|| moved_path("state")).unwrap_or_else(|| PathBuf::from(format!("{base}.state.json")));
        let log_file = log.clone().or_else(|| moved_path("log")).unwrap_or_else(|| PathBuf::from(format!("{base}.log.jsonl")));
        let tl = (on && !no_log).then(|| TriggerLog::open(&log_file));
        Persist { on, paths_file, moved: Mutex::new(moved), state_file: Mutex::new(state_file), log_file: Mutex::new(log_file), log: Arc::new(Mutex::new(tl)),
            saved_seq: Mutex::new(0), start_state: state.is_some(), start_log: log.is_some() }
    }

    /// Write the state when it has changed since the last write (or when forced).
    pub fn save_state(&self, st: &Value, seq: u64, force: bool) {
        if !self.on { return; }
        let mut s = self.saved_seq.lock().unwrap();
        if !force && seq == *s { return; }
        *s = seq;
        let f = self.state_file.lock().unwrap().clone();
        if let Err(e) = super::files::write_json_atomic(&f, st) { eprintln!("state: {e}"); }
    }

    pub fn log_write(&self, e: &Value) {
        if let Some(t) = self.log.lock().unwrap().as_mut() { t.write(e); }
    }
}
