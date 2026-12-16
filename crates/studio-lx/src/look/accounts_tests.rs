//! Accounts, roles, authenticator codes and recovery, through the look server's own request path.

use std::fs;
use std::path::PathBuf;

use serde_json::{json, Value};

use super::accounts::{base32_decode, totp_code};
use super::server::{start_look_server, LookServer, LookServerOpts, ReqCtx};

fn sample_copy() -> PathBuf {
    let src = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../test/fixtures/sample-show.qlx.json");
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("qlx-accounts-{}-{n}", std::process::id()));
    let _ = fs::create_dir_all(&dir);
    let dest = dir.join("show.qlx.json");
    fs::copy(&src, &dest).unwrap();
    dest
}

fn call(s: &LookServer, key: Option<&str>, addr: &str, method: &str, path: &str, body: Value) -> (u16, Value) {
    s.request_as(method, path, Some(body), ReqCtx { setup: key.map(String::from), addr: addr.into(), ..Default::default() })
}

const ROOM: &str = "10.9.0.5";
const FAR: &str = "172.16.1.9";
fn fire() -> Value { json!({ "cmd": { "op": "fire", "look": "day", "fade": 0 } }) }
fn edit() -> Value { json!({ "cmd": { "op": "delete", "kind": "look", "id": "nothing" } }) }

fn login(s: &LookServer, addr: &str, user: &str, pw: &str, code: Option<&str>) -> Value {
    call(s, None, addr, "POST", "/api/auth/login", json!({ "user": user, "password": pw, "code": code })).1
}

/// A server with an Admin "ac", an Operator "op", a Programmer "pg" and a View "vw"; returns the admin's key too.
fn rig() -> (LookServer, String) {
    let show = sample_copy();
    let s = start_look_server(LookServerOpts::for_tests(&show)).expect("start");
    let pin = s.unlock_setup("2468").expect("pin");
    let k = Some(pin.as_str());
    for (n, r) in [("ac", "admin"), ("op", "operator"), ("pg", "programmer"), ("vw", "view")] {
        let (_, r) = call(&s, k, ROOM, "POST", "/api/auth/user", json!({ "name": n, "password": format!("{n}-secret"), "role": r }));
        assert_eq!(r["ok"], true, "{r}");
    }
    (s, pin)
}

#[test]
fn nothing_changes_until_the_first_account_exists() {
    let show = sample_copy();
    let s = start_look_server(LookServerOpts::for_tests(&show)).expect("start");
    // no accounts: anyone fires and edits (before the delete is refused for its own reasons, not the role)
    let (_, r) = call(&s, None, FAR, "POST", "/api/command", fire());
    assert_eq!(r["ok"], true, "{r}");
    let (_, r) = call(&s, None, FAR, "POST", "/api/command", edit());
    assert_ne!(r["message"], "NEEDS PROGRAMMER");
    // the PIN still opens SETUP and is still the only way to it
    let (st, _) = call(&s, None, FAR, "POST", "/api/auth/user", json!({ "name": "x", "password": "123456", "role": "admin" }));
    assert_eq!(st, 403);
    assert!(s.unlock_setup("2468").is_some());
}

#[test]
fn roles_gate_commands_and_routes() {
    let (s, _) = rig();
    let key = |u: &str| login(&s, ROOM, u, &format!("{u}-secret"), None)["key"].as_str().unwrap().to_string();
    let (vw, op, pg, ac) = (key("vw"), key("op"), key("pg"), key("ac"));
    let run = |k: &str, b: Value| call(&s, Some(k), ROOM, "POST", "/api/command", b).1;
    assert_eq!(run(&vw, fire())["message"], "READ ONLY");
    assert_eq!(run(&op, fire())["ok"], true);
    assert_eq!(run(&op, edit())["message"], "NEEDS PROGRAMMER");
    assert_ne!(run(&pg, edit())["message"], "NEEDS PROGRAMMER");
    // SETUP edits want Engineer or the PIN, whatever the account is
    let cfg = json!({ "cmd": { "op": "config", "section": "output", "value": {} } });
    assert_eq!(run(&pg, cfg.clone())["message"], "SETUP PIN");
    // routes: View can read, can't write; Operator can't save the show; deck press needs Operator
    assert_eq!(call(&s, Some(&vw), ROOM, "GET", "/api/look", json!({})).0, 200);
    assert_eq!(call(&s, Some(&vw), ROOM, "POST", "/api/show/save", json!({})).0, 403);
    assert_eq!(call(&s, Some(&op), ROOM, "POST", "/api/show/save", json!({})).0, 403);
    assert_eq!(call(&s, Some(&vw), ROOM, "GET", "/api/deck/press?do=panic", json!({})).0, 403);
    // the refusal is in the log, naming the caller (a silent 403 reads as "keys light, press does nothing")
    let (_, lg) = call(&s, Some(&vw), ROOM, "GET", "/api/log", json!({}));
    assert!(lg.to_string().contains("deck 10.9.0.5"), "{lg}");
    // accounts are Admin only
    assert_eq!(call(&s, Some(&pg), ROOM, "GET", "/api/auth/users", json!({})).0, 403);
    assert_eq!(call(&s, Some(&ac), ROOM, "GET", "/api/auth/users", json!({})).1["users"].as_array().unwrap().len(), 4);
}

#[test]
fn trusted_networks_decide_what_no_login_gets() {
    let (s, pin) = rig();
    // no list: every address is the control room, and gets Operator without signing in
    assert_eq!(call(&s, None, FAR, "POST", "/api/command", fire()).1["ok"], true);
    let (_, r) = call(&s, Some(&pin), ROOM, "POST", "/api/auth/policy", json!({ "trusted": ["10.9.0.0/24"] }));
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(call(&s, None, ROOM, "POST", "/api/command", fire()).1["ok"], true);
    assert_eq!(call(&s, None, FAR, "POST", "/api/command", fire()).1["message"], "READ ONLY");
    assert_eq!(call(&s, None, FAR, "GET", "/api/look", json!({})).0, 200); // it can look
    // the shared PIN isn't a way in from outside; an account is
    assert_eq!(call(&s, None, FAR, "POST", "/api/setup/unlock", json!({ "pin": "2468" })).1["ok"], false);
    // from outside, an account with no authenticator can't sign in at all (policy "remote" is the default)
    assert_eq!(login(&s, FAR, "op", "op-secret", None)["ok"], false);
}

#[test]
fn authenticator_codes_recovery_and_remote_policy() {
    let (s, _) = rig();
    let k = login(&s, ROOM, "op", "op-secret", None)["key"].as_str().unwrap().to_string();
    let secret = call(&s, Some(&k), ROOM, "POST", "/api/auth/totp/begin", json!({})).1["secret"].as_str().unwrap().to_string();
    let raw = base32_decode(&secret).unwrap();
    let step = (crate::util::now_ms() / 1000.0) as u64 / 30;
    // a wrong code doesn't turn it on
    assert_eq!(call(&s, Some(&k), ROOM, "POST", "/api/auth/totp/confirm", json!({ "code": "000000" })).1["ok"], false);
    let (_, c) = call(&s, Some(&k), ROOM, "POST", "/api/auth/totp/confirm", json!({ "code": totp_code(&raw, step) }));
    assert_eq!(c["ok"], true, "{c}");
    let recovery: Vec<String> = c["recovery"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    assert_eq!(recovery.len(), 8);
    // now a password alone is not enough, even in the control room
    let r = login(&s, ROOM, "op", "op-secret", None);
    assert_eq!(r["needCode"], true);
    assert_eq!(login(&s, ROOM, "op", "op-secret", Some("123456"))["message"], "WRONG CODE");
    // the code that enrolled it is spent; the next step's code works once
    assert_eq!(login(&s, ROOM, "op", "op-secret", Some(&totp_code(&raw, step)))["ok"], false);
    let next = totp_code(&raw, step + 1);
    assert_eq!(login(&s, ROOM, "op", "op-secret", Some(&next))["ok"], true);
    assert_eq!(login(&s, ROOM, "op", "op-secret", Some(&next))["ok"], false, "a code can't be replayed");
    // a lost phone: a recovery code works once
    assert_eq!(login(&s, ROOM, "op", "op-secret", Some(&recovery[0]))["ok"], true);
    assert_eq!(login(&s, ROOM, "op", "op-secret", Some(&recovery[0]))["ok"], false);
    // an account with no authenticator can't sign in from outside the trusted networks
    let pin = s.unlock_setup("2468").unwrap();
    call(&s, Some(&pin), ROOM, "POST", "/api/auth/policy", json!({ "trusted": ["10.9.0.0/24"] }));
    let r = login(&s, FAR, "pg", "pg-secret", None);
    assert_eq!(r["ok"], false);
    assert!(r["message"].as_str().unwrap().contains("AUTHENTICATOR"));
    assert_eq!(login(&s, ROOM, "pg", "pg-secret", None)["ok"], true);
}

#[test]
fn disabling_ends_sessions_and_the_last_admin_stays() {
    let (s, pin) = rig();
    let op = login(&s, ROOM, "op", "op-secret", None)["key"].as_str().unwrap().to_string();
    assert_eq!(call(&s, Some(&op), ROOM, "POST", "/api/command", fire()).1["ok"], true);
    let (_, r) = call(&s, Some(&pin), ROOM, "POST", "/api/auth/user/set", json!({ "name": "op", "disabled": true }));
    assert_eq!(r["ok"], true);
    assert_eq!(call(&s, Some(&op), ROOM, "GET", "/api/auth/whoami", json!({})).1["user"], Value::Null);
    assert_eq!(login(&s, ROOM, "op", "op-secret", None)["ok"], false);
    // only one Admin: it can't be demoted, disabled or deleted
    for body in [json!({ "name": "ac", "role": "view" }), json!({ "name": "ac", "disabled": true })] {
        assert_eq!(call(&s, Some(&pin), ROOM, "POST", "/api/auth/user/set", body).1["ok"], false);
    }
    assert_eq!(call(&s, Some(&pin), ROOM, "POST", "/api/auth/user/delete", json!({ "name": "ac" })).1["ok"], false);
    // a role change shows at once, on the session that already exists
    let pg = login(&s, ROOM, "pg", "pg-secret", None)["key"].as_str().unwrap().to_string();
    call(&s, Some(&pin), ROOM, "POST", "/api/auth/user/set", json!({ "name": "pg", "role": "view" }));
    assert_eq!(call(&s, Some(&pg), ROOM, "POST", "/api/command", fire()).1["message"], "READ ONLY");
}

#[test]
fn password_change_and_five_wrong_tries() {
    let (s, _) = rig();
    let k = login(&s, ROOM, "op", "op-secret", None)["key"].as_str().unwrap().to_string();
    let other = login(&s, ROOM, "op", "op-secret", None)["key"].as_str().unwrap().to_string();
    assert_eq!(call(&s, Some(&k), ROOM, "POST", "/api/auth/password", json!({ "old": "nope!!", "new": "brand-new-1" })).1["ok"], false);
    assert_eq!(call(&s, Some(&k), ROOM, "POST", "/api/auth/password", json!({ "old": "op-secret", "new": "short" })).1["ok"], false);
    assert_eq!(call(&s, Some(&k), ROOM, "POST", "/api/auth/password", json!({ "old": "op-secret", "new": "brand-new-1" })).1["ok"], true);
    assert_eq!(call(&s, Some(&other), ROOM, "GET", "/api/auth/whoami", json!({})).1["user"], Value::Null, "other sessions end");
    assert_eq!(call(&s, Some(&k), ROOM, "GET", "/api/auth/whoami", json!({})).1["user"], "op");
    assert_eq!(login(&s, ROOM, "op", "brand-new-1", None)["ok"], true);
    for _ in 0..5 { assert_eq!(login(&s, "10.9.0.77", "vw", "wrong-pw", None)["ok"], false); }
    assert_eq!(login(&s, "10.9.0.77", "vw", "vw-secret", None)["message"], "TOO MANY TRIES, WAIT A MINUTE");
}

#[test]
fn recover_makes_an_admin_from_the_machine_itself() {
    let dir = std::env::temp_dir().join(format!("qlx-recover-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let a = super::access::Access::new(dir.join("s.access.json"), None, 30.0);
    let pw = a.recover("rescue").unwrap();
    let b = super::access::Access::new(dir.join("s.access.json"), None, 30.0); // reads the file
    assert_eq!(b.login("rescue", &pw, None, "1.1.1.1", true)["role"], "admin");
    assert!(a.recover("bad name").is_err());
}
