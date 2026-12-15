//! Pair health: one word and one line for "is the pair whole", plus the alert output that follows it.
//! Same words everywhere: the Companion variables `pair_health` / `pair_alert` / `pair_alert_text`, the status-bar
//! warning, `/status`, and the UDP alert line a GPIO box or relay bridge can act on (`alertHost` in the pair file).

use serde_json::{json, Value};
use std::net::UdpSocket;

/// `(code, text, alert)`. Codes: `single` (not paired, no alert), `ok`, `sync`, `alone` (this copy leads, the other is
/// down), `degraded` (follower with the leader silent, link down but the peer on the wire, show copy failing,
/// peer answering with a fault), `ignored` (pair file points at this copy).
pub fn pair_health(st: &Value) -> (&'static str, String, bool) {
    if st["paired"] != true {
        return if st.get("ignored").map_or(false, |i| !i.is_null()) { ("ignored", "PAIR IGNORED \u{b7} RUNNING ALONE".into(), true) } else { ("single", String::new(), false) };
    }
    let me = st["node"].as_str().unwrap_or("?");
    let other = st["peer"]["node"].as_str().map(String::from).unwrap_or_else(|| if me == "A" { "B".into() } else { "A".into() });
    let peer_ok = st["peer"]["ok"] == true;
    let role = st["role"].as_str().unwrap_or("");
    if st["wireHold"] == true { return ("degraded", format!("LINK TO {other} DOWN \u{b7} {other} ON sACN"), true); }
    if !peer_ok {
        return match role {
            "leader" => ("alone", format!("{me} ALONE \u{b7} {other} DOWN"), true),
            "syncing" => ("sync", format!("{me} SYNC \u{b7} {other} DOWN"), true),
            _ => ("degraded", format!("{other} NOT ANSWERING"), true),
        };
    }
    if st["copyError"].as_str().map_or(false, |s| !s.is_empty()) { return ("degraded", "SHOW COPY FAILING".into(), true); }
    if role == "syncing" { return ("sync", format!("{me} SYNCING"), false); }
    ("ok", format!("{} \u{b7} {other} OK", if role == "leader" { format!("{me} LEAD") } else { format!("{me} FOLLOW") }), false)
}

/// Debounce for the alert output: on after `on_ms` of trouble, off after `off_ms` of health.
pub struct Alerter { bad_since: Option<f64>, good_since: Option<f64>, pub on: bool, on_ms: f64, off_ms: f64 }
impl Alerter {
    pub fn new(on_ms: f64, off_ms: f64) -> Self { Alerter { bad_since: None, good_since: None, on: false, on_ms, off_ms } }
    /// Feed the current state; true when the output just changed.
    pub fn step(&mut self, now: f64, bad: bool) -> bool {
        let prev = self.on;
        if bad {
            self.good_since = None;
            let t = *self.bad_since.get_or_insert(now);
            if now - t >= self.on_ms { self.on = true; }
        } else {
            self.bad_since = None;
            let t = *self.good_since.get_or_insert(now);
            if now - t >= self.off_ms { self.on = false; }
        }
        prev != self.on
    }
}

/// One UDP datagram of text to `host:port`. Errors are returned, never raised (the alert must not stop the show).
pub fn send_line(sock: &UdpSocket, host: &str, port: u16, line: &str) -> Result<(), String> {
    sock.send_to(format!("{line}\r\n").as_bytes(), (host, port)).map(|_| ()).map_err(|e| e.to_string())
}

pub fn alert_cfg(cfg: &Value) -> Option<(String, u16, String, String)> {
    let host = cfg["alertHost"].as_str().unwrap_or("").trim();
    if host.is_empty() { return None; }
    Some((host.to_string(), cfg["alertPort"].as_u64().unwrap_or(7790) as u16,
        cfg["alertOn"].as_str().unwrap_or("QLX PAIR ALERT 1").to_string(), cfg["alertOff"].as_str().unwrap_or("QLX PAIR ALERT 0").to_string()))
}

pub fn health_json(st: &Value) -> Value {
    let (code, text, alert) = pair_health(st);
    json!({ "code": code, "text": text, "alert": alert })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn st(role: &str, peer_ok: bool) -> Value { json!({ "paired": true, "node": "A", "role": role, "peer": { "node": "B", "ok": peer_ok } }) }

    #[test]
    fn health_words() {
        assert_eq!(pair_health(&json!({ "paired": false })).0, "single");
        assert!(!pair_health(&json!({ "paired": false })).2);
        assert_eq!(pair_health(&json!({ "paired": false, "ignored": "x" })), ("ignored", "PAIR IGNORED \u{b7} RUNNING ALONE".into(), true));
        assert_eq!(pair_health(&st("leader", true)), ("ok", "A LEAD \u{b7} B OK".into(), false));
        assert_eq!(pair_health(&st("follower", true)), ("ok", "A FOLLOW \u{b7} B OK".into(), false));
        assert_eq!(pair_health(&st("leader", false)), ("alone", "A ALONE \u{b7} B DOWN".into(), true));
        assert_eq!(pair_health(&st("follower", false)).0, "degraded");
        assert_eq!(pair_health(&st("syncing", true)).2, false);
        let mut w = st("follower", false); w["wireHold"] = json!(true);
        assert_eq!(pair_health(&w), ("degraded", "LINK TO B DOWN \u{b7} B ON sACN".into(), true));
        let mut e = st("leader", true); e["copyError"] = json!("bad");
        assert_eq!(pair_health(&e).0, "degraded");
    }

    #[test]
    fn alerter_debounces() {
        let mut a = Alerter::new(3000.0, 1000.0);
        assert!(!a.step(0.0, true));
        assert!(!a.step(2900.0, true));
        assert!(a.step(3000.0, true) && a.on);
        assert!(!a.step(3500.0, false) && a.on, "clears only after a second of health");
        assert!(!a.step(3900.0, true) && a.on, "relapse resets the clear timer");
        assert!(!a.step(4000.0, false));
        assert!(a.step(5000.0, false) && !a.on);
        // a blip shorter than the delay never raises it
        let mut b = Alerter::new(3000.0, 1000.0);
        b.step(0.0, true); b.step(1000.0, false); b.step(1500.0, true); b.step(4000.0, true);
        assert!(!b.on);
    }

    #[test]
    fn udp_line_arrives() {
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        rx.set_read_timeout(Some(std::time::Duration::from_secs(2))).unwrap();
        let port = rx.local_addr().unwrap().port();
        let tx = UdpSocket::bind("127.0.0.1:0").unwrap();
        send_line(&tx, "127.0.0.1", port, "QLX PAIR ALERT 1").unwrap();
        let mut b = [0u8; 64];
        let n = rx.recv(&mut b).unwrap();
        assert_eq!(&b[..n], b"QLX PAIR ALERT 1\r\n");
        let c = alert_cfg(&json!({ "alertHost": "10.0.0.9", "alertPort": 5000, "alertOn": "ON", "alertOff": "OFF" })).unwrap();
        assert_eq!((c.0.as_str(), c.1, c.2.as_str(), c.3.as_str()), ("10.0.0.9", 5000, "ON", "OFF"));
        assert!(alert_cfg(&json!({ "alertHost": "" })).is_none());
    }
}
