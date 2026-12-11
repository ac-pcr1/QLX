# SETUP > SHOW · PRESETS panel · inventory vs `PALETTES…` shortcut

**Date:** 2026-12-11  
**Status:** **Decided (AC)** — read-only tally on SETUP; **not implemented yet**  
**Related:** `public/look/setup.js` (`showpresets`), `public/look/edit.js` (PROGRAMMER `#ppal`, PALETTES page)

---

## Decision (AC, Dec 11)

The **PRESETS** area on **SETUP · SHOW** is a **read-only inventory**: a **compact summary / rough tally** of what is
in the show file (how many presets, palettes by kind, and related show contents the operator cares about after
load, import, or demo — e.g. fixtures, spaces counts may live in adjacent SHOW overview copy or this panel as
appropriate).

The operator needs to **know what's there**, not **edit, apply, or organize** from this screen. All of that stays on
**EDIT · PROGRAMMER** (apply via `#ppal`) and **EDIT · PALETTES** (record, update, label, delete, home palette).

### Implications for UI (when implemented)

| Today (`showpresets`) | Target |
|-----------------------|--------|
| Toolbar **`PALETTES…`** → `jump('edit', 'palettes')` | **Remove** — navigation does not belong on a tally panel |
| Preset table with **`rowtap`** → same jump | **Remove** click-to-navigate; no edit entry affordance |
| Per-row list (first 24) + REBUILT/EMPTY status | Prefer **counts-only** or minimal read-only breakdown (HOME, CP, IP, PR, ready/total) — still no drill-in |
| Copy: *"EDIT CONTENTS ON PALETTES…"* | Replace with **inventory-only** helper text (what the numbers mean, where to edit: EDIT · PALETTES) |

**`PALETTES…` shortcut question: resolved** — the UX smell was correct; with a tally panel, a jump button **should not
exist** here. (Separate note: EDIT · programmer colour row is unchanged; it is not this panel.)

**No code change yet.** No commit. Unrelated to push / tag / Rust parity.

---

## Background: what AC reported (before decision)

AC flagged a **`PALETTES…`** control in the **upper-right** of a presets/colour box that **only navigated** to EDIT ·
PALETTES. That felt wrong for an in-context control. Investigation mapped the navigation-only control to **SETUP · SHOW
→ PRESETS** (`setup.js`), not a separate EDIT · PROGRAMMER corner button.

The panel **looked interactive** (toolbar button, tappable rows) while only switching mode/tab — which conflicted with
a read-only mental model once AC clarified intent.

### Superseded open questions (answered by decision)

- **Panel purpose:** **Browse / tally only** — not workflow hub, not apply, not edit entry on SETUP.
- **Shortcut fork A/B (popover vs honest nav link):** **Neither** on this panel — remove navigation controls; editing
  remains on EDIT · PALETTES.

---

## Where it is implemented today (pre-change)

| Location | Control | Behavior today |
|----------|---------|----------------|
| **SETUP · SHOW** · `showpresets` | Toolbar `PALETTES…` | `jump('edit', 'palettes')` |
| Same panel | Table row `rowtap` | Same jump — no preset id |
| **EDIT · PROGRAMMER** | `#ppal` dropdown | Apply via command line — in place |
| **EDIT · PALETTES** | Full editor | Record / apply / update / delete |

```javascript
// setup.js (to be removed or refactored when implementing decision)
h('button', { title: 'Open EDIT > PALETTES', onclick: () => jump('edit', 'palettes') }, 'PALETTES…')
```

---

## When implementing

- `public/look/setup.js` — reshape `presetsPanel` / `showpresets` to counts + read-only summary.
- `test/look-server.test.js` — update assertions if PRESETS panel copy or structure changes.
- `docs/design/2026-12-11-run-page-layout.md` — open question on PALETTES shortcut can be marked resolved (see that doc).
- `docs/design/2026-12-06-edit-pages.md` § PALETTES — editing remains on EDIT only.