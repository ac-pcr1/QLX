# Soft-patch layer (logical vs wire addresses)

Status: SPEC. Not built. Design only. Useful for touring rigs where the **show patch** stays stable but the **DMX layout** on the plant changes.

Does not change the show creation wizard, RDM wizard SPEC text beyond the cross-reference below, cue-stack build list, fixture-library packs, or other Rust port jobs.

## Idea

Insert a **soft-patch** map between look-engine fixtures (channel id, profile, mode, **logical** universe/address) and the **wire** slots that sACN / Art-Net / USB actually emit—so remapping for a venue does not rewrite every look, group, and preset.

## Sketch

```
looks / presets / FX / resolve
        ↓  (fixture ids + param levels only)
fixtures (logical U/A, footprint, also)
        ↓ soft-patch table   ← NEW (default: identity)
wire U/A → spaceFrames / senders (sACN · Art-Net · USB)
```

- Default: identity (logical = wire), today’s behaviour.
- Soft-patch entries: footprint-aware remap of each hard-patch site (primary + each `also`).
- SETUP editor: table + clash checks on the **wire** side; RDM compare / SET use **wire** address (see §5 and `2026-12-10-rdm-in-patch-wizard.md`).
- Export/import soft-patch alone for tour files without touching artistic data.

## Non-goals

- Changing show creation wizard universe ownership semantics (ownership stays on **logical** spaces).
- Replacing hard patch, multi-patch (`also`), or profile/mode editing.
- Implementing in this note.

---

## 1. Where the table lives

**Primary: inside the show file** (per-show / per-touring), not global app config.

| Location | Role |
|---|---|
| `show.qlx.json` → top-level `softPatch` (name TBD) | Active map for this show; travels with the artistic file when you want one bag; can also be stripped/replaced for a venue. |
| Optional tour fragment | Same schema, import/export alone (“LOAD SOFT-PATCH… / SAVE SOFT-PATCH…”) so a house map can drop onto an unchanged show. |
| Global / station config | **Not** the home for the map. Station may remember *which soft-patch file was last applied*, but the authoritative remap is show-scoped so failover copies and standby load the same wire layout. |

**Rationale:** Looks, presets, groups, and FX already key on fixture ids. Hard patch (`fixtures.*.universe` / `address` / `also`) is the show’s **logical** hang. Touring changes the plant, not the plot—so the remap is show (or tour overlay) data, versioned with the show’s seq/reload path like other Setup edits (Setup PIN).

**Empty / missing `softPatch`:** identity. No migration required for existing shows.

---

## 2. Slot model today (what soft-patch must not break)

Compiled show (`src/look/show.js`):

- Spaces **own** universes (1..63999); one universe → one space.
- Each fixture: `profile`, `mode` (footprint + slots), `space`, **`universe` / `address`** (primary), optional **`also`** multi-patch sites.
- Overlap of footprint runs on the same U/A is rejected at compile.
- Resolve (`resolve.js`) outputs **fixture → params** only—no DMX addresses.
- Output (`output.js` `spaceFrames`): for each fixture, `renderFixture` into `out[F.universe]` at `F.address` (and each `also`). Trim/curve apply here; then senders emit those buffers.

Soft-patch therefore remaps **where bytes land**, not what levels resolve computes.

---

## 3. Apply before or after resolve?

**After resolve; at frame build (output), before senders.**

Order:

1. `resolve` / `resolveSpace` — param levels (non-tracking; unchanged).
2. `shapeFixture` (trim / curve) — unchanged; still keyed by fixture id.
3. **Soft-patch lookup** — for each hard-patch site `(logicalUni, logicalAddr, footprint)`, resolve wire `(wireUni, wireAddr)`.
4. `renderFixture` into **wire** universe buffers (buffers keyed by wire U, not logical U).
5. Hybrid refresh / sACN / Art-Net / USB — emit **wire** universes.

**Why not before resolve:** Resolve never sees addresses. Remapping earlier would only rewrite fixture records and force every look/patch UI to track two patches or mutate hard patch—defeating the tour story.

**Why not after senders:** Senders must see final wire frames (priority, unicast-by-universe, USB single-universe path, RDM wire truth).

**Space ownership:** Spaces still own **logical** universes (show wizard / CONFIG). Wire universes may land on plant numbers outside that space’s logical set; the soft-patch editor must declare which **wire** universes this show is allowed to drive (or inherit from a tour profile) so senders know what to enable. Recommendation: soft-patch (or a small `wireUniverses` companion list) enumerates wire U’s in use; identity mode keeps “owned logical U = wire U” as today.

---

## 4. Table shape (sketch)

Per remapped **site** (primary or one `also` row), not per DMX slot:

```text
softPatch: {
  version: 1,
  // optional label for the venue map
  name?: string,
  entries: [
    {
      fixture: "<id>",           // or omit if keyed only by logical U/A
      logical: { universe, address },
      wire:    { universe, address },
      // footprint taken from fixture mode at apply time; stored copy optional for clash audit
    }
  ]
}
```

Rules:

- Default identity: no entry ⇒ `wire = logical`.
- Remap is **start-address + footprint** (contiguous). No per-slot shuffle in v1 (keeps profiles/modes intact).
- Every primary and every `also` site may have its own entry (split multi-patch across wire universes if the plant needs it).
- Clash checks run on the **wire** footprint runs (same algorithm as today’s logical overlap check).
- Two logical fixtures must not map onto overlapping wire runs.
- Editor may offer “shift whole logical universe U → wire V” as a bulk generator that expands to per-fixture entries.

---

## 5. Composition with hard patch and RDM

| Concern | Uses | Notes |
|---|---|---|
| Hard patch (PATCH / patch wizard APPLY) | **Logical** U/A on `fixtures.*` | Looks, groups, presets, FX targets stay on fixture ids; logical hang stays stable on tour. |
| Soft-patch table | Logical site → wire site | Venue/plant only. |
| Overlap at compile | **Logical** footprints (unchanged) | Show stays valid even if wire map is cleared. |
| Overlap at output / soft-patch save | **Wire** footprints | Refuse save/apply on wire clash. |
| RDM GET start address / IDENTIFY | **Wire** | What the metal is actually listening to (`2026-12-10-rdm-in-patch-wizard.md`). |
| RDM SET start address | **Wire** (write plant); optionally refresh soft-patch wire field or offer “bind logical ↔ this wire” | Do **not** silently rewrite logical hard patch on SET unless operator chooses “make logical = wire” (identity). |
| BB&S / RDM-only fixtures | Discover + SET **wire**; library bind still creates **logical** fixture row | Soft-patch can be identity at home and remapped on tour without redoing RDM if the plant is re-patched externally—or RDM SET updates wire side of the table. |
| Patch wizard PLACE | Writes **logical** U/A into owned space universes | Soft-patch editor is a separate SETUP surface (or PATCH tab): “WIRE MAP”. |
| RECORD / UPDATE looks | Fixture ids + params | Unaffected. |
| `also` multi-patch | Each site soft-patched independently | Wire clash across also sites still forbidden. |

**Hard patch vs soft-patch mental model:** hard patch = “who is channel 41 in the show”; soft-patch = “where channel 41’s footprint sits on this venue’s looms.”

---

## 6. Interaction with non-tracking resolve

No change to non-tracking semantics:

- Fades, overlays, FX, GM, SAFE still compute from `(show, runtime, now)` in param space.
- Soft-patch is a pure function of compiled show + softPatch table at frame time—same standby/failover story if the table is in the show file both copies load.
- Mid-fade soft-patch edits: treat like patch edits—next frame uses the new map (possible one-frame jump on wire); optional “hold apply until black” is UI policy, not engine tracking.

---

## 7. SETUP / UX sketch

- **PATCH** remains logical hang (grid on space-owned universes).
- **WIRE MAP** (Setup PIN): table of fixture / logical U/A / wire U/A / footprint; identity badge when equal; clash toasts on wire; bulk “offset universe”, “load tour map”, “reset to identity”.
- Status / diagnostics: show both logical and wire for a selected fixture; sACN monitor pages watch **wire** universes.
- Export: soft-patch JSON only; import merges/replaces table without touching `fixtures` or looks.

---

## 8. Open questions

1. May wire universes exist that no space owns logically? (Recommend **yes**, with an explicit wire-universe allow-list for senders.)
2. Soft-patch of only a subset of fixtures vs requiring a full cover? (Recommend **sparse** + identity default.)
3. Should `priority` / sync follow logical space or wire universe? (Recommend: sync/priority stay on **logical** space ownership metadata; packets use wire U numbers but priority from the logical space that owns the fixture.)
4. Unicast-by-universe CLI (`--unicast=ip@U`) refers to **wire** U after soft-patch.
5. v1 contiguous footprint only, or allow slot-level soft-patch later? (v1 contiguous only.)

---

## 9. Implementation pointers (when built — not now)

- Node: thread soft-patch through `spaceFrames` / `allFrames` (or a helper used by them); compile-time validate wire clashes.
- Rust look output path: same helper parity.
- Do not alter `resolve.js` / `resolve.rs` for soft-patch.
- Tests: identity parity; universe shift; also-site split; wire clash refused; resolve golden frames unchanged when comparing param levels.

## 10. Done means (spec acceptance)

An operator can keep logical patch and all looks stable, load a venue soft-patch (or edit WIRE MAP), and have sACN/Art-Net/USB emit at the new wire addresses—while PATCH, patch wizard, and resolve continue to speak fixture ids and logical hang—without enabling an engine tracking mode.
