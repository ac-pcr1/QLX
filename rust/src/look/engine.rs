//! Look engine runtime and playback commands (port of core of `src/look/engine.js`).

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

use super::output::all_frames;
use super::resolve::{
    base_state, gm_level, overlay_done, overlay_level, overlay_release_at, resolve, resolve_space,
    BaseRec, GmRec, OverlayInst, ResolveOpts, Runtime, SpaceRuntime, SpaceState,
};
use super::show::Show;

pub struct ExecResult {
    pub ok: bool,
    pub message: String,
    pub ignored: bool,
}

fn fail(message: impl Into<String>) -> ExecResult {
    ExecResult {
        ok: false,
        message: message.into(),
        ignored: false,
    }
}

fn ok_msg(message: impl Into<String>) -> ExecResult {
    ExecResult {
        ok: true,
        message: message.into(),
        ignored: false,
    }
}

fn blank_space() -> SpaceRuntime {
    SpaceRuntime::default()
}

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

pub struct LookEngine {
    pub show: Show,
    now_fn: Box<dyn Fn() -> f64 + Send>,
    pub runtime: Runtime,
    pub log: Vec<Value>,
}

impl LookEngine {
    pub fn new(show: Show) -> Self {
        Self::with_now(show, Box::new(now_ms))
    }

    pub fn with_now(show: Show, now_fn: Box<dyn Fn() -> f64 + Send>) -> Self {
        let mut runtime = Runtime {
            seq: 0,
            spaces: HashMap::new(),
        };
        for id in show.spaces.keys() {
            runtime.spaces.insert(id.clone(), blank_space());
        }
        Self {
            show,
            now_fn,
            runtime,
            log: vec![],
        }
    }

    pub fn now(&self) -> f64 {
        (self.now_fn)()
    }

    pub fn rt(&mut self, space: &str) -> &mut SpaceRuntime {
        self.runtime
            .spaces
            .entry(space.to_string())
            .or_insert_with(blank_space)
    }

    pub fn rt_ref(&self, space: &str) -> Option<&SpaceRuntime> {
        self.runtime.spaces.get(space)
    }

    pub fn resolved(&self, now: Option<f64>) -> HashMap<String, SpaceState> {
        let now = now.unwrap_or_else(|| self.now());
        resolve(&self.show, &self.runtime, now, &ResolveOpts::default())
    }

    pub fn space(&self, space: &str) -> SpaceState {
        let S = match self.show.spaces.get(space) {
            Some(s) => s,
            None => return SpaceState::new(),
        };
        let rt = self.runtime.spaces.get(space).cloned().unwrap_or_default();
        resolve_space(&self.show, S, &rt, self.now(), &ResolveOpts::default())
    }

    pub fn frames(&self) -> HashMap<String, HashMap<u16, Vec<u8>>> {
        all_frames(&self.show, &self.resolved(None))
    }

    pub fn tick(&mut self, now: Option<f64>) -> bool {
        let now = now.unwrap_or_else(|| self.now());
        let mut changed = false;
        for rt in self.runtime.spaces.values_mut() {
            let keep: Vec<_> = rt
                .overlays
                .iter()
                .filter(|i| {
                    self.show
                        .overlays
                        .get(&i.overlay)
                        .map(|O| !overlay_done(O, i, now))
                        .unwrap_or(false)
                })
                .cloned()
                .collect();
            if keep.len() != rt.overlays.len() {
                rt.overlays = keep;
                changed = true;
            }
        }
        if changed {
            self.runtime.seq += 1;
        }
        changed
    }

    fn spaces_of(&self, space: &str) -> Vec<String> {
        if space == "all" {
            self.runtime.spaces.keys().cloned().collect()
        } else {
            vec![space.to_string()]
        }
    }

    fn snapshot(&self, space: &str, now: f64) -> SpaceState {
        let S = &self.show.spaces[space];
        let rt = self.runtime.spaces.get(space).cloned().unwrap_or_default();
        base_state(&self.show, S, rt.base.as_ref(), now)
    }

    /// Execute a playback command (`op` in JSON).
    pub fn exec(&mut self, cmd: &Value) -> ExecResult {
        let at = self.now();
        let op = cmd.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let r = match op {
            "fire" => {
                let look = cmd.get("look").and_then(|v| v.as_str()).unwrap_or("");
                let fade = cmd.get("fade").and_then(|v| v.as_f64());
                self.fire(look, at, fade)
            }
            "overlay" => {
                let on = cmd.get("on").and_then(|v| v.as_bool()).unwrap_or(true);
                let overlay = cmd.get("overlay").and_then(|v| v.as_str()).unwrap_or("");
                if on {
                    self.overlay_on(overlay, at)
                } else {
                    self.overlay_off(overlay, at)
                }
            }
            "release" => {
                let space = cmd.get("space").and_then(|v| v.as_str()).unwrap_or("");
                for s in self.spaces_of(space) {
                    self.release(&s, at);
                }
                ok_msg(format!("RELEASED {}", space.to_uppercase()))
            }
            "back" => self.back(cmd, at),
            "panic" => {
                let space = cmd.get("space").and_then(|v| v.as_str()).unwrap_or("all");
                let on = cmd.get("on").and_then(|v| v.as_bool()).unwrap_or(true);
                for s in self.spaces_of(space) {
                    self.rt(&s).safe = on;
                }
                ok_msg(format!(
                    "SAFE {} {}",
                    if on { "ON" } else { "OFF" },
                    space.to_uppercase()
                ))
            }
            "gm" => {
                let space = cmd.get("space").and_then(|v| v.as_str()).unwrap_or("all");
                let level = cmd.get("level").and_then(|v| v.as_f64()).unwrap_or(100.0);
                let time = cmd.get("time").and_then(|v| v.as_f64()).unwrap_or(0.0);
                for s in self.spaces_of(space) {
                    let from = {
                        let rt = self.runtime.spaces.get(&s).cloned().unwrap_or_default();
                        gm_level(&rt, at)
                    };
                    let rt = self.rt(&s);
                    rt.gm = Some(GmRec {
                        from,
                        level,
                        at,
                        time,
                    });
                }
                ok_msg(format!("GM {level} {}", space.to_uppercase()))
            }
            "blackout" => {
                let space = cmd.get("space").and_then(|v| v.as_str()).unwrap_or("all");
                let on = cmd.get("on").and_then(|v| v.as_bool()).unwrap_or(true);
                for s in self.spaces_of(space) {
                    self.rt(&s).blackout = on;
                }
                ok_msg(format!(
                    "BLACKOUT {} {}",
                    if on { "ON" } else { "OFF" },
                    space.to_uppercase()
                ))
            }
            "onair" => {
                let space = cmd.get("space").and_then(|v| v.as_str()).unwrap_or("all");
                let on = cmd.get("on").and_then(|v| v.as_bool()).unwrap_or(false);
                for s in self.spaces_of(space) {
                    self.rt(&s).on_air = on;
                }
                ok_msg(format!(
                    "{} {}",
                    if on { "ON AIR" } else { "OFF AIR" },
                    space.to_uppercase()
                ))
            }
            "fx" | "fxrate" => fail("FX NOT IN RUST SLICE YET"),
            other => fail(format!("UNKNOWN OP {}", other.to_uppercase())),
        };
        if r.ok && !r.ignored {
            self.runtime.seq += 1;
        }
        r
    }

    fn fire(&mut self, look_id: &str, now: f64, fade: Option<f64>) -> ExecResult {
        let Some(L) = self.show.looks.get(look_id).cloned() else {
            return fail(format!("NO LOOK {look_id}"));
        };
        let snap = self.snapshot(&L.space, now);
        let clear_manual = self
            .show
            .spaces
            .get(&L.space)
            .map(|s| s.manual_on_take != "keep")
            .unwrap_or(true);
        let rt = self.rt(&L.space);
        rt.prev = Some(rt.base.as_ref().and_then(|b| b.look.clone()));
        rt.base = Some(BaseRec {
            look: Some(look_id.into()),
            at: now,
            from: Some(snap),
            fade,
            via: "take".into(),
        });
        if clear_manual {
            rt.manual.clear();
        }
        ok_msg(format!("TAKE {}", L.name.to_uppercase()))
    }

    fn release(&mut self, space: &str, now: f64) {
        let snap = self.snapshot(space, now);
        let rel_times: Vec<(usize, f64)> = {
            let rt = self.runtime.spaces.get(space);
            let Some(rt) = rt else {
                return;
            };
            rt.overlays
                .iter()
                .enumerate()
                .filter(|(_, i)| i.rel.is_none())
                .map(|(idx, i)| {
                    let r = self
                        .show
                        .overlays
                        .get(&i.overlay)
                        .and_then(|O| overlay_release_at(O, i))
                        .unwrap_or(now);
                    (idx, r.min(now))
                })
                .collect()
        };
        let rt = self.rt(space);
        rt.prev = Some(rt.base.as_ref().and_then(|b| b.look.clone()));
        rt.base = Some(BaseRec {
            look: None,
            at: now,
            from: Some(snap),
            fade: None,
            via: "release".into(),
        });
        for (idx, r) in rel_times {
            if let Some(i) = rt.overlays.get_mut(idx) {
                i.rel = Some(r);
            }
        }
        rt.manual.clear();
        rt.programmer.clear();
    }

    fn back(&mut self, cmd: &Value, now: f64) -> ExecResult {
        let space = cmd.get("space").and_then(|v| v.as_str()).unwrap_or("all");
        let spaces: Vec<_> = self
            .spaces_of(space)
            .into_iter()
            .filter(|s| self.runtime.spaces.get(s).and_then(|rt| rt.prev.as_ref()).is_some())
            .collect();
        if spaces.is_empty() {
            return fail("NOTHING TO GO BACK TO");
        }
        let fade_cmd = cmd.get("fade").and_then(|v| v.as_f64());
        let mut names = Vec::new();
        for s in spaces {
            let snap = self.snapshot(&s, now);
            let to = self.runtime.spaces.get(&s).and_then(|rt| rt.prev.clone()).flatten();
            let back_fade = self
                .show
                .spaces
                .get(&s)
                .map(|sp| sp.back_fade)
                .unwrap_or(2.0);
            let name = match &to {
                Some(id) => self
                    .show
                    .looks
                    .get(id)
                    .map(|L| L.name.to_uppercase())
                    .unwrap_or_else(|| id.to_uppercase()),
                None => format!("HOME {}", s.to_uppercase()),
            };
            let rt = self.rt(&s);
            rt.prev = Some(rt.base.as_ref().and_then(|b| b.look.clone()));
            rt.base = Some(BaseRec {
                look: to,
                at: now,
                from: Some(snap),
                fade: Some(fade_cmd.unwrap_or(back_fade)),
                via: "back".into(),
            });
            names.push(name);
        }
        ok_msg(format!("BACK TO {}", names.join(", ")))
    }

    fn overlay_on(&mut self, overlay_id: &str, now: f64) -> ExecResult {
        let Some(O) = self.show.overlays.get(overlay_id).cloned() else {
            return fail(format!("NO OVERLAY {overlay_id}"));
        };
        // exclusive group: release others with same exclusive name
        if let Some(ex) = &O.exclusive {
            let space = O.space.clone();
            let to_release: Vec<String> = self
                .rt_ref(&space)
                .map(|rt| {
                    rt.overlays
                        .iter()
                        .filter(|i| {
                            i.overlay != overlay_id
                                && self
                                    .show
                                    .overlays
                                    .get(&i.overlay)
                                    .and_then(|o| o.exclusive.as_ref())
                                    == Some(ex)
                        })
                        .map(|i| i.overlay.clone())
                        .collect()
                })
                .unwrap_or_default();
            for id in to_release {
                self.overlay_off(&id, now);
            }
        }
        let p0 = {
            let rt = self.rt_ref(&O.space);
            rt.and_then(|rt| {
                rt.overlays
                    .iter()
                    .find(|i| i.overlay == overlay_id)
                    .map(|i| overlay_level(&O, i, now))
            })
            .unwrap_or(0.0)
        };
        // hit retrigger
        if let Some(hit) = &O.hit {
            let rt = self.rt(&O.space);
            if let Some(existing) = rt.overlays.iter().find(|i| i.overlay == overlay_id) {
                if hit.retrigger == "ignore" && existing.rel.is_none() {
                    return ExecResult {
                        ok: true,
                        message: format!("OVERLAY {} (IGNORED)", O.name.to_uppercase()),
                        ignored: true,
                    };
                }
            }
        }
        let rt = self.rt(&O.space);
        rt.overlays.retain(|i| i.overlay != overlay_id);
        rt.overlays.push(OverlayInst {
            overlay: overlay_id.into(),
            at: now,
            p0,
            rel: None,
        });
        ok_msg(format!("OVERLAY {}", O.name.to_uppercase()))
    }

    fn overlay_off(&mut self, overlay_id: &str, now: f64) -> ExecResult {
        let Some(O) = self.show.overlays.get(overlay_id).cloned() else {
            return fail(format!("NO OVERLAY {overlay_id}"));
        };
        let rt = self.rt(&O.space);
        let mut found = false;
        for i in &mut rt.overlays {
            if i.overlay == overlay_id && i.rel.is_none() {
                let r = overlay_release_at(&O, i).unwrap_or(now);
                i.rel = Some(r.min(now));
                found = true;
            }
        }
        if found {
            ok_msg(format!("OVERLAY {} OFF", O.name.to_uppercase()))
        } else {
            ok_msg(format!("OVERLAY {} OFF", O.name.to_uppercase()))
        }
    }
}
