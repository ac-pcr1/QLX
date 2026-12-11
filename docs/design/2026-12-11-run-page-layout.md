# QLX look panel: RUN page layout redesign (AC, Dec 11)

## Scope (AC, Dec 11, 1:46–1:47 AM): read this first

- **Approved and built (uncommitted): one shared top bar.** It's the same single-row bar on every page and in
  every mode (RUN, EDIT, SETUP, and the FX editor). There's no separate or different top bar for FX or any mode.
  Built in `public/look/app.js` (desktop chrome: mode pill + mode menu, the mode's page tabs in the same row) and
  `look.css` / `touch.css`.
- **Below the bar: each page has its own content**, following the same design language and flow (cards, sliders
  with readouts, visual feedback, actions stacked from least to most consequential), adapted to that page's tool.
- **Not approved: a RUN playback redesign.** The playback list, the PROGRAM / NEXT area and the left column stay as
  they are. A three-column RUN board was tried and **reverted**; the section "What this means for RUN" below is
  background only, not a plan, until AC approves specific playback changes.
- Command bar additions that were tried (TARGET dropdown, grey echo, Enter readout) were **reverted**; the bar should
  match deployed again (see **Deployed vs current** below).

Status of the rest of this note: **notes only.** Source: AC's SB-LX design board, sent Dec 11 at 1:32 AM
(`image-34579125-3bf0-467e-9036-814f49b541cc.png` in this chat's project assets folder; not added to the repo).
Companion note: `2026-12-11-fx-editor-redesign.md` (the FX editor direction, from the same board).

> **Image path check:** the path first quoted for this board (`image-f038fc27-7c2c-4569-bb3c-8471e02fad05.png`)
> is a different image: a screenshot of the current QLX EDIT · PROGRAMMER channel grid (12:57 AM). The SB-LX
> board is `image-34579125-…`. These notes use 34579125.

The board shows an **EDIT · FX** view. Below, each part is marked **[page]** if it describes the page
frame, which applies to the RUN page and every mode, or **[FX]** if it belongs to the FX editor only.

## Page frame [page]

The board has three horizontal bands, top to bottom:

1. **One top bar** (slim, single row):
   - product mark `SB·LX` (boxed, left);
   - show and version chip `KGO v142`;
   - the mode as a single coloured pill (`EDIT`, amber), not a three-way RUN/EDIT/SETUP switch;
   - the mode's pages as plain text tabs **in the same row**: `LOOKS · FX · SUBS · PALETTES`. The current tab is
     underlined.
   - Compared with QLX today: the separate second nav row ("EDIT / BUS … PROGRAMMER PLAYBACK TALENT … VIEWS ▾
     TOOLS") and the PROG / LIVE chip row are gone. One row holds mode plus pages, so the page gets more height.
2. **The work area: three columns.**
   - **Left rail (narrow):** a list of the page's objects for this space (heading `STUDIO FX`). Each row
     shows the name, with the kind as a small right-aligned tag. The selected row is outlined, and its `…`
     opens a small inline menu (COPY Ctrl D, RENAME F2, DELETE Del) with keyboard shortcuts shown. A
     full-width dashed `+ NEW …` button sits at the bottom of the rail.
   - **Centre (wide):** the editor or work surface, as stacked cards.
   - **Right rail (narrow):** context and actions. Information on top (here FIRED BY); stacked full-width
     action buttons below, from least to most consequential: `PREVIEW TO STAGE` (outline), `RECORD …`
     (blue), `FIRE` (purple, primary).
3. **The command line at the bottom (one row):** `COMMAND` label; the **last command echoed in grey** on the left
   (`FX 49ERS DIRECTION BOUNCE`); a wide input (`FX 49ERS RATE 14`); a **live readout of what the line will
   do** on the right (`49ERS: 14 s per pass`); then `CLEAR`, `SOURCE` and `ENTER`.
   - Compared with QLX today: the PROGRAMMER · STUDIO · PROG 5 line and the space dropdown move out of the bar.
     The preview of the typed command sits inline, to the right of the input.

### Visual language [page]

- Dark panels with thin borders and rounded cards; uppercase monospace labels; small grey helper text under
  controls.
- **One accent colour for "selected / active"** (purple on the board): selected kind card, selected direction
  button, slider fills, the primary FIRE button. Amber is kept for the mode pill.
- Choices are **cards and segmented buttons with a one-line description**, not bare words.
- Values are **sliders with the number at the top right** of the control and a one-line scale hint underneath
  (e.g. "0 together · 100 one wave").
- Colour is shown as **colour**: swatch chips (GOLD, RED, WHITE) and a coloured per-fixture preview strip.
- Advanced settings sit behind a **`MORE ▾` disclosure** labelled "defaults unless changed".

## What this means for RUN [page]: background only, not approved (see Scope)

- Same frame on RUN: one top bar (mode pill plus RUN's pages), three columns, command line at the bottom.
- **Left rail on RUN:** the space's playback list (looks, or the stack), selectable, with kind or number tags.
- **Centre on RUN:** what's on stage: program and next, then a live visual of the fixtures (as the board's
  preview strip, but for the whole rig or the selected target set), so every change is seen, not just read
  as numbers.
- **Right rail on RUN:** context (what's live, what triggered it) and the big actions in a stack (TAKE /
  BACK / RELEASE, then FIRE-type actions), with the primary action in the accent colour.
- **Targets as named sets** (board: "Set LEDs (24 fixtures)" in a dropdown), with the fixture count shown,
  instead of typed fixture ids. This answers AC's complaint about fixture selection followed by blind number
  entry.
- The command line keeps working, and its live readout shows the result in plain terms before ENTER.

## FX-editor specific [FX]

Covered in `2026-12-11-fx-editor-redesign.md`. In short:

- the kind cards across the top (HIT / CHASE / PULSE / RAINBOW, each with a one-line description);
- TARGET dropdown and RATE slider in BPM;
- STEPS as palette swatches plus `+ STEP`;
- under MORE: ATTRIBUTE, ENDS, the DIRECTION icon buttons (FWD / REV / BOUNCE / OUT / IN / RANDOM), PASSES
  PER DIRECTION, and the SPREAD / STEP FADE / SIZE sliders;
- `PREVIEW · 24 FIXTURES, SPREAD 50%`: the animated per-fixture strip;
- FIRED BY: RossTalk macro, closure (with stop), Stream Deck key, and "stop on base look".

## Deployed vs current (AC, Dec 11 ~1:50 AM)

Side-by-side screenshots: **last deployed** (KGO-TV ABC7 show, committed chrome) vs **current working tree**
(Demo: TV Studio on port 8093, single-row top bar). Same RUN · PLAYBACK view, same clock in both captures.
Playback content differences below the chrome are mostly **different shows** (HOME vs MORNING on program, channel
counts, FX/overlays on the demo), not layout experiments — the three-column playback redesign was reverted.

### Chrome height and bands

| | Deployed | Current |
|---|----------|---------|
| Rows above the page | **Three** fixed bands: `#top` (identity + RUN/EDIT/SETUP), `#statrail` (status chips + viewer), `#viewrail` (breadcrumb + page tabs + tools) | **One** band: everything in `#top` (~48 px; wraps to two rows only on narrow portrait) |
| Vertical space for PLAYBACK | ~120 px chrome (`48 + 28 + 44`) before the space filter / board | ~48 px chrome before the PLAYBACK / STUDIO strip |
| Bottom accent | Full-width **blue** inset line under the whole chrome stack (RUN mode) | Same **blue** inset under the single `#chrome` row |

### Top bar (`#top`) — identity and mode

| Element | Deployed | Current |
|---------|----------|---------|
| Logo | `QLX` text mark (left) | Same |
| Show chip | `KGO-TV ABC7 SAN FRANCISCO…` · `v1` | `DEMO: TV STUDIO` · `v1` · **`+32`** pending (orange) visible on current |
| Mode control | **Three segmented buttons** in the top row: `RUN` (filled blue) · `EDIT` · `SETUP` (grey, always visible) | **One pill** `RUN ▾` (filled blue capsule); EDIT and SETUP only in the dropdown menu |
| SAVE | Not in this capture (SETUP/edit behaviour unchanged in code) | Still absent on RUN (unchanged) |
| Clock | `01:50 AM` in the **top** row, right of LINK | `01:50 AM` in the **same** row, after LINK · DIAGNOSTICS |
| LINK / diagnostics | `LINK · DIAGNOSTICS` with green dot | Same wording; green dot on LINK |

### Status rail (was `#statrail`) — moved, not removed

| Element | Deployed | Current |
|---------|----------|---------|
| Placement | **Dedicated second row** under `#top` | **Folded into the right end of `#top`** (max-width capped so it truncates on narrow widths) |
| Programmer | Not prominent in the deployed capture | **`PROG 5 · LIVE`** chip (amber/yellow, with × clear) in the top row |
| ON AIR / WORK / M slots | Ghost or live **stat-slot** chips in the stat rail | Same slot styling when present; competes for horizontal space with LINK, clock, viewer, tools |
| Viewer | Eye icon at the end of the stat rail | Eye icon after SAVE slot / before tools |

### View rail (was `#viewrail`) — breadcrumb and tabs

| Element | Deployed | Current |
|---------|----------|---------|
| Breadcrumb | **`RUN / PLAYBACK`** in orange/amber (`#viewcrumb`), left of the view row | **Removed** — no `MODE / PAGE` crumb line |
| Page tabs | **Second row**: `PLAYBACK` (active, blue underline) · `STAGE` · `DECK` | **Same labels in the top row**, immediately after the mode pill; active tab = bottom border on the tab (white on RUN), not a separate rail |
| Deck selector | In the view rail when multiple decks | Still in `#top` when multiple decks (unchanged logic) |
| Tools | **`TOOLS`** on the right of the view rail; **no `VIEWS ▾`** in the deployed capture | **`VIEWS ▾`** and **`TOOLS`** both on the right of `#top` |
| VIEWS menu | Previously hidden on wide desktop (≥1200px) when all tabs fit | Same behaviour, but control now sits in the single top row |

### Tab and mode colours / spacing

- **Deployed:** mode colour = filled **RUN** button; page active state = underline in the **view rail**; breadcrumb adds a second warm accent line (`RUN / …`).
- **Current:** mode colour = **pill** only; page tabs use **text + 2 px bottom border** in the same row as the pill; less vertical rhythm, more horizontal crowding (tabs scroll on tablet).
- **EDIT / SETUP:** deployed shows grey mode buttons beside RUN; current hides them until the pill menu — less visual noise, one more click to change mode.

### Below the chrome — RUN PLAYBACK content (both captures)

These match **committed `run.js`** (playback redesign reverted):

- Space strip: `PLAYBACK` heading, space pills (`STUDIO` selected), `FULL SCREEN` right.
- Board header: space name, `OFF AIR`, programmer tag on current (`PROG 5 ON STAGE`).
- `PROGRAM` / `NEXT` line, shot grid, `TAKE` · `BACK` · `RELEASE` in a horizontal cluster (not a purple stacked column).
- `CHANNEL PREVIEW` strip, `GM` slider, `BLACKOUT`, `OVERLAYS` / `FX` / **BUS** rows on the demo (bus is show data + earlier bus work, not the reverted layout).

Differences that are **show/state**, not chrome:

- Program look: **HOME** (deployed) vs **MORNING** with **PGM** badge (demo).
- Channel preview count: **0 / 605** vs **669 / 716 LIT**.
- Demo has **BUS** / FX tiles (Lustr pulse, etc.); KGO capture shows FX names (49ers, Warriors) and different overlay set.

### Command bar (bottom) — should match deployed again

| Element | Deployed | Current (after revert) |
|---------|----------|------------------------|
| Layer line | `UI` · command details labels (`COMMAND DETAILS`, `MORE`) on wide layout | `MANUAL · STUDIO` · `PROG 5` tag (state-dependent) |
| Home space | `STUDIO` dropdown | Same |
| TARGET / echo / readout | **Absent** | **Absent** (reverted) |
| Field | `COMMAND` placeholder | Same |
| Buttons | `CLEAR LINE`, green **`ENTER`**, `?`, chevron for detail panel | Same pattern |
| Detail panel | `SEL` · `DOES` · `RECENT` · `NEXT` when expanded | Same; **RECENT** shows last line on current (`CH 5 THRU 6…`) |

### Summary for AC

- The **intentional** visual change is the **chrome stack → one shared top row**: mode pill, tabs, and status share
  one 48 px band; breadcrumb and the second/third chrome rows are gone; **~72 px more height** for PLAYBACK on desktop.
- **Unintentional or still tuning:** horizontal density in `#top` (PROG chip + stat slots + tools), loss of the
  orange `RUN / PLAYBACK` wayfinding line, mode switching no longer one-click for EDIT/SETUP.
- **Not changed** (per scope): playback grid, TAKE row, channel preview placement, command bar structure (after revert).

Asset references: screenshots from AC's message ~1:50 AM Dec 11 (deployed KGO vs current demo); not checked into the repo.

## Top bar: dead space after the last tab (AC, Dec 11 ~1:58 AM)

AC sees **unused horizontal space** in the shared top bar **between the last visible page tab** and the **yellow
conditional save badge** that appears on **EDIT · PROGRAMMER** when there are **unsaved changes**. Example layout
from his description: the tab rail ends at **`TALENT`** (or whichever tab is last visible when narrower tabs
overflow into VIEWS ▾), then a **wide empty gap**, then the **amber/yellow unsaved-save indicator** — before
`LINK · DIAGNOSTICS` and the rest of the right cluster. AC says **that gap could be put to use**; he is still
describing what he sees and may add more. **No code change yet.**

The same horizontal band also holds the reserved **`#stat`** region (flex between `#nav` and the link chip). It is
not always empty:

- **Programmer activity:** when fixtures are in the programmer, the **`PROG n · LIVE`** chip (amber, with ×
  clear) sits here — e.g. on **EDIT · TALENT** with `PROG 1 · LIVE` while the source banner below still reads
  `EDIT SOURCE · PROGRAMMER · STUDIO` (capture ~1:58 AM).
- **Room for more chips (AC, continuing):** AC notes **empty space between the last page tab** (e.g. `TALENT`) **and
  the `PROG` chip**, and again before the **yellow conditional save badge** on PROGRAMMER — enough width that
  **another stat chip** (a second prog line, air/work/M, pending-save summary, or another status indicator) could
  sit in the **`#stat`** row without crowding. Today the region often shows **one** chip plus flex dead space; the
  layout could hold **multiple stat chips** in that band. AC is still describing; **no implementation yet**.
- **Layout defect on shrink (AC, ~1:59 AM):** when the window gets **narrower**, the **`#stat` region** (especially
  the **`PROG n · LIVE`** chip) **shifts left** and **intrudes into the page-tab rail** (`#nav`), **clipping tab
  labels** (e.g. `PROGRAMMER` cut to **`PRO`**). AC adds that the **horizontal space the prog chip can slide into
  is about twice the chip's own width** — the stat flex area appears to **reserve ~2× the prog chip footprint**,
  which is why tabs get clipped **so aggressively** on shrink (the chip does not need that much runway, but the
  layout still consumes it). So the same flex band both **wastes space** at some widths and **overlaps / cuts tabs**
  at others — tied to the open question about what should live between the last tab and the conditional save badge,
  and how stat chips should flex (reserve min width for tabs, pack chips without overlap, right-size `#stat` flex
  basis, etc.). **Document only until AC finishes the layout walkthrough.**
- **Conditional save badge (PROGRAMMER):** the **yellow badge** AC points at is the unsaved-changes affordance on
  the programmer page (distinct from the labelled **`SAVE`** button farther right in non-RUN modes, and from the
  show-chip **`+N`** pending count).
- **When nothing is live:** ghost stat slots or flex growth in `#stat` can leave a **dead zone** between the tab
  rail and whichever status/save control appears next.

AC began to say what he wants done with that behaviour ("Make some…") but **was cut off**. **No implementation
change until AC finishes that sentence** — capture the requirement here first, then code once direction is clear.

Related chrome (for comparison, not necessarily the same slot): non-RUN modes can also show a persistent
`SAVE` button at the right end of the bar (before viewer / VIEWS / TOOLS). The programmer-conditional save may be
the same control, a second indicator, or something AC wants redesigned — **TBD**.

Screenshot references (session assets; not in repo):

- ~1:57 AM · EDIT · PROGRAMMER: tabs through `GROUPS`, gap before link chip; `VIEWS ▾` when tabs overflow —
  `image-3d87f604-215d-4c00-ba04-838ffbe0a758.png`.
- ~1:58 AM · EDIT · TALENT: `PROG 1 · LIVE` in `#stat`, then `LINK · DIAGNOSTICS`, clock, `SAVE`, viewer —
  (companion capture in same session; documents the gap filled by the prog chip).
- ~1:59 AM · narrow width: active page tab **truncated to `PRO`** (intended **PROGRAMMER**) with **`PROG 1 · LIVE`**
  intruding from the right — **stat chip clipping the tab rail**; asset `image-8b5bfdbb-2f9d-46bf-9bae-114c84718fc5.png`.
  See **layout defect on shrink** above; overflow → VIEWS work alone does not fix flex overlap — **fix TBD**.

## Chrome work in progress (Dec 11 ~2:08 AM)

- **Tab packing (`layoutNavTabs` in `app.js`):** pack page tabs in **NAV order** with **VIEWS ▾ visible** whenever
  overflow is possible (never measure a falsely wide `#nav` while VIEWS is hidden). Use **bounding-box clip** against
  `#nav` and intruding `#stat` / `#decksel`; **trim from the right** so **no partial tab** stays visible; excess
  tabs go to **VIEWS ▾** only.
- **LINK · DIAGNOSTICS (AC refinement):** **default is always visible** in `#top` when there is room. **Tuck into
  TOOLS ▾ and VIEWS ▾** when the window needs space: tab overflow (`#nav[data-overflow="1"]`) and/or `#top` narrower
  than ~1040px — **unless** the user is already on **Diagnostics** (chip stays for exit). **NO LINK** / disconnected
  states still use the same label in the menu when tucked; alert styling on the chip when it is visible is unchanged.
  Tucking runs after tab pack so hiding the chip can free width for one more tab pass.

## Open questions for AC

- **SETUP · SHOW · PRESETS panel (resolved Dec 11, not built):** AC decided this is a **read-only inventory /
  tally** of presets (and related show-file counts) — not edit, apply, or navigation. The **`PALETTES…`** jump
  button and tappable rows **do not belong** once implemented; editing stays on **EDIT · PALETTES**. Detail:
  `docs/design/2026-12-11-setup-show-palettes-shortcut.md`.
- **Dead space / `#stat` capacity:** what should occupy the gap **between the last visible page tab** and the
  **prog chip**, and between chips and the **yellow conditional save badge** on PROGRAMMER — e.g. **additional
  stat chips** (AC: room for at least one more beside `PROG n · LIVE`), tighter flex so chips pack left, more
  tabs, wayfinding, or other indicators? AC started with "Make some…" (cut off) and said the space **could be made
  use of**; waiting for the full direction.
- **Conditional save badge:** finish how it should relate to `#savebtn`, show-chip `+N`, and unsaved form state
  (always visible, merged, different copy, removed, etc.).
- RUN's top-bar pages: which tabs (e.g. PLAYBACK · STAGE · DECK today), and where the space picker goes.
- Where the RUN-page FX / BUS controls and the GM and FXGM faders sit in the three columns (right rail, or a
  strip under the centre).
- Whether SETUP adopts the same frame.
- Phone and tablet portrait: does the three-column frame collapse to tabs, or to a stack?
