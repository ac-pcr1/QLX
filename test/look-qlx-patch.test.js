// Look → qlx-patch call path: resolve the CLI, review/apply, Setup-gated HTTP, Setup UI wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPatch, resolveQlxPatchBin, reviewPatch } from '../src/look/qlx-patch.js';
import { startLookServer } from '../src/look/server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILT = path.join(ROOT, 'native/target/release', process.platform === 'win32' ? 'qlx-patch.exe' : 'qlx-patch');
const hasBuilt = fs.existsSync(BUILT);

const tinyShow = () => ({
  qlx: 1,
  name: 'Patch table test',
  spaces: { stage: { name: 'Stage', universes: { 1: { priority: 100 } } } },
  profiles: {
    panel: {
      name: 'Panel',
      modes: {
        std: {
          footprint: 2,
          slots: [
            { param: 'intensity', ch: 1 },
            { param: 'cct', ch: 2, min: 2700, max: 6500 },
          ],
        },
      },
    },
  },
  fixtures: {
    10: {
      label: 'Key',
      profile: 'panel',
      mode: 'std',
      space: 'stage',
      universe: 1,
      address: 10,
      also: [{ universe: 1, address: 100 }],
    },
    20: {
      label: 'Fill',
      profile: 'panel',
      mode: 'std',
      space: 'stage',
      universe: 1,
      address: 12,
    },
  },
});

const widenMode = () => ({
  footprint: 3,
  slots: [
    { param: 'intensity', ch: 1 },
    { param: 'cct', ch: 2, min: 2700, max: 6500 },
    { param: 'tint', ch: 3 },
  ],
});

test('resolveQlxPatchBin prefers an explicit path, then QLX_PATCH_BIN, then /usr/local/bin', () => {
  assert.equal(resolveQlxPatchBin({ bin: '/no/such/qlx-patch', env: {}, pathEnv: '' }), null);
  if (!hasBuilt) return;
  assert.equal(resolveQlxPatchBin({ bin: BUILT, env: {}, pathEnv: '' }), BUILT);
  assert.equal(resolveQlxPatchBin({ env: { QLX_PATCH_BIN: BUILT }, pathEnv: '' }), BUILT);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-patch-path-'));
  const linked = path.join(dir, 'qlx-patch');
  fs.copyFileSync(BUILT, linked);
  fs.chmodSync(linked, 0o755);
  assert.equal(resolveQlxPatchBin({ env: {}, pathEnv: dir }), linked);
});

test('reviewPatch blocks overlap without mutating the show file', async (t) => {
  if (!hasBuilt) { t.skip('native/target/release/qlx-patch not built'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-patch-review-'));
  const showPath = path.join(dir, 'show.qlx.json');
  fs.writeFileSync(showPath, `${JSON.stringify(tinyShow(), null, 2)}\n`);
  const before = fs.readFileSync(showPath);
  const result = await reviewPatch({
    showPath,
    bin: BUILT,
    session: 'setup',
    request: {
      profile: 'panel',
      mode: 'std',
      draft_mode: widenMode(),
      moves: [],
    },
  });
  assert.equal(result.available, true);
  assert.equal(result.ok, false);
  assert.equal(result.token, null);
  assert.ok(result.problems.some(p => String(p.code).includes('overlap') || p.code === 'overlap'));
  assert.ok(result.affected.some(a => a.id === '10'));
  assert.deepEqual(fs.readFileSync(showPath), before);
});

test('reviewPatch then confirmed apply writes atomically and covers also', async (t) => {
  if (!hasBuilt) { t.skip('native/target/release/qlx-patch not built'); return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-patch-apply-'));
  const showPath = path.join(dir, 'show.qlx.json');
  fs.writeFileSync(showPath, `${JSON.stringify(tinyShow(), null, 2)}\n`);
  const request = {
    profile: 'panel',
    mode: 'std',
    draft_mode: widenMode(),
    moves: [
      { fixture: '10', index: 0, universe: 1, address: 40 },
      { fixture: '10', index: 1, universe: 1, address: 200 },
      { fixture: '20', index: 0, universe: 1, address: 50 },
    ],
  };
  const denied = await applyPatch({ showPath, token: 'nope', confirm: false, bin: BUILT });
  assert.equal(denied.ok, false);
  assert.match(denied.message, /CONFIRMATION/);

  const reviewed = await reviewPatch({ showPath, request, bin: BUILT, session: 'setup' });
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed.problems));
  assert.ok(reviewed.token);
  assert.ok(reviewed.grid?.cells?.length);

  const applied = await applyPatch({
    showPath, token: reviewed.token, confirm: true, bin: BUILT, session: 'setup',
  });
  assert.equal(applied.ok, true, JSON.stringify(applied.problems));
  const next = JSON.parse(fs.readFileSync(showPath, 'utf8'));
  assert.equal(next.profiles.panel.modes.std.footprint, 3);
  assert.equal(next.fixtures['10'].address, 40);
  assert.equal(next.fixtures['10'].also[0].address, 200);
  assert.equal(next.fixtures['20'].address, 50);
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-patch-api-'));
const showFile = path.join(tmp, 'show.qlx.json');
fs.writeFileSync(showFile, `${JSON.stringify(tinyShow(), null, 2)}\n`);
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
  ...(hasBuilt ? { qlxPatch: BUILT } : {}),
});
const base = `http://127.0.0.1:${server.port}`;
test.after(() => server.close());

const call = async (method, p, body, setupKey) => {
  const r = await fetch(base + p, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(setupKey ? { 'x-qlx-setup': setupKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json() };
};

test('native patch HTTP requires Setup PIN and wires review/confirm/apply', async (t) => {
  const locked = await call('GET', '/api/native/patch');
  assert.equal(locked.status, 403);
  assert.equal(locked.body.setup, false);

  const unlock = await call('POST', '/api/setup/unlock', { pin: '1234' });
  assert.equal(unlock.body.ok, true);
  const key = unlock.body.key;

  const meta = await call('GET', '/api/native/patch', null, key);
  assert.equal(meta.status, 200);
  assert.equal(meta.body.ok, true);
  assert.equal(meta.body.confirmRequired, true);
  assert.equal(meta.body.available, hasBuilt);
  assert.ok(meta.body.profiles.some(p => p.id === 'panel'));

  if (!hasBuilt) { t.skip('native/target/release/qlx-patch not built'); return; }

  const blocked = await call('POST', '/api/native/patch/review', {
    profile: 'panel',
    mode: 'std',
    draft_mode: widenMode(),
    moves: [],
  }, key);
  assert.equal(blocked.body.ok, false);
  assert.ok(blocked.body.affected?.length);
  assert.ok(blocked.body.problems?.some(p => String(p.code).includes('overlap') || p.code === 'overlap'));

  const reviewed = await call('POST', '/api/native/patch/review', {
    profile: 'panel',
    mode: 'std',
    draft_mode: widenMode(),
    moves: [
      { fixture: '10', index: 0, universe: 1, address: 40 },
      { fixture: '10', index: 1, universe: 1, address: 200 },
      { fixture: '20', index: 0, universe: 1, address: 50 },
    ],
  }, key);
  assert.equal(reviewed.body.ok, true, JSON.stringify(reviewed.body.problems));
  assert.ok(reviewed.body.token);
  assert.ok(reviewed.body.grid?.cells?.length);

  const noConfirm = await call('POST', '/api/native/patch/apply', {
    token: reviewed.body.token,
  }, key);
  assert.equal(noConfirm.body.ok, false);
  assert.match(noConfirm.body.message, /CONFIRMATION/);

  // Token may be consumed by the failed confirmation attempt in the CLI path only when apply ran;
  // HTTP refuses before spawn when confirm is missing, so the same token still works.
  const applied = await call('POST', '/api/native/patch/apply', {
    token: reviewed.body.token,
    confirm: true,
  }, key);
  assert.equal(applied.body.ok, true, JSON.stringify(applied.body));
  const show = await call('GET', '/api/show');
  assert.equal(show.body.profiles.panel.modes.std.footprint, 3);
  assert.equal(show.body.fixtures['10'].address, 40);
  assert.equal(show.body.fixtures['10'].also[0].address, 200);
});

test('Setup Patch page wires Design Book impact table to native review/apply', async () => {
  const js = await (await fetch(`${base}/look/setup.js`)).text();
  assert.match(js, /NATIVE PATCH REVIEW/);
  assert.match(js, /\/api\/native\/patch\/review/);
  assert.match(js, /\/api\/native\/patch\/apply/);
  assert.match(js, /patch-impact-list/);
  assert.match(js, /CONFIRM APPLY/);
  assert.match(js, /Affected fixture review/);
  const css = await (await fetch(`${base}/look/look.css`)).text();
  assert.match(css, /\.patch-impact-row/);
  assert.match(css, /\.patch-excerpt-grid/);
});

test('Setup Patch address map and channel tiles use Design Book soft cell chrome', async () => {
  const js = await (await fetch(`${base}/look/setup.js`)).text();
  const css = await (await fetch(`${base}/look/look.css`)).text();
  assert.match(js, /class: 'pgrid patch-map'/);
  assert.match(js, /class: 'address'/);
  assert.match(js, /'data-kind': kind/);
  assert.match(js, /'aria-pressed': String\(a === pinAddr\)/);
  assert.match(js, /padStart\(3, '0'\)/);
  assert.doesNotMatch(js, /box-shadow:inset 0 0 0 1px #fff|div\.pin|--bl/);
  assert.match(css, /--cell-line:#252f39/);
  assert.match(css, /\.pgrid,\.patch-map\{[^}]*gap:2px/);
  assert.match(css, /\.pgrid \.address\[aria-pressed=true\]/);
  assert.doesNotMatch(css, /\.pgrid div\.pin\{box-shadow:inset 0 0 0 1px #fff\}/);
  assert.doesNotMatch(css, /\.pgrid div\.fx::after/);
  assert.match(css, /\.chgrid \.ch\{[^}]*border:1px solid var\(--cell-line\)/);
  assert.match(css, /\.lib-channel-tile\{[^}]*border:1px solid var\(--cell-line\)/);
});
