# Eos CSV import for the look engine (Dec 6)

AC sent the current KGO Studio show as two Eos CSV exports (the Nov 2026 refresh: patch only, and full with
levels), with one change since: channel 3339 is also patched to dimmer 1/101. Then the same show as a USITT
ASCII export, which adds what the CSV leaves out: every personality's DMX layout and CCT range, and effect
steps. This turns them into a look-engine show, `stations/kgo/main.qlx.json`, and keeps the importer generic so
another Eos show can follow.

```
node tools/eos-to-qlx.js KGO_Studio_2025_Refresh_11-2026_full.csv --ascii=KGO_Studio_2025_Refresh_11-2026.asc \
     --map=stations/kgo/eos-qlx.map.json --out=stations/kgo/main.qlx.json --report=stations/kgo/main.eos-import.md
node src/look/headless.js --show=stations/kgo/main.qlx.json --check
```

The exports stay out of git (`*.csv` and `*.asc` are ignored); only the show made from them is committed. The
ASCII export is optional: without it, layouts fall back to the map's and the hits are not carried.

## Code

- `src/look/eos/csv.js`: CSV reader and the export's `START_x` / `END_x` sections.
- `src/look/eos/model.js`: the export as a plain model: fixture types (parameter names, no offsets), channels
  and addresses, groups, palettes, presets, subs, cue lists with each cue's moves, and `trackList` (the state
  after each cue, since Eos records moves and the rest tracks).
- `src/look/eos/convert.js`: model to show file, with a report of what mapped and what did not.
- `src/look/eos/ascii.js`: from the ASCII export (parsed by `tools/eos-import.js`), layouts with CCT ranges by
  Eos model, and the map's hits as chase FX.
- `src/look/eos/extras.js`: operator triggers from the map file, and the report as Markdown.
- `tools/eos-to-qlx.js`: the command line. `tools/compare-shows.js`: patch and end-state DMX of two shows,
  trigger by trigger.
- Engine change: a fixture may sit on more than one address, `"also": ["1/101"]` (Eos multi-patch). The show
  checks each address for overlaps and universes, output writes the same values to each, and `addr:` targets
  find the fixture at any of them. The patch rule (AC, Dec 6): a channel can have several dimmers, but each
  dimmer belongs to one channel, so an address on two fixtures (or twice on one) is an error.
- Engine change: a chase step `{ "under": true }` is a rest that shows what is under the FX (Eos "Bkgrd").

## How things map

| Eos | Show file |
|---|---|
| Channel with an address | Fixture, id = channel number, label kept; proportion becomes trim intensity |
| Channel without an address | Left out (listed in the report) |
| Fixture type | Profile `eos.<type>`, one mode `eos` (see layouts below) |
| Group | Group `g<n>`, number kept, members that are patched |
| Colour / intensity palette | Preset `cp<n>` / `ip<n>` with its palette kind and number |
| Preset | Preset `pr<n>` |
| Focus / beam palette | Not carried (no movers patched in this show use them) |
| Cue | One look or overlay per cue, from the cue's tracked state, id `c<list>-<cue>`, tags `list:<n>` and the list label |
| Additive sub | HTP overlay `sub<n>` |
| Step effect named in the map's hits | Chase FX (palette steps, levels, Bkgrd rests; step time and dwell kept) |
| Inhibitive sub, other effects, macro, show-control event, magic sheet | Not carried; listed |

**Base look or overlay.** A cue whose tracked state covers at least 80 % of the patched rig, or an Allfade
cue, is a base look (absolute against home; unlit fixtures rest at home, AC Dec 6). Any other cue is an LTP
overlay, exclusive per cue list, so one cue of a list sits over the base at a time, as a list on its own fader
does. The map file can force a list either way.

**DMX layouts.** The CSV gives each type's parameter names but not their DMX offsets. Layouts come from, in
order: the ASCII export's personalities (all 19 types here, CineLight 200L/200Q 17ch included), else the map's
known layouts (the Feb 2024 ASCII import's `station.json` fixture types), else the export's parameter order
laid onto the slots the patch says are used (marked inferred), else unresolved (footprint reserved, nothing
sent). A CineLight's warm and cool emitters sit beside RGB, so they are plain slots, not a bicolour pair; it
runs in CCT mode (Mode slot home 0).

**Units.** Eos levels are physical units, like the show file. CCT ranges come from each personality's CCT slot
in the ASCII export (Lustr+ 2300 to 5600 K, 1x1 bicolour 3200 to 5600 K, Quantum 2700 to 6500 K, HDR Studio 1900
to 10450 K on DMX 1 to 254), stretched linearly over DMX 0 to 255; a type without one (CineLight 17ch) uses 2700
to 6500 K. Cineo Quantum tint is a DMX percentage with neutral at 50; the show's tint is -100..100, so it is
converted. Parameters Eos shows as raw DMX (PL-1 Global_MSpeed at 255) are scaled to percent. Eos special
values below zero (Shutter_Strobe -1 and friends) are left at home.

**Home palette.** Per CCT type, the white setpoint from a palette labelled 5600 / daylight / studio (Astra
bicolour 5150 K from CP 50 "Astra 5600k", Quantum 5600 K from CP 51, Lustr+ 5600 K from CP 100), else 5600 K as
a placeholder. Then the show's own Preset 999 "home" per fixture on top (39 fixtures: CineLight, Quantum,
ColorSource RGB, Sola zoom). This is the per-type measured setpoint with per-fixture tweaks AC described.

**Work and aisle lights (AC, Dec 6).** The work lights are HID overheads on facility switching, not DMX, so
QLX doesn't control them. Eos group 69 "Work Lights" (dimmers 3016 SW Work Light, 3032 SE Work Light, 3329
Tungsten North Backstage) is not held out any more: it plays as the cues have it. The DMX aisle lights are the
four Sola 6 units labelled SW, SE, NW and NE Aisle, now group `aisle`. They run low during the day and full after
the show and at the end of the day:
- Home: their day levels from Eos sub 15 "Backstage Lights" (2504 35 %, 2506 100 %, 2507 100 %, 2509 30 %),
  which the console's clock brings up at 04:00 and takes out at 00:05. Any look that doesn't set them, Blackout
  included, leaves them there.
- Look `end_of_day` "End of day": the aisle lights at full, everything else at home, 5 s.
- SAFE: the aisle lights at full (AC confirmed). The show rig stays as it is under SAFE.

**Patch amendment.** `extraAddresses` in the map adds 1/101 to channel 3339. In the export 1/101 is channel
3100's only address, so 3100 is unpatched: a channel can have several dimmers, but each dimmer belongs to one
channel (AC, Dec 6).

## Operator looks and triggers

`stations/kgo/eos-qlx.map.json` builds the operator-page looks with the same ids as the station show (am,
midday, ..., set_am, atg, ..., off) from the same Eos cues as `eos.map.json`, and the same RossTalk and GPI
triggers. Changes from the station show:

- Weekend looks (list 140, about 188 fixtures) and Couch are talent overlays, not base looks, so they no
  longer black out the rest of the rig. Promo (5/10) stays a base look: it is an Allfade cue.
- A talent trigger takes out any talent overlay first; AM and PM bring in their set cue (6/1, 6/3) as before.
- HIT1 to HIT4 stop any running FX and start the hit; HITSTOP stops every FX. The hits are chase FX from the
  ASCII effect steps, and run over whatever look is up (on Eos they ran over the ATG look, which lights them):
  - HIT1 49ers (macro 91, cue 901/1): effect 91 (palettes 901 gold, 902 red, 903 blue, 10 steps over 12 s) on
    18 fixtures, with effect 96 (intensity 60/100, 1 s) and 94 (channel 106 off and back, 2 s).
  - HIT2 Warriors: effect 92 (10 steps over 10 s). It runs in no cue, so it uses effect 91's fixtures.
  - HIT3 Rainbow: effect 917 Rainbow RGB from cue 900/49.9 on 14 fixtures; six hues over 5 s stand in for it.
  - HIT4 Promo flash: effect 32 from cue 1/10.2, off and back every half second. 4 of its 23 channels are
    patched now.
- Macros 70 to 80 checked against their contents in the ASCII export: each goes to the cues `eos.map.json`
  lists (72 Afternoon still runs 35/2 then 6/3), takes sub 1 (Couch) out and puts 1030 at 0, which the
  talent triggers' "-talent" step does.

## Against the station show (Feb 2024 ASCII)

(Before the Nov 2026 ASCII export; see "With the ASCII export" below for what changed.)

`node tools/compare-shows.js --a=<show-from-station main> --b=stations/kgo/main.qlx.json`

Patch: 695 fixtures on 1136 slots before, 716 on 1305 now. New: 9 Fluotec CineLights on universe 3 (layout
unknown), Sola 6 fixtures on 2/460 to 2/467, a 7 Gobo on 2/425, ColorSource fixtures moved (2/277, 2/287,
2/321, 2/434). Gone: the 9-channel CHROMA units at 2/298 and 2/343; 2/307 is now a 2-channel Sola (SW Aisle).

DMX at the end of each trigger's fades: about 120 of some 1000 used slots differ on the talent looks, on 45 to
65 fixtures. The differences fall into a few kinds:

- Real show changes since Feb 2024 (levels and new fixtures in the 2025 refresh), e.g. the green-screen
  ColorSource units now lit in ATG, dimmers 2441 to 2443 at 24 % instead of 45 %.
- Virtual intensity: ColorSource Spot RGB units at Eos intensity 28 % with RGB full now send 28 % on each
  emitter; the station show sent full.
- Home values on fixtures with no intensity slot (Quantum CCT/tint, ColorSource RGB) now sit at home instead
  of 0. They stay dark because their emitters are at zero.
- CCT: bicolours sit at the Astra 5150 K setpoint; Lustr+ CCT slots read 195 where the station show sent 255,
  which suggests their CCT range is not 2700 to 6500 K.
- Rounding: a few slots differ by 1.

Set PM (6/3) is the big one: in this export cue 6/3 "Afternoon" moves the whole rig (2779 values), where in
Feb 2024 it held about 84 fixtures. If macro 72 still runs 35/2 then 6/3, the PM trigger ends on 6/3 entirely.

## With the ASCII export

Against the CSV-only import: the same patch; on every look, 54 to 57 slots move on about 35 fixtures. They are
the CCT slots of the Lustr+, bicolours, HDR Studio and CineLights (now on each type's own range, so they match
Eos: Lustr+ 5600 K sends 255 and the Astra palette sends 207, as Eos does), the four aisle lights at their home
level, and on the big looks the three group 69 dimmers, which now play as the cues have them.

## Answered by AC (Dec 6)

1. ASCII export: sent; used for layouts, CCT ranges, effect steps and the macro check.
2. 3100 loses 1/101: yes, each dimmer belongs to one channel.
3. Work lights: the real ones are facility-switched HIDs; the DMX ones are aisle lights (above).
4. Macros 70 to 80: checked in the ASCII export; they match.
5. CCT ranges: from the ASCII personalities.

6. SAFE: the aisle lights at full, confirmed.
