use qlx_native::profile::{describe_mode, profile_attributes};
use serde_json::{json, Value};
use std::{fs, path::Path, process::Command};

// serde distinguishes integer and floating point JSON storage; JS has one
// numeric type. Compare the JSON shape recursively using numeric equality.
fn assert_same(actual: &Value, expected: &Value, path: &str) {
    match (actual, expected) {
        (Value::Object(a), Value::Object(b)) => {
            assert_eq!(
                a.keys().collect::<Vec<_>>(),
                b.keys().collect::<Vec<_>>(),
                "{path}"
            );
            for key in a.keys() {
                assert_same(&a[key], &b[key], &format!("{path}/{key}"));
            }
        }
        (Value::Array(a), Value::Array(b)) => {
            assert_eq!(a.len(), b.len(), "{path}: {a:?} != {b:?}");
            for (index, (a, b)) in a.iter().zip(b).enumerate() {
                assert_same(a, b, &format!("{path}/{index}"));
            }
        }
        (Value::Number(a), Value::Number(b)) => assert_eq!(a.as_f64(), b.as_f64(), "{path}"),
        _ => assert_eq!(actual, expected, "{path}"),
    }
}

#[test]
fn committed_javascript_agrees_on_authoring_cases_and_shipped_show_modes() {
    let output = Command::new("node")
        .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/reference.mjs"))
        .output()
        .expect("install Node to run the parity test against the committed QLX handler");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let oracle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_same(
        &json!(profile_attributes()),
        &oracle["attributes"],
        "parameter catalog",
    );
    let cases = oracle["cases"].as_array().unwrap();
    assert!(cases.iter().any(|case| case["id"]
        .as_str()
        .unwrap()
        .starts_with("film-set.qlx.json/")));
    for case in cases {
        let id = case["id"].as_str().unwrap();
        let view = describe_mode(&case["raw"], id);
        assert_same(&json!(view), &case["expected"], id);
    }
    println!(
        "Compared {} modes with the committed JavaScript handler",
        cases.len()
    );
}

#[test]
fn film_set_inspection_cli_leaves_the_show_unchanged() {
    let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/film-set.qlx.json");
    let bytes = fs::read(&file).unwrap();
    let show: Value = serde_json::from_slice(&bytes).unwrap();
    let fixture = &show["fixtures"]["key"];
    let output = Command::new(env!("CARGO_BIN_EXE_qlx-profile"))
        .arg(&file)
        .arg(fixture["profile"].as_str().unwrap())
        .arg(fixture["mode"].as_str().unwrap())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let view: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(view["footprint"].as_f64(), Some(6.0));
    assert_eq!(view["slots"][3]["role"], "fine");
    assert_eq!(view["slots"][3]["mappings"][0]["param"], "cct");
    assert_same(
        &view["slots"][3]["mappings"][0]["min"],
        &json!(2500),
        "CCT minimum",
    );
    assert_same(
        &view["slots"][3]["mappings"][0]["max"],
        &json!(10000),
        "CCT maximum",
    );
    assert_eq!(fs::read(file).unwrap(), bytes);
}

#[test]
fn footprint_limits_and_coarse_fine_conflicts_are_safe_and_source_relative() {
    let view = json!(describe_mode(
        &json!({
            "footprint": 512,
            "slots": [
                { "param": "intensity", "ch": 1, "bits": 16, "fine": 512 },
                { "param": "zoom", "ch": 512 }
            ]
        }),
        "test"
    ));
    let slots = view["slots"].as_array().unwrap();
    assert_eq!(slots.len(), 512);
    assert_eq!(slots[0]["offset"], 1);
    assert_eq!(slots[511]["offset"], 512);
    assert_eq!(slots[511]["role"], "conflict");
    assert_eq!(slots[511]["mappings"][0]["role"], "fine");
    assert_eq!(slots[511]["mappings"][0]["coarse"], 1);
    assert_eq!(view["issues"][0]["source"], "runtime");
}
