//! Native Patch review and atomic apply.
//!
//! Translates mode-relative slots into absolute universe addresses, reviews every
//! primary and additional (`also`) placement affected by a mode change, blocks
//! overlaps / universe boundaries / stale confirmations, and commits a confirmed
//! change atomically (validate → write → swap). sACN observation never allocates
//! Patch; this module only mutates show documents when apply succeeds.

use crate::profile::{describe_mode, Capability};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const UNIVERSE_SLOTS: usize = 512;
const REVIEW_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_REVIEWS: usize = 80;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ProblemCode {
    Mode,
    Move,
    FixtureId,
    Universe,
    Boundary,
    Overlap,
    Show,
    NoChange,
    StaleReview,
    StaleProfile,
    StaleShow,
    ConfirmationRequired,
    Storage,
    Input,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Problem {
    pub code: ProblemCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixture: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<usize>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Placement {
    pub universe: u32,
    pub address: u32,
    /// Zero-based placement index: 0 = primary, 1+ = `also` entries.
    #[serde(default)]
    pub index: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AbsoluteSlot {
    pub universe: u32,
    pub address: u32,
    /// One-based mode-relative offset.
    pub offset: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PlacementImpact {
    pub id: String,
    pub index: usize,
    pub universe: u32,
    pub address: u32,
    pub end: u32,
    pub footprint: usize,
    pub issues: Vec<Problem>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AffectedFixture {
    pub id: String,
    pub label: String,
    pub mode: String,
    pub candidate: bool,
    pub before: Vec<Placement>,
    pub placements: Vec<PlacementImpact>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GridCell {
    pub address: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offset: Option<usize>,
    pub owners: Vec<String>,
    pub out: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GridExcerpt {
    pub fixture: Option<String>,
    pub universe: u32,
    pub start: u32,
    pub cells: Vec<GridCell>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CandidateFixture {
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
    pub space: String,
    pub universe: u32,
    pub address: u32,
    #[serde(default)]
    pub also: Vec<Placement>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PlacementMove {
    pub fixture: String,
    pub index: usize,
    pub universe: u32,
    pub address: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PatchRequest {
    pub profile: String,
    pub mode: String,
    /// Draft mode document (native slots or Eos params). Required.
    pub draft_mode: Value,
    /// Optional fingerprint of the previously reviewed/saved inactive revision.
    #[serde(default)]
    pub revision: Option<String>,
    /// Fingerprint of the active mode that the revision was based on (stale-profile).
    #[serde(default)]
    pub mode_base: Option<String>,
    #[serde(default)]
    pub candidate: Option<CandidateFixture>,
    #[serde(default)]
    pub moves: Vec<PlacementMove>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StoredReviewRecord {
    pub token: String,
    pub show_seq: u64,
    pub disk: String,
    pub session: Option<String>,
    pub request: PatchRequest,
    pub next: Value,
    pub expires_at_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PatchStoreSnapshot {
    pub show_seq: u64,
    pub reviews: Vec<StoredReviewRecord>,
}

#[derive(Clone, Debug, Serialize)]
pub struct PatchPlan {
    pub problems: Vec<Problem>,
    pub affected: Vec<AffectedFixture>,
    pub footprint: Option<usize>,
    pub attributes: Vec<Capability>,
    pub unchanged_modes: Vec<String>,
    pub changed: bool,
    pub grid: Option<GridExcerpt>,
    /// Present only when planning succeeded with no problems.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<Value>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ReviewResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    pub problems: Vec<Problem>,
    pub affected: Vec<AffectedFixture>,
    pub footprint: Option<usize>,
    pub attributes: Vec<Capability>,
    pub unchanged_modes: Vec<String>,
    pub changed: bool,
    pub grid: Option<GridExcerpt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at_ms: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ApplyResponse {
    pub ok: bool,
    pub problems: Vec<Problem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doc: Option<Value>,
}

#[derive(Clone)]
struct ReviewRecord {
    show_seq: u64,
    disk: String,
    session: Option<String>,
    request: PatchRequest,
    next: Value,
    expires: Instant,
}

/// In-memory Patch review service: review issues a short-lived token; apply
/// revalidates and commits atomically when `confirmed` is true.
pub struct PatchService {
    reviews: HashMap<String, ReviewRecord>,
    show_seq: u64,
    now: Instant,
}

impl Default for PatchService {
    fn default() -> Self {
        Self::new()
    }
}

impl PatchService {
    pub fn new() -> Self {
        Self {
            reviews: HashMap::new(),
            show_seq: 1,
            now: Instant::now(),
        }
    }

    pub fn show_seq(&self) -> u64 {
        self.show_seq
    }

    pub fn bump_show_seq(&mut self) {
        self.show_seq = self.show_seq.saturating_add(1);
    }

    /// Advance the service clock (tests). Production uses wall Instant::now().
    pub fn set_now_for_test(&mut self, now: Instant) {
        self.now = now;
    }

    pub fn export_store(&self) -> PatchStoreSnapshot {
        let reviews = self
            .reviews
            .iter()
            .map(|(token, record)| StoredReviewRecord {
                token: token.clone(),
                show_seq: record.show_seq,
                disk: record.disk.clone(),
                session: record.session.clone(),
                request: record.request.clone(),
                next: record.next.clone(),
                expires_at_ms: instant_epoch_ms(record.expires),
            })
            .collect();
        PatchStoreSnapshot {
            show_seq: self.show_seq,
            reviews,
        }
    }

    pub fn restore_from_store(
        &mut self,
        show_seq: u64,
        reviews: impl IntoIterator<Item = StoredReviewRecord>,
    ) -> Result<(), String> {
        self.show_seq = show_seq;
        self.reviews.clear();
        let wall_now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        for record in reviews {
            let expires = if record.expires_at_ms > wall_now {
                self.now + Duration::from_millis(record.expires_at_ms - wall_now)
            } else {
                self.now
            };
            self.reviews.insert(
                record.token,
                ReviewRecord {
                    show_seq: record.show_seq,
                    disk: record.disk,
                    session: record.session,
                    request: record.request,
                    next: record.next,
                    expires,
                },
            );
        }
        self.expire();
        Ok(())
    }

    pub fn review(
        &mut self,
        doc: &Value,
        disk_fingerprint: &str,
        request: PatchRequest,
        session: Option<&str>,
    ) -> ReviewResponse {
        self.expire();
        let plan = plan_profile_patch(doc, &request);
        let mut problems = plan.problems.clone();

        if let Some(base) = request.mode_base.as_deref() {
            let active = doc
                .get("profiles")
                .and_then(|p| p.get(&request.profile))
                .and_then(|p| p.get("modes"))
                .and_then(|m| m.get(&request.mode));
            match active {
                Some(mode) if fingerprint_json(mode) == base => {}
                Some(_) => problems.push(Problem {
                    code: ProblemCode::StaleProfile,
                    message: "Active mode changed since this revision was saved".into(),
                    fixture: None,
                    index: None,
                }),
                None => problems.push(Problem {
                    code: ProblemCode::Mode,
                    message: format!(
                        "No active profile {} mode {}",
                        request.profile, request.mode
                    ),
                    fixture: None,
                    index: None,
                }),
            }
        }

        if !problems.is_empty() || plan.next.is_none() || !plan.changed {
            if problems.is_empty() && !plan.changed {
                problems.push(Problem {
                    code: ProblemCode::NoChange,
                    message: "Reviewed mode and placements already match the active show".into(),
                    fixture: None,
                    index: None,
                });
            }
            return ReviewResponse {
                ok: false,
                token: None,
                problems,
                affected: plan.affected,
                footprint: plan.footprint,
                attributes: plan.attributes,
                unchanged_modes: plan.unchanged_modes,
                changed: plan.changed,
                grid: plan.grid,
                expires_at_ms: None,
            };
        }

        let next = plan.next.expect("checked");
        if let Err(show_problems) = validate_patch_show(&next) {
            return ReviewResponse {
                ok: false,
                token: None,
                problems: show_problems,
                affected: plan.affected,
                footprint: plan.footprint,
                attributes: plan.attributes,
                unchanged_modes: plan.unchanged_modes,
                changed: plan.changed,
                grid: plan.grid,
                expires_at_ms: None,
            };
        }

        let token = mint_token();
        let expires = self.now + REVIEW_TTL;
        self.reviews.insert(
            token.clone(),
            ReviewRecord {
                show_seq: self.show_seq,
                disk: disk_fingerprint.to_string(),
                session: session.map(str::to_string),
                request,
                next,
                expires,
            },
        );
        while self.reviews.len() > MAX_REVIEWS {
            if let Some(oldest) = self
                .reviews
                .iter()
                .min_by_key(|(_, r)| r.expires)
                .map(|(k, _)| k.clone())
            {
                self.reviews.remove(&oldest);
            } else {
                break;
            }
        }

        ReviewResponse {
            ok: true,
            token: Some(token),
            problems: vec![],
            affected: plan.affected,
            footprint: plan.footprint,
            attributes: plan.attributes,
            unchanged_modes: plan.unchanged_modes,
            changed: true,
            grid: plan.grid,
            expires_at_ms: Some(instant_epoch_ms(expires)),
        }
    }

    pub fn apply(
        &mut self,
        doc: &Value,
        disk_fingerprint: &str,
        token: &str,
        confirmed: bool,
        session: Option<&str>,
    ) -> ApplyResponse {
        self.expire();
        // One-shot: any apply attempt consumes the token (matches Look Phase 3).
        let Some(record) = self.reviews.remove(token) else {
            return ApplyResponse {
                ok: false,
                problems: vec![Problem {
                    code: ProblemCode::StaleReview,
                    message: "Review token is missing, used, or expired".into(),
                    fixture: None,
                    index: None,
                }],
                doc: None,
            };
        };
        if !confirmed {
            return ApplyResponse {
                ok: false,
                problems: vec![Problem {
                    code: ProblemCode::ConfirmationRequired,
                    message: "Apply requires confirmed: true after an explicit review".into(),
                    fixture: None,
                    index: None,
                }],
                doc: None,
            };
        }

        if record.expires <= self.now {
            return ApplyResponse {
                ok: false,
                problems: vec![Problem {
                    code: ProblemCode::StaleReview,
                    message: "Review token expired; request a fresh review".into(),
                    fixture: None,
                    index: None,
                }],
                doc: None,
            };
        }
        if record.show_seq != self.show_seq {
            return ApplyResponse {
                ok: false,
                problems: vec![Problem {
                    code: ProblemCode::StaleShow,
                    message: "Show changed since this review; request a fresh review".into(),
                    fixture: None,
                    index: None,
                }],
                doc: None,
            };
        }
        if record.disk != disk_fingerprint {
            return ApplyResponse {
                ok: false,
                problems: vec![Problem {
                    code: ProblemCode::StaleShow,
                    message: "On-disk show fingerprint changed since this review".into(),
                    fixture: None,
                    index: None,
                }],
                doc: None,
            };
        }
        if record.session.as_deref() != session {
            return ApplyResponse {
                ok: false,
                problems: vec![Problem {
                    code: ProblemCode::StaleReview,
                    message: "Setup session does not match the review token".into(),
                    fixture: None,
                    index: None,
                }],
                doc: None,
            };
        }

        let plan = plan_profile_patch(doc, &record.request);
        if !plan.problems.is_empty() || plan.next.is_none() || !plan.changed {
            return ApplyResponse {
                ok: false,
                problems: if plan.problems.is_empty() {
                    vec![Problem {
                        code: ProblemCode::StaleReview,
                        message: "Reviewed change no longer applies to the current show".into(),
                        fixture: None,
                        index: None,
                    }]
                } else {
                    plan.problems
                },
                doc: None,
            };
        }
        let next = plan.next.unwrap();
        if let Err(show_problems) = validate_patch_show(&next) {
            return ApplyResponse {
                ok: false,
                problems: show_problems,
                doc: None,
            };
        }
        // Atomic commit for in-memory path: caller persists `doc` then bumps seq.
        self.show_seq = self.show_seq.saturating_add(1);
        ApplyResponse {
            ok: true,
            problems: vec![],
            doc: Some(next),
        }
    }

    fn expire(&mut self) {
        let now = self.now;
        self.reviews.retain(|_, r| r.expires > now);
    }
}

/// Absolute addresses for every slot of a placement: `start + offset - 1`.
pub fn absolute_slots(placement: &Placement, footprint: usize) -> Vec<AbsoluteSlot> {
    (1..=footprint)
        .map(|offset| AbsoluteSlot {
            universe: placement.universe,
            address: placement.address + offset as u32 - 1,
            offset,
        })
        .collect()
}

/// Primary plus each `also` site on a fixture object.
pub fn fixture_placements(fixture: &Value) -> Result<Vec<Placement>, Problem> {
    let universe = as_u32(fixture.get("universe")).ok_or_else(|| Problem {
        code: ProblemCode::Input,
        message: "Fixture universe must be a positive integer".into(),
        fixture: fixture
            .get("id")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        index: Some(0),
    })?;
    let address = as_u32(fixture.get("address")).ok_or_else(|| Problem {
        code: ProblemCode::Input,
        message: "Fixture address must be a positive integer".into(),
        fixture: None,
        index: Some(0),
    })?;
    let mut out = vec![Placement {
        universe,
        address,
        index: 0,
    }];
    if let Some(also) = fixture.get("also") {
        if !also.is_array() {
            return Err(Problem {
                code: ProblemCode::Input,
                message: "Fixture also must be a list of addresses".into(),
                fixture: None,
                index: None,
            });
        }
        for (i, entry) in also.as_array().unwrap().iter().enumerate() {
            let (u, a) = parse_also(entry).ok_or_else(|| Problem {
                code: ProblemCode::Input,
                message: format!("Invalid also entry at index {}", i + 1),
                fixture: None,
                index: Some(i + 1),
            })?;
            out.push(Placement {
                universe: u,
                address: a,
                index: i + 1,
            });
        }
    }
    Ok(out)
}

fn parse_also(entry: &Value) -> Option<(u32, u32)> {
    if let Some(s) = entry.as_str() {
        let (u, a) = s.split_once('/')?;
        return Some((u.parse().ok()?, a.parse().ok()?));
    }
    Some((
        as_u32(entry.get("universe"))?,
        as_u32(entry.get("address"))?,
    ))
}

/// Pure planner: builds the next show document or returns structured problems.
pub fn plan_profile_patch(doc: &Value, request: &PatchRequest) -> PatchPlan {
    let location = format!("{}/{}", request.profile, request.mode);
    let described = describe_mode(&request.draft_mode, &location);
    let mut problems = Vec::new();
    let footprint = match described.footprint {
        Some(n) if n.fract() == 0.0 && (1.0..=UNIVERSE_SLOTS as f64).contains(&n) => n as usize,
        _ => {
            problems.push(Problem {
                code: ProblemCode::Mode,
                message: format!(
                    "{location}: draft mode needs a valid footprint 1..{UNIVERSE_SLOTS}"
                ),
                fixture: None,
                index: None,
            });
            0
        }
    };
    for issue in &described.issues {
        if issue.source == crate::profile::IssueSource::Runtime {
            problems.push(Problem {
                code: ProblemCode::Mode,
                message: issue.message.clone(),
                fixture: None,
                index: issue.index,
            });
        }
    }

    let profiles = doc.get("profiles").and_then(|v| v.as_object());
    let Some(profile_obj) = profiles.and_then(|p| p.get(&request.profile)) else {
        problems.push(Problem {
            code: ProblemCode::Mode,
            message: format!("No profile \"{}\" in the show", request.profile),
            fixture: None,
            index: None,
        });
        return empty_plan(problems, described.attributes, None);
    };
    let modes = profile_obj
        .get("modes")
        .and_then(|m| m.as_object())
        .cloned()
        .unwrap_or_default();
    if !modes.contains_key(&request.mode) && request.candidate.is_none() {
        // Allow introducing a mode only when patching a new fixture candidate, or editing existing.
        // Existing fixtures referencing the mode require the mode key to exist or be created.
    }
    let unchanged_modes: Vec<String> = modes
        .keys()
        .filter(|k| *k != &request.mode)
        .cloned()
        .collect();

    let fixtures = doc
        .get("fixtures")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    let spaces = doc.get("spaces").and_then(|v| v.as_object());

    let moves: HashMap<(String, usize), (u32, u32)> = request
        .moves
        .iter()
        .map(|m| ((m.fixture.clone(), m.index), (m.universe, m.address)))
        .collect();

    for m in &request.moves {
        if !fixtures.contains_key(&m.fixture) {
            problems.push(Problem {
                code: ProblemCode::Move,
                message: format!("Move names unknown fixture {}", m.fixture),
                fixture: Some(m.fixture.clone()),
                index: Some(m.index),
            });
        }
    }

    let mut affected = Vec::new();
    let mut next_fixtures = fixtures.clone();

    for (id, fixture) in &fixtures {
        let uses_mode = fixture.get("profile").and_then(|v| v.as_str())
            == Some(request.profile.as_str())
            && fixture.get("mode").and_then(|v| v.as_str()) == Some(request.mode.as_str());
        if !uses_mode {
            continue;
        }
        let before = match fixture_placements(fixture) {
            Ok(p) => p,
            Err(mut problem) => {
                problem.fixture = Some(id.clone());
                problems.push(problem);
                continue;
            }
        };
        let mut updated = fixture.clone();
        let mut placements = Vec::new();
        for place in &before {
            let (universe, address) = moves
                .get(&(id.clone(), place.index))
                .copied()
                .unwrap_or((place.universe, place.address));
            if place.index == 0 {
                updated["universe"] = json!(universe);
                updated["address"] = json!(address);
            } else {
                let also = updated
                    .get_mut("also")
                    .and_then(|v| v.as_array_mut())
                    .expect("also list");
                let entry = &mut also[place.index - 1];
                if entry.is_string() {
                    *entry = json!(format!("{universe}/{address}"));
                } else {
                    entry["universe"] = json!(universe);
                    entry["address"] = json!(address);
                }
            }
            let impact = placement_impact(
                id,
                &Placement {
                    universe,
                    address,
                    index: place.index,
                },
                footprint,
                fixture.get("space").and_then(|v| v.as_str()),
                spaces,
            );
            for issue in &impact.issues {
                problems.push(issue.clone());
            }
            placements.push(impact);
        }
        next_fixtures.insert(id.clone(), updated);
        affected.push(AffectedFixture {
            id: id.clone(),
            label: fixture
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or(id)
                .to_string(),
            mode: request.mode.clone(),
            candidate: false,
            before,
            placements,
        });
    }

    if let Some(candidate) = &request.candidate {
        if fixtures.contains_key(&candidate.id) || next_fixtures.contains_key(&candidate.id) {
            problems.push(Problem {
                code: ProblemCode::FixtureId,
                message: format!("Fixture id {} already exists", candidate.id),
                fixture: Some(candidate.id.clone()),
                index: None,
            });
        } else {
            let mut also_json = Vec::new();
            let mut before = vec![Placement {
                universe: candidate.universe,
                address: candidate.address,
                index: 0,
            }];
            for (i, a) in candidate.also.iter().enumerate() {
                also_json.push(json!({ "universe": a.universe, "address": a.address }));
                before.push(Placement {
                    universe: a.universe,
                    address: a.address,
                    index: i + 1,
                });
            }
            let mut fixture = json!({
                "label": candidate.label.clone().unwrap_or_else(|| candidate.id.clone()),
                "profile": request.profile,
                "mode": request.mode,
                "space": candidate.space,
                "universe": candidate.universe,
                "address": candidate.address,
            });
            if !also_json.is_empty() {
                fixture["also"] = Value::Array(also_json);
            }
            let mut placements = Vec::new();
            for place in &before {
                let impact = placement_impact(
                    &candidate.id,
                    place,
                    footprint,
                    Some(candidate.space.as_str()),
                    spaces,
                );
                for issue in &impact.issues {
                    problems.push(issue.clone());
                }
                placements.push(impact);
            }
            next_fixtures.insert(candidate.id.clone(), fixture);
            affected.push(AffectedFixture {
                id: candidate.id.clone(),
                label: candidate
                    .label
                    .clone()
                    .unwrap_or_else(|| candidate.id.clone()),
                mode: request.mode.clone(),
                candidate: true,
                before,
                placements,
            });
        }
    }

    // Cross-fixture occupancy on the proposed next fixture map using the draft footprint
    // for reviewed-mode fixtures and each other fixture's active mode footprint.
    if footprint > 0 {
        problems.extend(occupancy_problems(
            doc,
            &next_fixtures,
            &request.profile,
            &request.mode,
            footprint,
        ));
    }

    let active_mode = modes.get(&request.mode);
    let mode_changed = active_mode
        .map(|m| fingerprint_json(m) != fingerprint_json(&request.draft_mode))
        .unwrap_or(true);
    let placement_changed = affected.iter().any(|row| {
        row.candidate
            || row.before.iter().zip(row.placements.iter()).any(|(b, a)| {
                b.universe != a.universe || b.address != a.address || a.footprint != footprint
            })
    });
    // Footprint change on existing fixtures counts even when addresses stay put.
    let footprint_changed = active_mode
        .and_then(|m| describe_mode(m, "active").footprint)
        .map(|n| n as usize != footprint)
        .unwrap_or(false);
    let changed =
        mode_changed || placement_changed || footprint_changed || request.candidate.is_some();

    let grid = focus_grid(
        &affected,
        &next_fixtures,
        doc,
        &request.profile,
        &request.mode,
        footprint,
    );

    if !problems.is_empty() || footprint == 0 {
        return PatchPlan {
            problems,
            affected,
            footprint: (footprint > 0).then_some(footprint),
            attributes: described.attributes,
            unchanged_modes,
            changed,
            grid,
            next: None,
        };
    }

    let mut next = doc.clone();
    let profile_entry = next
        .get_mut("profiles")
        .and_then(|p| p.as_object_mut())
        .and_then(|p| p.get_mut(&request.profile))
        .and_then(|p| p.as_object_mut());
    if let Some(profile) = profile_entry {
        let modes_obj = profile
            .entry("modes")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .unwrap();
        modes_obj.insert(request.mode.clone(), request.draft_mode.clone());
    }
    next["fixtures"] = Value::Object(next_fixtures);

    if !changed {
        return PatchPlan {
            problems: vec![],
            affected,
            footprint: Some(footprint),
            attributes: described.attributes,
            unchanged_modes,
            changed: false,
            grid,
            next: None,
        };
    }

    PatchPlan {
        problems: vec![],
        affected,
        footprint: Some(footprint),
        attributes: described.attributes,
        unchanged_modes,
        changed: true,
        grid,
        next: Some(next),
    }
}

fn empty_plan(
    problems: Vec<Problem>,
    attributes: Vec<Capability>,
    footprint: Option<usize>,
) -> PatchPlan {
    PatchPlan {
        problems,
        affected: vec![],
        footprint,
        attributes,
        unchanged_modes: vec![],
        changed: false,
        grid: None,
        next: None,
    }
}

fn placement_impact(
    fixture_id: &str,
    place: &Placement,
    footprint: usize,
    space_id: Option<&str>,
    spaces: Option<&Map<String, Value>>,
) -> PlacementImpact {
    let mut issues = Vec::new();
    if footprint == 0 {
        issues.push(Problem {
            code: ProblemCode::Mode,
            message: "Cannot place without a valid footprint".into(),
            fixture: Some(fixture_id.into()),
            index: Some(place.index),
        });
    } else if place.address < 1 || place.address as usize + footprint - 1 > UNIVERSE_SLOTS {
        issues.push(Problem {
            code: ProblemCode::Boundary,
            message: format!(
                "Fixture {fixture_id} placement {} at {}/{} with footprint {footprint} does not fit 1..{UNIVERSE_SLOTS}",
                place.index, place.universe, place.address
            ),
            fixture: Some(fixture_id.into()),
            index: Some(place.index),
        });
    }

    if let (Some(space_id), Some(spaces)) = (space_id, spaces) {
        let owned = spaces
            .get(space_id)
            .and_then(|s| s.get("universes"))
            .and_then(|u| u.as_object());
        let ok = owned.is_some_and(|u| u.contains_key(&place.universe.to_string()));
        if !ok {
            issues.push(Problem {
                code: ProblemCode::Universe,
                message: format!(
                    "Fixture {fixture_id}: universe {} is not owned by space {space_id}",
                    place.universe
                ),
                fixture: Some(fixture_id.into()),
                index: Some(place.index),
            });
        }
    } else if let Some(space_id) = space_id {
        issues.push(Problem {
            code: ProblemCode::Universe,
            message: format!(
                "Fixture {fixture_id}: space \"{}\" is missing",
                space_id
            ),
            fixture: Some(fixture_id.into()),
            index: Some(place.index),
        });
    }

    let end = if footprint == 0 {
        place.address
    } else {
        place.address + footprint as u32 - 1
    };
    PlacementImpact {
        id: fixture_id.into(),
        index: place.index,
        universe: place.universe,
        address: place.address,
        end,
        footprint,
        issues,
    }
}

fn occupancy_problems(
    doc: &Value,
    next_fixtures: &Map<String, Value>,
    profile: &str,
    mode: &str,
    draft_footprint: usize,
) -> Vec<Problem> {
    let mut slot_owner: BTreeMap<(u32, u32), String> = BTreeMap::new();
    let mut problems = Vec::new();
    for (id, fixture) in next_fixtures {
        let footprint = if fixture.get("profile").and_then(|v| v.as_str()) == Some(profile)
            && fixture.get("mode").and_then(|v| v.as_str()) == Some(mode)
        {
            draft_footprint
        } else {
            match active_footprint(doc, fixture) {
                Ok(n) => n,
                Err(p) => {
                    problems.push(Problem {
                        code: p.code,
                        message: p.message,
                        fixture: Some(id.clone()),
                        index: p.index,
                    });
                    continue;
                }
            }
        };
        let places = match fixture_placements(fixture) {
            Ok(p) => p,
            Err(mut p) => {
                p.fixture = Some(id.clone());
                problems.push(p);
                continue;
            }
        };
        for place in places {
            if place.address < 1 || place.address as usize + footprint - 1 > UNIVERSE_SLOTS {
                continue; // boundary already reported
            }
            for addr in place.address..place.address + footprint as u32 {
                let key = (place.universe, addr);
                if let Some(owner) = slot_owner.get(&key) {
                    problems.push(Problem {
                        code: ProblemCode::Overlap,
                        message: format!(
                            "Fixture {id} ({}/{}) overlaps {owner} at {}/{}",
                            place.universe, place.address, place.universe, addr
                        ),
                        fixture: Some(id.clone()),
                        index: Some(place.index),
                    });
                } else {
                    slot_owner.insert(key, id.clone());
                }
            }
        }
    }
    problems
}

fn active_footprint(doc: &Value, fixture: &Value) -> Result<usize, Problem> {
    let profile = fixture
        .get("profile")
        .and_then(|v| v.as_str())
        .ok_or_else(|| Problem {
            code: ProblemCode::Show,
            message: "Fixture is missing profile".into(),
            fixture: None,
            index: None,
        })?;
    let mode = fixture
        .get("mode")
        .and_then(|v| v.as_str())
        .ok_or_else(|| Problem {
            code: ProblemCode::Show,
            message: "Fixture is missing mode".into(),
            fixture: None,
            index: None,
        })?;
    let raw = doc
        .pointer(&format!("/profiles/{profile}/modes/{mode}"))
        .ok_or_else(|| Problem {
            code: ProblemCode::Show,
            message: format!("No profile {profile} mode {mode}"),
            fixture: None,
            index: None,
        })?;
    let view = describe_mode(raw, &format!("{profile}/{mode}"));
    match view.footprint {
        Some(n) if n.fract() == 0.0 && n >= 1.0 => Ok(n as usize),
        _ => Err(Problem {
            code: ProblemCode::Show,
            message: format!("Profile {profile} mode {mode} has no valid footprint"),
            fixture: None,
            index: None,
        }),
    }
}

fn focus_grid(
    affected: &[AffectedFixture],
    next_fixtures: &Map<String, Value>,
    doc: &Value,
    profile: &str,
    mode: &str,
    footprint: usize,
) -> Option<GridExcerpt> {
    let focus = affected.first()?;
    let place = focus.placements.first()?;
    let start = place.address.saturating_sub(1).max(1);
    let mut cells = Vec::new();
    for i in 0..12u32 {
        let address = start + i;
        let out = address > UNIVERSE_SLOTS as u32;
        let offset =
            if !out && address >= place.address && address < place.address + footprint as u32 {
                Some((address - place.address + 1) as usize)
            } else {
                None
            };
        let mut owners = Vec::new();
        if !out {
            for (id, fixture) in next_fixtures {
                let fp = if fixture.get("profile").and_then(|v| v.as_str()) == Some(profile)
                    && fixture.get("mode").and_then(|v| v.as_str()) == Some(mode)
                {
                    footprint
                } else {
                    active_footprint(doc, fixture).unwrap_or(0)
                };
                if fp == 0 {
                    continue;
                }
                if let Ok(places) = fixture_placements(fixture) {
                    for p in places {
                        if p.universe == place.universe
                            && address >= p.address
                            && address < p.address + fp as u32
                        {
                            owners.push(id.clone());
                        }
                    }
                }
            }
        }
        cells.push(GridCell {
            address,
            offset,
            owners,
            out,
        });
    }
    Some(GridExcerpt {
        fixture: Some(focus.id.clone()),
        universe: place.universe,
        start,
        cells,
    })
}

/// Patch-scoped show validation: spaces, profile mode, fixtures, overlaps.
pub fn validate_patch_show(doc: &Value) -> Result<(), Vec<Problem>> {
    let mut problems = Vec::new();
    let spaces = match doc.get("spaces").and_then(|v| v.as_object()) {
        Some(s) if !s.is_empty() => s,
        _ => {
            return Err(vec![Problem {
                code: ProblemCode::Show,
                message: "No spaces".into(),
                fixture: None,
                index: None,
            }]);
        }
    };
    let profiles = doc.get("profiles").and_then(|v| v.as_object());
    let fixtures = match doc.get("fixtures").and_then(|v| v.as_object()) {
        Some(f) => f,
        None => return Ok(()),
    };
    let mut slot_owner: BTreeMap<(u32, u32), String> = BTreeMap::new();
    for (id, fixture) in fixtures {
        let profile = fixture.get("profile").and_then(|v| v.as_str());
        let mode = fixture.get("mode").and_then(|v| v.as_str());
        let (Some(profile), Some(mode)) = (profile, mode) else {
            problems.push(Problem {
                code: ProblemCode::Show,
                message: format!("Fixture {id}: profile and mode required"),
                fixture: Some(id.clone()),
                index: None,
            });
            continue;
        };
        let raw = profiles
            .and_then(|p| p.get(profile))
            .and_then(|p| p.get("modes"))
            .and_then(|m| m.get(mode));
        let Some(raw) = raw else {
            problems.push(Problem {
                code: ProblemCode::Show,
                message: format!("Fixture {id}: no profile \"{profile}\" mode \"{mode}\""),
                fixture: Some(id.clone()),
                index: None,
            });
            continue;
        };
        let view = describe_mode(raw, &format!("{profile}/{mode}"));
        let footprint = match view.footprint {
            Some(n) if n.fract() == 0.0 && (1.0..=UNIVERSE_SLOTS as f64).contains(&n) => n as usize,
            _ => {
                problems.push(Problem {
                    code: ProblemCode::Show,
                    message: format!("Fixture {id}: mode has no valid footprint"),
                    fixture: Some(id.clone()),
                    index: None,
                });
                continue;
            }
        };
        let space_id = fixture.get("space").and_then(|v| v.as_str());
        let Some(space_id) = space_id else {
            problems.push(Problem {
                code: ProblemCode::Show,
                message: format!("Fixture {id}: no space"),
                fixture: Some(id.clone()),
                index: None,
            });
            continue;
        };
        if !spaces.contains_key(space_id) {
            problems.push(Problem {
                code: ProblemCode::Universe,
                message: format!("Fixture {id}: no space \"{space_id}\""),
                fixture: Some(id.clone()),
                index: None,
            });
            continue;
        }
        let places = match fixture_placements(fixture) {
            Ok(p) => p,
            Err(mut p) => {
                p.fixture = Some(id.clone());
                problems.push(p);
                continue;
            }
        };
        for place in places {
            let owned = spaces
                .get(space_id)
                .and_then(|s| s.get("universes"))
                .and_then(|u| u.as_object())
                .is_some_and(|u| u.contains_key(&place.universe.to_string()));
            if !owned {
                problems.push(Problem {
                    code: ProblemCode::Universe,
                    message: format!(
                        "Fixture {id}: universe {} is not one of space {space_id}'s universes",
                        place.universe
                    ),
                    fixture: Some(id.clone()),
                    index: Some(place.index),
                });
            }
            if place.address < 1 || place.address as usize + footprint - 1 > UNIVERSE_SLOTS {
                problems.push(Problem {
                    code: ProblemCode::Boundary,
                    message: format!(
                        "Fixture {id}: address {} with footprint {footprint} does not fit 1..{UNIVERSE_SLOTS}",
                        place.address
                    ),
                    fixture: Some(id.clone()),
                    index: Some(place.index),
                });
                continue;
            }
            for addr in place.address..place.address + footprint as u32 {
                let key = (place.universe, addr);
                if let Some(owner) = slot_owner.get(&key) {
                    problems.push(Problem {
                        code: ProblemCode::Overlap,
                        message: format!(
                            "Fixture {id} ({}/{}) overlaps {} at {}/{}",
                            place.universe,
                            place.address,
                            if owner == id {
                                "its own other address"
                            } else {
                                owner.as_str()
                            },
                            place.universe,
                            addr
                        ),
                        fixture: Some(id.clone()),
                        index: Some(place.index),
                    });
                } else {
                    slot_owner.insert(key, id.clone());
                }
            }
        }
    }
    if problems.is_empty() {
        Ok(())
    } else {
        Err(problems)
    }
}

pub fn fingerprint_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex_encode(&hasher.finalize())
}

pub fn fingerprint_json(value: &Value) -> String {
    fingerprint_bytes(&serde_json::to_vec(value).unwrap_or_default())
}

pub fn fingerprint_file(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(fingerprint_bytes(&bytes))
}

/// Persist `doc` atomically (temp + rename), matching Look's `writeJsonAtomic`.
pub fn write_json_atomic(path: &Path, doc: &Value) -> Result<(), String> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let tmp = PathBuf::from(format!("{}.{}.tmp", path.display(), std::process::id()));
    {
        let mut file = fs::File::create(&tmp).map_err(|e| e.to_string())?;
        let body = serde_json::to_vec_pretty(doc).map_err(|e| e.to_string())?;
        file.write_all(&body).map_err(|e| e.to_string())?;
        file.write_all(b"\n").map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Review → confirm → atomic file apply for temporary shows (outputs left to the caller).
pub fn apply_to_show_file(
    show_path: &Path,
    token: &str,
    service: &mut PatchService,
    confirmed: bool,
    session: Option<&str>,
) -> ApplyResponse {
    let bytes = match fs::read(show_path) {
        Ok(b) => b,
        Err(e) => {
            return ApplyResponse {
                ok: false,
                problems: vec![Problem {
                    code: ProblemCode::Storage,
                    message: format!("{}: {e}", show_path.display()),
                    fixture: None,
                    index: None,
                }],
                doc: None,
            };
        }
    };
    let disk = fingerprint_bytes(&bytes);
    let doc: Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(e) => {
            return ApplyResponse {
                ok: false,
                problems: vec![Problem {
                    code: ProblemCode::Storage,
                    message: e.to_string(),
                    fixture: None,
                    index: None,
                }],
                doc: None,
            };
        }
    };
    let result = service.apply(&doc, &disk, token, confirmed, session);
    if !result.ok {
        return result;
    }
    let next = result.doc.as_ref().unwrap();
    // Re-check disk fingerprint immediately before rename (TOCTOU guard).
    match fingerprint_file(show_path) {
        Ok(now) if now == disk => {}
        Ok(_) => {
            return ApplyResponse {
                ok: false,
                problems: vec![Problem {
                    code: ProblemCode::StaleShow,
                    message: "Show file changed before atomic write".into(),
                    fixture: None,
                    index: None,
                }],
                doc: None,
            };
        }
        Err(e) => {
            return ApplyResponse {
                ok: false,
                problems: vec![Problem {
                    code: ProblemCode::Storage,
                    message: e,
                    fixture: None,
                    index: None,
                }],
                doc: None,
            };
        }
    }
    if let Err(e) = write_json_atomic(show_path, next) {
        return ApplyResponse {
            ok: false,
            problems: vec![Problem {
                code: ProblemCode::Storage,
                message: e,
                fixture: None,
                index: None,
            }],
            doc: None,
        };
    }
    result
}

fn as_u32(value: Option<&Value>) -> Option<u32> {
    match value? {
        Value::Number(n) => {
            let f = n.as_f64()?;
            if f.fract() == 0.0 && f >= 1.0 && f <= u32::MAX as f64 {
                Some(f as u32)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn mint_token() -> String {
    let mut seed = Vec::with_capacity(32);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    seed.extend_from_slice(&nanos.to_le_bytes());
    seed.extend_from_slice(&std::process::id().to_le_bytes());
    // Mix in a changing stack address for uniqueness within a process.
    let marker = &seed as *const _ as usize;
    seed.extend_from_slice(&marker.to_le_bytes());
    fingerprint_bytes(&seed)
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0xf) as usize] as char);
    }
    out
}

fn instant_epoch_ms(deadline: Instant) -> u64 {
    let now = Instant::now();
    let wall = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let delta = if deadline > now {
        deadline - now
    } else {
        Duration::ZERO
    };
    (wall + delta).as_millis() as u64
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tiny_show() -> Value {
        json!({
            "qlx": 1,
            "name": "Patch test",
            "spaces": { "stage": { "name": "Stage", "universes": { "1": { "priority": 100 } } } },
            "profiles": {
                "panel": {
                    "name": "Panel",
                    "modes": {
                        "std": {
                            "footprint": 2,
                            "slots": [
                                { "param": "intensity", "ch": 1 },
                                { "param": "cct", "ch": 2, "min": 2700, "max": 6500 }
                            ]
                        }
                    }
                }
            },
            "fixtures": {
                "10": {
                    "label": "Key",
                    "profile": "panel",
                    "mode": "std",
                    "space": "stage",
                    "universe": 1,
                    "address": 10,
                    "also": [{ "universe": 1, "address": 100 }]
                },
                "20": {
                    "label": "Fill",
                    "profile": "panel",
                    "mode": "std",
                    "space": "stage",
                    "universe": 1,
                    "address": 12
                }
            }
        })
    }

    fn widen_mode() -> Value {
        json!({
            "footprint": 3,
            "slots": [
                { "param": "intensity", "ch": 1 },
                { "param": "cct", "ch": 2, "min": 2700, "max": 6500 },
                { "param": "tint", "ch": 3 }
            ]
        })
    }

    #[test]
    fn absolute_slots_are_start_plus_offset_minus_one() {
        let slots = absolute_slots(
            &Placement {
                universe: 2,
                address: 50,
                index: 0,
            },
            3,
        );
        assert_eq!(slots[0].address, 50);
        assert_eq!(slots[0].offset, 1);
        assert_eq!(slots[2].address, 52);
        assert_eq!(slots[2].universe, 2);
    }

    #[test]
    fn review_blocks_overlap_and_boundary() {
        let doc = tiny_show();
        let mut service = PatchService::new();
        let disk = fingerprint_json(&doc);

        // Widening #10 primary into #20's span without a move.
        let overlap = service.review(
            &doc,
            &disk,
            PatchRequest {
                profile: "panel".into(),
                mode: "std".into(),
                draft_mode: widen_mode(),
                revision: None,
                mode_base: None,
                candidate: None,
                moves: vec![],
            },
            Some("setup"),
        );
        assert!(!overlap.ok);
        assert!(overlap.token.is_none());
        assert!(overlap
            .problems
            .iter()
            .any(|p| matches!(p.code, ProblemCode::Overlap)));

        let boundary = service.review(
            &doc,
            &disk,
            PatchRequest {
                profile: "panel".into(),
                mode: "std".into(),
                draft_mode: widen_mode(),
                revision: None,
                mode_base: None,
                candidate: None,
                moves: vec![PlacementMove {
                    fixture: "10".into(),
                    index: 0,
                    universe: 1,
                    address: 511,
                }],
            },
            Some("setup"),
        );
        assert!(boundary
            .problems
            .iter()
            .any(|p| matches!(p.code, ProblemCode::Boundary)));
    }

    #[test]
    fn confirmed_apply_is_atomic_and_covers_also() {
        let doc = tiny_show();
        let mut service = PatchService::new();
        let disk = fingerprint_json(&doc);
        let review = service.review(
            &doc,
            &disk,
            PatchRequest {
                profile: "panel".into(),
                mode: "std".into(),
                draft_mode: widen_mode(),
                revision: Some("rev1".into()),
                mode_base: Some(fingerprint_json(&doc["profiles"]["panel"]["modes"]["std"])),
                candidate: None,
                moves: vec![
                    PlacementMove {
                        fixture: "10".into(),
                        index: 0,
                        universe: 1,
                        address: 40,
                    },
                    PlacementMove {
                        fixture: "10".into(),
                        index: 1,
                        universe: 1,
                        address: 200,
                    },
                    PlacementMove {
                        fixture: "20".into(),
                        index: 0,
                        universe: 1,
                        address: 50,
                    },
                ],
            },
            Some("setup"),
        );
        assert!(review.ok, "{:?}", review.problems);
        let token = review.token.unwrap();
        assert!(review
            .affected
            .iter()
            .any(|a| a.id == "10" && a.placements.len() == 2 && a.placements[1].address == 200));

        let denied = service.apply(&doc, &disk, &token, false, Some("setup"));
        assert!(!denied.ok);
        assert!(matches!(
            denied.problems[0].code,
            ProblemCode::ConfirmationRequired
        ));

        // Token consumed by the failed confirmation attempt? Spec: single-use on apply attempt.
        // Re-review for a fresh token.
        let review = service.review(
            &doc,
            &disk,
            PatchRequest {
                profile: "panel".into(),
                mode: "std".into(),
                draft_mode: widen_mode(),
                revision: Some("rev1".into()),
                mode_base: Some(fingerprint_json(&doc["profiles"]["panel"]["modes"]["std"])),
                candidate: None,
                moves: vec![
                    PlacementMove {
                        fixture: "10".into(),
                        index: 0,
                        universe: 1,
                        address: 40,
                    },
                    PlacementMove {
                        fixture: "10".into(),
                        index: 1,
                        universe: 1,
                        address: 200,
                    },
                    PlacementMove {
                        fixture: "20".into(),
                        index: 0,
                        universe: 1,
                        address: 50,
                    },
                ],
            },
            Some("setup"),
        );
        let token = review.token.unwrap();
        let applied = service.apply(&doc, &disk, &token, true, Some("setup"));
        assert!(applied.ok, "{:?}", applied.problems);
        let next = applied.doc.unwrap();
        assert_eq!(next["profiles"]["panel"]["modes"]["std"]["footprint"], 3);
        assert_eq!(next["fixtures"]["10"]["address"], 40);
        assert_eq!(next["fixtures"]["10"]["also"][0]["address"], 200);
        assert_eq!(next["fixtures"]["20"]["address"], 50);

        let reuse = service.apply(&next, &disk, &token, true, Some("setup"));
        assert!(!reuse.ok);
        assert!(matches!(reuse.problems[0].code, ProblemCode::StaleReview));
    }

    #[test]
    fn stale_show_and_profile_block_apply() {
        let doc = tiny_show();
        let mut service = PatchService::new();
        let disk = fingerprint_json(&doc);
        let mode_base = fingerprint_json(&doc["profiles"]["panel"]["modes"]["std"]);
        let review = service.review(
            &doc,
            &disk,
            PatchRequest {
                profile: "panel".into(),
                mode: "std".into(),
                draft_mode: widen_mode(),
                revision: None,
                mode_base: Some(mode_base.clone()),
                candidate: Some(CandidateFixture {
                    id: "30".into(),
                    label: Some("New".into()),
                    space: "stage".into(),
                    universe: 1,
                    address: 300,
                    also: vec![],
                }),
                moves: vec![
                    PlacementMove {
                        fixture: "10".into(),
                        index: 0,
                        universe: 1,
                        address: 40,
                    },
                    PlacementMove {
                        fixture: "10".into(),
                        index: 1,
                        universe: 1,
                        address: 200,
                    },
                    PlacementMove {
                        fixture: "20".into(),
                        index: 0,
                        universe: 1,
                        address: 50,
                    },
                ],
            },
            Some("setup"),
        );
        assert!(review.ok, "{:?}", review.problems);
        let token = review.token.unwrap();
        service.bump_show_seq();
        let stale = service.apply(&doc, &disk, &token, true, Some("setup"));
        assert!(matches!(stale.problems[0].code, ProblemCode::StaleShow));

        let blocked = service.review(
            &doc,
            &disk,
            PatchRequest {
                profile: "panel".into(),
                mode: "std".into(),
                draft_mode: widen_mode(),
                revision: None,
                mode_base: Some("deadbeef".into()),
                candidate: None,
                moves: vec![
                    PlacementMove {
                        fixture: "10".into(),
                        index: 0,
                        universe: 1,
                        address: 40,
                    },
                    PlacementMove {
                        fixture: "10".into(),
                        index: 1,
                        universe: 1,
                        address: 200,
                    },
                    PlacementMove {
                        fixture: "20".into(),
                        index: 0,
                        universe: 1,
                        address: 50,
                    },
                ],
            },
            Some("setup"),
        );
        assert!(blocked
            .problems
            .iter()
            .any(|p| matches!(p.code, ProblemCode::StaleProfile)));
    }

    #[test]
    fn atomic_file_apply_round_trip() {
        let dir = std::env::temp_dir().join(format!("qlx-patch-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("show.qlx.json");
        let doc = tiny_show();
        write_json_atomic(&path, &doc).unwrap();
        let disk = fingerprint_file(&path).unwrap();
        let mut service = PatchService::new();
        let review = service.review(
            &doc,
            &disk,
            PatchRequest {
                profile: "panel".into(),
                mode: "std".into(),
                draft_mode: widen_mode(),
                revision: None,
                mode_base: None,
                candidate: None,
                moves: vec![
                    PlacementMove {
                        fixture: "10".into(),
                        index: 0,
                        universe: 1,
                        address: 40,
                    },
                    PlacementMove {
                        fixture: "10".into(),
                        index: 1,
                        universe: 1,
                        address: 200,
                    },
                    PlacementMove {
                        fixture: "20".into(),
                        index: 0,
                        universe: 1,
                        address: 50,
                    },
                ],
            },
            None,
        );
        let token = review.token.expect("token");
        let applied = apply_to_show_file(&path, &token, &mut service, true, None);
        assert!(applied.ok, "{:?}", applied.problems);
        let loaded: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(loaded["fixtures"]["10"]["address"], 40);
        assert_eq!(loaded["profiles"]["panel"]["modes"]["std"]["footprint"], 3);
        let _ = fs::remove_dir_all(&dir);
    }
}
