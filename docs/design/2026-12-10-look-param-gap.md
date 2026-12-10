# Look editor vs fixture-channel coverage (param gap)

Status: DESIGN EXPLORATION. No implementation. Does not change the build list, effects-bus SPEC, cue stack, soft-patch, fixture packs, RDM SPEC, show wizard, or in-flight Rust port jobs.

## 1. Question

The look editor / tools feel like **intensity + colour**, while library packs (ETC, Cineo, ARRI, Prolights, Aputure ecosystem, Litepanels, De Sisti, Astera, Creamsource, …) publish long DMX charts. What does the look engine’s **parameter / slot model** actually support, how are extended channels handled today, and what would it take to grow the editor toward pan/tilt, gobo, prism, frost, strobe, zoom, iris, focus, blades, macros?

## 2. Verdict

| Layer | Reality |
|---|---|
| **Logical canon (`PARAMS`)** | Intensity + colour models (CCT/tint, HSI, CIE xy, RGBWAL emitters) + **strobe**. Three fade classes: `intensity` / `color` / `other`. |
| **Open slot vocabulary** | Any profile channel name that isn’t in `EOS_NAMES` becomes a **slug** (`zoom`, `pan`, `gobo`, `fan`, `fx_mode`, `red_1`…). Those are real look params of class **`other`**, rendered linearly (or via `points`) to DMX. |
| **Primary UI** | Intensity + colour (programmer faders / picker). Matches the user’s description. |
| **Already present, underused** | PROGRAMMER **OTHER** box, CLI (`ZOOM 40`), palette columns for OTHER — generic 0..100-style controls for profile-owned slugs. |
| **Not raw passthrough** | Unset slots go to home / defaults; `fixed` slots are held; there is no free-form “type DMX into the programmer” path. |
| **Biggest library gap** | Packs expose movers, beam, pixels/zones, macros, fans, FX selects, extra emitters (`cyan`, `indigo`, `warm_white`) that are either undifferentiated `other` or **outside colour synthesis** (`EMITTERS` is only RGBWAL). Prolights dominates pan/tilt/gobo/prism/blade volume; film LED packs dominate fan / control / crossfade / FX / multi-zone. |

## 3. Current parameter model (Node + Rust)

Canonical list (`src/look/params.js`, mirrored in `rust/src/look/params.rs`):

```
intensity, cct, tint, hue, sat, x, y,
red, green, blue, white, amber, lime, strobe
```

- **`classOf`**: intensity → `intensity`; colour set → `color`; everything else → `other`.
- **`isStrobe`**: `/^(strobe|shutter)/` — held open under strobe lock / SAFE.
- **Ranges / home / lerp**: CCT in mireds, hue short-arc; unknown params default 0..100 unless the slot sets `min`/`max`.
- **Timing**: `{ intensity, color, other, delay }` only — no focus/beam class today.

Profile / slot model (`src/look/profile.js`, `rust/src/look/profile.rs`):

- Mode slots: `{ param, ch, bits?, fine?, min?, max?, home?, fixed?, points?, invert? }`.
- Eos packs: `params: [[Name, ch, bytes, category?], …]` + `cct` / `ranges`.
- **`EOS_NAMES`** maps Intens/Dimmer → intensity, Color_Temperature/CTC → cct, Green_Magenta → tint, Saturation → sat, Shutter_Strobe → strobe, RGBWAL → emitters; **else `slug(name)`**.
- **`modeParams`**: all non-`fixed` slot params (+ virtual intensity; + colour models when emitters/gamut exist).
- **Eos `category` (1–5)** is carried in packs for rig/history; look **`classOf` does not use it**.

Resolve / output (unchanged layering): home → base → overlays → FX → manual → programmer → GM → SAFE → trim/curves → (future soft-patch) → wire. Soft-patch remaps **addresses**, not params.

## 4. How the UI / tools expose parameters

| Surface | Intensity | Colour | Extended (zoom, pan, gobo, …) |
|---|---|---|---|
| PROGRAMMER levels | Yes | — | — |
| Colour picker / CCT | — | Yes (xy / HS / CCT+tint / gel / emitters) | — |
| PROGRAMMER **OTHER** | — | — | Dynamic faders for every selected fixture param **not** in intensity/colour list (`public/look/edit.js`) |
| CLI | `AT` / `FULL` / `OUT` | `CCT` `TINT` `HUE` `SAT` `XY` `RED`… | Any mode param as a word (`ZOOM 40`) if the fixture has it |
| EDIT LOOK channel table | Editable via `lookchannel` | Read-only tags under “OTHER ATTRIBUTES” | Tags only — **not editable** in that table |
| Palettes | Kind `intensity` / `color` / `all` | Same | OTHER column in detail; **`palvalue` validates `PARAMS` only** — cannot write open slugs through that op |
| Home setpoints UI | — | `cct tint hue sat` only | No |
| Show FX command check | Wave/random `param` ∈ `PARAMS` | Same | Open slugs not accepted at command validation (compile may allow slug-shaped names) |
| Legacy Dec-5 rig | — | — | `fp`/`bp` palette kinds exist in `src/rig.js`; look Setup does **not** offer focus/beam palettes |

**Operator takeaway:** the day-to-day look tools are intensity + colour. Extended channels are **not ignored by the engine** and are **not raw wire dumps**; they are available as generic OTHER / CLI when the profile defines them, without mover/beam semantics or first-class editor chrome.

## 5. What the added packs expose beyond canon

Non-canon slot volume (slug counts across modes; approximate walk of `config/fixtures/*.json`):

| Pack | Non-canon slots (order of magnitude) | Typical beyond intensity/colour |
|---|---|---|
| **ETC** | tens | `fan`, `dim_curve`, extra emitters (`indigo`, `cyan`, `deep_red`, `mint`, `orange`), `tuning`, `mix` |
| **Cineo** | few | `right_intensity`, `fine` |
| **ARRI** | tens–low hundreds | `zoom`, `focus`, `fan`, `preset`, `crossfade`, `fx_select` / `fx_param_*`, reserved |
| **Prolights** | tens of thousands | **Movers:** `pan`/`tilt` (+ speeds); **beam:** `gobo*`, `prism*`, `frost`, `iris`, `focus`, `zoom`, blades/shaper; macros; pixel `red_N`/`intensity_N`; control / effects / warm_white |
| **Aputure** | tens | `fx_mode` / select / frequency / trigger, `fan`, `dimming_curve`, `hsi_base_cct`, `crossfade`, `control` |
| **Amaran** | tens | reserved channels, `crossfade`, `cct_plus` |
| **Nanlite** | few | `crossfade`, `fan`, reserved |
| **Litepanels** | tens | `fan`, `control`, reserved, crossfade white↔RGB/HSI, `effect*` |
| **De Sisti** | few | `cct_mode` |
| **Astera** | hundreds | pixel `red_N`…, fan/crossfade/color_index patterns |
| **Creamsource** | hundreds | multi-zone intensity/CCT/tint/RGB/HSI, `fan`, `control`, effects, gel library channels |

Eos category field in packs (rough): colour (3) and intensity (1) dominate; category **2** (focus/pan-tilt) and **4** (image/beam) are almost entirely **Prolights**-class movers.

## 6. Gap analysis (engine vs packs vs UI)

### Covered well

- Film/broadcast LED intensity + CCT/tint + HSI + xy + RGBWAL for units whose slots map into canon / emitters.
- Strobe as a named param + shutter/strobe lock behaviour.
- Linear (or `points`) render of **any** named slot the operator sets.

### Engine gaps (semantics, not presence)

1. **Extra emitters** (`cyan`, `indigo`, `mint`, `warm_white`, `cool_white`, …) are **not** in `EMITTERS` → no HS/CCT synthesis; must be set as OTHER or left at home.
2. **Pixels / zones** (`red_1`, `intensity_12`, Creamsource zone CCT) are separate OTHER params — no zone colour model.
3. **Movers / beam** have no dedicated class, degree ranges, wheel indices, or blade geometry — only slug + 0..100 (or slot min/max).
4. **Macros / FX selects / fan / dim curves / control** are opaque numbers unless `points` / `ranges` document bands.
5. **`fixed`** control channels never appear in `modeParams` (by design).

### UI / API gaps (presence without product surface)

1. EDIT LOOK / `lookchannel` → intensity only.  
2. `palvalue` + palette kinds → no focus/beam; open slugs blocked on `palvalue`.  
3. FX validation → `PARAMS` only.  
4. Home UI → colour setpoints only.  
5. OTHER faders are generic — fine for fan/zoom on LEDs; insufficient for pan/tilt/gobo/blades.

### Handling summary

| Channel kind | Handled how today |
|---|---|
| Canon intensity/colour/strobe | First-class params + colour synthesis + UI |
| Profile slug (zoom, pan, gobo, fan, …) | Look `other` param; OTHER UI / CLI; home/default if unset |
| `ranges.*.fixed` | Always written; not operator-settable |
| Unknown raw DMX index | Not a look programmer feature; patch/RDM stubs are a separate design track |

## 7. What it would take to extend the look editor (design only)

Do **not** start this as a build-list job from this note. Sketch only.

### Tier A — cheap: make OTHER real in the look tools

- Allow EDIT LOOK / `lookchannel` to edit non-intensity attrs already on the fixture.  
- Allow `palvalue` (and optionally palette kinds `other` or reuse `all`) for open slugs.  
- Surface slot `min`/`max`/`points` labels in OTHER (fan modes, dim curves).  
- Keep three fade classes; no mover math.  
**Pays off for:** ETC/ARRI/Aputure/Litepanels/Creamsource fans, zooms, FX selects, reserved-as-other.

### Tier B — colour completeness for library LEDs

- Expand `EMITTERS` (or a parallel “native emitter” list) for cyan/indigo/mint/warm_white/… used in packs, **or** treat named extras as colour-class with no synthesis.  
- Optional multi-zone / pixel group model (Astera, Creamsource, Prolights pixels) so one colour action doesn’t require `red_1`…`red_N` faders.  
**Pays off for:** Lustr-class and pixel bars without pretending they are movers.

### Tier C — movers / beam (Prolights-shaped)

- New fade / palette classes (e.g. focus + beam, echoing Eos FP/BP / Dec-5 `fp`/`bp`).  
- Param metadata: pan/tilt degrees, continuous vs indexed wheels, gobo/prism slots, blade pairs.  
- Programmer UX beyond numeric OTHER (position, beam, shaper).  
- Node + Rust `params` / `profile` / timing / FX / cue crossfade class split kept in lockstep.  
**Does not require** soft-patch or RDM SPEC changes (still fixture-logical → wire after resolve). Cue-stack timing already speaks intensity/colour/other; new classes would extend that split later.

### Recommended product cut (if AC prioritises later)

1. Tier A for all current film LED packs (closes the “editor only does intensity/colour” complaint for fan/zoom/FX without movers).  
2. Tier B only where packs actually ship non-RGBWAL emitters or zones operators need in looks.  
3. Tier C only when mover inventory (Prolights and peers) becomes a show requirement — largest surface area.

## 8. Non-goals of this note

- Implementing any tier.  
- Reordering `2026-12-10-rust-build-list.md` or editing effects-bus / cue-stack / soft-patch / RDM / wizard SPECs.  
- Changing fixture pack contents.

## 9. Key files

- `src/look/params.js`, `src/look/profile.js`, `src/look/resolve.js`, `src/look/output.js`, `src/look/commands.js`, `src/look/fx.js`, `src/look/cli/parse.js`
- `rust/src/look/params.rs`, `profile.rs`, `resolve.rs`, `output.rs`
- `public/look/edit.js`, `public/look/picker.js`
- `src/rig.js` (Eos categories; legacy fp/bp)
- `config/fixtures/{etc,cineo,arri,prolights,aputure,amaran,nanlite,litepanels,desisti,astera,creamsource}.json`
