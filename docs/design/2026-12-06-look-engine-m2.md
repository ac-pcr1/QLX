# Look engine, milestone 2: programming and the command line

Builds on milestone 1 (headless look playback, `src/look/`). Everything here is Node, pure JS, and goes through the
same typed commands as the triggers. Spec: `docs/design/2026-12-06-cli-plan.md` and AC's data model chat.

## What it adds

- **Two typing layers per space.** `PROGRAMMER` (EDIT on the bar) and `MANUAL` (RUN on the bar). Resolve order is
  now home > base look > overlays > FX (M3) > MANUAL > PROGRAMMER > GM > SAFE.
  - The programmer reaches stage as you type while the space is off air, with an ON STAGE badge on the bar. On air
    it drops to the stage map only (`resolved(now, { preview: true })`). `ONAIR <space> [OFF]` sets the flag (also
    from RossTalk `ONAIR <space>|ALL [OFF]`).
  - Only `CLEAR` and `RELEASE` take the programmer away (AC). TAKE keeps it.
  - MANUAL shows on air. TAKE clears it unless the space says `"manualOnTake": "keep"`. RELEASE clears both.
  - Values: absolute, relative (`AT +10`), palette references (`CP 3`, `PALETTE key-day`), and `TIME` fades
    from what shows now. Out-of-range values are refused; relative ones clamp.
  - Layer entries that point at a fixture, parameter or palette that has gone are dropped on reload and hand-over.
- **Recording into the show file** (`src/look/program.js`): `RECORD`/`UPDATE` of looks, overlays, palettes and
  groups, plus `DELETE`, `COPY`, `LABEL` and look/overlay fields (timing, tags, priority, merge, in/out, exclusive,
  hit and retrigger).
  - Named RECORD rule: a new name creates; a name in use asks `REPLACE <name>?` once; nothing selected records
    nothing. Re-recording a group with itself in the selection doesn't ask.
  - `RECORD LOOK x` with a look open starts from that look. `UPDATE` keeps what the look had and lays the
    programmer over it. `RECORD ... STAGE` records what shows (minus home), not only the programmer.
  - Over a palette reference, `UPDATE` asks once: `UPDATE PALETTE KEY-DAY / THIS LOOK ONLY?`.
  - Palettes are numbered per kind: `CP` colour, `IP` intensity, `PR` everything (`cp5`, `ip2`, `pr1`). Recording
    one keeps only that kind of parameter, and the programmer then points at it, as on Eos. Groups are numbered
    too (`GROUP 7` is `g7`). Duplicate numbers are a load error.
  - Written blocks are compacted: one line per group where all its fixtures agree, and `{ "preset": id }` where a
    block is exactly one palette.
  - Every edit is worked out on the document, reloaded and checked like a file from disk, and refused with the
    first error (`REFUSED: TRIGGER GPI "1": NO LOOK "DAY"`). An accepted edit swaps the show in place (what is up stays
    up) and saves the file atomically.
- **The command line** (`src/look/cli/`): `parse(line, ctx, show)` gives the typed commands and a canonical echo;
  `printCommand` prints them back (round trip is tested). `CommandLine` adds the bar: EDIT/RUN, the open look,
  sticky selection, empty Enter recalls the last line, and asks answered by number or by typing the answer.
  `HELP` lists the grammar.
- **Triggers carry playback commands only.** A trigger with `record`, `set` and so on is a load error.
- **Headless REPL:** `node src/look/headless.js <show> --cli [--setup-pin 1234]` (or `QLX_SETUP_PIN`). `EDIT`,
  `RUN`, `UNLOCK <pin>`, `LOCK`.

## Decisions to check (AC)

- **The Setup PIN guards the config pages only** (AC, Dec 6): group and palette edits here, Patch on the server.
  Recording and editing looks and overlays, playback and typing levels don't need it.
- **MANUAL lives in the look engine** with the `manualOnTake` space setting, default clear (AC: fine as built).
- **BACK un-takes** (AC, Dec 6): the look that was up before the last TAKE or RELEASE comes back with its own
  timing (or `BACK TIME t`); overlays, MANUAL and the programmer stay as they are. From the first TAKE it goes to
  home. BACK again swaps back. `BACK ALL`, RossTalk `BACK <space>|ALL`, and triggers may carry it (a GPI un-take).
  RELEASE still goes all the way to home and empties the programmer and MANUAL.
- The CLI lives in `src/look/cli/`, not `public/v2/cli`, so the server, the REPL and the web UI share one parser.

## Not in milestone 2

- UNDO of edits; the on-air TAKE rule (ask, allow or block a TAKE while on air).
- `/api/cmd`, OSC, and RossTalk free-text command lines: the inputs side comes with the web UI (M4).
- FX (milestone 3, `2026-12-06-look-engine-m3.md`), the web UI (M4), failover (M5), the Rust port.
- Cue words (`CUE`, `GO`, `FOLLOW`...): deferred with cue lists (AC, Dec 6).

## Tests

`test/look-program.test.js` (layers, on air, fades, palette refs, record/update/replace, palettes, groups,
housekeeping, the Setup PIN on groups and palettes) and `test/look-cli.test.js` (golden corpus of ~95 lines in `test/cli/look-corpus.json`,
round trip, fuzz, the bar, and typed lines to DMX). `npm test`: all pass except
`server.test.js` "Setup is programmer only", which fails the same way on `dev` before this work.
