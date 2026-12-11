# FX / bus recipe editor: redesign direction (AC, Dec 11)

Status: **direction only, nothing built.** Replaces the form-style EDIT · BUS page drafted on Dec 11
(`public/look/recipes.js`, uncommitted). Follows `2026-12-10-live-effects-bus.md`. Wait for AC's layout
changes to the RUN page FX / BUS row too before implementing.

## What AC wants

1. **Wizard flow with a customize option**, not a text-heavy form. Pick, see it, adjust; open the full
   controls only when wanted.
2. **Recipes are starting points the program offers, not things the user writes.** The software proposes
   good effects (hit, chase, pulse, rainbow, wash…) built from the fixtures the user has picked, so a
   fast, good-looking effect is a couple of taps away. The "recipe" is the template; what gets saved is
   the effect built from it.
3. **Minimal text input, maximum visualization.** Show what the chase or effect will look like, with a
   live animated preview of it on the chosen fixtures.
4. **Better fixture selection and targeting.** Today it reads as "fixtures X do Y plus Z" (typed ids).
   That needs a visual picker.
5. **No blind numbers.** Picking targets and then punching in numbers with no visual feedback is the
   thing AC dislikes most. Every control change should show up immediately in the preview.

## Parameter entry: no raw `param=value` text (AC, Dec 11)

The draft form editor (`public/look/recipes.js`) still asks operators to type strings such as
`hue=230 sat=100` or `intensity=100` for wash and chase steps. **That pattern is out of scope for the
redesign** — AC explicitly called it not user-friendly on review of the pre-wizard FX editor board.

**Instead (same direction as the wizard / intent-first flow above):**

- **Colour and intensity** come from **swatches, palette picks, and colour controls** the operator can see
  (chips like GOLD / RED / WHITE on the board, ties to show palettes where appropriate), not from memorized
  parameter names and numbers.
- **Hue, saturation, CCT, tint, and level** use **sliders, wheels, and readouts** with live preview — the
  same “no blind numbers” rule as targeting. Raw numbers may appear as readouts beside a control; they are not
  the primary input.
- **Chase steps** are edited as visible colour/intensity blocks (and REST), not as a single text field of
  `key=value` tokens. Advanced / MORE may expose exact values for power users and command-line parity, not as
  the default path.
- **Wash “values”** should not default to `hue=240 sat=100` placeholders; default to a picked colour or
  palette that updates the preview immediately.

This matches the SB-LX demo board and the **SETUP · SHOW** wizard direction: the software proposes something
that already looks right; the operator refines it visually. The show file and command line keep exact
values underneath — the UI does not make the operator author them by typing.

## Layout: no jump on in-place mode changes (AC ground rule, Dec 11)

On the **same** FX/recipe screen, switching mode (e.g. DRIFT / STEP COLOURS / HOLD PALETTE, PULSE / WASH / CHASE)
must **not** move the control the operator just clicked or reshuffle the form grid. Tabs/segments stay fixed;
only the **content pane below** changes (reserved area, `[hidden]` panes, one full-width panel). New pages or
wizard steps may change layout; in-place toggles may not. Project rule: `.cursor/rules/ui-stable-layout.mdc`.

## Core principle: intent first, fast, never condescending

Most effects users in this market don't want to get into the details of effects. They want to say: "I need a
chase that runs with these colour choices, these colour palettes and these lights, and it needs to be a little
faster, a little punchier… a little less punchy." So:

- **Start from intent, adjust in steps.** The operator states what they want (lights, colours, kind of effect)
  and refines it with quick relative adjustments, instead of filling in every parameter.
- **Tone: professional, not dumbed down (AC, Dec 11).** These are technicians who can learn proper
  terminology. Use the real terms: rate, step fade, spread, shape, direction. "Increase rate" and "decrease
  rate" are fine as they are. Don't use cute or vague language, and don't write as if the user were a
  beginner. Keep it fast and simple without being condescending.
- **One control may move several settings together** where that's how a technician thinks about it (for
  example, a sharper attack is a harder shape plus less step fade). Label it with the proper term, and show
  which values it changed.
- **The ask is three things:** *which lights* (picked visually), *which colours or palettes* (swatches),
  and *how it moves* (stepped adjustments). Everything else comes from defaults that look good.
- **Adjustments are relative and visible:** increase / decrease buttons per term (RATE + / −, STEP FADE + / −,
  and so on). The preview updates on every tap. Repeated taps are safe, and they can be undone.
- **The numbers still exist, one level down** (customize / MORE), for the operator who wants them. The
  command line keeps the exact values, so a feel tap prints as a real command.

## Target picker: smart, typed auto-select (AC, Dec 11)

In the FX window the operator may not remember what the groups are called or numbered, so the picker has to
help them find and match the groups and fixtures:

- **Typed queries that select as you type**, in the same terms the command line uses:
  - by fixture type or profile: "all keys", "all Quantums", "all Astras" (the profile or type name, plus
    words that match labels);
  - by group range: "group 6 thru 8", "groups 6-8";
  - by group name, partial: "back" matches BACKS and BACKLIGHT;
  - channel ranges: "101 thru 120";
  - and combinations: "all keys + group 7", "all Astras − 9".
- **Typed range expressions (union), same field (AC, Dec 11):** alongside the smart queries above, the target
  input must accept **fixture/channel range math** the way operators speak and type on the command line.
  **`+` / “plus” is union (add this set to the selection), not multiplication.** Ranges, individual channel
  numbers, and group references can be combined in one expression; order in the string drives spread order
  (*in order: the order drives the spread*). Resolution uses the same target model as the command line
  (`group:`, `fix:`, `range:` via `src/look/targets.js`). The live preview and fixture count update as the
  expression resolves.
- **Canonical example — valid pattern (AC, Dec 11):** **“channels 1 through 5 plus 23 to 30 plus group 3”**
  means the union of fixtures **1–5**, fixtures **23–30**, and **group 3**. This is a **supported expression
  shape** for the redesign (same field as the smart picker: “all keys”, “group 6 thru 8”, and so on — not a
  separate id-only box). Compact equivalent in the TARGETS field:
  **`1-5+23-30+g3`** (screenshot `assets/image-a9165602-053b-4c00-828a-0d9d2265ea0a.png`). Shorter unions
  such as **“1 through 5 plus 23”** (`1-5+23`) are the same idea with one range and one extra channel.
  **USE SELECTION** still pulls the command bar's current selection into the field when the operator prefers
  that over typing.
- **Matches are listed as you type** (name, number, type, fixture count), and the best match is pre-selected. The
  live preview shows the chosen fixtures straight away, so nothing is picked blind.
- **Browse when you can't remember**: the empty picker lists the space's groups (number, name, count) and its
  fixture types (type, count), all tappable.
- Results resolve to show-file targets (`group:`, `fix:`, `range:`) through the existing target parser
  (`src/look/targets.js`), so the editor and the command line always agree.
- Not built yet: part of the FX editor redesign, after AC's layout direction.

## Creating a recipe: no type prompt (AC, Dec 11)

- **+ NEW** does not ask what type it is. The form already has the three-position PULSE / WASH / CHASE selector;
  the type is chosen there, and switching it re-shapes the form in place.
- **No pop-ups or prompts on create, for anything** (AC confirmed): not name, not kind, not targets. NAME, the
  kind selector and TARGETS are all on the page already. A new entry opens straight into the form as an unsaved
  draft (default PULSE, named "New recipe", on the current selection if there is one); the operator edits the
  fields in place and saves. The only dialog left is the confirmation on DELETE.
- The current form editor (`public/look/recipes.js`) already works this way.

## Reference: AC's demo boards (pre-wizard FX editor, EDIT · FX)

AC's design pictures are kept in the agent project `assets/` folder (not in the repo unless AC adds them).
The **Dec 11 follow-up board** (`assets/image-d6cf4ce2-8933-422b-ba3c-8004b87335ea.png`) matches the
earlier SB-LX reference (`assets/image-34579125-…png`) and reinforces the same rules — especially **STEPS
as colour chips**, **RATE / SPREAD / STEP FADE as sliders**, and **no typed param=value fields** in the
main flow. An earlier capture showed the same feel:

- **Left: the studio's FX list.** Name plus a kind tag (CHASE, RAINBOW, HIT, PULSE). Selecting one shows a
  small menu with COPY (Ctrl D), RENAME (F2) and DELETE (Del). **+ NEW FX** sits at the bottom.
- **Top: kind cards** (the starting points): HIT "snap or fade, hold, return", CHASE "step palettes
  across fixtures", PULSE "sine on level or two colours", RAINBOW "hue rotation". The selected card is
  outlined in purple.
- **Main panel, basic (always shown):**
  - TARGET is a dropdown of named fixture sets ("Set LEDs (24 fixtures)"), not typed ids.
  - RATE is a slider with a readout in BPM (120 BPM).
  - STEPS are colour swatch chips (GOLD, RED, WHITE) plus **+ STEP**; palettes, not param=value text.
- **MORE ▾ (customize), "defaults unless changed":**
  - ATTRIBUTE (Colour + intensity) and ENDS (After 20 s, fade 1 s) dropdowns.
  - DIRECTION as icon buttons: → FWD, ← REV, ⇄ BOUNCE, ↔ OUT, →← IN, RANDOM.
  - PASSES PER DIRECTION as a number.
  - Sliders, each with a percentage readout and a hint underneath: SPREAD 50% ("0 together · 100 one
    wave"), STEP FADE 20% ("0 snap · 100 smooth"), SIZE 100% ("depth of PULSE / range of beam").
- **Bottom: PREVIEW · 24 FIXTURES, SPREAD 50%.** A row of fixture cells coloured by the effect (here
  gold, red, white runs), animated live.
- **Right: FIRED BY**, which lists the trigger sources (RossTalk macro, closure 5 with stop 6, Stream Deck
  FX row key 1, Stop on base look OFF). Below it: PREVIEW TO STAGE, RECORD FX, and FIRE (purple).
- **Command line mirrors the UI:** `FX 49ERS DIRECTION BOUNCE` shown as the last action, typing
  `FX 49ERS RATE 14`, with a readout on the right: "49ERS: 14 s per pass".

## Implications to settle before building

- Which page: this board is EDIT · FX (show FX). Decide whether bus recipes and show FX share this one
  editor, or whether the bus gets the same UI on its own page.
- Target sets: a source for the named sets in the dropdown (groups, plus selections saved from the
  programmer or stage).
- Preview: client-side, from the pure `fx.js` / `bus.js` resolve already served to the browser
  (`/qlx-src/`), drawn per fixture in target order. Optionally PREVIEW TO STAGE via the existing preview path.
- Starting points: a built-in template list per kind, filled from the picked fixtures' parameters
  (colour-capable, has intensity, has pan/tilt…).
- Keep the `{ op: 'recipe' }` / `{ op: 'fields' }` edit commands underneath; the UI changes, not the
  show-file format, unless AC asks otherwise.
- RUN page FX / teal BUS row: AC will specify layout changes separately. Do not change it until then.

## RUN page layout (AC, Dec 11): waiting on specifics

AC wants the RUN page layout itself redesigned (`public/look/index.html`, `run.js`, `look.css`), not just the
FX editor. What he has raised so far:

- Fixture selection UI needs rethinking.
- Choosing targets and then punching in numbers with no visual feedback is disliked.
- The overall page structure needs to change.

Waiting for AC's specific layout changes, or a design board for the page. Nothing built.
