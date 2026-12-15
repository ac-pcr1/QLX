//! Two copies as a primary/backup pair (SETUP > PAIR): the config, the link check and the status view.
//! Port of the config half of `src/look/pair.js`. Settings live beside the show, per machine, never in the show
//! file: `<show>.pair.json`. The running pair (election, sync, forwarding) is a later chunk.

use serde_json::{json, Map, Value};
use std::time::{Duration, Instant};

pub const PEER_PORT: u16 = 8080;
const LIMITS: [(&str, i64, i64); 3] = [("failoverMs", 500, 10000), ("pollMs", 50, 1000), ("priorityOffset", 1, 100)];

pub fn defaults() -> Value {
    json!({ "enabled": false, "node": "A", "peer": "", "key": "", "failoverMs": 1500, "pollMs": 200, "priorityOffset": 10, "alertHost": "", "alertPort": 7790, "alertOn": "QLX PAIR ALERT 1", "alertOff": "QLX PAIR ALERT 0" })
}
pub fn limits() -> Value {
    let mut m = Map::new();
    for (k, lo, hi) in LIMITS { m.insert(k.into(), json!([lo, hi])); }
    Value::Object(m)
}

fn key_ok(s: &str) -> bool { (16..=128).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-') }

/// `10.0.0.12`, `lx-b:8081`, `http://lx-b:8080/` -> `http://host:port`; None when it is not an address.
pub fn peer_url(raw: &str) -> Option<String> {
    let mut s = raw.trim().to_string();
    if s.is_empty() { return None; }
    let lower = s.to_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) { s = format!("http://{s}"); }
    let (scheme, rest) = s.split_once("://")?;
    let rest = rest.trim_end_matches('/');
    if rest.is_empty() || rest.contains(['/', '?', '#', '@', ' ']) { return None; }
    let (host, port) = if let Some(r) = rest.strip_prefix('[') {
        let (h, p) = r.split_once(']')?;
        (format!("[{h}]"), p.strip_prefix(':').map(String::from))
    } else {
        match rest.rsplit_once(':') { Some((h, p)) => (h.to_string(), Some(p.to_string())), None => (rest.to_string(), None) }
    };
    if host.is_empty() || host == "[]" { return None; }
    let port = match port { Some(p) => p.parse::<u16>().ok().filter(|p| *p != 0)?, None => PEER_PORT };
    Some(format!("{}://{}:{}", scheme.to_lowercase(), host.to_lowercase(), port))
}

pub fn hostname() -> String {
    std::fs::read_to_string("/proc/sys/kernel/hostname").ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
        .or_else(|| std::env::var("COMPUTERNAME").ok()).or_else(|| std::env::var("HOSTNAME").ok()).unwrap_or_else(|| "localhost".into())
}

fn own_hosts() -> Vec<String> {
    let h = hostname().to_lowercase();
    let mut v: Vec<String> = ["localhost", "0.0.0.0", "::", "::1"].iter().map(|s| s.to_string()).collect();
    v.push(format!("{h}.local"));
    v.push(h);
    v.extend(super::outputs::list_adapters().into_iter().map(|a| a.ip));
    v
}

/// A peer address that is this copy: one of this machine's names or addresses (any 127.x) and this copy's port.
pub fn points_at_self(url: &str, port: u16) -> bool {
    let Some(rest) = url.split_once("://").map(|x| x.1) else { return false };
    let (host, p) = if let Some(r) = rest.strip_prefix('[') { let (h, p) = r.split_once(']').unwrap_or((r, "")); (h.to_string(), p.trim_start_matches(':').to_string()) }
        else { match rest.rsplit_once(':') { Some((h, p)) => (h.to_string(), p.to_string()), None => (rest.to_string(), String::new()) } };
    let p: u16 = if p.is_empty() { PEER_PORT } else { p.trim_end_matches('/').parse().unwrap_or(0) };
    if p != port { return false; }
    let host = host.to_lowercase();
    own_hosts().contains(&host) || host.starts_with("127.") || host.starts_with("::ffff:127.") || host.starts_with("::ffff:7f")
}

pub fn new_key() -> String {
    let mut b = [0u8; 18];
    getrandom::getrandom(&mut b).expect("system random");
    let a = crate::util::b64_encode(&b);
    a.trim_end_matches('=').replace('+', "-").replace('/', "_")
}

/// A stored or edited config, cleaned. Unknown fields dropped; out-of-range numbers back to the default.
pub fn config(raw: &Value) -> Value {
    let mut out = defaults();
    out["enabled"] = json!(raw.get("enabled") == Some(&json!(true)));
    if let Some(n) = raw.get("node").and_then(|v| v.as_str()).map(|s| s.trim().to_uppercase()).filter(|s| s == "A" || s == "B") { out["node"] = json!(n); }
    out["peer"] = json!(raw.get("peer").and_then(|v| v.as_str()).and_then(peer_url).unwrap_or_default());
    if let Some(k) = raw.get("key").and_then(|v| v.as_str()).filter(|k| key_ok(k)) { out["key"] = json!(k); }
    if let Some(h) = raw.get("alertHost").and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| s.len() <= 253 && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'.' || c == b'-')) { out["alertHost"] = json!(h); }
    if let Some(p) = raw.get("alertPort").and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))).filter(|p| *p >= 1.0 && *p <= 65535.0) { out["alertPort"] = json!(p.round() as i64); }
    for k in ["alertOn", "alertOff"] {
        if let Some(t) = raw.get(k).and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty() && s.len() <= 80 && s.chars().all(|c| !c.is_control())) { out[k] = json!(t); }
    }
    for (k, lo, hi) in LIMITS {
        if let Some(v) = raw.get(k).and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))).filter(|v| v.is_finite() && *v >= lo as f64 && *v <= hi as f64) { out[k] = json!(v.round() as i64); }
    }
    out
}

fn js_str(v: &Value) -> String { v.as_str().map(String::from).unwrap_or_else(|| v.to_string()) }

/// What is wrong with a config before it is used, as short upper-case lines.
pub fn problems(r: &Value) -> Vec<String> {
    let mut p = vec![];
    let given = |k: &str| r.get(k).filter(|v| !v.is_null());
    if let Some(n) = given("node") { let n = js_str(n); if !(n.trim().eq_ignore_ascii_case("A") || n.trim().eq_ignore_ascii_case("B")) { p.push("NODE: A OR B".to_string()); } }
    if let Some(v) = given("peer") { let s = js_str(v); if !s.trim().is_empty() && peer_url(&s).is_none() { p.push("PEER: HOST OR HOST:PORT".into()); } }
    if let Some(v) = given("key") { let s = js_str(v); if !s.is_empty() && !key_ok(&s) { p.push("KEY: 16-128 CHARACTERS, A-Z 0-9 _ -".into()); } }
    for (k, lo, hi) in LIMITS {
        let Some(v) = given(k).filter(|v| **v != json!("")) else { continue };
        let n = v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()));
        if !n.map_or(false, |n| n.is_finite() && n >= lo as f64 && n <= hi as f64) { p.push(format!("{}: {lo}-{hi}", k.to_uppercase())); }
    }
    if let Some(v) = given("alertHost") { let s = js_str(v); if config(&json!({ "alertHost": s.clone() }))["alertHost"] != json!(s.trim()) { p.push("ALERT HOST: HOST OR IP".into()); } }
    if let Some(v) = given("alertPort") { let s = js_str(v); if !s.is_empty() && !s.trim().parse::<f64>().map_or(false, |n| (1.0..=65535.0).contains(&n)) { p.push("ALERT PORT: 1-65535".into()); } }
    let c = config(r);
    if r.get("enabled") == Some(&json!(true)) {
        if c["peer"] == "" { p.push("PEER ADDRESS NEEDED".into()); }
        if c["key"] == "" { p.push("PAIR KEY NEEDED".into()); }
    }
    if c["pollMs"].as_i64().unwrap_or(0) * 3 > c["failoverMs"].as_i64().unwrap_or(0) { p.push("POLL MUST BE UNDER A THIRD OF FAILOVER".into()); }
    p
}

/// Merge an edit into the current config: the new config, or the problems.
pub fn edit(cur: &Value, set: &Value) -> Result<Value, Vec<String>> {
    let Some(s) = set.as_object() else { return Err(vec!["NOTHING TO SAVE".into()]) };
    let mut merged = config(cur);
    for (k, v) in s { merged[k] = v.clone(); }
    let p = problems(&merged);
    if !p.is_empty() { return Err(p); }
    Ok(config(&merged))
}

/// Same key, compared without an early exit.
pub fn key_matches(a: Option<&str>, b: &str) -> bool {
    let Some(a) = a.filter(|a| !a.is_empty() && !b.is_empty()) else { return false };
    let (x, y) = (sha1_smol::Sha1::from(a).digest().bytes(), sha1_smol::Sha1::from(b).digest().bytes());
    x.iter().zip(y.iter()).fold(0u8, |d, (p, q)| d | (p ^ q)) == 0
}

/// PeerNode's sentences, as the panel shows them.
pub fn link_error(e: &str) -> Option<String> {
    if e.is_empty() { return None; }
    let l = e.to_lowercase();
    Some(if l.contains("answered 403") { "PAIR KEY REFUSED".into() }
        else if l.contains("answered 404") { "NOT A QLX LOOK SERVER".into() }
        else if l.contains("answered ") && l.split("answered ").nth(1).map_or(false, |r| r.starts_with(|c: char| c.is_ascii_digit())) { e.to_uppercase() }
        else if e.contains("Both copies are set as node") { format!("BOTH COPIES ARE NODE {}", e.split("node ").nth(1).and_then(|s| s.chars().next()).unwrap_or('?')) }
        else if l.contains("peer address is this copy") { "PEER IS THIS COPY".into() }
        else if l.contains("station") { "PEER IS IN ANOTHER PAIR".into() }
        else if l.contains("abort") || l.contains("timeout") || l.contains("timed out") { "NO ANSWER".into() }
        else if ["econnrefused", "fetch failed", "enotfound", "ehostunreach", "enetunreach", "connection refused", "no route", "failed to lookup", "name or service"].iter().any(|s| l.contains(s)) { "NO ANSWER".into() }
        else { e.to_uppercase().chars().take(80).collect() })
}

/// Ask a peer who it is (TEST). Never fails.
pub fn hello_peer(url: &str, key: &str, from: Option<&str>, self_instance: Option<&str>, timeout: Duration) -> Value {
    let t0 = Instant::now();
    let r = super::httpc::post_json(url, "/api/peer/hello", &[("x-qlx-pair", key)], &json!({ "from": from }), timeout);
    let rtt = t0.elapsed().as_millis() as i64;
    match r {
        Err(e) => json!({ "ok": false, "rttMs": null, "message": link_error(&e).unwrap_or_default() }),
        Ok((status, body)) => {
            if status == 404 || body.is_null() { return json!({ "ok": false, "rttMs": rtt, "message": "NOT A QLX LOOK SERVER" }); }
            if self_instance.is_some() && body.get("instance").and_then(|v| v.as_str()) == self_instance { return json!({ "ok": false, "reachable": true, "self": true, "rttMs": rtt, "message": "PEER IS THIS COPY" }); }
            if status == 403 {
                let mut o = json!({ "ok": false, "reachable": true, "rttMs": rtt, "message": if body.get("paired") == Some(&json!(false)) { "PEER NOT PAIRED YET" } else { "PAIR KEY MISMATCH" } });
                if let Some(v) = body.get("version") { o["version"] = v.clone(); }
                return o;
            }
            if !(200..300).contains(&status) || body.get("ok") == Some(&json!(false)) {
                let m = body.get("message").and_then(|m| m.as_str()).map(String::from).unwrap_or_else(|| format!("HTTP {status}"));
                return json!({ "ok": false, "rttMs": rtt, "message": m.to_uppercase() });
            }
            let mut o = body.clone();
            o["rttMs"] = json!(rtt);
            o["ok"] = json!(true);
            o
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peer_addresses() {
        assert_eq!(peer_url("10.0.0.12").as_deref(), Some("http://10.0.0.12:8080"));
        assert_eq!(peer_url("LX-B:8081").as_deref(), Some("http://lx-b:8081"));
        assert_eq!(peer_url("http://lx-b:8080/").as_deref(), Some("http://lx-b:8080"));
        assert_eq!(peer_url("http://lx-b/path"), None);
        assert_eq!(peer_url("bad host!"), None);
        assert_eq!(peer_url(""), None);
        assert!(points_at_self("http://127.0.0.1:8080", 8080));
        assert!(!points_at_self("http://127.0.0.1:8081", 8080));
    }

    #[test]
    fn edits_and_problems() {
        let cur = config(&json!({}));
        assert_eq!(edit(&cur, &json!({ "enabled": true })).unwrap_err(), vec!["PEER ADDRESS NEEDED", "PAIR KEY NEEDED"]);
        assert_eq!(edit(&cur, &json!({ "node": "C" })).unwrap_err(), vec!["NODE: A OR B"]);
        assert_eq!(edit(&cur, &json!({ "pollMs": 900 })).unwrap_err(), vec!["POLL MUST BE UNDER A THIRD OF FAILOVER"]);
        let ok = edit(&cur, &json!({ "enabled": true, "peer": "lx-b", "key": "abcdefghijklmnop1234", "node": "b" })).unwrap();
        assert_eq!((ok["node"].as_str(), ok["peer"].as_str()), (Some("B"), Some("http://lx-b:8080")));
        assert!(key_matches(Some("abcdefghijklmnop1234"), "abcdefghijklmnop1234") && !key_matches(Some("x"), "abcdefghijklmnop1234"));
        assert!(key_ok(&new_key()));
    }
}
