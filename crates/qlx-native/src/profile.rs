//! Port of `src/look/profile.js` and the physical metadata in `src/look/params.js`.
//! The caller retains the original JSON for lossless authoring. `index` refers
//! to the raw `slots` or `params` array, while `offset` is physical and one-based.

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

const DMX_SLOTS: usize = 512;
const PARAMS: [&str; 14] = [
    "intensity",
    "cct",
    "tint",
    "hue",
    "sat",
    "x",
    "y",
    "red",
    "green",
    "blue",
    "white",
    "amber",
    "lime",
    "strobe",
];
const EMITTERS: [&str; 6] = ["red", "green", "blue", "white", "amber", "lime"];
const SLOT_OPTIONS: [&str; 6] = ["min", "max", "home", "fixed", "points", "invert"];

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AttributeKind {
    Intensity,
    Color,
    Other,
}

#[derive(Clone, Debug, Serialize)]
pub struct AttributeSpec {
    pub id: String,
    pub kind: AttributeKind,
    pub unit: Option<&'static str>,
    // Keep raw malformed values in the read-only view, next to the diagnostics.
    // For accepted definitions min/max and a non-null home are JSON numbers.
    pub min: Value,
    pub max: Value,
    pub home: Value,
}

#[derive(Clone, Debug, Serialize)]
pub struct Capability {
    #[serde(flatten)]
    pub spec: AttributeSpec,
    pub offsets: Vec<Value>,
    pub derived: bool,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SlotRole {
    Reserved,
    Mapped,
    Coarse,
    Fine,
    Fixed,
    Conflict,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum HomeSource {
    Slot,
    Parameter,
    RangeMinimum,
}

#[derive(Clone, Debug, Serialize)]
#[serde(untagged)]
// Order-preserving JSON makes Value larger. Keep the existing public
// encoding shape and avoid boxing every parameter mapping.
#[allow(clippy::large_enum_variant)]
pub enum Encoding {
    Fixed {
        fixed: Value,
    },
    Parameter {
        #[serde(skip_serializing_if = "Option::is_none")]
        fine: Option<Value>,
        unit: Option<&'static str>,
        min: Value,
        max: Value,
        home: Value,
        #[serde(rename = "homeSource")]
        home_source: HomeSource,
        #[serde(skip_serializing_if = "Option::is_none")]
        invert: Option<Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        points: Option<Value>,
    },
}

#[derive(Clone, Debug, Serialize)]
pub struct Mapping {
    pub index: usize,
    pub param: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coarse: Option<Value>,
    pub bits: u8,
    pub role: SlotRole,
    #[serde(flatten)]
    pub encoding: Encoding,
}

#[derive(Debug, Serialize)]
pub struct PhysicalSlot {
    pub offset: usize,
    pub role: SlotRole,
    pub mappings: Vec<Mapping>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum IssueSource {
    Runtime,
    Authoring,
}

#[derive(Debug, Serialize)]
pub struct Issue {
    pub code: &'static str,
    pub source: IssueSource,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<&'static str>,
}

#[derive(Debug, Default, Serialize)]
pub struct ModeDescription {
    pub footprint: Option<f64>,
    pub slots: Vec<PhysicalSlot>,
    pub attributes: Vec<Capability>,
    pub issues: Vec<Issue>,
}

pub fn parameter_spec(id: &str) -> AttributeSpec {
    let (min, max) = match id {
        "cct" => (1000.0, 20000.0),
        "tint" => (-100.0, 100.0),
        "hue" => (0.0, 360.0),
        "x" => (0.0, 0.8),
        "y" => (0.0, 0.9),
        _ => (0.0, 100.0),
    };
    let unit = match id {
        "cct" => Some("K"),
        "hue" => Some("°"),
        "tint" | "x" | "y" => None,
        "warm" | "cool" => Some("%"),
        _ if PARAMS.contains(&id) => Some("%"),
        _ => None,
    };
    let kind = match id {
        "intensity" => AttributeKind::Intensity,
        "cct" | "tint" | "hue" | "sat" | "x" | "y" => AttributeKind::Color,
        _ if EMITTERS.contains(&id) => AttributeKind::Color,
        _ => AttributeKind::Other,
    };
    let home = match id {
        "cct" => json!(5600),
        "intensity" | "tint" | "hue" | "sat" | "strobe" => json!(0),
        _ => Value::Null,
    };
    AttributeSpec {
        id: id.into(),
        kind,
        unit,
        min: json!(min),
        max: json!(max),
        home,
    }
}

pub fn profile_attributes() -> Vec<AttributeSpec> {
    PARAMS
        .into_iter()
        .chain(["warm", "cool"])
        .map(parameter_spec)
        .collect()
}

fn eos_param(raw: &str) -> String {
    let mut slug = String::new();
    let mut separator = false;
    for symbol in raw.to_lowercase().chars() {
        if symbol.is_ascii_alphanumeric() {
            if separator && !slug.is_empty() {
                slug.push('_');
            }
            slug.push(symbol);
            separator = false;
        } else {
            separator = true;
        }
    }
    match slug.as_str() {
        "intens" | "dimmer" => "intensity",
        "color_temperature" | "colour_temperature" | "ctc" => "cct",
        "green_magenta" => "tint",
        "saturation" => "sat",
        "shutter_strobe" => "strobe",
        _ => &slug,
    }
    .into()
}

// Keep JavaScript's distinction between missing, explicitly null, and numeric
// values at the boundary. Runtime uses coercion only in particular fields.
fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(entries)) => entries
            .iter()
            .map(|v| {
                if v.is_null() {
                    String::new()
                } else {
                    js_string(Some(v))
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        Some(Value::Object(_)) => "[object Object]".into(),
        Some(v) => v.as_f64().map_or_else(|| v.to_string(), |n| n.to_string()),
    }
}

fn numeric(value: Option<&Value>) -> f64 {
    match value {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => u8::from(*b).into(),
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(v) => {
            let text = js_string(Some(v));
            let text = text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
            if text.is_empty() {
                return 0.0;
            }
            for (lower, upper, radix) in [("0x", "0X", 16), ("0b", "0B", 2), ("0o", "0O", 8)] {
                if let Some(digits) = text
                    .strip_prefix(lower)
                    .or_else(|| text.strip_prefix(upper))
                {
                    if digits.is_empty() {
                        return f64::NAN;
                    }
                    return digits
                        .chars()
                        .try_fold(0.0, |sum, c| {
                            c.to_digit(radix)
                                .map(|d| sum * f64::from(radix) + f64::from(d))
                        })
                        .unwrap_or(f64::NAN);
                }
            }
            match text {
                "Infinity" | "+Infinity" => f64::INFINITY,
                "-Infinity" => f64::NEG_INFINITY,
                _ if text
                    .chars()
                    .any(|c| c.is_ascii_alphabetic() && c != 'e' && c != 'E') =>
                {
                    f64::NAN
                }
                _ => text.parse().unwrap_or(f64::NAN),
            }
        }
    }
}

fn field<'a>(raw: &'a Value, name: &str) -> Option<&'a Value> {
    raw.get(name).filter(|v| !v.is_null())
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(v) => *v,
        Value::Number(v) => v.as_f64().is_some_and(|n| n != 0.0),
        Value::String(v) => !v.is_empty(),
        _ => true,
    }
}

// Native `ch` is not coerced during validation. An implicit fine byte
// follows JS addition, including the offset it reports for a malformed slot.
fn implicit_fine(coarse: Option<&Value>) -> Value {
    match coarse {
        Some(v @ (Value::String(_) | Value::Object(_) | Value::Array(_))) => {
            json!(format!("{}1", js_string(Some(v))))
        }
        _ => json!(numeric(coarse) + 1.0),
    }
}

#[derive(Clone, Debug)]
enum Offset {
    Missing,
    NotFinite(f64),
    Value(Value),
}

impl Offset {
    fn from_number(n: f64) -> Self {
        if n.is_finite() {
            Self::Value(json!(n))
        } else {
            Self::NotFinite(n)
        }
    }

    fn in_range(&self, end: f64) -> Option<usize> {
        let n = self.value()?.as_f64()?;
        (n.fract() == 0.0 && n >= 1.0 && n <= end).then_some(n as usize)
    }

    fn value(&self) -> Option<Value> {
        match self {
            Self::Missing => None,
            Self::NotFinite(_) => Some(Value::Null),
            Self::Value(v) => Some(v.clone()),
        }
    }

    fn number(&self) -> f64 {
        match self {
            Self::Missing => f64::NAN,
            Self::NotFinite(n) => *n,
            Self::Value(v) => numeric(Some(v)),
        }
    }

    fn text(&self) -> String {
        match self {
            Self::NotFinite(n) if n.is_infinite() => {
                if *n > 0.0 { "Infinity" } else { "-Infinity" }.into()
            }
            Self::NotFinite(_) => "NaN".into(),
            _ => js_string(self.value().as_ref()),
        }
    }

    fn key(&self) -> Option<String> {
        match self {
            Self::Value(Value::Object(_) | Value::Array(_)) => None, // object identity
            Self::Value(Value::Number(n)) if n.as_f64() == Some(0.0) => Some("other:0".into()),
            Self::Value(Value::String(s)) => Some(format!("string:{s}")),
            _ => Some(format!("other:{}", self.text())),
        }
    }
}

#[derive(Debug)]
struct RawSlot {
    json: Value,
    coarse: Offset,
    fine: Offset,
    bits: u8,
}

impl RawSlot {
    fn new(raw: Value, coarse: Offset) -> Self {
        let bits = if raw["bits"].as_f64() == Some(16.0) {
            16
        } else {
            8
        };
        let fine = if bits == 16 {
            if let Some(v) = field(&raw, "fine") {
                Offset::Value(v.clone())
            } else if let Offset::Value(v) = &coarse {
                Offset::Value(implicit_fine(Some(v)))
            } else {
                Offset::from_number(coarse.number() + 1.0)
            }
        } else {
            Offset::Missing
        };
        Self {
            json: raw,
            coarse,
            fine,
            bits,
        }
    }

    fn param(&self) -> Option<&str> {
        self.json["param"].as_str().filter(|name| !name.is_empty())
    }
}

#[derive(Default)]
struct Diagnostics<'a> {
    place: &'a str,
    issues: Vec<Issue>,
}

impl Diagnostics<'_> {
    fn push(
        &mut self,
        source: IssueSource,
        code: &'static str,
        text: impl AsRef<str>,
        location: Option<(usize, &Offset)>,
        field: Option<&'static str>,
    ) {
        self.issues.push(Issue {
            code,
            source,
            message: format!("{}: {}", self.place, text.as_ref()),
            index: location.map(|(i, _)| i),
            offset: location.and_then(|(_, offset)| offset.value()),
            field,
        });
    }
}

fn raw_slots(raw: &Value, diagnostics: &mut Diagnostics<'_>) -> Option<Vec<RawSlot>> {
    if let Some(slots) = raw["slots"].as_array() {
        return Some(
            slots
                .iter()
                .map(|s| {
                    let coarse = s.get("ch").cloned().map_or(Offset::Missing, Offset::Value);
                    RawSlot::new(s.clone(), coarse)
                })
                .collect(),
        );
    }
    if let Some(params) = raw["params"].as_array() {
        return Some(params.iter().enumerate().map(|(index, row)| {
            let Some(row) = row.as_array() else {
                diagnostics.push(IssueSource::Runtime, "legacy-slot", "expected an Eos parameter tuple", Some((index, &Offset::Missing)), None);
                return RawSlot::new(Value::Null, Offset::Missing);
            };
            let name = js_string(row.first());
            let id = eos_param(&name);
            let coarse = Offset::from_number(numeric(row.get(1)));
            let mut slot = json!({ "param": id, "ch": coarse.value(), "bits": if numeric(row.get(2)) == 2.0 { 16 } else { 8 } });
            if id == "cct" {
                slot["min"] = field(&raw["cct"], "min").cloned().unwrap_or(json!(2700));
                slot["max"] = field(&raw["cct"], "max").cloned().unwrap_or(json!(6500));
            }
            for key in SLOT_OPTIONS {
                if let Some(v) = field(&raw["ranges"][&name], key) {
                    slot[key] = v.clone();
                }
            }
            RawSlot::new(slot, coarse)
        }).collect());
    }
    diagnostics.push(
        IssueSource::Runtime,
        "slot-list",
        "needs \"slots\" (or Eos-style \"params\")",
        None,
        None,
    );
    None
}

fn range(spec: &AttributeSpec, slot: &Value) -> (Value, Value) {
    (
        field(slot, "min").unwrap_or(&spec.min).clone(),
        field(slot, "max").unwrap_or(&spec.max).clone(),
    )
}

/// Create editable native rows when a draft first edits an Eos mode. Keep
/// the original legacy fields; the native array takes precedence on reload.
pub fn editable_slots(mode: &mut Value) -> Option<&mut Vec<Value>> {
    if !mode.is_object() {
        return None;
    }
    if !mode["slots"].is_array() {
        let rows = raw_slots(mode, &mut Diagnostics::default())
            .unwrap_or_default()
            .into_iter()
            .map(|slot| {
                let spec = parameter_spec(slot.param().unwrap_or(""));
                let (min, max) = range(&spec, &slot.json);
                let mut row = slot.json.as_object().cloned().unwrap_or_default();
                if let Some(ch) = slot.coarse.value() {
                    row.insert("ch".into(), ch);
                }
                row.insert("bits".into(), json!(slot.bits));
                if let Some(fine) = slot.fine.value() {
                    row.insert("fine".into(), fine);
                }
                row.insert("min".into(), min);
                row.insert("max".into(), max);
                Value::Object(row)
            })
            .collect();
        mode["slots"] = Value::Array(rows);
    }
    mode["slots"].as_array_mut()
}

fn validate_runtime(
    slots: &[RawSlot],
    footprint: f64,
    bicolour: bool,
    diagnostics: &mut Diagnostics<'_>,
) {
    use IssueSource::Runtime;
    let mut used = BTreeMap::new();
    for (index, slot) in slots.iter().enumerate() {
        let param_value = slot.json.get("param");
        let param = js_string(param_value);
        let location = Some((index, &slot.coarse));
        if slot.param().is_none() {
            diagnostics.push(
                Runtime,
                "parameter-required",
                "a slot has no param",
                Some((index, &Offset::Missing)),
                Some("param"),
            );
        }
        // JS does not reject a valid integer coarse offset against a NaN footprint.
        let maximum = if footprint.is_nan() {
            f64::INFINITY
        } else {
            footprint
        };
        if slot.coarse.in_range(maximum).is_none() {
            let end = if footprint.is_nan() {
                "NaN".into()
            } else {
                Offset::from_number(footprint).text()
            };
            diagnostics.push(
                Runtime,
                "offset-range",
                format!("slot {param} ch {} is outside 1..{end}", slot.coarse.text()),
                location,
                Some("ch"),
            );
        }
        if let Some(points) = field(&slot.json, "points") {
            let full = if slot.bits == 16 { 65535 } else { 255 };
            let valid = points.as_array().filter(|p| {
                p.len() >= 2
                    && p.iter().all(|q| {
                        q.as_array().is_some_and(|q| {
                            q.len() == 2
                                && q[0].as_f64().is_some()
                                && q[1]
                                    .as_f64()
                                    .is_some_and(|y| (0.0..=f64::from(full)).contains(&y))
                        })
                    })
            });
            match valid {
                None => diagnostics.push(
                    Runtime,
                    "curve-points",
                    format!(
                        "slot {param} \"points\" needs two or more [value, DMX 0-{full}] pairs"
                    ),
                    location,
                    Some("points"),
                ),
                Some(pts) if pts.windows(2).any(|p| p[1][0].as_f64() <= p[0][0].as_f64()) => {
                    diagnostics.push(
                        Runtime,
                        "curve-order",
                        format!("slot {param} \"points\" values must rise"),
                        location,
                        Some("points"),
                    )
                }
                _ => (),
            }
        }
        let offsets = [("ch", &slot.coarse), ("fine", &slot.fine)];
        for &(name, offset) in &offsets[..if slot.bits == 16 { 2 } else { 1 }] {
            let Some(key) = offset.key() else { continue };
            if let Some(previous) = used.insert(key, param.clone()) {
                diagnostics.push(
                    Runtime,
                    "offset-conflict",
                    format!(
                        "ch {} is used by both {previous} and {param}",
                        offset.text()
                    ),
                    Some((index, offset)),
                    Some(name),
                );
            }
        }
    }
    let has = |p| slots.iter().any(|slot| slot.param() == Some(p));
    if bicolour && !(has("warm") && has("cool")) {
        diagnostics.push(
            Runtime,
            "bicolour-slots",
            "\"bicolour\" needs a warm and a cool slot",
            None,
            Some("bicolour"),
        );
    }
    if !bicolour && (has("warm") || has("cool")) {
        diagnostics.push(
            Runtime,
            "bicolour-required",
            "warm/cool slots need \"bicolour\": { \"warm\": K, \"cool\": K }",
            None,
            Some("bicolour"),
        );
    }
}

fn add_mapping(slots: &mut [PhysicalSlot], offset: &Offset, role: SlotRole, mapping: &Mapping) {
    if let Some(index) = offset.in_range(slots.len() as f64) {
        let slot = &mut slots[index - 1];
        slot.mappings.push(Mapping {
            role,
            ..mapping.clone()
        });
        slot.role = if slot.mappings.len() == 1 {
            role
        } else {
            SlotRole::Conflict
        };
    }
}

fn physical_slots(
    raw_slots: &[RawSlot],
    footprint: f64,
    count: usize,
    diagnostics: &mut Diagnostics<'_>,
) -> (Vec<PhysicalSlot>, Vec<Mapping>) {
    use IssueSource::Authoring;
    let mut slots: Vec<_> = (1..=count)
        .map(|offset| PhysicalSlot {
            offset,
            role: SlotRole::Reserved,
            mappings: Vec::new(),
        })
        .collect();
    let mut encoded = Vec::new();
    for (index, slot) in raw_slots.iter().enumerate() {
        let Some(param) = slot.param() else { continue };
        let location = Some((index, &slot.coarse));
        let maximum = if footprint.is_nan() {
            f64::INFINITY
        } else {
            footprint
        };
        if slot.bits == 16 && slot.fine.in_range(maximum).is_none() {
            diagnostics.push(
                Authoring,
                "fine-range",
                format!(
                    "slot {param} fine offset must fit in 1..{}",
                    Offset::from_number(footprint).text()
                ),
                location,
                Some("fine"),
            );
        }
        let (role, bits, encoding) = if let Some(fixed) = field(&slot.json, "fixed") {
            if slot.bits == 16
                || !fixed
                    .as_f64()
                    .is_some_and(|n| n.fract() == 0.0 && (0.0..=255.0).contains(&n))
            {
                diagnostics.push(
                    Authoring,
                    "fixed-byte",
                    format!("slot {param} fixed must be a single DMX byte (0–255)"),
                    location,
                    Some("fixed"),
                );
            }
            (
                SlotRole::Fixed,
                8,
                Encoding::Fixed {
                    fixed: fixed.clone(),
                },
            )
        } else {
            let spec = parameter_spec(param);
            let (min, max) = range(&spec, &slot.json);
            if !min
                .as_f64()
                .zip(max.as_f64())
                .is_some_and(|(lo, hi)| lo <= hi)
            {
                diagnostics.push(
                    Authoring,
                    "parameter-range",
                    format!("slot {param} needs a finite, ordered range"),
                    location,
                    Some("range"),
                );
            }
            let (home, home_source) = if let Some(home) = field(&slot.json, "home") {
                if home
                    .as_f64()
                    .is_none_or(|n| n < numeric(Some(&min)) || n > numeric(Some(&max)))
                {
                    diagnostics.push(
                        Authoring,
                        "parameter-home",
                        format!("slot {param} explicit home must be inside its range"),
                        location,
                        Some("home"),
                    );
                }
                (home.clone(), HomeSource::Slot)
            } else if !spec.home.is_null() {
                (spec.home, HomeSource::Parameter)
            } else {
                (min.clone(), HomeSource::RangeMinimum)
            };
            let role = if slot.bits == 16 {
                SlotRole::Coarse
            } else {
                SlotRole::Mapped
            };
            (
                role,
                slot.bits,
                Encoding::Parameter {
                    fine: slot.fine.value(),
                    unit: spec.unit,
                    min,
                    max,
                    home,
                    home_source,
                    invert: field(&slot.json, "invert").cloned(),
                    points: field(&slot.json, "points").cloned(),
                },
            )
        };
        let mapping = Mapping {
            index,
            param: param.into(),
            coarse: slot.coarse.value(),
            bits,
            role,
            encoding,
        };
        add_mapping(&mut slots, &slot.coarse, role, &mapping);
        if !matches!(role, SlotRole::Fixed) {
            if slot.bits == 16 {
                add_mapping(&mut slots, &slot.fine, SlotRole::Fine, &mapping);
            }
            encoded.push(mapping);
        }
    }
    (slots, encoded)
}

fn logical_capabilities(
    raw_slots: &[RawSlot],
    encoded: &[Mapping],
    bicolour: Option<(f64, f64)>,
) -> Vec<Capability> {
    let mut ids = Vec::new();
    let mut include = |id: String| {
        if !ids.contains(&id) {
            ids.push(id);
        }
    };
    include("intensity".into());
    for slot in raw_slots
        .iter()
        .filter(|s| field(&s.json, "fixed").is_none())
    {
        if let Some(param) = slot.param() {
            include(
                if ["warm", "cool"].contains(&param) {
                    "cct"
                } else {
                    param
                }
                .into(),
            );
        }
    }
    if raw_slots
        .iter()
        .any(|s| s.param().is_some_and(|p| EMITTERS.contains(&p)))
    {
        for id in ["cct", "tint", "hue", "sat"] {
            include(id.into());
        }
    }
    let maps = |name| encoded.iter().any(|m| m.param == name);
    // The same gamut-presence test as colour.js: CCT, hue or a full RGB triad.
    if maps("hue")
        || maps("cct")
        || bicolour.is_some()
        || ["red", "green", "blue"].into_iter().all(maps)
    {
        include("x".into());
        include("y".into());
    }
    ids.into_iter()
        .map(|id| {
            let mut spec = parameter_spec(&id);
            let mappings = encoded.iter().filter(|m| m.param == id).collect::<Vec<_>>();
            let values = mappings
                .iter()
                .filter_map(|m| match &m.encoding {
                    Encoding::Parameter { min, max, home, .. } => Some((min, max, home)),
                    _ => None,
                })
                .collect::<Vec<_>>();
            if let Some(&(lo, hi, home)) = values.first() {
                let equal = |a: &Value, b: &Value| match (a.as_f64(), b.as_f64()) {
                    (Some(a), Some(b)) => a == b,
                    _ => a == b,
                };
                if values
                    .iter()
                    .all(|(min, max, _)| equal(lo, min) && equal(hi, max))
                {
                    spec.min = lo.clone();
                    spec.max = hi.clone();
                }
                if values.iter().all(|(_, _, h)| equal(home, h)) {
                    spec.home = home.clone();
                }
            } else if id == "cct" {
                if let Some((warm, cool)) = bicolour {
                    let min = if warm.is_nan() || cool.is_nan() {
                        f64::NAN
                    } else {
                        warm.min(cool)
                    };
                    let max = if warm.is_nan() || cool.is_nan() {
                        f64::NAN
                    } else {
                        warm.max(cool)
                    };
                    spec.min = json!(min);
                    spec.max = json!(max);
                }
            }
            let mut offsets = mappings
                .iter()
                .map(|m| m.coarse.clone().unwrap_or(Value::Null))
                .collect::<Vec<_>>();
            // Malformed offsets still carry a diagnostic. Give them a
            // deterministic position without a non-transitive NaN comparison.
            let sort_offset = |value: &Value| {
                let n = numeric(Some(value));
                if n.is_nan() {
                    f64::INFINITY
                } else {
                    n
                }
            };
            offsets.sort_by(|a, b| sort_offset(a).total_cmp(&sort_offset(b)));
            Capability {
                spec,
                offsets,
                derived: mappings.is_empty(),
            }
        })
        .collect()
}

/// Inspect native `slots` or legacy Eos `params` without modifying `raw`.
/// Accepts JSON; callers must check `issues` before treating a mode as valid.
pub fn describe_mode(raw: &Value, where_: &str) -> ModeDescription {
    let mut diagnostics = Diagnostics {
        place: where_,
        ..Default::default()
    };
    if !(raw.is_object() || raw.is_array()) {
        diagnostics.push(
            IssueSource::Runtime,
            "mode-object",
            "not an object",
            None,
            None,
        );
        return ModeDescription {
            issues: diagnostics.issues,
            ..Default::default()
        };
    }
    let Some(raw_slots) = raw_slots(raw, &mut diagnostics) else {
        return ModeDescription {
            issues: diagnostics.issues,
            ..Default::default()
        };
    };
    let requested = numeric(raw.get("footprint"));
    let footprint = if requested != 0.0 && !requested.is_nan() {
        requested
    } else {
        raw_slots.iter().fold(0.0_f64, |end, slot| {
            let offset = if slot.bits == 16 {
                &slot.fine
            } else {
                &slot.coarse
            }
            .number();
            if end.is_nan() || offset.is_nan() {
                f64::NAN
            } else {
                end.max(offset)
            }
        })
    };
    let bicolour = raw
        .get("bicolour")
        .filter(|v| truthy(v))
        .map(|bi| (numeric(bi.get("warm")), numeric(bi.get("cool"))));
    validate_runtime(&raw_slots, footprint, bicolour.is_some(), &mut diagnostics);
    let valid = footprint.fract() == 0.0 && (1.0..=DMX_SLOTS as f64).contains(&footprint);
    if !valid
        || (field(raw, "footprint").is_some() && (requested.fract() != 0.0 || requested < 1.0))
    {
        diagnostics.push(
            IssueSource::Authoring,
            "footprint-range",
            format!("footprint must be a whole number from 1 to {DMX_SLOTS}"),
            None,
            Some("footprint"),
        );
    }
    let (slots, encoded) = physical_slots(
        &raw_slots,
        footprint,
        if valid { footprint as usize } else { 0 },
        &mut diagnostics,
    );
    if bicolour.is_some_and(|(warm, cool)| {
        !warm.is_finite() || !cool.is_finite() || warm <= 0.0 || cool <= warm
    }) {
        diagnostics.push(
            IssueSource::Authoring,
            "bicolour-range",
            "warm/cool endpoints must be positive and ordered in Kelvin",
            None,
            Some("bicolour"),
        );
    }
    ModeDescription {
        footprint: footprint.is_finite().then_some(footprint),
        slots,
        attributes: logical_capabilities(&raw_slots, &encoded, bicolour),
        issues: diagnostics.issues,
    }
}
