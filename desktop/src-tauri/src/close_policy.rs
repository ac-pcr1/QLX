// What the shell asks when the window is closed, and when the engine counts as live. No GUI types here, so it is
// unit-tested without a webview.

pub const CLOSE_WINDOW: &str = "CLOSE WINDOW";
pub const STOP_ENGINE: &str = "STOP ENGINE";
pub const CANCEL: &str = "CANCEL";

pub const TITLE: &str = "CLOSE QLX";
pub const ASK: &str = "CLOSE WINDOW: ENGINE KEEPS RUNNING, OUTPUT STAYS UP.\nSTOP ENGINE: OUTPUT STOPS.";

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Choice {
  CloseWindow,
  StopEngine,
  Cancel,
}

// A dialog button's label (or the plugin's Yes / No / Cancel) to a choice. Anything unknown cancels.
pub fn choice_from(label: &str) -> Choice {
  match label.trim().to_ascii_uppercase().as_str() {
    CLOSE_WINDOW | "YES" => Choice::CloseWindow,
    STOP_ENGINE | "NO" => Choice::StopEngine,
    _ => Choice::Cancel,
  }
}

// What is live on the engine, from its /api/look body. None: unreadable, treated as live by the caller.
pub fn live_reasons(body: &str) -> Option<Vec<String>> {
  let v: serde_json::Value = serde_json::from_str(body.trim()).ok()?;
  let spaces = v.get("state")?.get("spaces")?.as_object()?;
  let mut out = Vec::new();
  for (id, s) in spaces {
    let id = id.to_uppercase();
    let has = |k: &str| match s.get(k) {
      Some(serde_json::Value::Array(a)) => !a.is_empty(),
      Some(serde_json::Value::Object(o)) => !o.is_empty(),
      Some(serde_json::Value::Number(n)) => n.as_f64().unwrap_or(0.0) > 0.0,
      Some(serde_json::Value::Bool(b)) => *b,
      Some(serde_json::Value::String(t)) => !t.is_empty(),
      _ => false,
    };
    if has("onAir") {
      out.push(format!("{id} ON AIR"));
    } else if has("look") || has("overlays") || has("fx") || has("bus") || has("manual") || has("programmer") {
      out.push(format!("{id} OUTPUT LIVE"));
    }
  }
  Some(out)
}

// Text of the second confirm. None: nothing live, no second confirm.
pub fn stop_warning(live: Option<Vec<String>>) -> Option<String> {
  match live {
    None => Some("STATE UNKNOWN. STOPPING DROPS ALL OUTPUT.".into()),
    Some(v) if v.is_empty() => None,
    Some(v) => Some(format!("{}.\nSTOPPING DROPS ALL OUTPUT.", v.join(", "))),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn buttons_map_to_choices() {
    assert_eq!(choice_from("CLOSE WINDOW"), Choice::CloseWindow);
    assert_eq!(choice_from("Yes"), Choice::CloseWindow);
    assert_eq!(choice_from("STOP ENGINE"), Choice::StopEngine);
    assert_eq!(choice_from("No"), Choice::StopEngine);
    assert_eq!(choice_from("CANCEL"), Choice::Cancel);
    assert_eq!(choice_from(""), Choice::Cancel);
    assert_eq!(choice_from("whatever"), Choice::Cancel);
  }

  #[test]
  fn idle_engine_has_nothing_live() {
    let b = r#"{"state":{"spaces":{"studio":{"look":null,"overlays":[],"fx":[],"onAir":false,"manual":0,"programmer":0}}}}"#;
    assert_eq!(live_reasons(b), Some(vec![]));
    assert_eq!(stop_warning(live_reasons(b)), None);
  }

  #[test]
  fn on_air_and_output_are_reported() {
    let b = r#"{"state":{"spaces":{"studio":{"onAir":true,"look":"day"},"b":{"look":"night","onAir":false},"c":{"overlays":[{"id":"x"}]}}}}"#;
    let mut r = live_reasons(b).unwrap();
    r.sort();
    assert_eq!(r, vec!["B OUTPUT LIVE", "C OUTPUT LIVE", "STUDIO ON AIR"]);
    assert!(stop_warning(Some(r)).unwrap().contains("STUDIO ON AIR"));
  }

  #[test]
  fn unreadable_state_counts_as_live() {
    assert_eq!(live_reasons("not json"), None);
    assert_eq!(live_reasons("{}"), None);
    assert!(stop_warning(None).unwrap().starts_with("STATE UNKNOWN"));
  }
}
