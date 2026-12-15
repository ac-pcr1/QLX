//! Native patch and profile routes (port of `qlx-profile.js` and `qlx-patch.js`). Node spawns the qlx-profile and
//! qlx-patch binaries; this build links `qlx-native` and calls it in-process. The review store is the same file the
//! qlx-patch binary uses (`<show>.qlx-patch-reviews.json`), so a review made by either can be applied by either.

use std::path::{Path, PathBuf};

use qlx_native::patch::{apply_to_show_file, fingerprint_file, PatchRequest, PatchService, PatchStoreSnapshot};
use serde_json::{json, Map, Value};

/// `[{ id, name, modes }]` for every profile that has modes, sorted by name (numeric-aware).
pub fn profile_catalog(doc: &Value) -> Vec<Value> {
    let mut out: Vec<Value> = vec![];
    for (id, p) in doc["profiles"].as_object().into_iter().flatten() {
        if id.is_empty() || id.starts_with('_') { continue; }
        let mut modes: Vec<String> = p["modes"].as_object().into_iter().flatten().map(|(m, _)| m.clone()).filter(|m| !m.is_empty() && !m.starts_with('_')).collect();
        if modes.is_empty() { continue; }
        modes.sort_by(|a, b| super::program::locale_cmp(a, b));
        let name = p["name"].as_str().filter(|s| !s.is_empty()).unwrap_or(id).to_string();
        out.push(json!({ "id": id, "name": name, "modes": modes }));
    }
    out.sort_by(|a, b| super::program::locale_cmp(a["name"].as_str().unwrap_or(""), b["name"].as_str().unwrap_or("")));
    out
}

pub fn inspect(show_path: &Path, doc: &Value, profile: &str, mode: &str) -> Value {
    let (profile, mode) = (profile.trim(), mode.trim());
    if profile.is_empty() || mode.is_empty() { return json!({ "ok": false, "available": true, "message": "PROFILE AND MODE REQUIRED" }); }
    let raw = &doc["profiles"][profile]["modes"][mode];
    if raw.is_null() {
        return json!({ "ok": false, "available": true, "profile": profile, "mode": mode, "exitCode": 2, "message": format!("No mode {profile}/{mode} in the show").chars().take(240).collect::<String>() });
    }
    let view = qlx_native::profile::describe_mode(raw, &format!("{profile}/{mode}"));
    let report = serde_json::to_value(&view).unwrap_or(Value::Null);
    let issues = report["issues"].as_array().map_or(0, |a| a.len());
    json!({ "ok": true, "available": true, "bin": "built in", "profile": profile, "mode": mode, "showPath": show_path.display().to_string(),
        "exitCode": if issues == 0 { 0 } else { 1 }, "report": report, "issues": issues })
}

fn store_path(show: &Path) -> PathBuf {
    let mut p = show.as_os_str().to_os_string();
    p.push(".qlx-patch-reviews.json");
    PathBuf::from(p)
}

fn load_service(path: &Path) -> Result<PatchService, String> {
    let mut s = PatchService::new();
    if !path.exists() { return Ok(s); }
    let snap: PatchStoreSnapshot = serde_json::from_slice(&std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?).map_err(|e| e.to_string())?;
    s.restore_from_store(snap.show_seq, snap.reviews)?;
    Ok(s)
}

fn save_service(path: &Path, s: &PatchService) -> Result<(), String> {
    let body = serde_json::to_vec_pretty(&s.export_store()).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp");
    let mut data = body;
    data.push(b'\n');
    std::fs::write(&tmp, data).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// The show file must already match the live document (the caller writes it first).
pub fn review(show: &Path, request: Value, session: &str) -> Value {
    let fail = |m: String| json!({ "ok": false, "available": true, "message": m.chars().take(240).collect::<String>() });
    let bytes = match std::fs::read(show) { Ok(b) => b, Err(e) => return fail(format!("{}: {e}", show.display())) };
    let doc: Value = match serde_json::from_slice(&bytes) { Ok(v) => v, Err(e) => return fail(e.to_string()) };
    let disk = match fingerprint_file(show) { Ok(d) => d, Err(e) => return fail(e) };
    let req: PatchRequest = match serde_json::from_value(request) { Ok(r) => r, Err(e) => return fail(format!("request: {e}")) };
    let sp = store_path(show);
    let mut svc = match load_service(&sp) { Ok(s) => s, Err(e) => return fail(e) };
    let resp = svc.review(&doc, &disk, req, Some(session));
    if let Err(e) = save_service(&sp, &svc) { return fail(e); }
    let r = serde_json::to_value(&resp).unwrap_or(Value::Null);
    let arr = |k: &str| if r[k].is_array() { r[k].clone() } else { json!([]) };
    json!({ "ok": r["ok"] == true, "available": true, "bin": "built in", "showPath": show.display().to_string(), "exitCode": if resp.ok { 0 } else { 1 },
        "review": r, "token": r.get("token").cloned().unwrap_or(Value::Null), "problems": arr("problems"), "affected": arr("affected"),
        "footprint": r.get("footprint").cloned().unwrap_or(Value::Null), "attributes": arr("attributes"), "unchanged_modes": arr("unchanged_modes"),
        "changed": r["changed"] == true, "grid": r.get("grid").cloned().unwrap_or(Value::Null), "expires_at_ms": r.get("expires_at_ms").cloned().unwrap_or(Value::Null) })
}

/// Writes the show file atomically when the review still holds; the caller loads it into the engine.
pub fn apply(show: &Path, token: &str, session: &str) -> Value {
    let sp = store_path(show);
    let mut svc = match load_service(&sp) { Ok(s) => s, Err(e) => return json!({ "ok": false, "available": true, "message": e.chars().take(240).collect::<String>() }) };
    let resp = apply_to_show_file(show, token, &mut svc, true, Some(session));
    if let Err(e) = save_service(&sp, &svc) { return json!({ "ok": false, "available": true, "message": e }); }
    let problems = serde_json::to_value(&resp.problems).unwrap_or(json!([]));
    if !resp.ok { return json!({ "ok": false, "available": true, "bin": "built in", "showPath": show.display().to_string(), "exitCode": 1, "problems": problems, "fingerprint": null }); }
    json!({ "ok": true, "available": true, "bin": "built in", "showPath": show.display().to_string(), "exitCode": 0, "problems": problems, "fingerprint": fingerprint_file(show).ok() })
}

pub fn request_from(b: &Value) -> Option<Map<String, Value>> {
    let mut m = Map::new();
    m.insert("profile".into(), json!(qlx_cli::util::js_str(&b["profile"]).trim()));
    m.insert("mode".into(), json!(qlx_cli::util::js_str(&b["mode"]).trim()));
    let draft = if b.get("draft_mode").map_or(true, |v| v.is_null()) { &b["draftMode"] } else { &b["draft_mode"] };
    if !draft.is_object() { return None; }
    m.insert("draft_mode".into(), draft.clone());
    if !b["revision"].is_null() { m.insert("revision".into(), json!(qlx_cli::util::js_str(&b["revision"]))); }
    let base = if !b["mode_base"].is_null() { &b["mode_base"] } else { &b["modeBase"] };
    if !base.is_null() { m.insert("mode_base".into(), json!(qlx_cli::util::js_str(base))); }
    if b["candidate"].is_object() { m.insert("candidate".into(), b["candidate"].clone()); }
    m.insert("moves".into(), if b["moves"].is_array() { b["moves"].clone() } else { json!([]) });
    Some(m)
}
