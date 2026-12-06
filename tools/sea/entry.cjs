// QLX single-file build: the program inside qlx.exe (Windows) and qlx (Mac, Linux). Built by tools/sea/build.mjs
// with Node's single executable applications (https://nodejs.org/api/single-executable-applications.html).
//
// The executable carries the app's files (src, public, examples, config, stations, package.json) as one asset. On
// start it unpacks them once per version into the app folder below, then runs the look server from there, exactly as
// `node src/look/server.js` would. Shows are kept apart from the app, so a new version finds them:
//   app:   Windows %LOCALAPPDATA%\QLX\app-<version>-<commit>, Mac ~/Library/Application Support/QLX/..., Linux ~/.local/share/qlx/...
//   shows: ~/QLX/shows (or --shows=<folder>, or QLX_SHOWS)
// Every look-server option works (--show, --port, --unicast, ...). --no-open leaves the browser closed.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const sea = require('node:sea');

const build = JSON.parse(sea.getAsset('build.json', 'utf8'));
const home = os.homedir();
const dataHome = process.platform === 'win32' ? (process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'))
  : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support') : (process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'));
const appDir = path.join(dataHome, process.platform === 'linux' ? 'qlx' : 'QLX', `app-${build.version}-${build.commit || 'local'}`);

// Unpack once. A folder without .complete (an interrupted unpack) is unpacked again.
function unpack() {
  const done = path.join(appDir, '.complete');
  if (fs.existsSync(done)) return;
  const files = JSON.parse(sea.getAsset('app.json', 'utf8'));
  for (const [rel, b64] of Object.entries(files)) {
    if (rel.includes('..') || path.isAbsolute(rel)) continue;
    const file = path.join(appDir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(b64, 'base64'));
  }
  fs.writeFileSync(done, `${build.version} ${build.commit || ''} ${new Date().toISOString()}\n`);
}

const argv = process.argv.slice(2);
const has = k => argv.some(a => a === `--${k}` || a.startsWith(`--${k}=`));
process.env.QLX_COMMIT ||= build.commit || '';
process.env.QLX_BUILD_DATE ||= build.date || '';
process.env.QLX_SINGLE_FILE = '1';
if (!has('shows') && !process.env.QLX_SHOWS) process.env.QLX_SHOWS = path.join(home, 'QLX', 'shows');

try { unpack(); } catch (e) { console.error(`QLX could not unpack to ${appDir}: ${e.message}`); process.exit(2); }

import(pathToFileURL(path.join(appDir, 'src', 'look', 'server.js')).href).then(async m => {
  const s = await m.main(argv);
  if (!s || has('no-open')) return;
  // Open the panel in the default browser.
  const url = `http://localhost:${s.port}/`;
  if (process.platform === 'win32') execFile('cmd', ['/c', 'start', '', url], () => {});
  else execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], () => {});
}).catch(e => { console.error(e.stack || e.message); process.exit(2); });
