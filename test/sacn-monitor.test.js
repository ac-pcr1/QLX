// sACN monitor (the SACN page): packet parsing, sources, rates, sequence errors, merge, PAP, sync, discovery, loss,
// and this box's own stream from the output tap. Also the server routes for the SACN and VIEWER pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildPacket, buildSyncPacket } from '../src/sacn.js';
import { SacnMonitor, parseE131, buildDiscoveryPacket, outOfOrder, LOSS_MS } from '../src/sacn-monitor.js';
import { startLookServer } from '../src/look/server.js';
import { rigProblems, viewerPackDir, packMatches, viewerPackInfo } from '../src/look/viewer-pack.js';
import { rigFromKgo3d } from '../tools/kgo3d-viewer-pack.js';
import { loadShow } from '../src/look/show.js';

const cidA = Buffer.alloc(16, 0xaa), cidB = Buffer.alloc(16, 0xbb);
const frame = (vals) => { const d = new Uint8Array(512); for (const [k, v] of Object.entries(vals)) d[+k - 1] = v; return d; };
const pkt = (o) => buildPacket({ cid: cidA, sourceName: 'A', priority: 100, sequence: 0, universe: 1, data: new Uint8Array(512), ...o });
// A per-address priority packet: buildPacket with start code 0xDD.
const pap = (o) => { const b = pkt(o); b.writeUInt8(0xdd, 125); return b; };
const clock = () => { let t = 1_000_000; const f = () => t; f.add = ms => { t += ms; }; return f; };

test('parse: data, per-address priority, sync, discovery; junk is not E1.31', () => {
  const d = parseE131(pkt({ priority: 120, sequence: 7, universe: 9, data: frame({ 1: 255 }), syncAddress: 40 }));
  assert.equal(d.kind, 'data'); assert.equal(d.startCode, 0); assert.equal(d.priority, 120); assert.equal(d.sequence, 7);
  assert.equal(d.universe, 9); assert.equal(d.syncAddress, 40); assert.equal(d.data[0], 255); assert.equal(d.sourceName, 'A');
  assert.equal(parseE131(pap({})).startCode, 0xdd);
  const y = parseE131(buildSyncPacket({ cid: cidA, sequence: 3, syncAddress: 40 }));
  assert.deepEqual([y.kind, y.sequence, y.syncAddress], ['sync', 3, 40]);
  const x = parseE131(buildDiscoveryPacket({ cid: cidA, sourceName: 'Eos', universes: [3, 1, 2] }));
  assert.deepEqual([x.kind, x.sourceName, x.universes], ['discovery', 'Eos', [1, 2, 3]]);
  assert.equal(parseE131(Buffer.from('hello world, not sACN at all, not at all.')), null);
});

test('sequence: out of order is 1..19 behind (mod 256), not a wrap', () => {
  assert.equal(outOfOrder(null, 5), false);
  assert.equal(outOfOrder(10, 11), false);
  assert.equal(outOfOrder(255, 0), false, 'wrap');
  assert.equal(outOfOrder(10, 9), true);
  assert.equal(outOfOrder(10, 10), true, 'duplicate');
  assert.equal(outOfOrder(10, 200), false, 'far behind = new stream');
});

test('sources, rates, sequence errors, IP, universes', () => {
  const now = clock(), m = new SacnMonitor({ bind: false, now, universes: [1] });
  for (let s = 0; s < 40; s++) { m.ingest(pkt({ sequence: s }), { address: '10.0.0.5' }); now.add(25); }
  m.ingest(pkt({ sequence: 30 }), { address: '10.0.0.5' });                 // late: out of order
  const snap = m.snapshot();
  const A = snap.sources[0];
  assert.equal(A.name, 'A'); assert.equal(A.ip, '10.0.0.5'); assert.deepEqual(A.universes, [1]);
  assert.equal(A.seqErrors, 1); assert.ok(A.pps > 15 && A.pps <= 41, `pps ${A.pps}`);
  const U = snap.universes.find(u => u.universe === 1);
  assert.equal(U.live, 1); assert.equal(U.topPriority, 100); assert.equal(U.sources[0].seqErrors, 1);
});

test('merge: highest priority wins, HTP between equals, PAP per slot, terminated and lost streams drop out', () => {
  const now = clock(), m = new SacnMonitor({ bind: false, now });
  const B = o => buildPacket({ cid: cidB, sourceName: 'B', priority: 100, sequence: 0, universe: 1, data: new Uint8Array(512), ...o });
  m.ingest(pkt({ data: frame({ 1: 100, 2: 10 }) })); m.ingest(B({ data: frame({ 1: 50, 2: 200 }) }));
  let r = m.merge(1);
  assert.equal(r.levels[0], 100); assert.equal(r.levels[1], 200, 'HTP at equal priority');
  assert.equal(r.sources[r.winner[1]], cidB.toString('hex'));
  assert.equal(m.snapshot().universes[0].contention, true);
  m.ingest(B({ priority: 150, data: frame({ 1: 50, 2: 0 }) }));
  r = m.merge(1);
  assert.equal(r.levels[0], 50, 'B at 150 owns the universe'); assert.equal(r.prio[0], 150);
  // A sends per-address priority 200 on slot 2 only: A takes slot 2, B keeps the rest (PAP 0 = A doesn't drive it).
  const p = new Uint8Array(512); p[1] = 200;
  m.ingest(pap({ data: p }));
  r = m.merge(1);
  assert.equal(r.levels[1], 10); assert.equal(r.prio[1], 200); assert.equal(r.levels[0], 50);
  m.ingest(B({ priority: 150, terminated: true }));
  r = m.merge(1);
  assert.equal(r.sources.length, 1, 'terminated stream gone');
  now.add(LOSS_MS + 10);
  assert.equal(m.merge(1).sources.length, 0, 'lost after 2.5 s');
  assert.equal(m.snapshot().sources.every(s => !s.online), true);
});

test('sync and discovery', () => {
  const m = new SacnMonitor({ bind: false });
  m.ingest(pkt({ universe: 4, syncAddress: 64 }));
  m.ingest(buildSyncPacket({ cid: cidA, sequence: 0, syncAddress: 64 }));
  m.ingest(buildDiscoveryPacket({ cid: cidB, sourceName: 'Eos', universes: [4, 7] }));
  const s = m.snapshot();
  assert.equal(s.syncs[0].address, 64); assert.equal(s.syncs[0].packets, 1);
  assert.equal(s.universes.find(u => u.universe === 4).sources[0].sync, 64);
  assert.deepEqual(s.sources.find(x => x.name === 'Eos').discovered, [4, 7]);
  assert.ok(s.universes.find(u => u.universe === 7), 'a universe only announced by discovery is listed');
});

test('own output: counted once from the tap, onWire when heard on the network', () => {
  const m = new SacnMonitor({ bind: false, ownCid: cidA });
  m.ingest(pkt({}), {}, { tap: true });
  let me = m.snapshot().sources[0];
  assert.equal(me.own, true); assert.equal(me.ip, 'THIS BOX'); assert.equal(me.onWire, false);
  m.ingest(pkt({ sequence: 1 }), { address: '10.0.0.9' });
  me = m.snapshot().sources[0];
  assert.equal(me.packets, 1, 'not counted twice'); assert.equal(me.onWire, true);
});

test('watch range and the 512-slot snapshot', () => {
  const m = new SacnMonitor({ bind: false });
  assert.equal(m.watch(0), false); assert.equal(m.watch(64000), false); assert.equal(m.watch(12), true);
  m.ingest(pkt({ universe: 12, data: frame({ 512: 255 }) }));
  const s = m.snapshot({ universe: 12 });
  const lv = Buffer.from(s.slots.levels, 'base64'), wn = Buffer.from(s.slots.winner, 'base64');
  assert.equal(lv.length, 512); assert.equal(lv[511], 255); assert.equal(wn[0], 0); assert.equal(s.universes[0].watched, true);
});

test('server: SACN and VIEWER pages, /api/sacn with the output tap, watch, viewer pack files only', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-sacn-'));
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.copyFileSync('examples/sample-show.qlx.json', showFile);
  const pack = path.join(tmp, 'pack');
  fs.mkdirSync(pack);
  fs.writeFileSync(path.join(pack, 'rig.json'), JSON.stringify({ qlxViewerPack: 1, name: 'Test', units: 'm', fixtures: { a: { pos: [0, 4, 0], target: [0, 1, 2] } } }));
  fs.writeFileSync(path.join(pack, 'other.txt'), 'not served');
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, unicast: '127.0.0.1', tsl: false, quiet: true, log: false,
    updateCheck: false, https: false, viewerPack: pack });
  const base = `http://127.0.0.1:${s.port}`;
  try {
    for (const p of ['/sacn', '/sacn/sacn.js', '/sacn/sacn.css', '/viewer', '/viewer/viewer.js', '/viewer/vendor/three/three.module.min.js',
      '/viewer/vendor/three/addons/loaders/GLTFLoader.js', '/viewer/pack/rig.json']) assert.equal((await fetch(base + p)).status, 200, p);
    for (const p of ['/viewer/pack/other.txt', '/viewer/pack/model.glb']) assert.equal((await fetch(base + p)).status, 404, p);
    const v = await (await fetch(base + '/api/viewer')).json();
    assert.deepEqual(v.pack, { name: 'Test', model: false, fixtures: 1, problems: [] });
    assert.equal(v.plain, true);
    assert.equal((await (await fetch(base + '/api/about')).json()).viewer, true);
    // Map trim/aim save needs Setup; unlock then write map.trim / map.aim on a fixture.
    const look0 = await (await fetch(base + '/api/look')).json();
    const unlock = await (await fetch(base + '/api/setup/unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: '1234' }) })).json();
    assert.equal(unlock.ok, true);
    const fid = look0.show.spaces[0].fixtures[0];
    const saved = await (await fetch(base + '/api/viewer/map', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qlx-setup': unlock.key },
      body: JSON.stringify({ id: fid, map: { x: 40, y: 55, trim: 12.5, aim: 90 } }) })).json();
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.fixtures[fid], { x: 40, y: 55, trim: 12.5, aim: 90 });
    const look2 = await (await fetch(base + '/api/look')).json();
    assert.deepEqual(look2.show.fixtures[fid].map, { x: 40, y: 55, trim: 12.5, aim: 90 });
    await new Promise(r => setTimeout(r, 400));
    const a = await (await fetch(base + '/api/sacn?universe=1')).json();
    assert.equal(a.ok, true);
    const me = a.sources.find(x => x.own);
    assert.ok(me && me.ip === 'THIS BOX' && me.packets > 0, 'own output from the tap');
    assert.ok(a.universes.length >= 1 && a.slots.universe === 1);
    const w = async b => (await fetch(base + '/api/sacn/watch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json();
    assert.equal((await w({ universe: 300 })).ok, true);
    assert.equal((await w({ universe: 70000 })).ok, false);
    assert.ok((await (await fetch(base + '/api/sacn')).json()).universes.some(u => u.universe === 300));
    // WebSocket: { type: 'sacn' } gets snapshots.
    const got = await new Promise((ok, bad) => {
      const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
      const t = setTimeout(() => bad(new Error('no sacn message')), 3000);
      ws.onopen = () => ws.send(JSON.stringify({ type: 'sacn', on: true, universe: 1 }));
      ws.onmessage = e => { const m = JSON.parse(e.data); if (m.type === 'sacn') { clearTimeout(t); ws.close(); ok(m); } };
    });
    assert.equal(got.slots.universe, 1);
    // WebSocket: { type: 'show' } and { type: 'render' } (KGO 3D's live link reads the server from another origin).
    const sum = await (await fetch(base + '/api/look')).json();
    const sp = sum.show.spaces[0], look = Object.entries(sum.show.looks).find(([, L]) => L.space === sp.id)?.[0];
    const msgs = await new Promise((ok, bad) => {
      const ws = new WebSocket(base.replace('http', 'ws') + '/ws'), seen = {};
      const t = setTimeout(() => bad(new Error('no show/render reply')), 3000);
      ws.onopen = () => { ws.send(JSON.stringify({ type: 'show' })); ws.send(JSON.stringify({ type: 'render', space: sp.id, look })); ws.send(JSON.stringify({ type: 'render', space: sp.id, look: 'nope' })); };
      ws.onmessage = e => { const m = JSON.parse(e.data); if (m.type === 'show') seen.show = m; if (m.type === 'render') (seen.render ||= []).push(m);
        if (seen.show && seen.render?.length === 2) { clearTimeout(t); ws.close(); ok(seen); } };
    });
    assert.equal(msgs.show.show.name, sum.show.name);
    assert.equal(msgs.render[0].look, look); assert.equal(msgs.render[0].i.length, sp.fixtures.length); assert.equal(msgs.render[0].c.length, sp.fixtures.length);
    assert.equal(msgs.render[1].error, 'NO SUCH SPACE OR LOOK');
    const html = await (await fetch(base + '/')).text();
    assert.ok(html.includes('/look/diagnostics.js'));
    const app = await (await fetch(base + '/look/app.js')).text();
    assert.match(app, /href: '\/viewer'/);
    assert.match(app, /· DIAGNOSTICS/);
    const diagnostics = await (await fetch(base + '/look/diagnostics.js')).text();
    assert.match(diagnostics, /src: '\/sacn\?embed=1'/);
    const embed = await fetch(base + '/sacn?embed=1');
    assert.equal(embed.status, 200);
    assert.match(await embed.text(), /id="grid" role="grid"/);
    const sacnHtml = await (await fetch(base + '/sacn')).text();
    assert.match(sacnHtml, /FEEDBACK TABLE/);
    assert.match(sacnHtml, /id="fbtab"/);
    assert.match(sacnHtml, /data-k="fixture"/);
    const sacnJs = await (await fetch(base + '/sacn/sacn.js')).text();
    assert.match(sacnJs, /function feedbackTable/);
    assert.match(sacnJs, /const el = \$\('#fbtab'\)/);
    assert.match(sacnJs, /liveTable\(el, 'fb'/);
    const sacnCss = await (await fetch(base + '/sacn/sacn.css')).text();
    assert.match(sacnCss, /#fbtwrap\{min-height:176px\}/);
    assert.match(sacnCss, /\.tblwrap\{min-height:132px/);
  } finally { await s.close(); }
});

test('server: --no-viewer leaves the studio viewer out', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-noviewer-'));
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.copyFileSync('examples/sample-show.qlx.json', showFile);
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false,
    updateCheck: false, https: false, viewer: false });
  const base = `http://127.0.0.1:${s.port}`;
  try {
    for (const p of ['/viewer', '/viewer/', '/viewer/viewer.js', '/viewer/pack/rig.json']) assert.equal((await fetch(base + p)).status, 404, p);
    assert.equal((await (await fetch(base + '/api/viewer')).json()).ok, false);
    assert.equal((await (await fetch(base + '/api/about')).json()).viewer, false);
    assert.equal((await fetch(base + '/sacn')).status, 200);
  } finally { await s.close(); }
});

test('viewer pack: rig checks and the KGO 3D placement', () => {
  assert.deepEqual(rigProblems({ qlxViewerPack: 1, fixtures: { a: { pos: [0, 0, 0] } } }), []);
  assert.ok(rigProblems({ qlxViewerPack: 1, fixtures: { a: { pos: [0, 0] } } }).length);
  assert.ok(rigProblems({ qlxViewerPack: 2, fixtures: {} }).length);
  const labels = { labels: [{ name: 'Studio 1', x: 100, y: 50, px: 10, pz: 5 }] };   // CX 90, CY 55
  const fixtures = { fixtures: [
    { n: 101, type: 'Cineo_Quantum_Studio', label: 'Key', x: 95, y: 60, aim: 0 },
    { n: 2401, type: 'Source_Four', x: 91, y: 54, aim: null },
    { n: 9, x: null, y: null },
  ] };
  const { rig, skipped } = rigFromKgo3d({ labels, fixtures });
  assert.deepEqual(skipped, [9]);
  assert.equal(rig.station, undefined, 'station stamp comes from --station on the CLI, not the placement helper');
  assert.deepEqual(rig.fixtures['101'], { pos: [5, 13.8, -5], target: [13, 5.2, -5], kind: 'panel', type: 'Cineo_Quantum_Studio', label: 'Key' });
  assert.equal(rig.fixtures['2401'].kind, 'spot'); assert.deepEqual(rig.fixtures['2401'].pos, [1, 13.9, 1]);
  assert.equal(rig.fixtures['2401'].target[1], 5.2, 'green screen block aims at the green screen area');
  assert.deepEqual(rigProblems(rig), []);
  assert.deepEqual(rig.clip, { min: [-11, -2, -17], max: [17, 25.9, 13] }, 'clip: 12 ft round the fixtures, floor to over the pipe');
  assert.ok(rig.show.includes('Studio1_') && rig.hide.includes('SET_fixtures'));
  assert.deepEqual(Object.keys(rig.layers), ['WALLS', 'GRID']); assert.ok(rig.xray.includes('SET_walls') && !rig.xray.includes('SET_floor'));
  assert.ok(rigProblems({ ...rig, layers: { WALLS: 'F1_walls' } }).length, 'layers hold lists');
  assert.ok(rigProblems({ ...rig, clip: { min: [0, 0, 0], max: [0, 1, 1] } }).length, 'clip min below max');
  assert.ok(rigProblems({ ...rig, show: 'Studio1_' }).length, 'show is a list');
});

test('viewer pack: station / showName binding', () => {
  assert.equal(packMatches({ station: 'kgo' }, { station: 'kgo' }), true);
  assert.equal(packMatches({ station: 'kgo' }, { station: 'kfsn' }), false);
  assert.equal(packMatches({ station: 'kgo' }, { station: null, showName: 'Anything' }), false);
  assert.equal(packMatches({ showName: 'KGO LX' }, { showName: 'kgo lx' }), true);
  assert.equal(packMatches({ showName: ['A', 'B'] }, { showName: 'b' }), true);
  assert.equal(packMatches({ qlxViewerPack: 1, fixtures: {} }, { station: 'kfsn' }), true, 'unbound pack applies everywhere');
  assert.equal(packMatches({ name: 'KGO Studio 1' }, { station: 'kfsn' }), true, 'name alone does not bind; station field required');
  assert.ok(rigProblems({ qlxViewerPack: 1, station: 3, fixtures: { a: { pos: [0, 0, 0] } } }).some(m => /station/.test(m)));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-packbind-'));
  const kgo = path.join(tmp, 'kgo');
  fs.mkdirSync(kgo);
  fs.writeFileSync(path.join(kgo, 'rig.json'), JSON.stringify({ qlxViewerPack: 1, name: 'KGO Studio 1', station: 'kgo', fixtures: { '1': { pos: [0, 14, 0] } } }));
  assert.equal(viewerPackDir({ viewerPack: kgo }, { station: 'kfsn' }), null);
  assert.equal(viewerPackDir({ viewerPack: kgo }, { station: 'kgo' }), path.resolve(kgo));
  assert.equal(viewerPackInfo(kgo).station, 'kgo');
});

test('show map: trim and aim on fixtures.<id>.map', () => {
  const base = JSON.parse(fs.readFileSync('examples/remote-show.qlx.json', 'utf8'));
  base.fixtures.key.map = { x: 30, y: 70, trim: 13.5, aim: 45 };
  const { show, errors } = loadShow(base);
  assert.deepEqual(errors, []);
  assert.deepEqual(show.fixtures.key.map, { x: 30, y: 70, trim: 13.5, aim: 45 });
  base.fixtures.key.map = { x: 30, y: 70, trim: -1 };
  assert.ok(loadShow(base).errors.some(m => /map\.trim/.test(m)));
});

test('server: KGO-bound pack skipped without --station=kgo', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-kgo-pack-'));
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.copyFileSync('examples/sample-show.qlx.json', showFile);
  const pack = path.join(tmp, 'pack');
  fs.mkdirSync(pack);
  fs.writeFileSync(path.join(pack, 'rig.json'), JSON.stringify({ qlxViewerPack: 1, name: 'KGO Studio 1', station: 'kgo', units: 'ft', fixtures: { a: { pos: [0, 14, 0] } } }));
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false,
    updateCheck: false, https: false, viewerPack: pack });
  try {
    const v = await (await fetch(`http://127.0.0.1:${s.port}/api/viewer`)).json();
    assert.equal(v.pack, null);
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/viewer/pack/rig.json`)).status, 404);
  } finally { await s.close(); }

  const s2 = await startLookServer({ show: showFile, station: 'kgo', port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false,
    updateCheck: false, https: false, viewerPack: pack });
  try {
    // --station=kgo with --show=file: stationShow is not used when show is set, but packCtx still has station.
    const v2 = await (await fetch(`http://127.0.0.1:${s2.port}/api/viewer`)).json();
    assert.equal(v2.pack?.name, 'KGO Studio 1');
    assert.equal(v2.pack?.station, 'kgo');
    assert.equal((await fetch(`http://127.0.0.1:${s2.port}/viewer/pack/rig.json`)).status, 200);
  } finally { await s2.close(); }
});
