#!/bin/sh
# Builds the command parser for the browser and copies it to public/lib/cli/qlx_cli.wasm (commit the result).
set -e
cd "$(dirname "$0")/.."
rustup target add wasm32-unknown-unknown
cargo build -p qlx-cli --target wasm32-unknown-unknown --release
cp target/wasm32-unknown-unknown/release/qlx_cli.wasm public/lib/cli/qlx_cli.wasm
