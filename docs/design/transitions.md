# Transitions: what releases when

Notes, not built. Rules per space. Current behaviour read from `engine.rs` (`fire`, `release`, `_talent`, `_reset`), Dec 17.

## Now

| Event | Overlays | FX | Talent |
|---|---|---|---|
| TAKE look (`fire`) | stay | stop only if the FX has `stopOnTake` | stay |
| RELEASE (space home) | released | released | stay |
| RESET STATE | released | released | stay |
| Assign talent to a position | n/a | n/a | replaces that position's person (already) |
| Show reload / restart | dropped if missing from show | same | restored from saved state |

Manual (programmer) values clear on TAKE unless the space is `keep`.

## Rules (proposed)

1. **Primary look change releases overlays and FX.** TAKE, GO, GOTO, BACK and a cue-list cue that changes the base look. Released with their own release times. Applies to the space of the new look only.
2. **Talent assignments release on a primary look change.** All positions in that space return to NONE.
3. **One person per position.** Assigning a person to a position replaces the old one (done). Proposed: assigning a person already on another position in the same space moves them (clears the old position).
4. **Also release talent on:** RELEASE, RESET STATE, ON AIR off for that space, PANIC.
5. **Not released:** masters, SAFE, BLACKOUT, ON AIR, the work light.
6. Each release logs one line: `TAKE NIGHT · RELEASED 2 OVL 1 FX 3 TALENT`.

## Questions

1. Which overlays or FX must survive a look change (bug, ticker, work light)? Proposed: a per-item `sticky` flag, default off. Any current show items that need it?
2. An overlay or FX fired within 1 s after a TAKE (automation sends look then hit): released or kept? Proposed: kept; release only what was live at the TAKE.
3. A look change in a space with a LOOK fade: release at the start of the fade or the end? Proposed: start, with the overlay's release time.
4. Talent: same-look re-take (TAKE the look already live): release or not? Proposed: not.
5. Talent timeout (clear after N minutes with no change)? Proposed: no.
