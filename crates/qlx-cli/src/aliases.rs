//! The short forms (`data/cli.json`, from `src/look/cli/aliases.js`): the parser, HELP and the cheat sheet read them.
use serde_json::Value;
use std::collections::HashMap;
use std::sync::OnceLock;

pub fn data() -> &'static Value {
    static D: OnceLock<Value> = OnceLock::new();
    D.get_or_init(|| serde_json::from_str(include_str!("../data/cli.json")).expect("cli.json"))
}

/// What a keypad letter becomes inside a glued string.
#[derive(Clone, Debug)]
pub enum Keypad { Words(Vec<String>), Word(String), Keep }

pub fn alias() -> &'static HashMap<String, String> {
    static A: OnceLock<HashMap<String, String>> = OnceLock::new();
    A.get_or_init(|| {
        let mut m = HashMap::new();
        for s in data()["shortForms"].as_array().unwrap() {
            let (short, word) = (s["short"].as_str().unwrap(), &s["word"]);
            if let Some(w) = word.as_str() {
                if w != short && s["gluedOnly"] != true { m.insert(short.to_string(), w.to_string()); }
            }
        }
        m
    })
}

pub fn keypad() -> &'static HashMap<String, Keypad> {
    static K: OnceLock<HashMap<String, Keypad>> = OnceLock::new();
    K.get_or_init(|| {
        let mut m = HashMap::new();
        for s in data()["shortForms"].as_array().unwrap() {
            let short = s["short"].as_str().unwrap();
            if s["glue"] != true || short == "@" { continue; }
            let v = if let Some(a) = s["word"].as_array() { Keypad::Words(a.iter().map(|x| x.as_str().unwrap().to_string()).collect()) }
                else if short == "A" || short == "T" { Keypad::Keep } else { Keypad::Word(s["word"].as_str().unwrap().to_string()) };
            m.insert(short.to_string(), v);
        }
        m
    })
}
