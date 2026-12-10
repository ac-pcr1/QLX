use qlx_native::profile::editable_slots;
use qlx_native::profile_catalog::{draft_issues, profile_base, CatalogFailure, ProfileCatalog};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::{fs, path::Path, process::Command, sync::Barrier, thread};
use tempfile::tempdir;

const FILM: &[u8] = include_bytes!("../../examples/film-set.qlx.json");
const JS_REVISION: &str = "7a7ceb6ad6d6cc86b31f8c372a75c76d01f0e245";

fn draft() -> Value {
    json!({ "name": "New desk", "modes": { "desk": { "slots": [{ "param": "intensity", "ch": 1 }] } } })
}

fn stable(mut data: Value) -> Value {
    fn strip(draft: &mut Value) {
        if let Some(fields) = draft.as_object_mut() {
            fields.shift_remove("revision");
            fields.shift_remove("at");
        }
    }
    if let Some(draft) = data.get_mut("draft") {
        strip(draft);
    }
    if let Some(drafts) = data.get_mut("drafts").and_then(Value::as_object_mut) {
        drafts.values_mut().for_each(strip);
    }
    data
}

fn response(result: Result<impl Serialize, CatalogFailure>, save: bool) -> Value {
    let (ok, mut body) = match result {
        Ok(value) if save => (
            true,
            json!({ "draft": value, "message": "PROFILE SAVED · INACTIVE" }),
        ),
        Ok(value) => (true, json!(value)),
        Err(failure) => (false, json!(failure)),
    };
    body["ok"] = json!(ok);
    body
}

fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len() && a.iter().all(|(k, a)| b.get(k).is_some_and(|b| same(a, b)))
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b))
        }
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        _ => a == b,
    }
}

fn compare(actual: &Value, expected: &Value, label: &str) {
    assert!(
        same(actual, expected),
        "{label}\nactual: {actual}\nexpected: {expected}"
    );
}

#[test]
#[ignore = "requires QLX_JS_PHASE_TWO checkout of the exact unpublished JS reference"]
fn live_js_phase_two_matches_validation_edit_and_persistence() {
    let reference = std::env::var_os("QLX_JS_PHASE_TWO")
        .unwrap_or_else(|| panic!("set QLX_JS_PHASE_TWO to a clean worktree at {JS_REVISION}"));
    let revision = Command::new("git")
        .arg("-C")
        .arg(&reference)
        .args(["rev-parse", "HEAD"])
        .output()
        .unwrap();
    assert!(revision.status.success());
    assert_eq!(
        String::from_utf8_lossy(&revision.stdout).trim(),
        JS_REVISION
    );
    let status = Command::new("git")
        .arg("-C")
        .arg(&reference)
        .args(["status", "--porcelain"])
        .output()
        .unwrap();
    assert!(
        status.status.success() && status.stdout.is_empty(),
        "JS oracle must be clean"
    );
    let directory = tempdir().unwrap();
    let invoke = |id: Option<&str>| {
        let mut node = Command::new("node");
        node.arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/phase-two-reference.mjs"))
            .arg(&reference)
            .arg(directory.path());
        if let Some(id) = id {
            node.arg(id);
        }
        let output = node.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice::<Value>(&output.stdout).unwrap()
    };
    let oracle = invoke(None);
    let active = oracle["active"].as_object().unwrap();
    let show = directory.path().join("rust.qlx.json");
    fs::write(&show, FILM).unwrap();
    let rust = ProfileCatalog::for_show(&show);
    let validation = oracle["validations"].as_array().unwrap();
    for item in validation {
        let id = item["id"].as_str().unwrap();
        compare(
            &json!(draft_issues(id, &item["profile"], item.get("active"))),
            &item["expected"],
            id,
        );
    }
    let hashes = oracle["hashes"].as_array().unwrap();
    for pair in hashes {
        assert_eq!(json!(profile_base(Some(&pair[0]))), pair[1], "base token");
    }
    let id = oracle["filmId"].as_str().unwrap();
    let mode = oracle["mode"].as_str().unwrap();
    let mut edited = active[id].clone();
    edited["name"] = oracle["edit"]["name"].clone();
    editable_slots(&mut edited["modes"][mode]).unwrap()[1]["home"] = json!(4200);
    compare(&edited, &oracle["edit"], "legacy slot editing");
    assert_eq!(
        profile_base(Some(&edited)),
        profile_base(oracle.get("edit"))
    );
    compare(
        &stable(response(rust.list(active), false)),
        &oracle["before"],
        "initial list",
    );
    let requests = oracle["requests"].as_array().unwrap();
    for (index, request) in requests.iter().enumerate() {
        let actual = stable(response(rust.save(active, request), true));
        compare(&actual, &oracle["results"][index], &format!("save {index}"));
    }
    let after = ProfileCatalog::for_show(&show).list(active).unwrap();
    compare(
        &stable(response(Ok(&after), false)),
        &oracle["after"],
        "restart list",
    );
    let js = ProfileCatalog::for_show(&directory.path().join("js.qlx.json"));
    compare(
        &stable(response(js.list(active), false)),
        &oracle["after"],
        "Rust reads JS sidecar",
    );
    compare(
        &invoke(Some(id)),
        &after.drafts[id],
        "JS reads exact Rust record",
    );
    let bad = ProfileCatalog::for_show(&directory.path().join("bad.qlx.json"));
    compare(
        &response(bad.list(active), false),
        &oracle["badList"],
        "corrupt list",
    );
    compare(
        &response(bad.save(active, requests.last().unwrap()), true),
        &oracle["badSave"],
        "corrupt save",
    );
    assert_eq!(fs::read(&show).unwrap(), FILM);
    println!("Phase 2 parity: {} profile validations, {} save requests, {} extra hash cases, legacy editing and bidirectional sidecar reads",
        validation.len(), requests.len(), hashes.len());
}

#[test]
fn native_save_updates_only_the_sidecar_and_rejects_stale_retries() {
    let folder = tempdir().unwrap();
    let show = folder.path().join("Film.QLX.JSON");
    fs::write(&show, FILM).unwrap();
    let active = Map::new();
    let rust = ProfileCatalog::for_show(&show);
    assert_eq!(
        rust.sidecar_path(),
        folder.path().join("Film.profile-drafts.json")
    );
    let mut request = json!({"id":"desk","base":null,"expected":null,"profile":draft()});
    let first = rust.save(&active, &request).unwrap();
    request["expected"] = json!(first.revision);
    request["profile"]["name"] = json!("Second");
    let second = ProfileCatalog::for_show(&show)
        .save(&active, &request)
        .unwrap();
    assert_ne!(first.revision, second.revision);
    assert_eq!(
        json!(rust.save(&active, &request).unwrap_err())["code"],
        "stale-draft"
    );
    let stored = rust.list(&active).unwrap();
    assert_eq!(stored.drafts["desk"], json!(second));
    assert_eq!(fs::read(show).unwrap(), FILM);
}

#[test]
fn simultaneous_native_handles_cannot_both_win_an_inactive_save() {
    let folder = tempdir().unwrap();
    let show = folder.path().join("test.json");
    let barrier = Barrier::new(2);
    let wins = thread::scope(|scope| {
        let start = || {
            let rust = ProfileCatalog::for_show(&show);
            barrier.wait();
            rust.save(
                &Map::new(),
                &json!({"id":"desk","base":null,"expected":null,"profile":draft()}),
            )
        };
        let a = scope.spawn(start);
        let b = scope.spawn(start);
        [a.join().unwrap(), b.join().unwrap()]
    });
    assert_eq!(wins.iter().filter(|result| result.is_ok()).count(), 1);
    let err = wins.iter().find_map(|r| r.as_ref().err()).unwrap();
    assert_eq!(json!(err)["code"], "stale-draft");
}

#[test]
fn unreadable_or_unwritable_sidecar_is_not_overwritten() {
    let folder = tempdir().unwrap();
    let show = folder.path().join("test.json");
    let rust = ProfileCatalog::for_show(&show);
    fs::write(&show, FILM).unwrap();
    fs::write(rust.sidecar_path(), b"[]").unwrap();
    let request = json!({"id":"desk","base":null,"expected":null,"profile":draft()});
    let active = Map::new();
    assert_eq!(json!(rust.list(&active).unwrap_err())["code"], "storage");
    assert_eq!(
        json!(rust.save(&active, &request).unwrap_err())["code"],
        "storage"
    );
    assert_eq!(fs::read(rust.sidecar_path()).unwrap(), b"[]");
    let blocking = folder.path().join("not-directory");
    fs::write(&blocking, b"sentinel").unwrap();
    assert_eq!(
        json!(ProfileCatalog::for_show(&blocking.join("test.json"))
            .save(&active, &request)
            .unwrap_err())["code"],
        "storage"
    );
    assert_eq!(fs::read(blocking).unwrap(), b"sentinel");
    assert_eq!(fs::read(show).unwrap(), FILM);
}
