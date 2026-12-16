//! Kiosks: a locked-down playback page for one space (`/kiosk/<id>`), firing only what its list names. Keys sit with
//! the Setup PIN in `<show>.access.json` (never in the show, which is downloadable). Port of the kiosk parts of
//! `server.js` and `show.js`.
use serde_json::{json, Map, Value};

use super::engine::LookEngine;

pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 { msg.push(0); }
    msg.extend_from_slice(&((data.len() as u64) * 8).to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 { w[i] = u32::from_be_bytes([chunk[4 * i], chunk[4 * i + 1], chunk[4 * i + 2], chunk[4 * i + 3]]); }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let t1 = hh.wrapping_add(e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25)).wrapping_add((e & f) ^ (!e & g)).wrapping_add(K[i]).wrapping_add(w[i]);
            let t2 = (a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22)).wrapping_add((a & b) ^ (a & c) ^ (b & c));
            hh = g; g = f; f = e; e = d.wrapping_add(t1); d = c; c = b; b = a; a = t1.wrapping_add(t2);
        }
        let v = [a, b, c, d, e, f, g, hh];
        for i in 0..8 { h[i] = h[i].wrapping_add(v[i]); }
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

fn is_hex_colour(s: &str) -> bool { s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit()) }

fn style_of(k: &Value) -> Value {
    let st = k.get("style").filter(|s| s.is_object()).cloned().unwrap_or(json!({}));
    let mut o = Map::new();
    for f in ["title", "subtitle"] {
        if let Some(s) = st.get(f).and_then(|v| v.as_str()).filter(|s| s.chars().count() <= 120) { o.insert(f.into(), json!(s)); }
    }
    if let Some(l) = st.get("logo").and_then(|v| v.as_str()).filter(|l| !l.is_empty()) {
        let ok = ["png", "jpeg", "svg+xml", "webp"].iter().any(|t| l.strip_prefix(&format!("data:image/{t};base64,")).map_or(false, |r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')));
        if ok && l.len() <= 350_000 { o.insert("logo".into(), json!(l)); }
    }
    for f in ["accent", "bg"] { if let Some(c) = st.get(f).and_then(|v| v.as_str()).filter(|c| is_hex_colour(c)) { o.insert(f.into(), json!(c)); } }
    if let Some(t) = st.get("tile").and_then(|v| v.as_str()).filter(|t| ["S", "M", "L"].contains(t)) { o.insert("tile".into(), json!(t)); }
    if let Some(c) = st.get("columns").and_then(|v| v.as_i64()).filter(|c| (0..=8).contains(c)) { o.insert("columns".into(), json!(c)); }
    o.insert("headings".into(), json!(st.get("headings") != Some(&json!(false))));
    if let Some(l) = st.get("labels").and_then(|v| v.as_object()) {
        let m: Map<String, Value> = l.iter().filter(|(k, v)| ["look:", "overlay:", "fx:"].iter().any(|p| k.starts_with(p)) && v.as_str().map_or(false, |s| !s.trim().is_empty()))
            .map(|(k, v)| (k.clone(), json!(v.as_str().unwrap().chars().take(60).collect::<String>()))).collect();
        o.insert("labels".into(), Value::Object(m));
    }
    Value::Object(o)
}

/// The kiosk as the show loader reads it: `{ id, name, space, items: [{ kind, id }], release, style }`.
pub fn kiosk_of(doc: &Value, eng: &LookEngine, id: &str) -> Option<Value> {
    if id.starts_with('_') || id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') || id.starts_with(['_', '-']) { return None; }
    let k = doc.get("kiosks")?.get(id).filter(|k| k.is_object())?;
    let space = k.get("space")?.as_str()?;
    if !eng.show.spaces.contains_key(space) { return None; }
    let mut items = vec![];
    for it in k.get("items").and_then(|i| i.as_array()).into_iter().flatten() {
        let Some(kind) = ["look", "overlay", "fx"].into_iter().find(|x| it.get(x).map_or(false, |v| !v.is_null())) else { continue };
        let r = match &it[kind] { Value::String(s) => s.clone(), o => o.to_string() };
        let sp = match kind { "look" => eng.show.looks.get(&r).map(|o| &o.space), "overlay" => eng.show.overlays.get(&r).map(|o| &o.space), _ => eng.show.fx.get(&r).map(|o| &o.space) };
        if sp.map_or(false, |s| s == space) { items.push(json!({ "kind": kind, "id": r })); }
    }
    let name = k.get("name").and_then(|n| n.as_str()).filter(|n| !n.is_empty()).unwrap_or(id);
    Some(json!({ "id": id, "name": name, "space": space, "items": items, "release": crate::util::truthy(&k["release"]), "style": style_of(k) }))
}

/// What a kiosk page shows: its items with names and what is up, and whether the space is on air.
pub fn state(eng: &LookEngine, doc: &Value, kiosk_def: &Value) -> Value {
    let space = kiosk_def["space"].as_str().unwrap_or("");
    let st = eng.status(None).remove(space).unwrap_or(json!({}));
    let now = crate::util::now_ms();
    let sect = |kind: &str| match kind { "look" => "looks", "overlay" => "overlays", _ => "fx" };
    let rt = eng.runtime.spaces.get(space);
    let live = |rel: Option<f64>| rel.map_or(true, |r| r > now);
    let pick = |r: &Value| -> Value {
        let mut o = Map::new();
        o.insert("ms".into(), r["ms"].clone());
        o.insert("left".into(), r["left"].clone());
        if crate::util::truthy(&r["dir"]) { o.insert("dir".into(), r["dir"].clone()); }
        Value::Object(o)
    };
    let items: Vec<Value> = kiosk_def["items"].as_array().unwrap().iter().map(|it| {
        let (kind, id) = (it["kind"].as_str().unwrap(), it["id"].as_str().unwrap());
        let on = match kind {
            "look" => st["look"] == id,
            "overlay" => rt.map_or(false, |r| r.overlays.iter().any(|i| i.overlay == id && live(i.rel))),
            _ => rt.map_or(false, |r| r.fx.iter().any(|i| i.fx == id && live(i.rel))),
        };
        let run: Option<Value> = match kind {
            "look" => st.get("fade").filter(|f| f["look"] == id && f["via"] != "release").map(|f| pick(f)),
            "overlay" => st["overlays"].as_array().and_then(|a| a.iter().find(|o| o["overlay"] == id)).and_then(|o| o.get("run")).filter(|r| !r.is_null()).map(|r| pick(r)),
            _ => st["fx"].as_array().and_then(|a| a.iter().find(|o| o["fx"] == id)).and_then(|o| o.get("run")).filter(|r| !r.is_null()).map(|r| pick(r)),
        };
        let label = kiosk_def["style"]["labels"][format!("{kind}:{id}")].as_str().filter(|s| !s.is_empty());
        let name = label.map(String::from).or_else(|| doc[sect(kind)][id]["name"].as_str().filter(|s| !s.is_empty()).map(String::from)).unwrap_or_else(|| id.to_string());
        let mut o = json!({ "kind": kind, "id": id, "name": name, "on": on });
        if let Some(r) = run { o["run"] = r; }
        o
    }).collect();
    let mut o = json!({ "ok": true, "id": kiosk_def["id"], "name": kiosk_def["name"], "space": { "id": space, "name": eng.show.spaces.get(space).map(|s| s.name.as_str()).filter(|n| !n.is_empty()).unwrap_or(space) },
        "onAir": st["onAir"] == true, "release": kiosk_def["release"], "style": kiosk_def["style"] });
    if kiosk_def["release"] == true && st["fade"]["via"] == "release" { o["releaseRun"] = pick(&st["fade"]); }
    o["items"] = Value::Array(items);
    o
}

/// The command a kiosk tap runs, or the refusal.
pub fn fire_cmd(eng: &LookEngine, doc: &Value, kiosk_def: &Value, b: &Value) -> Result<Value, Value> {
    let space = kiosk_def["space"].as_str().unwrap_or("");
    let st = eng.status(None).remove(space).unwrap_or(json!({}));
    if st["onAir"] == true { return Err(json!({ "ok": false, "message": "ON AIR" })); }
    if crate::util::truthy(&b["release"]) {
        if kiosk_def["release"] != true { return Err(json!({ "ok": false, "message": "NOT ON THIS KIOSK" })); }
        return Ok(json!({ "op": "release", "space": space }));
    }
    let Some(it) = kiosk_def["items"].as_array().unwrap().iter().find(|x| x["kind"] == b["kind"] && x["id"] == b["id"]) else { return Err(json!({ "ok": false, "message": "NOT ON THIS KIOSK" })) };
    let live = state(eng, doc, kiosk_def)["items"].as_array().unwrap().iter().find(|x| x["kind"] == it["kind"] && x["id"] == it["id"]).map_or(false, |x| x["on"] == true);
    Ok(match it["kind"].as_str().unwrap() {
        "look" => json!({ "op": "fire", "space": space, "look": it["id"] }),
        "overlay" => json!({ "op": "overlay", "space": space, "overlay": it["id"], "on": !live }),
        _ => json!({ "op": "fx", "space": space, "fx": it["id"], "on": !live }),
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn sha256_known_answers() {
        assert_eq!(super::sha256_hex(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(super::sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(super::sha256_hex(&[b'a'; 200]), super::sha256_hex(&[b'a'; 200]));
    }
}
