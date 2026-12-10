# Live fader capture → preset

Status: DESIGN EXPLORATION + SPEC sketch. Not built. No code.  
Related: `2026-12-05-control-model.md` (record from stage / capture spirit); look programmer + `presets` in `src/look/show.js`.  
Does **not** edit cue-stack, soft-patch, effects-bus, fixture libraries, RDM, show wizard, or Rust port jobs.

## 1. Goal

A **live fader capture mode** that records operator fader moves into a **new preset automatically** — a **recording tool**, not a timeline editor. Day-to-day: ride levels/colour on the programmer or manual faders, hit STOP CAPTURE, get `CP 12` / `IP 4` / `PR 3` without hand-typing palette cells.

## 2. Verdict (deepened)

| Topic | Decision |
|---|---|
| **1. Sampling** | **Event-driven on fader / set input**, not a fixed-rate resolve sampler. At **commit**, take **one settled snapshot** of captured params (see §3). |
| **2. Preset contents** | **Single static snapshot** (normal palette `values`), **not** a timestamped curve or mini-timeline. |
| **3. During cue playback** | **Allowed** with a clear source policy: capture **programmer + manual** contribution (and optional “include resolved look”); default **exclude** show FX and effects-bus deltas. |
| **4. Start / stop / name** | Arm → ride → **STOP & SAVE** (or cancel); name/number/kind prompt on save. |
| **5. Show-file storage** | Same `show.presets[id]` shape as hand-built palettes; optional provenance metadata only. |
| **6. Edit after capture** | **Editable** like any preset (not immutable recordings). |

## 3. Sampling strategy

### Rejected as default: fixed-rate resolve sampling (e.g. 10 Hz)

Sampling the full resolved fixture state on a timer would:

- Bake in cue fades, show FX, and bus pulses mid-ride.  
- Invite a **timeline** product (many samples → replay).  
- Fight “minimal recording tool.”

### Chosen: input events + commit snapshot

1. **Arm** capture: open a session `{ space, scope, kind?, startedAt, touched: Map<fixtureId, Set<param>> }`.  
2. **On each qualifying input** while armed (`set` to programmer/manual, sub-at if in scope, OTHER grid faders, CLI `AT` / `CCT` / …): mark those fixture+params as **touched**; keep **last commanded values** for touched keys (not every intermediate DMX frame).  
3. **On commit**: build preset values from:
   - **Default:** last commanded values for touched params on fixtures in scope (pure input capture).  
   - **Optional mode “FROM STAGE”:** one resolve read of those fixtures/params at commit time (includes look under programmer), still **one** snapshot — useful when the operator wants “what I see now” including the look base. Still not a curve.  
4. **Settle:** optional short debounce (e.g. 150–300 ms after last input) before auto-offer SAVE; never required if operator hits STOP & SAVE.

**Interpolation:** none for storage. Faders already update runtime continuously; capture does not resample between events into the preset.

**Ignore by default:** show FX ticks, effects-bus overlays, GM/FXGM, SAFE — so a pulse on the bus does not pollute the palette.

## 4. What the captured preset contains

**One static palette**, same as RECORD PRESET today:

```
presets.<id> = {
  id, name, number?, palette: 'intensity' | 'color' | 'all',
  values: { <fixtureId>: { <param>: number, ... }, ... },
  // optional provenance (non-playback):
  captured?: { at, by, space, mode: 'input' | 'stage', source: 'fader-capture' }
}
```

| Include | Rule |
|---|---|
| Intensity-only moves | → suggest kind `intensity` (IP) |
| Colour params only (`cct`/`tint`/`hue`/`sat`/`x`/`y`/emitters) | → suggest `color` (CP) |
| Mixed / other (fan, zoom, static pan…) | → suggest `all` (PR) or operator override |
| Untouched fixtures in selection | Omit from `values` (sparse), unless “capture selection even if unchanged” is on |

**Not stored:** timestamped keyframes, fade curves, bus recipe refs, cue ids, soft-patch wire maps.

Replay of a “ride” is **out of scope**; use show FX / effects bus for motion. Capture freezes the **end** (or FROM STAGE moment) into a recallable preset.

## 5. Capture during cue playback vs manual-only

| Policy | Behaviour |
|---|---|
| **Default allow on RUN and EDIT** | Capture can arm while a cue/look is live. |
| **What gets recorded (default)** | Touched **programmer/manual** params only — works “over” a running cue without baking the cue assert into the palette. |
| **FROM STAGE option** | Single resolve snapshot of scoped fixtures at commit (look + cue + overlays + prog/manual; **still strip FX + bus** unless “include FX” is explicitly on — default off). |
| **On-air** | Follow existing manual GO / on-air lockout settings; prefer off-air or confirm when on air (same spirit as bus test fire). |
| **Manual-only mode** | Optional Setup preference “Capture only when no cue list assert” for strict desks — not required for v1. |

Cue GO during an armed session: **do not auto-cancel**; inputs after GO still mark touched. Commit still uses input or one stage snapshot — never a GO-to-GO timeline.

## 6. Operator start / stop / name

### Arm

- Command: `CAPTURE` / `CAPTURE ARM` (space = current).  
- UI: CAPTURE toggle on EDIT PROGRAMMER (and optional RUN strip).  
- Chip: `CAPTURING` + count of touched fixtures/params.

### Scope

- Current selection, or “everything that moved since arm.”  
- Kind hint optional at arm (`CAPTURE COLOR`) or chosen at save.

### Stop

| Action | Result |
|---|---|
| **STOP & SAVE** | Prompt name + number + kind (prefilled from touched params); write preset; toast `CP 12 SAVED`; optional clear programmer per existing RECORD behaviour. |
| **CANCEL** | Drop session; no show-file write. |
| **Auto-settle offer** | After debounce, non-blocking “Save capture?” — never silent-write without confirm on air. |

Naming: free text + optional palette number (per-kind numbering unchanged). Default name e.g. `CAPTURE 15:04` if blank.

## 7. Soft-patch and effects bus

| Layer | Interaction |
|---|---|
| **Soft-patch** | Capture stores **fixture-logical** params only (same as all presets). Soft-patch remains post-resolve address remap — no wire U/A in the preset. |
| **Effects bus** | Default **exclude** bus contribution from FROM STAGE snapshots; input capture never sees bus. Armed capture does not start/stop bus recipes. FXGM irrelevant to the saved preset. |
| **Show FX** | Same exclude-by-default as bus. |

## 8. Editability

Captured presets are **normal presets**:

- Editable in EDIT palettes / `palvalue` / CLI.  
- Updatable via UPDATE PRESET.  
- Deletable; provenance `captured` is informational and may be stripped on hand edit (optional keep).  
**Not** locked immutable “takes.” If a future “archive recording” product appears, it is a different object — not this mode.

## 9. Non-goals

- Mini-timeline / keyframe replay / curve editor.  
- Capturing full looks or cues (look RECORD / cue stack).  
- sACN listen-only world capture (control-model snapshot — separate).  
- Implementing in this note.  
- Changing soft-patch, effects-bus, or cue-stack SPECs.

## 10. Open questions

1. Should FROM STAGE be a separate verb (`CAPTURE STAGE`) to avoid mixing modes mid-session? (Lean yes.)  
2. Subs: treat sub fader moves as capture inputs when the sub targets fixtures in scope? (Lean yes if sub writes manual/programmer-equivalent levels; else skip.)  
3. Auto-number next free CP/IP/PR vs always ask? (Lean ask on air, auto-next off air.)

## 11. Done means (when built later)

Operator arms capture, rides programmer/manual faders (optionally over a live cue), stops and saves, and gets a normal editable preset of touched params — one snapshot, no timeline — with FX/bus excluded by default and soft-patch unaffected.
