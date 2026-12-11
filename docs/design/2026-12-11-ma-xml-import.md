# grandMA2 / grandMA3 XML import (Dec 11)

QLX IMPORT reads common grandMA **XML** exports alongside Eos ASCII. MVR stays the path for Vectorworks/grandMA3
fixture positions with embedded GDTF. Proprietary binary showfiles are refused.

## Formats

| File | Detector | Reader |
|---|---|---|
| grandMA2 `.xml` / `.gma` (when XML) | `<MA>` + `schemas.malighting.de/grandma2` | `ma2` |
| grandMA3 `.xml` | `<GMA3 DataVersion>` | `ma3` |
| `.show.gz` / `.show` / binary `.ma` | refused with export hint | — |
| MVR `.mvr` | unchanged | `mvr` |

Packed MA2 `.xmlp` (`MA DATA` + gzip) is unwrapped when possible; otherwise the report asks for plain XML.

## What is imported

| Source | QLX |
|---|---|
| MA2 `Layer` / `Fixture` + `SubFixture/Patch/Address` | Fixtures (id = `fixture_id` or `channel_id`), absolute DMX → universe/address |
| MA2 `FixtureType` modules / ChannelTypes | Profiles `ma2.<manuf>.<name>.<mode>`; unknown attrs → fixed control slots |
| MA3 `Patch` / `FixtureTypes` / `Fixture` (`Patch="U.AAA"`) | Profiles `ma3.…` + fixtures (FID/CID) |
| Groups (`Subfixture` / `SelectionData`) | Groups in the target space |
| Presets with per-fixture values | Presets (`intensity` / `color` / `all` from attributes present) |
| Sequences / cues (labelled) | Looks when the sequence is ticked (same UI as Eos cue lists); tracking + `Release` |

Attribute map (DIM/Dimmer, COLORRGB1–6 / ColorAdd_*, CTO/CTC, tint, hue/sat, strobe) → QLX params. Pan/tilt and
other undriven attributes stay as fixed profile slots or are left out of cue/preset values (reported).

## Skipped

Macros, effects/phasers as FX, timecode, layouts, worlds, executors, timing-only presets, universal (IDType 2)
preset rows without a patch context, relative phaser steps, binary showfiles. Cue values that only reference
fixtures missing from the file (and not already in the current show) do not become looks.

## Code

- `src/look/ma-xml.js` — detect, unwrap, parse, `maToShow`
- `src/look/importers.js` — `FORMATS` / `detect` / `readMa`
- SETUP file chooser accepts `.xml` and `.gma`
- Tests: `test/look-import-files.test.js` + `test/fixtures/mini-ma2.xml`, `mini-ma3.xml`
