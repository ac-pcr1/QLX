//! The command line against the Node parser's answers (qlx-dev `src/look/cli/*.js`), on the sample show:
//! `qlx-cli/tests/corpus/lines.jsonl` (17,000 lines: parse result, DOES preview, second-Enter flag, plus
//! natural-language target expressions and page chips; made by `tools/cli-corpus-gen.mjs`) and the golden corpus.
//! `tools/wasm-browser-test.mjs` holds the WebAssembly build to the same file in a real browser.

use qlx_cli::parse::{parse, Ctx};
use qlx_cli::print::{print_command, PCtx};
use serde_json::Value;

use super::cli_view::parse_view;
use super::engine::LookEngine;
use super::show::load_show_file;

fn root() -> std::path::PathBuf { std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..") }

fn sample_view() -> Value {
    let loaded = load_show_file(root().join("test/fixtures/sample-show.qlx.json")).expect("read sample show");
    parse_view(&LookEngine::new(loaded.show), &loaded.doc)
}

fn ctx_of(c: &Value) -> Ctx {
    Ctx {
        space: c["space"].as_str().unwrap_or("").into(),
        mode: c["mode"].as_str().unwrap_or("edit").into(),
        selection: c["selection"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
        open: c["open"].as_object().map(|o| (o["kind"].as_str().unwrap_or("").into(), o["id"].as_str().unwrap_or("").into())),
        ui: c["ui"].as_str().map(String::from),
    }
}

fn corpus() -> Vec<Value> {
    let text = std::fs::read_to_string(root().join("crates/qlx-cli/tests/corpus/lines.jsonl")).expect("lines.jsonl");
    text.lines().filter(|l| !l.is_empty()).map(|l| serde_json::from_str(l).expect("json line")).collect()
}

#[test]
fn rust_parser_matches_node_on_the_corpus() {
    let show = sample_view();
    let (mut n, mut bad) = (0, vec![]);
    for c in corpus() {
        match c["k"].as_str() {
            Some("norm") => { n += 1; if qlx_cli::token::normalize_target_expression(c["t"].as_str().unwrap()) != c["r"].as_str().unwrap() { bad.push(format!("normalize {:?}", c["t"])); } }
            Some("choices") => {
                n += 1;
                let w: Vec<String> = c["w"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
                if Value::Array(qlx_cli::pages::page_choices(&w, c["ui"].as_str())) != c["r"] { bad.push(format!("choices {:?} ui {}", w, c["ui"])); }
            }
            _ => {
                n += 1;
                let (line, cx) = (c["l"].as_str().unwrap(), &c["c"]);
                let got = parse(line, &ctx_of(cx), &show);
                let pv = qlx_cli::preview::preview_line(&show, &got);
                let se = qlx_cli::preview::needs_second_enter(&got);
                if got != c["r"] { bad.push(format!("parse {line:?} {cx}\n   node {}\n   rust {got}", c["r"])); }
                else if pv != c["pv"].as_str().unwrap_or("") { bad.push(format!("preview {line:?}: node {:?} rust {pv:?}", c["pv"])); }
                else if se != c["se"].as_bool().unwrap_or(false) { bad.push(format!("second enter {line:?}")); }
            }
        }
    }
    assert!(n >= 17000, "only {n} cases");
    assert!(bad.is_empty(), "{} of {n} differ; first ones:\n{}", bad.len(), bad.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn golden_corpus_and_print_round_trip() {
    let show = sample_view();
    let rows: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(root().join("crates/qlx-cli/tests/corpus/golden.json")).unwrap()).unwrap();
    assert!(rows.len() >= 90);
    let base = serde_json::json!({ "space": "interview", "mode": "edit", "selection": [], "open": null });
    let mut cmds = 0;
    for row in &rows {
        let mut cx = base.clone();
        if let Some(o) = row["ctx"].as_object() { for (k, v) in o { cx[k] = v.clone(); } }
        let ctx = ctx_of(&cx);
        let p = parse(row["line"].as_str().unwrap(), &ctx, &show);
        if let Some(e) = row["error"].as_str() { assert_eq!(p["ok"], false, "{}", row["line"]); assert_eq!(p["message"], e, "{}", row["line"]); continue; }
        assert_eq!(p["ok"], true, "{}: {}", row["line"], p["message"]);
        assert_eq!(p["echo"], row["echo"], "{}", row["line"]);
        assert_eq!(p["commands"], row["commands"], "{}", row["line"]);
        assert_eq!(p["selection"], row["selection"], "{}", row["line"]);
        for cmd in row["commands"].as_array().into_iter().flatten() {
            let text = print_command(&show, cmd, &PCtx { space: Some(&ctx.space), mode: &ctx.mode });
            let q = parse(&text, &ctx, &show);
            assert_eq!(q["ok"], true, "{text}: {}", q["message"]);
            assert_eq!(q["commands"], serde_json::json!([cmd]), "{text}");
            cmds += 1;
        }
    }
    assert!(cmds >= 60, "only {cmds} commands");
}
