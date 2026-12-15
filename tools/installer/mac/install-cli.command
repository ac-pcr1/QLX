#!/usr/bin/env bash
# Adds a `qlx` command: a link to the app's binary, so `qlx --server=10.0.0.140:8080`, `qlx --server=local` and
# `qlx --choose-server` work from any Terminal. Double-click this file (from the .dmg) or run it. Needs QLX.app in
# /Applications (or ~/Applications). Remove it with:  sudo rm /usr/local/bin/qlx
set -euo pipefail
for app in /Applications/QLX.app "$HOME/Applications/QLX.app"; do
  [[ -x "$app/Contents/MacOS/QLX" ]] && { BIN="$app/Contents/MacOS/QLX"; break; }
done
[[ -n "${BIN:-}" ]] || { echo "QLX.app is not in /Applications. Drag it there first, then run this again."; exit 1; }
DIR=/usr/local/bin
mkdir -p "$DIR" 2>/dev/null || sudo mkdir -p "$DIR"
if ln -sf "$BIN" "$DIR/qlx" 2>/dev/null; then :; else sudo ln -sf "$BIN" "$DIR/qlx"; fi
echo "Linked $DIR/qlx -> $BIN"
echo "Open a new Terminal window and try:  qlx --choose-server"
