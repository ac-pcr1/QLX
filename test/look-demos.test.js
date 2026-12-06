// Demo shows and a first start with no show (AC, Dec 6): OPEN DEMO… opens a copy; the current show goes to
// HISTORY first. With no show given, the web UI offers the demos or an empty show, without the Setup PIN.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';
import { listDemos, describe } from '../src/look/demos.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-demo-'));
const ex = path.join(tmp, 'examples'), shows = path.join(tmp, 'shows');
fs.mkdirSync(ex);
const sample = JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
fs.writeFileSync(path.join(ex, 'studio.qlx.json'), JSON.stringify({ ...sample, name: 'Demo: Studio', _about: 'Demo show: studio. Two spaces and a key light rig. More text.' }));
const base = { shows, examples: ex, port: 0, host: '127.0.0.1', quiet: true, sacn: false, tsl: false, rosstalk: 0, closures: 0, osc: 0, log: false, updateCheck: false, setupPin: '1234' };

test('the demo list reads each show: name, one line, counts', () => {
  const [d] = listDemos(ex);
  assert.equal(d.id, 'studio'); assert.equal(d.name, 'Studio');
  assert.equal(d.description, 'Two spaces and a key light rig.');
  assert.ok(d.fixtures > 0 && d.looks > 0);
  assert.equal(describe({ _about: 'Demo show: x. Hello there. Second.' }), 'Hello there.');
});

test('first start: no PIN to open a demo or make an empty show; after that OPEN DEMO needs Setup', async () => {
  const s = await startLookServer(base);
  const url = `http://127.0.0.1:${s.port}`;
  const j = async (m, p, b) => (await fetch(url + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined })).json();
  try {
    assert.equal((await j('GET', '/api/look')).show.firstStart, true);
    const list = await j('GET', '/api/demos');
    assert.equal(list.firstStart, true); assert.deepEqual(list.items.map(x => x.id), ['studio']);
    assert.equal(list.items[0].file, undefined, 'no file paths');
    assert.match((await j('POST', '/api/show/new', { name: 'Chapel' })).message, /NAME THE SPACE/);
    const n = await j('POST', '/api/show/new', { name: 'Chapel', space: 'Nave' });
    assert.equal(n.ok, true, n.message);
    assert.equal((await j('GET', '/api/look')).show.firstStart, false, 'an empty show with a name is no longer a first start');
    assert.equal((await j('POST', '/api/show/demo', { id: 'studio' })).message, 'SETUP LOCKED');
    const { key } = await j('POST', '/api/setup/unlock', { pin: '1234' });
    const o = await fetch(url + '/api/show/demo', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qlx-setup': key }, body: JSON.stringify({ id: 'studio' }) }).then(r => r.json());
    assert.equal(o.ok, true, o.message);
    assert.equal(s.engine.doc.name, 'Demo: Studio');
    assert.equal(o.kept, null, 'an empty show has nothing to keep');
    const o2 = await fetch(url + '/api/show/demo', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qlx-setup': key }, body: JSON.stringify({ id: 'studio' }) }).then(r => r.json());
    assert.ok(o2.ok && o2.kept, 'a show with fixtures goes to HISTORY first');
    assert.equal((await j('POST', '/api/show/demo', { id: 'nope' })).message, 'SETUP LOCKED');
  } finally { await s.close(); }
});

test('web: OPEN DEMO… on SETUP > SHOW, and the first-start dialog', async () => {
  const app = fs.readFileSync('public/look/app.js', 'utf8'), setup = fs.readFileSync('public/look/setup.js', 'utf8');
  assert.match(setup, /onclick: \(\) => Q\.demos\(\) \}, 'OPEN DEMO…'/);
  assert.match(app, /if \(Q\.show\.firstStart && !session\.get\('qlx\.firstStartSeen'\)\)/);
  assert.match(app, /'\/api\/show\/new', \{ name: showName\.value, space: spaceName\.value \}/);
});
