// Label-driven room sketch: fixture labels.pos/orient → buildRoom + boxesToGlb, else no pack (KGO fallback).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRoom, boxesToGlb, readGlb } from '../tools/room/room.js';
import {
  fixtureLabelPlacement, fixturesWithLabelPositions, roomSpecFromLabels,
  sketchPackFromShow, setFixtureLabelOverride, normalizeFixtureLabels,
} from '../src/look/room-sketch.js';
import { loadShow } from '../src/look/show.js';
import { rigProblems } from '../src/look/viewer-pack.js';

const baseShow = {
  qlx: 1, name: 'Sketch test',
  spaces: { studio: { name: 'Studio', universes: { 1: {} } } },
  profiles: { dim: { name: 'Dimmer', modes: { std: { footprint: 1, slots: [{ param: 'intensity', ch: 1 }] } } } },
  fixtures: {
    101: { label: 'Key', profile: 'dim', mode: 'std', space: 'studio', universe: 1, address: 1,
      labels: { pos: [10, 14, -4], orient: 45 } },
    102: { label: 'Fill', profile: 'dim', mode: 'std', space: 'studio', universe: 1, address: 2,
      labels: { pos: [-8, 13, 2], orient: [0, 90, 0] } },
    103: { label: 'No pos', profile: 'dim', mode: 'std', space: 'studio', universe: 1, address: 3 },
  },
};

test('fixture labels parse position and orientation tags', () => {
  assert.deepEqual(fixtureLabelPlacement(baseShow.fixtures['101']).pos, [10, 14, -4]);
  assert.equal(fixtureLabelPlacement(baseShow.fixtures['101']).orient, 45);
  assert.ok(fixtureLabelPlacement(baseShow.fixtures['101']).aim.every(Number.isFinite));
  assert.equal(fixtureLabelPlacement(baseShow.fixtures['103']), null);
  assert.deepEqual(normalizeFixtureLabels({ position: [1, 2, 3], orientation: 10 }), { pos: [1, 2, 3], orient: 10 });
});

test('compileShow keeps labels on fixtures', () => {
  const r = loadShow(baseShow);
  assert.equal(r.errors.length, 0, r.errors.join('; '));
  assert.deepEqual(r.show.fixtures['101'].labels.pos, [10, 14, -4]);
  assert.equal(r.show.fixtures['101'].labels.orient, 45);
  assert.equal(r.show.fixtures['103'].labels, undefined);
});

test('sketch pack builds box GLB from labels; empty when none', () => {
  const pack = sketchPackFromShow(baseShow);
  assert.ok(pack);
  assert.equal(pack.mode, 'sketch');
  assert.equal(pack.placed, 2);
  assert.ok(pack.rig.fixtures['101']);
  assert.ok(pack.rig.fixtures['102']);
  assert.equal(pack.rig.fixtures['103'], undefined);
  assert.deepEqual(rigProblems(pack.rig), []);
  const { json } = readGlb(pack.glb);
  assert.ok(json.nodes.length >= 1);
  assert.ok(json.nodes.some(n => String(n.name || '').startsWith('ROOM_floor')));

  assert.equal(sketchPackFromShow({ ...baseShow, fixtures: { 103: baseShow.fixtures['103'] } }), null);
});

test('roomSpecFromLabels is a qlxRoom that buildRoom accepts', () => {
  const spec = roomSpecFromLabels(baseShow);
  assert.equal(spec.qlxRoom, 1);
  assert.equal(spec.fixtures.length, 2);
  const { rig, boxes, problems } = buildRoom(spec);
  assert.deepEqual(problems, []);
  assert.ok(rig);
  assert.ok(boxesToGlb(boxes).byteLength > 100);
});

test('setFixtureLabelOverride writes coordinates onto the show file fixture', () => {
  const r = setFixtureLabelOverride(baseShow, '103', { pos: [0, 12, 5], orient: 0 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.doc.fixtures['103'].labels.pos, [0, 12, 5]);
  assert.equal(r.doc.fixtures['103'].labels.orient, 0);
  const placed = fixturesWithLabelPositions(r.doc);
  assert.ok(placed.some(f => f.id === '103'));
});

test('bad label override is refused', () => {
  assert.equal(setFixtureLabelOverride(baseShow, '999', { pos: [0, 0, 0] }).ok, false);
  assert.equal(setFixtureLabelOverride(baseShow, '101', { pos: [0, 0] }).ok, false);
});

test('server: sketch pack wins over disk pack; label override persists', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { startLookServer } = await import('../src/look/server.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-sketch-'));
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.writeFileSync(showFile, JSON.stringify(baseShow, null, 1));
  const pack = path.join(tmp, 'pack');
  fs.mkdirSync(pack);
  fs.writeFileSync(path.join(pack, 'rig.json'), JSON.stringify({
    qlxViewerPack: 1, name: 'Disk KGO stand-in', units: 'ft',
    fixtures: { '101': { pos: [99, 99, 99], target: [0, 5, 0] } },
  }));
  const s = await startLookServer({
    show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0,
    sacn: false, tsl: false, quiet: true, log: false, updateCheck: false, https: false,
    viewerPack: pack, setupPin: '1234',
  });
  const base = `http://127.0.0.1:${s.port}`;
  try {
    const v = await (await fetch(base + '/api/viewer')).json();
    assert.equal(v.ok, true);
    assert.equal(v.mode, 'sketch');
    assert.equal(v.sketch, true);
    assert.ok(v.pack?.sketch || v.pack?.name);
    assert.ok(v.labels.some(l => l.id === '101'));
    const rig = await (await fetch(base + '/viewer/pack/rig.json')).json();
    assert.ok(rig.fixtures['101']);
    assert.notDeepEqual(rig.fixtures['101'].pos, [99, 99, 99], 'sketch coords, not disk pack');
    const glb = await fetch(base + '/viewer/pack/model.glb');
    assert.equal(glb.status, 200);
    assert.ok(Number(glb.headers.get('content-length') || 0) > 100 || (await glb.arrayBuffer()).byteLength > 100);

    assert.equal((await fetch(base + '/api/viewer/labels', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fixture: '103', pos: [1, 12, 3] }),
    }).then(r => r.json())).setup, false);

    const unlock = await (await fetch(base + '/api/setup/unlock', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: '1234' }),
    })).json();
    const saved = await (await fetch(base + '/api/viewer/labels', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-qlx-setup': unlock.key },
      body: JSON.stringify({ fixture: '103', pos: [1, 12, 3], orient: 90 }),
    })).json();
    assert.equal(saved.ok, true, saved.message);
    assert.equal(saved.mode, 'sketch');
    const disk = JSON.parse(fs.readFileSync(showFile, 'utf8'));
    assert.deepEqual(disk.fixtures['103'].labels.pos, [1, 12, 3]);
  } finally {
    await s.close();
  }
});

test('server: no labels falls back to disk viewer pack', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { startLookServer } = await import('../src/look/server.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-sketch-fb-'));
  const showFile = path.join(tmp, 'show.qlx.json');
  const bare = structuredClone(baseShow);
  for (const f of Object.values(bare.fixtures)) delete f.labels;
  fs.writeFileSync(showFile, JSON.stringify(bare, null, 1));
  const pack = path.join(tmp, 'pack');
  fs.mkdirSync(pack);
  fs.writeFileSync(path.join(pack, 'rig.json'), JSON.stringify({
    qlxViewerPack: 1, name: 'Disk only', units: 'ft', fixtures: { '101': { pos: [1, 2, 3], target: [0, 5, 0] } },
  }));
  const s = await startLookServer({
    show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0,
    sacn: false, tsl: false, quiet: true, log: false, updateCheck: false, https: false, viewerPack: pack,
  });
  try {
    const v = await (await fetch(`http://127.0.0.1:${s.port}/api/viewer`)).json();
    assert.equal(v.mode, 'studio');
    assert.equal(v.sketch, false);
    assert.equal(v.pack.name, 'Disk only');
    assert.deepEqual(v.labels, []);
  } finally {
    await s.close();
  }
});
