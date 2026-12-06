# Dev against the look engine: what fits, what's superseded, what's open

2026-12-06. Checks the work on `dev` against the look-engine design and AC's decisions of Dec 6
(reference: AC's "Lighting console data model design" chat; `2026-12-06-cli-plan.md` in PR 2;
`2026-12-06-look-engine-m1.md` in PR 3; `2026-12-06-look-engine-m2.md` in PR 4).

The design in one line: QLX is a non-tracking look server. Per space, bottom to top: home, base look, overlays, FX,
manual, programmer, grand master, safe, then trim and DMX output. Looks reference presets. Cue lists are a later
programmer tool, not the automation path. The Setup PIN guards Setup and config pages only.

## The PR stack

PRs 2, 3 and 4 all branched from `c1f1ee0`, dev's tip at the time, so there was nothing to rebase or merge.
They and milestone 3 (FX) have since merged into dev. PR 2 rewrites
`2026-12-06-cli-plan.md` in place. PRs 3 and 4 only add `src/look/`, its tests and docs, plus sACN sync in
`src/sacn.js`; they leave the existing server, engine and panel alone, so nothing on dev collides with them.

## Dev commits not on main (Dec 5 to 6)

| Commit(s) | What | Against the design |
| --- | --- | --- |
| `2f871d0` | Snapshot of the local `data/kgo` (looks, subs, cue lists, rig) | Fits. Useful import test data: the station importer reads station files, not this saved state (see Open 8). |
| `009cc04` | Handoff notes, Dec 5 | Partly superseded: its control-priority line and cue-list rules (below). Kept as a dated record. |
| `56f3cc6` … `f1c5143` (8) | EDIT pages review: CUES, GROUPS, PALETTES, SUBS, PLAYBACK | Shared patterns P1 to P10 fit (noun on click, every button a command, stored numbers, one EDIT space, no help text). The CUES page and cue-field words are later-stage. PLAYBACK as STACK fits if it draws the look-engine layers. |
| `24aca98` … `c1f1ee0` (9) | CLI plan built around cue lists | Superseded by PR 2, which rewrites the same file around looks and parks the cue words. |

## Dec 5 code on dev (also on main), checked

| Commit(s) | What | Against the design |
| --- | --- | --- |
| `f59024c`, `6264a27`, `84a4021`, `a14630b` | Cue lists with per-list TRACK, each list a playback layer (Node and Rust), CUES page | Superseded as the automation path. Stays in the existing engine; the look engine doesn't carry cue lists. When they return they drive the programmer or fire looks, not their own tracking layer. |
| `5733ce5`, `a6d17aa`, `1a37ab1`, `65979fb` | GROUPS / SUBS / PLAYBACK boards, command line on every page | Fits. PR 4's parser and printer are the look-engine version; the panel moves to it with the web UI (milestone 4). |
| `bbd3c79` | SETUP > CONFIG trigger editor | Fits. Same trigger shape as the look engine's show-file triggers. |
| `ff12b30`, `e48acd0`, `67e0203` | PATCH mode picker and layout | Fits (Setup page). |
| `68ad9b9` | B Studio look buttons on STUDIO | Fits. |
| `88271ff`, `c17af76`, `a750b95` | KGO 3D cue save into the existing look store | Fits for now; the look engine doesn't read that store yet (Open 8). |
| `96e0835`, `15570e8` (Dec 4) | RUN / EDIT / SETUP modes, PARK | Modes fit. PARK has no place in the look engine yet (Open 3). |
| Output shaping (engine, Dec 5) | CURVE / RANGE / RAMP per fixture type, override per channel | Fits the trim and DMX stage, but the look engine doesn't apply it yet (Open 7). |
| `d90d79d`, `4ac6b2d`, `46b7d4f`, `cad69a3` | Docker (Rust image), dual-stack listen, port 8080 | Fits. The look engine is Node only so far. |
| `bde7ae6` | App mark Q-LX | Fits. The Q-LX logo is on branch `branding/app-logo`, not on dev. |

## Control priority: Dec 5 against Dec 6

| Dec 5 (handoff, control model), bottom to top | Look engine (Dec 6) |
| --- | --- |
| Sensor / preset blend (daylight spaces) | Not carried (Open 6) |
| Looks: base + layered looks | Home, then base look, then overlays (layer looks become overlays) |
| FX | FX, above overlays (milestone 3) |
| Subs, ADD and INH, above FX | No subs yet (Open 4) |
| Manual | Manual, then programmer |
| PARK | Not carried (Open 3) |
| Work-light hold, work light | Grand master, then SAFE (KGO's work lights aren't on DMX) |

## Fixed on dev in this change

The Setup PIN, to AC's rule (Dec 6: only config and Setup pages):

- Rust now matches Node: reading the rig, the edit check, preview and look save, delete, rollback and playback
  priority no longer need the PIN. On the Rust build (the one Docker runs) they did, which locked most EDIT pages.
- Both builds still ask for it on config, triggers, TSL, universes, patch edits and Setup reset.
- The Node test that failed on dev expected the old, wider PIN; it and the Rust test now check the new scope.
- The unlock screen's text no longer says the PIN unlocks groups, palettes and look editing.

## Open for AC

1. **Groups and palettes:** settled (AC, Dec 6). They're EDIT pages with no PIN, on dev and in the look engine
   (milestone 2 dropped its PIN on group and palette edits).
2. **MANUAL, PARK, the KGO 3D cue save and capture** still ask for the PIN in both builds (set Dec 4 and 5). By the
   Dec 6 rule they'd open up; left as they are until AC says.
3. **PARK** has no layer in the look engine. Proposal: between programmer and grand master, surviving TAKE.
4. **Subs.** ADD subs could become overlays with a fader level and INH subs a group master beside the grand
   master. That puts ADD subs under FX, where they used to sit above it.
5. **BACK timing.** Dec 5: cue-list BACK at a fixed time, default 1 s. PR 4: BACK returns with the earlier look's
   own fade, or `BACK TIME t`.
6. **Sensor blend** for the rooftop and outdoor set: a base look that follows the sensor, or later.
7. **Output shaping and talent trims** belong in the trim and DMX stage; carry them before a space runs on the
   look engine, or KGO's dimmer curves and ramps are lost.
8. **Importer:** read the saved state (`data/<station>` looks, subs, cue lists) as well as the station file, so
   what was recorded on the panel or from KGO 3D comes across. The Dec 5 snapshot is the test case.
9. **MANUAL on TAKE.** Dec 5 named three settings (any TAKE / base only / never); PR 4 has clear (base TAKE) and
   keep. "Any TAKE" would also clear on overlay changes.
