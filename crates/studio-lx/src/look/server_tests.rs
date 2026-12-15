//! Look HTTP server parity smoke (Node `test/look-server.test.js` engine surface).

use std::fs;
use std::path::PathBuf;

use serde_json::json;

use super::server::{start_look_server, LookServerOpts};

fn sample_copy() -> PathBuf {
    let src = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../test/fixtures/sample-show.qlx.json");
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("qlx-look-srv-{}-{n}", std::process::id()));
    let _ = fs::create_dir_all(&dir);
    let dest = dir.join("show.qlx.json");
    fs::copy(&src, &dest).unwrap();
    dest
}

#[test]
fn api_look_summary_and_command_fire() {
    let show = sample_copy();
    let s = start_look_server(LookServerOpts::for_tests(&show)).expect("start");
    let (status, body) = s.request("GET", "/api/look", None);
    assert_eq!(status, 200);
    let spaces = body["show"]["spaces"].as_array().unwrap();
    let ids: Vec<_> = spaces
        .iter()
        .map(|S| S["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec!["interview", "flash1"]);
    assert!(body["show"]["looks"].get("day").is_some());
    assert!(body["state"]["spaces"].get("interview").is_some());
    assert!(body["show"]["fx"].get("back-pulse").is_some());

    let (status, body) = s.request(
        "POST",
        "/api/command",
        Some(json!({ "cmd": { "op": "fire", "look": "day", "fade": 0 } })),
    );
    assert_eq!(status, 200);
    assert_eq!(body["ok"], true);
    assert!(body["message"].as_str().unwrap().contains("TAKE"));

    let (status, body) = s.request("GET", "/api/levels?space=interview", None);
    assert_eq!(status, 200);
    let back = body["spaces"]["interview"]["back-l"]["intensity"]
        .as_f64()
        .unwrap();
    assert!((back - 70.0).abs() < 0.01, "day settled intensity {back}");

    let (status, body) = s.request(
        "POST",
        "/api/command",
        Some(json!({ "cmd": { "op": "fx", "fx": "back-pulse", "on": true } })),
    );
    assert_eq!(status, 200);
    assert_eq!(body["ok"], true);
    assert_eq!(body["message"], "FX BACK PULSE ON");

    let (status, body) = s.request("GET", "/api/library?kind=look&id=day", None);
    assert_eq!(status, 200);
    assert_eq!(body["ok"], true);
    assert!(body["channels"].as_array().unwrap().len() > 0);

    let (status, body) = s.request("GET", "/api/library?kind=fx&id=bg-wipe", None);
    assert_eq!(status, 200);
    assert!(body["steps"].as_array().unwrap().len() >= 2);

    let (status, body) = s.request("GET", "/api/library?kind=look&id=constructor", None);
    assert_eq!(status, 200);
    assert_eq!(body["ok"], false);

    let (status, body) = s.request("GET", "/api/about", None);
    assert_eq!(status, 200);
    assert_eq!(body["ok"], true);
    assert_eq!(body["ports"]["http"], s.port);
    assert_eq!(body["update"]["message"], "UPDATE CHECK OFF");

    let (status, _) = s.request("GET", "/api/health", None);
    assert_eq!(status, 200);

    // Cross-site POST refused when Sec-Fetch-Site is cross-site — covered by handler;
    // in-process request() skips headers, so only check happy path here.
    s.close();
}

#[test]
fn place_sets_and_clears_plan_positions_and_saves_the_show() {
    let show = sample_copy();
    let s = start_look_server(LookServerOpts::for_tests(&show)).expect("start");
    let (_, look) = s.request("GET", "/api/look", None);
    let first = look["show"]["fixtures"].as_object().unwrap().keys().next().unwrap().clone();
    assert!(look["show"]["fixtures"][&first]["type"].as_str().is_some_and(|t| !t.is_empty()), "fixtures carry a type name");
    let seq0 = look["show"]["seq"].as_u64().unwrap();

    let (_, r) = s.request("POST", "/api/command", Some(json!({ "cmd": { "op": "place", "positions": { &first: { "x": 12.34, "y": 50 } } } })));
    assert_eq!(r["ok"], true, "{r}");
    assert_eq!(r["message"], "PLACED 1");
    let (_, look) = s.request("GET", "/api/look", None);
    assert_eq!(look["show"]["fixtures"][&first]["map"], json!({ "x": 12.3, "y": 50.0 }));
    assert!(look["show"]["seq"].as_u64().unwrap() > seq0, "the show changed");
    let saved: serde_json::Value = serde_json::from_str(&fs::read_to_string(&show).unwrap()).unwrap();
    assert_eq!(saved["fixtures"][&first]["map"], json!({ "x": 12.3, "y": 50 }), "written as Node writes it");

    let (_, r) = s.request("POST", "/api/command", Some(json!({ "cmd": { "op": "place", "positions": { &first: null } } })));
    assert_eq!(r["message"], "TOOK 1 OFF THE PLAN");
    let (_, look) = s.request("GET", "/api/look", None);
    assert!(look["show"]["fixtures"][&first].get("map").is_none());
    let (_, r) = s.request("POST", "/api/command", Some(json!({ "cmd": { "op": "place", "positions": { &first: null } } })));
    assert_eq!(r["message"], "NOTHING TO PLACE");

    for (positions, want) in [
        (json!({ &first: { "x": 120, "y": 5 } }), "X AND Y ARE 0..100"),
        (json!({ &first: { "x": 1, "y": 2, "z": 3 } }), "POSITION MUST BE { X, Y }"),
        (json!({ "nope": { "x": 1, "y": 2 } }), "NO FIXTURE \"NOPE\""),
        (json!({}), "PLACE NEEDS FIXTURES"),
    ] {
        let (_, r) = s.request("POST", "/api/command", Some(json!({ "cmd": { "op": "place", "positions": positions } })));
        assert_eq!(r["ok"], false);
        assert!(r["message"].as_str().unwrap().contains(want), "{} should say {want}", r["message"]);
    }
    s.close();
}

#[test]
fn http_tcp_get_look() {
    let show = sample_copy();
    let s = start_look_server(LookServerOpts::for_tests(&show)).expect("start");
    let url = format!("http://127.0.0.1:{}/api/look", s.port);
    let out_path = show.with_file_name("look.json");
    // tiny blocking HTTP via std — use curl for reliability
    let out = std::process::Command::new("curl")
        .args(["-sS", "-o", out_path.to_str().unwrap(), "-w", "%{http_code}", &url])
        .output()
        .expect("curl");
    let code = String::from_utf8_lossy(&out.stdout);
    assert_eq!(code.trim(), "200");
    let body: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&out_path).unwrap()).unwrap();
    assert!(body["show"]["looks"].get("day").is_some());
    s.close();
}
