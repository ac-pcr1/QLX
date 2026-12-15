//! LABS: talent people from an Eos ASCII export. Not part of QLX IMPORT (the general importer stays as it is).
//!
//! Some Eos shows keep one cue list per person on air. The cue is a whole-rig snapshot, and only a few channels
//! differ from person to person (key, back and boost levels). Q-LX keeps a person as signed trims in points per
//! role (key, fill, back, side) against whatever look is running, so the import measures each person against a
//! baseline and averages the difference over the Eos groups chosen for each role:
//!
//! * baseline: the per-channel median of the picked people (default), or one named cue (`LIST/CUE`);
//! * trim: mean of (person level - baseline level) in points over the role's channels, rounded to whole points;
//! * captured: how much of the person's total difference sits inside the role groups, so the user can see what
//!   four roles leave out (chair boosts, traffic, sets).
//!
//! Nothing here writes the show: the panel applies the ticked people with the ordinary `config talent` command.

use indexmap::IndexMap;
use serde_json::{json, Value};

use super::eos_ascii::{js_order, parse_show, Cue, EosShow, List};
use super::import::{latin1, slug};
use super::talent::ROLES;

/// A list whose label has a word starting with one of these is a base look or playback list, not a person.
const LOOK_PREFIXES: [&str; 16] = [
    "base", "look", "news", "morning", "mid", "afternoon", "evening", "night", "weekend", "standing", "fill", "relight", "chroma", "only",
    "series", "practical",
];
/// Short words that must match whole (SET, but not SETH).
const LOOK_WORDS: [&str; 2] = ["set", "pm"];
/// A person's cue is a whole-rig snapshot. A partial look (a few dozen channels) is not.
const MIN_LEVELS: usize = 300;
const MAX_CUES: usize = 4;

fn looks_like_look(label: &str) -> bool {
    let l = label.to_lowercase();
    l.split(|c: char| !c.is_alphanumeric()).any(|w| LOOK_WORDS.contains(&w) || LOOK_PREFIXES.iter().any(|p| w.starts_with(p)))
}

fn points(v: f64) -> f64 { v / 2.55 }

fn median(mut v: Vec<f64>) -> f64 {
    if v.is_empty() { return 0.0; }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let m = v.len() / 2;
    if v.len() % 2 == 1 { v[m] } else { (v[m - 1] + v[m]) / 2.0 }
}

fn chan_key(x: f64) -> String { qlx_cli::util::js_num(x) }

fn strs(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(|x| x.as_str().map(String::from).or_else(|| x.as_f64().map(chan_key))).collect()
}

/// Default Eos group per role from the group's label: "AD Keys" is key, "AD Backlights" is back, boosts are fill.
fn guess_role_groups(show: &EosShow) -> [Vec<String>; 4] {
    let mut out: [Vec<String>; 4] = Default::default();
    for (id, g) in js_order(&show.groups) {
        if g.chans.is_empty() { continue; }
        let l = g.label.to_lowercase();
        let r = if l.contains("key") { 0 } else if l.contains("fill") || l.contains("boost") { 1 } else if l.contains("back") { 2 } else if l.contains("side") { 3 } else { continue };
        out[r].push(id.clone());
    }
    out
}

/// TALENT, NAME ONLY, PARTIAL, LOOK or EMPTY: see docs/LABS-EOS-TALENT.md. The general importer hides all but LOOK and PARTIAL.
pub fn list_kind(l: &List) -> &'static str {
    let labelled = l.cues.iter().filter(|c| !c.label.is_empty()).count();
    let first = l.cues.first();
    let levels = first.map_or(0, |c| c.levels.len());
    if l.cues.is_empty() || labelled == 0 { "empty" }
    else if looks_like_look(&l.label) || looks_like_look(first.map_or("", |c| c.label.as_str())) || l.cues.len() > MAX_CUES { "look" }
    else if levels >= MIN_LEVELS { "talent" }
    else if levels == 0 { "name only" }
    else { "partial" }
}

struct Person<'a> { list: &'a str, cue: &'a Cue, name: String, kind: &'static str }

fn person_name(list_label: &str, c: &Cue) -> String {
    let l = c.label.trim();
    if !l.is_empty() { l.to_string() } else { format!("{} {}", list_label.trim(), c.num).trim().to_string() }
}

/// Read the export and measure every labelled cue of every list. `options`: `lists` (ids to treat as people, default
/// the lists that look like one), `baseline` ("median" or "LIST/CUE"), `roles` ({key: [eos group ids], ...}).
/// `current` is the open show, only to flag people already in its talent library.
pub fn analyze(buf: &[u8], options: &Value, current: &Value) -> Result<Value, String> {
    let eos = parse_show(&latin1(buf));
    if eos.lists.is_empty() { return Err("no cue lists in that file".into()); }

    // ---- classify lists
    let mut lists_out: Vec<Value> = vec![];
    let mut default_pick: Vec<String> = vec![];
    let mut people: Vec<Person> = vec![];
    let mut baselines: Vec<Value> = vec![];
    for (_, l) in js_order(&eos.lists) {
        let labelled = l.cues.iter().filter(|c| !c.label.is_empty()).count();
        let first = l.cues.first();
        let levels = first.map_or(0, |c| c.levels.len());
        let kind = list_kind(l);
        if kind == "talent" { default_pick.push(l.id.clone()); }
        if kind == "look" {
            if let Some(c) = l.cues.iter().find(|c| !c.label.is_empty() && c.levels.len() >= MIN_LEVELS) { baselines.push(json!({ "key": format!("{}/{}", l.id, c.num), "label": format!("{} ({})", c.label, l.id) })); }
        }
        lists_out.push(json!({ "id": l.id, "label": l.label, "cues": l.cues.len(), "labelled": labelled, "levels": levels, "kind": kind }));
        if kind != "empty" {
            for c in &l.cues {
                if c.label.is_empty() { continue; } // like the general importer: only labelled cues
                people.push(Person { list: &l.id, cue: c, name: person_name(&l.label, c), kind });
            }
        }
    }
    let pick: Vec<String> = if options["lists"].is_array() { strs(&options["lists"]) } else { default_pick.clone() };

    // ---- roles
    let guessed = guess_role_groups(&eos);
    let mut role_groups: [Vec<String>; 4] = Default::default();
    for (i, r) in ROLES.iter().enumerate() {
        role_groups[i] = if options["roles"].is_object() { strs(&options["roles"][*r]) } else { guessed[i].clone() };
        role_groups[i].retain(|g| eos.groups.contains_key(g));
    }
    let role_chans: Vec<Vec<String>> = role_groups.iter().map(|gs| {
        let mut v: Vec<String> = vec![];
        for g in gs { for c in &eos.groups[g].chans { let k = chan_key(*c); if !v.contains(&k) { v.push(k); } } }
        v
    }).collect();

    // ---- baseline
    let in_pick = |p: &Person| pick.iter().any(|x| x == p.list);
    let sample: Vec<&Person> = people.iter().filter(|p| in_pick(p) && !p.cue.levels.is_empty()).collect();
    let want_cue = options["baseline"].as_str().filter(|s| *s != "median" && !s.is_empty());
    let mut base: IndexMap<String, f64> = IndexMap::new();
    let base_note;
    if let Some(key) = want_cue {
        let Some((l, c)) = key.split_once('/') else { return Err(format!("baseline {key}: use LIST/CUE")) };
        let cue = eos.lists.get(l).and_then(|x| x.cues.iter().find(|c0| c0.num == c)).ok_or_else(|| format!("baseline {key}: no such cue"))?;
        for (k, v) in &cue.levels { base.insert(k.clone(), *v); }
        base_note = format!("CUE {key}");
    } else {
        let mut chans: Vec<&String> = vec![];
        for p in &sample { for k in p.cue.levels.keys() { if !chans.contains(&k) { chans.push(k); } } }
        for k in chans { base.insert(k.clone(), median(sample.iter().map(|p| p.cue.levels.get(k).copied().unwrap_or(0.0)).collect())); }
        base_note = format!("MEDIAN OF {} PICKED", sample.len());
    }
    // Role channels counted: those that carry a level in the baseline or in any picked cue.
    let live = |k: &String| base.contains_key(k) || sample.iter().any(|p| p.cue.levels.contains_key(k));

    // ---- measure
    let existing = current["talent"].as_object();
    let mut taken: Vec<String> = vec![];
    let mut out_people: Vec<Value> = vec![];
    for p in &people {
        let mut id = slug(&p.name);
        if taken.contains(&id) { id = format!("{id}_{}_{}", slug(p.list), slug(&p.cue.num)); }
        taken.push(id.clone());
        let lv = &p.cue.levels;
        let mut trims = serde_json::Map::new();
        for (i, r) in ROLES.iter().enumerate() {
            if role_groups[i].is_empty() { continue; }
            let cs: Vec<&String> = role_chans[i].iter().filter(|k| live(k)).collect();
            if cs.is_empty() { continue; }
            let sum: f64 = cs.iter().map(|k| points(lv.get(*k).copied().unwrap_or(0.0) - base.get(*k).copied().unwrap_or(0.0))).sum();
            let t = (sum / cs.len() as f64).round().clamp(-100.0, 100.0) as i64;
            trims.insert(r.to_string(), json!(t));
        }
        // How much of the whole difference the four roles explain.
        let all: Vec<&String> = base.keys().chain(lv.keys().filter(|k| !base.contains_key(*k))).collect();
        let total: f64 = all.iter().map(|k| (lv.get(*k).copied().unwrap_or(0.0) - base.get(*k).copied().unwrap_or(0.0)).abs()).sum();
        let inside: f64 = all.iter().filter(|k| role_chans.iter().any(|rc| rc.contains(k)))
            .map(|k| (lv.get(*k).copied().unwrap_or(0.0) - base.get(*k).copied().unwrap_or(0.0)).abs()).sum();
        let captured = if total > 0.0 && !lv.is_empty() { json!((inside / total * 100.0).round()) } else { Value::Null };
        let same = existing.and_then(|m| m.get(&id)).map(|e| e["trims"].clone());
        out_people.push(json!({
            "id": id, "name": p.name, "list": p.list, "cue": p.cue.num, "kind": p.kind, "levels": lv.len(),
            "trims": trims, "captured": captured, "inPick": in_pick(p),
            "exists": same.is_some(), "was": same.unwrap_or(Value::Null),
        }));
    }

    let groups: Vec<Value> = js_order(&eos.groups).into_iter().filter(|(_, g)| !g.chans.is_empty())
        .map(|(id, g)| json!({ "id": id, "label": g.label, "channels": g.chans.len() })).collect();
    let roles: serde_json::Map<String, Value> = ROLES.iter().enumerate().map(|(i, r)| (r.to_string(), json!(role_groups[i]))).collect();
    Ok(json!({
        "ok": true, "title": eos.title, "lists": lists_out, "people": out_people, "groups": groups, "roles": roles,
        "picked": pick, "baseline": base_note, "baselines": baselines, "baselineChannels": base.len(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tiny export: three people on a rig of ten channels, a base look, an empty list and a name-only list.
    fn show() -> String {
        let mut t = String::from("$$Title T\r\n");
        t += "$Group 1\r\n   Text Anchor Keys\r\n   $$ChanList 1 2\r\n";
        t += "$Group 2\r\n   Text Anchor Backlights\r\n   $$ChanList 3 4\r\n";
        let chans = |v: [u32; 4]| format!("   Chan  1@{} 2@{} 3@{} 4@{}\r\n", v[0], v[1], v[2], v[3]);
        let cue = |list: u32, label: &str, v: [u32; 4]| format!("$CueList {list}\r\n   Text {label}\r\nCue 1 {list}\r\n   Text {label}\r\n{}", chans(v));
        t += &cue(11, "Ann", [60, 60, 30, 30]);
        t += &cue(12, "Bob", [50, 50, 40, 40]);
        t += &cue(13, "Cy", [40, 40, 50, 50]);
        t += "$CueList 14\r\n   Text Empty One\r\nCue 1 14\r\n   Text Empty One\r\n";
        t += "$CueList 15\r\n";
        t += &cue(16, "Morning Base", [10, 10, 10, 10]);
        t
    }

    #[test]
    fn trims_are_measured_against_the_median_of_the_picked_people() {
        let mut opts = json!({ "lists": ["11", "12", "13"], "roles": { "key": ["1"], "back": ["2"] } });
        let r = analyze(show().as_bytes(), &opts, &json!({})).unwrap();
        let p = |n: &str| r["people"].as_array().unwrap().iter().find(|x| x["name"] == n).unwrap().clone();
        // median key 50, median back 40: Ann key +10 back -10, Bob 0 0, Cy -10 +10
        assert_eq!(p("Ann")["trims"], json!({ "key": 10, "back": -10 }));
        assert_eq!(p("Bob")["trims"], json!({ "key": 0, "back": 0 }));
        assert_eq!(p("Cy")["trims"], json!({ "key": -10, "back": 10 }));
        assert_eq!(p("Ann")["captured"], json!(100.0));
        // an explicit baseline cue
        opts["baseline"] = json!("12/1");
        let r = analyze(show().as_bytes(), &opts, &json!({})).unwrap();
        assert_eq!(r["people"][0]["trims"]["key"], json!(10));
    }

    #[test]
    fn lists_are_classified_and_only_people_are_picked_by_default() {
        let r = analyze(show().as_bytes(), &json!({}), &json!({})).unwrap();
        let kind = |id: &str| r["lists"].as_array().unwrap().iter().find(|l| l["id"] == id).unwrap()["kind"].clone();
        assert_eq!(kind("16"), json!("look"));
        assert_eq!(kind("14"), json!("name only"));
        assert_eq!(kind("15"), json!("empty"));
        // fewer than MIN_LEVELS channels: a partial look, not a person, so nothing is picked and the roles guess from labels
        assert_eq!(kind("11"), json!("partial"));
        assert_eq!(r["roles"]["key"], json!(["1"]));
        assert_eq!(r["roles"]["back"], json!(["2"]));
    }

    #[test]
    fn an_existing_person_is_flagged_with_the_trims_they_had() {
        let cur = json!({ "talent": { "ann": { "name": "Ann", "trims": { "key": -5 } } } });
        let r = analyze(show().as_bytes(), &json!({ "lists": ["11"] }), &cur).unwrap();
        let ann = r["people"].as_array().unwrap().iter().find(|x| x["id"] == "ann").unwrap();
        assert_eq!(ann["exists"], json!(true));
        assert_eq!(ann["was"], json!({ "key": -5 }));
    }

    /// Run by hand against a real export: `QLX_EOS_ASC=/path/show.asc cargo test -p studio-lx eos_talent_real -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn eos_talent_real_file() {
        let path = std::env::var("QLX_EOS_ASC").expect("QLX_EOS_ASC");
        let r = analyze(&std::fs::read(path).unwrap(), &json!({}), &json!({})).unwrap();
        println!("{}", serde_json::to_string_pretty(&r).unwrap());
    }
}
