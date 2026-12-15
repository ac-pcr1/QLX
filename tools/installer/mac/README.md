# QLX Mac app

`build.sh` makes `QLX.app` (the Tauri shell, with the engine `qlx-engine` and `sample-show.qlx.json` inside
`Contents/MacOS`) and `QLX-<version>-mac-<arch>.dmg` (the app, an Applications link, and "Install qlx command").
It builds for the Mac it runs on: arm64 on Apple silicon, x64 on Intel. CI builds both (macos-15, macos-15-intel).

```sh
tools/installer/mac/build.sh
```

Needs Rust, Node 20+ and the Xcode command line tools (`xcode-select --install`).

## Install

1. Open the .dmg, drag QLX to Applications.
2. The app is **not notarized** (ad-hoc signed only), so Gatekeeper blocks the first launch of a downloaded copy:
   right-click QLX > Open, or run `xattr -dr com.apple.quarantine /Applications/QLX.app`.
3. Optional `qlx` command (the Mac's PATH option): double-click "Install qlx command" in the .dmg, or run
   `tools/installer/mac/install-cli.command`. It links `/usr/local/bin/qlx` to the app's binary, so
   `qlx --server=10.0.0.140:8080`, `qlx --server=local` and `qlx --choose-server` work in any Terminal. The link points
   into the app, so updating the app (replace it in Applications) updates the command. Remove with
   `sudo rm /usr/local/bin/qlx`.

Show, state, remembered server and window position live in `~/Library/Application Support/io.wds.qlx.desktop` and are
never touched by an update or by deleting the app.

## Not done

Notarization and a Developer ID signature (needs an Apple developer account), a universal (arm64 + x64) binary, and an
auto-start login item. The Mac build has not been run on a Mac by Claude: see the checks in the thread that added it.
