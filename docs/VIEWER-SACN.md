# VIEWER and SACN pages

Both run on the look server (`node src/look/server.js`), open from the panel's top bar (VIEWER, SACN) or directly, and are read only.

## VIEWER: `/viewer`
The rig in 3D, on the look server's live levels (`{ type: 'levels' }` on `/ws`, 10 per second).
- LIVE: what goes out. STAGE: with the programmer.
- BEAMS (B): beams on lit fixtures. LIGHT (L): the fixtures light the set. Lit fixtures are banked by target (6 ft cells) and side (N/S/E/W/top); the 24 strongest banks become spot lights, the 4 strongest cast shadows, the rest add to the nearest bank. A fixture at full gives the same light on its target at any trim. FRAME (F). AMB: room light. EXP: exposure.
- Hover a fixture: id, label, level, universe/address.
- FC (C) and MAP (M): footcandle estimate, below.

Taken from KGO 3D (`src/studios/build/viewer_app.js`): fixture heads (spot, fresnel, soft panel), lens glow, the additive beam shader, brightness `level^0.55` times a per-type gain (Maverick 1.5, Force 1.35, Cineo 1.1), the Studio 1 placement. Left in KGO 3D: building, cable, cameras, jib, green screen simulation, room sets, cue player and cue editor, site menu.

### An add-on
The viewer is separate from the controller. The engine, the panel and sACN out don't use it. It is a page that reads the same level feed as any client, and three.js loads only in the browser that opens `/viewer`.
- `--no-viewer`: no `/viewer` routes, no pack, no VIEWER link in the panel. `/api/viewer` answers `VIEWER OFF`.
- Without `public/viewer` installed the server runs the same way, so an install can leave the folder out.
- `node tools/sea/build.mjs --no-viewer` builds `qlx-<version>-<os>-<arch>-core` without it (about 0.9 MB smaller).
- Kept with the viewer off: the `levels`, `show` and `render` socket messages, which KGO 3D's live link uses.

### Where the rig hangs
1. A viewer pack, if the server has one: `--viewer-pack=<dir>`, `QLX_VIEWER_PACK`, `<--data>/viewer`, or `~/QLX/viewer` (first with a `rig.json`). Format in `src/look/viewer-pack.js`. Fixtures match by QLX fixture id; a fixture not in the pack is not drawn (UNPLACED count).
2. No pack: the show's `fixtures.<id>.map` (x, y in % of the plan) at 15 ft trim, the rest in rows, aimed in toward the middle.

### KGO Studio 1 pack
The pack holds the station's building model, so it stays on the PC and never goes in this repo (`*.glb` is git-ignored).
```
node tools/kgo3d-viewer-pack.js --kgo3d=<KGO 3D checkout>
```
Writes `~/QLX/viewer/model.glb` and `rig.json` (Studio 1: 112 fixtures by Eos channel, the QLX fixture id in an Eos import). Restart the server.

The KGO 3D model is the whole building. The pack keeps Studio 1's grid, steel, set, walls and floor (`show`), drops the
fixture stand-ins and the green screen (`hide`), and cuts the model to the rig's footprint (`clip`: 12 ft round the
fixtures, floor to just over the steel). Rerun the tool after an update to get these.

HUD: WALLS and GRID hide the studio walls and the grid and steel; X-RAY (X) makes the walls, grid and set scenery
see-through, leaving the floor and desks solid so the light landing on them shows.

### Footcandles: FC (C), MAP (M)
An estimate from the live levels, for checking against a meter. Direct light only: no bounce, no shadow, no spill off the set.
- FC: click the set or floor to drop a pin (up to 24). Each pin reads V (facing the camera's horizontal direction) and H (up), in fc, at pin height (PIN STAND 5.2 ft, SIT 4.0 ft). Hover a pin for its top 5 fixtures. CLR PINS removes them.
- MAP: off, FACE (vertical fc at pin height, facing the camera) or FLOOR (horizontal fc at the floor), over the rig's footprint plus 6 ft. Legend shows the maximum.
- Per fixture: E = cd(angle) / d² × cos(incidence) × dimming × colour. cd at full and beam/field angles per type in `public/viewer/fc.js`, from published photometrics where found (source in each entry); entries marked guessed are guesses.
- DIM: LIN (output follows level) or SQ (level²). Dimmer channels are always square.
- CAL: one factor on everything. Set it so a pin matches the meter at the same spot, height and facing.
- Settings and pins are kept in the browser (localStorage).

## SACN: `/sacn`
sACN View style monitor. The look server listens on UDP 5568: the show's universes, any universe added with WATCH, and the discovery group (239.255.250.214). This box's own stream comes from the output tap, so it shows with unicast output too; ON WIRE says whether it is also heard on the network.
- UNIVERSES: live sources, top priority, packets/s; MERGE (two or more sources at the top priority), PAP, SYNC, PREVIEW, DISC (announced, not heard).
- Slot grid: LEVEL (%, DMX, HEX), PRIORITY (per slot, after per-address priority), SOURCE (winning source). Merge as a receiver: highest priority, HTP between equals, PAP 0 = not driven.
- SOURCES ON UNIVERSE and ALL SOURCES: name, IP, CID, priority, packets/s, sequence errors (E1.31 6.7.2), sync address, slots, LIVE / LOST (2.5 s) / TERMINATED.
- API: `GET /api/sacn?universe=n`, `POST /api/sacn/watch {universe, off}`, WebSocket `{ type: 'sacn', on: true, universe: n }` (4 per second).
- Options: on with sACN out; `--no-sacn-monitor` off; `--sacn-monitor` on with `--no-sacn` (watching another console).
