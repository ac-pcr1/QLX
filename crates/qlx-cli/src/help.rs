//! HELP (port of `src/look/cli/help.js`; the topic text is data in `data/cli.json`).
use crate::aliases::data;
use serde_json::Value;

fn norm(s: &str) -> String { s.trim().to_uppercase() }

pub fn find_topic(word: &str) -> Option<&'static Value> {
    let w = norm(word);
    if w.is_empty() { return None; }
    let topics = data()["topics"].as_array().unwrap();
    topics.iter().find(|t| t["id"].as_str().unwrap_or("").to_uppercase() == w)
        .or_else(|| topics.iter().find(|t| t["words"].as_array().map_or(false, |a| a.iter().any(|x| x.as_str() == Some(&w)))))
        .or_else(|| topics.iter().find(|t| t["title"].as_str().unwrap_or("").to_uppercase().split(|c: char| !c.is_ascii_uppercase()).any(|p| p == w)))
}

pub fn topic_text(t: &Value) -> String {
    let mut lines = vec![t["title"].as_str().unwrap_or("").to_uppercase()];
    lines.extend(t["syntax"].as_array().unwrap().iter().map(|s| format!("  {}", s.as_str().unwrap_or(""))));
    lines.push("Examples:".into());
    for e in t["examples"].as_array().unwrap() {
        let l = e[0].as_str().unwrap_or("");
        let pad = 34usize.saturating_sub(l.encode_utf16().count());
        lines.push(format!("  {l}{} {}", " ".repeat(pad), e[1].as_str().unwrap_or("")));
    }
    if let Some(n) = t["notes"].as_str().filter(|n| !n.is_empty()) { lines.push(n.to_string()); }
    lines.join("\n")
}

pub fn help_index() -> String {
    let topics = data()["topics"].as_array().unwrap().iter().map(|t| t["id"].as_str().unwrap_or("").to_uppercase()).collect::<Vec<_>>().join(" ");
    let keys = data()["keys"].as_array().unwrap().iter().map(|k| format!("{} = {}", k[0].as_str().unwrap_or(""), k[1].as_str().unwrap_or(""))).collect::<Vec<_>>().join("; ");
    format!("HELP <topic>: {topics}\nKeys: {keys}")
}

/// HELP with no word gives the index; HELP <word> the topic, or None when nothing matches.
pub fn help_for(word: &str) -> Option<String> {
    if norm(word).is_empty() { return Some(help_index()); }
    find_topic(word).map(topic_text)
}

fn esc(s: &str) -> String {
    let mut o = String::new();
    for c in s.chars() { match c { '&' => o.push_str("&amp;"), '<' => o.push_str("&lt;"), '>' => o.push_str("&gt;"), '"' => o.push_str("&quot;"), c => o.push(c) } }
    o
}
fn csv_cell(s: &str) -> String { if s.contains(['"', ',', '\n']) { format!("\"{}\"", s.replace('"', "\"\"")) } else { s.to_string() } }
fn st(v: &Value) -> &str { v.as_str().unwrap_or("") }

/// Flat spreadsheet rows: one per syntax line, short form and key (used by F1, /help and /help.csv).
pub fn command_catalog() -> Vec<Value> {
    let mut rows = vec![];
    for t in data()["topics"].as_array().unwrap() {
        let ex0 = t["examples"].get(0);
        let example = ex0.map_or("", |e| st(&e[0]));
        let meaning = ex0.map_or_else(|| st(&t["notes"]), |e| st(&e[1]));
        for syn in t["syntax"].as_array().unwrap() {
            rows.push(serde_json::json!({ "kind": "command", "topic": t["title"], "id": t["id"], "command": syn, "example": example, "meaning": meaning }));
        }
    }
    for r in data()["short"].as_array().unwrap() {
        rows.push(serde_json::json!({ "kind": "short", "topic": "Short forms", "id": "short", "command": r[0], "example": r[1], "meaning": format!("short for {}", st(&r[1])) }));
    }
    for r in data()["keys"].as_array().unwrap() {
        rows.push(serde_json::json!({ "kind": "key", "topic": "Keys", "id": "keys", "command": r[0], "example": "", "meaning": r[1] }));
    }
    rows
}

pub fn catalog_csv() -> String {
    let mut lines = vec!["kind,topic,command,example,meaning".to_string()];
    for r in command_catalog() {
        lines.push(["kind", "topic", "command", "example", "meaning"].iter().map(|k| csv_cell(st(&r[*k]))).collect::<Vec<_>>().join(","));
    }
    format!("{}\n", lines.join("\n"))
}

/// The printable cheat sheet (`GET /help`).
pub fn cheat_sheet_html(title: &str) -> String {
    let rows: String = command_catalog().iter().filter(|r| r["kind"] == "command").map(|r| format!("<tr><td><code>{}</code></td><td>{}</td><td><code>{}</code></td><td>{}</td></tr>", esc(st(&r["command"])), esc(st(&r["topic"])), esc(st(&r["example"])), esc(st(&r["meaning"])))).collect();
    let table = format!("<table class=\"sheet\"><thead><tr><th>Command</th><th>Topic</th><th>Example</th><th>Meaning</th></tr></thead><tbody>{rows}</tbody></table>");
    let topics: Vec<String> = data()["topics"].as_array().unwrap().iter().map(|t| {
        let syn = t["syntax"].as_array().unwrap().iter().map(|s| esc(st(s))).collect::<Vec<_>>().join("\n");
        let ex: String = t["examples"].as_array().unwrap().iter().map(|e| format!("<tr><td><code>{}</code></td><td>{}</td></tr>", esc(st(&e[0])), esc(st(&e[1])))).collect();
        let notes = t["notes"].as_str().filter(|n| !n.is_empty()).map(|n| format!("<p>{}</p>", esc(n))).unwrap_or_default();
        format!("<section><h2>{}</h2><pre>{syn}</pre><table>{ex}</table>{notes}</section>", esc(st(&t["title"])))
    }).collect();
    let short: String = data()["short"].as_array().unwrap().iter().map(|r| format!("<tr><td><code>{}</code></td><td>{}</td></tr>", esc(st(&r[0])), esc(st(&r[1])))).collect();
    let keys: String = data()["keys"].as_array().unwrap().iter().map(|r| format!("<tr><td><b>{}</b></td><td>{}</td></tr>", esc(st(&r[0])), esc(st(&r[1])))).collect();
    format!("<!doctype html><html><head><meta charset=\"utf-8\"><title>{t}</title><style>\nbody{{font:12px/1.35 system-ui,sans-serif;margin:16px;color:#000;background:#fff}}h1{{font-size:18px;margin:0 0 8px}}p.lead{{margin:0 0 10px;color:#333}}\n.sheet{{width:100%;border-collapse:collapse;margin:0 0 16px;font-size:11px}}.sheet th,.sheet td{{border:1px solid #bbb;padding:3px 6px;text-align:left;vertical-align:top}}.sheet th{{background:#eee}}\nmain{{columns:2;column-gap:24px}}section{{break-inside:avoid;margin:0 0 12px}}h2{{font-size:13px;margin:0 0 4px;border-bottom:1px solid #000}}\npre{{margin:0 0 4px;font:11px/1.3 ui-monospace,monospace}}table{{border-collapse:collapse}}td{{padding:1px 8px 1px 0;vertical-align:top}}code{{font:11px ui-monospace,monospace;white-space:nowrap}}\np{{margin:2px 0;color:#333}}@media print{{body{{margin:0}}.sheet{{font-size:10px}}}}</style></head><body><h1>{t}</h1>\n<p class=\"lead\">All commands (spreadsheet). Detail by topic below. CSV: <a href=\"/help.csv\">/help.csv</a></p>\n{table}\n<main>\n{topics}\n<section><h2>Short forms</h2><table>{short}</table></section>\n<section><h2>Keys</h2><table>{keys}</table></section>\n</main></body></html>", t = esc(title), topics = topics.join("\n"))
}
