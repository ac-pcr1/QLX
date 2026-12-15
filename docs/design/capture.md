# DMX capture and record (LABS)

Status: first cut, Dec 15 2026. Needs hardware/stream testing (see end).

## What it is
Record an sACN stream that something else is playing (another console, a playback system) into Q-LX. Fed by
`look/sacn_monitor.rs`. Art-Net input needs a second listener, not built. sACN only for now.

## Modes
- SNAPSHOT: freeze the merged levels of the chosen universes into one cue.
- STEP: start a recording, then each STEP adds the current levels as the next cue. Builds a cue list from a running show.
- TIMELINE: sample at 20 Hz, store only slots that changed, with a time. START and STOP. Capped at 200 000 events.

## What is stored
`<show>.captures.json`. One entry per capture: id, name, mode, at, universes, `merged: true`.
- cues (SNAPSHOT, STEP): `{ n, at, levels: { "<universe>": base64(512) } }`
- TIMELINE: `base` (first full frame per universe) and `events: [[ms, universe, slot 1-512, level]]`
Levels are the monitor's merged result (priority, then HTP at equal priority, per slot), so a recording of two sources
is a recording of what the fixtures saw. Raw channel levels only: no mapping to fixtures yet. Fixtures can be found
afterwards from the patch (the sACN page already outlines them).
Only universes with a live source are recorded. This box's own output is left out (it is what we play, not what we record). Nothing live gives `NOTHING LIVE`.

## Where it shows
- sACN page: REC panel (universe is the selected one or all live), SNAPSHOT / STEP / TIMELINE, STOP, list.
- TOOLS > LABS: CAPTURES list with download (JSON) and delete.
- API: `GET /api/capture[?id=]`, `POST /api/capture { op, ... }`. Operator role.

## Cue-list player
qlx has no cue-list/tracking engine: the Node UX1 one was not ported, and looks here are fixture-parameter based, not
raw. So the player has two parts, neither built in this cut:
1. Raw layer in the output: a universe frame played straight into `SacnOut.tick` below the look engine, owned by LABS.
2. A small list with GO / BACK over a capture's cues.
Migrating to the full app later means converting raw cues to looks through the patch.

## Not built
- CLI words (CAPTURE ...): the parser lives in qlx-cli and the WASM build; not touched in this cut.
- Art-Net input, mapping to fixtures, the raw output layer and the player (above).
- Never run against a real console or playback system; tested with unit tests and a hand-made packet feed only.

## Future source: live Eos console over OSC (not built)
ETCLabs EosSyncLib (github.com/ETCLabs/EosSyncLib, unofficial, MIT) reads show data live from a running Eos console
over OSC. A small Rust Eos client on Q-LX's existing OSC codec (`look/osc.rs`) could read the console's patch, groups
and cue boundaries. Uses:
- Map recorded raw levels to fixtures (the gap noted above).
- Use cue boundaries to place STEP cues instead of a key press.
- A live import-from-console option for the Eos importer.
Later phase. Idea from AC, Dec 15.
