# Effects bus: movers and value sweeps (exploration)

Status: DESIGN EXPLORATION. No implementation. Does not rewrite the live-effects-bus SPEC, look-editor other-params decision, cue stack, soft-patch, fixture packs, RDM, show wizard, or Rust port jobs.  
References: `2026-12-10-live-effects-bus.md`, `2026-12-10-look-editor-other-params.md`, `2026-12-10-look-param-gap.md`.

## 1. Question

The parked effects bus overlays **chases, pulses, and colour washes** after cue/look resolve in fixture space, with FXGM. Can it also drive **mover params** (pan, tilt, focus) and **continuous value sweeps** (CCT ramp, intensity sweep, slow pan drift) as **effect recipes**? How do those compose with the non-tracking resolve path and the **minimal other-param grid** in the look editor? Does adding mover/sweep recipes cross the **“no effects-console creep”** fence just parked for the look editor?

## 2. Verdict

| Question | Answer |
|---|---|
| **Can the bus drive mover params technically?** | **Yes.** Bus instances already propose **per-frame param overlays** (fixture → params). `pan` / `tilt` / `focus` are ordinary look `other` params once the profile exposes them. No tracking engine required. |
| **Can it do continuous sweeps?** | **Yes, as recipes.** A sweep is a clock-anchored function of `now` writing one or more params (same family as show FX **wave** / wash drift): intensity, CCT, hue, or other. |
| **Compose with non-tracking resolve?** | Bus still merges **after** home → look/cue → overlays → show FX; killing FXGM / BUS OFF restores the static look/cue assert. No cue mutation. |
| **Compose with look-editor other-param grid?** | **Complementary layers.** Grid = **static** look values (parked pan/tilt, fan, zoom). Bus = **live time-varying overlay** on top. Same fixture can have grid pan at 40 and a bus “pan sweep” that rides ±depth until FXGM 0. |
| **Effects-console creep?** | **Recipe-driven mover/sweep on the bus is in bus scope**, not look-editor scope. **Creep** would be encoder banks, position libraries, gobo/prism wheels, blade UI, or putting chase builders in the look grid. Keep recipes few and killable; leave opaque macros/control on CLI. |

## 3. What the parked SPECs already imply

### Effects bus (`2026-12-10-live-effects-bus.md`)

- Merge model: per-frame overlay after cue/look resolve; LTP/HTP/additive per kind; FXGM scales **bus contribution** only.  
- v1 kinds named: chase, pulse, wash (colour/CCT, optional drift).  
- Targets are fixture ids; params are logical (soft-patch still post-resolve).

Nothing in that merge model **forbids** writing `pan`/`tilt`/`focus` or non-colour params. v1 copy simply **didn’t list** them as product kinds.

### Look editor other params (`2026-12-10-look-editor-other-params.md`)

- Grid: named other faders, **static** pan/tilt positions, fan, zoom, zones.  
- Explicit **out**: move paths, position FX, chase/macro builders in the editor.  
- Fence: **effects under control** → live motion/FX lives on the **bus** (and show FX), not in the grid.

So the product split is already sketched: **grid parks; bus moves (when fired).**

## 4. Sweep and mover recipes (sketch — not a SPEC change)

Treat as **optional recipe kinds or wash/pulse variants**, still “drop in / FXGM kill”:

| Recipe shape | Params | Behaviour |
|---|---|---|
| **Value sweep** | One param (`intensity`, `cct`, `hue`, `zoom`, …) | From→to or low↔high over period; shape (ramp/sine/triangle); depth; optional hold |
| **Pulse** (existing) | Intensity / colour | Already a sweep family with depth/rate |
| **Wash + drift** (existing) | Colour / CCT | Slow drift ≈ colour sweep |
| **Position sweep** | `pan` and/or `tilt` (optional `focus`) | Center = look/grid base or recipe center; depth/width; rate; axis (pan-only, tilt-only, both) |
| **Chase** (existing) | Steps may include other params | Steps can already carry levels; no new engine if steps allow open slugs |

**FXGM policy for movers:** intensity FXGM scaling does not naturally “shrink” a pan offset. Prefer: FXGM scales **bus delta vs pre-bus state** for *all* bus-written params (already recommended for intensity/colour in the bus SPEC §6) so FXGM 0 returns to the look/grid position, not to home.

**Blackout / main GM:** intensity sweeps die with GM/blackout; pan/tilt overlays should **not** be cleared by main GM (GM is intensity-only today). BUS OFF / FXGM 0 still clears mover bus deltas.

## 5. Composition diagram

```
home → look (+ other-param grid values recorded in look)
     → cue list assert (when present)
     → overlays → show FX
     → **effects bus** (pulse / wash / chase / optional sweep & position recipes)
     → manual → programmer → main GM (intensity) → SAFE
     → soft-patch → wire
```

- Non-tracking: each frame is `f(show, runtime, now)`; bus phase from instance clock.  
- Grid values sit in the look (or programmer while editing); they are the **baseline** under the bus.  
- Operator story: set static pan in the look grid → GO cue → fire “pan sweep” bus recipe for applause → FXGM out → back on the parked look position.

## 6. Boundary: what stays out

| In bus recipe scope (still “effects under control”) | Creep (reject for this product) |
|---|---|
| Few house recipes: CCT ramp, intensity sine, pan L–R sweep, tilt nod | Full mover console: encoders, flip, position palettes browser |
| Recipe picker on RUN EFFECTS + FXGM | Gobo/prism/blade editors; macro dictionaries |
| Depth / rate / targets on the instance | Look-editor chase builder or move-path timeline |
| Steps that set other params inside a chase | Pixel-map / media; effects-bus as tracking |

Opaque `control` / `color_macro` / `fx_select` channels: **not** promoted to first-class bus recipes; CLI / OTHER only (same as look-editor decision).

## 7. Relation to show FX

Show FX **wave** already animates a single param with a shape; chase steps carry values. The bus can **reuse** that math for sweeps/position without inventing a second generator family. Difference remains product: bus = live drop-in + FXGM; show FX = authored long-lived show content.

## 8. Recommendation (exploration only)

1. **Do not** put mover motion or sweeps in the look-editor grid — decision already parks that.  
2. **Treat** value sweeps and simple position sweeps as **natural extensions of bus recipes**, still recipe-driven overlays — **within** bus philosophy, **outside** effects-console creep **if** the recipe set stays small and FXGM-killable.  
3. **Defer** writing them into the bus v1 SPEC until AC wants mover inventory on air; v1 can ship chase/pulse/wash only. When added, document FXGM-delta policy for non-intensity params explicitly.  
4. **No** build-list reorder and **no** edits to parked SPECs from this note alone.

## 9. Open questions

1. Should position-sweep center be “current look value” (additive depth) or absolute recipe endpoints? (Recommend additive on look/grid base so FXGM 0 restores look.)  
2. Cap concurrent position recipes per space to avoid stacked pan deltas?  
3. Allow sweep recipes on arbitrary open slugs (`zoom`, `fan`) or only a curated list matching the look-editor expose set?
