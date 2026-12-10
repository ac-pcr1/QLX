# Look editor: extended parameters (decision)

Status: **PARKED DECISION**. Design note only — no code.  
Companion exploration: `2026-12-10-look-param-gap.md`.  
Does **not** edit effects-bus, cue-stack, soft-patch, fixture libraries, RDM SPEC, show wizard, build list, or other in-flight Rust port jobs.

## Decision

Adopt a **minimal parameter grid** in the look editor for extended DMX parameters beyond intensity, colour, and strobe:

- **Named other-param faders** (profile slugs the fixture already exposes) in a **per-fixture grid** inside the look editor.
- Basic set / fade / record into looks and presets — same look-engine `other` class already used by PROGRAMMER OTHER and CLI.
- **No** chase, pulse, wash, macro builder, wheel semantics, or effects-console chrome.

**Boundary (explicit):** take advantage of extended fixture units’ parameters; keep **effects under control**. Live chases / pulses / washes stay on the **live effects bus** (`2026-12-10-live-effects-bus.md`) and show FX — not in this editor surface.

## In scope (when built later)

| Expose in the grid | Examples | Why |
|---|---|---|
| Continuous / static “look” attrs | `fan`, `zoom`, `focus` (as a level), `iris`, `frost` | Operators set once per look; already `other` in the engine |
| Static position | `pan`, `tilt` as **held positions** (faders / numeric) | Park a mover for a shot without a mover console |
| Simple zone splits | Per-zone intensity / CCT / emitters already named on the profile (`intensity_1`, `cct`-like zone slots) | Creamsource / Astera / bar modes as levels, not pixel FX |
| Strobe (when unlocked) | Existing `strobe` / `shutter*` | Already first-class; grid may show it with lock affordance |

Grid behaviour (sketch):

1. Rows = fixtures (or selection); columns = **union of editable other params** on those fixtures (hide `fixed` slots).  
2. Cell = fader or numeric in slot `min`/`max` (default 0..100); label = humanised slug.  
3. Writes go through the same programmer / look-channel path as OTHER (extend `lookchannel` beyond intensity when implemented).  
4. Intensity + colour remain the primary chrome; the grid is an **additional** look-editor section, not a replacement.

## Out of scope (do not grow into)

- Chase / pulse / wash builders, rate engines, or FXGM (effects bus / show FX).  
- Macro / `fx_select` / `color_macro` / `control` **semantics** (no mode dictionaries, no “pick macro 7 = rain”). Opaque numbers may remain CLI / PROGRAMMER OTHER only.  
- Gobo / prism **wheel** UI, blade geometry, animation wheels.  
- Pan/tilt **move paths**, position FX, or encoder banks.  
- Expanding `EMITTERS` / pixel colour synthesis (separate colour-completeness track if needed).  
- New fade classes (focus/beam) or FP/BP palette kinds — not required for this decision.  
- Soft-patch, RDM, cue stack, or fixture pack edits.

## CLI / PROGRAMMER OTHER

Keep as escape hatches for rare or opaque params (`reserved_*`, `control`, `fx_mode`, gobo indices, macros). The grid does **not** need to list every slug a Prolights mode publishes — prefer a **curated expose set** (fan, zoom, focus, iris, frost, pan, tilt, simple zone levels, strobe) plus “show all other on this fixture” as an optional disclosure, not the default.

## Engine note

No param-model invention required for the decision: open `other` params already resolve and render (`params.js` / `profile.js`, Rust parity). The gap is **look-editor editability** (today EDIT LOOK / `lookchannel` is intensity-centric) and a clear product fence against effects-console creep.

## Done means (when a future job implements this)

An operator editing a look can set fan, zoom, zone levels, and static pan/tilt on patched fixtures from a per-fixture parameter grid, record those values into the look, and never sees chase/macro/effect builders in that surface.
