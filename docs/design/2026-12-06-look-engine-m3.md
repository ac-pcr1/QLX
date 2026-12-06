# Look engine, milestone 3: FX

Builds on milestones 1 and 2 (`src/look/`). FX are a layer per space, run by the same typed commands as
everything else, and drawn from the clock so a second copy that takes over mid-FX draws the same frame.
Engine: `src/look/fx.js`. Spec: AC's data model chat ("FX Wave/Chase/Random with clock-anchored phase").

## What it adds

- **An FX layer.** Resolve order is now home > base look > overlays > **FX** > MANUAL > PROGRAMMER > GM > SAFE.
  An FX only touches the fixtures and parameters it names; everything else shows the layers under it. GM, SAFE,
  MANUAL and the programmer all sit above FX, so a typed level or the work look always wins.
- **Three types**, each on a target list of groups and fixtures (`"targets"`, like overlays):
  - **Wave**: one parameter on a shape (`sine`, `triangle`, `square`, `ramp`, `saw`). Either `low`/`high`
    (absolute) or `size` (either side of the value underneath, so a pulse rides whatever look is up). Hue in
    absolute mode goes all the way round; CCT moves in mireds.
  - **Chase**: a list of steps. A step is values (`{"intensity": 100}`), a palette (`{"preset": "bg-blue"}`), both
    (palette first, values on top), or a full `{"set": {...}}` block. Each step has an optional `weight` (how long
    it is, relative to the others) and `fade` (% of the step spent fading in; the FX's `fade` is the default).
    A step that leaves a fixture or parameter out shows what is under the FX. `direction`: forward, reverse,
    bounce (0 1 2 1 0 1...) or random (a shuffle per pass, no step twice in a row).
  - **Random**: one parameter, new value every cycle inside `low`..`high` or `size`. `smooth` is the % of each
    cycle spent gliding to the new value. Values come from a hash of `seed`, fixture and cycle number, never
    `Math.random`, so every copy draws the same thing.
- **Spread and order.** `spread` (0..100 %) offsets the phase across the selection; 100 spreads one full cycle.
  `order`: forward, reverse, out (from the middle) or in.
- **Rate.** One of `rate` (Hz), `bpm` or `period` (seconds a cycle). For a chase BPM counts steps (120 BPM over
  two steps is one pass a second); for wave and random a beat is a cycle.
- **Clock-anchored phase.** A running FX keeps `{ at, cycles, hz }`; its phase is
  `cycles + hz × (now − at)`. The state record carries it, so after a hand-over the other copy is on the same
  phase with no message between them. A rate change (`RATE FX`, or editing the rate in the show) writes a new
  anchor from the current phase, so it speeds up or slows down in place with no jump.
- **Start and stop.** `in` and `out` fade the FX's level (the whole FX crossfades with what is under it).
  `duration` runs it for that long then fades it over `out`; with no duration it loops. `exclusive: name`:
  starting one takes the others with that name out (the sample show's background FX). `stopOnTake: true`: a TAKE
  takes it out (the sample show's win flash). `priority` orders FX against each other within the layer.
- **Commands** (`src/look/commands.js`): `{op: "fx", fx, on}`, `{op: "fx", space, fx: "all", on: false}`,
  `{op: "fxrate", fx, rate: {hz|bpm|period} | null}`. Triggers may carry them (GPI 7 and 8 in the sample show).
  RossTalk: `FX <space> <fx> [ON|OFF]`, `FX <space> ALL OFF`, `FXRATE <space> <fx> <hz> | BPM n | PERIOD s | RESET`.
- **Command line** (M2 grammar):
  - `TAKE FX x`, `RELEASE FX x`, `RELEASE FX` (every FX in the bar's space), `RATE FX x 2 | BPM 120 | PERIOD 4 | RESET`.
  - `GROUP backs RECORD FX pulse [WAVE|CHASE|RANDOM] [param]` makes one on the selection with defaults.
    `UPDATE FX x CHASE` changes the type (fields of the old type go, the new type's defaults come in).
  - `FX x` opens it; `FX x SHAPE SQUARE SIZE 20 BPM 90 SPREAD 50 ...` edits fields; `STEPS CP 3 PALETTE bg-blue FULL OUT`
    sets chase steps, up to the next field word. A field that doesn't fit the type is refused
    (`FX X IS A CHASE: NO SHAPE`). `DELETE FX x`; an FX a trigger uses can't be deleted.
- **Station import.** A station's chases become chase FX named `<space>.<chase>`: each step's fade + hold is its
  weight, its fade the step's fade %, `runSec` the duration (20 s if not given) unless it loops, `returnFadeSec`
  the out time, one `exclusive` per space. The trigger verbs `chase` and `stopChase` become FX on and FX all off.

## Decisions to check (AC)

- **BACK leaves FX alone.** BACK only moves the base look. An FX keeps running over the look BACK brings in; one
  that a TAKE stopped (stopOnTake) does not come back.
- **TAKE keeps FX running** unless the FX says `stopOnTake`. This changes imported chases: on the old engine
  taking a look ended a hit chase; now it rides on over the new look until its run time is up. Easy to flip per
  FX, or to make stopOnTake the default for imports.
- **SAFE doesn't stop FX.** SAFE sits above them, so the work look wins where it has values, but an FX on
  fixtures SAFE leaves out keeps moving. The old engine stopped a running chase on PANIC and refused new ones.
- **Starting a running FX is ignored**, not restarted. Started again while fading out, it comes back up from where
  it got to on the same phase. (Overlays have Restart/Ignore/Stack; FX could take the same flag if wanted.)
- **BPM counts chase steps**, not passes.
- **FX edits don't need the Setup PIN**, like looks, overlays, groups and palettes.
- **Overlays can't start FX yet**; a trigger list (`[ {op: overlay}, {op: fx} ]`) does it today. A sports hit
  that is "overlay + chase" is two commands on one GPI.
- **No on-air rule for FX**, as for TAKE: the on-air TAKE rule is still deferred.

## Not in milestone 3

- Tap tempo and a shared clock between FX (each FX has its own rate; `RATE FX` sets it live).
- FX on more than one parameter per wave/random (use a chase, or two FX).
- Per-fixture rate or size, curves other than the five shapes, a pixel-map or position FX.
- Cue words, the web UI (M4), failover (M5), the Rust port.

## Tests

`test/look-fx.test.js`: wave shapes, size and spread; the level fade; hue all the way round; hand-over to a second
copy at the same frame now and later; rate changes with no jump (live and from a show edit); chase weights, fades,
left-out parameters, bounce, reverse and a random direction that is the same on every copy; random range,
determinism, seed and smooth; duration, out, stopOnTake, BACK, RELEASE, exclusive, re-start; GM above FX; show
file checks; RossTalk; RECORD/UPDATE/DELETE of FX; a KFSN station chase imported and played. The command line
corpus (`test/cli/look-corpus.json`) has the FX lines, and the print/parse round trip covers them.
