# QLX desktop shell (path B)

Native window around the local look server so end users interact with QLX as an
application, not “open Chrome to localhost.”

Status: scaffold. The Windows Inno installer (path A under `tools/installer/windows/`)
ships first; this shell is next and can land in parallel.

## Intent

- Start (or attach to) the local QLX engine
- Show the panel in an embedded webview
- Keep shows / TLS paths identical to the SEA app (`~/QLX/shows`, etc.)
- Later: same installer can ship the shell as the main `QLX.exe` with the engine as a sidecar

## Stack

Tauri 2 + a tiny webview that loads `http://127.0.0.1:<port>/` after the engine is up.
Engine binary = existing SEA (`tools/sea/build.mjs`) as a sidecar, or `node src/look/server.js` in development.

## Dev (once scaffolded)

```sh
cd desktop
npm install
npm run tauri dev
```

## Build

```sh
cd desktop
npm run tauri build
```

Produces a platform installer/bundle from Tauri; Windows can still use Inno for the
outer “choose folder + TOS” experience if we keep path A as the outer wrapper.
