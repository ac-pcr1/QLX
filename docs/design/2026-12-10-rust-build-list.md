# Rust look-runtime build list

Status: PRIORITY QUEUE. Design only — does not start new Rust feature work by itself.
Companion SPECs: `2026-12-10-rust-cue-stack.md` (next after current), `2026-12-10-hybrid-universe-refresh.md`, look-engine milestones, `tracking-spec.md`.

## Current in-flight (finish before cue stack)

These are already underway or partially landed; keep them ahead of the cue stack so the look runtime’s output and FX/colour/HTTP surfaces stay coherent:

1. **Fixture libraries** — built-in `config/fixtures` packs + `library/fixtures/manifest.json` for patch-wizard manufacturer lookup (separate agent track; not blocked by this list).
2. **Art-Net** — ArtDmx output alongside sACN (`rust/src/artnet.rs`); align with hybrid refresh when that lands.
3. **USB DMX** — Enttec Pro / Open DMX serial output (`rust/src/usb_dmx.rs`); same frame path as network backends.
4. **FX waves** — look FX layer wave type (Node + Rust `look::fx`).
5. **FX chases** — chase steps / win weights / bounce parity with Node.
6. **CIE gamut** — xy colour → fixture emitters (`look::colour` / profile gamut).
7. **HTTP server** — look engine HTTP API surface (`rust/src/look/server.rs`); panel/Companion parity gaps still Node-only where noted in `rust/README.md`.

Do not reorder these against each other here; this list only pins **what comes after** them as a block.

## Next implementation priority (after the block above)

8. **Native Rust cue stack** — CUE ONLY + timing + crossfade curves as a **list layer above** the non-tracking look engine.  
   SPEC + reconciliation: `2026-12-10-rust-cue-stack.md`.  
   **Not started.** No tracking mode in the engine core. TRACK remains Phase-2 (`tracking-spec.md`).

## Parked after cue-stack v1 (not scheduled by this note)

- Soft-patch table (`2026-12-10-soft-patch.md`)
- Fader capture → preset (`2026-12-10-fader-capture-preset.md`)
- Hybrid universe refresh implementation (`2026-12-10-hybrid-universe-refresh.md`) — may interleave with Art-Net/USB when convenient; not a gate that delays listing the cue stack as next *feature* priority after the in-flight block
- Patch/RDM wizard (`2026-12-10-patch-profile-wizard.md`, `2026-12-10-rdm-in-patch-wizard.md`) — UI/SPEC tracks; not Rust cue work
- Cue-list TRACK mode / full tracking-spec Phase-2

## Rules

- Design docs and this queue only until AC starts the cue-stack job.
- Do not fold cue-stack coding into Art-Net, USB DMX, FX, CIE, HTTP, fixture-library, show-wizard, or RDM-spec workstreams.
