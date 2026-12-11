# Studio lighting controller, Rust build

The same controller as the Node version in `src/`, as one native binary. It reads the same station files
(`stations/<id>/station.json`), serves the same director panel (`public/`), answers the same HTTP and WebSocket
API, writes the same saved-looks, event log and state files, and speaks the same copy-to-copy protocol.
So Companion buttons, the KGO 3D lighting link script and the panel work unchanged against either build,
and a Rust copy and a Node copy can even back each other up.

## Build

Rust 1.75 or newer.

```
cd rust
cargo build --release
```

The binary is `target/release/studio-lx` (`studio-lx.exe` on Windows). It has no runtime dependencies.

## Run

Run it from the project folder, or anywhere with `--root` pointing at the folder that holds `config/` and
`public/`. It also finds that folder on its own when the binary sits inside it.

```
studio-lx --station=kgo                       # KGO, one copy
studio-lx --station=kfsn --sim                # KFSN with simulated starting looks, no hardware needed
studio-lx --node=A --peer=http://10.0.0.12:8080   # copy A of a pair
studio-lx --node=B --peer=http://10.0.0.11:8080   # copy B of a pair
```

The options are the Node build's: `--station`, `--config`, `--data`, `--port`, `--rosstalk`, `--closures`,
`--node`, `--peer`, `--token` (or `LX_TOKEN`), `--host`, `--unicast`, `--iface`, `--sim`, `--no-sacn`,
`--no-rosstalk`, `--no-closures`, `--no-tsl`, `--programmer-pin`, `--clear-programmer-pin`, `--programmer-timeout`.
One extra: `--root` (or `LX_ROOT`) for the project folder.

Optional DMX backends (same engine frames as sACN; can run with `--no-sacn`):

- `--artnet` / `--artnet-unicast=<ip>` / `--artnet-broadcast=<ip>` — Art-Net ArtDmx on UDP 6454 (E1.31 universe *N* → Port-Address *N−1*).
- `--usb-dmx=<path>` — single-universe serial DMX (`--usb-dmx-universe=N`, default 1; `--usb-dmx-protocol=pro|open`, default `pro` for Enttec Pro / ultraDMX; `open` = break + 250 kbaud).

Each station keeps its own data in `stations/<id>/data/` (looks.json, rig.json, events.log, state.json), the same files the
Node build uses, so you can switch builds without losing saved looks.

On SIGINT or SIGTERM (Ctrl+C, `systemctl stop`) it logs the stop and sends sACN stream-terminated packets so
the other copy's output takes over at once.

## What is the same, and what differs

Same: every route under `/api/` (including the Companion GETs and `/api/peer/*`), the `/ws` feed messages
(`hello`, `state`, `levels`, `event`, `pong`, `patch`, `rig`), on-air lockout, panic and release, hits, CCT, sensor,
idle shutoff, saved looks with versions and rollback, capture from sACN, station profiles and panel tabs. Setup too:
the programmer PIN, the patch grid, groups, palettes, per-universe sACN priority, look playback priority with HTP/LTP,
and tally destinations. And the control room: TSL UMD out, Companion vars and tally, the status page and the
trigger-to-look log.

`node tools/parity.js --station=<id>` (from the project folder, after `cargo build`) starts one copy of each build,
sends both the same show, priority, tally and patch requests, and compares every answer and the state, levels on the
wire, patch, groups, palettes, Companion keys and trigger log they end in. `tests/server.rs` runs it for each station.

Differs: the binary prints "(Rust)" after the version on start-up. Everything a client can see is the same.

## Look engine (Rust slice)

`src/look/` is a Rust port of the Node look engine in `../src/look/` (params, profiles → DMX, CIE xy
gamut, show compile including FX + live effects bus, resolve stack with FX/bus/FXGM, playback
including `fx` / `fxrate` / `bus` / `fxgm` / `buskill`, RossTalk/OSC command parsers for those verbs,
and a look HTTP server for the engine API surface). It loads `examples/sample-show.qlx.json` and
matches the Node golden Day frame plus FX / bus / colour / HTTP parity tests. The one show edit
ported so far is `place` (STAGE plan positions, saved to the show file), and `/api/look` sends
fixtures with their type and plan position.

**Parity rule:** for the FX layer and qlx-engine look runtime, Node (`src/look/`) and Rust
(`rust/src/look/`) must stay at parity.

Still Node-ahead for now: full look-server UDP OSC / TCP RossTalk listeners (parsers exist),
the other show-edit commands (record / undo), and the full panel static-asset surface.

```
cd rust
cargo test --lib look::
```

## Tests

```
cd rust
cargo test
```

- `src/look/`: look-engine unit tests (Node `test/look-engine.test.js` core slice)
- `tests/engine.rs`: the engine tests from `test/engine.test.js`
- `tests/peer.rs`: the two-copy failover tests from `test/peer.test.js`, on a fake clock
- `tests/station.rs`: the station-profile tests from `test/station.test.js`
- `tests/rig.rs`: the patch, group and palette edits from `test/rig.test.js`
- `tests/tsl.rs`: TSL 3.1 and 5.0 packets, tally destinations and the trigger log, from `test/tsl.test.js`
- `tests/layers.rs`: the layered Studio, preview and delete-look tests
- `tests/server.rs`: the real binary over the network: the KFSN server test, two Rust copies failing over
  mid-hit, a copy for another station refused as the peer, the programmer PIN and Setup, the control room
  (TSL, Companion, status, trigger log), a Rust copy paired with a Node copy, and the parity check against the
  Node build (the last two skipped when `node` is not installed)

## Source

- `src/look/`: look engine (show files, resolve, DMX frames, playback) — see “Look engine” above
- `src/engine.rs`: looks, fades, hits, on-air lockout, panic, CCT, sensor, shutoff, saved looks, priorities,
  the trigger log and tally settings
- `src/rig.rs`, `src/rigedit.rs`: the patch, groups and palettes, and Setup's edits to them
- `src/tsl.rs`: TSL UMD tally out; `src/access.rs`: the programmer PIN
- `src/station.rs`: station file checks, panel tabs, simulation start
- `src/triggers.rs`, `src/commands.rs`: RossTalk and closure mapping, the one command shape
- `src/peer.rs`: the two-copy protocol, with network calls outside the lock
- `src/sacn.rs`, `src/ws.rs`, `src/http.rs`: sACN out and in, the WebSocket feed, HTTP
- `src/server.rs`, `src/main.rs`: the running controller and its options
