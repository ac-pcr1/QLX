# Viewer and sACN

Both run on the look server (`node src/look/server.js`) and can be opened directly. In the panel, VIEWER opens the rig in 3D. LINK · DIAGNOSTICS opens Overview, with sACN and Trigger Log beside it. Diagnostics does not change lighting output.

## VIEWER: `/viewer`
The rig in 3D, on the look server's live levels (`{ type: 'levels' }` on `/ws`, 10 per second).
- LIVE: what goes out. STAGE: with the programmer.
- BEAMS (B): beams on lit fixtures. LIGHT (L): the fixtures light the set. Lit fixtures are banked by target (6 ft cells) and side (N/S/E/W/top); the 24 strongest banks become spot lights, the 4 strongest cast shadows, the rest add to the nearest bank. A fixture at full gives the same light on its target at any trim. FRAME (F). AMB: room light. EXP: exposure.
- PACK / PLAIN (M): when a matching studio pack is installed, switch to the show-map floor/grid without renaming `~/QLX/viewer`. PLAIN keeps the pack on disk.
- In PLAIN (or with no pack): click a fixture to set TRIM (head height, ft) and AIM (plan degrees); SAVE writes `fixtures.<id>.map` (Setup PIN). 3D drag is not shipped yet.
- Hover a fixture: id, label, level, universe/address.

Taken from KGO 3D (`src/studios/build/viewer_app.js`): fixture heads (spot, fresnel, soft panel), lens glow, the additive beam shader, brightness `level^0.55` times a per-type gain (Maverick 1.5, Force 1.35, Cineo 1.1), the Studio 1 placement. Left in KGO 3D: building, cable, cameras, jib, green screen simulation, room sets, cue player and cue editor, site menu.

### An add-on
The viewer is separate from the controller. The engine, the panel and sACN out don't use it. It is a page that reads the same level feed as any client, and three.js loads only in the browser that opens `/viewer`.
- `--no-viewer`: no `/viewer` routes, no pack, no VIEWER link in the panel. `/api/viewer` answers `VIEWER OFF`.
- Without `public/viewer` installed the server runs the same way, so an install can leave the folder out.
- `node tools/sea/build.mjs --no-viewer` builds `qlx-<version>-<os>-<arch>-core` without it (about 0.9 MB smaller).
- Kept with the viewer off: the `levels`, `show` and `render` socket messages, which KGO 3D's live link uses.

### Where the rig hangs
1. A viewer pack, if the server has one that matches this station/show: `--viewer-pack=<dir>`, `QLX_VIEWER_PACK`, `<--data>/viewer`, `~/QLX/viewer/<station>`, or `~/QLX/viewer` (first with a `rig.json`). Format in `src/look/viewer-pack.js`. Optional `station` / `showName` on the pack bind it (the KGO pack tool stamps `station` from `--station=<id>`). Fixtures match by QLX fixture id; a fixture not in the pack is not drawn (UNPLACED count).
2. No pack, or PLAIN while a pack is installed: the show's `fixtures.<id>.map` (`x`, `y` in % of the plan; optional `trim` head height in ft, `aim` in plan degrees). Default head height is 14 ft (15 ft pipe − 1 ft); without aim, heads point in toward the middle. The rest of the fixtures line up in rows.

### KGO Studio 1 pack
The pack holds the station's building model, so it stays on the PC and never goes in this repo (`*.glb` is git-ignored).
```
node tools/kgo3d-viewer-pack.js --kgo3d=<KGO 3D checkout> --station=kgo
```
Writes `~/QLX/viewer/kgo/model.glb` and `rig.json` with `station: "kgo"` (Studio 1: 112 fixtures by Eos channel, the QLX fixture id in an Eos import). Restart the server with `--station=kgo` (or the KGO data dir). Other stations skip this pack and use the show map. Re-run the tool with `--station=` after an older unbound pack so it stops applying to every show.

The KGO 3D model is the whole building. The pack keeps Studio 1's grid, steel, set, walls and floor (`show`), drops the
fixture stand-ins and the green screen (`hide`), and cuts the model to the rig's footprint (`clip`: 12 ft round the
fixtures, floor to just over the steel). Rerun the tool after an update to get these.

HUD: WALLS and GRID hide the studio walls and the grid and steel; X-RAY (X) makes the walls, grid and set scenery
see-through, leaving the floor and desks solid so the light landing on them shows.

## sACN: `/sacn`
sACN View style monitor. The look server listens on UDP 5568: the show's universes, any universe added with WATCH, and the discovery group (239.255.250.214). This box's own stream comes from the output tap, so it shows with unicast output too; ON WIRE says whether it is also heard on the network.
- UNIVERSES: live sources, top priority, packets/s; MERGE (two or more sources at the top priority), PAP, SYNC, PREVIEW, DISC (announced, not heard).
- Slot grid: LEVEL (%, DMX, HEX), PRIORITY (per slot, after per-address priority), SOURCE (winning source). Merge as a receiver: highest priority, HTP between equals, PAP 0 = not driven.
- SOURCES ON UNIVERSE and ALL SOURCES: name, IP, CID, priority, packets/s, sequence errors (E1.31 6.7.2), sync address, slots, LIVE / LOST (2.5 s) / TERMINATED.
- API: `GET /api/sacn?universe=n`, `POST /api/sacn/watch {universe, off}`, WebSocket `{ type: 'sacn', on: true, universe: n }` (4 per second).
- Options: on with sACN out; `--no-sacn-monitor` off; `--sacn-monitor` on with `--no-sacn` (watching another console).
