// Show wizard: kind / location / universe allocation / demo presets → POST /api/show/wizard.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';
import { wizardShow, wizardSpacesProblem, universesFromRange, emptyShow } from '../src/look/demos.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-wiz-'));
const ex = path.join(tmp, 'examples'), shows = path.join(tmp, 'shows');
fs.mkdirSync(ex);
const sample = JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
fs.writeFileSync(path.join(ex, 'studio.qlx.json'), JSON.stringify({
  ...sample, name: 'Demo: Studio', showKind: 'tv-studio',
  _about: 'Demo show: studio. Two spaces and a key light rig. More text.',
}));
const base = { shows, examples: ex, port: 0, host: '127.0.0.1', quiet: true, sacn: false, tsl: false, rosstalk: 0, closures: 0, osc: 0, log: false, updateCheck: false, setupPin: '1234' };

test('universe ranges: contiguous, capped, no overlap helper', () => {
  assert.deepEqual(Object.keys(universesFromRange(1, 3)), ['1', '2', '3']);
  assert.equal(universesFromRange(5, 4), null);
  assert.equal(universesFromRange(1, 100), null);
  assert.match(wizardSpacesProblem([{ name: 'A', from: 1, to: 2 }, { name: 'B', from: 2, to: 3 }]), /UNIVERSE 2/);
  assert.equal(wizardSpacesProblem([{ name: 'A', from: 1, to: 1 }, { name: 'B', from: 2, to: 4 }]), null);
});

test('wizardShow: empty skeleton owns universes per space', () => {
  const r = wizardShow({
    name: 'Plant', showKind: 'tv-studio',
    location: { venue: 'HQ', site: 'SF' },
    spaces: [{ name: 'Studio A', from: 1, to: 4 }, { name: 'Flash 1', from: 9, to: 11 }],
  });
  assert.equal(r.ok, true);
  assert.equal(r.doc.showKind, 'tv-studio');
  assert.equal(r.doc.location.venue, 'HQ');
  assert.deepEqual(Object.keys(r.doc.spaces['studio-a'].universes).map(Number), [1, 2, 3, 4]);
  assert.deepEqual(Object.keys(r.doc.spaces['flash-1'].universes).map(Number), [9, 10, 11]);
  assert.equal(Object.keys(r.doc.presets).length, 0);
  assert.equal(Object.keys(r.doc.effectsBus?.recipes || {}).length, 12);
  assert.equal(r.doc.effectsBus.recipes['studio-a__intensity-pulse']?.space, 'studio-a');
});

test('wizardShow: demo template keeps rebuilt presets and overlays meta', () => {
  const r = wizardShow({ name: 'Chapel', showKind: 'tv-studio', fromDemo: 'studio', location: { venue: 'Nave' }, dir: ex });
  assert.equal(r.ok, true);
  assert.equal(r.doc.name, 'Chapel');
  assert.equal(r.doc.showKind, 'tv-studio');
  assert.equal(r.doc.location.venue, 'Nave');
  assert.ok(Object.keys(r.doc.presets).length > 0, 'demo presets come along');
  assert.ok(Object.keys(r.doc.fixtures).length > 0);
});

test('emptyShow still makes a first-start placeholder', () => {
  const d = emptyShow({ firstStart: true });
  assert.equal(d._firstStart, true);
  assert.ok(Object.keys(d.spaces).length);
});

test('POST /api/show/wizard: single-universe empty show without PIN on first start', async () => {
  const s = await startLookServer(base);
  const url = `http://127.0.0.1:${s.port}`;
  const j = async (m, p, b) => (await fetch(url + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined })).json();
  try {
    assert.equal((await j('GET', '/api/look')).show.firstStart, true);
    const demos = await j('GET', '/api/demos');
    assert.ok(Array.isArray(demos.kinds) && demos.kinds.length);
    assert.ok(demos.items[0].spaceList?.length);
    const r = await j('POST', '/api/show/wizard', {
      name: 'USB Desk', showKind: 'remote', venue: 'Truck',
      spaces: [{ name: 'Kit', from: 1, to: 1 }],
    });
    assert.equal(r.ok, true, r.message);
    assert.equal(s.engine.doc.name, 'USB Desk');
    assert.equal(s.engine.doc.showKind, 'remote');
    assert.deepEqual(Object.keys(s.engine.doc.spaces.kit.universes), ['1']);
    assert.equal(s.engine.doc.location.venue, 'Truck');
  } finally { await s.close(); }
});

test('POST /api/show/wizard: multi-location ranges + demo path needs Setup after first show', async () => {
  const s = await startLookServer(base);
  const url = `http://127.0.0.1:${s.port}`;
  const j = async (m, p, b, key) => (await fetch(url + p, {
    method: m, headers: { 'content-type': 'application/json', ...(key ? { 'x-qlx-setup': key } : {}) },
    body: b ? JSON.stringify(b) : undefined,
  })).json();
  try {
    await j('POST', '/api/show/wizard', {
      name: 'Plant', showKind: 'tv-studio',
      spaces: [{ name: 'Studio A', from: 1, to: 4 }, { name: 'Studio B', from: 5, to: 8 }, { name: 'Flash 1', from: 9, to: 11 }],
    });
    assert.equal((await j('POST', '/api/show/wizard', { name: 'X', fromDemo: 'studio' })).message, 'SETUP LOCKED');
    const { key } = await j('POST', '/api/setup/unlock', { pin: '1234' });
    const d = await j('POST', '/api/show/wizard', { name: 'From Demo', showKind: 'tv-studio', site: 'SF', fromDemo: 'studio' }, key);
    assert.equal(d.ok, true, d.message);
    assert.equal(s.engine.doc.name, 'From Demo');
    assert.ok(Object.keys(s.engine.doc.presets).length > 0);
    assert.equal(s.engine.doc.location.site, 'SF');
  } finally { await s.close(); }
});

test('web: wizard controls and universe step live on SETUP > SHOW', () => {
  const setup = fs.readFileSync('public/look/setup.js', 'utf8');
  assert.match(setup, /\/api\/show\/wizard/);
  assert.match(setup, /SINGLE UNIVERSE/);
  assert.match(setup, /MULTI-LOCATION/);
  assert.match(setup, /WIZ_STEPS/);
  assert.match(setup, /demoId: 'studio'/);
});
