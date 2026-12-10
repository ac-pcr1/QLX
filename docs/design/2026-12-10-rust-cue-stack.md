# Native Rust cue stack (timing & crossfade)

Status: SPEC. Not built. Parks the deferred cue-list stage (`2026-12-06-cli-plan.md` §3, `tracking-spec.md`) as a **Rust-native** playback layer rather than “looks only forever.” Design only.

**Build order:** listed as the **next implementation priority after** the current in-flight Rust/look block (fixture libraries, Art-Net, USB DMX, FX waves, chases, CIE gamut, HTTP server). See `2026-12-10-rust-build-list.md`. Do not start coding until that block is clear and AC opens this job.

## Idea

Implement a cue stack in the Rust controller/look runtime: numbered cues (incl. point cues), labels, **TIME / DELAY**, **FOLLOW / HANG**, **LINK / LOOP**, per-list GO/BACK/GOTO/HOLD/RELEASE, and **crossfade curves** (not only linear) between looks or cue-owned moves—running in Rust at the engine tick, not deferred to an external tracker.

## Reconciliation with the non-tracking look engine

QLX resolve is non-tracking: each frame is a pure function of `(show, runtime, now)` (`src/look/resolve.js`, `rust/src/look/resolve.rs`). Timed fades already work without a theatrical tracking core—`fire` snapshots `base.from`, then `baseState` lerps to the look target by time. “Non-tracking” means no cue-list tracked values / magenta T, not “no crossfades.”

**Chosen approach (do not invent an engine tracking mode):**

1. **Cue list as a resolve layer** above base looks (peer to / just above base in the LOOKS level; below overlays/FX unless policy says otherwise). Exclusive vs additive merge TBD vs overlay model.
2. On GO/GOTO: capture **from-state** the same way TAKE does (`_snapshot` / numeric levels at transition start). Target = cue contents (look ref and/or moves), CUE ONLY = contents of N only (addresses not in N release to lower layers).
3. Each frame: interpolate A→B with TIME/DELAY and **curve-shaped** progress `k` (linear, S-curve, named table); optional intensity vs colour/other rate groups matching space fade split.
4. FOLLOW/HANG/HOLD live in **list transport** (list clocks), not by mutating a live DMX buffer inside resolve.
5. **Presets:** look-linked targets keep live `{ preset }` resolution each frame; fade `from` stays a numeric snapshot at GO (same as today’s base fade). Optional bake-to-moves at RECORD for cue-owned stability.
6. **TRACK** stays Phase-2 (`tracking-spec.md`); v1 ships **CUE ONLY + timing/curves only**.
7. **Build bridge:** look-only cues may initially map onto existing `fire`/`BaseRec` + curve-warped `progress` before full partial-assert list state lands—without changing the end architecture above.

**Rejected:** engine-wide tracking mode / per-tick level buffer as the fade abstraction (breaks standby identical-frame resolve and fights the Dec-6 non-tracking look server).

## Sketch

- Cue lists as playback layers above base looks (exclusive vs additive policy TBD vs current overlay model).
- Each cue: target look and/or move set; up/down times; curve id (linear, S-curve, named table).
- Crossfade: resolve A→B with curve on intensity (and optional colour/other rate groups, matching space fade split).
- RossTalk / Companion verbs map to Rust list transport.
- TRACK vs CUE ONLY remains Phase-2 tracking-spec; v1 can ship CUE ONLY + timing/curves only.

## Non-goals here

- Replacing the look engine’s take/overlay model overnight.
- Editing UI beyond what EDIT pages already plan.
- Implementing in this note.
- Starting implementation ahead of the in-flight block in `2026-12-10-rust-build-list.md`.
