// QLX kiosks: a locked-down playback page for one space. The key lives in the access file, never in the show; the
// server fires only what the kiosk lists, in its space, and never on air.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';
import { loadShow } from '../src/look/show.js';

test('show file: a kiosk names a space and items in it; anything else is refused', () => {
  const doc = JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
  doc.kiosks = { lobby: { name: 'Lobby', space: 'interview', items: [{ look: 'day' }, { overlay: 'bg-red' }, { fx: 'win' }], release: true } };
  const ok = loadShow(doc);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.show.kiosks.lobby.items.map(i => `${i.kind}:${i.id}`), ['look:day', 'overlay:bg-red', 'fx:win']);
  doc.kiosks.lobby.items.push({ look: 'flash-on' });
  assert.match(loadShow(doc).errors.join(), /look flash-on is in flash1, not interview/);
  doc.kiosks = { 'bad id!': { space: 'interview' }, x: { space: 'nowhere' } };
  assert.equal(loadShow(doc).errors.length, 2);
});

test('server: key per kiosk, only its items, locked on air, revoke, and the page', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-kiosk-'));
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.copyFileSync('examples/sample-show.qlx.json', showFile);
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  try {
    const base = `http://127.0.0.1:${s.port}`;
    const req = async (p, { body, headers = {} } = {}) => { const r = await fetch(base + p, body ? { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) } : { headers }); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }; };
    // No PIN set yet: the first unlock sets it. Kiosk keys must survive that.
    const key = { 'x-qlx-setup': (await req('/api/setup/unlock', { body: { pin: '2468' } })).body.key };
    const cfg = v => req('/api/command', { body: { cmd: { op: 'config', section: 'kiosks', key: 'lobby', value: v } }, headers: key });
    assert.equal((await cfg({ name: 'Lobby', space: 'interview', items: [{ look: 'flash-on' }] })).body.ok, false, 'an item from another space is refused');
    assert.equal((await cfg({ name: 'Lobby', space: 'interview', items: [{ look: 'day' }, { look: 'night' }, { overlay: 'bg-red' }], release: true })).body.ok, true);
    assert.equal((await req('/api/k/lobby')).status, 403, 'no key');
    assert.equal((await req('/api/kiosk/key', { body: { id: 'lobby' } })).status, 403, 'making a key needs the Setup PIN');
    const made = (await req('/api/kiosk/key', { body: { id: 'lobby' }, headers: key })).body;
    assert.equal(made.ok, true);
    assert.match(made.path, /^\/kiosk\/lobby\?key=/);
    assert.equal(JSON.stringify(s.engine.doc).includes(made.key), false, 'the key is not in the show');
    const k = { 'x-qlx-kiosk': made.key };
    // Installed as an app (an iPad home-screen app has its own storage): the manifest carries the key only when right.
    assert.equal((await req(`/manifest.webmanifest?kiosk=lobby&key=${made.key}`)).body.start_url, made.path);
    assert.equal((await req('/manifest.webmanifest?kiosk=lobby&key=wrong')).body.start_url, '/kiosk/lobby');
    assert.equal((await req('/manifest.webmanifest?kiosk=lobby')).body.name, 'QLX LOBBY');
    assert.equal((await req('/api/k/lobby?key=wrong')).status, 403);
    const st = (await req('/api/k/lobby', { headers: k })).body;
    assert.deepEqual(st.items.map(i => i.name.toLowerCase()), ['day', 'night', 'bg red'].map(n => n.replace(' ', st.items[2].name.toLowerCase().includes('-') ? '-' : ' ')));
    // fire a listed look; an item not listed is refused
    let r = (await req('/api/k/lobby/fire', { body: { kind: 'look', id: 'night' }, headers: k })).body;
    assert.equal(r.ok, true, r.message);
    assert.equal(s.engine.status().interview.look, 'night');
    assert.equal(r.state.items.find(i => i.id === 'night').on, true);
    // the tile that started a fade gets its length and what is left, for the fill (night: 4 s in all)
    const run = r.state.items.find(i => i.id === 'night').run;
    assert.equal(run.ms, 4000);
    assert.ok(run.left > 3000 && run.left <= 4000, `left ${run.left}`);
    assert.equal(r.state.items.find(i => i.id === 'day').run, undefined);
    assert.equal((await req('/api/k/lobby/fire', { body: { kind: 'overlay', id: 'goal' }, headers: k })).body.message, 'NOT ON THIS KIOSK');
    // overlays toggle
    r = (await req('/api/k/lobby/fire', { body: { kind: 'overlay', id: 'bg-red' }, headers: k })).body;
    assert.equal(r.ok, true);
    assert.equal(r.state.items.find(i => i.id === 'bg-red').on, true, 'on from the tap, during its fade-in');
    assert.equal(r.state.items.find(i => i.id === 'bg-red').run.dir, 'in');
    r = (await req('/api/k/lobby/fire', { body: { kind: 'overlay', id: 'bg-red' }, headers: k })).body;
    assert.equal(r.state.items.find(i => i.id === 'bg-red').on, false, 'a second tap turns it off');
    // on air: locked
    s.engine.exec({ op: 'onair', space: 'interview', on: true }, { input: 'test', by: 'test' });
    r = (await req('/api/k/lobby/fire', { body: { kind: 'look', id: 'day' }, headers: k })).body;
    assert.deepEqual([r.ok, r.message], [false, 'ON AIR']);
    assert.equal((await req('/api/k/lobby', { headers: k })).body.onAir, true);
    s.engine.exec({ op: 'onair', space: 'interview', on: false }, { input: 'test', by: 'test' });
    assert.equal((await req('/api/k/lobby/fire', { body: { release: true }, headers: k })).body.ok, true, 'ALL OFF');
    // the page, and revoke
    assert.equal((await req('/kiosk/lobby')).status, 200);
    assert.equal((await req('/api/kiosk/revoke', { body: { id: 'lobby' }, headers: key })).body.ok, true);
    assert.equal((await req('/api/k/lobby', { headers: k })).status, 403, 'revoked at once');
  } finally { await s.close(); }
});
