# Versions, releases and updates

## Numbering
- One version for the whole project: `package.json` `version`. `rust/Cargo.toml` carries the same number (a test checks).
- Before 1.0: `0.<milestone>.<patch>`. 0.4.0 is milestone 4. A fix to a released milestone bumps the patch (0.4.1).
- 1.0.0 is the first on-air use. After that, normal semver: major for show-file or protocol changes that break, minor for features, patch for fixes.
- The show file has its own format number (`SHOW_VERSION` in src/look/show.js), independent of the app version.

## Cutting a release
1. On a branch: `node tools/release.js 0.5.0`. It sets the version in package.json, rust/Cargo.toml and rust/Cargo.lock and adds a heading to CHANGELOG.md. Fill in the notes, commit, open a PR into dev.
2. After it merges: tag the merge commit on dev and push the tag:
   ```
   git checkout dev && git pull
   git tag -a v0.5.0 -m "QLX 0.5.0"
   git push origin v0.5.0
   ```

## Update check
- The look server checks `origin` for release tags 60 s after it starts and then once a day: `git ls-remote --tags origin v*`. It also says when the branch it runs on has newer commits on origin.
- It only reads. Nothing is downloaded or installed. To update: `git pull`, then restart the server.
- ABOUT shows the result, with CHECK NOW. A dot on ABOUT means a newer release or newer commits.
- `--no-update-check` turns it off. Credentials are never prompted for; a private remote without saved credentials shows CHECK FAILED.
- Docker images have no git checkout, so ABOUT shows NOT A GIT CHECKOUT there. Pass the commit at build time to show it on ABOUT:
  `docker build --build-arg QLX_COMMIT=$(git rev-parse --short HEAD) --build-arg QLX_BUILD_DATE=$(date -u +%FT%TZ) .`
