//! Look-engine OSC address → command (port of `src/look/osc.js` bus / FXGM slice).
//!
//! Full UDP OSC listener remains Node-first on the look server; parsers keep parity.

use serde_json::{json, Value};

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None => true,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0) != 0.0,
        Some(Value::String(s)) => !matches!(
            s.to_ascii_lowercase().as_str(),
            "0" | "off" | "false" | "no"
        ),
        Some(Value::Null) => false,
        _ => true,
    }
}

fn arg_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        other => other.to_string(),
    }
}

fn arg_f64(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
}

/// Map one OSC message `{ address, args }` to a look command or error.
pub fn osc_request(address: &str, args: &[Value]) -> Result<Value, String> {
    let lower = address.to_ascii_lowercase();
    let parts: Vec<&str> = lower.split('/').filter(|p| !p.is_empty()).collect();
    if parts.first().copied() != Some("qlx") {
        return Err(format!("NOT A QLX ADDRESS {address}"));
    }
    let verb = parts.get(1).copied().unwrap_or("");
    let s0 = args.first().map(arg_string);

    match verb {
        "bus" => {
            let recipe = s0.ok_or_else(|| "WHICH BUS RECIPE?".to_string())?;
            Ok(json!({
                "op": "bus",
                "recipe": recipe,
                "on": truthy(args.get(1)),
            }))
        }
        "busoff" => Ok(json!({
            "op": "bus",
            "space": s0.unwrap_or_else(|| "all".into()),
            "recipe": "all",
            "on": false,
        })),
        "fxgm" => {
            if args.len() < 2 {
                return Err("FXGM NEEDS SPACE AND LEVEL".into());
            }
            let space = s0.ok_or_else(|| "FXGM NEEDS SPACE AND LEVEL".to_string())?;
            let level = arg_f64(&args[1]).ok_or_else(|| "FXGM NEEDS SPACE AND LEVEL".to_string())?;
            Ok(json!({ "op": "fxgm", "space": space, "level": level }))
        }
        "fx" => {
            let fx = s0.ok_or_else(|| "WHICH FX?".to_string())?;
            Ok(json!({ "op": "fx", "fx": fx, "on": truthy(args.get(1)) }))
        }
        "gm" => {
            if args.len() < 2 {
                return Err("GM NEEDS SPACE AND LEVEL".into());
            }
            let space = s0.ok_or_else(|| "GM NEEDS SPACE AND LEVEL".to_string())?;
            let level = arg_f64(&args[1]).ok_or_else(|| "GM NEEDS SPACE AND LEVEL".to_string())?;
            Ok(json!({ "op": "gm", "space": space, "level": level }))
        }
        _ => Err(format!("UNKNOWN OSC {address}")),
    }
}
