// Fixtures that carry levels ({ live: true } in the show summary): above the show's preheat floor somewhere. STAGE's
// FROM VIEWER places only those dimmers, at their circuit boxes from the viewer pack.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { liveFixtures, showFloor } from '../src/look/live.js';
import { startLookServer } from '../src/look/server.js';
import { dimmersAt, rigFromKgo3d } from '../tools/kgo3d-viewer-pack.js';

const newsStudio = () => JSON.parse(fs.readFileSync('examples/news-studio.qlx.json', 'utf8'));

test('the floor is the most common level above 0; ties go to the lower level', () => {
  assert.equal(showFloor([20, 20, 0, 0, 0, 100, null]), 20);
  assert.equal(showFloor([30, 50]), 30);
  assert.equal(showFloor([0, null]), 0);
});

test('TV Studio: of 513 dimmers at a 20% preheat, the 11 that go above it are live', () => {
  const d = newsStudio();
  const live = liveFixtures(d);
  const dimmers = [...live].filter(id => d.profiles[d.fixtures[id]?.profile]?.name === 'Dimmer').sort((a, b) => a - b);
  assert.deepEqual(dimmers, ['104', '105', '106', '107', '108', '121', '122', '139', '248', '443', '448']);
});

test('a preset counts as its level for that fixture; one that cannot be resolved counts as live', () => {
  const doc = {
    presets: { p: { values: { a: { intensity: 45 }, b: { intensity: 10 } } } },
    looks: { l: { set: { a: { intensity: { preset: 'p' } }, b: { intensity: { preset: 'p' } }, c: { intensity: { preset: 'gone' } }, x: { intensity: 20 }, y: { intensity: 20 } } } },
    overlays: { o: { set: { z: { intensity: 0 } } } },
    spaces: { s: { home: { h: { intensity: 35 } } } },
  };
  assert.deepEqual([...liveFixtures(doc)].sort(), ['a', 'c', 'h']);
});

test('/api/look marks live fixtures', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-live-'));
  const show = path.join(dir, 'show.qlx.json');
  fs.copyFileSync('examples/news-studio.qlx.json', show);
  const s = await startLookServer({ show, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  t.after(() => s.close());
  const { show: summary } = await (await fetch(`http://127.0.0.1:${s.port}/api/look`)).json();
  assert.equal(summary.fixtures['443'].live, true, 'the traffic practicals carry levels');
  assert.equal(summary.fixtures['200']?.live, undefined, 'a preheat-only dimmer is not live');
});

test('viewer pack: dimmers at their circuit boxes, keyed by DMX address, unplaced circuits left out', () => {
  const grid = { circuits: [
    { n: 2, x: 183.52, y: 83.12, pos: 'wall-leader', wall: 'S' },
    { n: 21, x: 190.42, y: 86.75, pos: 'sheet', pipe: '3' },
    { n: 99, pos: 'unplaced' },
  ] };
  const cd80 = { universe: 1, dimmers: [{ dimmer: 1, circuit: 2 }, { dimmer: 15, circuit: 21 }, { dimmer: 248, circuit: 99 }] };
  const at = dimmersAt({ grid, cd80, CX: 155.24, CY: 139.2 });
  assert.deepEqual(Object.keys(at), ['1', '15']);
  assert.deepEqual(at[1], { pos: [28.28, 13.9, 56.08], circuit: 2, wall: 'S' });
  assert.equal(at[15].pipe, '3');
  const labels = { labels: [{ name: 'Studio 1', x: 200, px: 44.76, y: 100, pz: 39.2 }] };
  const fixtures = { fixtures: [{ n: 104, x: 206.45, y: 114.13, type: 'Cineo_Quantum_Studio_RGBK+-G', aim: 0 }] };
  const { rig } = rigFromKgo3d({ labels, fixtures, grid, cd80 });
  assert.equal(rig.dimmers.universe, 1);
  assert.deepEqual(rig.dimmers.at[1].pos, at[1].pos, 'same plan origin as the fixtures');
  assert.equal(rigFromKgo3d({ labels, fixtures }).rig.dimmers, undefined, 'no dimmers without the grid and the schedule');
});

test('station data: 350 CD80 dimmers, one load circuit each, no building geometry in the repo', () => {
  const s = JSON.parse(fs.readFileSync('stations/kgo/cd80-dimmers.json', 'utf8'));
  assert.equal(s.universe, 1);
  assert.equal(s.dimmers.length, 350);
  assert.deepEqual(s.dimmers.map(d => d.dimmer), Array.from({ length: 350 }, (_, i) => i + 1));
  assert.deepEqual(s.dimmers.map(d => d.circuit).sort((a, b) => a - b), Array.from({ length: 350 }, (_, i) => i + 1), 'circuits 1-350, each used once');
  assert.ok(s.dimmers.every(d => !('x' in d) && !('y' in d)), 'box positions stay in kgo-3d');
  assert.equal(s.dimmers.find(d => d.dimmer === 98).circuit, 166, 'dimmer 98: the sheet says 165, the circuit type says 166');
});

test('STAGE FROM VIEWER: live dimmers by universe and address, others by id', async () => {
  const stageJs = fs.readFileSync('public/look/stage.js', 'utf8');
  assert.match(stageJs, /F\?\.live && F\.universe === dimUniverse && isPos\(byAddress\[F\.address\]\?\.pos\)/);
  assert.match(stageJs, /DIMMERS THAT CARRY LEVELS, AT THEIR CIRCUIT BOXES/);
});
