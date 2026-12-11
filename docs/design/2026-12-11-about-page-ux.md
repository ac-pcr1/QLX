# ABOUT / show-on-disk UX issues (AC, Dec 11)

**Status:** Fixes implemented Dec 11 (path ellipsis + demo/info styling) — **not committed**  
**Screenshot:** `assets/image-f79f6b43-0dd0-4053-ad05-76ba516bdd26.png`

Unrelated to push / tag / Rust parity.

---

## Issue 1 · On-disk path horizontal overflow

### AC confirmation (Dec 11)

The **on-disk path** in the **ABOUT page settings panel toolbar** **exceeds the width of the box** that contains it. It **overflows horizontally** without **wrapping** or **truncating** (no ellipsis).

### Screenshot observations (`image-f79f6b43…`)

| Element | Observation |
|---------|-------------|
| **Field** | Full show file path beside **`ON DISK`** (example: `C:\Users\ach\AppData\Local\Temp\qlx-deck-demo\show.qlx.json`) |
| **Container** | Toolbar row in a dark panel: label left, path right in muted gray mono |
| **Overflow** | **Horizontal overrun** past the panel/toolbar box; **single line**; **not wrapped**; **not ellipsized** |
| **Edge** | Light vertical line at right of crop (panel boundary or scroll affordance) |

### Implementation cross-check (fix later)

- **SETUP · SHOW · `thisshow`:** `ON DISK` toolbar + `span.count.m` with `sv.file` (`setup.js`). `.toolbar .count { white-space: nowrap }` (`look.css`).
- **ABOUT · `#abshow`:** `FILE` in `kv` grid (`app.js`) with `word-break: break-all` on values — different layout than the screenshot toolbar.

Reconcile AC’s “ABOUT settings panel toolbar” label with the page that renders the shot before implementing.

**Open until AC directs:** truncate + tooltip, wrap, basename display, or stacked layout.

---

## Issue 2 · Demo show gray highlight (AC report)

**Report:** Demo entry has **light gray background** that **stands out** but **does not explain purpose**.

**In `image-f79f6b43…`:** **Not visible** — crop is only the **`ON DISK`** row.

**Open until AC directs:** copy, quieter styling, or relocation.

---

## Related

- `docs/design/2026-12-11-setup-show-palettes-shortcut.md`
- `docs/design/2026-12-11-run-page-layout.md`