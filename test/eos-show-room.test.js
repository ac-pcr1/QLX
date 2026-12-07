// One import from an Eos CSV export + the same show's .asc: looks from macros and presets, and the viewer room from
// Augment3d positions, saved as the show's viewer pack. The plan editor under /viewer/room/ saves back in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eosMacros, macroLooks } from '../src/look/eos/macros.js';
import { readImport, detect } from '../src/look/importers.js';
import { writePack, readRoom } from '../src/look/viewer-room.js';
import { startLookServer } from '../src/look/server.js';

const CSV = fs.readFileSync(new URL('./fixtures/mini-eos.csv', import.meta.url));
const patch = (ch, addr, label, pos) => [`$Patch ${ch} 1 ${addr} 1 1`, '   $$Pers Dimmer', `   Text ${label}`,
  ...(pos ? [`   $$Position ${pos.join(' ')}`, '   $$Orientation 30 0 0', '   $$Data BeamAngle 26'] : []), ''];
const ASC = ['Ident 3:0', 'Manufacturer ETC', 'Console Eos', '$$Format 3.20', '$$Title Mini Hall', 'Clear All', '',
  ...patch(1, 1, 'Key left', [-3, -2, 5]), ...patch(2, 2, 'Key right', [3, -2, 5]),
  '$Group 1', '   Text Front', '   $$ChanList 1 2', '',
  '$MacroDef 70', '   Text Morning', '   $$MacroContents Group 1 Color_Palette 1 Time 3 <Enter>', '',
  '$MacroDef 71', '   Text Go', '   $$MacroContents Go_To_Cue 1 <Enter>', ''].join('\r\n');

test('macros that recall palettes become looks; other macros are left alone', () => {
  const M = eosMacros(ASC);
  assert.deepEqual(M.map(m => [m.id, m.label]), [['70', 'Morning'], ['71', 'Go']]);
  assert.deepEqual(macroLooks(M), [{ name: 'Morning', palettes: ['CP 1'], group: '1', fade: 3, from: 'macro 70' }]);
  assert.equal(macroLooks(M, { groups: false })[0].group, undefined, 'whole palette: no group');
});

test('an Eos CSV export and its .asc read as one import', () => {
  assert.equal(detect('show.csv', CSV), 'eoscsv');
  const imp = readImport({ name: 'show.csv', buf: CSV, files: [{ name: 'show.asc', buf: Buffer.from(ASC) }], options: { space: 'hall' }, current: null });
  assert.equal(imp.format, 'eoscsv');
  assert.equal(imp.label, 'Eos CSV export + ASCII');
  assert.deepEqual(imp.options.looks.map(L => [L.id, L.from]), [['morning', 'macro 70'], ['home', 'preset 999']]);
  assert.deepEqual(imp.options.picked, ['morning'], 'a preset named home is not picked');
  assert.ok(imp.show.looks.morning);
  assert.ok(imp.asc, 'the .asc text comes back for the room');
  const again = readImport({ name: 'show.csv', buf: CSV, files: [{ name: 'show.asc', buf: Buffer.from(ASC) }], options: { space: 'hall', looks: ['home'] }, current: null });
  assert.ok(again.show.looks.home && !again.show.looks.morning, 'READ AGAIN with the looks ticked');
  assert.throws(() => readImport({ name: 'a.csv', buf: CSV, files: [{ name: 'b.csv', buf: CSV }], options: {}, current: null }), /only an Eos CSV export/);
});

test('writePack keeps the files it replaces in .prev', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-pack-'));
  writePack(dir, { room: { v: 1 }, rig: { a: 1 }, glb: Buffer.from('one') });
  writePack(dir, { room: { v: 2 }, rig: { a: 2 }, glb: Buffer.from('two') });
  assert.deepEqual(readRoom(dir), { v: 2 });
  assert.deepEqual(readRoom(path.join(dir, '.prev')), { v: 1 });
  assert.equal(fs.readFileSync(path.join(dir, '.prev', 'model.glb'), 'utf8'), 'one');
  assert.equal(readRoom(path.join(dir, 'none')), null);
});

const start = async (tmp, extra = {}) => {
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.copyFileSync('examples/sample-show.qlx.json', showFile);
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false, setupPin: '1234', viewerPack: '', ...extra });
  const base = `http://127.0.0.1:${s.port}`;
  const post = async (p, body, headers = {}) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const get = p => fetch(base + p, { redirect: 'manual' });
  return { s, base, post, get, showFile };
};
const files = [{ name: 'show.csv', data: CSV.toString('base64') }, { name: 'show.asc', data: Buffer.from(ASC).toString('base64') }];

test('server: import .csv + .asc builds the show and its viewer pack; EDIT ROOM saves back in place', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-room-'));
  const { s, post, get } = await start(tmp);
  try {
    const key = { 'x-qlx-setup': (await post('/api/setup/unlock', { pin: '1234' })).body.key };
    const read = await post('/api/import/read', { files, options: { space: 'hall' } }, key);
    assert.equal(read.body.ok, true, read.body.message);
    assert.equal(read.body.format, 'eoscsv');
    assert.equal(read.body.room.placed, 2);
    assert.equal(read.body.room.replaces, null);
    assert.equal(read.body.asc, undefined, 'the .asc stays on the server');
    const ap = await post('/api/import/apply', { id: read.body.id, mode: 'new', spaceName: 'Hall', showName: 'Mini Hall' }, key);
    assert.equal(ap.body.ok, true, ap.body.message);
    assert.equal(ap.body.viewer.ok, true, ap.body.viewer.message);
    assert.equal(ap.body.viewer.fixtures, 2);
    const pack = path.join(tmp, 'show.viewer');
    for (const f of ['room.json', 'rig.json', 'model.glb']) assert.ok(fs.existsSync(path.join(pack, f)), f);
    const vw = await (await get('/api/viewer')).json();
    assert.deepEqual([vw.room, vw.roomFile, vw.glbOnly], [true, true, false]);
    assert.ok(vw.pack, 'the viewer uses the new pack with no flags');
    const room = (await (await get('/api/viewer/room')).json()).room;
    assert.equal(room.spaces[0].id, 'hall');
    assert.equal((await post('/api/viewer/room', { room })).status, 403, 'SAVE needs the Setup PIN');
    const saved = await post('/api/viewer/room', { room }, key);
    assert.equal(saved.body.ok, true, saved.body.message);
    assert.ok(fs.existsSync(path.join(pack, '.prev', 'room.json')), 'old files kept');
    assert.equal((await post('/api/viewer/room', { room: { spaces: 'x' } }, key)).body.ok, false);
    // the plan editor's files, and nothing else from tools/
    assert.equal((await get('/viewer/room/editor/')).status, 200);
    assert.equal((await get('/viewer/room/editor/editor.js')).status, 200);
    assert.equal((await get('/viewer/room/eos.js')).status, 200);
    assert.equal((await get('/viewer/room/room-pack.js')).status, 404);
    assert.equal((await get('/viewer/room/editor/serve.js')).status, 404);
    assert.equal((await get('/viewer/room/../../package.json')).status, 404);
    assert.equal((await get('/viewer/room')).headers.get('location'), '/viewer/room/editor/');
  } finally { await s.close(); }
});

test('server: with the viewer off, the import builds the show only', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-room-'));
  const { s, post, get } = await start(tmp, { viewer: false });
  try {
    const key = { 'x-qlx-setup': (await post('/api/setup/unlock', { pin: '1234' })).body.key };
    const read = await post('/api/import/read', { files, options: { space: 'hall' } }, key);
    assert.equal(read.body.ok, true, read.body.message);
    assert.equal(read.body.room, null);
    const ap = await post('/api/import/apply', { id: read.body.id, mode: 'new', spaceName: 'Hall' }, key);
    assert.equal(ap.body.ok, true, ap.body.message);
    assert.equal(ap.body.viewer, null);
    assert.equal(fs.existsSync(path.join(tmp, 'show.viewer')), false);
    assert.equal((await get('/viewer/room/editor/')).status, 404);
    assert.equal((await (await get('/api/viewer/room')).json()).ok, false);
  } finally { await s.close(); }
});
