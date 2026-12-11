// Look → qlx-profile call path: resolve the CLI, inspect a selected mode, expose a read-only HTTP surface.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectShowMode, profileCatalog, resolveQlxProfileBin } from '../src/look/qlx-profile.js';
import { startLookServer } from '../src/look/server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILT = path.join(ROOT, 'native/target/release', process.platform === 'win32' ? 'qlx-profile.exe' : 'qlx-profile');
const hasBuilt = fs.existsSync(BUILT);

test('resolveQlxProfileBin prefers an explicit path, then QLX_PROFILE_BIN, then /usr/local/bin', () => {
  assert.equal(resolveQlxProfileBin({ bin: '/no/such/qlx-profile', env: {}, pathEnv: '' }), null);
  if (!hasBuilt) return;
  assert.equal(resolveQlxProfileBin({ bin: BUILT, env: {}, pathEnv: '' }), BUILT);
  assert.equal(resolveQlxProfileBin({ env: { QLX_PROFILE_BIN: BUILT }, pathEnv: '' }), BUILT);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-profile-path-'));
  const linked = path.join(dir, 'qlx-profile');
  fs.copyFileSync(BUILT, linked);
  fs.chmodSync(linked, 0o755);
  assert.equal(resolveQlxProfileBin({ env: {}, pathEnv: dir }), linked);
});

test('profileCatalog lists non-private profiles and modes from a show document', () => {
  const catalog = profileCatalog({
    profiles: {
      _meta: { modes: { x: {} } },
      dimmer: { name: 'Dimmer', modes: { '1ch': {}, _draft: {} } },
      rgb: { name: 'RGB', modes: { '3ch': {} } },
    },
  });
  assert.deepEqual(catalog.map(p => [p.id, p.modes]), [['dimmer', ['1ch']], ['rgb', ['3ch']]]);
});

test('inspectShowMode runs qlx-profile against a show mode without mutating the file', async (t) => {
  if (!hasBuilt) { t.skip('native/target/release/qlx-profile not built'); return; }
  const show = path.join(ROOT, 'examples/sample-show.qlx.json');
  const before = fs.readFileSync(show);
  const result = await inspectShowMode({
    showPath: show,
    profileId: 'dimmer',
    modeId: '1ch',
    bin: BUILT,
  });
  assert.equal(result.ok, true);
  assert.equal(result.available, true);
  assert.equal(result.bin, BUILT);
  assert.equal(result.exitCode, 0);
  assert.equal(result.report.footprint, 1);
  assert.equal(result.issues, 0);
  assert.deepEqual(fs.readFileSync(show), before);
});

test('inspectShowMode reports missing binary and unknown selection cleanly', async () => {
  const missing = await inspectShowMode({
    showPath: path.join(ROOT, 'examples/sample-show.qlx.json'),
    profileId: 'dimmer',
    modeId: '1ch',
    bin: '/no/such/qlx-profile',
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.available, false);
  assert.match(missing.message, /NOT INSTALLED/);

  if (!hasBuilt) return;
  const bad = await inspectShowMode({
    showPath: path.join(ROOT, 'examples/sample-show.qlx.json'),
    profileId: 'dimmer',
    modeId: 'nope',
    bin: BUILT,
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.available, true);
  assert.ok(bad.message);
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-profile-api-'));
const showFile = path.join(tmp, 'show.qlx.json');
fs.copyFileSync(path.join(ROOT, 'examples/sample-show.qlx.json'), showFile);
const server = await startLookServer({
  show: showFile,
  port: 0,
  host: '127.0.0.1',
  rosstalk: 0,
  closures: 0,
  osc: 0,
  sacn: false,
  tsl: false,
  quiet: true,
  log: false,
  setupPin: '1234',
  ...(hasBuilt ? { qlxProfile: BUILT } : {}),
});
const base = `http://127.0.0.1:${server.port}`;
test.after(() => server.close());

const get = async (p) => {
  const r = await fetch(base + p);
  return { status: r.status, body: await r.json() };
};

test('GET /api/native/profile lists modes and reports binary availability', async () => {
  const { status, body } = await get('/api/native/profile');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.readOnly, true);
  assert.ok(body.profiles.some(p => p.id === 'dimmer' && p.modes.includes('1ch')));
  assert.equal(body.available, hasBuilt);
  if (hasBuilt) assert.equal(body.bin, BUILT);
});

test('GET /api/native/profile/inspect returns the Rust report for a selected mode', async (t) => {
  if (!hasBuilt) { t.skip('native/target/release/qlx-profile not built'); return; }
  const before = fs.readFileSync(showFile);
  const { status, body } = await get('/api/native/profile/inspect?profile=dimmer&mode=1ch');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.report.footprint, 1);
  assert.equal(body.exitCode, 0);
  assert.deepEqual(fs.readFileSync(showFile), before);

  const missing = await get('/api/native/profile/inspect?profile=dimmer&mode=missing');
  assert.equal(missing.body.ok, false);
  assert.match(missing.body.message, /NO MODE/);
});

test('Diagnostics Profile tab is wired for the read-only inspector', async () => {
  const js = await (await fetch(`${base}/look/diagnostics.js`)).text();
  assert.match(js, /\['profile', 'Profile'\]/);
  assert.match(js, /\/api\/native\/profile\/inspect/);
  assert.match(js, /Read-only Rust report/);
  assert.doesNotMatch(js, /\/api\/show\/save|op:\s*'config'|POST\s*['"]\/api\//);
});
