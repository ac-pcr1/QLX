# QLX changes

Numbering: `0.<milestone>.<patch>` until the first on-air use, which is 1.0.0. A release is a tag `vX.Y.Z` on `dev`. See docs/RELEASES.md.

## Unreleased
- GitHub Actions CI (`.github/workflows/ci.yml`) runs `npm test` on push and pull request to `main` and `dev`.
- sACN OUT per NIC (controller, Node and Rust): SETUP > CONFIG lists this PC's NICs with a tick each; every packet goes once on each ticked NIC. Mode ON / BACKUP (always the backup priority) / OFF. Per machine (`sacn-out.json`), not sent to the peer. CLI `SACN …`, API `/api/sacn/out`. The sACN receiver joins on every NIC.
- VIEWER (`/viewer`): the rig in 3D on the live levels (LIVE or STAGE), fixture heads, lens glow, beams and light pools from the KGO 3D studios viewer. Room and rig from a local viewer pack (`--viewer-pack`, `tools/kgo3d-viewer-pack.js`), else from the show.
- SACN (`/sacn`): sACN monitor on the look server. Sources (CID, name, IP), universes, 512-slot levels, priority and winning source per slot, per-address priority, packet rates, sequence errors, sync, universe discovery, this box's stream and whether it is heard on the network. `--no-sacn-monitor`, `--sacn-monitor`.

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
