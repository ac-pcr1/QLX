//! Selection targets (port of `src/look/targets.js`): `group:<id>`, `fix:<id>`, `range:<a>-<b>`, `addr:<u>/<a>`,
//! with a leading `-` to remove.
use crate::util::is_int;
use serde_json::Value;

#[derive(Clone, Debug)]
pub struct Target { pub neg: bool, pub typ: String, pub r: String, pub a: f64, pub b: f64, pub u: f64, pub addr: f64 }

pub fn parse_target(s: &str) -> Option<Target> {
    let (neg, rest) = match s.strip_prefix('-') { Some(r) => (true, r), None => (false, s) };
    let (typ, r) = rest.split_once(':')?;
    if typ.is_empty() || !typ.bytes().all(|c| c.is_ascii_lowercase()) || r.is_empty() { return None; }
    if !["group", "fix", "range", "addr"].contains(&typ) { return None; }
    let mut t = Target { neg, typ: typ.into(), r: r.into(), a: 0.0, b: 0.0, u: 0.0, addr: 0.0 };
    if typ == "range" {
        let (a, b) = crate::util::range(r)?;
        let (a, b) = (a.parse::<f64>().ok()?, b.parse::<f64>().ok()?);
        t.a = a.min(b); t.b = a.max(b);
    }
    if typ == "addr" {
        let (u, a) = crate::util::addr(r)?;
        t.u = u.parse().ok()?; t.addr = a.parse().ok()?;
    }
    Some(t)
}

/// `/^(?:0|[1-9]\d*)$/` and a safe integer.
pub fn channel_id_number(id: &str) -> Option<f64> {
    if !is_int(id) || (id.len() > 1 && id.starts_with('0')) { return None; }
    let n: f64 = id.parse().ok()?;
    if n <= 9_007_199_254_740_991.0 { Some(n) } else { None }
}
fn fix_word(id: &str) -> String { if channel_id_number(id).is_none() { format!("FIX {id}") } else { format!("CH {id}") } }

pub fn target_text(show: &Value, s: &str) -> String {
    let Some(t) = parse_target(s) else { return s.to_string() };
    match t.typ.as_str() {
        "group" => { let n = &show["groups"][&t.r]["number"]; format!("GROUP {}", if n.is_null() { t.r.clone() } else { crate::util::js_str(n) }) }
        "fix" => fix_word(&t.r),
        "range" => format!("CH {} THRU {}", crate::util::js_num(t.a), crate::util::js_num(t.b)),
        _ => format!("{}/{}", crate::util::js_num(t.u), crate::util::js_num(t.addr)),
    }
}

/// The fixtures a list of targets means, in order, and the errors (NO CH 999, CH 5 NOT IN MAIN).
pub fn expand_targets(show: &Value, space: Option<&str>, targets: &[String]) -> (Vec<String>, Vec<String>) {
    let mut errors = vec![];
    let mut out: Vec<String> = vec![];
    let in_space = |f: &str| space.map_or(true, |s| s == "all" || show["fixtures"][f]["space"].as_str() == Some(s));
    let space_name = space.unwrap_or("").to_uppercase();
    for s in targets {
        let Some(t) = parse_target(s) else { errors.push(format!("BAD TARGET {s}")); continue };
        let word = target_text(show, s.strip_prefix('-').unwrap_or(s));
        let fx: Vec<String>;
        match t.typ.as_str() {
            "group" => {
                let g = &show["groups"][&t.r];
                if g.is_null() { errors.push(format!("NO {word}")); continue; }
                fx = g["members"].as_array().map(|m| m.iter().filter_map(|x| x.as_str()).filter(|f| in_space(f)).map(String::from).collect()).unwrap_or_default();
                if fx.is_empty() { errors.push(format!("{word} NOT IN {space_name}")); continue; }
            }
            "fix" => {
                if show["fixtures"].get(&t.r).is_none() { errors.push(format!("NO {word}")); continue; }
                if !in_space(&t.r) { errors.push(format!("{word} NOT IN {space_name}")); continue; }
                fx = vec![t.r.clone()];
            }
            "range" => {
                let mut v: Vec<(f64, String)> = show["fixtures"].as_object().map(|o| o.keys().filter(|id| is_int(id)).filter_map(|id| { let n: f64 = id.parse().ok()?; if n >= t.a && n <= t.b && in_space(id) { Some((n, id.clone())) } else { None } }).collect()).unwrap_or_default();
                v.sort_by(|x, y| x.0.partial_cmp(&y.0).unwrap());
                fx = v.into_iter().map(|x| x.1).collect();
                if fx.is_empty() { errors.push(format!("NO {word}")); continue; }
            }
            _ => {
                let at = |u: &Value, a: &Value, f: &Value| u.as_f64() == Some(t.u) && a.as_f64().map_or(false, |a| t.addr >= a && t.addr < a + f["mode"]["footprint"].as_f64().unwrap_or(0.0));
                let hit = show["fixtures"].as_object().and_then(|o| o.values().find(|f| at(&f["universe"], &f["address"], f) || f["also"].as_array().map_or(false, |al| al.iter().any(|x| at(&x["universe"], &x["address"], f)))));
                let Some(f) = hit else { errors.push(format!("NO FIXTURE AT {}/{}", crate::util::js_num(t.u), crate::util::js_num(t.addr))); continue };
                let id = f["id"].as_str().unwrap_or("").to_string();
                if !in_space(&id) { errors.push(format!("{}/{} NOT IN {space_name}", crate::util::js_num(t.u), crate::util::js_num(t.addr))); continue; }
                fx = vec![id];
            }
        }
        if t.neg { out.retain(|f| !fx.contains(f)); } else { for f in fx { if !out.contains(&f) { out.push(f); } } }
    }
    (out, errors)
}

/// Compact only ascending, truly contiguous channel ids in a single space into ranges (`compactFixtureTargets`).
pub fn compact_fixture_targets(show: &Value, ids: &[String]) -> Vec<String> {
    let aliases: Vec<f64> = show["fixtures"].as_object().map(|o| o.keys().filter(|id| !id.is_empty() && id.bytes().all(|c| c.is_ascii_digit()) && channel_id_number(id).is_none()).filter_map(|id| id.parse().ok()).collect()).unwrap_or_default();
    let mut targets = vec![];
    let mut start = 0;
    while start < ids.len() {
        let id = &ids[start];
        let first = channel_id_number(id);
        let space = show["fixtures"][id.as_str()]["space"].as_str();
        let mut end = start + 1;
        if let (Some(first), Some(space)) = (first, space) {
            if !aliases.contains(&first) {
                while end < ids.len() {
                    let next = channel_id_number(&ids[end]);
                    if next != Some(first + (end - start) as f64) || aliases.contains(&next.unwrap()) || show["fixtures"][ids[end].as_str()]["space"].as_str() != Some(space) { break; }
                    end += 1;
                }
            }
        }
        targets.push(if end > start + 1 { format!("range:{id}-{}", ids[end - 1]) } else { format!("fix:{id}") });
        start = end;
    }
    targets
}
