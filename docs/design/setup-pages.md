# Setup pages: two pages (draft)

## Goal
Replace 13 SETUP tabs plus 5 side pages with two pages, SHOW and SYSTEM. Each has a left rail of sections.

## Layout
SHOW (saved in show file): FILE, SPACES, PATCH, TRIGGERS, DEVICES.
SYSTEM (machine / browser): SERVER, OUTPUTS, FAILOVER, STORAGE, PREFS, TOOLS.

## Move map
| Today | New |
|---|---|
| SHOW FILE (TOOLS), SHOW INFO | SHOW > FILE |
| CONFIG, sACN output panel | SHOW > SPACES (patch-side), SYSTEM > OUTPUTS (output) |
| PATCH | SHOW > PATCH, rail collapses to icons while open |
| TRIGGERS, TSL | SHOW > TRIGGERS |
| KIOSKS, DECKS | SHOW > DEVICES |
| SETUP (machine), PIN, HTTPS, NETWORK | SYSTEM > SERVER |
| OUTPUTS | SYSTEM > OUTPUTS |
| FAILOVER, REDUNDANCY (sim) | SYSTEM > FAILOVER, SIM button |
| STORAGE, PATHS, backups | SYSTEM > STORAGE |
| PREFERENCES | SYSTEM > PREFS |
| LABS | SYSTEM > TOOLS (REDUNDANCY sim opens from it) |
| DIAGNOSTICS, ABOUT | stay header pages (LINK badge, QLX mark) |

## Rules
- Rail items: large buttons, count/status chip, no hover needed (Raritan).
- Each rail item = a CLI noun: `SETUP PATCH`, `SETUP OUTPUTS`. Click posts the line, parser runs it.
- Scope tag (SHOW / MACHINE / USER) on rows that save elsewhere.
- PIN: SHOW and SYSTEM locked, PREFS open (as today).
- Old page ids and links redirect to the new section.
- Terse operator wording; no tooltips.

## Open
- CONFIG stays whole in SHOW > SPACES: its sACN OUTPUT panel is per-space show data (saved in the show file); SYSTEM > OUTPUTS is this machine (NICs, send mode, RDM). No split.
- Rail click opens the page directly, like the old tabs. Typed form is `PAGE <name>` (SERVER, FILE, SPACES, DEVICES, PREFS aliases added).
- Phone: phones open phone.js in every mode, so the rail is not drawn there; no change.
