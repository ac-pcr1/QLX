# Look engine, milestone 4: web UI

Builds on milestones 1 to 3 (`src/look/`). Milestone 4 gives the look engine a server and a panel. Every button sends the same typed command as the CLI, OSC and RossTalk, and every typed line goes through the same parser.

- Server: `src/look/server.js`.
- Panel: `public/look/`.
- Help: `src/look/cli/help.js`.

## Run it

```
npm run look -- --show=examples/sample-show.qlx.json --setup-pin=1234
npm run look -- --station=<id>        # imports stations/<id> into stations/<id>/show.qlx.json on first run
```

The server's addresses:

- `/` is the panel.
- `/status` is a read-only status page.
- `/help` is the printable cheat sheet.
- `/api/*` is the API.
- `/ws` is the live feed.

Ports:

- RossTalk 7788.
- Closures 7789.
- OSC 8000 (`--osc=0` turns it off).
- sACN and TSL as in the show file.

`--no-sacn` and `--no-tsl` are for a desk test.

## Why a second server

The Dec 5 panel (`src/server.js`, `public/v2/`) runs the cue-list engine, and AC parked cue lists. The look panel is a separate server with a new page set. It reuses v2's `core.css`, the bottom command bar, the board layout and the v2 keys. Nothing in `src/server.js` or `public/v2/` changes. When the look engine replaces the old one, `npm start` can point here and the old panel can go.

## Pages

There are three modes: RUN, EDIT and SETUP. One command bar sits at the bottom of every page.

### RUN

Typing on RUN pages goes into MANUAL.

PLAYBACK has one board per space, or a single space through the filter tabs. Each board has:

- **Header:** ON AIR toggle, PROG and MANUAL counts, and a SAFE toggle.
- **LIVE and NEXT strips:** a dot per fixture, coloured from the resolved output.
  - Tap a look and it becomes NEXT, with the strip showing what the space would look like after TAKE. This is preview before take, with no Live/Blind.
  - TAKE puts it up. A double tap takes at once.
  - HOME previews a release.
- **Playback buttons:** BACK undoes the last TAKE, and RELEASE asks before it goes home.
- **Overlays:** a hit is momentary. A level shows while an overlay runs.
- **FX:** on and off, with level and Hz showing. BPM opens a box; blank goes back to the show file's rate. ALL OFF.
- **GM:** a fader, sent at most every 80 ms. BLACKOUT.

STAGE is a map of the space with a light per fixture:

- **LIVE:** what goes out now.
- **STAGE:** live plus the programmer, even on air.
- **NEXT:** a chosen look as it would be after TAKE, with a TAKE button.

A fixture sits where its optional `map: {x, y}` (percent of the plan) puts it. Fixtures without one are laid out in a grid. Click sends `FIX id`; shift-click adds to the selection.

LOG is the trigger log: every input, mapped or not, refused ones in red.

### EDIT

Typing on EDIT pages goes into the PROGRAMMER.

- **PROGRAMMER:**
  - Group and fixture buttons.
  - Level buttons (FULL, 85, 70, 50, 30, OUT, +10, -10) and CCT buttons (3200, 4300, 5600).
  - The space's palettes.
  - RECORD LOOK, RECORD STAGE, RECORD OVERLAY, UPDATE, CLEAR and CLEAR MANUAL.
  - The programmer and MANUAL entries as a table.
- **LIBRARY:**
  - Looks, overlays and FX, each with TAKE/RELEASE and OPEN.
  - The open object has UPDATE, COPY, LABEL and DELETE.
  - A fields box that types `LOOK x TIME 3/5`, `OVERLAY goal HIT 2` or `FX x BPM 90`.
  - The raw JSON from the show file.
- **GROUPS:** SELECT, UPDATE, LABEL, DELETE and RECORD GROUP.
- **PALETTES:**
  - APPLY, UPDATE, LABEL and DELETE, plus RECORD CP, IP, PR and NAMED.
  - The **home palette** editor (below).

None of this needs the Setup PIN (AC, Dec 6: groups and palettes too).

### SETUP

SETUP needs the shared Setup PIN.

- **CONFIG:** each space's name, universes (`1, 2:120` is universe 1 and universe 2 at priority 120), sACN priority, sync universe, fades, BACK fade and MANUAL on TAKE. Also the sACN output: frames a second, source name and default priority. Home, safe and home palette stay in the show file.
- **TRIGGERS:** GPI, RossTalk and closure inputs.
  - Each trigger is typed as a command line, for example `TAKE LOOK day ; TAKE OVERLAY bg-red`.
  - It is parsed live by the server's parser and shown back as the line it stands for.
  - Playback commands only.
  - A closure can have an ON OPEN line.
- **TSL:** per space, the UMD target: protocol, host, port, version and index, with the send status.
- **PATCH:** universe tabs and a 512-address grid. Each fixture has a dimmer curve (see below).
  - Starts are marked and clashes show red. A click picks a fixture or a free address.
  - The fixture table and form: id, label, profile, mode, universe, address and map position.
  - The space follows the universe.

Every Setup save is one `{op: "config", section, key, value}` command (`src/look/config.js`). The engine reloads the whole show as if from disk and refuses the edit with the first error. A patch overlap or a trigger that points nowhere is never half-applied.

### Status page

`/status` is read only, with no PIN. It refreshes every 2 s and shows:

- Each space: look, on air, SAFE, blackout, GM, overlays, FX, programmer and MANUAL.
- sACN frames, packets and errors.
- RossTalk, closures and OSC listening, with the last message.
- TSL send status.
- Show warnings.
- The last 40 log lines.

## The command bar

### Live check

AC, Dec 6: flag invalid input before the line is sent.

The panel loads the same parser and show compiler the server uses (`src/look/cli/parse.js` and `src/look/show.js`, served as ES modules from `/qlx-src/`). It parses each keystroke against a copy of the show compiled in the browser.

- **Wrong line**, for example `GROUP keys AT 120`: the bar goes red, the bad word (`120`) is underlined, and the parser's message (`BAD LEVEL 120`) shows beside it. Enter doesn't send.
- **Unfinished line**, for example `TAKE LOOK`, `COPY LOOK day`, `GROUP keys CCT`, or a name still being typed (`TAKE LOOK da`): the bar turns amber, says what it needs, and Enter doesn't send. Once a space follows the word, a name that doesn't exist counts as wrong.
- **Good line:** a line typed in short form shows what it will run (`= GROUP keys AT 70`).

`GROUP keys AT` is a good line, not an unfinished one: `AT` on its own takes the selection out of the layer, like Eos's AT ENTER.

The server parses again on Enter, so a stale copy of the show can only miss a warning; it can never run a wrong command.

The parser now reports where a failed line went wrong: `{incomplete, at: [start, end]}`. The terminal CLI ignores it.

### Help

AC, Dec 6: one source.

`src/look/cli/help.js` holds the topics, each with syntax, examples and notes, plus the short forms and the keys. It feeds:

- `HELP` and `HELP <topic>` on every command line: terminal, panel, OSC and RossTalk `CMD`. The topic can be its name or any word in it, so `HELP AT` and `HELP PANIC` both work.
- The web help panel: F1, `?` on an empty line, or the HELP button. It is searchable, and clicking an example puts it on the line.
- The keyboard map.
- The printable cheat sheet: `/help`, or `node src/look/cli/help.js > cheat.html`.
- `GET /api/help?topic=`.

A test runs every example in the help through the parser, so the help can't drift from the grammar.

### Keys

These are the v2 keys, kept:

- F1: help.
- Up and Down: history of the last 100 lines.
- Escape: clears the line.
- Enter on an empty line: recalls the last line.
- Typing anywhere on a page goes to the command line.

## Home palette

AC, Dec 6: a user setting, like Eos's home palette.

The colour each fixture rests at is the space's home palette. It holds a measured setpoint per fixture type and a tweak per fixture where one differs. The operator enters these; 5600 K is only the shipped default. It lives on PALETTES, so it needs no PIN.

- **Typed:**
  - `HOME PROFILE <type> CCT 5400` sets a fixture type.
  - `HOME FIX <id> CCT 5520` sets one fixture.
  - `... CCT DEFAULT` clears either.
  - TINT, HUE and SAT work the same way.
- **The command:** `{op: "home", space, profile | fixture, param, value | null}`. It is an edit op, checked like every other.
- **On the page:** a row per fixture type in the bar's space, with a box per colour parameter. Blank shows the default. PER FIXTURE opens a row per fixture, showing the type's setpoint as the placeholder. Enter or leaving a box saves it as the typed line.
- **A space with no home palette** gets one (`<space>.home`) on its first setpoint.
- **A shared home palette** (the show's `homePalette`) is edited in place, and the page says which spaces share it. A fixture type's measured setpoint is the same everywhere.

## Setup PIN

The PIN guards config, triggers, TSL, universes and patch only (AC, Dec 6). It never guards looks, overlays, FX, groups, palettes, the home palette, playback or typing.

- `--setup-pin=` (or `QLX_SETUP_PIN`) fixes the PIN.
- With neither, the first unlock sets one, kept hashed (pbkdf2) beside the show in `<show>.access.json`, never in the show file.
- An unlock lasts 30 minutes from the last Setup save (`--setup-timeout=`). LOCK ends it.
- Five wrong PINs in a minute lock that address out for the minute.

## Other inputs

### OSC

UDP 8000, for Companion or QLab.

- `/qlx/cmd [space] "<line>"` types a line in run mode (MANUAL). `/qlx/cmd/edit` types into the PROGRAMMER.
- `/qlx/fire look`, `/qlx/overlay id 1|0`, `/qlx/fx id 1|0`, `/qlx/release space|all`, `/qlx/back space`, `/qlx/safe space|all 1|0`, `/qlx/onair space 1|0` and `/qlx/gm space level` are the same typed commands.
- Bundles are read.

### RossTalk

`CMD <line>` types a line, as well as the M1 verbs.

### Companion

`GET /api/companion` gives flat variables:

- Per space: `<space>_look`, `_look_name`, `_onair`, `_safe`, `_blackout`, `_gm`, `_programmer`, `_manual`, `_overlays` and `_fx`.
- Per object: `look_<id>`, `overlay_<id>` and `fx_<id>`, as 0 or 1 for button feedback.

### TSL

Each space with a `tsl` target sends its look name, ON AIR, SAFE and the running FX through the existing `src/tsl.js`.

## SAFE

SAFE already exists as a command:

- Typed: `SAFE`, `SAFE ALL`, `SAFE OFF`, with `PANIC` as another word for it.
- RossTalk: `SAFE <space>|ALL [OFF]`.
- OSC: `/qlx/safe`.
- Each board has a SAFE button.

## BACK fade and dimmer curves (AC, Dec 6, from PR 6's open items)

- **BACK fade:** an operator setting per space on CONFIG (`backFade`, seconds). With none set, BACK takes 2 s. `BACK TIME t` still wins. BACK no longer uses the earlier look's own timing.
- **Dimmer curves:** set per fixture on PATCH (`curve` in the show file). LINEAR is the default; S, SQUARE and LOG are built in. CUSTOM takes `in:out` points in %, and two points at the same `in` make a step, so `0:0 100:0 100:100` stays dark until full and then snaps on (a dimmer used as a switched circuit).
- The curve is the last step before DMX: after the grand master, SAFE and trim. Levels, the stage map and Companion still show the uncurved level.

## Tablets and phones (AC, Dec 6)

AC: usable on a tablet, "blocked or minimally usable on a phone screen".

- **Tablet (touch):** on a touch screen every button, field and list row is at least 44 px. Inputs use 16 px text, so iOS doesn't zoom when one is focused, and hover colours don't stick after a tap. No control is shown only on hover. Long info in the command bar's top row shows whole when that row is tapped, since there are no tooltips.
- **Portrait:** under 900 px wide, the two- and three-column pages stack and the top bar's page list scrolls sideways. Under 1100 px the show name and clock leave the top bar.
- **On-screen keyboard:** the command bar sits on top of the keyboard and the page shrinks above it (`visualViewport` on iOS, `interactive-widget=resizes-content` on Android). Tapping a channel or group fills the command line without focusing it, so the keyboard only opens when the line is tapped. The help search doesn't grab focus on touch either.
- **Phone:** a screen under 600 px wide, or a touch screen under 500 px tall (a phone on its side), gets a phone view instead of the panel. It shows one space (picker at the top), LIVE and NEXT, that space's looks and HOME to pick NEXT from, and TAKE, BACK and SAFE. There are no modes, programming, command line or setup. Each button sends the same command as the PLAYBACK board's button.
- Not checked on real devices or in a browser here (no browser in this environment); checked through the served files and tests only.

## Big monitors and FULL SCREEN (AC, Dec 6)

AC, on a large monitor: PLAYBACK was mostly empty, with the board stuck in the top left. A control room that gives a monitor to lighting needs a full-screen mode, but not a kiosk.

- **PLAYBACK always:** the boards share the width (one space fills it; two sit side by side). Look buttons sit in a grid whose buttons and text grow with the board.
- **FULL SCREEN** (button on PLAYBACK): the browser goes full screen and the top bar and command line hide. The boards fill the screen, one column per space while each board keeps about 560 px, and the rows share the height. A wide board (over about 860 px) splits in two: looks, overlays and FX on the left; LIVE and NEXT with level maps that take the spare height, LIT / OVERLAYS / FX counts, TAKE / BACK / RELEASE and GM on the right. Sizes grow with the board but are capped (AC: a bigger screen made huge TAKE and BACK buttons), so extra room goes to layout. A narrow board keeps one column. All of a board's controls stay. EXIT FULL SCREEN or Escape goes back.
- The mode is remembered per browser, so a dedicated monitor comes back to it after a reload. The browser's own full screen needs a click after a reload (or F11).
- Kiosks (SETUP > KIOSKS) stay a separate, locked-down option.

## Opening a show and pinned action bars (AC, Dec 6)

- SETUP > SHOW: OPEN SHOW… (the file becomes the show: REPLACE for a QLX show file, NEW SHOW for other formats) is separate from IMPORT INTO THIS SHOW… (add or update parts). The export reads SAVE A COPY > DOWNLOAD A COPY and says nothing in QLX changes. Download names carry date and time (the server's clock) so a new copy doesn't overwrite an older one.
- Rows of SAVE / APPLY buttons use `.actbar`: sticky to the bottom of the scrolling page, so the action stays visible while a long form or table scrolls.

## Short forms, COPY/MOVE and UNDO (AC, Dec 6)

One table, `src/look/cli/aliases.js`, feeds the parser, the live check, HELP and the cheat sheet. Every command word has
a short form (R RECORD, U UPDATE, DEL DELETE, C COPY, MV MOVE, L LABEL, CLR CLEAR, Z UNDO, Y REDO, GO/TK TAKE, BK BACK,
REL RELEASE) and every target takes a glued number (C101, G5, CP200, IP10, PR201, LK12 or Q12, OV3, FX2). = is read as + (no Shift). Collisions follow
Eos: C alone is COPY, C101 is channel 101; F is FULL, so FIX has no short form; L is LABEL, so LOOK is LK or Q.

COPY x TO n and MOVE x TO n renumber palettes, groups and looks (look numbers are optional, per space). A taken
number needs REPLACE: COPY overwrites it in place, MOVE deletes it first.

UNDO / REDO (Z / Y, Ctrl+Z, Ctrl+Y or Ctrl+Shift+Z) step through show edits, 50 deep. Playback, SAFE and GM are not
undone (BACK undoes a TAKE). Opening another show clears the history; an import into this show is one step. A Setup
edit needs the PIN to undo. The Delete key deletes the palette, group or look open on the page, after a confirm.

## Colour picker (AC, Dec 6)

A colour is held as CIE 1931 xy (`x`, `y` parameters), whichever view picked it. At output each fixture turns it into
its own colour (`src/look/colour.js`, `profile.js`): a hue/sat or RGB unit into hue and saturation inside the sRGB
triangle (emitter primaries are not in the profiles yet, so sRGB is assumed); a CCT unit into CCT and tint, clamped to
its range (no tint slot: the nearest point on the blackbody line). The picker shows each fixture type's result and
marks it OUT OF RANGE where it can't make the target. Older CCT, tint, hue and sat values still work; a new pick saves
xy and takes the fixture's other colour values out, in one edit (one UNDO). Within a palette, a fixture's own xy wins
over colour values its type or group gives it. Fades between xy and older colour values start from the colour the
fixture was making.

Views, linked to one target: XY chart (spectral locus, blackbody line, each type's gamut, the gel book's dots; hover
for name and transmission), HUE/SAT wheel, CCT with tint (mired slider), and GEL (book, find by number or name, sort by
hue or number, the nearest gels in the book). Opens from PALETTES > preset detail (a fixture's swatch, or PICK… on the
TICKED row) and from the programmer (COLOUR…, which types `XY x y` for the selection). A gel pick keeps its code on the
palette (`gel`), when every colour fixture in it got the gel.

Gels: `src/look/gels.js`, built by `tools/gels-build.mjs` from color-filter-sds (MIT; `third_party/color-filter-sds/`):
1,207 gels from Lee, Roscolux, E-Colour+, GamColor, Apollo, Roscolene, Cinegel, Permacolor and OPTI-FLECS. Their xy is
the light through the gel from a tungsten source (illuminant A). GAM numbers missing from the dataset take their Lee
match from AC's Lee to GAM crossover list (marked `= Lnnn`); Apollo's xy comes from its RGB swatch (marked ≈). Eleven
entries whose xy no light can have were left out.

Number fields drag: press and drag up or down, finer near where the press began and faster further away. Typing still
works. On touch, a vertical drag adjusts and a horizontal one still scrolls.

### Emitter sliders and live changes (AC, Dec 6)
The picker has an emitter tab (RGB, RGBW, RGBAL… named by the emitters the selected fixture types have): a
slider and a drag field per emitter, and a swatch that shows the mix and its brightness as you move them. The
colour is stored as the xy that mix makes; each fixture remakes that xy at output with its own colour model, so
amber and lime levels are not kept as levels (amber and lime chromaticity and output are estimated until a
profile gives them). From PROGRAMMER the picker is live: every change goes to the rig while you drag, at most ten
times a second, and DONE closes it. The programmer's CCT field is live the same way while dragged. In the preset
table a dragged colour value moves the row's swatch live and is saved on release or Enter, so a drag is one edit
and one UNDO step. Drag fields stay inside their parameter's range; about 200 px covers it.

## Ports: Windows, Mac and tablets (AC, Dec 6)
- The engine as one file per platform (Node single executable application, `tools/sea/`): Windows x64, Mac arm64 and
  x64, Linux x64, built and attached to each release tag (`.github/workflows/release.yml`). Shows in `~/QLX/shows`,
  outside the app, so an upgrade keeps them. Unsigned for now. No native tablet apps.
- The panel installs as an app (PWA): `/manifest.webmanifest`, `/sw.js` (network first; app files kept for a reload,
  never the API or live state), icons in `public/look/icons` (`tools/pwa-icons.mjs`). A kiosk installs as its own app;
  its manifest carries the key only when it is right, since an iPad home-screen app doesn't share Safari's storage.
- HTTPS beside HTTP (AC: yes): the box makes its own CA once (`src/tls.js`, no dependencies), name-constrained to local
  addresses and the box's name, and a yearly engine certificate signed by it. Each tablet trusts `qlx-ca.crt` once
  (docs/INSTALL.md). `--cert/--key` for an outside certificate, `--no-https` to turn it off. ABOUT > HTTPS AND APP shows
  the address, the CA fingerprint, INSTALL APP and anything the CA doesn't cover.
- Not yet tried on a real iPad or Android tablet; the certificate is checked with OpenSSL and Node's TLS.

## Button feedback (AC, Dec 6)
Many touch screens give nothing back on a tap. Every playback button (PLAYBACK boards, FULL SCREEN, phone view,
kiosks) now does: TAP the moment it's pressed, SENT when the engine took the command (red with the reason when it
refused), a fill across the button for as long as its fade runs (a 3 s fade fills over 3 s; an overlay or FX going
out shrinks; a hit fills over in + hold + out), then a short DONE flash. The engine's status carries each running
fade as { ms, left } (base fade with via take/back/release, overlays and FX with dir in/out/hit); the panel animates
from that locally, so the fill is smooth between updates. TAKE fills for a TAKE or a TAKE of HOME, BACK for a BACK,
and the live look's own button for either.

## OTHER parameters and the strobe lock (AC, Dec 6)
Anything a profile names that isn't intensity or colour (zoom, strobe, shutter, a raw slot) is an OTHER
parameter. It can be typed (`ZOOM 40`) on fixtures that have it, recorded by PRESET, and set from the OTHER box
on PROGRAMMER, which lists the selection's OTHER parameters. Preset detail groups its columns INTENSITY, COLOUR,
OTHER.

Strobe lock, SETUP > CONFIG > SACN OUTPUT > STROBE: LOCKED by default. While locked, every strobe and shutter
parameter is held at its profile home (open), whatever looks, presets, FX or the programmer set; the programmer
shows them greyed as LOCKED. ALLOWED asks to confirm first. SAFE and PANIC always hold them open. AC: "the last
thing I want to do is have a strobing light". Show file: `output.strobe`, `lock` or `allow`.

## Later (AC, Dec 6)

- **PARK and subs:** AC will decide later.
- **Rooftop sensor blend:** not built. AC's idea: a light sensor's setpoints either map to a set of looks, or drive levels in proportion. Revisit once the sensor's behaviour is known.

## For AC to check

1. A separate look server and panel beside the Dec 5 panel. The old one is untouched. AC (Dec 6): keep both for now.
2. Tap a look for NEXT, then TAKE (or double-tap). A single tap never goes live.
3. OSC lines type into MANUAL unless sent to `/qlx/cmd/edit`.
4. With no `--setup-pin`, the first PIN typed at SETUP becomes the PIN, stored hashed in `<show>.access.json`.
5. Stage map positions: optional `map: {x, y}` per fixture, set on PATCH. Without one, fixtures sit on a grid.
6. The Companion variable names above.
7. Home palette: a space with none gets `<space>.home` on its first setpoint. A shared one is edited for every space that uses it.
8. A name still being typed counts as unfinished (amber). With a space after it, it counts as wrong (red).

AC OK'd all 8 on Dec 6.

## Not in this milestone

- The on-air TAKE rule.
- Per-person logins (by design there are none).
- Failover (milestone 5).
- Screenshots: there is no browser in this environment, so the pages were checked through their API and module loading, not drawn.

## Version, releases and ABOUT (AC, Dec 6)

One version (package.json, also Rust), 0.<milestone>.<patch> before 1.0. Releases are tags vX.Y.Z on dev; CHANGELOG.md. The look server checks origin's release tags at start and daily, read-only (`--no-update-check` off). ABOUT (top bar, or tap QLX) shows version, commit, branch, host, ports, show file and the check. See docs/RELEASES.md.
