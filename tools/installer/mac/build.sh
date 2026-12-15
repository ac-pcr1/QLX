#!/usr/bin/env bash
# Build the Mac app and a .dmg: QLX.app (Tauri shell) with the engine (studio-lx, as qlx-engine) and the sample show
# inside Contents/MacOS, ad-hoc signed, plus a .dmg holding QLX.app, an Applications link and install-cli.command.
# Builds for the Mac it runs on (arm64 on Apple silicon, x64 on Intel). Run from anywhere:
#   tools/installer/mac/build.sh            # builds everything
#   tools/installer/mac/build.sh --skip-build
# Needs Rust, Node 20+ and Xcode command line tools. Output: dist/QLX-<version>-mac-<arch>.dmg and .app.zip
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
HERE="$ROOT/tools/installer/mac"
DIST="$ROOT/dist"
APP="$ROOT/desktop/src-tauri/target/release/bundle/macos/QLX.app"
VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' "$ROOT/crates/studio-lx/Cargo.toml" | head -1)"
SHELL_VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' "$ROOT/desktop/src-tauri/Cargo.toml" | head -1)"
[[ "$VERSION" == "$SHELL_VERSION" ]] || { echo "desktop shell is $SHELL_VERSION but the engine is $VERSION: make them equal." >&2; exit 1; }
case "$(uname -m)" in arm64) ARCH=arm64 ;; *) ARCH=x64 ;; esac

if [[ "${1:-}" != "--skip-build" ]]; then
  (cd "$ROOT" && cargo build --release --locked -p studio-lx --bin studio-lx)
  (cd "$ROOT/desktop" && npm ci && npm run tauri -- build --bundles app)
fi
[[ -d "$APP" ]] || { echo "No $APP: the Tauri build did not produce it." >&2; exit 1; }

# The shell finds the engine and the sample show next to its own binary.
cp "$ROOT/target/release/studio-lx" "$APP/Contents/MacOS/qlx-engine"
chmod +x "$APP/Contents/MacOS/qlx-engine"
cp "$ROOT/test/fixtures/sample-show.qlx.json" "$APP/Contents/MacOS/sample-show.qlx.json"
# Adding files changed the bundle, so sign it again (ad-hoc: no Apple developer identity; see README).
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"

mkdir -p "$DIST"
STAGE="$(mktemp -d)"
cp -R "$APP" "$STAGE/QLX.app"
ln -s /Applications "$STAGE/Applications"
cp "$HERE/install-cli.command" "$STAGE/Install qlx command.command"
chmod +x "$STAGE/Install qlx command.command"
DMG="$DIST/QLX-$VERSION-mac-$ARCH.dmg"
rm -f "$DMG"
hdiutil create -volname "QLX $VERSION" -srcfolder "$STAGE" -ov -format UDZO "$DMG"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$DIST/QLX-$VERSION-mac-$ARCH.app.zip"
rm -rf "$STAGE"
ls -la "$DIST"
