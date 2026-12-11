# Live effects bus (chase / pulse / wash overlay)

Status: IMPLEMENTED (Node look engine / SEA `qlx-engine` + Rust `rust/src/look/`, 2026-12-10). Node↔Rust parity required for FX layer / qlx-engine going forward.
Queued originally on the build list with soft-patch and the Rust cue stack (`2026-12-10-rust-build-list.md`).  
Does **not** edit the cue-stack SPEC, soft-patch SPEC, fixture libraries, RDM SPEC, show creation wizard, or other in-flight Rust port jobs.

**Implementation notes:** recipes in show `effectsBus.recipes`; runtime `bus[]` + `fxgm` per space; generators reuse `fx.js` (pulse/wash→wave, chase→chase). Commands: `bus`, `fxgm`, `buskill`. RossTalk/OSC/CLI verbs are separate from show `FX` / `GM`. Tauri still spawns only sibling `qlx-engine` — bus is reached via that process (HTTP `/api/command`, RossTalk, OSC, CLI).

## 1. Goal

A **live effects bus**: a separate playback layer where the operator can drop in **chases, pulses, or colour washes** that **overlay whatever look / cue is already running**, with an **effects grand master (FXGM)** that kills or rides the bus **without touching the show** (base look, cue list, or main GM intent).

Day-to-day: “cue is fine—give me a pulse wash on the cyc for ten seconds, then kill the bus.”

## 2. How this differs from today’s FX layer

The look engine already has an **FX** layer (wave / chase / random) in show file + runtime (`src/look/fx.js`, M3): home → base → overlays → **FX** → manual → programmer → **GM** → SAFE.

| | Show FX (today) | Live effects bus (this SPEC) |
|---|---|---|
| Authored in | Show file `fx.*`; EDIT / RECORD FX | Bus library + live instances; “drop in” on RUN |
| Lifetime | Named FX, often show-long / automation | Ephemeral or parked bus recipes; easy kill |
| Kill without touching show | RELEASE FX / ALL OFF (per space FX) | **FXGM → 0** or BUS OFF — one fader/button |
| Relation to cues | Runs over base look; cue stack (future) is separate | Explicitly **over** running cue/look assert; bus is not the cue |
| Master | Scaled by main **GM** (intensity) | Has **own FXGM**; still under SAFE / blackout policy (§6) |

v1 may **reuse** wave/chase/random generators and clock-anchored phase math from show FX, but the **bus is a distinct runtime lane + master**, not just more rows in `show.fx`.

## 3. Resolve path (non-tracking)

Resolve stays a pure function of `(show, runtime, now)`. The bus does **not** invent engine tracking.

### 3.1 Proposed stack (per space)

Bottom → top:

1. home  
2. base look (and, when present, **cue list layer** assert — parked cue stack)  
3. overlays (hits / show overlays)  
4. show FX (existing M3 layer) — optional: leave as-is for authored show FX  
5. **live effects bus** — merge running bus instances (LTP / HTP / additive policy per effect type)  
6. manual  
7. programmer  
8. **main GM** (intensity)  
9. **FXGM** — scales **only bus contribution** (intensity and optional colour saturation policy), *or* applied as a bus-level multiplier **before** main GM (see §6)  
10. SAFE  
→ trim / curve / soft-patch / wire senders  

**Chosen merge model:** each bus instance generates a **per-frame param overlay** (same shape as overlay/FX application: fixture → params). At resolve time, after cue/look/show-FX layers, apply bus overlays with their instance level × FXGM. No mutation of cue state; killing the bus leaves cue/look resolve unchanged.

### 3.2 Clock

Same as show FX: instance keeps `{ at, cycles, hz }` (or pulse phase); phase = f(now). Standby/failover draws the same frame from the same runtime record.

### 3.3 Effect kinds (v1)

| Kind | Behaviour sketch |
|---|---|
| **Chase** | Ordered steps (looks / palettes / levels) on targets; win weights optional (reuse chase FX ideas) |
| **Pulse** | Intensity (or colour) pulse: shape, rate, depth, on targets |
| **Wash** | Static or slow colour/CCT wash (HSI / xy / palette) over targets; optional drift |

Each instance: `id`, `kind`, `targets` (fixtures/groups), `params` / steps, `rate`, `in`/`out`, `merge` (default LTP; HTP intensity for pulses), `level` 0..1, `space`.

## 4. Soft-patch and RDM / wire addresses

| Layer | Bus interaction |
|---|---|
| **Soft-patch** | Bus resolves in **fixture / logical param** space, same as looks and show FX. Soft-patch applies **after** resolve at frame build (`2026-12-10-soft-patch.md`). Bus never writes wire U/A directly. |
| **Hard patch / RDM** | Targets are fixture ids (logical hang). RDM SET/GET stay on **wire**; bus does not address by DMX slot. |
| **Identity soft-patch** | Bus behaviour identical to today output path. |

No bus-specific wire table.

## 5. Storage: per-show vs global

| Data | Where | Why |
|---|---|---|
| **Recipes** (named chase/pulse/wash templates) | **Show file** primary (`effectsBus.recipes` or similar); optional **station library** import for house favourites | Touring show carries its bus looks; station can seed common pulses |
| **Live instances** (what’s running now) | **Runtime only** (replicated with peer state like overlays/FX) | Ephemeral; not artistic archive |
| **FXGM level** | Runtime per space (and optional persisted “last FXGM” in show/station prefs) | Operator preference, not a look |

**Default:** recipes per-show; global/station library is copy-into-show, not a second live bus.

## 6. FXGM vs main GM vs blackout vs SAFE

| Control | Affects bus? | Affects base look / cue? |
|---|---|---|
| **FXGM** (effects grand master) | Yes — scales bus output only | **No** |
| **Main GM** | Yes — after bus merge, intensity path (bus rides under main GM unless policy “FXGM post-GM”) | Yes |
| **Blackout** | Yes — forces intensity path to 0 (today blackout → GM 0); bus goes dark with stage | Yes |
| **SAFE** | Work light wins above everything; bus suppressed where SAFE writes | Yes |

**Recommended v1 policy:**

1. Merge bus into param state.  
2. Apply **FXGM** as intensity scale (and optional wash saturation) on **bus-attributed** params only—implementation: compute bus delta vs pre-bus state, scale delta by FXGM, add back (keeps “kill bus, keep cue”).  
3. Apply **main GM** to all intensity.  
4. **SAFE** / strobe lock as today.  
5. **Blackout** = main GM path 0 (bus dies with the stage). Separate “BUS BLACK” = FXGM 0 without blackout.

**BUS OFF** / FXGM 0: cue and look continue; no RELEASE LOOK / cue GO required.

## 7. Interaction with cue stack (reference only — do not change cue SPEC)

When cue lists exist: cue list layer asserts under overlays/show FX; **bus sits above cue assert** so live effects paint over the running cue. Cue GO/BACK/HOLD do not clear the bus unless `clearBusOnCueGo` is set per recipe/instance (default **no**). Cue RELEASE LIST does not clear bus (default). Space RELEASE LOOK may optionally fade bus (policy flag; default leave bus).

## 8. UI sketch

### 8.1 RUN · EFFECTS (or bus drawer on PLAYBACK)

- **FXGM** fader + BUS OFF (snap FXGM 0 + release instances) + BUS ALL FADE OUT.  
- **Recipe tiles**: Pulse / Wash / Chase favourites for this space (from show recipes). Tap = fire instance (in-fade). Hold = rate or level bump.  
- **Live strip**: running instances with level, rate, KILL per row.  
- Does **not** replace look LIVE/NEXT or cue CUES page (`2026-12-10-look-page-cues-ux.md`).

### 8.2 EDIT · BUS (or EFFECTS)

- Recipe list: kind, label, targets, rate, merge, clear-on flags.  
- Builder: pick kind → targets (groups/fixtures) → palette/levels/steps → rate/shape → store recipe.  
- Test fire while off air (on-air policy TBD; default ask).  
- Commands (sketch): `BUS PULSE cyc`, `BUS OFF`, `FXGM 50`, `FXGM 0`, `KILL BUS 3`.

### 8.3 Companion / RossTalk

- `FXGM <space> <level> [TIME t]`  
- `BUS <space> <recipe> [ON|OFF]`  
- `BUS <space> ALL OFF`  
Separate from `FX` / `FXRATE` show-FX verbs to avoid ambiguity.

## 9. Non-goals

- Replacing show FX authorship (M3) or cue-stack timing.  
- Pixel-map / media servers.  
- Snapshot compare of sACN worlds; network topology maps — **out of product consideration** (see build list).  
- Implementing in this note.

## 10. Open questions

1. FXGM **before** vs **after** main GM for bus intensity (recommend scale bus contribution, then main GM — §6).  
2. Does BUS OFF clear instances or only park FXGM at 0 with instances still “armed”? (Recommend FXGM 0 keeps instances for restore; BUS OFF releases instances.)  
3. Shared bus across spaces vs per-space only? (Recommend **per-space**, matching FX/GM.)  
4. Can one recipe instance span multiple spaces? (v1 no.)  
5. Deduping with show FX: migrate sports “win flash” to bus recipes later, or keep both indefinitely?

## 11. Done means (spec acceptance)

An operator running a look or cue can fire a bus wash/chase/pulse over it, ride **FXGM** to zero and restore the clean cue look with no cue/look RELEASE, and soft-patch/RDM continue to see only fixture-logical params until the normal output path.
