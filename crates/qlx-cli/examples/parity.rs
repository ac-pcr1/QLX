//! `cargo run -p qlx-cli --example parity -- out.json [-v]`: the Rust parser against the Node results written by
//! `tools/cli-parity-gen.mjs`. Prints each line that differs and a count.
use qlx_cli::parse::{parse, Ctx};
use serde_json::Value;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let data: Value = serde_json::from_str(&std::fs::read_to_string(&args[0]).expect("read")).expect("json");
    let show = &data["show"];
    let (mut bad, mut n) = (0, 0);
    for c in data["cases"].as_array().unwrap() {
        n += 1;
        let cx = &c["ctx"];
        let ctx = Ctx {
            space: cx["space"].as_str().unwrap_or("").into(), mode: cx["mode"].as_str().unwrap_or("edit").into(),
            selection: cx["selection"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
            open: cx["open"].as_object().map(|o| (o["kind"].as_str().unwrap_or("").into(), o["id"].as_str().unwrap_or("").into())),
            ui: cx["ui"].as_str().map(String::from),
        };
        let line = c["line"].as_str().unwrap_or("");
        let got = parse(line, &ctx, show);
        if got != c["result"] {
            bad += 1;
            println!("DIFF  {line:?}  ctx={}", c["ctx"]);
            if args.iter().any(|a| a == "-v") { println!("  node: {}\n  rust: {}", c["result"], got); }
            else { diff("", &c["result"], &got); }
        }
    }
    println!("{n} cases, {bad} differ");
}

fn diff(p: &str, a: &Value, b: &Value) {
    match (a, b) {
        (Value::Object(x), Value::Object(y)) => {
            for (k, v) in x { match y.get(k) { Some(w) => diff(&format!("{p}/{k}"), v, w), None => println!("  only node {p}/{k} = {v}") } }
            for (k, v) in y { if !x.contains_key(k) { println!("  only rust {p}/{k} = {v}"); } }
        }
        (Value::Array(x), Value::Array(y)) if x.len() == y.len() => for (i, (v, w)) in x.iter().zip(y).enumerate() { diff(&format!("{p}[{i}]"), v, w); },
        _ => if a != b { println!("  {p}: node {a} rust {b}"); },
    }
}
