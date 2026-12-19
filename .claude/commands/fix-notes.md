---
description: Work through DEV NOTES bundles in .dev-notes/inbox and archive them
argument-hint: [seq | all]
---
Process dev notes from `.dev-notes/inbox/` (or `$QLX_DEV_NOTES/inbox`). Argument: `$ARGUMENTS` (a seq number, or empty/`all` for the whole inbox, oldest first).

Each bundle is `<seq>_<unix>.json` plus an optional `<seq>_<unix>.png`. The JSON has `note`, `build.commit`, `show`, `lastCommand`, `log`, `settings`, and `panel` (page, tabs, selection, command line, errors, `region` = marked box in image pixels).

For each bundle, oldest first:
1. Read the JSON, then view the PNG. The red box is the marked region.
2. Read the note. Find the cause in the code (`public/look`, `crates/`). Check `build.commit` against `git log`: the note may predate a fix already on this branch.
3. If the note is a bug or a clear change: fix it. Smallest change. Terse operator wording for any UI text. Verify with `cargo build --workspace` and `cargo test --workspace`; a panel change also needs `tools/panel-smoke.mjs` if it runs here.
4. If the note is a question, unclear, or needs a design choice: do not change code. Record the question.
5. Move both files to `.dev-notes/archive/` and append one line to `.dev-notes/archive/RESULTS.md`: `<seq> FIXED|ASKED|SKIPPED <one line>`.

Rules: no commit, no push, no PR unless asked. Stop and report if `cargo` fails twice on the same change. End with a table: seq, note (short), result, files changed.
