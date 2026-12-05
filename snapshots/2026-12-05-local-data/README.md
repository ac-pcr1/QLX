# Local data snapshot, 2026-12-05

Copy of `data/kgo` from the local controller (gitignored there), saved so the
local show state can be compared with the deploy's later. The local server and
the deploy have diverged: some looks, patch and pages are better on each side.

- `rig.json` has the programmer PIN hash (`_access`) taken out. Everything else is as it was.
- Nothing reads this folder. To use it, copy the files into a data folder and start
  the server with `--data=<that folder>`.
