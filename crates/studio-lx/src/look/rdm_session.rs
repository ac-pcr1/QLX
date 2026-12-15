//! One RDM session on a USB PRO output: lends the port from the output sender, runs discovery and the few
//! operations, and gives the port back. Design: docs/design/rdm.md section 5. The HTTP layer is in server.rs.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::rdm::{RdmError, Uid};
use super::rdm_usb::{Device, ProRdm};
use super::sacn::SacnOut;
use super::usbdmx::Kind;

/// A session with no request for this long ends and the line goes back to the show.
pub const IDLE: Duration = Duration::from_secs(300);

pub struct Session {
    target: String,
    name: String,
    port: String,
    kind: Kind,
    rdm: ProRdm,
    devices: Vec<Device>,
    last: Instant,
}

pub type Slot = Mutex<Option<Session>>;

/// What the server knows when a request arrives.
pub struct Ctx<'a> {
    pub sacn: &'a Mutex<Option<SacnOut>>,
    pub slot: &'a Slot,
    /// Any space is ON AIR.
    pub on_air: bool,
    /// This copy is the follower of a pair.
    pub follower: bool,
    /// The USB PRO rows: (id, name, port).
    pub targets: Vec<(String, String, String)>,
    /// Makes the transport; tests give a simulated widget.
    pub wrap: &'a dyn Fn(Box<dyn super::usbdmx::SerialLink>) -> ProRdm,
}

fn refuse(m: impl Into<String>) -> Value { json!({ "ok": false, "message": m.into() }) }

pub fn status(c: &Ctx) -> Value {
    let targets: Vec<Value> = c.targets.iter().map(|(id, name, port)| json!({ "id": id, "name": name, "port": port })).collect();
    let Ok(g) = c.slot.try_lock() else { return json!({ "ok": true, "open": true, "busy": true, "targets": targets }) };
    match g.as_ref() {
        None => json!({ "ok": true, "open": false, "targets": targets, "onAir": c.on_air, "follower": c.follower }),
        Some(s) => json!({ "ok": true, "open": true, "busy": false, "target": s.target, "name": s.name, "port": s.port, "targets": targets,
            "idleLeft": IDLE.saturating_sub(s.last.elapsed()).as_secs(), "devices": s.devices.iter().map(|d| d.json()).collect::<Vec<_>>() }),
    }
}

pub fn open(c: &Ctx, target: &str, mine: bool) -> Value {
    if !mine { return refuse("CONFIRM THIS LINE IS YOURS AND ITS NODE OUTPUT IS OFF"); }
    if c.on_air { return refuse("ON AIR"); }
    if c.follower { return refuse("THIS COPY IS THE FOLLOWER"); }
    let mut g = c.slot.lock().unwrap();
    if g.is_some() { return refuse("A SESSION IS ALREADY OPEN"); }
    let Some((id, name, _)) = c.targets.iter().find(|t| t.0 == target) else { return refuse("NOT A USB PRO TARGET") };
    let mut so = c.sacn.lock().unwrap();
    let Some(out) = so.as_mut() else { return refuse("OUTPUT IS OFF") };
    match out.rdm_take(id) {
        Err(e) => refuse(e),
        Ok((kind, port, link)) => {
            *g = Some(Session { target: id.clone(), name: name.clone(), port: port.clone(), kind, rdm: (c.wrap)(link), devices: vec![], last: Instant::now() });
            json!({ "ok": true, "message": format!("RDM OPEN ON {port} \u{b7} SHOW OUTPUT ON THIS LINE PAUSED") })
        }
    }
}

fn with<R>(c: &Ctx, f: impl FnOnce(&mut Session) -> Result<R, RdmError>) -> Result<R, Value> {
    let mut g = c.slot.lock().unwrap();
    let Some(s) = g.as_mut() else { return Err(refuse("NO RDM SESSION OPEN")) };
    s.last = Instant::now();
    f(s).map_err(|e| refuse(e.to_string()))
}

pub fn discover(c: &Ctx) -> Value {
    match with(c, |s| {
        let uids = s.rdm.discover()?;
        s.devices = uids.iter().map(|u| s.rdm.read_device(*u)).collect();
        Ok(s.devices.len())
    }) {
        Ok(n) => json!({ "ok": true, "message": format!("{n} FIXTURE{} FOUND", if n == 1 { "" } else { "S" }), "devices": devices(c) }),
        Err(v) => v,
    }
}

fn devices(c: &Ctx) -> Value { c.slot.lock().unwrap().as_ref().map_or(json!([]), |s| json!(s.devices.iter().map(|d| d.json()).collect::<Vec<_>>())) }

pub fn identify(c: &Ctx, uid: &str, on: bool) -> Value {
    let Some(u) = Uid::parse(uid) else { return refuse("BAD UID") };
    match with(c, |s| {
        let now = s.rdm.set_identify(u, on)?;
        if let Some(d) = s.devices.iter_mut().find(|d| d.uid == u) { d.identify = Some(now); }
        Ok(now)
    }) {
        Ok(now) => json!({ "ok": true, "message": format!("{uid} IDENTIFY {}", if now { "ON" } else { "OFF" }), "devices": devices(c) }),
        Err(v) => v,
    }
}

/// SET start address (or mode) and read it back. `address` and `personality` are one or the other.
pub fn set(c: &Ctx, uid: &str, address: Option<u16>, personality: Option<u8>) -> Value {
    let Some(u) = Uid::parse(uid) else { return refuse("BAD UID") };
    match with(c, |s| {
        let mut what = String::new();
        if let Some(a) = address { let got = s.rdm.set_address(u, a)?; what = format!("ADDRESS {got}"); }
        if let Some(p) = personality { let got = s.rdm.set_personality(u, p)?; what = format!("MODE {got}"); }
        let d = s.rdm.read_device(u);
        if let Some(slot) = s.devices.iter_mut().find(|x| x.uid == u) { *slot = d; }
        Ok(what)
    }) {
        Ok(w) => json!({ "ok": true, "message": format!("{uid} {w} (READ BACK)"), "devices": devices(c) }),
        Err(v) => v,
    }
}

/// End the session: identify off where it was on, then the port goes back to the output sender.
pub fn close(c: &Ctx, why: &str) -> Value {
    let Some(mut s) = c.slot.lock().unwrap().take() else { return refuse("NO RDM SESSION OPEN") };
    for d in s.devices.clone().iter().filter(|d| d.identify == Some(true)) { let _ = s.rdm.set_identify(d.uid, false); }
    if let Some(out) = c.sacn.lock().unwrap().as_mut() { out.rdm_give(&s.target, s.kind, &s.port, s.rdm.into_link()); }
    json!({ "ok": true, "message": format!("RDM CLOSED{why} \u{b7} SHOW OUTPUT RESUMED") })
}

/// Called often: ends a session that has gone quiet.
pub fn expire(c: &Ctx) {
    let idle = c.slot.try_lock().map_or(false, |g| g.as_ref().map_or(false, |s| s.last.elapsed() >= IDLE));
    if idle { close(c, " (IDLE)"); }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::rdm_usb::sim::{fix, Widget};
    use super::super::sacn::{SacnConfig, SendTarget};
    use super::super::usbdmx::{Opener, SerialLink};
    use std::sync::Arc;

    struct Rig { out: Mutex<Option<SacnOut>>, slot: Slot, writes: Arc<Mutex<Vec<Arc<Mutex<Vec<(u8, Vec<u8>)>>>>>>, fixtures: Arc<Mutex<Vec<super::super::rdm_usb::sim::Fix>>>, u: u16, frames: std::collections::HashMap<String, std::collections::HashMap<u16, Vec<u8>>>, show: super::super::show::Show }

    fn rig() -> Rig {
        let show = super::super::load_show_file(std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../../test/fixtures/sample-show.qlx.json"))).unwrap().show;
        let mut eng = super::super::engine::LookEngine::new(show);
        let frames = eng.frames();
        let u = *frames.values().flat_map(|f| f.keys()).min().unwrap();
        let (_, fixtures) = Widget::new(vec![fix(0xA12, "KEY L", 101), fix(0xA13, "KEY R", 137)]);
        let writes: Arc<Mutex<Vec<Arc<Mutex<Vec<(u8, Vec<u8>)>>>>>> = Arc::new(Mutex::new(vec![]));
        let (fx2, w2) = (fixtures.clone(), writes.clone());
        let opener: Opener = Arc::new(move |_p: &str, _k: Kind| {
            let (mut w, _) = Widget::new(vec![]);
            w.fixtures = fx2.clone();
            w2.lock().unwrap().push(w.writes.clone());
            Ok(Box::new(w) as Box<dyn SerialLink>)
        });
        let mut out = SacnOut::new(SacnConfig { unicast: None, iface: None, port: Some(1), art_port: Some(1) }).unwrap();
        out.usb_opener = opener;
        out.set_targets(vec![SendTarget { id: "u1".into(), ip: None, protocol: "usbpro".into(), universes: Some([u].into()), priority: None, dest: None, serial: Some("COM7".into()) }]);
        let show = eng.show.clone();
        Rig { out: Mutex::new(Some(out)), slot: Mutex::new(None), writes, fixtures, u, frames, show }
    }

    fn ctx<'a>(r: &'a Rig, on_air: bool, follower: bool) -> Ctx<'a> {
        static WRAP: fn(Box<dyn SerialLink>) -> ProRdm = |l| { let mut p = ProRdm::new(l); p.wait = Duration::from_millis(200); p };
        Ctx { sacn: &r.out, slot: &r.slot, on_air, follower, targets: vec![("u1".into(), "RACK 1".into(), "COM7".into())], wrap: &WRAP }
    }

    fn label6_writes(r: &Rig) -> usize { r.writes.lock().unwrap().iter().map(|w| w.lock().unwrap().iter().filter(|(l, _)| *l == 6).count()).sum() }
    fn wait<F: Fn() -> bool>(f: F) -> bool { for _ in 0..300 { if f() { return true; } std::thread::sleep(Duration::from_millis(10)); } false }

    #[test]
    fn session_lends_the_line_and_gives_it_back() {
        let r = rig();
        r.out.lock().unwrap().as_mut().unwrap().tick(&r.show, &r.frames);
        assert!(wait(|| label6_writes(&r) >= 1));
        // refusals
        assert_eq!(open(&ctx(&r, false, false), "u1", false)["ok"], false);
        assert_eq!(open(&ctx(&r, true, false), "u1", true)["message"], "ON AIR");
        assert_eq!(open(&ctx(&r, false, true), "u1", true)["message"], "THIS COPY IS THE FOLLOWER");
        assert_eq!(open(&ctx(&r, false, false), "nope", true)["message"], "NOT A USB PRO TARGET");
        assert_eq!(discover(&ctx(&r, false, false))["message"], "NO RDM SESSION OPEN");
        // open
        let c = ctx(&r, false, false);
        let o = open(&c, "u1", true);
        assert_eq!(o["ok"], true, "{o}");
        assert_eq!(open(&c, "u1", true)["message"], "A SESSION IS ALREADY OPEN");
        assert_eq!(status(&c)["open"], true);
        // the show keeps ticking but the line is quiet, and an output edit does not reopen the port
        let before = label6_writes(&r);
        {
            let mut g = r.out.lock().unwrap();
            let o = g.as_mut().unwrap();
            o.set_targets(vec![SendTarget { id: "u1".into(), ip: None, protocol: "usbpro".into(), universes: Some([r.u].into()), priority: None, dest: None, serial: Some("COM7".into()) }]);
            o.tick(&r.show, &r.frames);
            assert!(o.rdm_held("u1"));
            assert_eq!(o.target_stats()[0].1.last_error.as_deref(), Some("RDM SESSION"));
        }
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(label6_writes(&r), before);
        // work
        let d = discover(&c);
        assert_eq!(d["message"], "2 FIXTURES FOUND");
        assert_eq!(d["devices"][0]["label"], "KEY L");
        assert_eq!(identify(&c, "454E:00000A12", true)["message"], "454E:00000A12 IDENTIFY ON");
        let s = set(&c, "454E:00000A13", Some(201), None);
        assert_eq!(s["message"], "454E:00000A13 ADDRESS 201 (READ BACK)");
        assert_eq!(status(&c)["devices"][1]["address"], 201);
        assert_eq!(r.fixtures.lock().unwrap()[1].info.address, 201);
        assert_eq!(set(&c, "454E:00000A13", Some(900), None)["ok"], false);
        assert_eq!(identify(&c, "garbage", true)["message"], "BAD UID");
        // close: identify goes off, the line resumes
        let cl = close(&c, "");
        assert_eq!(cl["ok"], true);
        assert!(!r.fixtures.lock().unwrap()[0].identify);
        assert_eq!(status(&c)["open"], false);
        assert!(!r.out.lock().unwrap().as_ref().unwrap().rdm_held("u1"));
        assert!(wait(|| label6_writes(&r) > before), "output resumes with the current frame at once");
        assert_eq!(close(&c, "")["message"], "NO RDM SESSION OPEN");
    }

    #[test]
    fn an_idle_session_ends_by_itself() {
        let r = rig();
        let c = ctx(&r, false, false);
        assert_eq!(open(&c, "u1", true)["ok"], true);
        expire(&c);
        assert_eq!(status(&c)["open"], true);
        r.slot.lock().unwrap().as_mut().unwrap().last = Instant::now() - IDLE - Duration::from_secs(1);
        expire(&c);
        assert_eq!(status(&c)["open"], false);
        assert!(!r.out.lock().unwrap().as_ref().unwrap().rdm_held("u1"));
    }
}
