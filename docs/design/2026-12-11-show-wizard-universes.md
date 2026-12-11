# SETUP · SHOW wizard · Universes step · terminology (AC, Dec 11)

**Date:** 2026-12-11  
**Updated:** AC clarification same day — ranges per space are **allowed**; retract prior “one universe per space” misread  
**Status:** Documentation only — **no validation or behavior change**  
**Code:** `public/look/setup.js` (`wiz.uniMode`, `applyUniMode`, UNIVERSES step)  
**Related:** `src/look/demos.js` (`SHOW_KINDS` wizard defaults, e.g. TV studio `Studio 1` **from 1, to 3**), `wizardShow()`

Unrelated to push / tag / Rust parity. Not committed.

---

## What is valid (AC)

| Pattern | Valid? | Example |
|---------|--------|---------|
| **One space, one universe** | Yes | `from: 8, to: 8` on a single row |
| **One space, a universe range** | Yes | CD-OA **1–3** on one row; TV studio default **Studio 1, from 1, to 3** |
| **Several spaces, each with its own range or single universe** | Yes | CD-OA 1–3 and CD-OB 4–7 as separate location rows |

FROM / TO on each row describes **how many universes that space owns** (one number or a range). That is intentional product behavior, not a bug.

**Do not** enforce `from === to` per space or treat a one-space range as invalid.

---

## What was confusing (labeling only)

Earlier wording mixed **“multi-universe”** and **“multi-location”** in ways that sounded like “a space cannot hold more than one universe.” AC’s intent:

- **SINGLE UNIVERSE** mode = **one location row** (one space), typically **one** universe — simplified USB / Enttec-style rig.
- **MULTI-LOCATION** mode = **multiple location rows**; each row may still be a **single universe or a FROM–TO range**.

The fix is **copy and control labels**, not new constraints. Open UX work: rename or subtitle the two modes so **range on one space** reads as a **range**, and **multiple rows** reads as **multiple locations/spaces**, without implying ranges are forbidden.

---

## Current code (acceptable as-is)

- `uniMode === 'single'` collapses to one row and forces `to === from` (one universe total for that simple path).
- `uniMode === 'multi'` allows FROM–TO per row and multiple rows; `canNext()` checks names and `from >= 1` only.
- Kind defaults and `applyUniMode('multi')` seed ranges (e.g. Studio A `base`–`base+3`) — **correct**, not a violation.

---

## When relabeling the wizard UI

- `public/look/setup.js` — segment buttons, titles, helper paragraphs on UNIVERSES (empty skeleton + demo read-only table if copy is misleading).
- Cross-check demo step copy if it says “one universe, one space” where demos actually use ranges.
- No change required to `wizardShow()` mapping unless labels there reference the old terms.

---

## Open question (AC): half-universe / partial-universe per space

**Status:** Unresolved — documentation only; **no direction chosen**, no implementation.

### Scenario

A venue with several full universes may still want **two spaces to share one universe number** by **splitting the 512-channel footprint**, for example:

- **Main studio** — universe **1**, channels **1–256**
- **Another space** (booth, flash, overflow) — universe **1**, channels **257–512**

That is a common real-world patch split (one sACN universe, two operational “spaces” on the console).

### How QLX works today

Space ownership is **whole universe numbers**, not channel ranges within a universe:

- `loadShow` (`src/look/show.js`): each universe integer may be owned by **at most one space** (“Universe *n* is owned by both …”).
- Show wizard empty path: `wizardSpacesProblem` (`src/look/demos.js`) rejects overlapping **from–to** rows the same way (e.g. two rows both claiming universe 2).

A user who models “two spaces on universe 1” as **two rows both listing universe 1** (or ranges that include 1) will be **refused** at wizard **CREATE** or on show **load/save**, with no wizard UI that explains partial-universe intent.

### Risk

Operators may hit this **wall without warning** while stepping through SETUP · SHOW → wizard (UNIVERSES) or CONFIG · spaces: the UI talks in **universes per space**, not **channel bands within a universe**, so the limitation is easy to miss until validation fails.

**Open:** Whether QLX should ever support partial-universe allocation (and if so, how it relates to patch, playback, and space isolation). **Out of scope for this doc:** proposals, schema, or UI — capture the question only.