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
