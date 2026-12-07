// Room editor (tools/room/editor): plan-view edits write the same room spec the room builder reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  blankSpec, normalize, addSpace, addPosition, addSet, addMark, addFixture, placed, dragItem, dropFixture, dropAim,
  removeItem, setField, retype, packFiles, shapeOf, nearestPosition, itemOf, spaceOf, elevationOf, setHeight,
} from '../tools/room/editor/model.js';
import { roomProblems, readGlb } from '../tools/room/room.js';
import { roomPack } from '../tools/room/room-pack.js';
import { rigProblems } from '../src/look/viewer-pack.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const example = n => JSON.parse(fs.readFileSync(path.join(here, '../tools/room/examples', `${n}.room.json`), 'utf8'));
const copy = o => JSON.parse(JSON.stringify(o));

function room() {
  const s = blankSpec(), sp = s.spaces[0].id;
  return { s, sp };
}

test('a blank room with a pipe, a mark and a fixture builds a clean pack', () => {
  const { s, sp } = room();
  const p = addPosition(s, sp, 'pipe', 0, -5, 'x');
  const m = addMark(s, sp, 0, 4);
  const f = addFixture(s, sp, 3, -5.4, 1.5);
  assert.equal(p, 'P1'); assert.equal(m, 'M1'); assert.equal(f, '1');
  const fx = s.fixtures[0];
  assert.equal(fx.position, 'P1'); assert.equal(fx.at, 3);
  dropAim(s, sp, f, 0.5, 4.3, 2);
  assert.deepEqual(fx.aim, { area: 'M1' });
  assert.deepEqual(roomProblems(s), []);
  const pl = placed(s).fixtures[f];
  assert.deepEqual([pl.pos[0], pl.pos[2]], [3, -5]);
  assert.deepEqual([pl.target[0], pl.target[2]], [0, 4]);
  const files = packFiles(s);
  assert.deepEqual(files.problems, []);
  assert.deepEqual(rigProblems(JSON.parse(files.rig)), []);
  assert.ok(readGlb(files.glb).json.nodes.length > 0);
});

test('the editor pack is the room builder pack', () => {
  for (const n of ['studio', 'nave', 'outdoor-stage']) {
    const s = normalize(example(n));
    const files = packFiles(s);
    const r = roomPack(JSON.parse(files.room));
    assert.equal(files.rig, JSON.stringify(r.rig, null, 1), n);
    assert.deepEqual(Buffer.from(files.glb), Buffer.from(r.glb), n);
  }
});

test('normalize reads a survey export as positions', () => {
  const survey = { qlxSurvey: 1, name: 'S', units: 'ft', spaces: [{ id: 'a', width: 30, depth: 20, gridHeight: 12,
    pipes: [{ id: 'P1', axis: 'x', at: -4, height: 12 }], areas: [], set: [] }],
    fixtures: [{ id: 7, space: 'a', pipe: 'P1', at: 2, kind: 'fresnel' }] };
  const s = normalize(survey);
  assert.equal(s.qlxRoom, 1);
  assert.equal(s.spaces[0].positions[0].id, 'P1');
  assert.equal(s.fixtures[0].id, '7');
  assert.equal(s.fixtures[0].position, 'P1');
  assert.equal(s.spaces[0].pipes, undefined);
  assert.throws(() => normalize({ foo: 1 }));
});

test('positions of each type place and drag', () => {
  const { s, sp } = room();
  const space = spaceOf(s, sp);
  for (const [t, ax] of [['pipe', 'z'], ['truss', 'x'], ['catwalk', 'x'], ['boom'], ['stand'], ['grid'], ['floor']]) addPosition(s, sp, t, 2, 3, ax);
  assert.deepEqual(space.positions.map(q => q.id), ['P1', 'T1', 'C1', 'B1', 'S1', 'G1', 'F1']);
  assert.deepEqual(roomProblems(s), []);
  // A pipe up and down stage at x = 2: dragging moves its line and both ends.
  const pipe = itemOf(s, sp, { t: 'pos', id: 'P1' });
  assert.equal(pipe.at, 2);
  const start = copy(pipe);
  dragItem(s, sp, { t: 'pos', id: 'P1' }, start, 3, -1);
  assert.equal(pipe.at, 5); assert.equal(pipe.to - pipe.from, start.to - start.from); assert.equal(pipe.from, start.from - 1);
  // An end handle sets that end only.
  dragItem(s, sp, { t: 'pos', id: 'P1', end: 'to' }, copy(pipe), 0, 0, [5, 12]);
  assert.equal(pipe.to, 12);
  const boom = itemOf(s, sp, { t: 'pos', id: 'B1' });
  dragItem(s, sp, { t: 'pos', id: 'B1' }, copy(boom), -4, 1);
  assert.deepEqual([boom.x, boom.z], [-2, 4]);
  // The grid moves as a rect.
  const g = itemOf(s, sp, { t: 'pos', id: 'G1' });
  dragItem(s, sp, { t: 'pos', id: 'G1' }, copy(g), 1, 1);
  assert.deepEqual(shapeOf(space, g).a, [-18, -13]);
  assert.equal(shapeOf(space, itemOf(s, sp, { t: 'pos', id: 'F1' })), null);
  assert.deepEqual(roomProblems(s), []);
});

test('a fixture dropped near a position hangs on it; elsewhere it stays free', () => {
  const { s, sp } = room();
  addPosition(s, sp, 'pipe', 0, -6, 'x');
  addPosition(s, sp, 'boom', 15, 0);
  const a = addFixture(s, sp, 4, -6.5, 1);
  const b = addFixture(s, sp, 15.3, 0.2, 1);
  const c = addFixture(s, sp, 0, 8, 1);
  const f = id => s.fixtures.find(x => x.id === id);
  assert.equal(f(a).position, 'P1');
  assert.equal(f(b).position, 'B1'); assert.equal(f(b).at, undefined);
  assert.equal(f(c).position, undefined); assert.deepEqual([f(c).pos[0], f(c).pos[2]], [0, 8]);
  // Ends clamp the drop to the pipe.
  dropFixture(s, sp, a, 40, -6, 1);
  assert.equal(f(a).position, undefined);
  dropFixture(s, sp, a, 9.5, -6, 1);
  assert.equal(f(a).position, 'P1'); assert.equal(f(a).at, 9.5);
  assert.equal(nearestPosition(spaceOf(s, sp), 100, 100, 1), null);
  assert.deepEqual(roomProblems(s), []);
});

test('removing a position keeps its fixtures where they hung; removing a mark keeps the aim', () => {
  const { s, sp } = room();
  addPosition(s, sp, 'pipe', 0, -6, 'x');
  addMark(s, sp, 2, 3);
  const id = addFixture(s, sp, 4, -6, 1);
  dropAim(s, sp, id, 2, 3, 1);
  const before = placed(s).fixtures[id];
  removeItem(s, sp, { t: 'pos', id: 'P1' });
  removeItem(s, sp, { t: 'mark', id: 'M1' });
  const fx = s.fixtures[0];
  assert.equal(fx.position, undefined);
  assert.ok(Array.isArray(fx.aim));
  const after = placed(s).fixtures[id];
  assert.deepEqual(after.pos, before.pos);
  assert.deepEqual(after.target, before.target);
  removeItem(s, sp, { t: 'fix', id });
  assert.equal(s.fixtures.length, 0);
  removeItem(s, sp, { t: 'space' });
  assert.equal(s.spaces.length, 1, 'the last space stays');
});

test('renames carry over to what refers to them', () => {
  const { s, sp } = room();
  addPosition(s, sp, 'pipe', 0, -6, 'x');
  addMark(s, sp, 0, 3);
  const id = addFixture(s, sp, 1, -6, 1);
  dropAim(s, sp, id, 0, 3, 1);
  assert.equal(setField(s, sp, { t: 'pos', id: 'P1' }, 'id', 'US'), null);
  assert.equal(setField(s, sp, { t: 'mark', id: 'M1' }, 'id', 'desk'), null);
  assert.equal(setField(s, sp, { t: 'space' }, 'id', 'studio'), null);
  assert.equal(s.fixtures[0].position, 'US');
  assert.deepEqual(s.fixtures[0].aim, { area: 'desk' });
  assert.equal(s.fixtures[0].space, 'studio');
  const sp2 = addSpace(s);
  assert.equal(setField(s, sp2, { t: 'space' }, 'id', 'studio'), 'space studio exists');
  assert.equal(setField(s, 'studio', { t: 'fix', id }, 'id', ''), 'id required');
  assert.equal(setField(s, 'studio', { t: 'fix', id }, 'label', 'Key'), null);
  assert.equal(s.fixtures[0].label, 'Key');
  setField(s, 'studio', { t: 'fix', id }, 'label', '');
  assert.equal(s.fixtures[0].label, undefined);
  assert.deepEqual(roomProblems(s), []);
});

test('set pieces place, move, resize and turn', () => {
  const { s, sp } = room();
  const i = addSet(s, sp, 'desk', 1, 2);
  const it = itemOf(s, sp, { t: 'set', i });
  assert.deepEqual([it.name, it.w, it.d, it.h], ['Desk 1', 8, 3, 3]);
  dragItem(s, sp, { t: 'set', i }, copy(it), 2, -1);
  assert.deepEqual([it.x, it.z], [3, 1]);
  // Corner handle on an unturned piece: half sizes from the pointer.
  dragItem(s, sp, { t: 'set', i, handle: 'size' }, copy(it), 0, 0, [8, 3]);
  assert.deepEqual([it.w, it.d], [10, 4]);
  // Turned 90 degrees: x and z swap roles.
  it.rot = 90;
  dragItem(s, sp, { t: 'set', i, handle: 'size' }, copy(it), 0, 0, [4, 7]);
  assert.deepEqual([it.w, it.d], [12, 2]);
  assert.deepEqual(roomProblems(s), []);
  assert.throws(() => addSet(s, sp, 'sofa', 0, 0));
});

test('metric rooms place in metres', () => {
  const s = blankSpec(); s.units = 'm';
  const sp = s.spaces[0].id;
  Object.assign(s.spaces[0], { width: 12, depth: 9, gridHeight: 4.5 });
  addPosition(s, sp, 'catwalk', 0, -3, 'x');
  addMark(s, sp, 0, 1);
  const q = s.spaces[0].positions[0];
  assert.equal(q.height, 4.5); assert.equal(q.width, 0.91);
  assert.equal(s.spaces[0].areas[0].y, 1.58);
  addFixture(s, sp, 0, -3.5, 0.5);
  assert.equal(s.fixtures[0].position, 'C1');
  assert.deepEqual(packFiles(s).problems, []);
});

test('the editor stays out of the controller', () => {
  const html = fs.readFileSync(path.join(here, '../tools/room/editor/index.html'), 'utf8');
  assert.ok(!/\/src\//.test(html));
  for (const f of ['model.js', 'editor.js']) {
    const js = fs.readFileSync(path.join(here, '../tools/room/editor', f), 'utf8');
    for (const m of js.matchAll(/from\s+'([^']+)'/g)) assert.ok(!m[1].includes('src/'), `${f} imports ${m[1]}`);
  }
});

test('a position changes type where it is', () => {
  const { s, sp } = room();
  addPosition(s, sp, 'pipe', 4, -6, 'x');
  addFixture(s, sp, 4, -6, 1);
  retype(s, sp, 'P1', 'boom');
  const q = s.spaces[0].positions[0];
  assert.deepEqual([q.id, q.type, q.x, q.z, q.from, q.at], ['P1', 'boom', 4, -6, undefined, undefined]);
  assert.equal(s.fixtures[0].position, 'P1'); assert.equal(s.fixtures[0].at, undefined);
  retype(s, sp, 'P1', 'truss');
  assert.deepEqual([q.type, q.axis, q.at], ['truss', 'x', -6]);
  assert.ok(q.from < 4 && q.to > 4);
  assert.deepEqual(roomProblems(s), []);
  assert.deepEqual(packFiles(s).problems, []);
});

test('the editor server serves the page and its modules, nothing outside tools/room', async () => {
  const { editorServer } = await import('../tools/room/editor/serve.js');
  const srv = editorServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const page = await fetch(`${base}/editor/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /QLX ROOM/);
    for (const p of ['/editor/editor.js', '/editor/model.js', '/room.js', '/examples/nave.room.json']) assert.equal((await fetch(base + p)).status, 200, p);
    assert.match((await fetch(`${base}/room.js`)).headers.get('content-type'), /javascript/);
    for (const p of ['/../../package.json', '/%2e%2e/%2e%2e/package.json', '/room-pack.js/../../../src/look/viewer-pack.js']) assert.equal((await fetch(base + p)).status, 404, p);
  } finally { srv.close(); }
});

test('side view: a vertical position with its fixtures at their heights; heights snap and stay on the span', () => {
  const s = example('nave');
  assert.equal(elevationOf(s, 'nave', 'SL1'), null, 'a horizontal pipe has no side view');
  const b = elevationOf(s, 'nave', 'BL');
  assert.deepEqual([b.lo, b.hi, b.fixtures.map(f => [f.id, f.at])], [0, 10, [['bl', 9]]]);
  s.spaces[0].positions.push({ id: 'V1', type: 'pipe', axis: 'y', x: 15, z: 0, from: 14, to: 28 });
  s.fixtures.push({ id: 'v1', space: 'nave', position: 'V1', at: 20 }, { id: 'v2', space: 'nave', position: 'V1' });
  const v = elevationOf(s, 'nave', 'V1');
  assert.deepEqual(v.fixtures.map(f => [f.id, f.at, f.set]), [['v1', 20, true], ['v2', 28, false]], 'no at: at the top');
  assert.equal(setHeight(s, 'nave', 'v1', 22.3), 22.5);
  assert.equal(setHeight(s, 'nave', 'v1', 22.3, { snap: false }), 22.3);
  assert.equal(setHeight(s, 'nave', 'v1', 40), 28, 'kept on the pipe');
  assert.equal(setHeight(s, 'nave', 'v1', 2), 14);
  assert.equal(setHeight(s, 'nave', 'l11', 5), null, 'not on a vertical position');
  assert.deepEqual(roomProblems(s), []);
  assert.equal(placed(s).fixtures.v1.pos[1], 14);
});
