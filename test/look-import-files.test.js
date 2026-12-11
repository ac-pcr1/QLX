// QLX IMPORT: every format into a QLX show, the review (new / changed / removed, moved fixtures, the show checker),
// and the server's export, history, restore and import routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { detect, readImport, mergeShow, review, parseCsv, gdtfProfile, oflProfile } from '../src/look/importers.js';
import { unzip, parseXml, find } from '../src/look/zipxml.js';
import { loadShow } from '../src/look/show.js';
import { startLookServer } from '../src/look/server.js';

// A stored (uncompressed) zip, enough to build GDTF and MVR files for the tests.
function zip(files) {
  const parts = [], dir = [];
  let off = 0;
  for (const [name, data] of Object.entries(files)) {
    const body = Buffer.isBuffer(data) ? data : Buffer.from(data), nm = Buffer.from(name), crc = zlib.crc32(body);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(body.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(body.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, nm, body); dir.push(ch, nm); off += 30 + nm.length + body.length;
  }
  const cd = Buffer.concat(dir), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(dir.length / 2, 8); end.writeUInt16LE(dir.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}
const blank = () => ({ qlx: 1, name: 'Test', output: { rateHz: 40, sourceName: 'QLX', priority: 150 }, spaces: {}, profiles: {}, fixtures: {}, groups: {}, presets: {}, looks: {}, overlays: {}, fx: {}, triggers: { gpi: {}, rosstalk: {}, closures: {} } });

const GDTF_XML = `<?xml version="1.0" encoding="UTF-8"?>
<GDTF DataVersion="1.2"><FixtureType Name="Par RGBW" ShortName="ParRGBW" LongName="Par RGBW &amp; CCT" Manufacturer="Acme">
 <DMXModes>
  <DMXMode Name="8ch"><DMXChannels>
   <DMXChannel DMXBreak="1" Offset="1,2" Default="0/2"><LogicalChannel Attribute="Dimmer"><ChannelFunction Attribute="Dimmer"/></LogicalChannel></DMXChannel>
   <DMXChannel DMXBreak="1" Offset="3"><LogicalChannel Attribute="ColorAdd_R"/></DMXChannel>
   <DMXChannel DMXBreak="1" Offset="4"><LogicalChannel Attribute="ColorAdd_G"/></DMXChannel>
   <DMXChannel DMXBreak="1" Offset="5"><LogicalChannel Attribute="ColorAdd_B"/></DMXChannel>
   <DMXChannel DMXBreak="1" Offset="6"><LogicalChannel Attribute="ColorAdd_W"/></DMXChannel>
   <DMXChannel DMXBreak="1" Offset="7"><LogicalChannel Attribute="CTC"><ChannelFunction Attribute="CTC" PhysicalFrom="2800" PhysicalTo="6500"/></LogicalChannel></DMXChannel>
   <DMXChannel DMXBreak="1" Offset="8" Default="128/1"><LogicalChannel Attribute="Fans"/></DMXChannel>
  </DMXChannels></DMXMode>
  <DMXMode Name="1ch"><DMXChannels><DMXChannel DMXBreak="1" Offset="1"><LogicalChannel Attribute="Dimmer"/></DMXChannel></DMXChannels></DMXMode>
 </DMXModes></FixtureType></GDTF>`;

test('zip and XML readers', () => {
  const files = unzip(zip({ 'a.txt': 'hello', 'dir/b.xml': '<r a="1">x<!-- c --><![CDATA[<y>]]></r>' }));
  assert.equal(files.get('a.txt')().toString(), 'hello');
  const x = parseXml(files.get('dir/b.xml')().toString());
  assert.equal(find(x, 'r').attrs.a, '1');
  assert.equal(find(x, 'r').text, 'x<y>');
  const deflated = zlib.deflateRawSync(Buffer.from('packed'));
  assert.throws(() => unzip(Buffer.from('not a zip')), /not a zip/);
  assert.ok(deflated.length);
});

test('detect: each format by name or content; an Eos native show file is turned away with what to do', () => {
  assert.equal(detect('show.qlx.json', Buffer.from('{"qlx":1}')), 'qlx');
  assert.equal(detect('station.json', Buffer.from('{"spaces":[]}')), 'station');
  assert.equal(detect('par.json', Buffer.from('{"availableChannels":{},"modes":[]}')), 'ofl');
  assert.equal(detect('x.asc', fs.readFileSync('test/fixtures/mini-show.asc')), 'eos');
  assert.equal(detect('patch.csv', Buffer.from('channel,address\n1,1')), 'csv');
  assert.equal(detect('par.gdtf', zip({ 'description.xml': GDTF_XML })), 'gdtf');
  assert.equal(detect('mini.xml', fs.readFileSync('test/fixtures/mini-ma2.xml')), 'ma2');
  assert.equal(detect('patch.gma', fs.readFileSync('test/fixtures/mini-ma2.xml')), 'ma2');
  assert.equal(detect('act1.xml', fs.readFileSync('test/fixtures/mini-ma3.xml')), 'ma3');
  assert.throws(() => detect('show.esf3d', zip({ 'version.json': '{}', 'showdat.dat': 'x' })), /File > Export > ASCII/);
  assert.throws(() => detect('tour.show.gz', Buffer.from('GMA3\0binary')), /grandMA binary show|export XML/);
});

test('Eos ASCII: patch, types, groups with Eos numbers, palettes, and the cue lists picked as looks, into one space', () => {
  const buf = fs.readFileSync('test/fixtures/mini-show.asc');
  const first = readImport({ name: 'mini.asc', buf, current: blank() });
  assert.deepEqual(first.options.lists.map(l => l.id), ['1', '2']);
  assert.equal(Object.keys(first.show.looks).length, 0, 'no lists picked: no looks');
  const imp = readImport({ name: 'mini.asc', buf, options: { space: 'studio', lists: ['1'] }, current: blank() });
  assert.deepEqual(imp.spaces, ['studio']);
  assert.ok(Object.keys(imp.show.looks).length >= 1);
  assert.ok(Object.values(imp.show.groups).every(g => g.number > 0), 'groups keep their Eos numbers');
  const next = mergeShow(blank(), imp, { mode: 'merge', spaces: imp.spaces });
  const r = review(blank(), next);
  assert.deepEqual(r.errors, []);
  assert.equal(r.sections.fixtures.counts.added, Object.keys(imp.show.fixtures).length);
});

test('NEW SHOW: a show made of the import alone, named after the Eos show', () => {
  const cur = JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
  const imp = readImport({ name: 'mini.asc', buf: fs.readFileSync('test/fixtures/mini-show.asc'), options: { space: 'studio', lists: ['1'] }, current: cur });
  const next = mergeShow(cur, imp, { mode: 'new', spaces: imp.spaces });
  assert.equal(next.name, 'Mini Show');
  assert.deepEqual(Object.keys(next.spaces), ['studio']);
  assert.equal(Object.keys(next.looks).length, Object.keys(imp.show.looks).length);
  const r = review(cur, next);
  assert.deepEqual(r.errors, []);
  assert.equal(r.sections.looks.counts.removed, Object.keys(cur.looks).length, 'everything of the show now goes');
});

test('review: a fixture taken from another space is listed; UPDATE SPACE removes what the import no longer has', () => {
  const cur = blank();
  cur.spaces = { a: { name: 'A', universes: { 1: {} } }, b: { name: 'B', universes: { 2: {} } } };
  cur.profiles.dimmer = { name: 'Dimmer', modes: { std: { footprint: 1, slots: [{ param: 'intensity', ch: 1 }] } } };
  cur.fixtures = { 1: { profile: 'dimmer', mode: 'std', space: 'a', universe: 1, address: 1 }, 2: { profile: 'dimmer', mode: 'std', space: 'b', universe: 2, address: 1 }, 3: { profile: 'dimmer', mode: 'std', space: 'b', universe: 2, address: 2 } };
  const imp = readImport({ name: 'p.csv', buf: Buffer.from('channel,label,address,type\n1,Moved,2/10,Dimmer\n4,New,2/11,Dimmer\n'), options: { space: 'b' }, current: cur });
  const merged = review(cur, mergeShow(cur, imp, { mode: 'merge', spaces: imp.spaces }));
  assert.equal(merged.movedCount, 1);
  assert.match(merged.moved[0], /^1 \(A → B\)/);
  const synced = review(cur, mergeShow(cur, imp, { mode: 'sync', spaces: imp.spaces }));
  assert.deepEqual(synced.sections.fixtures.removed.sort(), ['2', '3']);
  assert.deepEqual(synced.errors, []);
});

test('CSV patch: header names, universe/address forms, unknown types as dimmers, groups and plan positions', () => {
  assert.deepEqual(parseCsv('a;b\n"x;1";"say ""hi"""\n'), [['a', 'b'], ['x;1', 'say "hi"']]);
  const csv = 'Channel,Label,Universe,Address,Type,Groups,X,Y\n101,Key L,2,1,Mystery 9000,Keys;Front,1000,500\n102,Key R,,2/2,Dimmer,Keys,3000,500\n103,Back,,1027,,Back,2000,4000\n104,Bad,,600x,,,,\n';
  const imp = readImport({ name: 'patch.csv', buf: Buffer.from(csv), options: { space: 'studio' }, current: blank() });
  const F = imp.show.fixtures;
  assert.deepEqual([F['101'].universe, F['101'].address, F['102'].universe, F['102'].address, F['103'].universe, F['103'].address], [2, 1, 2, 2, 3, 3]);
  assert.equal(F['101'].profile, 'dimmer');
  assert.ok(imp.report.some(l => /Mystery 9000/.test(l)), 'the unknown type is reported');
  assert.ok(imp.report.some(l => /Row 5/.test(l)), 'the bad address is reported');
  assert.deepEqual(imp.show.groups['studio.keys'].members, ['101', '102']);
  assert.ok(F['101'].map.x < F['102'].map.x && F['103'].map.y < F['101'].map.y);
  assert.deepEqual(review(blank(), mergeShow(blank(), imp, { spaces: imp.spaces })).errors, []);
});

test('GDTF: every DMX mode, 16-bit dimmer, colour emitters, CCT range; other attributes held at their default', () => {
  const { id, profile } = gdtfProfile(GDTF_XML);
  assert.equal(id, 'gdtf.acme.parrgbw');
  assert.deepEqual(Object.keys(profile.modes), ['8ch', '1ch']);
  const m = profile.modes['8ch'];
  assert.equal(m.footprint, 8);
  assert.deepEqual(m.slots[0], { param: 'intensity', ch: 1, bits: 16, fine: 2 });
  assert.deepEqual(m.slots.map(s => s.param).slice(1, 5), ['red', 'green', 'blue', 'white']);
  assert.deepEqual([m.slots[5].min, m.slots[5].max], [2800, 6500]);
  assert.deepEqual(m.slots[6], { param: 'x_fans_8', ch: 8, fixed: 128 });
  const imp = readImport({ name: 'par.gdtf', buf: zip({ 'description.xml': GDTF_XML }), current: blank() });
  const show = mergeShow(blank(), imp, {});
  show.spaces.s = { name: 'S', universes: { 1: {} } };
  show.fixtures.p1 = { profile: id, mode: '8ch', space: 's', universe: 1, address: 1 };
  assert.deepEqual(loadShow(show).errors, []);
});

test('Open Fixture Library: modes, fine channels, colour and CCT capabilities', () => {
  const j = { name: 'Bar 4', manufacturerKey: 'acme', availableChannels: {
    Dimmer: { fineChannelAliases: ['Dimmer fine'], capability: { type: 'Intensity' } },
    Red: { capability: { type: 'ColorIntensity', color: 'Red' } }, Green: { capability: { type: 'ColorIntensity', color: 'Green' } },
    CCT: { capability: { type: 'ColorTemperature', colorTemperatureStart: '3200K', colorTemperatureEnd: '5600K' } }, Program: { defaultValue: 0, capability: { type: 'Effect' } } },
    modes: [{ name: '6-channel', shortName: '6ch', channels: ['Dimmer', 'Dimmer fine', 'Red', 'Green', 'CCT', 'Program'] }, { name: '1-channel', channels: ['Dimmer'] }] };
  const { id, profile } = oflProfile(j);
  assert.equal(id, 'ofl.acme.bar_4');
  const m = profile.modes['6ch'];
  assert.equal(m.footprint, 6);
  assert.deepEqual(m.slots[0], { param: 'intensity', ch: 1, bits: 16, fine: 2 });
  assert.deepEqual(m.slots.find(s => s.param === 'cct'), { param: 'cct', ch: 5, min: 3200, max: 5600 });
  assert.equal(m.slots.find(s => s.ch === 6).fixed, 0);
});

test('grandMA2 XML: patch, types, groups, presets, and sequences picked as looks', () => {
  const buf = fs.readFileSync('test/fixtures/mini-ma2.xml');
  const first = readImport({ name: 'mini-ma2.xml', buf, current: blank() });
  assert.equal(first.format, 'ma2');
  assert.ok(first.options.lists.some(l => l.id === '1'));
  assert.equal(Object.keys(first.show.looks).length, 0, 'no sequences picked: no looks');
  assert.ok(first.show.fixtures['1'] && first.show.fixtures['101']);
  assert.deepEqual([first.show.fixtures['101'].universe, first.show.fixtures['101'].address], [2, 1]);
  assert.ok(first.report.some(l => /Unpatched|no DMX address/i.test(l)));
  const imp = readImport({ name: 'mini-ma2.xml', buf, options: { space: 'studio', lists: ['1'] }, current: blank() });
  assert.ok(Object.keys(imp.show.looks).length >= 2, 'labelled cues become looks');
  assert.ok(imp.show.looks['studio.morning']);
  assert.equal(imp.show.looks['studio.morning'].set['1'].intensity, 70);
  assert.ok(imp.show.presets['studio.full'] || Object.values(imp.show.presets).some(p => p.name === 'Full'));
  assert.ok(Object.values(imp.show.groups).some(g => g.members.includes('101')));
  const next = mergeShow(blank(), imp, { mode: 'merge', spaces: imp.spaces });
  assert.deepEqual(review(blank(), next).errors, []);
});

test('grandMA3 XML: patch, RGB profiles, presets, groups, sequences as looks', () => {
  const buf = fs.readFileSync('test/fixtures/mini-ma3.xml');
  const imp = readImport({ name: 'mini-ma3.xml', buf, options: { space: 'stage', lists: ['act_1'] }, current: blank() });
  assert.equal(imp.format, 'ma3');
  assert.ok(imp.show.fixtures['101'] && imp.show.fixtures['11']);
  assert.deepEqual([imp.show.fixtures['101'].universe, imp.show.fixtures['101'].address], [1, 1]);
  assert.deepEqual([imp.show.fixtures['11'].universe, imp.show.fixtures['11'].address], [2, 1]);
  assert.ok(!imp.show.fixtures['103'], 'unpatched left out');
  const spot = Object.values(imp.show.profiles).find(p => /Spot/i.test(p.name));
  assert.ok(spot);
  assert.ok(Object.values(spot.modes)[0].slots.some(s => s.param === 'intensity'));
  assert.ok(Object.values(spot.modes)[0].slots.some(s => s.param === 'red'));
  assert.ok(Object.values(spot.modes)[0].slots.some(s => s.fixed != null), 'pan/tilt held as fixed control');
  assert.ok(imp.show.looks['stage.preset']);
  assert.equal(imp.show.looks['stage.preset'].set['101'].intensity, 100);
  assert.equal(imp.show.looks['stage.preset'].set['11'].intensity, 80);
  assert.ok(imp.show.groups['stage.spots']);
  assert.deepEqual(review(blank(), mergeShow(blank(), imp, { spaces: imp.spaces })).errors, []);
});

test('MVR: fixtures, absolute addresses, modes and positions, with the GDTF types inside the file', () => {
  const scene = `<?xml version="1.0"?><GeneralSceneDescription><Scene><Layers><Layer name="Rig"><ChildList>
    <Fixture name="Key L" uuid="a"><GDTFSpec>par.gdtf</GDTFSpec><GDTFMode>8ch</GDTFMode><FixtureID>201</FixtureID><Addresses><Address break="0">513</Address></Addresses><Matrix>{1,0,0}{0,1,0}{0,0,1}{0,2000,4000}</Matrix></Fixture>
    <GroupObject name="Back"><ChildList><Fixture name="Back 1" uuid="b"><GDTFSpec>par.gdtf</GDTFSpec><GDTFMode>1ch</GDTFMode><FixtureID>202</FixtureID><Addresses><Address break="0">530</Address></Addresses><Matrix>{1,0,0}{0,1,0}{0,0,1}{4000,6000,4000}</Matrix></Fixture></ChildList></GroupObject>
    <Fixture name="No address" uuid="c"><GDTFSpec>par.gdtf</GDTFSpec><FixtureID>203</FixtureID></Fixture>
  </ChildList></Layer></Layers></Scene></GeneralSceneDescription>`;
  const mvr = zip({ 'GeneralSceneDescription.xml': scene, 'par.gdtf': zip({ 'description.xml': GDTF_XML }) });
  assert.equal(detect('rig.mvr', mvr), 'mvr');
  const imp = readImport({ name: 'rig.mvr', buf: mvr, options: { space: 'studio' }, current: blank() });
  const F = imp.show.fixtures;
  assert.deepEqual([F['201'].universe, F['201'].address, F['201'].mode, F['202'].address, F['202'].mode], [2, 1, '8ch', 18, '1ch']);
  assert.equal(F['201'].profile, 'gdtf.acme.parrgbw');
  assert.ok(F['201'].map.x < F['202'].map.x && F['201'].map.y > F['202'].map.y);
  assert.ok(imp.report.some(l => /No address/.test(l)));
  assert.deepEqual(review(blank(), mergeShow(blank(), imp, { spaces: imp.spaces })).errors, []);
});

test('server: export, IMPORT behind the Setup PIN (read, review, apply), history and RESTORE', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-imp-'));
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.copyFileSync('examples/sample-show.qlx.json', showFile);
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false, setupPin: '1234' });
  try {
    const base = `http://127.0.0.1:${s.port}`;
    const post = async (p, body, headers = {}) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
    const ex = await fetch(`${base}/api/show/export`);
    assert.match(ex.headers.get('content-disposition'), /attachment; filename=".*\.qlx\.json"/);
    const exported = await ex.json();
    assert.ok(exported.looks.day);
    const csv = Buffer.from('channel,label,address,type\nn1,New one,1/400,Dimmer\n').toString('base64');
    assert.equal((await post('/api/import/read', { name: 'p.csv', data: csv, options: { space: 'interview' } })).status, 403, 'IMPORT needs the Setup PIN');
    const key = { 'x-qlx-setup': (await post('/api/setup/unlock', { pin: '1234' })).body.key };
    const read = await post('/api/import/read', { name: 'p.csv', data: csv, options: { space: 'interview' } }, key);
    assert.equal(read.body.ok, true, read.body.message);
    assert.equal(read.body.format, 'csv');
    assert.equal(read.body.review.sections.fixtures.counts.added, 1);
    const rv = await post('/api/import/review', { id: read.body.id, mode: 'merge', sections: ['fixtures', 'spaces', 'profiles'] }, key);
    assert.deepEqual(rv.body.review.errors, []);
    const ap = await post('/api/import/apply', { id: read.body.id, mode: 'merge', sections: ['fixtures', 'spaces', 'profiles'] }, key);
    assert.equal(ap.body.ok, true, ap.body.message);
    assert.ok(ap.body.kept, 'a copy was kept before the import');
    assert.ok(s.engine.show.fixtures.n1);
    const hist = (await (await fetch(`${base}/api/show/history`)).json()).items;
    assert.ok(hist.some(h => /before import/.test(h.why)));
    const back = await post('/api/show/restore', { file: ap.body.kept }, key);
    assert.equal(back.body.ok, true, back.body.message);
    assert.equal(s.engine.show.fixtures.n1, undefined, 'RESTORE put the show back as it was');
    assert.equal((await post('/api/show/restore', { file: '../show.qlx.json' }, key)).body.ok, false, 'only files in the history folder');
  } finally { await s.close(); }
});
