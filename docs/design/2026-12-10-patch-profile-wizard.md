# Patch & profile wizard

Status: SPEC. Not built. Companion to the finished **show creation wizard** (SETUP → SHOW). Does **not** change that wizard, the Rust look/FX port, or the hybrid-refresh design note.

## Why

Show creation gets you kind, location, and **universe ownership**. Getting light on the wire still means:

1. Fixture **profiles** (modes, channel maps) in the show file.
2. **Fixtures** patched to universe/address with a mode and channel id.
3. Fixtures living in the **space that owns that universe**.

Today those pieces exist but are scattered: profiles mostly arrive via demo/import; patching is a power-user grid on SETUP → PATCH; there is no guided “build a type then hang it” flow. This wizard is that flow—same spirit as KIND → … → CREATE, scoped to **types + patch**.

## What already exists (base the design on this)

### Show file (Node `src/look/show.js` + Rust `rust/src/look/show.rs`)

- `profiles.<id>`: `{ name, modes: { <modeId>: … } }`. Load runs `normMode` / `norm_mode`; empty modes refuse.
- `fixtures.<id>`: `{ label?, profile, mode, space, universe, address, also?, trim?, curve?, map? }`.
- Space is **not free-choice against the patch**: the fixture’s universe must be one the space owns; overlap of footprint slots is rejected; `also` is multi-patch.
- Universe ownership is set earlier (show wizard / CONFIG). This wizard **consumes** ownership; it does not reallocate show-level universes (leave that to SHOW / CONFIG).

### Profile engine (Node `src/look/profile.js` ≈ Rust `rust/src/look/profile.rs`)

Already ported and tested in the look engine:

- Native slots: `param`, `ch` (1-based), `bits` 8|16, optional `fine`, `min`/`max`, `home`, `fixed`, `points`, `invert`.
- Eos-style `params: [[name, ch, size], …]` + `cct` / `ranges` normalized into the same shape.
- Footprint, virtual intensity (no intensity slot → scale emitters), bicolour warm/cool, colour models via params/colour modules.
- `renderFixture` writes DMX into a 512 buffer.

**No separate “manufacturer” object** in the look show schema today—only profile `name` / id. Optional `manufacturer` (and model) fields may be stored as metadata on the profile for the wizard UI without changing render, as long as load ignores unknown keys (confirm on implement) or they live under `_meta`.

### UI / IO already shipping

- **SETUP → PATCH** (`public/look/setup.js`): universe tabs from space ownership, 512 grid, find, single + **range patch** (count/gap), space taken from universe owner, profile/mode pickers from `doc.profiles`, curve/map.
- **SETUP → SHOW import**: QLX, station, Eos ASCII, grandMA2/3 XML, CSV patch, **GDTF**, **MVR**, Open Fixture Library JSON → can merge `profiles` + `fixtures`.
- **CONFIG**: spaces and universe lists (ownership).
- Saves: `{ op: 'config', section: 'profiles'|'fixtures', key, value }` (whole-section replace for range patch).
- Demos seed rebuilt profiles + patch for starter shows.

Rust look HTTP/engine can already **load and render** the same profiles; this wizard is a **Node web UI** concern first. No Rust feature work in this SPEC.

## Placement

- Entry: **SETUP → PATCH** toolbar **PATCH WIZARD…** (primary), and a secondary link from SETUP → SHOW after create (“Patch fixtures…”) that only jumps to PATCH with the wizard open—**do not** embed into or alter the show creation wizard steps.
- Behind the Setup PIN (same as PATCH).
- Step chrome mirrors show wizard: step pills, BACK / NEXT / CLOSE, summary before commit.

## Step flow

```
1. SOURCE     →  2. PROFILE   →  3. MODE / MAP  →  4. PLACE
                                                          ↓
                                                    5. PATCH
                                                          ↓
                                                    6. REVIEW → APPLY
```

Optional short-circuit: SOURCE = “Use existing profile” skips create steps 2–3 (or only confirms mode).

### 1. SOURCE

What the operator is doing this session:

| Choice | Meaning |
| --- | --- |
| **Existing in show** | Pick from `doc.profiles` (search by name/id). |
| **From library / import** | One-shot import of GDTF / OFL / Eos type / station fragment into `profiles` (reuse import pipeline; merge profiles only). Then continue as existing. |
| **New profile** | Hand-build a native profile (next steps). |
| **Dimmer / simple** | Preset builders: 1ch dimmer; RGB; RGBW; bicolour CCT panel—fills a valid native mode without blank-slot editing. |

Copy: profiles are the fixture **type**; patching comes after the type is valid.

### 2. PROFILE (identity)

- Profile **id** (stable key, e.g. `aputure_600d` or numeric Eos-style) and **display name**.
- Optional **manufacturer** / **model** strings for lists and find (metadata).
- If editing existing: warn when fixtures already reference this id (mode deletes can break patch).

### 3. MODE / MAP

- Mode id (e.g. `8ch`, `std`) and **footprint**.
- Slot table editor: param (from known look params + free slug), channel, 8/16-bit, ranges, fixed, points (advanced disclosure).
- Toggles that match the engine: **bicolour** warm/cool K; note virtual intensity when no intensity slot.
- **Validate live** with the same rules as `normMode` (duplicate ch, ch outside footprint, points monotonic, bicolour needs warm+cool). NEXT disabled until clean.
- Multi-mode: add another mode to the same profile before leaving, or “one mode now, more later in PATCH editor.”

Library import that already produced modes: this step is a **read-only confirm** + mode pick unless the user switches to edit.

### 4. PLACE (space / location)

- Pick **space** from the show (names from location / studio list).
- Show that space’s **owned universes** (read-only here). If none: send to CONFIG / show wizard—do not invent universes in this wizard.
- Default universe = first owned, or last used in PATCH.

This step makes “assign to spaces or locations” explicit; the data model still keys space from the chosen universe on apply (as PATCH does today). If the user picks a universe owned by another space, either refuse or auto-switch space to the owner—**prefer auto-switch with a clear line** (“Universe 6 is Interview”) to match current PATCH behaviour.

### 5. PATCH

Reuse the mental model of today’s range patch:

- Channel **id** (and label pattern), **mode**, **universe**, **start address**.
- **Count** + **gap** for a run of identical fixtures.
- Preview plan: footprint × count, address span, clash detection against current `fixtures` (and `also`).
- Optional: first **also** multi-patch address (power users); default off.
- Optional dimmer **curve** / map—same fields as PATCH form; can defer to “after apply.”

Does not replace the 512-grid; wizard APPLY writes fixtures, then the grid shows the result.

### 6. REVIEW → APPLY

Summary:

- Profile id/name (+ new vs existing).
- Mode + footprint + slot count.
- Space / universe / address plan (ids).
- Counts of fixtures that will be created or updated.

**APPLY** sequence (one user gesture, transactional where the API already allows):

1. If new/edited profile: `config` save `profiles` (single key or merge).
2. If range of fixtures: save whole `fixtures` section (same as range patch today) so overlap checks see the full set.
3. Toast + close wizard; stay on PATCH with the new run selected.
4. HISTORY: rely on existing show-file/history behaviour for config saves; if a dedicated snapshot label is easy, `before patch wizard`—optional.

Failure: first `loadShow` error surfaces as today; nothing half-applied if the section replace fails.

## Mapping to “manufacturer / model / channel layout”

| Wizard concept | Stored as |
| --- | --- |
| Manufacturer + model | Profile `name` and/or optional metadata; id slug |
| Channel layout / mode | `profiles[id].modes[modeId]` via `normMode` |
| Patch | `fixtures[id]` with profile, mode, universe, address, space |
| Location | Space that owns the universe (`spaces.*.universes`) |

## Out of scope (this SPEC)

- Changing show creation wizard steps or copy.
- Implementing hybrid refresh / change-detection / on-demand universe enablement.
- New Rust profile features (engine already at parity for native/Eos modes).
- Full GDTF authoring inside the wizard (import only).
- RDM discover-and-patch (see `2026-12-05-local-rdm.md`)—future SOURCE option, not required for v1.
- Tracking movers’ wheel files beyond what slots already express.

## UX principles (match show wizard)

- One job per step; short dim help line; chips/seg controls; NEXT gated on validation.
- Terse labels; details in titles.
- Empty show with universes but no profiles: SOURCE defaults to **Dimmer / simple** or **New**.
- Empty universes: PLACE blocks with “Allocate universes on SHOW or CONFIG first.”
- Demo shows: wizard still useful for **adding** a type/run without touching SHOW wizard.

## Implementation sketch (later)

1. UI module beside PATCH in `public/look/setup.js` (or `patch-wizard.js` imported there)—do not edit show-wizard step arrays.
2. Client-side slot validation mirroring `normMode` error strings (or a small `POST /api/show/validate-profile` that runs `normMode` server-side).
3. Reuse import read/apply with `sections: ['profiles']` for library SOURCE.
4. Tests: wizard draft → `normMode` clean; range apply overlap refused; space/universe mismatch handled; Rust load of wizard-written show file still green (fixture only—no Rust UI).

## Success

An operator who finished the show wizard can, without reading the patch grid first, create or pick a profile, define a mode that the engine accepts, and hang a contiguous run onto a space’s universe—with the same invariants the look engine already enforces in Node and Rust.
