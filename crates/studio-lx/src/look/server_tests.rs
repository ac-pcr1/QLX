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
    // swatches in the space's fixture order: key-l, key-r, fill, back-l, ...
    let back = body["spaces"]["interview"]["i"][3].as_f64().unwrap();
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

// ---- over a real socket: the panel's files, the manifest and the WebSocket feed ----

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

fn http(port: u16, req: &str) -> (u16, String, Vec<u8>) {
    let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.write_all(req.as_bytes()).unwrap();
    let mut out = Vec::new();
    s.read_to_end(&mut out).unwrap();
    let i = out.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    let head = String::from_utf8_lossy(&out[..i]).to_string();
    let status = head.split_whitespace().nth(1).unwrap().parse().unwrap();
    (status, head, out[i + 4..].to_vec())
}

/// A bare client: handshake, then read text frames.
struct Ws(TcpStream, Vec<u8>);
impl Ws {
    fn open(port: u16) -> Ws {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.write_all(b"GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n").unwrap();
        s.set_read_timeout(Some(Duration::from_millis(200))).unwrap();
        let mut ws = Ws(s, Vec::new());
        // the RFC 6455 sample key/accept pair
        let head = ws.read_until(b"\r\n\r\n");
        let head = String::from_utf8_lossy(&head).to_string();
        assert!(head.starts_with("HTTP/1.1 101"), "{head}");
        assert!(head.contains("s3pPLMBiTxaQ9kYGzzhZRbK+xOo="), "{head}");
        ws
    }
    fn fill(&mut self) {
        let mut tmp = [0u8; 8192];
        if let Ok(n) = self.0.read(&mut tmp) { self.1.extend_from_slice(&tmp[..n]); }
    }
    fn read_until(&mut self, pat: &[u8]) -> Vec<u8> {
        let t = Instant::now();
        loop {
            if let Some(i) = self.1.windows(pat.len()).position(|w| w == pat) {
                return self.1.drain(..i + pat.len()).collect();
            }
            assert!(t.elapsed() < Duration::from_secs(3), "timeout");
            self.fill();
        }
    }
    fn send(&mut self, v: &serde_json::Value) {
        let p = v.to_string().into_bytes();
        let mask = [1u8, 2, 3, 4];
        let mut f = vec![0x81, 0x80 | p.len() as u8];
        assert!(p.len() < 126);
        f.extend_from_slice(&mask);
        f.extend(p.iter().enumerate().map(|(i, b)| b ^ mask[i & 3]));
        self.0.write_all(&f).unwrap();
    }
    /// The next text frame as JSON.
    fn next(&mut self) -> serde_json::Value {
        let t = Instant::now();
        loop {
            if self.1.len() >= 2 {
                let (mut len, mut off) = ((self.1[1] & 0x7f) as usize, 2);
                if len == 126 && self.1.len() >= 4 { len = u16::from_be_bytes([self.1[2], self.1[3]]) as usize; off = 4; }
                if (self.1[1] & 0x7f) < 126 || off == 4 {
                    if self.1.len() >= off + len {
                        let p: Vec<u8> = self.1.drain(..off + len).skip(off).collect();
                        return serde_json::from_slice(&p).unwrap();
                    }
                }
            }
            assert!(t.elapsed() < Duration::from_secs(3), "timeout waiting for a frame");
            self.fill();
        }
    }
    fn until(&mut self, ty: &str) -> serde_json::Value {
        loop {
            let m = self.next();
            if m["type"] == ty { return m; }
        }
    }
}

#[test]
fn serves_the_panel_and_manifest_over_tcp() {
    let show = sample_copy();
    let s = start_look_server(LookServerOpts::for_tests(&show)).expect("start");
    let (st, head, body) = http(s.port, "GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
    assert_eq!(st, 200);
    assert!(head.to_lowercase().contains("text/html"));
    assert!(String::from_utf8_lossy(&body).contains("<html"));
    let (st, _, body) = http(s.port, "GET /lib/cli/parse.js HTTP/1.1\r\nHost: x\r\n\r\n");
    assert_eq!(st, 200);
    assert!(body.len() > 1000);
    let (st, _, body) = http(s.port, "GET /manifest.webmanifest HTTP/1.1\r\nHost: x\r\n\r\n");
    assert_eq!(st, 200);
    let m: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(m["start_url"], "/");
    let (_, _, body) = http(s.port, "GET /manifest.webmanifest?kiosk=desk-1 HTTP/1.1\r\nHost: x\r\n\r\n");
    let m: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(m["start_url"], "/kiosk/desk-1");
    assert_eq!(m["name"], "QLX DESK-1");
    // a body larger than one read still arrives whole
    let big = json!({ "cmd": { "op": "fire", "look": "day", "fade": 0 }, "pad": "x".repeat(200_000) }).to_string();
    let (st, _, _) = http(s.port, &format!("POST /api/command HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{big}", big.len()));
    assert_eq!(st, 200);
    let (_, body) = s.request("GET", "/api/state", None);
    assert_eq!(body["spaces"]["interview"]["look"], "day");
    s.close();
}

#[test]
fn websocket_hello_levels_state_and_events() {
    let show = sample_copy();
    let s = start_look_server(LookServerOpts::for_tests(&show)).expect("start");
    let mut ws = Ws::open(s.port);
    assert_eq!(ws.next()["type"], "hello");
    ws.send(&json!({ "type": "levels", "spaces": ["interview"] }));
    let lv = ws.until("levels");
    assert_eq!(lv["spaces"]["interview"]["i"].as_array().unwrap().len(), 9);
    let st = ws.until("state");
    assert_eq!(st["state"]["spaces"]["interview"]["look"], serde_json::Value::Null);
    // a fire shows up as a state change (log events wait for the command printer)
    let (code, _) = s.request("POST", "/api/command", Some(json!({ "cmd": { "op": "fire", "look": "day", "fade": 0 } })));
    assert_eq!(code, 200);
    loop {
        let m = ws.next();
        if m["type"] == "state" && m["state"]["spaces"]["interview"]["look"] == "day" { break; }
    }
    // `show` on request gives the summary and state
    ws.send(&json!({ "type": "show" }));
    assert_eq!(ws.until("show")["show"]["name"], "Sample studio");
    s.close();
}
