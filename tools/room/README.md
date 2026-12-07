# Room builder

Makes a VIEWER pack (`rig.json` + `model.glb`, format in `src/look/viewer-pack.js`) for any space from numbers. No 3D model of the space is needed; a supplied GLB can replace the generated boxes later with no change to `rig.json`.

Part of the studio viewer add-on. The look server loads it only when it is installed (`src/look/viewer-room.js`; the `-core` build leaves `tools/room` out) to build a show's viewer room from an Eos import and to serve the plan editor at `/viewer/room/editor/`. Its tie to QLX is the pack format, checked with `rigProblems()`.

## Scope

Model what the light falls on and where it hangs from:

- the stage or set, props, desks, risers
- talent marks (`areas`, the default aim points)
- hanging positions

Walls and a cyc are optional stand-ins. With neither, the space is open (remote or outdoor stage). Backgrounds, buildings and daylight are out of scope.

## Run

```
node tools/room/room-pack.js <room.json> --out=<pack dir>
node tools/room/room-pack.js <survey.json> --out=<pack dir>
node tools/room/room-pack.js <room.json> --show=<show.qlx.json> --out=<pack dir>
node tools/room/room-pack.js <room.json> --model=<site.glb> --model-units=m --model-rotate=90 --model-offset=0,0,0 --out=<pack dir>
node tools/room/room-pack.js <room.json> --check
```

Then start the look server with `--viewer-pack=<pack dir>` and open `/viewer`.

| Input | Gives |
|---|---|
| `room.json` (`qlxRoom 1`) | spaces, positions, set, areas, fixtures |
| site survey export (`qlxSurvey 1`) | the same, read from the survey: `pipes` become pipe positions, `fixture.pipe` the position |
| `--show` | fixtures from a show's `map` positions (patch import or hand-made show), snapped to the nearest horizontal run within 3 ft, else at grid height. Fixtures the room spec places keep the spec's placement. |
| `--model` | replaces the box model. Each top-level node takes the scale, turn and offset, so `show` / `hide` / `layers` still match node names. Prints the model's bounds in pack units for lining it up. |

Output: `rig.json`, `model.glb`, `boxes.json` (generated boxes, for plot tools).

## Editor

Plan view of one space at a time. Reads and writes the same room spec as `room-pack.js`; typed specs and edited specs are interchangeable.

```
node tools/room/editor/serve.js
```

Open `http://127.0.0.1:8090/editor/` (`?example=studio`, `nave`, `outdoor-stage` for a sample). `--port=`, `--host=0.0.0.0` for a tablet on the same network.

From a look server: `/viewer` > EDIT ROOM opens the editor on the show's room (`<show>.viewer/room.json`). SAVE TO QLX (Setup PIN) rebuilds `rig.json` and `model.glb` there with the show's fixtures; the viewer reloads. The files it replaces go to `.prev/`.

| Control | Does |
|---|---|
| POSITION / SET / MARK / FIXTURE | place at the next click (Shift: keep the tool) |
| drag | move. Line ends and set corners have handles. |
| drag a fixture | onto the nearest position within reach, else free at that point |
| drag a fixture's aim handle | onto a mark, else a point at talent height |
| inspector | every field of the selection; ids rename what refers to them; TYPE keeps the position where it is |
| OPEN / SAVE | room spec, survey export or Eos ASCII export (`.asc`) in, room spec out |
| UNDERLAY (space) | LOAD an Eos `.asc` (pick the magic sheet) or any SVG under the plan. FIT TO RIG lines the sheet's channel symbols up with the placed fixtures; OPACITY, SCALE, ROT, X, Z by hand. To clean a sheet up, edit the SVG from `eos-import.js --svg` (or ms-N.svg) in a drawing program and LOAD it: same extent keeps the fit, and symbols left with `data-chan` still work for FIT TO RIG. Saved on the space as `underlay`; the pack ignores it. |
| SIDE VIEW | in the inspector for a vertical pipe, boom or stand (or a fixture on one): its fixtures at their heights; drag one up or down to set AT (0.5 ft snap, Shift: none). The plan stacks them on one point. |
| SAVE TO QLX | from a look server only: the room to the show's viewer pack, rebuilt in place |
| PACK | `rig.json` + `model.glb`, built in the page (same output as `room-pack.js` without `--show` / `--model`) |
| keys | Ctrl+Z / Ctrl+Y, Del, Esc, F fit, R / Shift+R turn a set piece 15 degrees, arrows nudge (Shift x4), Shift while dragging: no snap |

Work in progress saves in the browser (local storage). Fixtures from a show (`--show`) and a site model (`--model`) are added by `room-pack.js`.

## Eos import

`eos-import.js` reads an Eos ASCII export (File > Export > ASCII):

```
node tools/room/eos-import.js <show.asc> --list
node tools/room/eos-import.js <show.asc> --svg=<dir> [--sheet=N]
node tools/room/eos-import.js <show.asc> --room=<out.room.json> [--sheet=N|none] [--name=..] [--space=id] [--units=ft|m]
```

| Option | Gives |
|---|---|
| `--list` | each magic sheet: number, label, items, targets, channel symbols; sheets that look like copies (`v2`, `copy`) marked |
| `--svg` | one SVG per magic sheet and an `index.html` to look through them |
| `--room` | room spec from Augment3d: fixtures sharing x and z become vertical pipes (`L1`, `R1`, ... numbered from the house), three or more at one height on a line become a pipe run, focus labels become marks (aim where the beam meets 5.2 ft). The magic sheet with the most channel symbols (or `--sheet`) goes on as the underlay, fitted to the rig; channels on the sheet with no Augment3d position are placed from it, height guessed. |

Augment3d axes: metres, x across, y depth (+ upstage), z up; room: x, y up, z = -y. Magic sheets are often schematic (pipes drawn as elevations), so set pieces traced over one are approximate. Show files and their output are site data: keep them out of this repo.

## Room spec

Feet (or `"units": "m"`). Each space: origin at the centre of the floor, y up, -z upstage, +z toward the cameras / audience.

```json
{
 "qlxRoom": 1, "name": "Studio", "units": "ft",
 "spaces": [{
  "id": "studio", "width": 50, "depth": 40, "height": 20, "gridHeight": 15,
  "walls": { "sides": ["back", "left", "right"] },
  "cyc": { "side": "back", "width": 30, "height": 14, "cove": 2 },
  "positions": [
   { "id": "P1", "type": "pipe", "axis": "x", "at": -14 },
   { "id": "SL1", "type": "pipe", "axis": "z", "at": -23, "height": 24, "from": -40, "to": -15 },
   { "id": "B1", "type": "boom", "x": 18, "z": 4, "height": 10 }
  ],
  "areas": [{ "id": "desk", "x": 8, "z": 2 }],
  "set": [{ "name": "Desk", "type": "desk", "x": 8, "z": 0, "w": 10, "d": 3, "h": 3 }]
 }],
 "fixtures": [
  { "id": "101", "space": "studio", "position": "P1", "at": 4, "aim": { "area": "desk" }, "type": "LED soft panel" }
 ]
}
```

Positions:

| type | fields | fixture `at` |
|---|---|---|
| `pipe` | `axis` x or z, `at`, `height`, `from`, `to` (default: wall to wall). `axis` z near a wall is a side pipe. `axis` y: vertical pipe at `x`, `z` | distance along the pipe |
| `grid` | `height`, `spacing` [x, z], `from` [x, z], `to` [x, z] | none: give `pos` [x, null, z] |
| `boom`, `stand` | `x`, `z`, `height`, `base` | height on it (default top) |
| `truss` | as pipe; `legs` adds a tower each end | distance along |
| `catwalk` | as pipe, `width`; fixtures clamp to the room-side rail | distance along |
| `floor` | `height` (default 1) | none: give `pos` |

Fixture height defaults: 1 ft under a pipe or grid (1.1 for panels), 1.6 under truss, 3 ft over a catwalk deck. `pos` [x, y, z] wins over any of these, per component (`null` keeps the default).

Aim: `{ "area": id }`, `[x, y, z]`, or default: the nearest area; with no areas, across to the room's centre line (booms and stands: the centre).

Set `type`: `box`, `desk`, `riser`, `flat`, `wall`, `screen`, `column`, `green`. Fields `x`, `z`, `y` (base), `w`, `d`, `h`, `rot` (degrees about y), `mat`.

Model node names: `ROOM_floor_*`, `ROOM_wall_*`, `ROOM_cyc_*`, `POS_<space>_<position>`, `SET_<type>_<space>_<name>`. The pack's `layers` map WALLS to walls and cyc, GRID to positions; `xray` covers walls, cyc, positions and scenery.

Examples: `examples/studio.room.json`, `examples/nave.room.json` (side pipes on both walls, balcony rail, chancel booms), `examples/outdoor-stage.room.json` (stands and a ground truss, no walls). Site data (station rooms, shows, models) stays out of this repo.
