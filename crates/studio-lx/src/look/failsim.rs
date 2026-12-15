//! SETUP > PAIR > SIMULATE FAILOVER (port of `src/look/failover-sim.js`): a backup test that needs no second copy.
//! Two copies of this show and its live state run in memory as a pair, through the same pair code as two real
//! machines, with the network replaced by direct calls. Nothing here touches the running engine, its output, the
//! pair file or the peer.
//!   1. A leads with the live state; B starts blank and should follow on its first poll.
//!   2. B's output is checked against A's, channel by channel.
//!   3. A stops answering. B should take the lead after the failover time.
//!   4. B's output after takeover is checked against A's last output.
//!   5. The new leader runs a command.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::engine::LookEngine;
use super::peer::{Env, Link, PairRun, ROLE_FOLLOWER, ROLE_LEADER, ROLE_SYNCING};
use crate::util::now_ms;

pub type Frames = HashMap<String, HashMap<u16, Vec<u8>>>;

/// Channels that differ between two frame sets, and how many were compared: (compared, differ).
pub fn frame_diff(a: &Frames, b: &Frames) -> (u64, u64) {
    let (mut compared, mut differ) = (0, 0);
    for (space, unis) in a {
        for (u, buf) in unis {
            let other = b.get(space).and_then(|m| m.get(u));
            for (i, v) in buf.iter().enumerate() {
                compared += 1;
                if other.map_or(true, |o| o.get(i) != Some(v)) { differ += 1; }
            }
        }
    }
    (compared, differ)
}

struct SimEnv { eng: Arc<Mutex<LookEngine>>, doc: Value }
impl Env for SimEnv {
    fn now(&self) -> f64 { now_ms() }
    fn log(&self, _typ: &str, _data: Value) {}
    fn looks_tag(&self) -> String { "sim".into() }
    fn export_state(&self, with_looks: bool) -> Value {
        let mut o = json!({ "runtime": self.eng.lock().unwrap().state_json(), "tag": "sim", "kill": null });
        if with_looks { o["looks"] = self.doc.clone(); }
        o
    }
    fn import_state(&self, snap: &Value) {
        if let Some(rt) = snap.get("runtime") { self.eng.lock().unwrap().load_state(rt, true); }
    }
    fn exec(&self, env: &Value) -> Value {
        let input = env["input"].as_str().map(String::from).unwrap_or_else(|| env["cmd"]["op"].as_str().unwrap_or("?").to_string());
        let by = env["by"].as_str().unwrap_or("api").to_string();
        let r = self.eng.lock().unwrap().exec_raw_logged(&env["cmd"], &input, &by);
        json!({ "ok": r.ok, "message": r.message })
    }
    fn on_role(&self, _role: &str, _prev: Option<&str>, _reason: &str) {}
    fn on_self(&self) {}
}

struct SimLink { peer: Arc<OnceLock<Arc<PairRun>>>, down: Arc<AtomicBool> }
impl SimLink {
    fn call(&self, f: impl FnOnce(&PairRun) -> Value) -> Result<Value, String> {
        if self.down.load(Ordering::SeqCst) { return Err("fetch failed".into()); }
        match self.peer.get() { Some(p) => Ok(f(p)), None => Err("fetch failed".into()) }
    }
}
impl Link for SimLink {
    fn sync(&self, body: &Value) -> Result<Value, String> { self.call(|p| p.handle_sync(body)) }
    fn apply(&self, body: &Value) -> Result<Value, String> { self.call(|p| p.handle_apply(body)) }
    fn promote(&self, body: &Value) -> Result<Value, String> { self.call(|p| p.handle_promote(body)) }
    fn post(&self, _path: &str, _body: &Value, _ms: u64) -> Result<Value, String> { Err("not in the simulation".into()) }
}

fn make(show: &super::show::Show, doc: &Value, state: Option<&Value>) -> Result<Arc<Mutex<LookEngine>>, String> {
    let loaded = super::show::load_show(doc.clone());
    if let Some(e) = loaded.errors.first() { return Err(e.clone()); }
    let _ = show;
    let mut e = LookEngine::new(loaded.show);
    if let Some(s) = state { e.load_state(s, true); }
    Ok(Arc::new(Mutex::new(e)))
}

fn frames_of(eng: &Arc<Mutex<LookEngine>>, at: f64) -> Frames {
    let e = eng.lock().unwrap();
    super::output::all_frames(&e.show, &e.resolved(Some(at)))
}

fn wait_for(limit: Duration, step: Duration, f: impl Fn() -> bool) -> bool {
    let t = Instant::now();
    while !f() && t.elapsed() < limit { std::thread::sleep(step); }
    f()
}

/// `state`: the running engine's state; `doc`: its show document; `cfg`: the pair timing (pollMs, failoverMs).
pub fn simulate(show: &super::show::Show, doc: &Value, state: &Value, cfg: &Value) -> Value {
    let mut c = super::pair::config(&json!({ "enabled": true, "peer": "sim-b", "key": "simsimsimsimsimsimsim",
        "pollMs": cfg["pollMs"], "failoverMs": cfg["failoverMs"], "priorityOffset": cfg["priorityOffset"] }));
    c["enabled"] = json!(true);
    let (failover_ms, poll_ms) = (c["failoverMs"].as_f64().unwrap_or(1500.0), c["pollMs"].as_f64().unwrap_or(200.0));
    let mut steps: Vec<Value> = vec![];
    let mut step = |label: &str, ok: bool, detail: String| { steps.push(json!({ "label": label, "ok": ok, "detail": detail })); ok };
    let (eng_a, eng_b) = match (make(show, doc, Some(state)), make(show, doc, None)) {
        (Ok(a), Ok(b)) => (a, b),
        (Err(e), _) | (_, Err(e)) => return json!({ "ok": false, "message": format!("SIMULATION FAILED: {}", e.to_uppercase()) }),
    };
    let a_down = Arc::new(AtomicBool::new(false));
    let (slot_a, slot_b) = (Arc::new(OnceLock::new()), Arc::new(OnceLock::new()));
    let t0 = Instant::now();
    let node = |n: &str, peer: &str| { let mut x = c.clone(); x["node"] = json!(n); x["peer"] = json!(peer); x };
    let pa = PairRun::start(node("A", "sim-b"), "sim-a".into(), true, Arc::new(SimEnv { eng: eng_a.clone(), doc: doc.clone() }),
        Arc::new(SimLink { peer: slot_b.clone(), down: Arc::new(AtomicBool::new(false)) }));
    let pb = PairRun::start(node("B", "sim-a"), "sim-b".into(), false, Arc::new(SimEnv { eng: eng_b.clone(), doc: Value::Null }),
        Arc::new(SimLink { peer: slot_a.clone(), down: a_down.clone() }));
    let _ = slot_a.set(pa.clone());
    let _ = slot_b.set(pb.clone());
    eng_a.lock().unwrap().pair_hook = Some(super::engine::PairHook { q: pa.queues(), public: Arc::clone(&pa.public), role: pa.role_handle() });
    eng_b.lock().unwrap().pair_hook = Some(super::engine::PairHook { q: pb.queues(), public: Arc::clone(&pb.public), role: pb.role_handle() });
    let done = |ok_steps: &[Value], extra: Value| -> Value {
        let mut o = json!({ "ok": ok_steps.iter().all(|s| s["ok"] == true), "steps": ok_steps, "failoverMs": failover_ms as i64, "pollMs": poll_ms as i64 });
        if let (Some(a), Some(b)) = (o.as_object_mut(), extra.as_object()) { for (k, v) in b { a.insert(k.clone(), v.clone()); } }
        o
    };
    let finish = |pa: &Arc<PairRun>, pb: &Arc<PairRun>| { pa.close(); pb.close(); };

    // 1. sync
    let t = Instant::now();
    let limit = Duration::from_millis((failover_ms * 3.0 + 3000.0).min(12000.0) as u64);
    let followed = wait_for(limit, Duration::from_millis(10), || pb.role() == ROLE_FOLLOWER);
    let sync_ms = t.elapsed().as_millis() as i64;
    let role_name = if pb.role() == ROLE_SYNCING { "SYNCING" } else if pb.role() == ROLE_LEADER { "LEADER" } else { "FOLLOWER" };
    if !step("BACKUP FOLLOWS", followed, if followed { format!("{sync_ms} MS") } else { format!("STILL {role_name}") }) {
        finish(&pa, &pb);
        return done(&steps, json!({}));
    }
    // 2. output match while following
    std::thread::sleep(Duration::from_millis((poll_ms * 2.0) as u64));
    let mut now = now_ms();
    let (cmp, differ) = frame_diff(&frames_of(&eng_a, now), &frames_of(&eng_b, now));
    step("OUTPUT MATCH", differ == 0, format!("{}/{} CH", cmp - differ, cmp));
    let channels = cmp;
    // 3. the leader stops
    now = now_ms();
    let last_a = frames_of(&eng_a, now);
    pa.close();
    a_down.store(true, Ordering::SeqCst);
    let t = Instant::now();
    let took = wait_for(Duration::from_millis((failover_ms * 2.0 + 1000.0) as u64), Duration::from_millis(5), || pb.role() == ROLE_LEADER);
    let takeover_ms = t.elapsed().as_millis() as i64;
    step("BACKUP TAKES LEAD", took && takeover_ms as f64 <= failover_ms + poll_ms * 2.0 + 200.0,
        if took { format!("{takeover_ms} MS \u{b7} SET {} MS", failover_ms as i64) } else { "NO TAKEOVER".into() });
    // 4. output after takeover, against A's last output at the same instant
    let (cmp2, differ2) = frame_diff(&last_a, &frames_of(&eng_b, now));
    step("OUTPUT AFTER TAKEOVER", differ2 == 0, format!("{}/{} CH", cmp2 - differ2, cmp2));
    // 5. the new leader runs commands (BLACKOUT set to what it already is: a real command through the pair)
    let r = {
        let mut e = eng_b.lock().unwrap();
        let sp = e.show.spaces.keys().next().cloned().unwrap_or_default();
        let on = e.rt_ref(&sp).map_or(false, |r| r.blackout);
        let cmd = json!({ "op": "blackout", "space": sp, "on": on });
        match e.forward(&cmd, "SIM", "sim") {
            Some(r) => (r.ok, true, r.message),
            None => { let r = e.exec_raw_logged(&cmd, "SIM", "sim"); (r.ok, false, r.message) }
        }
    };
    step("NEW LEADER RUNS COMMANDS", r.0 && !r.1, if r.0 { if r.1 { "FORWARDED".into() } else { "RUN".to_string() } } else { r.2.to_uppercase() });
    finish(&pa, &pb);
    done(&steps, json!({ "syncMs": sync_ms, "takeoverMs": if took { json!(takeover_ms) } else { Value::Null }, "channels": channels, "totalMs": t0.elapsed().as_millis() as i64 }))
}
