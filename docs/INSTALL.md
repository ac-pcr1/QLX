# Installing QLX

The engine (look server) runs on one computer, the engine box. Every panel, tablet and kiosk is a web page from it:
`http://<box>:8080/`. Nothing is installed on a tablet except, once, the box's certificate (below), so the panel
opens over HTTPS and installs as an app.

## The engine box

### Windows: Setup installer (preferred)
Each release may include `QLX-<version>-windows-x64-setup.exe` (Inno Setup). Run it to:

- Accept the license
- Choose the install folder (default `%LOCALAPPDATA%\Programs\QLX`)
- Install `QLX.exe` (native desktop shell) and `qlx-engine.exe` (look server)
- Get a Start Menu shortcut (optional Desktop shortcut; optional start at sign-in)
- Launch QLX when setup finishes — the shell starts the engine and opens the panel in a native window (WebView2)

Node.js is built into the engine; the installer does not add a separate Node runtime. Windows Firewall may ask on first
start — allow **Private networks** if tablets on the LAN need the panel. Shows stay in `%USERPROFILE%\QLX\shows`.

**Upgrading:** Run the new Setup.exe. It reuses the previous install folder (same AppId), replaces `QLX.exe` /
`qlx-engine.exe` under Programs\QLX, and cleans leftover prior Setup binaries when it can. Shows, TLS certificates, and
other files under `%USERPROFILE%\QLX` are never removed. If an older copy under Program Files needs elevation, uninstall
it from Settings > Apps or re-run Setup as administrator.

Build the Setup.exe yourself after a SEA build (and optionally a desktop shell build):

```bat
node tools/sea/build.mjs
cd desktop && npm ci && npm run tauri build -- --no-bundle
node tools/installer/windows/build.mjs
```

Needs Inno Setup 6. If no shell binary is present, Setup falls back to installing the SEA as `QLX.exe` alone.

### Mac: native app window
The desktop shell under `desktop/` uses **Tauri 2** with **WKWebView** (system webview — not Electron). On Mac it
builds as a `.app` / DMG that starts `qlx-engine` beside the app and shows the panel in a native window. Portable SEA
zips still open the panel in the browser when you want a no-install engine box.

### Windows and Mac: one file (portable)
Each release (tag `vX.Y.Z`) also has one zip per platform on the repository's Releases page:

| Platform | File |
| --- | --- |
| Windows 10/11, 64-bit | `qlx-<version>-windows-x64.zip` |
| Windows 10/11, 64-bit Setup (shell + engine) | `QLX-<version>-windows-x64-setup.exe` |
| Mac, Apple silicon (M1 and later) | `qlx-<version>-mac-arm64.zip` |
| Mac, Intel | `qlx-<version>-mac-x64.zip` |
| Linux, 64-bit | `qlx-<version>-linux-x64.zip` |

Unzip and run the one file inside (or use the Windows Setup.exe above). Node.js is built in; nothing else to install.
The portable SEA opens the panel in the browser (`--no-open` leaves the browser closed) and keeps running until it's
closed or Ctrl+C. For a windowed app on Windows, prefer the Setup installer.

The builds aren't code-signed yet, so the first start needs one extra step:
- **Windows:** SmartScreen shows "Windows protected your PC". Choose **More info > Run anyway**. When Windows Firewall
  asks, allow **Private networks** (tablets reach the box on 8080 and 8443; sACN, RossTalk, closures and OSC use the
  ports on ABOUT).
- **Mac:** double-clicking says it can't be checked for malicious software. Open **System Settings > Privacy & Security**,
  scroll to the message about `qlx-…` and choose **Open Anyway**. Or, in Terminal: `xattr -d com.apple.quarantine qlx-<version>-mac-arm64`.
  Allow incoming connections when macOS asks.

Where things live (the same for every version, so an upgrade keeps them):

| What | Windows | Mac / Linux |
| --- | --- | --- |
| Shows | `%USERPROFILE%\QLX\shows` | `~/QLX/shows` |
| HTTPS certificates | `%USERPROFILE%\QLX\tls` | `~/QLX/tls` |
| Unpacked app (safe to delete) | `%LOCALAPPDATA%\QLX` | `~/Library/Application Support/QLX` (Mac), `~/.local/share/qlx` (Linux) |

Every look-server option works on the file, e.g. `qlx-0.5.0-win-x64.exe --show=C:\Shows\kgo.qlx.json --port=8091`.
`--version` prints the version. To update: quit QLX, unzip the new release, start it.

### From a git checkout (development, Docker)
`node src/look/server.js --station=kgo` (Node 22). See README.md. To update: `git pull`, restart.

## HTTPS and installing the panel on tablets

Plain HTTP (`http://<box>:8080/`) always works. HTTPS is on beside it (`https://<box>:8443/`) and is what lets a
tablet install the panel as an app: full screen, its own icon, and it reopens while the engine restarts.

The box makes its own small certificate authority (CA) the first time it starts. Each tablet trusts that CA once.
After that the box can change its address or renew its certificate (automatic, yearly) with nothing to do on the tablets.
The CA can only vouch for local addresses (private IP ranges, `localhost`, `*.local` and the box's own name), so a
tablet that trusts it doesn't trust it for any public site.

ABOUT > HTTPS AND APP shows the HTTPS address, the CA's SHA-256 fingerprint and a **CA CERTIFICATE** download.

### iPad (and iPhone)
1. In Safari, open `http://<box>:8080/qlx-ca.crt`. Choose **Allow** to download the profile.
2. **Settings > Profile Downloaded** (or **Settings > General > VPN & Device Management**): tap **QLX local CA**, **Install**, enter the passcode, **Install**.
3. **Settings > General > About > Certificate Trust Settings**: turn on **QLX local CA**. (Without this step Safari still warns.)
4. In Safari, open `https://<box>:8443/`. No warning should show.
5. **Share > Add to Home Screen**. The QLX icon opens the panel full screen.

For a kiosk: open its link from SETUP > KIOSKS with `https://…:8443` in place of `http://…:8080`, then **Share > Add to Home Screen**.

### Android
1. In Chrome, open `http://<box>:8080/qlx-ca.crt`. It downloads `qlx-ca.crt`.
2. **Settings > Security & privacy > More security settings > Encryption & credentials > Install a certificate > CA certificate**,
   **Install anyway**, pick `qlx-ca.crt` from Downloads. (Names differ by maker: search Settings for "CA certificate".)
3. In Chrome, open `https://<box>:8443/`. No warning should show.
4. **⋮ > Install app** (or **Add to Home screen**), or **ABOUT > INSTALL APP** in the panel.

### Checking it's the right certificate
The fingerprint on ABOUT (on the box itself) must match the one the tablet shows for the profile
(iPad: tap the profile > More Details; Android: Settings > Encryption & credentials > Trusted credentials > User).

### When the box changes
- **New IP address, renewal:** automatic. Restart QLX if the address changed while it ran.
- **Renamed box, or a public address:** ABOUT shows **NOT COVERED**. Quit QLX, delete the `tls` folder above, start
  QLX and trust the new CA on each tablet (and remove the old one: iPad **Settings > General > VPN & Device Management**;
  Android **Trusted credentials > User**).
- **Moved to another box:** copy the `tls` folder with the shows, or trust the new box's CA.

### Your own certificate
`--cert=engine.crt --key=engine.key` uses a certificate from elsewhere (mkcert, the station's IT) in place of the box's
own CA. `--https-port=8443` moves HTTPS, `--no-https` turns it off, `--tls-dir=…` keeps the certificates elsewhere.

The CA's private key (`tls/qlx-ca.key`) never leaves the box and isn't served. Keep the `tls` folder off shared drives.
