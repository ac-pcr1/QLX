# Rust look-runtime build list

Status: PRIORITY QUEUE. Design only — does not start new Rust feature work by itself.
Companion SPECs: `2026-12-10-rust-cue-stack.md`, `2026-12-10-soft-patch.md`, `2026-12-10-live-effects-bus.md`, `2026-12-10-look-compares.md`, `2026-12-10-hybrid-universe-refresh.md`, look-engine milestones, `tracking-spec.md`.

## Current in-flight (finish before cue stack / soft-patch / effects bus / look compares)

These are already underway or partially landed; keep them ahead of the next-feature block so the look runtime’s output and FX/colour/HTTP surfaces stay coherent:

1. **Fixture libraries** — built-in `config/fixtures` packs + `library/fixtures/manifest.json` for patch-wizard manufacturer lookup (separate agent track; not blocked by this list).
2. **Art-Net** — ArtDmx output alongside sACN (`rust/src/artnet.rs`); align with hybrid refresh when that lands.
3. **USB DMX** — Enttec Pro / Open DMX serial output (`rust/src/usb_dmx.rs`); same frame path as network backends.
4. **FX waves** — look FX layer wave type (Node + Rust `look::fx`).
5. **FX chases** — chase steps / win weights / bounce parity with Node.
6. **CIE gamut** — xy colour → fixture emitters (`look::colour` / profile gamut).
7. **HTTP server** — look engine HTTP API surface (`rust/src/look/server.rs`); panel/Companion parity gaps still Node-only where noted in `rust/README.md`.

Do not reorder these against each other here; this list only pins **what comes after** them as a block.

## Next implementation priority (after the block above)

Keep these as the next product features for the look runtime (order among them can flex when AC starts a job; do not drop any):

8. **Native Rust cue stack** — CUE ONLY + timing + crossfade curves as a **list layer above** the non-tracking look engine.  
   SPEC + reconciliation: `2026-12-10-rust-cue-stack.md`.  
   **Not started.** No tracking mode in the engine core. TRACK remains Phase-2 (`tracking-spec.md`).

9. **Soft-patch** — show-scoped logical→wire remap **after** resolve, before senders.  
   SPEC: `2026-12-10-soft-patch.md`.  
   **Not started.** Independent of cue tracking; do not fold into fixture-library or RDM SET/GET jobs.

10. **Live effects bus** — chase / pulse / colour-wash overlays over the running look or cue, with **FXGM** (effects grand master) that kills the bus without touching the show.  
    SPEC: `2026-12-10-live-effects-bus.md`.  
    **Node/SEA: started (in look engine process).** Rust port still open. Separate lane from show FX; merges after cue/look resolve; soft-patch still post-resolve.

11. **Look compares** — diff **two saved looks** side by side (logical param deltas: what moved and by how much) to catch a bad merge before it hits the rig.  
    SPEC: `2026-12-10-look-compares.md`.  
    **Not started.** Re-queued by product call (was previously dropped with sACN snapshot tooling). This is **look-vs-look** in the show file, not live sACN multi-world compare.

## Explicitly out of product consideration (do not schedule)

- Live / multi-world **sACN snapshot compare** tooling (listen-only universe diffs)  
- Network topology maps / discovery UIs as a product feature  

(Look-vs-look compare is **not** in this reject list — see item 11.)

## Parked after cue-stack / soft-patch / effects-bus / look-compares v1 (not scheduled by this note)

- Fader capture → preset (`2026-12-10-fader-capture-preset.md`)
- Hybrid universe refresh implementation (`2026-12-10-hybrid-universe-refresh.md`) — may interleave with Art-Net/USB when convenient; not a gate that delays listing the next-feature block after the in-flight block
- Patch/RDM wizard (`2026-12-10-patch-profile-wizard.md`, `2026-12-10-rdm-in-patch-wizard.md`) — UI/SPEC tracks; not cue / soft-patch / effects-bus / look-compare coding
- Cue-list TRACK mode / full tracking-spec Phase-2

## Rules

- Design docs and this queue only until AC starts a job from the next-priority block.
- Do not fold cue-stack, soft-patch, live-effects-bus, or look-compares coding into Art-Net, USB DMX, show FX, CIE, HTTP, fixture-library, show-wizard, or RDM-spec workstreams.
- Do not reopen live sACN snapshot-compare or network-topology as build-list items without an explicit product call.
