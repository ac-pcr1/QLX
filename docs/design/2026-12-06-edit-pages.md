# EDIT pages: CUES, GROUPS, PALETTES, SUBS, PLAYBACK

> **2026-12-06:** the look engine (QLX as a non-tracking look server) supersedes the cue-list parts (CUES page, cue field words); the shared patterns P1 to P10 still stand. See `2026-12-06-dev-alignment.md`.

> **2026-12-08 — Tab design reference, deferred.** Keep the current tabs unchanged. The alternate tab treatment in the review screenshot titled **EDIT · Program / Preview** (SB-LX header, **NIGHT + ATG** on Program and **ATG v7** in Preview) was easier to read. Revisit that treatment in a future navigation design pass; the rest of the mockup is context, not a proposal to adopt it.

### 2026-12-08 — Edit · Library channel programming
- Open a look or overlay by number or name with a bounded keyboard typeahead. Choosing a result opens it for blind editing; it never queues or fires it. Use the same picker pattern to add a patched channel by number or name.
- Default to a single-line tombstone per channel: number, patch label, level and key attribute values. Expand it to see all programmed attributes, including read-only colour, the winning group or fixture source per attribute, and any palette reference. The show compiler resolves the winners; the Library does not reinterpret precedence.
- Remove a channel from the open look or overlay with `DELETE CHANNEL 911` in the bottom command bar. It never removes it from patch. Existing explicit look/overlay command forms remain available. Contextual deletion requires the same target to still be open, and both forms obey on-air protection.
- Keep number, status and the actions menu in the upper-right chrome; renumbering stays in that menu. Library has no queue of its own: display `NEXT <number>` for the current tab's RUN preview queue. This does not change how RUN queues or takes a look.
- FX chase steps and targets remain view-only. A spreadsheet view is outside this pass.

Design review, 2026-12-06. Source: GitHub `UX1` @ 009cc04 (= main 4864279 + handoff), run with `--sim` at 1920x1080.
Command forms follow the CLI plan (`2026-12-06-cli-plan.md`, other thread): target first, sticky selection, `+`/`-`,
`LABEL object text`, `RECORD object`. Where this doc needs something from the parser it says so in §7.

Standing rules this design follows (AC): editing is rare, playback is the job; terse console labels, help on F1;
SOURCE names the owning layer; blue ▲ up / amber ▼ down, colour plus mark; INH vs ADD subs; works over Raritan
(no hover-only, 44 px targets, no drag-only); big obvious back target; every page wires the command line like the
KGO 3D lighting panel (all keys to the line, every selection posted to it).

---

## 1. What is there today

### Shared problems (all five pages)

| # | Problem | Where |
|---|---|---|
| S1 | **Four page skeletons.** GROUPS and SUBS use `board3`, PALETTES the old `setup` grid, PLAYBACK `board2`, CUES its own `cues` grid. Lists sit at different widths; the detail moves. | setup.js, cues.js, core.css |
| S2 | **Space picked per page.** GROUPS/PALETTES/SUBS/PLAYBACK share `su.space`, CUES has `cs.space`, EDIT has `ed.space`. Pick B Studio on SUBS, go to CUES, you're back on Studio. CUES rebuilds its own space bar. | setup.js `ensure`, cues.js `ensure` |
| S3 | **Explanation text on screen.** HOW SUBS MERGE, HOW LOOKS MERGE, "A group is a saved selection…", "Focus and beam palettes are for moving lights…", "Click selects. Shift selects the range…" under every picker, long empty states. Breaks the terse-labels rule. | every page |
| S4 | **Per-page command boxes still there.** SUBS `SELECT … ENTER`, EDIT `SELECT` line, EDIT layout B `CMD` box, GROUPS `CHANNELS TO ADD OR TAKE OUT` + ADD/TAKE OUT. AC decided (Dec 5) per-page boxes go. | setup.js 820, core.js 1294/1011, setup.js 470 |
| S5 | **Selections post different things.** GROUPS posts `GROUP n`; SUBS posts `SUB n`, `GROUP …`, `CH …`; CUES row posts `GOTO CUE l/q` and list click *runs* `CUE n/`; PLAYBACK row posts `TAKE look`; PALETTES posts nothing. Two of these put a **live verb** on the line, so a click then Enter changes the stage. | see §3 P3 |
| S6 | **Numbers are not stored.** `GROUP n` is the position after an area sort (`entries()`), so adding a group can renumber the rest. `SUB n` is the array index, so deleting sub 2 makes sub 3 into sub 2. Palettes and lists have real ids. An Eos operator expects G7 to stay G7. | core.js `entries`, runCmd `SUB` |
| S7 | **Buttons skip the command line.** Create/rename group, save sub, save palette, list mode/priority, look priority call the API directly. There is no typed equivalent, so "a command is the same as a button" isn't true and nothing shows in history. | setup.js, cues.js |
| S8 | **USED BY is partial.** GROUPS lists looks only (not subs, cues, palettes scoped to it). PALETTES and SUBS have none. | setup.js |
| S9 | **Colour clash.** PLAYBACK role tag LAYER is amber, which is "down" elsewhere. | core.css `.tag` |
| S10 | **Header bits.** A `nullnull` readout left of LINK in `--sim`; STATUS nav link sits 6 px high; show chip reads `KGO LX` with no version under `--sim`. | core.js build/renderStat |

### CUES
Works: lists, sheet, inspector, contents with ▲▼T, playback block, live/next markers, on-air guard.
Issues:
- Row click posts `GOTO CUE l/q` (live verb, S5). List click *runs* `CUE n/`, fine, but it's the only page that runs on click.
- RECORD and FROM A LOOK open dialogs; no typed form (`RECORD CUE 2/5 LABEL "Open" TIME 3`).
- Contents show DMX addresses (`2/41`), not channel numbers. Everywhere else the operator thinks in CH.
- List header holds RENAME, MODE, PRIORITY, ON BASE TAKE and DELETE LIST in one row; DELETE sits next to settings.
- Inspector has its own SAVE CUE; edits in the form aren't on the line.
- No SHEET / FLEXI yet (planned Phase 2).

### GROUPS
Works: numbered list with find, fixture table (80 of 695 shown, typed filter), IN THIS GROUP, DELETE with impact list.
Issues: numbering (S6); `CHANNELS TO ADD OR TAKE OUT` field (S4); RENAME is a separate button; universe copies show as
`Chroma Set (universe 3)` rows in the list though the catalog treats them as one group; USED BY looks only (S8).

### PALETTES
Works: tiles with swatch, IP/CP/PR kinds, per-type and per-fixture values, group scope, DELETE with impact.
Issues: **not on the command line at all** (no `CP 205`, tile click posts nothing; handoff "Open"); editor is raw
parameter names with number boxes; no USED BY; `+ NEW record` tile; banner note about focus/beam (S3); old layout (S1).

### SUBS
Works: numbered list with ADD/INH tag and level coloured up/down, NAME, TYPE ADD▲ / INH▼, group + channel pickers,
priority/HTP for ADD, fader with 0/FULL, `SUB n AT x TIME u/d` on the line.
Issues: SELECT box (S4); numbering by index (S6); two separate find-pickers take the width; fader is drag (click-to-type
missing, KVM rule); HOW SUBS MERGE (S3); legacy address subs read as a sentence.

### PLAYBACK
Works: CONTROL PRIORITY stack, live per layer (good, this is the SOURCE story on one panel).
Issues: the main table is 21 rows of PRIORITY dropdown + LTP/HTP for every look, 20 of them `5 · NORMAL / LTP`. It's a
settings table named like a playback page. Row click posts `TAKE` (S5). LAYER amber (S9). HOW LOOKS MERGE (S3).

---

## 2. Proposed shared patterns

**P1. One skeleton: LIST | DETAIL | CONTEXT.**
- LIST (left, 280 px): numbered rows with stored number, label, one status mark. FIND field on top. `+ NEW` at the bottom.
- DETAIL (centre, flexible): the object's fields and contents.
- CONTEXT (right, 320 px): LIVE (is it on output, at what) and USED BY (with jump). Destructive actions at the bottom, apart from the rest.
- Fixed at 1920x1080 and 1440x900. At 1440 the CONTEXT column folds under DETAIL.
- CUES uses the same skeleton; its DETAIL is the cue sheet, its CONTEXT is the selected cue plus list playback.

**P2. One EDIT space.** A single `SPACE` strip under the nav on all EDIT pages, one state (`lx.editSpace`), remembered
per tab. The bar shows the target space next to the LIVE / BLIND badge (CLI plan §2.4).

**P3. Selection posts a noun, never a verb.** Clicking a row puts the object on the line and selects it:
`GROUP 7`, `SUB 4`, `CP 205`, `LIST 2`, `CUE 2/5`, `LOOK NIGHT`, `CH 101 THRU 105`. The operator types or presses the verb
(`AT 50`, `RECORD`, `LABEL`, `DELETE`, `GO`). Typing the noun selects the row on the page (two-way). Shift/Ctrl
multi-select posts the combined noun (`GROUP 3 + 7`, `CH 101 THRU 105 + 110`). While a line is half typed, a click
fills the slot it is waiting for (CLI plan §2.3). Only transport buttons (GO, BACK, HOLD, RELEASE, TAKE tiles, faders)
run on click, as today.

**P4. Every button is a command.** A button builds its line and runs it through the command line, so the bar shows it,
history keeps it, and the parser is the only path to the API. Fields (label, times) post `LABEL "…"`, `TIME 3/5` on Enter.

**P5. Stored numbers.** Groups and subs get a `num` field in the show file. One-time migration keeps today's order as the
numbers. New objects take the next free number, or the one typed (`RECORD GROUP 40`). Same number on every page,
RossTalk, Companion and the 3D editor.

**P6. No explanation on screen.** Remove every note in §1 S3. Labels and marks only. F1 opens a help pane for the page
(the text that's there today moves into it). Empty states: one line, e.g. `NO SUBS · + NEW` .

**P7. One live rule.** Edits are blind. If the object is on output and the space is ON AIR, the edit asks once
(existing lockout dialog), `!` on the line skips it for automation-style use. The CONTEXT column shows `LIVE` / `LIVE v7`
/ `HELD v6 ON OUTPUT` in words.

**P8. Colour + mark, one palette.** ▲ blue up, ▼ amber down, T magenta tracked, M red manual, P park, FX purple. Role tags
(BASE, LAYER, HOLD, INH, ADD) are neutral outline tags with the word; no amber role tags.
On RUN · PLAYBACK, the named FX controls use lavender purple (`#c5aafb`), and the named OVERLAYS use muted gold
(`#e3ca72`), matching the purple and gold families on the Stream Deck. Use a stronger tint and a leading edge while
active; keep the FX/OVERLAYS headings and the active level readout so colour is never the only cue. Main looks keep
their neutral buttons and existing PROGRAM/NEXT markers.

**P9. KVM.** 44 px targets, every fader takes a click on its value to type (posts `SUB 4 AT `), no info only in `title`.

**P10. USED BY everywhere**, from one server call (`/api/spaces/:id/uses?kind=group&id=7`) listing looks, cues, subs,
palettes, FX, with a jump per row.

---

## 3. Page by page (proposal)

### CUES
- LIST: lists with mode tag (`CUE ONLY` / `TRACK`), cue count, `▶ 5` when live. Click posts `LIST 2` and makes it current
  (same as `CUE 2/`).
- DETAIL: cue sheet as today. Row click posts `CUE 2/5` (selects; Enter on it is select, not GOTO). Live row ▶, next ›.
  Tabs over the sheet: `CUES` | `SHEET` (channel x cue spreadsheet, Phase 2) with FLEXI `ALL / ACTIVE / RECORDED / SELECTED`.
- CONTEXT: selected cue (LABEL, LOOK, TIME up/down, DELAY, FOLLOW, HANG, LINK, LOOP, BLOCK, ALLFADE), each field posts
  its command (`LABEL CUE 2/5 Open`, `CUE 2/5 TIME 3/5`, `CUE 2/5 FOLLOW 2`); CONTENTS by **channel number** with ▲▼T; then PLAYBACK block (BACK / HOLD / GO, RELEASE).
- List settings (mode, priority, on base take) move into a `LIST 2` settings row that opens when the list is selected
  and no cue is; DELETE LIST goes to the bottom of CONTEXT.
- Commands: `RECORD CUE 5`, `UPDATE [TRACK]`, `LABEL CUE 5 Open`, `CUE 5 TIME 3/5`, `CUE 5 LOOK NIGHT`, `DELETE CUE 5 [TRACK]`,
  `LIST 2 TRACK` / `LIST 2 CUE ONLY`, `LIST 2 PRIORITY 8`. `CUE 2/5` alone selects (Eos); only `GOTO CUE 2/5` jumps.

### GROUPS
- LIST: stored number, label, `U2 · 5`. Universe copies are one row with `U2+U3`.
- DETAIL: the fixture table (keep: it's the best picker in the app). Rows in the group marked `■ IN`. Picking group 7
  selects its members; clicking rows adds/removes channels from that selection (`GROUP 7 + CH 106`); `RECORD GROUP 7`
  stores it. No separate ADD / REMOVE words needed (answers CLI plan Q6).
- CONTEXT: IN THIS GROUP (`101 THRU 105`), USED BY (P10), DELETE GROUP at the bottom.
- Label edits inline (Enter posts `LABEL GROUP 7 AD Keys`). The ADD / TAKE OUT field goes.
- Commands: `GROUP 7` (select), `CH 101 THRU 110 RECORD GROUP 40` (new), `GROUP 7 + CH 106 RECORD GROUP 7`,
  `GROUP 7 - CH 106 RECORD GROUP 7`, `LABEL GROUP 7 …`, `DELETE GROUP 7`.

### PALETTES
- LIST: kind strip IP / CP / PR (FP/BP appear when the rig has movers, no banner), tiles with number, label, swatch.
  Click posts `CP 205`.
- DETAIL: values as a small table: rows = fixture types in the scope, columns = the parameters they have, cells typed.
  Per-fixture overrides as extra rows marked `CH 143`. Scope (studio-wide or groups) as group chips.
- CONTEXT: LIVE (which looks on output use it), USED BY, DELETE.
- Commands: `CP 205` (select; on its own it never applies), `GROUP 3 CP 205` (apply: blind on EDIT, live elsewhere),
  `RECORD CP 205` (from EDIT selection), `UPDATE CP 205`, `LABEL CP 205 …`, `DELETE CP 205`. Same for `IP`, `PR`.

### SUBS
- LIST: stored number, `ADD ▲` / `INH ▼` tag, label, level with mark (`▲ 70` blue when up, `▼ 40` amber when an INH is
  pulled down, dim `0`/`100` at rest).
- DETAIL: NAME, TYPE (ADD▲ / INH▼), CONTENTS as one channel table like GROUPS (groups as chips above it). The SELECT box
  and the second picker go; picks build the selection on the line (`GROUP 23 - CH 8 + CH 12`), `RECORD SUB 4` stores it.
- CONTEXT: FADER (click value to type, 0 / FULL, TIME), PRIORITY + HTP/LTP for ADD only, USED BY, DELETE.
- Commands: `SUB 4` (select), `SUB 4 AT 70 TIME 3/1`, `GROUP 23 - CH 8 RECORD SUB 4 [INH]`, `LABEL SUB 4 Desk dim`,
  `SUB 4 PRIORITY 8`, `SUB 4 HTP`, `DELETE SUB 4`.

### PLAYBACK → **STACK** (recommended, decision D2)
The useful part is the live priority stack; the 21-row settings table is noise for a page operators may open.
- Main: the CONTROL PRIORITY stack, bigger, per space, live: each layer with what's in it now (`LOOKS + CUES · NIGHT + LIST
  2/5`, `SUBS · ▲ Desk 70`, `M · 3 CH`, `P · 1 CH`). Click an item in a layer posts its noun (`LIST 2`, `SUB 4`,
  `LOOK NIGHT`, `CH 41`); the operator types `RELEASE`, `AT 0`, `UNPARK`. Nothing runs on click.
- Side: EXCEPTIONS: only looks and lists that are not `5 / LTP`, with their setting. `+ SET` opens the look picker.
- Look settings move to the EDIT look header (already shows `P5 LTP`) and the line: `LOOK NIGHT PRIORITY 8`, `LOOK NIGHT HTP`.
- A `SOURCE CH 41` result can open STACK with that channel's chain highlighted (ties to QUERY later).

---

## 4. Record targets and playback verbs

AC's question (Dec 6): "If I'm in Edit, editing a cue, isn't that the record target?" Yes. The confusion is in the
current build, not the idea: today EDIT can only open **looks**, but its record panel calls them CUE.

### 4.1 Two kinds of stored state, and why both exist
| | LOOK | CUE |
|---|---|---|
| What | A named stage state: `NIGHT`, `ATG`, `ELECTION` | A numbered step in a cue list: `2/5` |
| Has | levels, palettes, fade time, layer, priority | a look **or** its own moves, plus time, delay, FOLLOW, HANG, LINK, mode (CUE ONLY / TRACK) |
| Fired by | automation: RossTalk `LOOK main night`, Companion, STUDIO tiles | sequence: GO / BACK in the list, or a jump to it |
| Order | none | by number |

KGO's day is mostly looks fired by automation. Cue lists are for sequences (election open, a show segment). A cue
can point at a look, so one look can be used by many cues. Eos analogy: a look is like a preset you fire directly; a
cue is a cue.

### 4.2 Record target = what is open in the editor
**§4 decided: yes (AC, 2026-12-06).**

- **A named target works on every page.** `RECORD GROUP 7` records group 7 from the current channel selection
  whether you are on CUES, SUBS or EDIT; it never touches the open cue. The page only decides what a **bare**
  `RECORD` / `UPDATE` means (EDIT: the open look or cue; CUES: the selected cue, from stage). Same line, same result
  everywhere, so macros and RossTalk (which have no page) behave the same. The answer says what was written
  (`GROUP 7 RECORDED · 12 CH`); with nothing selected it refuses (`NOTHING SELECTED`).
  **Decided (AC, 2026-12-06):** valid on any page when the selection has channels. A free number records a new
  group. A number already in use asks `REPLACE GROUP 7?` once. Re-recording a group from its own edited selection
  (`GROUP 7 + CH 106 RECORD GROUP 7`) is that same replace. The same rule applies to SUB, CP/IP/PR and CUE.
- EDIT opens one target at a time. Today it can be a **look**; proposed: it can also be a **cue**.
  Selecting `LOOK NIGHT` or `CUE 2/5` on the line (or clicking it in the LOOKS / LISTS column on EDIT) opens it blind.
  The editor header names the target: `EDITING · CUE 2/5 · LIST 2 TRACK` or `EDITING · LOOK NIGHT v7`.
- `UPDATE` writes the editor into the open target. For a cue in a TRACK list it asks `CUE ONLY / TRACK` (spec §7).
- `RECORD` with no object writes to the open target too (same as UPDATE when it exists).
- `RECORD <object>` writes the editor (or the current selection's slice of it) to a **named** target:
  `RECORD CUE 2/6`, `RECORD LOOK ATG`, `RECORD SUB 4`, `RECORD CP 205`, `RECORD GROUP 7`.
- If the open cue points at a look, UPDATE asks once: `UPDATE LOOK NIGHT` (every cue using it changes) or
  `CUE 2/5 ONLY` (the cue gets its own moves and stops pointing at the look).
- On the CUES page nothing is open in an editor, so `RECORD CUE 2/6` takes what is on stage (MANUAL), as today.
- EDIT's record panel button reads `RECORD LOOK` when the target is a look, `RECORD CUE` only when it is a cue.

### 4.3 Playback verbs: separate words by what they do, not by what they act on
| Verb | Means | Examples |
|---|---|---|
| `GO` | **advance**: next cue in a list. Takes no name. | `GO`, `GO LIST 2` |
| `BACK` / `HOLD` / `RELEASE` | step back, freeze, let go | `BACK LIST 2`, `RELEASE LIST 2` |
| `TAKE` | **jump**: put this target on stage now | `TAKE LOOK NIGHT`, `TAKE NIGHT`, `TAKE CUE 2/5` |

- `GOTO CUE 2/5` stays as an alias of `TAKE CUE 2/5` (Eos habit, RossTalk already uses GOTO).
- `FIRE` stays an alias of `TAKE`.
- `GO NIGHT` is no longer accepted: today it means TAKE, which reads like "advance list NIGHT". The answer is
  `GO TAKES NO NAME · TAKE NIGHT?` so the habit is corrected, not guessed.
- Selecting never plays: `CUE 2/5` or `LOOK NIGHT` alone selects (and opens it on EDIT). Only GO / BACK / HOLD /
  RELEASE / TAKE change the stage, and on EDIT only TAKE leaves blind.
- `CUE 201/4.5` keeps its 3D-editor fallback (look `q201-4_5`) until 3D-editor cues import as real lists.

### 4.4 Setting cue fields on the line
One word per field, any order, several on one line. No positional slashes beyond up/down. Fields you don't name
stay as they are. A field word with no value clears it (same idea as `CH 101 AT` releasing).

`CUE 2/5 TIME 3/5 DELAY 1 FOLLOW 2 LABEL Open`

| Word | Sets | Forms |
|---|---|---|
| `TIME` | fade up / down | `TIME 3` both, `TIME 3/5` up 3 down 5, `TIME 3/` up only, `TIME /5` down only |
| `DELAY` | delay before the fade, up / down | same forms as TIME |
| `FOLLOW` | auto-GO the next cue n s after this one **starts** | `FOLLOW 2`, `FOLLOW` clears |
| `HANG` | auto-GO the next cue n s after this one **completes** | `HANG 5`, `HANG` clears |
| `LINK` | GO goes to this cue instead of the next number | `LINK 2/1`, `LINK 1`, `LINK` clears |
| `LOOP` | times a LINK repeats | `LOOP 3`, `LOOP INF`, `LOOP` clears |
| `LOOK` | the look the cue plays | `LOOK NIGHT`, `LOOK` clears (cue keeps its own moves) |
| `BLOCK` / `ALLFADE` | flags | `BLOCK`, `BLOCK OFF` |
| `LABEL` | label (rest of the line) | `LABEL Election open`; must come last |

Per-channel or per-attribute times (approved Dec 5) use the same words after a selection, inside the open cue or look:
`CH 101 THRU 105 COLOUR TIME 2`, `GROUP 3 DELAY 1`.

- **DELAY, not WAIT.** Eos and the show file call the pre-fade wait DELAY. `WAIT n` is already reserved for the pause
  between macro steps (control model, MACROS), so it is not a cue word.
- The CUES inspector fields post exactly these words, so the history shows `CUE 2/5 FOLLOW 2`, not a form save.

## 5. Order of work (proposed, after decisions)
1. Shared: P2 one space, P6 strip notes to F1, P8 tags, S10 header fixes. Small, UI only.
2. Parser rebuild (CLI plan P0–P1). Everything below depends on it.
3. P3/P4 wiring per page, in this order: PALETTES (no wiring today), SUBS, GROUPS, CUES, STACK.
4. P5 stored numbers (show file + migration, Node + Rust).
5. P1 skeleton pass and P10 USED BY (one server call, Node + Rust).
6. CUES SHEET + FLEXI (Phase 2 item).

## 6. Decisions for AC
- **D1** Stored numbers for groups and subs, migrated once from today's order. **Decided: yes (AC, 2026-12-06).**
- **D2** PLAYBACK becomes STACK (live stack + exceptions; look priority moves to EDIT + line). **Decided: yes (AC, 2026-12-06).**
- Defaults unless AC says otherwise: P3 nouns-not-verbs on click; EDIT opens cues as well as looks (§4); one EDIT space (P2);
  notes move to F1 (P6). Parser questions (`-`, sticky selection, LIVE/BLIND badge, server-side parsing, undo) are in
  the CLI plan §5 and not repeated here.

## 7. What this needs from the parser (sent to the CLI plan thread)
1. `CUE l/q` alone **selects**; only `GOTO` jumps. Today it jumps when the list exists.
2. Group membership through the selection: `GROUP 7 + CH 106 RECORD GROUP 7` (no ADD/REMOVE words). **Decided: yes (AC, 2026-12-06).**
3. Objects resolve by **stored number** (D1) for GROUP and SUB, not list position.
4. Object field setters: `CUE 2/5 TIME 3/5`, `CUE 2/5 FOLLOW 2`, `CUE 2/5 LOOK NIGHT`, `LIST 2 TRACK`, `SUB 4 PRIORITY 8`.
   Cue field words and forms: §4.4 (one word per field, chainable, bare word clears, DELAY not WAIT).
5. §4: `GO` = advance, takes no name; `TAKE <target>` = jump (`TAKE LOOK NIGHT`, `TAKE CUE 2/5`; GOTO and FIRE aliases).
   RECORD/UPDATE with no object write to the target open in EDIT (look or cue); `RECORD <object>` names one.
6. One EDIT space per tab, shown on the bar with LIVE / BLIND.
