# Eos import report

Source: KGO_Studio_2025_Refresh_11-2026_full.csv and KGO_Studio_2025_Refresh_11-2026.asc, map stations/kgo/eos-qlx.map.json. Show: KGO Studio (Eos import), space main.

## Counts

- Channels in the export patch: 744; patched fixtures in the show: 716 (28 without an address left out)
- DMX slots used: 1305; second addresses: 1
- Fixture types: 19 (19 USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc))
- Groups: 52
- Palettes: 30 colour, 18 intensity (focus 0 and beam 0 not carried); presets: 14
- Cues: 1297 read, 75 base looks, 202 overlays, 1020 skipped (no patched fixture, or no levels and no label)
- Operator-page looks: 22; triggers: 19
- Subs: 6 carried as HTP overlays, 5 inhibitive not carried
- Effects in the show: 58, 6 carried as hit FX; macros: 172 (not carried; the map's triggers stand in for the ones RossTalk fires)

## Fixture types

| Eos type | Fixtures | Footprint | CCT range | DMX layout from |
|---|---|---|---|---|
| CineLight_Color_200Q_17ch | 4 | 17 | 2700-6500 K | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| CineLight_Color_200L_17ch | 5 | 17 | 2700-6500 K | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| Cineo_Quantum_Studio_RGBK+-G | 32 | 5 | 2700-6500 K | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| Area_48_Soft_8B | 36 | 1 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| MavX | 5 | 1 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| S4_LED_Lustr+_HSIC | 7 | 7 | 2300-5600 K | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| Force_V_8B | 13 | 1 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| Source_4_LED_Series_3_DLght_HDR_Studio | 2 | 7 | 1866-10484 K | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| _1X1_Bicolor | 13 | 2 | 3200-5600 K | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| PL_1_8B | 12 | 9 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| ColorSrc_SPOT_RGB | 4 | 3 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| Miro_Cube_4C_8B | 3 | 4 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| LED_RGBA_8B | 29 | 4 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| LED_CwWw_8B | 18 | 2 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| Cineo_MatchStix | 4 | 1 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| ColorSource_Cyc_5ch | 4 | 5 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| Dimmer | 513 | 1 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| Sola_6 | 11 | 2 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |
| ColorSource_SPOT_5ch | 1 | 5 |  | USITT ASCII export (KGO_Studio_2025_Refresh_11-2026.asc) |

## Home palette

- CineLight_Color_200Q_17ch: 5600 K placeholder
- CineLight_Color_200L_17ch: 5600 K placeholder
- Cineo_Quantum_Studio_RGBK+-G: 5600 K from CP 51 "CINEO STUDIO"
- S4_LED_Lustr+_HSIC: 5600 K from CP 100 "Studio HD Daylight"
- Source_4_LED_Series_3_DLght_HDR_Studio: 5600 K placeholder
- _1X1_Bicolor: 5150 K from CP 50 "Astra 5600k"
- LED_CwWw_8B: 5600 K placeholder
- Per-fixture homes from Preset 999 "home": 42 fixtures

## Home levels and SAFE (work look)

Home (rest levels when no look sets them):
- 2504 SW Aisle: intensity 35.3
- 2506 SE Aisle: intensity 100
- 2507 NW Aisle: intensity 100
- 2509 NE Aisle: intensity 30

SAFE:
- Aisle lights (2504 SW Aisle, 2506 SE Aisle, 2507 NW Aisle, 2509 NE Aisle): intensity 100

## Hits (FX)

- hit_niners "49ers FX": chase, 10 steps over 12 s on 18 fixtures; Eos effect 91 "ATG FX 49rs" on cue 901/1
- hit_niners_white "49ers FX white": chase, 2 steps over 1 s on 18 fixtures; Eos effect 96 "ATG FX 49rs WHITE" on cue 901/1
- hit_niners_bx "49ers FX box 106": chase, 2 steps over 2 s on 1 fixtures; Eos effect 94 "AD 49rs BX 106" on cue 901/1
- hit_warriors "Warriors FX": chase, 10 steps over 10 s on 18 fixtures; Eos effect 92 "ATG FX Warriors" on cue 901/1's effect 91 channels
- hit_disco "Rainbow FX": chase, 6 steps over 5 s on 14 fixtures; Eos effect 917 "Rainbow RGB" on cue 900/49.9
- hit_flash "Promo Flash": chase, 2 steps over 1 s on 4 fixtures; Eos effect 32 on cue 1/10.2

## Did not carry over

- Channel 3276 (Dimmer 3276) uses Eos curve 905 "Full At 1%"; QLX has no dimmer curves yet, so it fades linearly
- Channel 3318 (Dimmer 3318) uses Eos curve 905 "Full At 1%"; QLX has no dimmer curves yet, so it fades linearly
- Channel 3330 (Dimmer 3330) uses Eos curve 905 "Full At 1%"; QLX has no dimmer curves yet, so it fades linearly
- Sub 11 "ChromaGreen Inhibit" is inhibitive; QLX has no inhibitive layer, so it is not carried
- Sub 12 "Traffic Big Board INHIB" is inhibitive; QLX has no inhibitive layer, so it is not carried
- Sub 13 "Set AD 906 INHIB" is inhibitive; QLX has no inhibitive layer, so it is not carried
- Sub 17 "Traffic STMON15 Downlights" is inhibitive; QLX has no inhibitive layer, so it is not carried
- Sub 18 "AD LED Wall Downlights" is inhibitive; QLX has no inhibitive layer, so it is not carried
- Effects inside cues are not carried (only the map's hits become FX), so 42 cue(s) that run an effect import without it: 1/10.2 "ATG PROMO DISCO": effect 32; 1/11: effect 32; 1/12: effect 32; 1/13: effect 32; 1/14: effect 32; 1/15: effect 32; 1/16: effect 32; 1/17: effect 32; 1/18: effect 32; 1/19: effect 32; 1/20: effect 32; 1/21: effect 32; 1/22: effect 32; 1/23: effect 32; 1/24: effect 32; 1/25: effect 32; 1/26: effect 32; 1/27: effect 32; 1/28: effect 32; 1/29: effect 32; 1/30: effect 32; 1/31: effect 32; 1/32: effect 32; 1/33: effect 32; 1/34: effect 32; 1/35: effect 32; 1/36: effect 32; 1/37: effect 32; 1/38: effect 32; 1/39: effect 32; 1/40: effect 32; 1/41: effect 32; 1/42: effect 32; 1/43: effect 32; 1/44: effect 32; 1/45: effect 32; 1/46: effect 32; 1/47: effect 32; 1/48: effect 32; 900/10.2 "ATG PROMO DISCO": effect 6, 32; 900/49.9 "ATG DISCO": effect 917 "Rainbow RGB"; 901/1: effect 94 "AD 49rs BX 106", 91 "ATG FX 49rs", 96 "ATG FX 49rs WHITE"
- Macros: 172 macros not carried; the map's triggers stand in for the ones RossTalk fires (checked against the macro contents in the ASCII export)
- Show control event 0 "End of Night" runs RTC: QLX has no clock triggers yet
- Show control event 1 "Worklights and logo End of Day" at 00:05 Mon Tue Wed Thu Fri Sat Sun runs Macro  901: QLX has no clock triggers yet
- Show control event 2 "Worklights and logo Startup" at 04:00 Mon Tue Wed Thu Fri Sat Sun runs Macro  902: QLX has no clock triggers yet
- 106 value(s) of Source_4_LED_Series_3_DLght_HDR_Studio Strobe_Mode dropped: the profile has no such parameter

## Notes

- Channel 429 (flickering.patch proportion at 0) has proportion 0 % in Eos, so it never lights; kept as trim 0
- Channel 3339 also patched to 1/101 (amendment); that address was channel 3100's only address, so channel 3100 is now unpatched (a channel can have several addresses, but each address belongs to one channel)
- 28 channel(s) in the patch have no address and were left out: 141, 142, 2513, 2514, 2515, 3079, 3100, 4000, 4001, 4002, 4003, 4004, 4005, 4006, 4007, 4008, 4009, 4010, 4011, 4012, 4013, 4014, 4015, 4016, 4017, 4018, 4019, 4020
- Group 1 "AD Keys": 2 of its 7 channels are not patched and were left out
- Group 50 "All Studio Fixture Types": 2 of its 8 channels are not patched and were left out
- Group 59 "400's": 77 of its 100 channels are not patched and were left out
- Group 65 "All Mavericks": 3 of its 6 channels are not patched and were left out
- Group 125 "Backstage lights": 3 of its 14 channels are not patched and were left out
- Group 999 "INTD Set": 2 of its 502 channels are not patched and were left out
- Group 1001 "400s": 1 of its 22 channels are not patched and were left out
- Group aisle "Aisle lights" added from the map file: channels 2504, 2506, 2507, 2509
- 48 palette(s)/preset(s) hold nothing for a patched fixture and were left out: CP 1 "Lustr CP 5600", CP 5 "Green", CP 6 "Fuschia", CP 7 "LAV", CP 8 "Yellow", CP 9 "Drk Pnk", CP 10 "Lt Pink", CP 11 "3200k", CP 12 "4000k", CP 13 "4500k", CP 14 "5600k", CP 101 "CS Spot Set Wall Splash", CP 102 "Custom", CP 103 "Custom", CP 104 "Custom", CP 105, CP 106, CP 107, CP 108, CP 401 "Master Blue", CP 803 "Chromakey 2", CP 998, CP 999 "temp 1", CP 4001, CP 9000 "Native Color", FP 1 "DSC", FP 2 "USC", FP 3 "Wall", FP 4 "FOH", FP 5 "WALL", FP 10 "XBAR TOP", FP 15 "XBAR CENTER", FP 20 "XBAR DOWN", FP 40 "X4S FRONT", FP 41 "X4S BACK", FP 42 "X4S CENTER", BP 1 "ACTIVE", BP 2 "FLOOD", BP 3 "MEDIUM", BP 4 "SPOT", BP 5 "SPIN FACEBOOK", BP 6 "SPIN FACEBOOK WALL", BP 7 "WALL SPIN F", BP 10 "F LOGO FRONT", BP 40 "SPOT", BP 41 "MEDIUM", BP 42 "FLOOD", Preset 101 "All Background"
- Space home (from the map file): 2504 intensity 35.3; 2506 intensity 100; 2507 intensity 100; 2509 intensity 30
- SAFE (from the map file, aisle lights at full, a proposal AC hasn't confirmed): Aisle lights intensity 100
- 116 value(s) of Source_4_LED_Series_3_DLght_HDR_Studio Cooling_Fan are Eos special values (below 0); left at home
- 116 value(s) of Source_4_LED_Series_3_DLght_HDR_Studio Color_Mix_Mode are Eos special values (below 0); left at home
- 508 value(s) of ColorSource_Cyc_5ch Shutter_Strobe are Eos special values (below 0); left at home
- Partition: 7 in the show (Floor 1, Floor 2, 2, 3, 901, 902, 903), not carried
- Magic_Sheet: 31 in the show (Select Look, Select Look v2, Select LED Look, Custom Look, Custom Look v2, KGO Studio Looks, KGO Studio Looks v2, POWER, ...), not carried
- Color_Path: 8 in the show (Native, GEL, SAT ADJUST, CIE XYY, RGB, CMY, HS, AUTO DIM), not carried
- Custom_Direct_Select: 1 in the show (DEFAULT - From Snapshot 1), not carried
- Hit hit_disco: effect 917 "Rainbow RGB" is a rainbow; six hues crossfading over 5 s stand in for it
- Hit hit_flash: 19 of effect 32's channels are not patched in the show, left out

## Questions

- None

## Check

0 errors, 0 warnings when the show loads.
