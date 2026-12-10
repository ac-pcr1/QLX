# QLX native fixture-mode core

This package ports the fixture-mode inspection contract from the committed
QLX Look engine. It does not replace the existing Node app or `rust/` station
controller. It does not allocate addresses, write an active show or send
lighting data.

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

`qlx_native::profile::describe_mode` accepts native `slots` or legacy Eos
`params`/`ranges`. It returns an ordered physical footprint and mappings with
one-based offsets; a mapping's `index` is the zero-based source row. Fine and
fixed bytes and reserved positions occupy physical slots but are not separate
controls. Capabilities are normalized logical attributes with physical ranges,
units where known, and home values where available; they do not imply any
runtime write permissions. A malformed row is not a capability: treat any
diagnostic as requiring inspection before using its mapping. Keep original
JSON for authoring; the report is not a replacement show/profile schema.

## Inactive profile catalog

The Rust-only `profile_catalog::ProfileCatalog` takes a show path to locate
`<show-base>.profile-drafts.json`; it takes active profiles by shared reference.
List returns those active definitions, separately saved drafts and the JS-compatible
base tokens. Save requires the listed `base` token (or `null` for a new ID) and
the latest saved revision as `expected` (or `null` before a first save). A save
validates with the Phase 1 handler and atomically replaces only the sidecar.
Use one writer service per show; in-process Rust saves are serialized, but
concurrent independent JS and Rust writers are not supported.

`profile::editable_slots` adds native overrides to an Eos mode on first edit,
leaving its original tuples, ranges and unknown metadata in place. There is
no UI, C ABI addition, active-profile apply, or server wiring in this milestone.

The cross-language test runs the original JS modules from a clean checkout at
`7a7ceb6ad6d6cc86b31f8c372a75c76d01f0e245` without copying those unpublished
app files into this branch:

```sh
QLX_JS_PHASE_TWO=/path/to/exact-js-reference \
  cargo test --locked --manifest-path native/Cargo.toml -- --include-ignored --nocapture
```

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
