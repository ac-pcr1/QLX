// PALETTES > preset detail (AC, Dec 6): see what a palette holds fixture by fixture and edit one fixture's value in
// place ({ op: 'palvalue' }), without the programmer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-pal-'));
const showFile = path.join(tmp, 'show.qlx.json');
fs.copyFileSync('examples/sample-show.qlx.json', showFile);
const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false, updateCheck: false });
const base = `http://127.0.0.1:${s.port}`;
test.after(() => s.close());
const get = async p => (await fetch(base + p)).json();
const cmd = async c => (await fetch(base + '/api/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cmds: [c] }) })).json();

test('a palette stored by group reads back fixture by fixture', async () => {
  const d = await get('/api/preset?id=key-day');
  assert.equal(d.ok, true);
  const keys = s.engine.show.groups.keys.members;
  assert.deepEqual(d.rows.map(r => r.f).sort(), [...keys].sort());
  assert.ok(d.params.length && d.rows.every(r => d.params.some(p => r.values[p] != null)));
  assert.equal((await get('/api/preset?id=nope')).ok, false);
});

test('editing one fixture changes only that fixture, and is saved', async () => {
  const before = await get('/api/preset?id=key-day');
  const [a, b] = before.rows, p = before.params.find(x => typeof a.values[x] === 'number');
  const v = p === 'cct' ? 3200 : 42;
  const r = await cmd({ op: 'palvalue', id: 'key-day', fixtures: [a.f], param: p, value: v });
  assert.equal(r.ok, true, r.message);
  const after = await get('/api/preset?id=key-day');
  assert.equal(after.rows.find(x => x.f === a.f).values[p], v);
  assert.equal(after.rows.find(x => x.f === b.f).values[p], b.values[p], 'the other fixtures keep their value');
  const saved = JSON.parse(fs.readFileSync(showFile, 'utf8')).presets['key-day'].values;
  assert.equal(saved[a.f][p], v, 'written to the show file against the fixture');
});

test('blank takes a value out; * takes a fixture out; bad edits are refused', async () => {
  const d = await get('/api/preset?id=key-day');
  const f = d.rows[d.rows.length - 1].f, p = d.params[0];
  assert.equal((await cmd({ op: 'palvalue', id: 'key-day', fixtures: [f], param: p, value: null })).ok, true);
  assert.equal((await get('/api/preset?id=key-day')).rows.find(r => r.f === f)?.values[p], undefined);
  assert.equal((await cmd({ op: 'palvalue', id: 'key-day', fixtures: [f], param: '*', value: null })).ok, true);
  assert.ok(!(await get('/api/preset?id=key-day')).rows.some(r => r.f === f));
  assert.equal((await cmd({ op: 'palvalue', id: 'key-day', fixtures: ['nope'], param: p, value: 1 })).ok, false);
  assert.equal((await cmd({ op: 'palvalue', id: 'key-day', fixtures: [d.rows[0].f], param: 'intensity', value: 500 })).ok, false);
});

test('the PALETTES page opens the detail and edits with palvalue', async () => {
  const edit = await (await fetch(base + '/look/edit.js')).text(), css = await (await fetch(base + '/look/look.css')).text();
  assert.match(edit, /\/api\/preset\?id=/);
  assert.match(edit, /op: 'palvalue'/);
  assert.match(edit, /if \(selectedFixtures\(\)\.size\) Q\.line\(palRef\(id\)\); else Q\.render\(\);/, 'a tap applies only with fixtures selected');
  assert.match(css, /\.palsplit\.open\{display:grid/);
});
