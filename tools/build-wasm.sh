#!/bin/sh
# Builds the command parser for the browser and copies it to public/lib/cli/qlx_cli.wasm (commit the result).
#   tools/build-wasm.sh          rebuild and copy
#   (CI builds with the toolchain pinned in .github/workflows/ci.yml; another rustc may give other bytes.)
#   tools/build-wasm.sh --check  rebuild and fail if the committed file differs (CI runs this)
set -e
cd "$(dirname "$0")/.."
rustup target add wasm32-unknown-unknown >/dev/null 2>&1 || true
# Paths are baked into panic messages; remap them so the bytes do not depend on who builds or where.
export RUSTFLAGS="--remap-path-prefix=$PWD=/qlx --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
cargo build -p qlx-cli --target wasm32-unknown-unknown --profile wasm --locked
built=target/wasm32-unknown-unknown/wasm/qlx_cli.wasm
if [ "$1" = "--check" ]; then
  cmp -s "$built" public/lib/cli/qlx_cli.wasm || { echo "public/lib/cli/qlx_cli.wasm is stale: run tools/build-wasm.sh and commit it"; exit 1; }
  echo "qlx_cli.wasm is current"
else
  cp "$built" public/lib/cli/qlx_cli.wasm
  ls -l public/lib/cli/qlx_cli.wasm
fi
