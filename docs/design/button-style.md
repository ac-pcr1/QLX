# Button style rules

One rule set for deck keys (Companion export) and panel buttons. Source for deck keys: `companion_export.rs`.

## Roles

| Role | Used for | Idle | Live |
|---|---|---|---|
| LOOK | looks, overlays, FX, command lines | blue-slate | blue `●` (overlay, FX: amber `◆`) |
| NAV | page, back, STUDIO | grey | none |
| SYS | OFF, STOP ALL FX, SAFE | near-black | red `■` |
| AIR | ON AIR | dark red | red `■` |

State is always colour plus mark. Live text is white.

## Size

- One size per role per page. Default target 14 (deck). Shorten the label to fit; do not shrink the key.
- Widest word sets the fit. Split long words with `-` and a line break (`INTER-` / `VIEW`).
- Labels: caps, no sentence text. Abbreviate in the show (`AFT`, `MORN`, `WKND`), not in code.

## Guards

- Anything that takes the studio dark or changes on-air state (ON AIR, OFF, BLACKOUT, SAFE) fires on a 1 s hold. A tap does nothing. Label ends `HOLD`.
- Panel: same keys take a 1 s press-and-hold, or a second press within 3 s with `CONFIRM` shown. Hover is never required (Raritan KVM).

## Position

- STUDIO return key: same slot on every page except page 1.
- Critical keys stay in one place across pages.

## Panel mapping (proposed)

- LOOK / NAV / SYS / AIR map to the existing `--preview-fill`, `--p1`, `--bar`, `--program-fill` tokens in `look.css`; live uses `--preview`, `--fx`, `--program`.
- Blue up / amber down for sub levels stays as is.
