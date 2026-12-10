# Look compares (saved look diff)

Status: SPEC. Not built. Design and spec only.  
Build list: `2026-12-10-rust-build-list.md` (re-queued; distinct from rejected sACN multi-world compare).  
Does **not** edit cue-stack, soft-patch, effects-bus, capture-mode, fixture libraries, RDM, show wizard, or Rust port jobs.

## 1. Goal

**Look compares:** diff **two saved looks** side by side, highlighting **which channels / parameters moved and by how much** — catch a bad merge or silent palette edit **before it hits the rig**.

Not live sACN world A vs world B. Not network topology. Show-file looks only (plus optional import of a second show’s look — §5).

## 2. Diff computation

### 2.1 Resolve each look in isolation

For looks `A` and `B` in the **same show** (default):

1. Build a **compare runtime** per look: space home → that look as the sole base assert (no overlays, no show FX, no effects bus, no manual, no programmer, GM = 100, SAFE off).  
2. Resolve at a fixed `now` (irrelevant without timed fades; if the look has pending fade metadata, treat as **fully settled** / `progress = 1`).  
3. Produce per fixture → param → **number** (preset refs expanded via `show.presets`).

Same pure `f(show, runtime, now)` path as the engine; no second math.

### 2.2 Compare grain

| Level | Rule |
|---|---|
| **Per fixture** | Union of fixtures present in A’s or B’s resolved space set (or operator space filter). |
| **Per parameter** | Union of params on that fixture’s `modeParams` that appear in either resolved map **or** differ from home. |
| **Per channel (DMX)** | **Not the primary diff.** Optional “wire preview” only after soft-patch (§6); default UI is **logical param** deltas. |

Delta row: `{ fixtureId, param, a, b, delta }` where `delta = b - a` (hue: shortest-arc delta degrees; CCT: optional mired delta for display). Missing on one side → treat as home/default for that fixture param (same as resolve would), and flag **`added` / `removed` / `changed`**.

Tolerance: Setup or compare session epsilon (e.g. intensity 0.05 %, CCT 1 K, xy 1e-4) so noise does not flood the list.

### 2.3 Not compared (v1)

- Live stage, peer runtime, bus, FX, programmer.  
- Soft-patch table itself (addresses) — unless wire preview on.  
- Cue list assert (compare **looks**, not cues; cue-vs-cue can wait).

## 3. UI

Primary: **EDIT → LOOKS → COMPARE** (or LOOK A ⟷ B from the look library).

| Pane | Content |
|---|---|
| **Pickers** | Look A, Look B (same space required for v1); space filter; “changed only” toggle (default on). |
| **Delta list** (default hero) | Sorted table: fixture label, param, A value, B value, Δ, class mark (intensity / colour / other). Colour-blind: ▲/▼/`=` words, not colour alone. |
| **Side-by-side** | Optional split: A values | B values for the selected fixture; sync scroll. |
| **Heat** | Optional intensity-only bar or cell tint on Δ magnitude for the filtered list — **not** a stage-map heat product in v1. Stage map highlight of fixtures with any change is enough if cheap. |

Empty: “Looks are identical within tolerance.”  
Error: different spaces, missing look id, look references missing presets (show broken refs, still diff expanded numbers where possible).

Commands (sketch): `COMPARE LOOK 3 4`, `COMPARE LOOK sunset daylight`.

## 4. Which parameters

| Class | Compared? |
|---|---|
| **Intensity** | Yes |
| **Colour** (`cct`, `tint`, `hue`, `sat`, `x`, `y`, emitters) | Yes |
| **Strobe** / `shutter*` | Yes (numeric); note strobe lock does not apply in compare runtime |
| **Other** (fan, zoom, focus, static pan/tilt, zone levels, …) | **Yes** — any resolved logical param on the fixture |
| **Fixed** profile slots | No (not settable / not in resolve values) |

Matches the parked other-param grid philosophy: extended params matter for merge safety; no mover-timeline compare.

## 5. Cross-show vs one show

| Mode | v1 |
|---|---|
| **Same show file** | Yes — primary. |
| **Across shows** | **Import-and-compare:** load a second show (or exported looks blob) into a **read-only compare buffer**; match fixtures by **id** first, then by `label+profile+mode` fallback; unmatched fixtures listed as orphans. No silent write into the live show. |
| **Across spaces in one show** | Not in v1 (space-scoped resolve). |

## 6. Soft-patch

**Diff in logical fixture/param space** (pre soft-patch). Soft-patch remaps wire addresses after resolve; a bad merge is a **look/preset** problem first.

Optional **Wire preview** (off by default): render A and B through the current show soft-patch + profiles to DMX slots and list slot deltas — for “will the stick see this?” checks. If soft-patch is identity, wire preview ≈ footprint dump. Does **not** require changing the soft-patch SPEC.

## 7. Export and annotation

| Feature | v1 |
|---|---|
| **Export diff** | Download/copy CSV or plain text: fixture, param, a, b, delta. |
| **Annotation** | Optional note string stored on a **compare bookmark** in the show (`compares: { id, a, b, note, at, by }`) — metadata only, not playback. |
| **Share** | Export is enough for review; no chat integration required. |
| **Apply B→A** | Out of scope (merge tools are separate); compare is read-only. |

## 8. Non-goals

- Live sACN multi-universe / multi-source snapshot compare (stays **out** of product queue).  
- Network topology maps.  
- Auto-merge or three-way look merge UI.  
- Implementing in this note.

## 9. Done means

Operator picks two looks in one show, sees a changed-only delta list of logical params (intensity, colour, strobe, other), can open side-by-side for a fixture, export the diff, and soft-patch does not alter the primary comparison space.
