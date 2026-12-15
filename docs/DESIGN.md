# Design notes

The design documents live in [`qlx-dev`](https://github.com/ac-pcr1/qlx-dev/tree/main/docs/design) and were not copied: many describe the Node build, and some are plans that were never built. Read them for intent, then check the code here.

Still useful for this repo:

| Doc (in `qlx-dev/docs/design/`) | Covers |
|---|---|
| `2026-12-15-rust-only-split.md` | Why the repo was split, what moved, the crates plan |
| `2026-12-05-control-model.md` | Layers (looks, overlays, FX, programmer, manual, SAFE), who owns a level, tracking and cue lists |
| `2026-12-05-access.md` | Accounts, PIN, TOTP and remote access plan. Only the Setup PIN exists today |
| `2026-12-06-cli-plan.md` | Command-line refinement plan. [CLI.md](CLI.md) is what is built |
| `2026-12-06-edit-pages.md` | EDIT page redesign |

Also in `qlx-dev/docs/`: `INSTALL.md`, `OUTPUTS.md`, `LOCATIONS.md`, `SETTINGS.md`, `VIEWER-SACN.md`. Port them here once the matching pages are checked against this build.
