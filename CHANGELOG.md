# QLX changes

Numbering: `0.<milestone>.<patch>` until the first on-air use, which is 1.0.0. A release is a tag `vX.Y.Z` on `dev`. See docs/RELEASES.md.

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
