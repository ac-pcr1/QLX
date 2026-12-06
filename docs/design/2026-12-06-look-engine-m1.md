# Look engine, milestone 1: headless look playback

Status: built on `claude/project-thread-sg3wvp`, draft PR into `dev`. Source: AC's "Lighting console data model
design" chat and the CLI plan (`2026-12-06-cli-plan.md`), with AC's Dec 6 answers (base looks absolute against a
per-space HOME, layer looks become OVERLAYs).

Goal: enough to retire a CueServer for one space. One show file, RossTalk and closures in, sACN out, no panel.

## What it is

A non-tracking look server. Each space shows one base look at a time; a look is absolute against the space's
HOME, so firing it twice gives the same output and nothing carries over from what was up before.

Per space, every frame, as a pure function of the show file, the runtime state and the clock:

```
home -> base look (crossfade from what was showing) -> overlays (priority, then start time)
     -> programmer -> grand master (intensity only) -> safe (work light)
```

- GM sits under SAFE, so nothing dims the work light (AC, Dec 6; KGO's work lights aren't on DMX anyway).
- HOME is a palette, as in Eos (AC, Dec 6). See "Home palette" below.
- Overlays merge LTP (crossfade) or HTP (intensity). An overlay can belong to an exclusive group (one set
  overlay at a time) and can be a hit: `{hold, retrigger: restart | ignore | stack}`; a hit releases itself.
- FX slots in above overlays in milestone 3.

## Show file (`*.qlx.json`, version 1)

`qlx`, `name`, `output`, `spaces`, `profiles`, `fixtures`, `groups`, `presets`, `looks`, `overlays`, `triggers`.
`examples/sample-show.qlx.json` is a made-up two-space show that uses every part.

- Parameters are physical: intensity %, CCT in kelvin, hue in degrees, and so on. Profiles map them to DMX slots
  (8 or 16 bit, range, invert, home). Eos-style `params` lists are read too.
- A bicolour fixture with only warm and cool channels gets a CCT: the split is linear in mireds.
- A fixture's trim scales its intensity (%) and offsets its other parameters.
- Looks and overlays reference groups, fixtures and presets. Changing a preset changes every look that uses it.
- Loading checks everything and lists every error: universe ownership, patch overlaps and footprints, group
  loops, dangling presets, triggers that point nowhere. `migrateShow` upgrades older versions (none yet).

## Home palette

What a fixture rests at when no look sets it. Like an Eos home colour palette, it is a preset the show names:

```json
"homePalette": "home-white",
"presets": { "home-white": { "name": "Home: 5600 K white",
  "profiles": { "bicolour-panel": { "cct": 5600 }, "bicolour-raw": { "cct": 5450 } },
  "values":   { "key-r": { "cct": 5520 } } } }
```

- By fixture type first (`profiles`), then by group, then by fixture (`values`) for measured tweaks. The value is
  whatever that unit needs to land on the studio white, so one type can sit at 5450 K to read as 5600 K.
- A space can name its own palette (`spaces.<id>.homePalette`), and its `home` block goes on top of the palette.
- Looks can call the palette like any preset, so "back to white" is just a reference to it.
- A parameter the palette leaves out rests at the profile's slot `home`. A variable-CCT fixture with no setpoint
  anywhere rests at 5600 K, and the show file gets a warning naming the types, so it never happens silently.

## Fades

Computed from timestamps, never stepped, so a restart or a failover lands on the same value.

- Timing per class: intensity, color, other. Intensity can have separate up and down times.
- CCT fades in mireds; hue takes the short way round.
- A fire stores a snapshot of what was showing, so a look fired mid-fade starts from where things are.

## Commands and triggers

One command shape for every input: `{op: fire | overlay | release | panic | gm | blackout, ...}`. A trigger is
one command or a list. Every input, mapped or not, goes to the trigger log.

RossTalk: mapped text (exact), `GPI n`, and built-in verbs:
`LOOK sp look`, `TAKE look`, `OVERLAY sp ov ON|OFF`, `HIT sp ov`, `RELEASE sp|ALL`, `SAFE sp [OFF]`,
`PANIC sp`, `GM sp n [TIME t]`, `BLACKOUT sp [OFF]`.

## Output

sACN at a fixed rate (`output.rateHz`), each universe at its space's priority. A space with `sync` set sends
E1.31 sync after its universes, so the main studio's four universes change on the same frame. Stopping sends
stream-terminated packets.

## Runtime state

Plain JSON with a sequence number, saved on every change and on exit, restored at start. A copy refuses an
older record. This is the base for failover (milestone 5).

## Importing a station file

`tools/show-from-station.js --station=<id>` turns a station file into a show file:

- Fixture types become profiles; fixtures keep their Eos channel numbers. Addresses with no fixture become
  one-channel dimmers.
- The first look's layer holds base looks; other layers become exclusive overlays. A look's `then` becomes a
  trigger list.
- The work-lights group, or else the `work` look, becomes SAFE. For KFSN this is provisional: there is no
  KFSN lighting plan yet, so the work look comes up over the current look until someone says otherwise.
- Each space gets a home palette (`<space>.home`): every variable-CCT type at the space's CCT default (5600 K),
  ready for measured setpoints. A space CCT master's channels rest at its default level through the palette.
- Not carried yet: the on-air flag, Companion CC triggers. (Chases are carried as chase FX from milestone 3.)

Every base look in both station files renders the same DMX as the existing engine to within one step. The one
intended difference (AC, Dec 6): an unlit fixture rests its other channels at home, so a variable-CCT fixture
sits at its home palette setpoint where the existing engine leaves 0, like Eos's home palette.

## KGO 3D

KGO 3D's cue editor (merged into its main Dec 6) saves cues as looks through the existing server's
`POST /api/spaces/:id/cues/save` and reads the live feed over the existing WebSocket. This PR leaves the server,
the existing engine and both of those untouched, so the two don't conflict. Looks saved that way land in the
existing engine's look store, which the station importer doesn't read yet; pointing KGO 3D at the look engine
needs its HTTP and WebSocket side, which comes with the web UI (milestone 4).

## Not in milestone 1

- FX, chases and hit chases (M3); the on-air flag; a CCT master command; OSC and HTTP inputs.
- Programming and the CLI: milestone 2, `2026-12-06-look-engine-m2.md`.
- The Rust port. The existing engine is kept at Node/Rust parity; the look engine is Node only so far.
- The real Eos show file: the sample and the two imported station files stand in until AC sends it.
- Importers for standard show files (Eos, MA, CueServer) into `.qlx`: a later stage (AC, Dec 6).
