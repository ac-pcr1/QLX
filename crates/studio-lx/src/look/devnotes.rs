//! DEV NOTES (Cargo feature `dev-tools`, off by default): a note, the panel image and the app state, written as
//! `<inbox>/<seq>_<unix>.json` + `.png` for `/fix-notes`. Nothing here touches show data. No network. Writes run on their
//! own thread, so a command or a request never waits for the disk. Design: docs/DEV-NOTES.md.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use super::engine::LookEngine;

const KEEP: usize = 16;
const LOG_LINES: usize = 20;
const NOTE_MAX: usize = 2000;
const PNG_MAX: usize = 6_000_000;

struct Ctx {
    dir: PathBuf,
    show_path: PathBuf,
    settings: Arc<Mutex<Value>>,
    seq: AtomicU64,
    /// Last notes still open for a picture: (seq, unix, bundle json).
    open: Mutex<VecDeque<(u64, u64, Value)>>,
    /// One writer at a time, so a note and its picture land in order.
    disk: Arc<Mutex<()>>,
}

static CTX: OnceLock<Ctx> = OnceLock::new();

/// Where the bundles go. `QLX_DEV_NOTES` wins. Run from a checkout (a `.claude/commands/fix-notes.md` in the working
/// folder): `./.dev-notes`, which is git-ignored. Otherwise `<show>.dev-notes` beside the show's data.
fn pick_dir(show_path: &Path) -> PathBuf {
    if let Some(d) = std::env::var_os("QLX_DEV_NOTES").filter(|d| !d.is_empty()) { return PathBuf::from(d); }
    if let Ok(cwd) = std::env::current_dir() {
        if cwd.join(".claude/commands/fix-notes.md").is_file() { return cwd.join(".dev-notes"); }
    }
    let s = show_path.to_string_lossy();
    PathBuf::from(format!("{}.dev-notes", s.strip_suffix(".qlx.json").or_else(|| s.strip_suffix(".json")).unwrap_or(&s)))
}

fn highest(dir: &Path) -> u64 {
    let mut top = 0;
    for sub in ["inbox", "archive"] {
        let Ok(rd) = std::fs::read_dir(dir.join(sub)) else { continue };
        for e in rd.flatten() {
            if let Some(n) = e.file_name().to_string_lossy().split('_').next().and_then(|n| n.parse::<u64>().ok()) { top = top.max(n); }
        }
    }
    top
}

/// Call once at start. Does nothing to the disk until a note is saved.
pub fn init(show_path: &Path, settings: Arc<Mutex<Value>>) {
    let dir = pick_dir(show_path);
    let seq = AtomicU64::new(highest(&dir));
    let _ = CTX.set(Ctx { dir, show_path: show_path.to_path_buf(), settings, seq, open: Mutex::new(VecDeque::new()), disk: Arc::new(Mutex::new(())) });
}

pub fn dir_text() -> Option<String> { CTX.get().map(|c| c.dir.display().to_string()) }

fn unix() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }

fn name(seq: u64, ts: u64, ext: &str) -> String { format!("{seq:04}_{ts}.{ext}") }

fn write_file(c: &Ctx, seq: u64, ts: u64, json: Value, png: Option<Vec<u8>>) {
    let (dir, lock) = (c.dir.join("inbox"), c.disk.clone());
    std::thread::spawn(move || {
        let _g = lock.lock().unwrap();
        if std::fs::create_dir_all(&dir).is_err() { return; }
        // Picture first: a bundle with a .json is complete once the .json is there.
        if let Some(p) = png { let _ = std::fs::write(dir.join(name(seq, ts, "png")), p); }
        let tmp = dir.join(format!(".{}.tmp", name(seq, ts, "json")));
        if std::fs::write(&tmp, serde_json::to_vec_pretty(&json).unwrap_or_default()).is_ok() { let _ = std::fs::rename(&tmp, dir.join(name(seq, ts, "json"))); }
    });
}

/// What the engine and the files know. The panel adds its own part (page, selection) in `panel`.
fn snapshot(eng: &LookEngine, show_seq: u64, by: &str) -> Value {
    let c = CTX.get().expect("dev notes started");
    let skip = |e: &&Value| e["cmd"]["op"] != "devnote";
    let mut rows: Vec<Value> = eng.log.iter().filter(skip).rev().take(LOG_LINES)
        .map(|e| json!({ "at": e["at"], "by": e["by"], "input": e["input"], "ok": e["ok"], "message": e["message"] })).collect();
    rows.reverse();
    let last = rows.iter().rev().find(|r| r["input"].as_str().is_some_and(|s| !s.is_empty())).cloned().unwrap_or(Value::Null);
    json!({
        "format": 1,
        "build": { "version": env!("CARGO_PKG_VERSION"), "commit": super::server::COMMIT },
        "by": by,
        "show": { "name": eng.show.name, "file": c.show_path.display().to_string(), "revision": show_seq },
        "lastCommand": last,
        "log": rows,
        "settings": c.settings.lock().unwrap().clone(),
    })
}

fn clean(text: &str) -> String { text.trim().chars().take(NOTE_MAX).collect() }

/// Save one bundle (the `NOTE` verb, or the panel's button). `png` is optional: the verb has none, the panel attaches it after.
fn save(eng: &LookEngine, show_seq: u64, by: &str, text: &str, png: Option<Vec<u8>>, panel: &Value) -> Result<u64, String> {
    let c = CTX.get().ok_or("DEV NOTES NOT STARTED")?;
    let text = clean(text);
    if text.is_empty() { return Err("NOTE NEEDS TEXT".into()); }
    let (seq, ts) = (c.seq.fetch_add(1, Ordering::SeqCst) + 1, unix());
    let mut j = snapshot(eng, show_seq, by);
    j["seq"] = json!(seq);
    j["unix"] = json!(ts);
    j["note"] = json!(text);
    j["image"] = if png.is_some() { json!(name(seq, ts, "png")) } else { Value::Null };
    if panel.is_object() { j["panel"] = panel.clone(); }
    let mut open = c.open.lock().unwrap();
    open.push_back((seq, ts, j.clone()));
    while open.len() > KEEP { open.pop_front(); }
    drop(open);
    write_file(c, seq, ts, j, png);
    Ok(seq)
}

/// The command `NOTE text`: state only; the panel sees the answer and sends its picture with `attach`.
pub fn run(eng: &LookEngine, show_seq: u64, c: &Value, by: &str) -> (bool, String) {
    match save(eng, show_seq, by, c["text"].as_str().unwrap_or(""), None, &Value::Null) {
        Ok(n) => (true, format!("NOTE {n} SAVED")),
        Err(m) => (false, m),
    }
}

fn decode_png(b64: &str) -> Result<Vec<u8>, String> {
    let p = crate::util::b64_decode(b64);
    if p.len() > PNG_MAX { return Err("IMAGE TOO LARGE".into()); }
    if !p.starts_with(&[0x89, b'P', b'N', b'G']) { return Err("NOT A PNG".into()); }
    Ok(p)
}

/// `POST /api/devnotes`: `{ note, png, panel }` saves a whole bundle; `{ seq, png, panel }` adds the picture and the
/// panel's part to a note the `NOTE` verb saved.
pub fn request(eng: &LookEngine, show_seq: u64, body: &Value) -> Value {
    if CTX.get().is_none() { return json!({ "ok": false, "message": "DEV NOTES NOT STARTED" }); }
    let png = match body["png"].as_str().filter(|s| !s.is_empty()).map(decode_png) { Some(Ok(p)) => Some(p), Some(Err(m)) => return json!({ "ok": false, "message": m }), None => None };
    let panel = &body["panel"];
    if let Some(seq) = body["seq"].as_u64() {
        let c = CTX.get().unwrap();
        let mut open = c.open.lock().unwrap();
        let Some(slot) = open.iter_mut().find(|o| o.0 == seq) else { return json!({ "ok": false, "message": format!("NOTE {seq} NOT OPEN") }) };
        if panel.is_object() { slot.2["panel"] = panel.clone(); }
        slot.2["image"] = if png.is_some() { json!(name(seq, slot.1, "png")) } else { slot.2["image"].clone() };
        let (ts, j) = (slot.1, slot.2.clone());
        drop(open);
        write_file(c, seq, ts, j, png);
        return json!({ "ok": true, "seq": seq, "message": format!("NOTE {seq} SAVED") });
    }
    match save(eng, show_seq, "panel", body["note"].as_str().unwrap_or(""), png, panel) {
        Ok(n) => json!({ "ok": true, "seq": n, "message": format!("NOTE {n} SAVED") }),
        Err(m) => json!({ "ok": false, "message": m }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_sort_and_dir_rules() {
        assert_eq!(name(7, 1_700_000_000, "png"), "0007_1700000000.png");
        let d = pick_dir(Path::new("/x/kgo.qlx.json"));
        assert!(d.ends_with("kgo.dev-notes") || std::env::var_os("QLX_DEV_NOTES").is_some() || d.ends_with(".dev-notes"));
        assert!(decode_png("AAAA").is_err());
    }
}
