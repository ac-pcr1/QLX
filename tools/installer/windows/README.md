# QLX Windows installer (path A)

Wraps the SEA single-file look server in an Inno Setup 6 installer so end users get:

- License (TOS) page — edit `license.txt` before a public cut (legal review)
- “What you are installing” page — `info-before.txt`
- Choose install folder (default `%LOCALAPPDATA%\Programs\QLX`; all-users via elevation dialog)
- Start Menu shortcut; optional Desktop shortcut; optional “start when I sign in”
- Launch QLX after setup
- Same-AppId upgrade: reuses the previous install dir, deletes known `{app}` leftovers before copy, and silently
  removes a prior Inno uninstall / known binaries under Program Files when possible — never `%USERPROFILE%\QLX`

## Build

```bat
node tools/sea/build.mjs
node tools/installer/windows/build.mjs
```

Output: `dist/QLX-<version>-windows-x64-setup.exe`

Needs [Inno Setup 6](https://jrsoftware.org/isinfo.php). `ISCC` is found under `%LOCALAPPDATA%\Programs\Inno Setup 6\` or set `ISCC`.

## CI

The Release workflow installs Inno on the Windows runner and attaches the Setup.exe next to the SEA zip.

## Path B

A native window (Tauri) lives under `desktop/`. This installer stays the engine + shortcuts until that shell ships.
