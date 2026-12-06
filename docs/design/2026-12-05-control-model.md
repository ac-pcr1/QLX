# KGOLX control model: modes, priority, programming, FX, layout

> **2026-12-06:** the look engine (QLX as a non-tracking look server) supersedes the priority stack in §2 and cue lists as a playback layer; modes, PREVIEW and the stage map still stand. See `2026-12-06-dev-alignment.md`.

Status: PROPOSAL for AC's sign-off. Nothing here is built yet. Node first; Rust follows once Node settles.

## What this is for

KGOLX replaces Eos for day-to-day playback at KGO, and is the starting point for other studios (KFSN next).
Almost all use is automation: the switcher, closures, Companion and the rundown fire looks; an operator touches it
rarely, and programming is rarer still. The design has to make two things obvious at a glance:

1. **What is on stage, and why** (which look, which FX, which sub or manual value is changing it).
2. **Whether anything I am doing right now can reach air.**

Eos answers both with Live/Blind, tracking and a command line. That is the wrong tool for a TV station: the
people near this panel know a switcher, not a console. So the model below borrows from the switcher instead.

## 1. Modes: RUN / EDIT / SETUP, with Program and Preview instead of Live and Blind

Keep the three modes UX1 already has. Drop the words Live and Blind everywhere.

| Mode | Who | What it can change | Reaches stage? |
| --- | --- | --- | --- |
| RUN | anyone at the panel | fire looks, FX, rundown, sub faders, manual values, work light | yes, with on-air lockout |
| EDIT | after one confirm | looks, groups, palettes, subs, FX | only by PREVIEW TO STAGE (off air) or TAKE |
| SETUP | programmer PIN | patch, universes, sACN, tally, triggers, show import/export | no (config only) |

Inside EDIT, two buses, named the way a switcher names them:

- **PROGRAM** is what the stage is doing now. Always shown at the top of the screen, read only in EDIT.
- **PREVIEW** is the look you are editing. It is a scratch copy: changes show red until recorded.
  - It always shows on screen in a **STAGE MAP**: every fixture as a swatch with its colour and level, laid out by
    plan position where the patch has one, else by group. That is the on-air-safe way to see an edit. KGO 3D can
    show it too where it happens to be open (`renderLook` already does this), but nothing depends on it.
  - **PREVIEW TO STAGE** (today's PREVIEW button) puts it on the real stage. Off air only, as now.
  - **UPDATE** records a new version. **TAKE** (today's FIRE) sends the recorded look to Program with its fade.
    On air, TAKE asks first, as FIRE does now.

This is what UX1 already does under other names, so it is mostly relabelling plus making PROGRAM permanently
visible. Why not Live/Blind: in Eos, Live means "my keystrokes change the stage" and it is a mode you can forget
you are in. Here there is no mode where typing changes the stage; only a named button does.

## 2. Control priority: one stack per space, drawn the same way everywhere

Per address, bottom to top. Higher wins; each layer only touches the addresses it names.

```
  8  WORK LIGHT (panic)          always wins, nothing below can dim it
  7  WORK LIGHT HOLD             work lights forced to 0 unless the work look is up
  6  PARK                        forced values per address; survive TAKE and CLEAR MANUAL; only UNPARK removes
  5  MANUAL                      operator overrides, red, counted in the header
  4  SUBMASTERS                  additive (HTP/LTP by sub priority) and inhibitive (scale down)
  3  FX                          colour hits, chases, fades, on the addresses they name
  2  LOOKS                       the playback stack: base look + layered looks (priority 1-10, LTP/HTP)
  1  SENSOR / PRESET BLEND       daylight spaces (rooftop, outdoor set), in place of 2
 ---
  sACN priority                  between controllers and consoles on the network (unchanged)
```

Changes from today:

- **Bug to fix first:** today subs and manual are applied after the work light (`_computeTarget`,
  `src/engine.js:356-362`), so an inhibitive sub pulled down or a manual value at 0 dims the work light. Panic
  must be the last thing applied.
- **FX become a layer (3)**, not a replacement for the look. Today a hit renders "the look that was up, plus the
  step", which is why it needs `prevLook`. As a layer, stopping an FX just fades the layer out and the look
  underneath is already there, including a look fired while the FX ran.
- **Look priority in plain words.** Keep the 1-10 number underneath, but show three roles: **Base** (clears the
  stack: dayparts), **Layer** (adds on top: ATG, Election), **Hold** (priority 8+: stays over later layers until
  the next base). Most looks never need anything but Base or Layer.
- **Manual values clear on TAKE** (AC, 2026-12-05), as a setting: SETUP > CONFIG "Clear manual on" = **any TAKE**
  (default: any look fired, by any source), **Base looks only**, or **never** (CLEAR button only). Per station, saved
  with the rig, copied to the peer. Several manual values: one set per space, one value per channel, latest entry wins from any panel; each entry keeps who and when, and the MANUAL chip opens the list with RELEASE per row, CLEAR ALL and RECORD TO LOOK. A forgotten manual value on an automated station is the classic "why is the anchor
  dark at 11" call.
- **SOURCE.** Select any channel (EDIT levels, or SOURCE on the RUN command line) and it says which layer owns it:
  `Ch 41 = 0% · SUB "Desk dim" at 20% over NIGHT (85%)`. The engine already tracks ownership (`cueOwn`); this
  exposes it.

## 3. Programming workflow

### Day to day (rare)
1. EDIT, pick the look. It loads into PREVIEW; PROGRAM stays at the top.
2. Change groups, channels or palettes. Watch it on the stage map; off air, PREVIEW TO STAGE if you want the real thing.
3. UPDATE (new version, old kept). TAKE when it should go to air. Roll back from history if wrong.
4. **Record from stage** (new): save what PROGRAM is outputting now, subs and manual included, as a new look.
   Replaces "set it up with faders and manual, then rebuild it as a cue". Capture from Eos stays.

### New studio from a showfile
A **show** is the station folder: profile, patch, groups, palettes, looks, subs, FX, triggers, tally. Add
`SETUP > SHOW`:

- **Export show**: one `.kgolx.json` file with everything plus version history (optional).
- **New install**: a checklist page, each step marked done or missing:
  1. Start from: a show file, an Eos ASCII export (existing importer), or blank.
  2. Spaces and universes. 3. Patch (fixture library). 4. Groups. 5. Palettes (colour, intensity).
  6. Looks (Base/Layer). 7. FX. 8. Triggers and the Stream Deck map. 9. Tally and sACN priority.
  The startup validator already lists broken references; the checklist shows the same list live.
- **Merge from show**: bring in only palettes, FX or fixture types from another station's file.
- **Importers** (AC, 2026-12-05): one IMPORT entry with a shared review screen (new / changed / skipped + validator)
  before anything is replaced. USITT ASCII as the base reader with Eos as a dialect (split from tools/eos-import.js);
  CSV/plain text for patch and positions (channel, universe/address, type, label, group, x/y); MVR for patch, types and
  positions from Vectorworks/grandMA3; sACN snapshot for everything else.
- **Fixture profiles** (AC, 2026-12-05): today Eos ASCII personalities + config/fixtures JSON (UNCONFIRMED flag). Add
  GDTF import (files from GDTF Share, needs its own login, so no auto-fetch), GDTF carried inside MVR, Open Fixture
  Library JSON, and a hand-built profile editor in SETUP > PATCH. Same review (mode, footprint vs patch, merge
  duplicates); imported profiles live in the station library and travel with the show file.
- **Output per fixture** (AC, 2026-12-05): PATCH inspector OUTPUT block. CURVE (linear, square law, inverse square, S, fast up/slow down, custom points), RANGE (min = preheat, max = cap), RAMP (up/down time limit). Set on the type, override per channel. Applied last, after the priority stack. Not rack features (load, doubling, fail mode).
- **Snapshot from sACN** (grows today's single-look `captureLook`): pick a source by name/priority, step the old show;
  CAPTURE key, auto-capture when output settles, or a trigger makes draft looks (Q1, Q2...). Captures map back through
  the patch to fixture intensity/colour, uniform groups become group levels, colours within tolerance become palette
  references, the rest stays raw and is flagged. For consoles with no importable showfile; listen-only.
- **History and backup** (AC, 2026-12-05): the show folder is a git repo underneath, no git words on screen. Every
  RECORD/UPDATE/patch/trigger change auto-commits with who and what. HISTORY lists save points; CHANGES shows a plain
  diff (`ATG: ch 41 85 -> 60`); RESTORE brings back the whole show or one item (itself a save point); MARK names a
  point. BACKUP pushes to a remote (GitLab or any git server) per change or on a schedule, status in the header; a
  controller can pull from it if its copy is damaged. Pure-JS git library in Node, no git install needed. Look
  versions stay for quick per-look rollback.
  Remote is optional, set per station at install (checklist step 10): URL (e.g. Disney GitLab), deploy token or SSH
  key, branch (default = station id, so stations can share a repo), TEST. Credentials stay on the controller, never in
  exports or history. No remote = local history only.

### Talent (AC, 2026-12-05)
Replaces dozens of per-talent Eos presets. A TALENT library holds one entry per person: relative trims for KEY,
FILL, BACK, SIDE (+ optional CCT shift, per-position overrides under MORE). Assigning `DESK A = JANE` runs a Layer
scoped to that stage-map position's fixtures, on top of whatever base look is up, until cleared. Fired by RossTalk /
Companion (`TALENT DESK_A JANE`, `... NONE`), rundown segments, or a crosstalk button. RUN shows one chip per
position with who is there; tapping opens a type-to-find picker with RECENT for that position. Library is
searchable, filterable by show, archivable. Eos per-talent presets import as entries, trim computed against the base.

## 4. FX engine (small)

An FX is a template applied to a selection (group or fixtures), running as layer 3. It works in colour and
intensity, not raw DMX, so the same FX runs on any fixture with a colour profile.

| Type | What it does | Parameters |
| --- | --- | --- |
| HIT | snap or fade to a colour/level, hold, return | palette, in, hold, out |
| CHASE | step through palettes across the fixtures | palettes list, rate (BPM or s), spread, direction (FWD, REV, BOUNCE, OUT, IN, RANDOM; passes per direction), steps or loop |
| PULSE | sine or ramp on intensity, or between two colours | period, depth, spread |
| RAINBOW | hue rotation on colour fixtures | period, spread, saturation |

Shared: target, priority within FX, fade in and out on start/stop, duration or loop, attribute (intensity, colour
or both). **Spread** is the phase offset across the selection (0 = all together, 100 = one full wave across), which
is what turns a pulse into a wave.

- Several FX can run in one space on different selections; on the same address the latest FX wins.
- The existing Eos-imported hits become CHASE FX with their recorded steps, so triggers and Companion URLs don't change.
- Fired by the same things as looks (RossTalk, closures, Companion, rundown), same on-air rules, stopped by Stop,
  a Base look (optional per FX), or the work light.
- Built in EDIT > FX with a live stage-map preview; PREVIEW TO STAGE off air.

Panel (AC, 2026-12-05): the front shows only TARGET, TYPE, STEPS, RATE; everything else sits under a collapsed MORE
(attribute, ends, direction, spread, step fade, size) with defaults. Steps are palettes by default; a raw colour is
allowed for a one-off. Beam attributes (zoom, iris, focus, gobo rotate, pan/tilt) are built in, listed only when the
target fixtures have them, under MORE.

Not in scope: timecode, audio sync, user-drawn curves.

## 5. Layout

**Colour rule (AC, 2026-12-05).** Level numbers in EDIT follow the Eos defaults: blue = raised, green = lowered,
magenta = tracked, red = manual. At-a-glance RUN indicators (sub chips and fader outlines, read across a room or
through a KVM) use blue ▲ for up and amber ▼ for down, because green and blue are hard to tell apart at a glance;
the arrow shape always carries the direction too. State colours (LIVE outline, ON AIR, FX running) are a separate
set used only on tiles and badges.


RUN, studio page (stays the primary page):

```
+--------------------------------------------------------------------------------------+
| KGO LX  [RUN|EDIT|SETUP]   STUDIO: NIGHT + ATG   FX: 49ers  SUBS 2  MANUAL 3  ON AIR  A·LEADS |
+--------------------------------------------------------------------------------------+
| TILES / RUNDOWN / DECK (as today)                         | STUDIO B STATUS            |
|                                                           |  Green Screen  STANDARD  ● |
|                                                           |  Interview     OFF  42m    |
|                                                           |  Rooftop       AUTO 65%    |
|                                                           |  FlashCam 1    ON          |
|                                                           |  (tap = open that space)   |
+--------------------------------------------------------------------------------------+
| SUBS  [Desk ▮] [Set ▮] [Inhibit house ▮] ...           FX [STOP]   MANUAL [CLEAR]  WORK LIGHT |
+--------------------------------------------------------------------------------------+
```

- The header line is the priority stack in one row: each item that is changing the stage shows, and is tappable.
- Studio B panel: status only (live look, on air, idle timer, sensor), no fire buttons. Tap opens the space's own tab.
- Bottom strip: sub faders (work on air), FX stop, manual count and CLEAR, work light. Always in the same place.

EDIT:

```
| PROGRAM: NIGHT + ATG (on air)                                  PREVIEW: ATG v7 (edited, red) |
| LOOKS / FX / SUBS / PALETTES / GROUPS | channel and group editor        | stage map           |
|                                       |                                 | [PREVIEW TO STAGE]  |
|                                       |                                 | [UPDATE]  [TAKE]    |
```

### Command line (EDIT)
The selection box UX1 has ("group 23 except 8 12") grows into a small command line, in plain words rather than
Eos syntax: `group talent except 8 12 at 80`, `ch 31 thru 40 full`, `ch 41 out`, `palette gold`, `record atg`,
`update`, `take`. Each command is the same as a button, never more. Nothing typed reaches the stage on its own:
only `take` (or PREVIEW TO STAGE) does, same as the buttons.

Keys follow the Eos PC hotkeys where Eos has one: T thru, A/@ at, F full, O out, + and, - minus/except, R record,
U update, G group, Backspace clear, Enter. F1 (or Alt /) is help, S is SOURCE. No key reaches the stage (Space is not GO).
Focus: the command line always takes keystrokes unless a text field (NAME, FIND) has focus; Esc returns to it,
Esc again clears. Nothing runs before Enter. Ctrl D / F2 / Del act on the selected list item only while the line is
empty. RUN keyboard setting per station: always (default) / click to type.
History and editing are keyboard only (AC: no more buttons): up/down recall (per user, survives restart), Ctrl R
search, arrows/Home/End move, Backspace char, Ctrl Backspace token, Enter on empty line recalls the last command.
On screen only one dim last-command line; the full list is on the LOG page.

### Control room over remote access (Raritan KVM)
The control room will likely use the UI through Raritan (AC, 2026-12-05). Hover is fine as a convenience locally
(tooltips, value readouts), but nothing may depend on it. The operator page has to work through a KVM session: no hover-only controls, 44 px minimum targets, no drag-only
faders (each sub fader also takes a click on its value to type a level), fixed layout at 1920x1080 and 1440x900,
and no reliance on animation to show state (text says LIVE, FADING 40%, ON AIR).

## Order of work (AC approved 2026-12-05; local only, branch UX1)
**Phase 1, what KGO needs for automation:** 1. work-light precedence fix + test. 2. Priority stack refactor: FX as a
layer, PARK layer, ownership exposed (SOURCE), today's hits unchanged. 3. Header (SB·LX + show chip), fixed command bar,
Studio B status panel. 4. Look timing UP/DOWN + DELAY, output curve/range/ramp. 5. Rust parity for each of the above.
**Phase 2, theatre:** tracking spec first (docs/design/tracking-spec.md), then cue lists + TRACK, discrete times,
FOLLOW/HANG/LINK, RUN views (RUNDOWN, SWITCHER, STAGE FIRST). Rust parity.
**Phase 3:** importers (USITT/Eos ASCII, CSV, MVR, GDTF, sACN snapshot), SETUP > SHOW, history + optional Git backup. Rust parity.

## Decided
1. Manual values clear on TAKE by default, with a setting (any TAKE / Base only / never). AC, 2026-12-05.
2. KGO 3D is not expected at edit positions, so the built-in stage map is the on-air preview; 3D is a bonus. AC, 2026-12-05.
3. Stage map has three views, GROUPS / POSITIONS / PLAN, chosen per user per panel (more than one can be on); new stations default to GROUPS. POSITIONS are saved areas of the PLAN. AC, 2026-12-05.
   Without setup the map degrades, never blanks: nothing placed = GROUPS; partly placed = UNPLACED tray; roles guessed from group/fixture names (KEY, FILL, BACK, SIDE) with an OTHER row. Placement: background plan image, PLACE AS ROW per group, import from KGO 3D coordinates or CSV. White fixtures at the station white (SETUP, default 5600K) draw neutral grey; colour shows only off it. Uniform groups draw as one bar.

- **RUN views** (AC, 2026-12-05): TILES (default), RUNDOWN, SWITCHER (PGM/PVW buses + TAKE/CUT + keys), STAGE FIRST. All are VIEW options per user; header, status bar and footer shared. App to be renamed (Standby shortlist); KGOLX/KFSNLX become show names.
- **App name** (AC, 2026-12-05): Standby LX. Header "STANDBY LX · KGO". KGOLX/KFSNLX are show names. Export KGO.standbylx.json, format "standbylx-show". Code rename (repo, package, src strings) deferred to build.
- **Look timing** (AC, 2026-12-05, proposed): UP/DOWN split, DELAY up/down, optional colour/beam/focus times, FOLLOW/HANG for rundown, per-channel times under MORE. Overlap: per-address fades; new TAKE claims only addresses it changes from current value; untouched addresses finish the old fade; direction picked per address at TAKE; GO during delay starts it, GO again cuts, HOLD freezes, GO resumes. Engine today: single fade per look, whole-space retarget from current.
  - Approved to draw; AC added: discrete timing per channel/group/attribute (UP/DOWN/DELAY), command line `CH 101 THRU 105 COLOUR TIME 2`. Look is complete for FOLLOW when its longest discrete time ends. Board: Timing.dc.html.
- **Command line placement** (AC, 2026-12-05): one fixed full-width bar at the bottom of every operating page (above the RUN footer). Never moves or hides; same height in RUN/EDIT/SETUP. Holds last command (dim), live line, one-line result, CLEAR/SOURCE/ENTER, F1. Per-page command boxes removed.
- **Header** (AC, 2026-12-05): option 4. Badge "SB·LX" + show chip "KGO · v142" (save-point no. or MARK name; amber "+ n" unsaved; red "PEER vNNN" mismatch; tap opens HISTORY).
- **Cue lists** (AC, 2026-12-05): cues point at looks (or parts); number incl. point cues, label, timing, FOLLOW/HANG, LINK/LOOP. Several lists, each its own playback layer in the stack. RUNDOWN = clock-fired list. Mode per list: CUE ONLY (default) or TRACK; UPDATE in TRACK asks CUE ONLY/TRACK. Commands GO/BACK/GOTO/HOLD/RELEASE, RossTalk GO LIST n, GOTO l/q. Board: Cues.dc.html.
- **PARK** (AC, 2026-12-05): yes. Layer 6, above MANUAL, below work-light hold. Survives TAKE and CLEAR MANUAL; header shows a PARK count chip; `CH 41 PARK AT 100`, `UNPARK`.
- **RUN up/down colours** (AC, 2026-12-05): keep blue ▲ / amber ▼.
- **Peer show-version mismatch** (AC, 2026-12-05): warn (red PEER chip), block EDIT until versions match, never block TAKE.
- **Manual GO while on air** (AC, 2026-12-05): asks first by default; setting in user profile and show settings: ask / allow / block. Automation GO never asks.
- **Colour-blind safety** (AC, 2026-12-05): every colour state also carries a mark or word: ▲ up, ▼ down, T tracked, M manual, P parked, FX. Never colour alone.
- **Rust** (AC, 2026-12-05): yes, keep Rust at parity, step by step after each Node change.
- **QUERY / ABOUT, sheet, FLEXI, macros** (AC asked 2026-12-05, proposed; board Query.dc.html): QUERY page in EDIT, opened with `QUERY CH 41`, a long press of SOURCE, or a tap on any channel, sub, palette, FX or group. It goes deeper than SOURCE. **About** shows the patch, the fixture type, the output shaping, the value now and the chain that sets it. **Used in** lists every look, cue, group, sub, palette, FX and patch row that references the object, with a jump on each row: EDIT that look, open that cue, PATCH, SUB, FX. **SHEET** is a spreadsheet of channels across cues (Eos Blind spreadsheet), like this:
  - one row per cue in a list, one column per channel;
  - colours: moved values in white, tracked values in magenta with `T`, up ▲ blue, down ▼ amber;
  - edits are blind until GO, and use the list's TRACK or CUE ONLY mode;
  - multi-cell edits from the command line, e.g. `SHEET CH 41 + 42 LIST 2 CUE 3 THRU 9 AT 80`.
  **FLEXI** applies to the sheet and the channel views: ALL / ACTIVE (non-zero or owned now) / RECORDED (in this look or list) / SELECTED. It is per user. **Macros** have their own MACROS page in EDIT (board Macros.dc.html: list, step editor with TEST OFF AIR / SAVE / RUN). They are named command lists run as one, with `WAIT n` between steps. They are fired from a button, the command line (`MACRO 3`), RossTalk or Companion. A macro runs at the level of whoever started it. On air, a stage-changing macro follows the manual GO on air setting, and automation macros never ask. Order: QUERY in Phase 1 (it builds on SOURCE), SHEET + FLEXI in Phase 2 with cue lists, macros in Phase 2.
- **Sub and channel timing on the command line** (AC asked 2026-12-05, proposed): `SUB 3 AT 70 TIME 10` fades the sub fader to 70 over 10 s, and `SUB 3 AT 70 TIME 10 / 3` uses 10 s when going up and 3 s when going down. `DELAY 2` is optional. The same TIME clause works for `CH`, `GROUP`, `PARK` and `MANUAL`. Today a sub level jumps (`setSubLevel` has no time), so this goes into Phase 1 step 4 with look timing. A fader move by hand is always instant.
- **Kiosk mode** (AC asked 2026-12-05, proposed): a playback-only panel for a network touchscreen, a browser or a keypad (Stream Deck through Companion is the keypad path).
  - SETUP > KIOSKS names each kiosk. A kiosk is scoped to one space and has a token.
  - Each kiosk gets a short list of presets it may fire: looks, FX, a sub at a fixed level, macros. It gets nothing else: no EDIT, no SETUP, no manual, no PARK, no release of other layers.
  - Its fires run as their own LOOKS layer, at a priority set on the kiosk. They can't affect anything else, and RELEASE KIOSK clears only them.
  - The on-air lockout applies (the kiosk never gets the override), and an "off when on air" option greys the kiosk out.
  - It is served at `/kiosk/<name>` from the engine. It's the remote-iPad Option A contract with a smaller list.
- **Outputs** (AC asked 2026-12-05, proposed): output drivers sit beside sACN, each per universe, and SETUP > OUTPUTS picks them.
  - **Art-Net** is out and in (ArtDmx, ArtPoll).
  - **USB DMX** works through Enttec Pro protocol widgets: Enttec DMX USB Pro, DMXking ultraDMX, Pro MK2. These make their own break, so the timing is solid. An ETC Gadget II needs a check first: its protocol is ETC's own, so it may need ETC's driver. Open-DMX/FTDI sticks are not supported. This extends `2026-12-05-local-rdm.md` from a Setup tool to a show output. Set the node for that universe to off, or set it below the engine's priority, so the same wire is never driven twice.
  - **OSC in** maps to the same commands as RossTalk (`/sblx/fire KGO NIGHT`, `/sblx/sub 3 70`). OSC out (state feedback) comes later.
- **RDM**: the local segment spec (`2026-12-05-local-rdm.md`) is phase 3. Art-Net RDM through nodes is later. It is per manufacturer, so it reads what the fixture reports and never assumes.
- **Wireless / Sidus** (AC asked 2026-12-05): already covered by `2026-12-04-remote-ipad.md`. The engine sends sACN or Art-Net to a Sidus One in TX mode, or to a LumenRadio Stardust, which sends CRMX to the fixtures in DMX mode. Aputure fixtures linked by CRMX are then ordinary patched DMX fixtures in SB·LX, with no Sidus subscription in the show path. The Sidus Bluetooth mesh (the app-only features: firmware, effects, pixel tools) has no public control API, so SB·LX does not speak it. sACN over Wi-Fi is fine only on the transmitter's own access point, never office or hotel Wi-Fi.
