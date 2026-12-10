# Look page UI vs cue lists (many cues)

Status: SPEC / UX exploration. Design only. Not built on the look-engine web UI.
Does not change in-flight fixture libraries, soft-patch SPEC, cue-stack build-list entry, RDM SPEC, show creation wizard, or Rust port jobs.

Related: `2026-12-06-edit-pages.md` (CUES / STACK), `tracking-spec.md`, `2026-12-10-rust-cue-stack.md`, `2026-12-06-dev-alignment.md`, Dec-5 panel `public/v2/cues.js`, look PLAYBACK `public/look/run.js`.

## Question

When a show has many cues and cue lists, what does the look page show—every cue at once, or a filtered/focused view? Does the operator see every cue across all lists, or navigate to a specific list first?

## What exists today

### Look-engine RUN · PLAYBACK (`public/look/run.js`)

- One board per **space**: look tiles, LIVE / NEXT, TAKE / BACK / RELEASE, overlays, FX, GM, SAFE, blackout.
- **No cue lists, no cue sheet.** Automation path is looks (and overlays/FX), matching Dec-6: cue lists are a later programmer/sequence tool, not the day-to-day fire path.

### Dec-5 EDIT · CUES (`public/v2/cues.js`) — still the clearest cue UX in-tree

Three-pane pattern:

1. **LIST** — cue lists for the space (mode tag, counts, live marker).
2. **DETAIL** — cue sheet for the **one selected list** only.
3. **CONTEXT** — selected cue fields + list GO/BACK/HOLD/RELEASE.

Picking a list is mandatory for a sheet (`cs.list`); session remembers `space|list`. Command line `CUE 2/` / `LIST 2` follows the current list. You do **not** dump every cue from every list into one scroll.

### Design docs (still authoritative for when cues return)

- `edit-pages.md` §3 CUES: same list → sheet → context; row click **selects** (`CUE 2/5`); only `GOTO` jumps.
- `tracking-spec.md`: GO acts on the **selected list** (`GO` / `GO LIST 2`); rundown is a special **clock** list; **no GO/BACK strip on RUN**—lists play from CUES + automation.
- STACK (PLAYBACK rename): shows live stack summary (`LIST 2/5`), not a full multi-list cue dump.
- Show creation wizard: universes/spaces/presets only—**no cue authoring**.

## Answer (current + intended)

| Surface | Sees all cues across lists? | Navigation |
|---|---|---|
| RUN · PLAYBACK (look UI now) | N/A — looks only | Space boards; pick look → TAKE |
| EDIT · CUES (Dec-5 / proposed look-era) | **No** | Pick **list** first → sheet of that list |
| STACK | **No** (live pointer only) | Noun click → `LIST n` |
| Automation / RossTalk / Companion | Named list + cue | `GO LIST 2`, `GOTO 2/14` |
| Rundown | One clock list’s cues by time | Not a global cue browser |

**Operators navigate to a specific cue list first.** They never get a single flat “all cues in the show” as the default look/CUES view.

## Best UX when there are lots of cues

Keep **list-scoped** sheets; add focus tools inside the list—do not merge all lists into one look page.

1. **List picker always visible** (left rail): search/filter lists by label; badges for live ▶, cue count, mode (CUE ONLY / TRACK / CLOCK).
2. **One sheet at a time** for the current list: virtualized rows if hundreds of cues; find-by-number / find-by-label; jump to live / next.
3. **FLEXI filters on the sheet** (already proposed): ALL / ACTIVE / RECORDED / SELECTED—not cross-list.
4. **Cross-list overview (optional, secondary):** a compact “all lists” status strip (list id · live cue · next)—not editable cue rows. Deep-link opens that list’s CUES page.
5. **RUN stays looks-first:** LIVE/NEXT looks; at most a small “LIST 2 ▶ 14” chip that opens CUES or posts `LIST 2`. No full cue grid on PLAYBACK (tracking-spec rule).
6. **Rundown / clock list** stays its own list (or RUNDOW page), not mixed into Studio’s election list sheet.
7. **Command line** remains list-relative (`CUE 2/` sets current list); `GOTO` for jumps; never imply GO without a list context.

### Anti-patterns

- Flat infinite scroll of every cue in every list on PLAYBACK or CUES.
- Auto-expanding all lists’ sheets on the look page “so nothing is hidden.”
- Making GO on RUN advance an ambiguous “current cue” without an explicit current list.

## Fit with parked Rust cue stack

When the list layer lands (`2026-12-10-rust-cue-stack.md`), UI should reattach the Dec-5 / edit-pages CUES pattern to the look server: **list selection → focused sheet → transport**, with RUN remaining look-centric and STACK showing live list state. Scale comes from list scoping + sheet find/FLEXI/virtualization—not from showing everything at once.

## Done means (for a future UI job)

An operator with dozens of lists and hundreds of cues can open CUES, pick one list in a second, find cue `14.5` by number or label, and GO—without scrolling a show-wide cue dump—and RUN still fires looks for day-to-day automation.
