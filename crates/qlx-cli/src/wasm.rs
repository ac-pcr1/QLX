//! The browser entry points: plain C ABI, no wasm-bindgen. The page copies a JSON request into memory from `qlx_alloc`,
//! calls `qlx_call` and reads the JSON reply back from the returned pointer (first 4 bytes: little-endian length).
//!
//! Request: `{ "op": "parse", "line": "...", "ctx": { "space", "mode", "selection": [], "open": {"kind","id"} | ["kind","id"] | null, "ui" } }`; see `run`.

use crate::parse::{parse, Ctx};
use serde_json::{json, Value};
use std::cell::RefCell;

#[no_mangle]
pub extern "C" fn qlx_alloc(len: usize) -> *mut u8 {
    let mut v: Vec<u8> = Vec::with_capacity(len);
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` and `len` must come from `qlx_alloc` / `qlx_parse` with the same length.
#[no_mangle]
pub unsafe extern "C" fn qlx_free(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, len, len));
}

thread_local! { static SHOW: RefCell<Value> = RefCell::new(Value::Null); }

fn ctx_of(c: &Value) -> Ctx {
    Ctx {
        space: c["space"].as_str().unwrap_or("").to_string(),
        mode: c["mode"].as_str().unwrap_or("run").to_string(),
        selection: c["selection"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
        open: match &c["open"] {
            Value::Array(a) => a.first().and_then(|k| k.as_str()).zip(a.get(1).and_then(|i| i.as_str())).map(|(k, i)| (k.to_string(), i.to_string())),
            Value::Object(o) => o.get("kind").and_then(|k| k.as_str()).zip(o.get("id").and_then(|i| i.as_str())).map(|(k, i)| (k.to_string(), i.to_string())),
            _ => None,
        },
        ui: c["ui"].as_str().map(String::from),
    }
}
fn words(v: &Value) -> Vec<String> { v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default() }

/// One request, one reply: `{ "op": ..., ... }`. `set_show` keeps the compiled show in the module, so a keystroke sends only the line.
///   set_show {show} | parse {line, ctx, show?} | check {line, ctx} -> {p, preview, confirm}
///   normalize {text} | page_choices {words, ui} | find_topic {word} | catalog | data
fn run(req: &[u8]) -> Value {
    let Ok(r) = serde_json::from_slice::<Value>(req) else { return json!({ "ok": false, "message": "BAD REQUEST" }) };
    let with_show = |f: &dyn Fn(&Value) -> Value| -> Value {
        if !r["show"].is_null() { f(&r["show"]) } else { SHOW.with(|s| f(&s.borrow())) }
    };
    match r["op"].as_str().unwrap_or("parse") {
        "set_show" => { SHOW.with(|s| *s.borrow_mut() = r["show"].clone()); json!({ "ok": true }) }
        "parse" => with_show(&|show| parse(r["line"].as_str().unwrap_or(""), &ctx_of(&r["ctx"]), show)),
        "check" => with_show(&|show| {
            let p = parse(r["line"].as_str().unwrap_or(""), &ctx_of(&r["ctx"]), show);
            let preview = crate::preview::preview_line(show, &p);
            let confirm = crate::preview::needs_second_enter(&p);
            json!({ "p": p, "preview": preview, "confirm": confirm })
        }),
        "normalize" => json!(crate::token::normalize_target_expression(r["text"].as_str().unwrap_or(""))),
        "page_choices" => json!(crate::pages::page_choices(&words(&r["words"]), r["ui"].as_str())),
        "find_topic" => crate::help::find_topic(r["word"].as_str().unwrap_or("")).cloned().unwrap_or(Value::Null),
        "catalog" => json!(crate::help::command_catalog()),
        "data" => {
            let d = crate::aliases::data();
            json!({ "topics": d["topics"], "short": d["short"], "keys": d["keys"], "pages": d["pages"], "groups": d["groups"], "alias": crate::aliases::alias() })
        }
        _ => json!({ "ok": false, "message": "BAD OP" }),
    }
}

/// # Safety
/// `ptr`/`len` must be a buffer from `qlx_alloc`. The reply must be released with `qlx_free(reply, 4 + length)`.
#[no_mangle]
pub unsafe extern "C" fn qlx_call(ptr: *const u8, len: usize) -> *mut u8 {
    let out = serde_json::to_vec(&run(std::slice::from_raw_parts(ptr, len))).unwrap_or_default();
    let mut buf = Vec::with_capacity(4 + out.len());
    buf.extend_from_slice(&(out.len() as u32).to_le_bytes());
    buf.extend_from_slice(&out);
    buf.shrink_to_fit();
    let p = buf.as_mut_ptr();
    std::mem::forget(buf);
    p
}
