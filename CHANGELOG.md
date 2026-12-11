# QLX changes

Numbering: `0.<milestone>.<patch>` until the first on-air use, which is 1.0.0. A release is a tag `vX.Y.Z`. See docs/RELEASES.md.

## 0.5.6 (2026-12-11)
- Windows/Mac desktop shell: `QLX.exe` now matches `qlx-engine` version at release time (0.5.5’s Setup installer shipped a 0.5.2 shell, which quit immediately with no window).
- `release.js` and CI version test keep Tauri `Cargo.toml` / `tauri.conf.json` aligned with the engine.

## 0.5.5 (2026-12-11)
- FX BUS: wash STEP COLOURS no longer jumps back to DRIFT when dismissing the step colour picker.
- Command line (Eos): `AT / n` scales intensity to *n*% of each channel’s current level; `AT n` and `AT n %` remain absolute; `AT ±n%` proportional syntax is unchanged.
- Native patch: inactive fixture profile catalog (read-only browse of shipped profiles).

## 0.5.4 (2026-12-11)
- FX BUS recipe editor: wash drift/step/hold styles, step colour pickers, motion soft keys, animated preview, starter recipes, and save/fire separation.
- Look engine: bus recipe compile (`satLow`/`satHigh`, rate key merge, wash→chase steps on save); Rust parity for hue wash saturation, random fixture order, recipe `op`, and bus merge defaults.

## Unreleased

- VIEWER: packs bind to station / showName (`tools/kgo3d-viewer-pack.js --station=<id>` stamps the pack, default
  out `~/QLX/viewer/<id>`). PACK / PLAIN (M) toggles the show-map floor without renaming the pack folder. Plain path
  reads `fixtures.<id>.map.trim` (head ft) and `map.aim` (plan °); click + SAVE (Setup) writes them. 3D drag deferred.
- Release artifact filenames mark package type: `QLX-<ver>-<platform>-sea.zip` for portable SEA,
  `QLX-<ver>-windows-x64-tauri-setup.exe` for the Windows installer, and `QLX-<ver>-mac-*-tauri.app.zip`
  for Mac apps. Published v0.5.2 assets keep their original names.
- PROGRAMMER channel details with several channels selected read the Eos way: `CH 1 THRU 4 + 9 · 5 SELECTED`, then
  each parameter's shared value, or `INTENSITY *` / `CCT *` where the selected channels differ (channels without the
  parameter don't count). Mixed programmer / preview channels say `Mixed sources`.
- Channel search (PROGRAMMER, EDIT > PLAYBACK) also finds a channel by the groups it is in (`key` finds Desk keys),
  fixture type or profile (`astra`), tags, talent position (`chair 1`, `chair 1 key`) and patch (`2/41`). A plain
  number still means a channel number, and `1-20` a range.
- Channel tiles: the channel number is a little larger (15 px) on a small raised badge, and the level a little lighter
  (600, 20 px) in light blue-grey (`--ch-level-ink`) with its % / ° / K smaller (0.625×) at 30 % grey, a few pixels below the number.
- Channel tiles (PROGRAMMER, EDIT > PLAYBACK): a wide window adds columns instead of stretching tiles, so a tile
  stays at most 120 px wide (close to square), and a page holds more channels.
- Command bar: ENTER is the one full-size button. CLEAR LINE / CLEAR SEL is a smaller secondary button, F1 is a
  small ? (Help, F1 in its tooltip), and MORE… / LESS is a slim chevron at the end of the bar (‹ opens the
  SEL · RECENT · DOES · NEXT details, › closes them).
- STAGE: PLACE (and FROM VIEWER / CLEAR PLAN while placing) is sized like the PLAN · GROUPS · TYPES switch and
  hangs off its end with a dashed outline, a tool for the plan rather than a big separate action.
- STAGE: the page always opens on the STAGE view. NEXT (the stage after TAKE, with Manual and the programmer
  cleared) is no longer remembered, since a forgotten NEXT reads as live levels that never move.
- EDIT > PLAYBACK: reloading the panel on that page no longer leaves it stuck at CONNECTING…, and a command line
  that opens a look (LOOK 5) opens it in the editor again. The shared channel grid had dropped two page hooks.
- STAGE GROUPS / TYPES: section boxes keep their size as levels change, so the layout no longer jumps when a
  summary goes from ALL OUT to 12 LIT · AVG 100%.
- Command line: the simple bar is the default again. The SEL / RECENT / DOES / NEXT panel on wide screens is opt-in:
  MORE… on the bar (LESS to hide it), or TOOLS > SETTINGS > COMMAND DETAILS (USER per tablet, APP for every tablet).
- PROGRAMMER: Up/Down change the selected level again (the wheel step, FINE 1 / COARSE 5) after a tile click, even
  though the click puts the selection on the command line. Once you click or type in the command line, Up/Down walk
  its history; leaving the line or clicking another tile hands them back to the level.
- Channel tiles: a click anywhere on a tile selects it (Ctrl / Shift for multi-select); only the value text itself
  (level, CCT and other attributes, a few pixels around it) opens an edit, so fast tile clicks never land in a field.
- Channel tiles show at most two decimals mid-fade (CIE x/y keep four).
- `GROUP keys AT TIME 3` fades the keys out of the layer in 3 seconds (to whatever is underneath, following a TAKE
  during the fade), then they leave it. Before, the time was dropped and they snapped out. Fading fixtures are not
  recorded and don't count in PROG n.
- Command line (panel): a line that takes fixtures out of a layer (`GROUP keys AT`, `GROUP keys AT TIME 3`, the Eos
  AT ENTER) needs Enter twice. The first only arms it: DOES turns amber and says `ENTER AGAIN: TAKE 2 FIXTURES OUT OF
  PROGRAMMER`; changing the line or Escape disarms it. The terminal CLI is unchanged. Help lists the form.
- Desktop shell: links that open a new tab (Help > PRINT CHEAT SHEET) open in the system browser instead of doing
  nothing; downloads (Help CSV, Diagnostics exports) save to Downloads and show the file in Explorer / Finder.

## 0.5.2 (2026-12-10)
- Windows Setup.exe ships a native desktop shell (`QLX.exe`, Tauri/WebView2) plus `qlx-engine.exe`. Setup launches the shell; the shell starts the engine and opens the panel in-app (no browser).
- Mac release builds also produce a `QLX-*.app.zip` (Tauri/WKWebView) with `qlx-engine` inside the app bundle.
- Desktop shell lives under `desktop/`; Inno wiring in `tools/installer/windows/`.

## 0.5.1 (2026-12-10)
- Single-file look-server downloads for Windows x64, Mac arm64, Mac x64 and Linux x64 (GitHub Release zips). Phones and tablets keep using the panel in the browser (Add to Home Screen / install as a web app).
- Look CLI: command chips with realnames, Tools chip prefs, flat Help catalog (+ CSV), studio pending highlight until a command runs.
- FX stop/cut: `STOP ALL FX` fades the home space; trailing `!` cuts that space; `!!` cuts every space. Panel STOP ALL FX cuts the board’s space. Unknown tokens say `UNRECOGNIZED` (not `BAD WORD`).
- BLACKOUT / WORK LIGHTS read live state (one-click toggles); armed labels say `… OFF`. CLI history no longer stolen by empty chip lists.
- Design-system Dec-5 Look UI: design gallery, library selection, Patch/channel soft chrome, and related panel polish landed on this branch.
- GitHub Actions CI runs `npm test` on push and pull request to `main` and `dev`.
- sACN OUT per NIC (controller, Node and Rust): SETUP > CONFIG lists this PC's NICs; mode ON / BACKUP / OFF. Per machine (`sacn-out.json`). CLI `SACN …`, API `/api/sacn/out`.
- VIEWER (`/viewer`): rig in 3D on live levels from the KGO 3D studios viewer pack (or the show).
- SACN (`/sacn`): sACN monitor on the look server (sources, universes, levels, priority, rates).

## 0.4.0 (milestone 4: web UI)
- Web panel on the look server: RUN (PLAYBACK, STAGE, DECK, LOG), EDIT (PROGRAMMER, LIBRARY, GROUPS, PALETTES), SETUP (CONFIG, TRIGGERS, TSL, PATCH, KIOSKS, DECKS, SHOW).
- Command line on every page with live checking, F1 help, cheat sheet. Tablet, phone and full-screen playback layouts.
- Home colour editor, BACK fade, dimmer curves, Companion variables, OSC and RossTalk command lines.
- SHOW: OPEN SHOW and DOWNLOAD A COPY kept apart; downloads named with date and time.
- ABOUT page and release check. One version for the Node servers and the Rust server.

## 0.3.0 (milestone 3: FX)
- Wave, chase and random effects with clock-anchored phase; hits as overlays.

## 0.2.0 (milestone 2: programming and CLI)
- Programmer, typed command grammar shared by CLI, web and OSC; Setup PIN only for config, triggers, TSL, universes and patch.

## 0.1.0 (milestone 1: headless look playback)
- Non-tracking look server: per-space home, base look, overlays, programmer, safe, GM, sACN out.
