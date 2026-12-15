//! Redundancy: two copies of the controller back each other up. Port of `src/peer.js` (`PeerNode`) and the runtime
//! half of `src/look/pair.js` (`LookPair`).
//!
//! Roles: `syncing` (just started: sends nothing until it has the peer's state, or knows the peer is gone), `leader`
//! (runs every command, sends at the show's priority), `follower` (copies the leader's state every poll, sends the
//! same levels at a lower priority). Both copies receive every RossTalk line and closure; the leader runs it, the
//! follower holds it as pending until the leader's next answer shows the same input was run, else forwards it, and on
//! takeover runs anything still pending. Commands sent to the follower are passed to the leader. A copy that starts
//! never leads while the peer is leading. If both end up leading, the higher term wins, then the lower rank (A). The
//! follower takes over when the leader has not answered for `failoverMs`. Nothing hands the lead back automatically.
//!
//! Locks: the engine's `exec` hook runs with the engine locked, so it only touches `Queues`, `Pub` and atomics
//! (leaf locks). The node core is locked by the poll threads and the peer routes, and calls into the engine.

use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::pair::link_error;

pub const ROLE_SYNCING: u8 = 0;
pub const ROLE_LEADER: u8 = 1;
pub const ROLE_FOLLOWER: u8 = 2;
pub fn role_name(r: u8) -> &'static str { match r { ROLE_LEADER => "leader", ROLE_FOLLOWER => "follower", _ => "syncing" } }

/// What a copy needs from the server around it.
pub trait Env: Send + Sync {
    fn now(&self) -> f64;
    fn log(&self, typ: &str, data: Value);
    fn looks_tag(&self) -> String;
    fn export_state(&self, with_looks: bool) -> Value;
    fn import_state(&self, snap: &Value);
    /// Run a command envelope `{cmd, input, by, setup}` here, with no forwarding.
    fn exec(&self, env: &Value) -> Value;
    fn on_role(&self, role: &str, prev: Option<&str>, reason: &str);
    fn on_self(&self);
}

/// The calls to the other copy.
pub trait Link: Send + Sync {
    fn sync(&self, body: &Value) -> Result<Value, String>;
    fn apply(&self, body: &Value) -> Result<Value, String>;
    fn promote(&self, body: &Value) -> Result<Value, String>;
    fn post(&self, path: &str, body: &Value, ms: u64) -> Result<Value, String>;
}

#[derive(Clone)]
pub struct Settings { pub poll_ms: f64, pub failover_ms: f64, pub startup_grace_ms: f64, pub forward_after_ms: f64, pub replay_max_age_ms: f64, pub dedupe_ms: f64, pub match_window_ms: f64, pub recent_keep_ms: f64 }
impl Settings {
    pub fn new(poll_ms: f64, failover_ms: f64) -> Self {
        Settings { poll_ms, failover_ms, startup_grace_ms: 3000.0, forward_after_ms: 800.0, replay_max_age_ms: 3000.0, dedupe_ms: 2000.0, match_window_ms: 1500.0, recent_keep_ms: 5000.0 }
    }
}

#[derive(Clone, Default)]
pub struct Peer { pub node: Option<String>, pub rank: Option<i64>, pub role: Option<String>, pub term: Option<i64>, pub ok: bool, pub last_ok: Option<f64>, pub rtt_ms: Option<i64>, pub error: Option<String> }

#[derive(Clone)]
struct Pending { id: u64, key: Option<String>, env: Value, at: f64, forwarding: bool }
struct Recent { seq: u64, key: String, at: f64, claimed: bool }

#[derive(Default)]
pub struct Queues {
    pending: Vec<Pending>,
    recent: Vec<Recent>,
    seq: u64,
    pid: u64,
    matched: HashSet<u64>,
    to_report: Vec<u64>,
    /// Non-broadcast commands waiting to go to the leader.
    outbox: Vec<Value>,
}

/// What the engine hook and the readers see, with no core lock.
#[derive(Default)]
pub struct Pub {
    pub status: Mutex<Value>,
    pub leader_letter: Mutex<Option<String>>,
}

pub fn input_key(env: &Value) -> String {
    env.get("key").and_then(|k| k.as_str()).map(String::from).unwrap_or_else(|| format!("{}|{}", env["cmd"]["op"].as_str().unwrap_or(""), env["cmd"]))
}

struct Core {
    node: String,
    rank: i64,
    station: String,
    instance: String,
    s: Settings,
    term: i64,
    started_at: f64,
    last_peer_ok: Option<f64>,
    peer: Peer,
    polling: bool,
    takeovers: u64,
    self_seen: bool,
    forward_due: bool,
    start_as_leader: bool,
    role_init: bool,
}

pub struct PairRun {
    core: Mutex<Core>,
    q: Arc<Mutex<Queues>>,
    pub public: Arc<Pub>,
    role: Arc<AtomicU8>,
    env: Arc<dyn Env>,
    link: Arc<dyn Link>,
    stop: Arc<std::sync::atomic::AtomicBool>,
    pub cfg: Value,
    pub copy_error: Mutex<Option<String>>,
}

fn rank_of(node: &str) -> i64 { node.bytes().next().map_or(1, |b| b as i64 - 64) }

impl PairRun {
    pub fn start(cfg: Value, instance: String, start_as_leader: bool, env: Arc<dyn Env>, link: Arc<dyn Link>) -> Arc<PairRun> {
        let node = cfg["node"].as_str().unwrap_or("A").to_uppercase();
        let s = Settings::new(cfg["pollMs"].as_f64().unwrap_or(200.0), cfg["failoverMs"].as_f64().unwrap_or(1500.0));
        let now = env.now();
        let p = Arc::new(PairRun {
            core: Mutex::new(Core { rank: rank_of(&node), node, station: "qlx".into(), instance, s, term: 0, started_at: now, last_peer_ok: None, peer: Peer::default(),
                polling: false, takeovers: 0, self_seen: false, forward_due: false, start_as_leader, role_init: false }),
            q: Arc::new(Mutex::new(Queues::default())), public: Arc::new(Pub::default()),
            role: Arc::new(AtomicU8::new(ROLE_SYNCING)), env, link, stop: Arc::new(Default::default()), cfg, copy_error: Mutex::new(None),
        });
        {
            let mut c = p.core.lock().unwrap();
            if c.start_as_leader { c.term = c.term.max(1); p.set_role(&mut c, ROLE_LEADER, "paired while running", false); }
            else { p.set_role(&mut c, ROLE_SYNCING, "starting", false); }
            p.publish(&c);
        }
        for kind in 0..3 {
            let me = Arc::clone(&p);
            std::thread::spawn(move || me.thread(kind));
        }
        p
    }

    pub fn close(&self) { self.stop.store(true, Ordering::SeqCst); }
    pub fn role(&self) -> u8 { self.role.load(Ordering::SeqCst) }
    pub fn leading(&self) -> bool { self.role() == ROLE_LEADER }
    pub fn role_handle(&self) -> Arc<AtomicU8> { Arc::clone(&self.role) }
    pub fn queues(&self) -> Arc<Mutex<Queues>> { Arc::clone(&self.q) }
    pub fn leader_letter(&self) -> Option<String> { self.public.leader_letter.lock().unwrap().clone() }
    pub fn status(&self) -> Value { self.public.status.lock().unwrap().clone() }
    /// A call to the other copy (HAND OVER pressed on the follower, KILL).
    pub fn post_peer(&self, path: &str, body: &Value, ms: u64) -> Result<Value, String> { self.link.post(path, body, ms) }

    fn thread(self: Arc<Self>, kind: u8) {
        while !self.stop.load(Ordering::SeqCst) {
            match kind {
                0 => { self.poll(); std::thread::sleep(Duration::from_millis(self.core.lock().unwrap().s.poll_ms as u64)); }
                1 => { self.evaluate(); std::thread::sleep(Duration::from_millis(100)); }
                _ => { self.pump_outbox(); std::thread::sleep(Duration::from_millis(25)); }
            }
        }
    }

    fn set_role(&self, c: &mut Core, role: u8, reason: &str, log: bool) {
        let prev = self.role.swap(role, Ordering::SeqCst);
        let had_prev = c.role_init;
        c.role_init = true;
        let (pn, nn) = (role_name(prev), role_name(role));
        if log && prev != role {
            self.env.log(if role == ROLE_LEADER { "takeover" } else { "role" }, json!({ "node": c.node, "term": c.term, "from": pn, "to": nn, "reason": reason }));
        }
        if role == ROLE_LEADER && had_prev && prev != ROLE_LEADER { c.takeovers += 1; }
        self.publish(c);
        self.env.on_role(nn, if had_prev { Some(pn) } else { None }, reason);
    }

    fn publish(&self, c: &Core) {
        let role = self.role();
        let now = self.env.now();
        let leader = if role == ROLE_LEADER { Some(c.node.clone()) } else if c.peer.role.as_deref() == Some("leader") { c.peer.node.clone() } else { None };
        *self.public.leader_letter.lock().unwrap() = leader.clone();
        let pending = self.q.lock().unwrap().pending.len();
        let peer = json!({ "node": c.peer.node, "role": c.peer.role, "term": c.peer.term, "ok": c.peer.ok,
            "lastOkMsAgo": c.peer.last_ok.map(|t| (now - t) as i64), "rttMs": c.peer.rtt_ms, "error": c.peer.error.as_deref().and_then(link_error) });
        let mut st = json!({
            "paired": true, "node": c.node, "role": role_name(role), "term": c.term, "takeovers": c.takeovers, "pending": pending,
            "peerUrl": self.cfg["peer"], "failoverMs": self.cfg["failoverMs"], "pollMs": self.cfg["pollMs"], "priorityOffset": self.cfg["priorityOffset"],
            "leader": leader, "copyError": *self.copy_error.lock().unwrap(), "peer": peer,
        });
        if c.peer.node.is_none() && c.peer.error.is_none() && !c.peer.ok { st["peer"] = json!({ "node": null, "role": null, "term": null, "ok": false, "lastOkMsAgo": null, "rttMs": null, "error": null }); }
        *self.public.status.lock().unwrap() = st;
    }

    // ---------- the poll ----------
    fn poll(&self) {
        let (body, t0, fail_ms) = {
            let mut c = self.core.lock().unwrap();
            if c.polling { return; }
            c.polling = true;
            let report: Vec<u64> = std::mem::take(&mut self.q.lock().unwrap().to_report);
            (json!({ "station": c.station, "node": c.node, "rank": c.rank, "term": c.term, "role": role_name(self.role()), "looksTag": self.env.looks_tag(), "matched": report, "instance": c.instance }),
             self.env.now(), c.s.failover_ms)
        };
        let reported: Vec<u64> = body["matched"].as_array().map(|a| a.iter().filter_map(|x| x.as_u64()).collect()).unwrap_or_default();
        let _ = fail_ms;
        let r = self.link.sync(&body);
        let mut c = self.core.lock().unwrap();
        c.polling = false;
        match r {
            Ok(resp) => { let rtt = (self.env.now() - t0) as i64; self.on_answer(&mut c, &resp, rtt); }
            Err(e) => { c.peer.ok = false; c.peer.error = Some(e); let mut q = self.q.lock().unwrap(); let mut back = reported; back.append(&mut q.to_report); q.to_report = back; }
        }
        self.evaluate_locked(&mut c);
        self.publish(&c);
    }

    fn on_answer(&self, c: &mut Core, resp: &Value, rtt: i64) {
        let now = self.env.now();
        if resp.get("station").and_then(|s| s.as_str()).map_or(false, |s| s != c.station) {
            c.peer.ok = false;
            c.peer.error = Some(format!("The other copy runs the {} station file, not {}. Check --peer.", resp["station"].as_str().unwrap_or(""), c.station));
            return;
        }
        let rnode = resp.get("node").and_then(|v| v.as_str()).map(String::from);
        let rrank = resp.get("rank").and_then(|v| v.as_i64());
        if resp.get("instance").and_then(|v| v.as_str()) == Some(c.instance.as_str()) {
            c.peer = Peer { node: rnode, rank: rrank, role: None, term: None, ok: false, last_ok: c.peer.last_ok, rtt_ms: Some(rtt), error: Some("The peer address is this copy. Point --peer at the other machine.".into()) };
            if !c.self_seen { c.self_seen = true; self.env.on_self(); }
            return;
        }
        let rrole = resp.get("role").and_then(|v| v.as_str()).map(String::from);
        let rterm = resp.get("term").and_then(|v| v.as_i64());
        if rrank == Some(c.rank) {
            c.peer = Peer { node: rnode, rank: rrank, role: rrole, term: rterm, ok: false, last_ok: c.peer.last_ok, rtt_ms: Some(rtt), error: Some(format!("Both copies are set as node {}; give them different --node letters.", c.node)) };
            return;
        }
        c.peer = Peer { node: rnode.clone(), rank: rrank, role: rrole.clone(), term: rterm, ok: true, last_ok: Some(now), rtt_ms: Some(rtt), error: None };
        c.last_peer_ok = Some(now);
        let role = self.role();
        let peer_rank = rrank.unwrap_or(0);
        let pn = rnode.unwrap_or_default();
        match role {
            ROLE_LEADER => { if rrole.as_deref() == Some("leader") { self.resolve_two_leaders(c, resp); } }
            ROLE_SYNCING => {
                if rrole.as_deref() == Some("leader") { self.follow(c, resp); self.set_role(c, ROLE_FOLLOWER, &format!("copied state from leader {pn}"), true); }
                else if rrole.as_deref() == Some("syncing") && c.rank < peer_rank { self.lead(c, &format!("both copies starting; {} leads", c.node)); }
            }
            _ => {
                if rrole.as_deref() == Some("leader") {
                    self.follow(c, resp);
                    self.reconcile(resp.get("recent").and_then(|r| r.as_array()).cloned().unwrap_or_default(), now, c);
                    c.forward_due = true;
                } else if rrole.as_deref() == Some("syncing") { self.lead(c, &format!("leader {pn} restarted and is syncing")); }
                else if rrole.as_deref() == Some("follower") && c.rank < peer_rank { self.lead(c, "both copies following"); }
            }
        }
    }

    fn evaluate(&self) {
        let mut c = self.core.lock().unwrap();
        self.evaluate_locked(&mut c);
    }

    fn evaluate_locked(&self, c: &mut Core) {
        let now = self.env.now();
        match self.role() {
            ROLE_SYNCING => {
                let quiet = c.last_peer_ok.map_or(true, |t| now - t >= c.s.failover_ms);
                if now - c.started_at >= c.s.startup_grace_ms && quiet { self.lead(c, "peer not answering at startup"); }
            }
            ROLE_FOLLOWER => {
                if c.last_peer_ok.map_or(true, |t| now - t >= c.s.failover_ms) {
                    let ago = c.last_peer_ok.map_or("?".to_string(), |t| ((now - t) as i64).to_string());
                    let r = format!("leader {} not answering for {} ms", c.peer.node.clone().unwrap_or_default(), ago).replace("  ", " ");
                    self.lead(c, &r);
                }
            }
            _ => {}
        }
    }

    fn follow(&self, c: &mut Core, resp: &Value) {
        if let Some(t) = resp.get("term").and_then(|t| t.as_i64()) { if t > c.term { c.term = t; } }
        if let Some(snap) = resp.get("snapshot").filter(|s| s.is_object()) { self.env.import_state(snap); }
    }

    fn lead(&self, c: &mut Core, reason: &str) {
        c.term = c.term.max(c.peer.term.unwrap_or(0)) + 1;
        self.set_role(c, ROLE_LEADER, reason, true);
        self.replay_pending(c);
    }

    fn replay_pending(&self, c: &mut Core) {
        let now = self.env.now();
        let list: Vec<Pending> = std::mem::take(&mut self.q.lock().unwrap().pending);
        for p in list {
            let age = now - p.at;
            let what = p.key.clone().unwrap_or_else(|| p.env["cmd"]["op"].as_str().unwrap_or("").to_string());
            if age > c.s.replay_max_age_ms { self.env.log("dropped", json!({ "input": what, "ageMs": age as i64, "reason": "too old to run after takeover" })); continue; }
            self.exec_local(&p.env);
            self.env.log("replay", json!({ "input": what, "ageMs": age as i64 }));
        }
    }

    fn exec_local(&self, env: &Value) -> Value {
        let r = self.env.exec(env);
        if env.get("broadcast") == Some(&json!(true)) {
            let now = self.env.now();
            let mut q = self.q.lock().unwrap();
            q.seq += 1;
            let seq = q.seq;
            q.recent.push(Recent { seq, key: input_key(env), at: now, claimed: false });
            let keep = self.core_keep();
            q.recent.retain(|r| now - r.at <= keep);
        }
        r
    }
    fn core_keep(&self) -> f64 { 5000.0 }

    fn resolve_two_leaders(&self, c: &mut Core, other: &Value) {
        let (ot, orank) = (other.get("term").and_then(|t| t.as_i64()).unwrap_or(0), other.get("rank").and_then(|t| t.as_i64()).unwrap_or(0));
        let i_win = c.term > ot || (c.term == ot && c.rank < orank);
        if !i_win {
            let on = other.get("node").and_then(|n| n.as_str()).unwrap_or("").to_string();
            self.set_role(c, ROLE_SYNCING, &format!("{on} is also leading (term {ot} vs {}); {on} keeps the lead", c.term), true);
        }
    }

    fn reconcile(&self, recent: Vec<Value>, now: f64, c: &Core) {
        let mut q = self.q.lock().unwrap();
        for r in recent {
            let seq = r["seq"].as_u64().unwrap_or(0);
            if q.matched.contains(&seq) { continue; }
            let at = now - r["ageMs"].as_f64().unwrap_or(0.0);
            let key = r["key"].as_str().unwrap_or("");
            let w = c.s.match_window_ms;
            if let Some(i) = q.pending.iter().position(|p| p.key.as_deref() == Some(key) && at >= p.at - w && at <= p.at + w) {
                q.pending.remove(i);
                q.matched.insert(seq);
                q.to_report.push(seq);
            }
        }
        if q.matched.len() > 500 { let keep: Vec<u64> = { let mut v: Vec<u64> = q.matched.iter().copied().collect(); v.sort(); v.split_off(v.len() - 200) }; q.matched = keep.into_iter().collect(); }
    }

    /// Follower: forward what the leader did not run, and anything queued for it.
    fn pump_outbox(&self) {
        // non-broadcast commands for the leader
        let out: Vec<Value> = std::mem::take(&mut self.q.lock().unwrap().outbox);
        let (node, station) = { let c = self.core.lock().unwrap(); (c.node.clone(), c.station.clone()) };
        for env in out {
            let ok = match self.link.apply(&json!({ "station": station, "from": node, "cmd": env })) { Ok(r) => r.get("notLeader") != Some(&json!(true)), Err(_) => false };
            if !ok {
                let now = self.env.now();
                let mut q = self.q.lock().unwrap();
                q.pid += 1;
                let id = q.pid;
                q.pending.push(Pending { id, key: None, env, at: now, forwarding: false });
            }
        }
        // pending after the leader's answer
        let due: Vec<Pending> = {
            let mut c = self.core.lock().unwrap();
            if !c.forward_due || self.role() != ROLE_FOLLOWER { return; }
            c.forward_due = false;
            let now = self.env.now();
            let fa = c.s.forward_after_ms;
            let mut q = self.q.lock().unwrap();
            let mut v = vec![];
            for p in q.pending.iter_mut() {
                if p.forwarding || (p.key.is_some() && now - p.at < fa) { if p.key.is_some() && !p.forwarding { c.forward_due = true; } continue; }
                p.forwarding = true;
                v.push(p.clone());
            }
            v
        };
        for p in due {
            let now = self.env.now();
            let r = self.link.apply(&json!({ "station": station, "from": node, "cmd": p.env, "dedupeKey": p.key, "ageMs": (now - p.at) as i64 }));
            let mut q = self.q.lock().unwrap();
            match r {
                Ok(v) if v.get("notLeader") == Some(&json!(true)) => { if let Some(x) = q.pending.iter_mut().find(|x| x.id == p.id) { x.forwarding = false; } }
                Ok(v) => {
                    if let Some(i) = q.pending.iter().position(|x| x.id == p.id) { q.pending.remove(i); }
                    drop(q);
                    if v.get("deduped") != Some(&json!(true)) { self.env.log("forwarded", json!({ "input": p.key.clone().unwrap_or_else(|| p.env["cmd"]["op"].as_str().unwrap_or("").to_string()), "ageMs": (now - p.at) as i64 })); }
                }
                Err(_) => { if let Some(x) = q.pending.iter_mut().find(|x| x.id == p.id) { x.forwarding = false; } }
            }
        }
        // keep forwarding while keyed items wait out their delay
        let mut c = self.core.lock().unwrap();
        if self.q.lock().unwrap().pending.iter().any(|p| !p.forwarding) && self.role() == ROLE_FOLLOWER { c.forward_due = true; }
    }

    // ---------- handlers for the peer's requests ----------
    pub fn handle_sync(&self, body: &Value) -> Value {
        let mut c = self.core.lock().unwrap();
        let now = self.env.now();
        if body.get("station").and_then(|s| s.as_str()).map_or(false, |s| s != c.station) {
            return json!({ "station": c.station, "node": c.node, "rank": c.rank, "wrongStation": true });
        }
        if body.get("instance").and_then(|i| i.as_str()) == Some(c.instance.as_str()) || body.get("rank").and_then(|r| r.as_i64()) == Some(c.rank) {
            return json!({ "station": c.station, "node": c.node, "rank": c.rank, "instance": c.instance, "role": null });
        }
        if let Some(n) = body.get("node").and_then(|n| n.as_str()) { c.peer.node = Some(n.into()); c.peer.rank = body.get("rank").and_then(|r| r.as_i64()); }
        if self.role() == ROLE_LEADER {
            {
                let mut q = self.q.lock().unwrap();
                for seq in body.get("matched").and_then(|m| m.as_array()).cloned().unwrap_or_default() {
                    if let Some(r) = q.recent.iter_mut().find(|x| Some(x.seq) == seq.as_u64()) { r.claimed = true; }
                }
            }
            if body.get("role").and_then(|r| r.as_str()) == Some("leader") { self.resolve_two_leaders(&mut c, body); }
        }
        let mut out = json!({ "station": c.station, "node": c.node, "rank": c.rank, "term": c.term, "role": role_name(self.role()), "instance": c.instance });
        if self.role() == ROLE_LEADER {
            let keep = c.s.recent_keep_ms;
            let mut q = self.q.lock().unwrap();
            q.recent.retain(|r| now - r.at <= keep);
            out["recent"] = json!(q.recent.iter().map(|r| json!({ "seq": r.seq, "key": r.key, "ageMs": (now - r.at) as i64 })).collect::<Vec<_>>());
            drop(q);
            out["snapshot"] = self.env.export_state(body.get("looksTag").and_then(|t| t.as_str()) != Some(self.env.looks_tag().as_str()));
        }
        self.publish(&c);
        out
    }

    pub fn handle_apply(&self, body: &Value) -> Value {
        let c = self.core.lock().unwrap();
        if body.get("station").and_then(|s| s.as_str()).map_or(false, |s| s != c.station) { return json!({ "ok": false, "message": format!("Wrong station: this copy runs {}", c.station) }); }
        if self.role() != ROLE_LEADER { return json!({ "ok": false, "notLeader": true, "role": role_name(self.role()) }); }
        let env = body.get("cmd").cloned().unwrap_or(json!({}));
        if let Some(k) = body.get("dedupeKey").and_then(|k| k.as_str()) {
            let now = self.env.now();
            let mut q = self.q.lock().unwrap();
            if let Some(r) = q.recent.iter_mut().find(|r| !r.claimed && r.key == k && r.at >= now - c.s.dedupe_ms) { r.claimed = true; return json!({ "ok": true, "deduped": true }); }
        }
        self.exec_local(&env)
    }

    pub fn handle_promote(&self, body: &Value) -> Value {
        let mut c = self.core.lock().unwrap();
        if body.get("station").and_then(|s| s.as_str()).map_or(false, |s| s != c.station) { return json!({ "ok": false, "message": format!("Wrong station: this copy runs {}", c.station) }); }
        if let Some(snap) = body.get("snapshot").filter(|s| s.is_object()) { self.env.import_state(snap); }
        c.term = c.term.max(body.get("term").and_then(|t| t.as_i64()).unwrap_or(0));
        self.q.lock().unwrap().pending.clear();
        let from = body.get("from").and_then(|f| f.as_str()).unwrap_or("peer").to_string();
        self.set_role(&mut c, ROLE_LEADER, &format!("handed over by {from}"), true);
        json!({ "ok": true, "node": c.node, "term": c.term })
    }

    /// Hand the lead to the peer on purpose.
    pub fn handover(&self, by: &str) -> Value {
        let (term, body) = {
            let c = self.core.lock().unwrap();
            if self.role() != ROLE_LEADER { return json!({ "ok": false, "message": format!("Copy {} is not leading.", c.node) }); }
            if !c.peer.ok { return json!({ "ok": false, "message": "The other copy is not answering." }); }
            let term = c.term + 1;
            (term, json!({ "station": c.station, "from": c.node, "term": term, "snapshot": self.env.export_state(true) }))
        };
        match self.link.promote(&body) {
            Ok(r) if r.get("ok") == Some(&json!(true)) => {
                let mut c = self.core.lock().unwrap();
                c.term = term;
                let pn = c.peer.node.clone().unwrap_or_default();
                self.set_role(&mut c, ROLE_FOLLOWER, &format!("handed over to {pn} by {by}"), true);
                c.last_peer_ok = Some(self.env.now());
                json!({ "ok": true, "leader": pn, "term": term })
            }
            Ok(_) => json!({ "ok": false, "message": "The other copy refused the handover." }),
            Err(e) => json!({ "ok": false, "message": e }),
        }
    }

    /// The engine hook. Called with the engine locked: leaf locks only. `None` = run it here.
    pub fn submit(q: &Arc<Mutex<Queues>>, public: &Pub, role: u8, now: f64, env: &Value) -> Option<Value> {
        if role == ROLE_LEADER {
            if env.get("broadcast") == Some(&json!(true)) {
                let mut g = q.lock().unwrap();
                g.seq += 1;
                let seq = g.seq;
                g.recent.push(Recent { seq, key: input_key(env), at: now, claimed: false });
                g.recent.retain(|r| now - r.at <= 5000.0);
            }
            return None;
        }
        let leader = public.leader_letter.lock().unwrap().clone();
        let broadcast = env.get("broadcast") == Some(&json!(true));
        if !broadcast && leader.is_none() { return Some(json!({ "ok": false, "message": "NO LEADER \u{b7} NOT RUN" })); }
        let to = leader.unwrap_or_else(|| "LEADER".into());
        let mut g = q.lock().unwrap();
        if broadcast {
            g.pid += 1;
            let id = g.pid;
            g.pending.push(Pending { id, key: Some(input_key(env)), env: env.clone(), at: now, forwarding: false });
            Some(json!({ "ok": true, "forwarded": true, "message": format!("HELD FOR {to}") }))
        } else {
            g.outbox.push(env.clone());
            Some(json!({ "ok": true, "forwarded": true, "message": format!("SENT TO {to}") }))
        }
    }
}
