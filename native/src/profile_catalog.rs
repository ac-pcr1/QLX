//! Inactive show-local catalog. The caller supplies active profiles by
//! reference; the only path this module writes is the derived sidecar.
use crate::profile::{describe_mode, IssueSource};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;
use tempfile::NamedTempFile;
use uuid::Uuid;

pub type Profiles = Map<String, Value>;

// Match the existing single-writer service: serialize save compare-and-write
// across Rust handles in this process, without requiring the UI to lock.
static WRITER: Mutex<()> = Mutex::new(());

#[derive(Debug, Serialize)]
pub struct Catalog<'a> {
    pub active: &'a Profiles,
    pub drafts: Profiles,
    pub bases: Map<String, Value>,
}

#[derive(Debug, Serialize)]
pub struct Revision {
    pub id: String,
    pub revision: String,
    pub at: String,
    pub base: Option<String>,
    pub profile: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FailureCode {
    Invalid,
    StaleProfile,
    StaleDraft,
    Storage,
}

#[derive(Debug, Serialize)]
pub struct CatalogFailure {
    pub code: FailureCode,
    pub message: &'static str,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub issues: Vec<DraftIssue>,
}

impl CatalogFailure {
    fn new(code: FailureCode, message: &'static str) -> Self {
        Self {
            code,
            message,
            issues: Vec::new(),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct DraftIssue {
    pub code: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<IssueSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset: Option<Value>,
}

impl DraftIssue {
    fn shape(field: &'static str, message: &'static str, mode: Option<&str>) -> Self {
        Self {
            code: field,
            message: message.into(),
            field: Some(field),
            mode: mode.map(str::to_owned),
            source: None,
            index: None,
            offset: None,
        }
    }
}

fn valid_id(id: &str, mode: bool) -> bool {
    (1..=80).contains(&id.len())
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c) || mode && c == b'+')
        && !["constructor", "prototype", "__proto__"]
            .iter()
            .any(|name| id.eq_ignore_ascii_case(name))
}

// JSON.stringify enumerates canonical array-index keys first, in numeric order.
fn entries(object: &Profiles) -> Vec<(&String, &Value)> {
    let mut entries: Vec<_> = object.iter().collect();
    entries.sort_by_key(|(key, _)| {
        key.parse::<u32>()
            .ok()
            .filter(|n| *n < u32::MAX && n.to_string() == **key)
            .unwrap_or(u32::MAX)
    });
    entries
}

// The web editor's revision tokens use the ECMAScript JSON.stringify spelling
// of the original profile, not a sorted canonical JSON or a normalized mode.
fn stringify(value: &Value, out: &mut String) {
    match value {
        Value::Object(object) => {
            out.push('{');
            for (index, (key, value)) in entries(object).into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                out.push_str(&json!(key).to_string());
                out.push(':');
                stringify(value, out);
            }
            out.push('}');
        }
        Value::Array(values) => {
            out.push('[');
            for (index, value) in values.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                stringify(value, out);
            }
            out.push(']');
        }
        Value::Number(number) => match number.as_f64() {
            Some(0.0) => out.push('0'),
            Some(n) => out.push_str(ryu_js::Buffer::new().format_finite(n)),
            None => out.push_str("null"),
        },
        other => out.push_str(&other.to_string()),
    }
}

fn compact(value: &Value) -> String {
    let mut output = String::new();
    stringify(value, &mut output);
    output
}

fn truthy(value: &&Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => false,
        Value::String(s) => !s.is_empty(),
        Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.0),
        _ => true,
    }
}

/// SHA-256 token shared with the JS Phase 2 catalog for the same parsed JSON.
pub fn profile_base(profile: Option<&Value>) -> Option<String> {
    profile
        .filter(truthy)
        .map(|p| format!("{:x}", Sha256::digest(compact(p))))
}

fn strict_equal(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (Some(Value::Number(a)), Some(Value::Number(b))) => a.as_f64() == b.as_f64(),
        (Some(Value::Array(_) | Value::Object(_)), _) => false,
        _ => a == b,
    }
}

fn offending_part<'a>(
    mode: &'a Value,
    index: Option<usize>,
    field: Option<&str>,
) -> Option<&'a Value> {
    match index {
        Some(i) => mode
            .get("slots")
            .filter(truthy)
            .or_else(|| mode.get("params"))?
            .get(i),
        None => mode.get(field?),
    }
}

/// Validate without changing the raw draft. An authoring problem in a legacy
/// mode is tolerated only if its offending row or field and footprint are unchanged.
pub fn draft_issues(id: &str, profile: &Value, active: Option<&Value>) -> Vec<DraftIssue> {
    let active = active.filter(truthy);
    let mut issues = Vec::new();
    if active.is_none() && !valid_id(id, false) {
        issues.push(DraftIssue::shape("id", "Use a profile ID starting with a letter or digit (letters, digits, dot, dash, or underscore).", None));
    }
    if !profile.is_object() {
        issues.push(DraftIssue::shape(
            "profile",
            "A profile definition is required.",
            None,
        ));
        return issues;
    }
    let name = profile.get("name");
    let valid_name = name.and_then(Value::as_str).is_some_and(|s| {
        !s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
            .is_empty()
            && s.encode_utf16().count() <= 120
    });
    if !valid_name && !active.is_some_and(|a| strict_equal(name, a.get("name"))) {
        issues.push(DraftIssue::shape(
            "name",
            "Enter a profile name of 1–120 characters.",
            None,
        ));
    }
    let Some(modes) = profile
        .get("modes")
        .and_then(Value::as_object)
        .filter(|m| !m.is_empty())
    else {
        issues.push(DraftIssue::shape(
            "modes",
            "A profile needs at least one mode.",
            None,
        ));
        return issues;
    };
    for (mode, raw) in entries(modes) {
        let old = active
            .and_then(|p| p.get("modes")?.get(mode))
            .filter(truthy);
        if old.is_none() && !valid_id(mode, true) {
            issues.push(DraftIssue::shape(
                "mode-id",
                "Use a mode ID starting with a letter or digit.",
                (!mode.is_empty()).then_some(mode),
            ));
        }
        let old_issues = old
            .map(|old| describe_mode(old, "mode").issues)
            .unwrap_or_default();
        for problem in describe_mode(raw, mode).issues {
            if problem.source == IssueSource::Authoring
                && old.is_some_and(|old| {
                    old_issues.iter().any(|p| {
                        p.code == problem.code
                            && p.index == problem.index
                            && p.field == problem.field
                    }) && strict_equal(old.get("footprint"), raw.get("footprint"))
                        && offending_part(old, problem.index, problem.field).map(compact)
                            == offending_part(raw, problem.index, problem.field).map(compact)
                })
            {
                continue;
            }
            issues.push(DraftIssue {
                code: problem.code,
                message: problem.message,
                field: problem.field,
                mode: Some(mode.clone()),
                source: Some(problem.source),
                index: problem.index,
                offset: problem.offset,
            });
        }
    }
    issues
}

pub struct ProfileCatalog {
    sidecar: PathBuf,
}

impl ProfileCatalog {
    /// Use the same `<show-base>.profile-drafts.json` beside the show as JS.
    pub fn for_show(show: &Path) -> Self {
        let mut name = show.file_name().unwrap_or(show.as_os_str()).to_os_string();
        if let Some(text) = name.to_str() {
            let lower = text.to_ascii_lowercase();
            if let Some(suffix) = [".qlx.json", ".json"]
                .into_iter()
                .find(|s| lower.ends_with(s))
            {
                name = text[..text.len() - suffix.len()].into();
            }
        }
        name.push(".profile-drafts.json");
        Self {
            sidecar: show.with_file_name(name),
        }
    }

    pub fn sidecar_path(&self) -> &Path {
        &self.sidecar
    }

    fn read(&self) -> io::Result<Profiles> {
        let file = match fs::File::open(&self.sidecar) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Map::new()),
            Err(error) => return Err(error),
        };
        let mut raw: Value = serde_json::from_reader(io::BufReader::new(file))?;
        match raw.get_mut("revisions").map(Value::take) {
            Some(Value::Object(revisions)) => Ok(revisions),
            _ => Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Invalid profile revision store",
            )),
        }
    }

    pub fn list<'a>(&self, active: &'a Profiles) -> Result<Catalog<'a>, CatalogFailure> {
        let drafts = self.read().map_err(|_| {
            CatalogFailure::new(
                FailureCode::Storage,
                "INACTIVE PROFILE REVISIONS COULD NOT BE READ",
            )
        })?;
        let bases = entries(active)
            .into_iter()
            .map(|(id, raw)| (id.clone(), json!(profile_base(Some(raw)))))
            .collect();
        Ok(Catalog {
            active,
            drafts,
            bases,
        })
    }

    pub fn save(&self, active: &Profiles, request: &Value) -> Result<Revision, CatalogFailure> {
        let Some(id) = request["id"].as_str() else {
            return Err(CatalogFailure::new(
                FailureCode::Invalid,
                "PROFILE ID REQUIRED",
            ));
        };
        let current = active.get(id);
        let base = profile_base(current);
        if request.get("base") != Some(&json!(base)) {
            return Err(CatalogFailure::new(
                FailureCode::StaleProfile,
                "ACTIVE PROFILE CHANGED. REOPEN IT BEFORE SAVING.",
            ));
        }
        let profile = &request["profile"];
        let issues = draft_issues(id, profile, current);
        if !issues.is_empty() {
            return Err(CatalogFailure {
                code: FailureCode::Invalid,
                message: "PROFILE NEEDS CORRECTIONS",
                issues,
            });
        }
        let storage = |_| {
            CatalogFailure::new(
                FailureCode::Storage,
                "INACTIVE PROFILE REVISION WAS NOT SAVED",
            )
        };
        let _lock = WRITER.lock().map_err(|_| storage(()))?;
        let mut revisions = self.read().map_err(|_| storage(()))?;
        let latest = revisions
            .get(id)
            .and_then(|saved| saved.get("revision"))
            .unwrap_or(&Value::Null);
        if request.get("expected") != Some(latest) {
            return Err(CatalogFailure::new(
                FailureCode::StaleDraft,
                "ANOTHER PROFILE REVISION WAS SAVED. REOPEN IT.",
            ));
        }
        let at: DateTime<Utc> = SystemTime::now().into();
        let revision = Revision {
            id: id.into(),
            revision: Uuid::new_v4().to_string(),
            at: at.to_rfc3339_opts(SecondsFormat::Millis, true),
            base,
            profile: profile.clone(),
        };
        revisions.insert(id.into(), json!(revision));
        self.write(&revisions).map_err(|_| storage(()))?;
        Ok(revision)
    }

    fn write(&self, revisions: &Profiles) -> io::Result<()> {
        let parent = self
            .sidecar
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        fs::create_dir_all(parent)?;
        let mut temp = NamedTempFile::new_in(parent)?;
        serde_json::to_writer_pretty(&mut temp, &json!({ "revisions": revisions }))?;
        temp.write_all(b"\n")?;
        temp.as_file().sync_all()?;
        temp.persist(&self.sidecar)?;
        Ok(())
    }
}
