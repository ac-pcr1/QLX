# QLX native fixture-mode and Patch core

This package ports the fixture-mode inspection contract from the committed
QLX Look engine and adds explicit Patch review/apply. It does not replace the
existing Node app or `rust/` station controller. Profile inspection stays
read-only. Patch apply mutates a show document only after a confirmed review;
it never drives sACN.

## Linux development and inspection

From the repository root, with Rust 1.83 or newer and Node for the parity test:

```sh
cargo test --locked --manifest-path native/Cargo.toml
cargo run --locked --manifest-path native/Cargo.toml --bin qlx-profile -- \
  examples/film-set.qlx.json aputure_stormx_cctplus16 'cct+16'
```

`qlx-profile <mode.json>` also accepts a standalone raw mode. The CLI writes a
JSON model and returns 0 for a clean mode, 1 for mode diagnostics, or 2 for
an input, selection, or usage error.

## Patch review and apply

`qlx_native::patch` plans mode and placement changes (primary + `also`),
blocks overlaps, universe boundaries, and stale confirmations, then commits
atomically (revalidate → temp write → rename).

```sh
cargo run --locked --manifest-path native/Cargo.toml --bin qlx-patch -- \
  review /tmp/show.qlx.json /tmp/request.json --session=setup
cargo run --locked --manifest-path native/Cargo.toml --bin qlx-patch -- \
  apply /tmp/show.qlx.json <token> --confirm --session=setup
```

`request.json` carries `profile`, `mode`, `draft_mode`, and optional
`revision`, `mode_base`, `candidate`, and `moves`. Review returns a short-lived
token only when the plan is clean and show validation passes. Apply without
`--confirm`, with a used/expired token, or after the show fingerprint/`show_seq`
changes, refuses and leaves the show untouched.

Design Book Patch table UI (impact rows / address grid aligned to the profile
builder board) is not part of this package yet.

`qlx_native::profile::describe_mode` accepts native `slots` or legacy Eos
`params`/`ranges`. It returns an ordered physical footprint and mappings with
one-based offsets; a mapping's `index` is the zero-based source row. Fine and
fixed bytes and reserved positions occupy physical slots but are not separate
controls. Capabilities are normalized logical attributes with physical ranges,
units where known, and home values where available; they do not imply any
runtime write permissions. A malformed row is not a capability: treat any
diagnostic as requiring inspection before using its mapping. Keep original
JSON for authoring; the report is not a replacement show/profile schema.

## Apple build foundation

Use macOS with Rust and Xcode selected. From the repository root:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin \
  aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
cargo build --locked --release --manifest-path native/Cargo.toml --bin qlx-profile --target aarch64-apple-darwin
cargo build --locked --release --manifest-path native/Cargo.toml --bin qlx-profile --target x86_64-apple-darwin
cargo build --locked --release --manifest-path native/Cargo.toml --lib --target aarch64-apple-ios
cargo build --locked --release --manifest-path native/Cargo.toml --lib --target aarch64-apple-ios-sim
cargo build --locked --release --manifest-path native/Cargo.toml --lib --target x86_64-apple-ios
```

The CLI and `libqlx_native.a` are in `native/target/<target>/release/`.
`x86_64-apple-ios` is the optional Intel Simulator; it is not an iOS device
artifact. Keep device and simulator artifacts separate. An eventual SwiftUI
`@main` application can import `include/qlx_profile.h` through a bridging header
or an XCFramework module. Xcode will own that app's UI, lifecycle, bundle,
entitlements, deployment target and signing. This package has no iOS executable
or app project; the CLI is for macOS (and development hosts), not iOS.

The C boundary takes one NUL-terminated UTF-8 mode document, returns a
NUL-terminated description, and requires `qlx_profile_free` to release it.
`NULL` indicates an input/internal error rather than a mode validation failure.
To exercise that boundary with the real static archive on Linux:

```sh
cargo build --locked --release --manifest-path native/Cargo.toml --lib
cc -Wall -Wextra -Werror -I native/include native/tests/ffi_smoke.c \
  native/target/release/libqlx_native.a -ldl -lpthread -lm \
  -o native/target/qlx-profile-ffi-smoke
native/target/qlx-profile-ffi-smoke
```

Linux verification cross-checked the macOS CLI for both targets and built all
three iOS Rust archives. That does not verify macOS executable linking, iOS
application linking/signing in Xcode, simulator/device runtime or real hardware.
