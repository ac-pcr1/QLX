//! The browser entry points: plain C ABI, no wasm-bindgen. The page copies a JSON request into memory from `qlx_alloc`,
//! calls `qlx_parse` and reads the JSON reply back from the returned pointer (first 4 bytes: little-endian length).
//!
//! Request: `{ "line": "...", "ctx": { "space", "mode", "selection": [], "open": ["kind","id"] | null, "ui" }, "show": {compiled show} }`.

use crate::parse::{parse, Ctx};
use serde_json::{json, Value};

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

fn run(req: &[u8]) -> Value {
    let Ok(r) = serde_json::from_slice::<Value>(req) else { return json!({ "ok": false, "message": "BAD REQUEST" }) };
    let c = &r["ctx"];
    let ctx = Ctx {
        space: c["space"].as_str().unwrap_or("").to_string(),
        mode: c["mode"].as_str().unwrap_or("run").to_string(),
        selection: c["selection"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
        open: c["open"].as_array().and_then(|a| Some((a.first()?.as_str()?.to_string(), a.get(1)?.as_str()?.to_string()))),
        ui: c["ui"].as_str().map(String::from),
    };
    parse(r["line"].as_str().unwrap_or(""), &ctx, &r["show"])
}

/// # Safety
/// `ptr`/`len` must be a buffer from `qlx_alloc`. The reply must be released with `qlx_free(reply, 4 + length)`.
#[no_mangle]
pub unsafe extern "C" fn qlx_parse(ptr: *const u8, len: usize) -> *mut u8 {
    let out = serde_json::to_vec(&run(std::slice::from_raw_parts(ptr, len))).unwrap_or_default();
    let mut buf = Vec::with_capacity(4 + out.len());
    buf.extend_from_slice(&(out.len() as u32).to_le_bytes());
    buf.extend_from_slice(&out);
    buf.shrink_to_fit();
    let p = buf.as_mut_ptr();
    std::mem::forget(buf);
    p
}
