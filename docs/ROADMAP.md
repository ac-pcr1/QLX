# QLX roadmap

Updated Dec 6, 2026. Versions are `0.<milestone>.<patch>` until the first on-air use (1.0.0); see docs/RELEASES.md.
AC's standing decision (Dec 6): the look engine is the core. Cue lists are a later stage, and the automation and
playback model may not use them as first thought.

## Released
| Version | Milestone | What |
|---|---|---|
| 0.1.0 | 1 | Headless look playback: per-space home, base look, overlays, programmer, SAFE, GM, sACN out |
| 0.2.0 | 2 | Programmer, recording, one typed command grammar for CLI, web and OSC; Setup PIN |
| 0.3.0 | 3 | FX: wave, chase, random on a clock-anchored phase; hits as overlays |
| 0.4.0 | 4 | Web panel (RUN, EDIT, SETUP), colour picker, OTHER parameters and strobe lock, button feedback, single-file builds, HTTPS, installable panel, Eos import, Aputure profiles, demo shows |

On main since 0.4.0 (next release): the 3D VIEWER page (layers, X-RAY, the rig lighting the set, viewer as an add-on)
and the SACN network monitor.

## In review
- PR 19: room builder and plan editor (viewer packs for any space, Eos import).
- PR 20: viewer footcandle pins and heat map.

## Next (from the week of Dec 7)
1. **0.4.0 downloads.** The v0.4.0 build run stopped because GitHub no longer offers its Mac arm64 runner (macos-14),
   so the release has no zips yet. The workflow now builds on macos-15 and can be re-run for an existing tag.
2. **Multi-emitter profiles.** Per-emitter xy and output in fixture profiles (marked estimated where there's no data),
   a non-negative mix solver so RGBAL units make a colour with their real emitters, emitter-direct columns, and the
   Eos import and Aputure profiles mapped to it. Today emitter sliders store xy and RGB units output through sRGB.
3. **Detail pattern for groups and looks.** The fixture-by-fixture table that preset detail has, for groups and looks.
4. **Milestone 5: failover.** Two peer copies, standby following the state record, takeover.
5. **Rust parity.** The Rust server has no look engine yet.
6. **Real-hardware checks.** HTTPS and the installed panel on a real iPad and Android tablet; the Aputure profiles on
   real lights (sACN unicast to the Sidus One).

## Later
- Cue lists, as a tool beside the look engine (AC: later stage).
- PARK and subs: AC to decide.
- Rooftop sensor blend: setpoints map to looks, or drive levels in proportion. Revisit once the sensor's behaviour is known.
- Import module for Eos, MA and CueServer shows into `.qlx`.
- Code-signed Windows and Mac builds.
- KGO 3D lighting panel: revisit.

## Decisions waiting on AC
- The real KGO show stays out of this public repo (current practice); confirm where it lives.
- Branch `qlx-lighting-panel` on this repo holds runtime files from a push meant for kgo3D, including the real KGO show:
  keep or delete.
