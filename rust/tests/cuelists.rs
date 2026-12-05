//! Cue lists and tracking: the same checks as test/cuelists.test.js (docs/design/tracking-spec.md, section 11).
mod common;
use common::*;
use serde_json::{json, Value};
use studio_lx::config::LookDef;
use studio_lx::engine::{Engine, Opts};
use studio_lx::triggers::{handle_rosstalk, run_action};

fn config(ctl: Value) -> Value {
    let p = format!("{}/../test/fixtures/cuelist-station.json", env!("CARGO_MANIFEST_DIR"));
    let mut c: Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
    for (k, v) in ctl.as_object().unwrap() { c["controller"][k] = v.clone(); }
    c
}
fn make() -> T { T::with(config(json!({}))) }
fn pct(t: &T, c: usize) -> i64 { (t.ch(1, c) as f64 / 2.55).round() as i64 }
fn kfwh(t: &T) -> Vec<i64> { (1..=4).map(|c| pct(t, c)).collect() }
fn api() -> Opts { Opts::new("api") }
const K: &str = "1/1";
const F: &str = "1/2";
const W: &str = "1/3";
const H: &str = "1/4";
const RED: i64 = 20;
const BLUE: i64 = 40;
const GREEN: i64 = 60;
const WHITE: i64 = 100;
fn example_a(mode: &str) -> Value {
    json!({"label": "Example", "mode": mode, "cues": [
        {"q": 1, "moves": {H: 40}}, {"q": 2, "moves": {W: RED}}, {"q": 3, "moves": {K: 85, F: 70}}, {"q": 4, "moves": {W: BLUE}}]})
}
fn setup(t: &mut T, list: Value) {
    t.e.fire("main", "night", &api(), None).unwrap();
    t.e.save_list("main", "2", &list, "test").unwrap();
}
fn go(t: &mut T) -> Value { t.e.go_list("main", "2", &api(), false, false).unwrap() }
fn goto(t: &mut T, q: Value) -> Value { t.e.goto_cue("main", "2", &q, None, &api()).unwrap() }
fn at(t: &T) -> Value { t.e.lists_state("main")[0]["q"].clone() }
fn manual(t: &mut T, ch: Option<Value>) {
    let clear = ch.is_none();
    t.e.set_held_values(false, "main", ch.as_ref(), None, clear, &api(), false).unwrap();
}

#[test]
fn t01_track_state_and_goto() {
    let mut t = make();
    setup(&mut t, example_a("track"));
    let want = [vec![60, 50, WHITE, 40], vec![60, 50, RED, 40], vec![85, 70, RED, 40], vec![85, 70, BLUE, 40]];
    for w in &want { assert_eq!(go(&mut t)["ok"], json!(true)); t.adv(10.0); assert_eq!(&kfwh(&t), w); }
    assert_eq!(go(&mut t)["end"], json!(true));
    let mut b = make();
    setup(&mut b, example_a("track"));
    goto(&mut b, json!(1)); b.adv(10.0);
    goto(&mut b, json!("4")); b.adv(10.0);
    assert_eq!(kfwh(&b), want[3]);
    let sheet = t.e.cue_sheet("main", "2").unwrap();
    assert_eq!(sheet["cues"][3]["values"][K], json!({"v": 85, "t": true}));
    assert_eq!(sheet["cues"][3]["values"][W], json!({"v": BLUE}));
    assert!(sheet["cues"][0]["values"].get(K).is_none());
    t.e.back_list("main", "2", &api()).unwrap(); t.adv(500.0);
    assert_eq!(kfwh(&t)[2], 30);
    t.adv(600.0);
    assert_eq!(kfwh(&t), want[2]);
}

#[test]
fn t02_cue_only() {
    let mut t = make();
    setup(&mut t, example_a("cue-only"));
    go(&mut t); t.adv(10.0); assert_eq!(kfwh(&t), vec![60, 50, WHITE, 40]);
    go(&mut t); t.adv(10.0); assert_eq!(kfwh(&t), vec![60, 50, RED, 70]);
    go(&mut t); t.adv(10.0); assert_eq!(kfwh(&t), vec![85, 70, WHITE, 70]);
    t.e.release_list("main", "2", None, &api()).unwrap(); t.adv(10.0);
    assert_eq!(kfwh(&t), vec![60, 50, WHITE, 70]);
    assert_eq!(at(&t), Value::Null);
}

#[test]
fn t03_update_track_and_cue_only() {
    for (mode, f4) in [("track", 60), ("cue-only", 70)] {
        let mut t = make();
        setup(&mut t, example_a("track"));
        goto(&mut t, json!(3)); t.adv(10.0);
        manual(&mut t, Some(json!({F: 60})));
        assert_eq!(t.e.update_cue("main", "2", None, None, Some(mode), "test").unwrap()["q"], json!("3"));
        manual(&mut t, None);
        t.adv(10.0); assert_eq!(kfwh(&t)[1], 60);
        go(&mut t); t.adv(10.0);
        assert_eq!(kfwh(&t)[1], f4, "{mode}");
        if mode == "cue-only" { assert_eq!(t.e.list_def("main", "2").unwrap().cues[3].moves.as_ref().unwrap()[F], 70.0); }
    }
}

#[test]
fn t04_go_mid_fade() {
    for k_in4 in [None, Some(40)] {
        let mut t = make();
        let mut list = example_a("track");
        list["cues"][2]["time"] = json!({"up": 5, "down": 5});
        list["cues"][3]["time"] = json!({"up": 1, "down": 2});
        if let Some(k) = k_in4 { list["cues"][3]["moves"][K] = json!(k); }
        setup(&mut t, list);
        goto(&mut t, json!(2)); t.adv(10.0);
        go(&mut t); t.adv(2000.0);
        assert_eq!(pct(&t, 1), 70);
        go(&mut t); t.adv(1000.0);
        if k_in4.is_none() {
            assert_eq!(pct(&t, 1), 75);
            assert_eq!(pct(&t, 3), BLUE);
            t.adv(2000.0); assert_eq!(pct(&t, 1), 85);
        } else {
            assert_eq!(pct(&t, 1), 55);
            t.adv(1000.0); assert_eq!(pct(&t, 1), 40);
        }
    }
}

#[test]
fn t05_base_take_and_priority() {
    for rob in [false, true] {
        let mut t = make();
        let mut l = example_a("track");
        l["releaseOnBase"] = json!(rob);
        setup(&mut t, l);
        goto(&mut t, json!(3)); t.adv(10.0);
        t.e.fire("main", "morning", &Opts::new("rosstalk"), None).unwrap(); t.adv(10.0);
        assert_eq!(pct(&t, 1), if rob { 50 } else { 85 });
        assert_eq!(at(&t), if rob { Value::Null } else { json!("3") });
    }
    let mut t = make();
    setup(&mut t, json!({"mode": "track", "priority": 3, "cues": [{"q": 1, "moves": {K: 85, "1/5": 10}}]}));
    go(&mut t); t.adv(10.0);
    assert_eq!(pct(&t, 1), 60);
    t.e.set_list_options("main", "2", &json!({"priority": 5}), "test").unwrap(); t.adv(1100.0);
    assert_eq!(pct(&t, 1), 85);
    assert_eq!(pct(&t, 5), 10);
    t.e.fire("main", "desk", &api(), None).unwrap(); t.adv(10.0);
    assert_eq!(pct(&t, 5), 80);
    go(&mut t);
    goto(&mut t, json!(1)); t.adv(10.0);
    assert_eq!(pct(&t, 5), 10);
    let src = t.e.source_of("main", "1/1").unwrap();
    assert_eq!(src["layer"], json!("list"));
    assert!(src["name"].as_str().unwrap().contains("LIST 2 cue 1"));
}

#[test]
fn t06_block_and_allfade() {
    let mut t = make();
    let mut list = example_a("track");
    for c in [json!({"q": 5, "block": true}), json!({"q": 6, "moves": {K: 90}}), json!({"q": 7, "allfade": true, "moves": {H: 10}})] {
        list["cues"].as_array_mut().unwrap().push(c);
    }
    setup(&mut t, list);
    assert_eq!(t.e.list_def("main", "2").unwrap().cues[4].blocked.as_ref().unwrap()[W], BLUE as f64);
    t.e.edit_cue("main", "2", &json!(4), &json!({"moves": {W: GREEN}}), "test").unwrap();
    goto(&mut t, json!(4)); t.adv(10.0); assert_eq!(kfwh(&t)[2], GREEN);
    go(&mut t); t.adv(10.0); assert_eq!(kfwh(&t)[2], BLUE);
    go(&mut t); t.adv(10.0); assert_eq!(kfwh(&t), vec![90, 70, BLUE, 40]);
    go(&mut t); t.adv(10.0); assert_eq!(kfwh(&t), vec![60, 50, WHITE, 10]);
    t.e.update_cue("main", "2", Some(&json!("2")), Some(&json!({W: GREEN})), None, "test").unwrap();
    goto(&mut t, json!(3)); t.adv(10.0); assert_eq!(kfwh(&t)[2], GREEN);
    goto(&mut t, json!(5)); t.adv(10.0); assert_eq!(kfwh(&t)[2], BLUE);
}

#[test]
fn t07_delete_cue() {
    for (mode, want) in [("cue-only", vec![85, 70, BLUE, 40]), ("track", vec![60, 50, BLUE, 40])] {
        let mut t = make();
        setup(&mut t, example_a("track"));
        t.e.delete_cue("main", "2", &json!(3), mode, "test").unwrap();
        goto(&mut t, json!(4)); t.adv(10.0);
        assert_eq!(kfwh(&t), want, "{mode}");
    }
    let mut t = make();
    t.e.save_list("main", "2", &example_a("cue-only"), "test").unwrap();
    t.e.delete_cue("main", "2", &json!(3), "cue-only", "test").unwrap();
    let m = &t.e.list_def("main", "2").unwrap().cues[2].moves.as_ref().unwrap();
    assert_eq!(m.len(), 1);
    assert_eq!(m[W], BLUE as f64);
}

#[test]
fn t08_point_cues_and_record() {
    let mut t = make();
    setup(&mut t, example_a("track"));
    assert_eq!(t.e.edit_cue("main", "2", &json!("2.5"), &json!({"label": "Point"}), "test").unwrap()["created"], json!(true));
    goto(&mut t, json!("2.5")); t.adv(10.0);
    assert_eq!(kfwh(&t), vec![60, 50, RED, 40]);
    let r = t.e.record_cue("main", "2", Some(&json!("2.5")), Some(&json!({F: 30, H: 40})), None, None, None, "test").unwrap();
    assert_eq!(r["moves"], json!(1));
    goto(&mut t, json!(3)); t.adv(10.0); assert_eq!(kfwh(&t)[1], 70);
    t.e.record_cue("main", "2", Some(&json!("2.7")), Some(&json!({K: 20})), None, None, None, "test").unwrap();
    goto(&mut t, json!(3)); t.adv(10.0); assert_eq!(kfwh(&t)[0], 85);
    assert_eq!(t.e.record_cue("main", "2", None, Some(&json!({H: 5})), None, None, None, "test").unwrap()["q"], json!("5"));
    t.e.save_list("main", "3", &example_a("cue-only"), "test").unwrap();
    t.e.record_cue("main", "3", Some(&json!("3.5")), Some(&json!({H: 10})), None, None, None, "test").unwrap();
    let m = &t.e.list_def("main", "3").unwrap().cues[3].moves.as_ref().unwrap();
    assert_eq!((m.len(), m[K], m[F], m[H]), (3, 85.0, 70.0, 10.0));
}

#[test]
fn t09_look_edit_reaches_cues() {
    let mut t = make();
    setup(&mut t, json!({"mode": "track", "cues": [{"q": 1, "look": "desk"}, {"q": 2, "look": "desk", "only": ["1/6"], "moves": {K: 90}}, {"q": 3, "moves": {H: 0}}]}));
    goto(&mut t, json!(3)); t.adv(10.0);
    assert_eq!(pct(&t, 5), 80); assert_eq!(pct(&t, 1), 90);
    let d: LookDef = serde_json::from_value(json!({"label": "Desk", "fade": 0, "channels": {"1/5": 30, "1/6": 45}})).unwrap();
    t.e.save_look("main", "desk", &d, "test", "").unwrap();
    t.adv(2000.0);
    assert_eq!(pct(&t, 5), 30);
    assert_eq!(pct(&t, 6), 45);
    assert_eq!(t.e.cue_sheet("main", "2").unwrap()["cues"][2]["values"]["1/6"], json!({"v": 45, "t": true}));
}

#[test]
fn t10_restart_mid_list() {
    let mut t = make();
    setup(&mut t, example_a("track"));
    goto(&mut t, json!(3)); t.adv(10.0);
    let before = kfwh(&t);
    let snap = t.e.export_state(false);
    let lists = serde_json::to_value(&t.e.cue_lists).unwrap();
    let clock = FakeClock::new(t.clock.get());
    let mut c = Engine::new(&cfg(&config(json!({}))), clock.clock(), None).unwrap();
    c.load_lists(&lists);
    c.import_state(&snap, false);
    let p = |c: &Engine| (1..=4).map(|n| (c.outputs()[&1].data[n - 1] as f64 / 2.55).round() as i64).collect::<Vec<_>>();
    assert_eq!(p(&c), before);
    c.release("main", &api()).unwrap(); c.tick();
    assert_eq!(p(&c), before);
    c.go_list("main", "2", &api(), false, false).unwrap(); c.tick();
    assert_eq!(p(&c), vec![85, 70, BLUE, 40]);
}

#[test]
fn t11_work_park_manual_over_list() {
    let mut t = make();
    setup(&mut t, example_a("track"));
    goto(&mut t, json!(4)); t.adv(10.0);
    manual(&mut t, Some(json!({K: 10}))); t.adv(10.0);
    assert_eq!(pct(&t, 1), 10);
    t.e.set_held_values(true, "main", Some(&json!({K: 33})), None, false, &api(), false).unwrap(); t.adv(10.0);
    assert_eq!(pct(&t, 1), 33);
    t.e.set_held_values(true, "main", None, None, true, &api(), false).unwrap();
    manual(&mut t, None); t.adv(10.0);
    assert_eq!(pct(&t, 1), 85);
    t.e.panic("main", &api()).unwrap(); t.adv(10.0);
    assert_eq!(kfwh(&t), vec![100, 100, 100, 100]);
    t.e.release("main", &api()).unwrap(); t.adv(10.0);
    assert_eq!(kfwh(&t), vec![85, 70, BLUE, 40]);
}

#[test]
fn t12_manual_go_on_air() {
    for (mode, ok) in [("ask", false), ("allow", true), ("block", false)] {
        let mut t = T::with(config(json!({"manualGoOnAir": mode})));
        setup(&mut t, example_a("track"));
        t.e.set_on_air("main", true, &api()).unwrap();
        let r = t.e.go_list("main", "2", &api(), false, false);
        let rok = r.as_ref().map(|v| v["ok"] == json!(true)).unwrap_or(false);
        assert_eq!(rok, ok, "{mode}");
        let mut ov = api(); ov.override_ = true;
        if mode == "ask" {
            assert_eq!(r.unwrap()["ask"], json!(true));
            assert_eq!(t.e.go_list("main", "2", &ov, false, false).unwrap()["ok"], json!(true));
        }
        if mode == "block" {
            let b = t.e.go_list("main", "2", &ov, false, false);
            assert!(!b.map(|v| v["ok"] == json!(true)).unwrap_or(false));
        }
        assert_eq!(t.e.go_list("main", "2", &Opts::new("rosstalk"), false, false).unwrap()["ok"], json!(true));
    }
}

#[test]
fn follow_hang_link_loop() {
    let mut t = make();
    setup(&mut t, json!({"mode": "cue-only", "cues": [
        {"q": 1, "moves": {H: 10}, "time": 2, "follow": 1},
        {"q": 2, "moves": {H: 20}, "hang": 0.5},
        {"q": 3, "moves": {H: 30}, "link": 2, "loop": 2},
        {"q": 4, "moves": {H: 40}}]}));
    go(&mut t);
    t.adv(2900.0); assert_eq!(at(&t), json!("1"));
    t.adv(200.0); assert_eq!(at(&t), json!("2"));
    t.adv(600.0); assert_eq!(at(&t), json!("3"));
    assert_eq!(pct(&t, 4), 30);
    go(&mut t); t.adv(10.0); assert_eq!(at(&t), json!("2"));
    t.adv(600.0); go(&mut t); t.adv(10.0); assert_eq!(at(&t), json!("2"));
    t.adv(600.0); go(&mut t); t.adv(10.0); assert_eq!(at(&t), json!("4"));
}

#[test]
fn hold_delay_and_cut() {
    let mut t = make();
    setup(&mut t, json!({"mode": "track", "cues": [
        {"q": 1, "moves": {H: 20}, "time": {"up": 4, "down": 4}},
        {"q": 2, "moves": {K: 100}, "time": {"up": 4, "down": 4, "delayUp": 10}}]}));
    go(&mut t); t.adv(2000.0);
    assert_eq!(pct(&t, 4), 45);
    t.e.hold_list("main", "2", &api()).unwrap(); t.adv(3000.0);
    assert_eq!(pct(&t, 4), 45);
    assert_eq!(go(&mut t)["resumed"], json!(true));
    t.adv(1000.0); assert_eq!(pct(&t, 4), 33);
    t.adv(1000.0); assert_eq!(pct(&t, 4), 20);
    go(&mut t); t.adv(1000.0);
    assert_eq!(pct(&t, 1), 60);
    assert_eq!(go(&mut t)["delayStarted"], json!(true));
    t.adv(1000.0); assert_eq!(pct(&t, 1), 70);
    assert_eq!(go(&mut t)["cut"], json!(true));
    t.adv(10.0); assert_eq!(pct(&t, 1), 100);
}

#[test]
fn discrete_times() {
    let mut t = make();
    setup(&mut t, json!({"mode": "track", "cues": [{"q": 1, "moves": {K: 100, F: 100}, "time": 2,
        "discrete": [{"target": "group:fill", "attr": "intensity", "up": 10}]}]}));
    go(&mut t); t.adv(1000.0);
    assert_eq!(pct(&t, 1), 80);
    assert_eq!(pct(&t, 2), 55);
    assert_eq!(t.e.lists_state("main")[0]["running"], json!(true));
    t.adv(9100.0);
    assert_eq!(t.e.lists_state("main")[0]["running"], json!(false));
}

#[test]
fn rosstalk_and_trigger_map() {
    let mut t = make();
    setup(&mut t, example_a("track"));
    t.e.set_on_air("main", true, &api()).unwrap();
    let tr = json!({});
    let rt = |t: &mut T, l: &str| handle_rosstalk(&mut t.e, &tr, l, "test").unwrap().unwrap();
    assert_eq!(rt(&mut t, "GO LIST 2")["q"], json!("1"));
    assert_eq!(rt(&mut t, "GOTO main 2/4 TIME 0")["q"], json!("4"));
    t.adv(10.0); assert_eq!(kfwh(&t), vec![85, 70, BLUE, 40]);
    assert_eq!(rt(&mut t, "BACK LIST main 2")["q"], json!("3"));
    assert_eq!(rt(&mut t, "HOLD LIST 2")["held"], json!(true));
    assert_eq!(run_action(&mut t.e, Some(&json!({"list": "2", "cue": "1"})), "closure", "test").unwrap()["q"], json!("1"));
    assert_eq!(rt(&mut t, "RELEASE LIST 2 TIME 0")["released"], json!(true));
    t.adv(10.0); assert_eq!(kfwh(&t), vec![60, 50, WHITE, 70]);
}
