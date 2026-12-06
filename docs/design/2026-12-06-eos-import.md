# Eos CSV import for the look engine (Dec 6)

AC sent the current KGO Studio show as two Eos CSV exports (the Nov 2026 refresh: patch only, and full with
levels), with one change since: channel 3339 is also patched to dimmer 1/101. This turns that export into a
look-engine show, `stations/kgo/main.qlx.json`, and keeps the importer generic so another Eos show can follow.

```
node tools/eos-to-qlx.js KGO_Studio_2025_Refresh_11-2026_full.csv --map=stations/kgo/eos-qlx.map.json \
     --out=stations/kgo/main.qlx.json --report=stations/kgo/main.eos-import.md
node src/look/headless.js --show=stations/kgo/main.qlx.json --check
```

The CSV itself stays out of git (`*.csv` is ignored); only the show made from it is committed.

## Code

- `src/look/eos/csv.js`: CSV reader and the export's `START_x` / `END_x` sections.
- `src/look/eos/model.js`: the export as a plain model: fixture types (parameter names, no offsets), channels
  and addresses, groups, palettes, presets, subs, cue lists with each cue's moves, and `trackList` (the state
  after each cue, since Eos records moves and the rest tracks).
- `src/look/eos/convert.js`: model to show file, with a report of what mapped and what did not.
- `src/look/eos/extras.js`: operator triggers from the map file, and the report as Markdown.
- `tools/eos-to-qlx.js`: the command line. `tools/compare-shows.js`: patch and end-state DMX of two shows,
  trigger by trigger.
- Engine change: a fixture may sit on more than one address, `"also": ["1/101"]` (Eos multi-patch). The show
  checks each address for overlaps and universes, output writes the same values to each, and `addr:` targets
  find the fixture at any of them.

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
| Inhibitive sub, effect, macro, show-control event, magic sheet | Not carried; listed |

**Base look or overlay.** A cue whose tracked state covers at least 80 % of the patched rig, or an Allfade
cue, is a base look (absolute against home; unlit fixtures rest at home, AC Dec 6). Any other cue is an LTP
overlay, exclusive per cue list, so one cue of a list sits over the base at a time, as a list on its own fader
does. The map file can force a list either way.

**DMX layouts.** The CSV gives each type's parameter names but not their DMX offsets. Layouts come from, in
order: the Feb 2024 ASCII import's personalities (`station.json` fixture types, by model name: 14 of 19 types
here), else the export's parameter order laid onto the slots the patch says are used (3 types, marked
inferred), else unresolved (footprint reserved, nothing sent: the 9 Fluotec CineLight 200L/200Q, 17 channels
each).

**Units.** Eos levels are physical units, like the show file. CCT slots use 2700 to 6500 K until we know each
type's range. Cineo Quantum tint is a DMX percentage with neutral at 50; the show's tint is -100..100, so it is
converted. Parameters Eos shows as raw DMX (PL-1 Global_MSpeed at 255) are scaled to percent. Eos special
values below zero (Shutter_Strobe -1 and friends) are left at home.

**Home palette.** Per CCT type, the white setpoint from a palette labelled 5600 / daylight / studio (Astra
bicolour 5150 K from CP 50 "Astra 5600k", Quantum 5600 K from CP 51, Lustr+ 5600 K from CP 100), else 5600 K as
a placeholder. Then the show's own Preset 999 "home" per fixture on top (39 fixtures: CineLight, Quantum,
ColorSource RGB, Sola zoom). This is the per-type measured setpoint with per-fixture tweaks AC described.

**Work lights.** Group 69 "Work Lights" (3016, 3032, 3329) is SAFE, and is held out of every look and overlay so
only SAFE brings it up (AC Dec 3). 75 imported cues had it up in Eos; the report lists them.

**Patch amendment.** `extraAddresses` in the map adds 1/101 to channel 3339. In the export 1/101 is channel
3100's only address, so 3100 is unpatched, as Eos does when you patch over an address. Question for AC.

## Operator looks and triggers

`stations/kgo/eos-qlx.map.json` builds the operator-page looks with the same ids as the station show (am,
midday, ..., set_am, atg, ..., off) from the same Eos cues as `eos.map.json`, and the same RossTalk and GPI
triggers. Changes from the station show:

- Weekend looks (list 140, about 188 fixtures) and Couch are talent overlays, not base looks, so they no
  longer black out the rest of the rig. Promo (5/10) stays a base look: it is an Allfade cue.
- A talent trigger takes out any talent overlay first; AM and PM bring in their set cue (6/1, 6/3) as before.
- The HIT1 to HIT4 chases are not carried: the CSV has effect names but not their steps.

## Against the station show (Feb 2024 ASCII)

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

## Open questions for AC

1. Can you export the same show as USITT ASCII too? It carries every personality's DMX offsets (the CineLights
   and the three inferred types) and the effect steps (for the hits). Macro contents are in neither export.
2. Channel 3100 loses 1/101 to 3339. Right, or should 3100 move somewhere?
3. Work lights: you said KGO's work lights are not on DMX, but Eos group 69 has 3016, 3032 and 3329 (one is
   "Tungsten North Backstage") and they are up in 75 cues. Keep them SAFE only?
4. Do macros 70 to 80 still run the cues `eos.map.json` lists (from the Feb 2024 macro page)? PM especially.
5. CCT ranges for Lustr+, HDR Studio and the 1x1 bicolours, if anyone has them.
