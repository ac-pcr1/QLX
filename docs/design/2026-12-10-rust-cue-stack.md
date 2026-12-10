# Native Rust cue stack (timing & crossfade)

Status: SPEC. Not built. Parks the deferred cue-list stage (`2026-12-06-cli-plan.md` §3, `tracking-spec.md`) as a **Rust-native** playback layer rather than “looks only forever.” Design only.

## Idea

Implement a cue stack in the Rust controller/look runtime: numbered cues (incl. point cues), labels, **TIME / DELAY**, **FOLLOW / HANG**, **LINK / LOOP**, per-list GO/BACK/GOTO/HOLD/RELEASE, and **crossfade curves** (not only linear) between looks or cue-owned moves—running in Rust at the engine tick, not deferred to an external tracker.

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
