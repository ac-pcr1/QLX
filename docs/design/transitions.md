# Transitions: what releases when

Built in Rust (`engine.rs` `release_layers`); the panel has no controls for the new settings yet. Rules per space. Current behaviour read from `engine.rs` (`fire`, `release`, `_talent`, `_reset`), Dec 17.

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

## Decided (AC, Dec 17)

1. **Survive flag.** Overlays and FX carry `survive` (default off). A flagged item is not released by a look change. No show item needs it today.
2. **Surface hit after an automation take wins.** A hit from a control surface after an automation take is kept, and is not undone by that take. It may be a manual correction of an automation error. Switch `MANUAL AFTER AUTO` (default on), under SYSTEM settings (it changes behaviour for every operator). Take source is logged: `AUTO` (RossTalk, GPIO, trigger) or `SURFACE` (panel, deck, OSC).
3. **Release at the start of the fade.** Overlays, FX and talent fade out with the look's fade, from its first frame, so they leave smoothly. A look with no fade releases at once.
4. **Re-take of the live look releases.** It is a return to zero for that look: overlays, FX and talent clear.
5. **Talent timeout 1 hour.** A talent assignment clears 60 min after it was set. User setting `TALENT TIMEOUT` (SETTINGS > USER > PREFERENCES), default 60 min, 0 = off.

Still open: exact meaning of switch OFF in 2 (proposed: a surface hit within 2 s after an automation take is treated like any earlier item and released by the next look change as usual, with no special priority).

## Built (Dec 17)

- A TAKE or BACK releases overlays, FX and talent for that space from the first frame. Overlays and FX fade out on their own `out`/release time, not the look's fade time. `survive: true` on an overlay or FX keeps it. Re-taking the live look releases everything.
- `stopOnTake` on an FX is now redundant (all FX release); a `survive` FX ignores it.
- RELEASE also clears talent. RESET STATE and ON AIR off do not yet (RESET keeps talent by design today; ask AC).
- Settings are in `<show>.settings.json`: `talentTimeout` (min, 0 = off, default 60) and `manualAfterAuto` (default on). AC wants TALENT TIMEOUT under USER > PREFERENCES and MANUAL AFTER AUTO under SYSTEM: panel placement not done.
- Source: RossTalk and closure inputs are AUTO; everything else is SURFACE. OSC counts as SURFACE.
- Log line on TAKE: `TAKE NIGHT · RELEASED 2 OVL 1 FX 3 TALENT`. The AUTO / SURFACE tag is not logged yet.
- Not done: ON AIR off and PANIC release talent; a survive flag editor in the panel.
