# Q-LX

Lighting control for broadcast studios (KGO-TV and other facilities): look engine, HTTP API and operator panel, in Rust, shipped as one binary.

This is the Rust-only successor to [`ac-pcr1/qlx-dev`](https://github.com/ac-pcr1/qlx-dev) (Node plus a Rust parity copy). History stays there; this repo starts fresh. **Until cutover, the deploy and anything on air runs from `qlx-dev` main.** Nothing here is live yet.

## Status

Step 1 of [the split plan](https://github.com/ac-pcr1/qlx-dev/blob/main/docs/design/2026-12-15-rust-only-split.md): skeleton only.

- The look HTTP server has about 10 of the ~97 routes of the Node server and no WebSocket yet, so the panel loads but is mostly inert.
- The old Director (`src/server.js`, `public/index.html`, `public/v2`) is not carried over.

## Layout

| Path | What |
|---|---|
| `crates/studio-lx` | Look engine (params, colour, profile, show compile, FX, bus, resolve) and the HTTP server. Binary `studio-lx` |
| `crates/qlx-native` | Fixture profile inspection and Patch review/apply (`qlx-profile`, `qlx-patch`, C ABI) |
| `public/` | The browser panel, static. `look/`, `sacn/`, `viewer/`, `v2/core.css` |
| `public/lib/` | Pure JS modules the panel shares with the engine (parser, show compiler, colour, gels). Served at `/lib/` (was `/qlx-src/` in qlx-dev) |
| `test/fixtures/` | Fictional show used by tests |

`public/` is embedded in the binary at build time (`crates/studio-lx/build.rs`), so the binary is the one file to ship.

## Run

```
cargo run -p studio-lx -- --show=test/fixtures/sample-show.qlx.json --port=8080
# panel on http://localhost:8080/
# edit the panel without rebuilding:  --public=public
```

## Test

```
cargo test --workspace
```

## Not in this repo

Show data, station configs, snapshots, PINs, sign-in tokens and installer binaries. See `.gitignore`.
