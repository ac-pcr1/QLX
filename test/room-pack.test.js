// Room builder (tools/room): room spec -> viewer pack, positions other than an overhead grid, swappable model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { roomSpec, roomProblems, buildRoom, fixturesFromShow, boxesToGlb, readGlb, glbBounds, transformGlb, unitScale, kindOf } from '../tools/room/room.js';
import { roomPack } from '../tools/room/room-pack.js';
import { rigProblems } from '../src/look/viewer-pack.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const example = n => JSON.parse(fs.readFileSync(path.join(here, '../tools/room/examples', `${n}.room.json`), 'utf8'));
const near = (a, b, e = 0.011) => a.every((v, i) => Math.abs(v - b[i]) <= e);

test('examples build clean packs', () => {
  for (const n of ['studio', 'nave', 'outdoor-stage']) {
    const doc = example(n);
    assert.deepEqual(roomProblems(doc), [], n);
    const r = roomPack(doc);
    assert.deepEqual(r.problems, [], n);
    assert.deepEqual(r.notes, [], n);
    assert.equal(Object.keys(r.rig.fixtures).length, doc.fixtures.length, n);
    assert.deepEqual(rigProblems(r.rig), []);
    const { json } = readGlb(r.glb);
    assert.equal(json.nodes.length, r.boxes.length);
  }
});

test('side pipes: fixtures hang along the wall and aim across the room', () => {
  const doc = { qlxRoom: 1, spaces: [{ id: 'n', width: 40, depth: 80, walls: { sides: ['left', 'right'] },
    positions: [{ id: 'L1', axis: 'z', at: -18.5, height: 20, from: -30, to: -5 }, { id: 'R1', axis: 'z', at: 18.5, height: 20, from: -30, to: -5 }] }],
  fixtures: [{ id: 'a', space: 'n', position: 'L1', at: -20 }, { id: 'b', space: 'n', position: 'R1', at: -10, kind: 'panel' }, { id: 'c', space: 'n', position: 'L1', at: 5 }] };
  const { rig, boxes, notes } = buildRoom(doc);
  assert.deepEqual(rig.fixtures.a.pos, [-18.5, 19, -20]);
  assert.deepEqual(rig.fixtures.a.target, [0, 5.2, -20]);
  assert.deepEqual(rig.fixtures.b.pos, [18.5, 18.9, -10]);
  assert.ok(notes.some(n => /fixture c: at 5 is off the pipe/.test(n)));
  assert.ok(boxes.some(b => b.name === 'POS_n_L1' && b.s[2] === 25));
  assert.deepEqual(boxes.filter(b => b.name.startsWith('ROOM_wall')).map(b => b.name), ['ROOM_wall_n_left', 'ROOM_wall_n_right']);
});

test('booms, stands, grid, catwalk, floor and explicit pos', () => {
  const doc = { qlxRoom: 1, spaces: [{ id: 's', width: 30, depth: 30, gridHeight: 16,
    positions: [{ id: 'B', type: 'boom', x: 10, z: 5, height: 10 }, { id: 'S', type: 'stand', x: -8, z: 10, height: 9 }, { id: 'G', type: 'grid', spacing: [7, 7] },
      { id: 'C', type: 'catwalk', axis: 'x', at: 12, height: 20, width: 4 }, { id: 'F', type: 'floor' }],
    areas: [{ id: 'm', x: 0, z: 0 }] }],
  fixtures: [{ id: 1, space: 's', position: 'B', at: 7 }, { id: 2, space: 's', position: 'S' }, { id: 3, space: 's', position: 'G', pos: [3, null, -4] },
    { id: 4, space: 's', position: 'C', at: 2 }, { id: 5, space: 's', position: 'F', pos: [0, null, 12] }, { id: 6, space: 's', pos: [1, null, 1] },
    { id: 7, space: 's', pos: [2, 3, 4], aim: [0, 0, 0] }, { id: 8, space: 's', position: 'B', at: 12 }] };
  const { rig, notes } = buildRoom(doc);
  const F = rig.fixtures;
  assert.deepEqual(F[1].pos, [10, 7, 5]); assert.deepEqual(F[1].target, [0, 5.2, 0]);
  assert.deepEqual(F[2].pos, [-8, 9, 10]);
  assert.deepEqual(F[3].pos, [3, 15, -4]);
  assert.deepEqual(F[4].pos, [2, 23, 10], 'catwalk rail on the room side, rail height above the deck');
  assert.deepEqual(F[5].pos, [0, 1, 12]);
  assert.deepEqual(F[6].pos, [1, 15, 1], 'no position: grid height less the hang');
  assert.deepEqual(F[7].target, [0, 0, 0]);
  assert.ok(notes.some(n => /fixture 8: at 12 is off the boom/.test(n)));
});

test('spec problems are named', () => {
  assert.deepEqual(roomProblems({}), ['room: not a qlxRoom 1 or qlxSurvey 1 document']);
  const p = roomProblems({ qlxRoom: 1, spaces: [{ id: 'a', width: 0, depth: 10, positions: [{ id: 'x', type: 'rope' }, { id: 'y', axis: 'z' }, { id: 'b', type: 'boom' }], set: [{ name: 'd', type: 'desk', w: 1 }] }],
    fixtures: [{ id: 'f', kind: 'laser' }, { id: 'f' }] });
  for (const re of [/width and depth/, /position x: type/, /position y: at/, /position b: x and z/, /set d: w, d and h/, /fixture f: kind/, /fixture f: id used twice/])
    assert.ok(p.some(s => re.test(s)), String(re));
  const r = buildRoom({ qlxRoom: 1, spaces: [{ id: 'a', width: 10, depth: 10 }], fixtures: [{ id: 'f', space: 'a', position: 'nope' }, { id: 'g', space: 'zz', pos: [0, 1, 0] }, { id: 'h', space: 'a', pos: [0, null, 0] }] });
  assert.deepEqual(r.rig.fixtures, {});
  assert.equal(r.notes.length, 3);
});

test('spaces sit side by side unless offset; metre specs scale the defaults', () => {
  const { rig } = buildRoom({ qlxRoom: 1, spaces: [{ id: 'a', width: 20, depth: 10 }, { id: 'b', width: 10, depth: 10 }, { id: 'c', width: 10, depth: 10, offset: [0, 50] }] });
  assert.deepEqual(rig.spaces.b.offset, [30, 0]);
  assert.deepEqual(rig.spaces.c.offset, [0, 50]);
  const m = buildRoom({ qlxRoom: 1, units: 'm', spaces: [{ id: 'a', width: 10, depth: 10, gridHeight: 5 }], fixtures: [{ id: 1, space: 'a', pos: [0, null, 0] }] });
  assert.equal(m.rig.units, 'm');
  assert.ok(near(m.rig.fixtures[1].pos, [0, 4.7, 0]));
});

test('a site survey export reads as a room spec', () => {
  const survey = { qlxSurvey: 1, site: 'X', types: { t1: { label: 'Soft panel', kind: 'panel' } },
    spaces: [{ id: 'a', width: 20, depth: 20, gridHeight: 14, pipes: [{ id: 'P1', axis: 'x', at: -5, height: 14 }], areas: [{ id: 'm', x: 0, z: 2 }], set: [{ name: 'Desk', x: 0, z: 0, w: 6, d: 2, h: 3, mat: 'desk' }] }],
    fixtures: [{ id: 'k', space: 'a', type: 't1', pipe: 'P1', pos: [2, null, -5], aim: { area: 'm' } }, { id: 'gone', deleted: true, space: 'a' }] };
  const spec = roomSpec(survey);
  assert.deepEqual(spec.spaces[0].positions.map(p => [p.id, p.type]), [['P1', 'pipe']]);
  assert.equal(spec.spaces[0].pipes, undefined);
  const { rig, boxes } = buildRoom(survey);
  assert.deepEqual(Object.keys(rig.fixtures), ['k']);
  assert.deepEqual(rig.fixtures.k, { pos: [2, 12.9, -5], target: [0, 5.2, 2], kind: 'panel', type: 'Soft panel', space: 'a', position: 'P1' });
  assert.ok(boxes.some(b => b.name === 'SET_box_a_desk' && b.mat === 'desk'));
});

test('fixtures from a show land on the nearest run', () => {
  const spec = { qlxRoom: 1, spaces: [{ id: 'a', width: 40, depth: 20, gridHeight: 15, positions: [{ id: 'P1', axis: 'x', at: -5, height: 15 }] }] };
  const show = { profiles: { soft: { name: 'Soft panel' } }, fixtures: {
    near: { space: 'a', profile: 'soft', map: { x: 50, y: 30 } }, far: { space: 'a', profile: 'spot', map: { x: 25, y: 90 } }, none: { space: 'a', profile: 'spot' } } };
  const { fixtures, skipped } = fixturesFromShow(show, spec);
  assert.deepEqual(skipped, ['none']);
  const r = roomPack(spec, { show });
  assert.deepEqual(r.rig.fixtures.near.pos, [0, 13.9, -5]);
  assert.equal(r.rig.fixtures.near.kind, 'panel');
  assert.deepEqual(r.rig.fixtures.far.pos, [-10, 14, 8]);
  assert.ok(r.notes.some(n => /1 show fixtures with no map/.test(n)));
  assert.equal(fixtures.length, 2);
});

test('a supplied model replaces the boxes; rig.json is the same', () => {
  const doc = example('studio');
  const boxes = roomPack(doc), model = boxesToGlb([{ name: 'Studio1_floor', mat: 'floor', c: [3, 0, 0], s: [10, 1, 2] }]);
  const r = roomPack(doc, { model, modelUnits: 'm', modelRotate: 90, modelOffset: [5, 0, 0] });
  assert.deepEqual(r.rig, boxes.rig);
  const { json } = readGlb(r.glb);
  assert.equal(json.nodes[0].name, 'Studio1_floor', 'top-level names kept for show / hide / layers');
  assert.ok(Array.isArray(json.nodes[0].matrix) && json.nodes[0].translation === undefined);
  const k = unitScale('m', 'ft');
  // Scaled, then turned 90 degrees (+x to -z), then moved 5 in x.
  assert.ok(near(r.bounds.min, [5 - k, -0.5 * k, -8 * k], 0.02) && near(r.bounds.max, [5 + k, 0.5 * k, 2 * k], 0.02), JSON.stringify(r.bounds));
  assert.deepEqual(transformGlb(model).bounds, { min: [-2, -0.5, -1], max: [8, 0.5, 1] });
  assert.throws(() => unitScale('furlong'));
});

test('generated model: cube per material, rotation as a quaternion, layers for WALLS and GRID', () => {
  const { rig, boxes } = buildRoom(example('studio'));
  const { json } = readGlb(boxesToGlb(boxes));
  const screen = json.nodes.find(n => n.name === 'SET_screen_studio_monitor-wall');
  assert.ok(near(screen.rotation, [0, Math.sin(-10 * Math.PI / 180), 0, Math.cos(-10 * Math.PI / 180)], 1e-5));
  assert.ok(json.nodes.some(n => n.name === 'ROOM_cyc_studio_cove'));
  assert.ok(json.meshes.length <= Object.keys(json.materials).length);
  assert.deepEqual(rig.layers, { WALLS: ['ROOM_wall', 'ROOM_cyc'], GRID: ['POS_'] });
  assert.ok(glbBounds(json).max[1] >= 20);
  assert.equal(kindOf('ProLight ECL Par'), 'fresnel');
  assert.equal(kindOf('Brightline SeriesONE'), 'panel');
});

// The room builder is part of the viewer add-on: the controller never imports it statically, loads it only through
// src/look/viewer-room.js when it is installed, and the -core build leaves it out.
test('the controller loads the room builder only when it is installed', async () => {
  const src = path.join(here, '../src');
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(src).filter(f => /\.(m?js|ts)$/.test(f))) assert.ok(!/(import|from)\s*\(?\s*['"][^'"]*tools\/room/.test(fs.readFileSync(f, 'utf8')), f);
  const { roomTools } = await import('../src/look/viewer-room.js');
  assert.equal(await roomTools(fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-core-'))), null, 'not installed: no room tools');
  assert.ok(await roomTools(path.join(here, '..')));
  assert.match(fs.readFileSync(path.join(here, '../tools/sea/build.mjs'), 'utf8'), /noViewer && \(rel\.startsWith\('public\/viewer\/'\) \|\| rel\.startsWith\('tools\/room\/'\)\)/);
});
