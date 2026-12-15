# Releasing Q-LX

One tag makes every download: Windows Setup.exe, Mac .dmg, Linux/Windows engine binaries, the Docker image and
`SHA256SUMS.txt`. Workflow: `.github/workflows/release.yml`.

## What a release contains

| File | For |
| --- | --- |
| `QLX-<ver>-windows-x64-setup.exe` | Desktop app (Inno Setup). Signed if the certificate secrets are set |
| `QLX-<ver>-mac-arm64.dmg`, `-mac-x64.dmg`, `.app.zip` | Mac app. Ad-hoc signed, not notarized |
| `studio-lx-windows-x64.zip`, `studio-lx-linux-x64.tar.gz`, `studio-lx-mac-arm64.tar.gz` | Engine only: Windows service, Linux systemd (`deploy/`) |
| `ghcr.io/ac-pcr1/qlx:<ver>` and `:latest` | Docker image (amd64) |
| `QLX-<ver>-docker-amd64.tar.gz` | The same image for `docker load`, sites without a registry |
| `SHA256SUMS.txt` | Checksums of every file above |

## Cutting a release

1. Pick the version `X.Y.Z`. Set it in three places, all equal (CI `versions` fails otherwise):
   `crates/studio-lx/Cargo.toml`, `desktop/src-tauri/Cargo.toml`, `desktop/src-tauri/tauri.conf.json`.
   Run `cargo build` once so `Cargo.lock` follows. Commit and push to main; wait for CI green.
2. Tag and push: `git tag vX.Y.Z && git push origin vX.Y.Z`.
   The workflow refuses a tag that differs from the Cargo version.
   A tag with a dash (`v0.7.0-rc.1`) is a pre-release: marked as such on GitHub, no `:latest` Docker tag.
3. Watch Actions > Release (about 25 min; the Mac jobs are the slowest). It runs the tests on Linux, Mac and Windows, builds
   everything, smoke-tests the Docker image and the Windows installer, then creates the GitHub release and uploads the files.
4. Open the release page, check that all the files and `SHA256SUMS.txt` are there, add notes, and untick pre-release if it was
   made as one by mistake.

**Dry run, nothing published:** Actions > Release > Run workflow, leave "Existing release tag" empty. It builds everything
and keeps the files as workflow artifacts (90 days). Tick `test_signing` to try the signing step with a throwaway
self-signed certificate. **Add files to an existing release:** give its tag in "Existing release tag".

If one job fails (a flaky pair test, a runner problem), "Re-run failed jobs" is safe. Nothing is uploaded until all jobs pass.

## Windows code signing (optional)

Without a certificate the Setup.exe is unsigned and Windows SmartScreen shows "Unknown publisher" the first time.
Nothing breaks. To sign, AC provides:

1. A code signing certificate as a `.pfx` file with its password. Sources: DigiCert, Sectigo, SSL.com etc. (an OV certificate
   still shows a SmartScreen warning until the file builds reputation; an EV certificate does not).
   Note: since 2023 the CA/B rules require the private key of new certificates on hardware (a USB token or a cloud HSM), so
   many CAs cannot give a plain `.pfx`. If yours cannot, use their cloud signing service (Azure Trusted Signing, SSL.com eSigner,
   DigiCert KeyLocker) and tell me which: the step changes from `signtool /f` to that service's action. The rest stays.
2. GitHub > ac-pcr1/qlx > Settings > Secrets and variables > Actions > New repository secret:
   - `WINDOWS_CERT_PFX_BASE64`: the .pfx, base64. On Windows: `[Convert]::ToBase64String([IO.File]::ReadAllBytes('cert.pfx')) | Set-Clipboard`
   - `WINDOWS_CERT_PASSWORD`: its password.

That is all. `tools/installer/windows/build.ps1` signs `QLX.exe`, `studio-lx.exe` and the Setup.exe (SHA-256, timestamped by
DigiCert; override with `QLX_SIGN_TIMESTAMP`). It fails the build if a real certificate gives a signature that does not verify.
Local builds sign too if `QLX_SIGN_PFX` and `QLX_SIGN_PASSWORD` are set in the environment.
Not signed: the uninstaller (`unins000.exe`) and the Windows service copy installed by `deploy/windows/install-service.ps1`
(it copies the engine from the release zip, which is not signed; sign it separately if a policy requires it).

The Mac app is ad-hoc signed. Notarizing needs an Apple Developer ID (99 USD a year): not set up. First open: right-click > Open.

## Updating an installed copy

Decision: **no auto-updater.** This is an automation playback appliance. An updater that restarts the engine during a show
would drop the lights, so updates are operator-initiated, one copy at a time:

- SETTINGS (QLX, top left) > ABOUT > UPDATES > CHECK NOW. The panel asks `api.github.com` from the operator's browser for the
  latest release and says UPDATE AVAILABLE with a link to the release page and, on Windows and Mac, the installer.
  It never downloads or installs anything by itself, and while a space is on air it replaces the links with
  "ON AIR: UPDATE AFTER THE SHOW, BACKUP COPY FIRST". A site with no internet from that browser shows "CANNOT REACH GITHUB":
  download the installer on another PC and carry it over; compare `SHA256SUMS.txt`.
- A pair: update the copy that is not leading, check it, HAND OVER, then update the other (`deploy/RUNBOOK.md`, planned work).
- The Setup.exe upgrades over an existing install (same AppId); show data lives outside the install folder.

Why not Tauri's updater: it needs its own signing key and an update manifest to host, replaces the app on its own schedule,
and covers only the desktop shell, not the service or Docker installs. The simple check covers all of them.
