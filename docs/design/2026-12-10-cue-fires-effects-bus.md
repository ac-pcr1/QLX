# Cue list firing the live effects bus (exploration)

Status: DESIGN EXPLORATION. No implementation. Does not rewrite the cue-stack SPEC, effects-bus SPEC, soft-patch, fixture packs, RDM, show wizard, or Rust port jobs.  
References: `2026-12-10-rust-cue-stack.md`, `2026-12-10-live-effects-bus.md`, `2026-12-10-look-page-cues-ux.md`, `2026-12-10-effects-bus-movers-sweeps.md`.

## 1. Question

Should the **cue playback list** be able to **trigger, start, stop, or parameterize** live effects-bus recipes as part of cue data (e.g. GO fires a colour-wash recipe)? How does that compose with the non-tracking resolve path and per-frame bus overlay? Does cue-driven effects firing belong in the **cue stack** design, the **effects bus** SPEC, or both?

## 2. Verdict

| Question | Answer |
|---|---|
| **Should cues be able to fire the bus?** | **Yes, optionally** — as thin **cue actions** (transport side effects on GO/BACK/RELEASE), not as baked levels inside the cue’s A→B look assert. |
| **Compose with non-tracking resolve?** | Cleanly: GO mutates **runtime** (list clock + bus instances); each frame remains `f(show, runtime, now)`. Bus still emits a **per-frame overlay** above the cue layer; FXGM still kills bus without releasing the cue. |
| **Where does the design live?** | **Both**, with a split: cue SPEC owns *when/which actions fire*; bus SPEC owns *recipe instances, merge, FXGM, clear-on flags*. Neither owns the other’s storage model. |
| **v1 blocking?** | **No.** Ship cue-stack v1 and effects-bus v1 independently (manual RUN EFFECTS + list GO). Cue→bus actions are a **bridge** once both exist — do not delay either job. |

## 3. What is already parked

From the effects bus SPEC §7 (reference only today):

- Bus sits **above** cue list assert.  
- Cue GO/BACK/HOLD **do not** clear the bus by default (`clearBusOnCueGo` optional).  
- RELEASE LIST does not clear bus by default.

That covers **bus persistence across cues**, not **cues starting the bus**. This note fills that gap as exploration only.

## 4. Recommended model: actions, not assert

### Do

On list transport events, run zero or more **bus actions** stored on the cue (or on the list as defaults):

| Action | Effect on runtime |
|---|---|
| `bus.start` | Spawn/replace instance from show recipe id; optional level, rate, fade-in, targets override |
| `bus.stop` | Fade/release matching instance(s) (by recipe id or instance tag) |
| `bus.kill` | Snap-release (same family as KILL BUS row) |
| `bus.fxgm` (optional, rare) | Nudge FXGM — **discourage** in v1 so cues don’t fight the operator’s FXGM hand |

Cue **look / moves** remain the A→B assert content. Bus actions are siblings of FOLLOW/HANG style transport behaviour: they change **runtime bus state**, then resolve draws the overlay.

### Don’t

- Embed a time-sampled effects timeline inside the cue crossfade (turns the list into an effects console).  
- Bake wash/pulse levels into cue moves so FXGM cannot kill them independently.  
- Require the cue layer to know pulse phase math — that stays in the bus / show-FX generators.

## 5. Resolve composition

```
home
 → look / cue list assert (A→B blend, CUE ONLY)     ← cue data: looks & moves
 → overlays → show FX
 → live effects bus (per-frame overlay)            ← runtime instances (may have been started by a cue action)
 → manual → programmer → main GM → SAFE
 → soft-patch → wire
```

**GO sequence (sketch):**

1. Snapshot from-state; arm cue target; start list fade clocks (existing cue SPEC).  
2. Apply cue’s `busActions` → create/update/release bus instances in runtime (effects bus API).  
3. Subsequent frames: cue layer lerps A→B; bus layer writes overlays from instance clocks; FXGM scales bus delta.

**Operator kill story preserved:** FXGM 0 / BUS OFF removes the wash; cue look stays. Cue BACK does not have to stop the bus unless the BACK cue (or list policy) says `bus.stop`.

## 6. Ownership split (both SPECs, later)

| Concern | Cue stack SPEC | Effects bus SPEC |
|---|---|---|
| Cue field shape (`busActions`, fire on GO vs FOLLOW mark) | Owns | — |
| Whether BACK/GOTO re-fires or only GO | Owns | — |
| Recipe id validity, instance lifecycle, merge, rate | — | Owns |
| FXGM independence from cue | — | Owns (cue should not own FXGM by default) |
| `clearBusOnCueGo` / release policies | References | Owns defaults; cue/list may opt in |
| RUN EFFECTS UI / recipe tiles | — | Owns |
| CUES page: show “fires bus X” badge | Owns (UX) | Recipe label from bus |

Shared contract: a small **bus runtime API** (`startRecipe`, `stopRecipe`, `killAll`) callable from list transport, Companion, and RUN EFFECTS alike.

## 7. Product fence (effects under control)

Aligned with look-editor other-params and bus-movers explorations:

- Cues may **reference** existing bus recipes (wash / pulse / chase / later sweeps).  
- Cues do **not** author new effect graphs, macros, or mover consoles.  
- Prefer one or two actions per cue; sports “win wash on GO” is the archetype.  
- Parameterization limited to level / rate / optional target group override — not a full recipe editor inside EDIT CUE.

## 8. Alternatives considered

| Option | Why weaker |
|---|---|
| **Never** let cues touch the bus | Forces TD to fire bus by hand every time; breaks automated playback for known show moments |
| **Bake effects into cue moves** | FXGM can’t kill independently; duplicates pulse math in the list layer |
| **Cue owns a parallel effects timeline** | Effects-console creep; fights “bus is separate with its own master” |
| **Only show FX from cues** | Show FX lacks FXGM-as-bus product story; bus was invented for kill-without-touching-show |

## 9. Recommendation

1. **Allow** cue→bus as optional actions; default cues have **none** (list playback unchanged).  
2. Keep resolve non-tracking: actions mutate runtime instances; overlay stays per-frame.  
3. Document ownership in **both** SPECs when AC opens the bridge — not as a blocker for cue v1 or bus v1.  
4. Do **not** implement or SPEC-patch from this exploration alone.

## 10. Open questions

1. Fire bus actions at GO start, after DELAY, or at FOLLOW mark? (Recommend GO start + optional `delay` on the action.)  
2. If cue A starts wash and cue B has no bus action, does wash continue? (Yes — matches bus SPEC default; B may `bus.stop`.)  
3. Point cues / LOOP: re-trigger `bus.start` every pass or only first? (Recommend explicit `retrigger: bool`, default false for LOOP.)  
4. Should RECORD CUE capture “bus currently running” into actions? (Default **no** — TD attaches recipes deliberately.)
