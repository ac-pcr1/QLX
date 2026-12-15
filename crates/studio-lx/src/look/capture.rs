//! DMX capture and record (LABS), see docs/design/capture.md. Reads the sACN monitor's merged levels and keeps them
//! as SNAPSHOT (one cue), STEP (a cue per key) or TIMELINE (changes with times). Raw levels per universe.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::sacn_monitor::SacnMonitor;
use crate::util::{b64_encode, now_ms};

const MAX_EVENTS: usize = 200_000;
const MAX_CAPTURES: usize = 200;
const SAMPLE_MS: u64 = 50;

struct Active {
    id: String,
    mode: &'static str,
    universes: Vec<u16>,
    started: f64,
    last: Vec<(u16, [u8; 512])>,
    stop: Arc<AtomicBool>,
}

#[derive(Default)]
struct Inner {
    captures: Vec<Value>,
    active: Option<Active>,
    seq: u64,
}

pub struct Recorder {
    inner: Mutex<Inner>,
    file: Option<PathBuf>,
    mon: Option<Arc<SacnMonitor>>,
}

fn find<'a>(v: &'a mut [Value], id: &str) -> Option<&'a mut Value> { v.iter_mut().find(|c| c["id"] == id) }

impl Recorder {
    pub fn new(file: Option<PathBuf>, mon: Option<Arc<SacnMonitor>>) -> Arc<Recorder> {
        let mut inner = Inner::default();
        if let Some(f) = &file {
            if let Some(Value::Array(a)) = std::fs::read_to_string(f).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).map(|v| v["captures"].clone()) {
                inner.captures = a;
            }
        }
        inner.seq = inner.captures.iter().filter_map(|c| c["id"].as_str().and_then(|s| s.strip_prefix('c')).and_then(|n| n.parse::<u64>().ok())).max().unwrap_or(0);
        // A recording left open by a restart is closed: it keeps what it has.
        for c in inner.captures.iter_mut() { if c["open"] == true { c["open"] = json!(false); } }
        Arc::new(Recorder { inner: Mutex::new(inner), file, mon })
    }

    fn save(&self, g: &Inner) -> Result<(), String> {
        let Some(f) = &self.file else { return Ok(()) };
        super::files::write_json_atomic(f, &json!({ "captures": g.captures }))
    }

    fn pick(&self, want: &[u16]) -> Result<Vec<u16>, String> {
        let Some(m) = &self.mon else { return Err("SACN MONITOR OFF".into()) };
        let live = m.live_universes();
        let u: Vec<u16> = if want.is_empty() { live } else { want.iter().copied().filter(|u| live.contains(u)).collect() };
        if u.is_empty() { Err("NOTHING LIVE".into()) } else { Ok(u) }
    }
    fn frame(&self, universes: &[u16]) -> Vec<(u16, [u8; 512])> {
        universes.iter().filter_map(|u| self.mon.as_ref().and_then(|m| m.merged(*u)).map(|l| (*u, l))).collect()
    }
    fn levels(frame: &[(u16, [u8; 512])]) -> Value {
        let mut o = serde_json::Map::new();
        for (u, l) in frame { o.insert(u.to_string(), json!(b64_encode(l))); }
        Value::Object(o)
    }
    fn new_id(g: &mut Inner) -> String { g.seq += 1; format!("c{}", g.seq) }
    fn room(g: &Inner) -> Result<(), String> { if g.captures.len() >= MAX_CAPTURES { Err(format!("{MAX_CAPTURES} CAPTURES: DELETE SOME")) } else { Ok(()) } }
    fn head(g: &mut Inner, mode: &str, name: &str, universes: &[u16]) -> (String, Value) {
        let id = Self::new_id(g);
        let nm = if name.trim().is_empty() { format!("{} {}", mode.to_uppercase(), id.trim_start_matches('c')) } else { name.trim().chars().take(60).collect() };
        (id.clone(), json!({ "id": id, "name": nm, "mode": mode, "at": now_ms(), "universes": universes, "merged": true, "open": false }))
    }

    /// One look frozen: the merged levels of the chosen (or all live) universes as a single cue.
    pub fn snapshot(&self, want: &[u16], name: &str) -> Result<Value, String> {
        let us = self.pick(want)?;
        let fr = self.frame(&us);
        let mut g = self.inner.lock().unwrap();
        Self::room(&g)?;
        let (_, mut c) = Self::head(&mut g, "snapshot", name, &us);
        c["cues"] = json!([{ "n": 1, "at": now_ms(), "levels": Self::levels(&fr) }]);
        g.captures.push(c.clone());
        self.save(&g)?;
        Ok(c)
    }

    /// Start a STEP recording (no cue yet); every `step_add` appends the current levels.
    pub fn step_start(&self, want: &[u16], name: &str) -> Result<Value, String> {
        let us = self.pick(want)?;
        let mut g = self.inner.lock().unwrap();
        if g.active.is_some() { return Err("ALREADY RECORDING: STOP FIRST".into()); }
        Self::room(&g)?;
        let (id, mut c) = Self::head(&mut g, "step", name, &us);
        c["cues"] = json!([]); c["open"] = json!(true);
        g.captures.push(c.clone());
        g.active = Some(Active { id, mode: "step", universes: us, started: now_ms(), last: vec![], stop: Arc::new(AtomicBool::new(false)) });
        self.save(&g)?;
        Ok(c)
    }
    pub fn step_add(&self) -> Result<Value, String> {
        let mut g = self.inner.lock().unwrap();
        let (id, us) = match &g.active { Some(a) if a.mode == "step" => (a.id.clone(), a.universes.clone()), _ => return Err("NO STEP RECORDING".into()) };
        let fr = self.frame(&us);
        if fr.is_empty() { return Err("NOTHING LIVE".into()); }
        let c = find(&mut g.captures, &id).ok_or("NO SUCH CAPTURE")?;
        let n = c["cues"].as_array().map_or(0, |a| a.len()) + 1;
        c["cues"].as_array_mut().unwrap().push(json!({ "n": n, "at": now_ms(), "levels": Self::levels(&fr) }));
        let out = c.clone();
        self.save(&g)?;
        Ok(out)
    }

    /// Start a TIMELINE: the first frame as `base`, then changes every 50 ms until STOP (or the event cap).
    pub fn timeline_start(self: &Arc<Self>, want: &[u16], name: &str) -> Result<Value, String> {
        let us = self.pick(want)?;
        let fr = self.frame(&us);
        let mut g = self.inner.lock().unwrap();
        if g.active.is_some() { return Err("ALREADY RECORDING: STOP FIRST".into()); }
        Self::room(&g)?;
        let (id, mut c) = Self::head(&mut g, "timeline", name, &us);
        c["base"] = Self::levels(&fr); c["events"] = json!([]); c["open"] = json!(true); c["durationMs"] = json!(0);
        g.captures.push(c.clone());
        let stop = Arc::new(AtomicBool::new(false));
        let started = now_ms();
        g.active = Some(Active { id: id.clone(), mode: "timeline", universes: us, started, last: fr, stop: stop.clone() });
        self.save(&g)?;
        let me = self.clone();
        std::thread::spawn(move || {
            while !stop.load(Ordering::SeqCst) {
                std::thread::sleep(std::time::Duration::from_millis(SAMPLE_MS));
                if stop.load(Ordering::SeqCst) { break; }
                if !me.sample() { break; }
            }
        });
        Ok(c)
    }
    /// One sample of the running timeline; false once it has ended.
    pub fn sample(&self) -> bool {
        let mut g = self.inner.lock().unwrap();
        let Some(a) = g.active.as_ref().filter(|a| a.mode == "timeline") else { return false };
        let (id, us, t0) = (a.id.clone(), a.universes.clone(), a.started);
        let now = now_ms();
        let fr = self.frame(&us);
        let mut ev: Vec<Value> = vec![];
        {
            let a = g.active.as_mut().unwrap();
            for (u, l) in &fr {
                let old = a.last.iter().position(|(x, _)| x == u);
                for k in 0..512 {
                    let was = old.map(|i| a.last[i].1[k]);
                    if was != Some(l[k]) && (was.is_some() || l[k] != 0) { ev.push(json!([(now - t0).round() as i64, u, k + 1, l[k]])); }
                }
            }
            a.last = fr;
        }
        let full = {
            let Some(c) = find(&mut g.captures, &id) else { return false };
            c["durationMs"] = json!((now - t0).round() as i64);
            let e = c["events"].as_array_mut().unwrap();
            e.extend(ev);
            e.len() >= MAX_EVENTS
        };
        if full { self.finish(&mut g, "FULL"); return false; }
        true
    }
    fn finish(&self, g: &mut Inner, why: &str) {
        if let Some(a) = g.active.take() {
            a.stop.store(true, Ordering::SeqCst);
            if let Some(c) = find(&mut g.captures, &a.id) { c["open"] = json!(false); if why == "FULL" { c["note"] = json!("STOPPED AT EVENT LIMIT"); } }
        }
        let _ = self.save(g);
    }
    pub fn stop(&self) -> Result<Value, String> {
        let mut g = self.inner.lock().unwrap();
        let id = g.active.as_ref().map(|a| a.id.clone()).ok_or("NOT RECORDING")?;
        self.finish(&mut g, "STOP");
        Ok(find(&mut g.captures, &id).map(|c| c.clone()).unwrap_or(Value::Null))
    }
    pub fn delete(&self, id: &str) -> Result<(), String> {
        let mut g = self.inner.lock().unwrap();
        if g.active.as_ref().map_or(false, |a| a.id == id) { return Err("RECORDING: STOP FIRST".into()); }
        let n = g.captures.len();
        g.captures.retain(|c| c["id"] != id);
        if g.captures.len() == n { return Err("NO SUCH CAPTURE".into()); }
        self.save(&g)
    }
    pub fn rename(&self, id: &str, name: &str) -> Result<(), String> {
        let mut g = self.inner.lock().unwrap();
        let c = find(&mut g.captures, id).ok_or("NO SUCH CAPTURE")?;
        c["name"] = json!(name.trim().chars().take(60).collect::<String>());
        self.save(&g)
    }

    /// The list (summaries) and the running recording; with `id`, the whole capture.
    pub fn view(&self, id: Option<&str>) -> Value {
        let g = self.inner.lock().unwrap();
        if let Some(id) = id {
            return match g.captures.iter().find(|c| c["id"] == id) { Some(c) => json!({ "ok": true, "capture": c }), None => json!({ "ok": false, "message": "NO SUCH CAPTURE" }) };
        }
        let list: Vec<Value> = g.captures.iter().rev().map(|c| json!({
            "id": c["id"], "name": c["name"], "mode": c["mode"], "at": c["at"], "universes": c["universes"], "open": c["open"], "note": c["note"],
            "cues": c["cues"].as_array().map(|a| a.len()), "events": c["events"].as_array().map(|a| a.len()), "durationMs": c["durationMs"],
        })).collect();
        let live = self.mon.as_ref().map(|m| m.live_universes()).unwrap_or_default();
        json!({ "ok": true, "monitor": self.mon.is_some(), "live": live, "recording": g.active.as_ref().map(|a| json!({ "id": a.id, "mode": a.mode })), "captures": list })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::look::sacn::{build_packet, Data};

    fn feed(m: &SacnMonitor, u: u16, ch: usize, v: u8) {
        let mut d = [0u8; 512];
        d[ch] = v;
        m.ingest(&build_packet(&Data { cid: &[9u8; 16], source_name: "SRC", priority: 100, sequence: 1, universe: u, data: &d, terminated: false, sync_address: 0 }), Some("10.0.0.9".into()), false);
    }
    fn lv(c: &Value, n: usize, u: u16) -> Vec<u8> { crate::util::b64_decode(c["cues"][n]["levels"][u.to_string()].as_str().unwrap()) }

    #[test]
    fn snapshot_step_timeline() {
        let m = SacnMonitor::new(&[], None, None, false);
        let r = Recorder::new(None, Some(m.clone()));
        assert_eq!(r.snapshot(&[], "x").unwrap_err(), "NOTHING LIVE");
        feed(&m, 3, 0, 200);
        let s = r.snapshot(&[], "").unwrap();
        assert_eq!(s["name"], "SNAPSHOT 1");
        assert_eq!(lv(&s, 0, 3)[0], 200);
        assert!(r.snapshot(&[7], "").is_err()); // asked for a universe that is not live

        r.step_start(&[3], "show").unwrap();
        assert!(r.step_start(&[3], "again").is_err());
        r.step_add().unwrap();
        feed(&m, 3, 1, 50);
        let c = r.step_add().unwrap();
        assert_eq!(c["cues"].as_array().unwrap().len(), 2);
        assert_eq!(lv(&c, 1, 3)[1], 50);
        r.stop().unwrap();
        assert!(r.stop().is_err());

        let t = r.timeline_start(&[3], "tl").unwrap();
        assert_eq!(t["mode"], "timeline");
        feed(&m, 3, 5, 99);
        std::thread::sleep(std::time::Duration::from_millis(200));
        let done = r.stop().unwrap();
        let ev = done["events"].as_array().unwrap();
        assert!(ev.iter().any(|e| e[1] == 3 && e[2] == 6 && e[3] == 99), "{ev:?}");
        // unchanged slots are not logged
        assert!(!ev.iter().any(|e| e[2] == 1), "{ev:?}");
        assert_eq!(r.view(None)["captures"].as_array().unwrap().len(), 3);
        r.delete("c1").unwrap();
        assert!(r.delete("c1").is_err());
    }

    #[test]
    fn saved_and_reloaded() {
        let dir = std::env::temp_dir().join(format!("qlx-cap-{}", std::process::id()));
        let f = dir.join("x.captures.json");
        let m = SacnMonitor::new(&[], None, None, false);
        feed(&m, 1, 0, 10);
        let r = Recorder::new(Some(f.clone()), Some(m.clone()));
        r.snapshot(&[], "keep").unwrap();
        let r2 = Recorder::new(Some(f), Some(m));
        assert_eq!(r2.view(None)["captures"][0]["name"], "keep");
        assert_eq!(r2.snapshot(&[], "").unwrap()["id"], "c2");
        let _ = std::fs::remove_dir_all(dir);
    }
}
