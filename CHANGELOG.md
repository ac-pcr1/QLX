# QLX changes

Numbering: `0.<milestone>.<patch>` until the first on-air use, which is 1.0.0. A release is a tag `vX.Y.Z` on `dev`. See docs/RELEASES.md.

## Unreleased
- VIEWER (`/viewer`): the rig in 3D on the live levels (LIVE or STAGE), fixture heads, lens glow, beams and light pools from the KGO 3D studios viewer. Room and rig from a local viewer pack (`--viewer-pack`, `tools/kgo3d-viewer-pack.js`), else from the show.
- SACN (`/sacn`): sACN monitor on the look server. Sources (CID, name, IP), universes, 512-slot levels, priority and winning source per slot, per-address priority, packet rates, sequence errors, sync, universe discovery, this box's stream and whether it is heard on the network. `--no-sacn-monitor`, `--sacn-monitor`.
- KGO studio show in the repo: `stations/kgo/main.qlx.json` (716 fixtures, 85 looks, 220 overlays), rebuilt from the Eos export with `tools/eos-to-qlx.js`, with its import report.

## 0.4.0 (milestone 4: web UI)
- Web panel on the look server: RUN (PLAYBACK, STAGE, DECK, LOG), EDIT (PROGRAMMER, LIBRARY, GROUPS, PALETTES), SETUP (CONFIG, TRIGGERS, TSL, PATCH, KIOSKS, DECKS, SHOW).
- Command line on every page with live checking, F1 help, cheat sheet. Tablet, phone and full-screen playback layouts.
- Home colour editor, BACK fade, dimmer curves, Companion variables, OSC and RossTalk command lines.
- SHOW: OPEN SHOW and DOWNLOAD A COPY kept apart; downloads named with date and time.
- ABOUT page and release check. One version for the Node servers and the Rust server.
- Colour picker: colour stored as CIE xy and made by each fixture at output; xy chart, hue/sat wheel, CCT and tint, gels (Lee, Rosco, GAM and others), emitter sliders. Drag-to-adjust number fields, kept inside each parameter's range. PROG indicator on every page.
- OTHER parameters (zoom, strobe, shutter…) typed, recorded and set from PROGRAMMER. Strobe lock, on by default: strobe and shutter held open unless the show allows strobe; SAFE always holds them open.
- Button feedback on playback buttons: tap, sent, a fill for as long as the fade runs, done.
- Single-file builds for Windows, Mac and Linux on release tags; HTTPS with the box's own CA; panel and kiosks install as apps (docs/INSTALL.md).
- Eos CSV import, Aputure fixture profiles (22 models, unconfirmed until tested on real lights), demo shows.

## 0.3.0 (milestone 3: FX)
- Wave, chase and random effects with clock-anchored phase; hits as overlays.

## 0.2.0 (milestone 2: programming and CLI)
- Programmer, typed command grammar shared by CLI, web and OSC; Setup PIN only for config, triggers, TSL, universes and patch.

## 0.1.0 (milestone 1: headless look playback)
- Non-tracking look server: per-space home, base look, overlays, programmer, safe, GM, sACN out.
