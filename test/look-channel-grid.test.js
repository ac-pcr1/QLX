import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qlx-grid-'));
  const file = path.join(dir, 'show.qlx.json');
  await fs.copyFile(new URL('../examples/sample-show.qlx.json', import.meta.url), file);
  const server = await startLookServer({ show: file, host: '127.0.0.1', port: 0, rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, viewer: false, quiet: true, log: false });
  t.after(async () => { await server.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.port}`;
  const get = path => fetch(base + path).then(r => r.json());
  const command = (...cmds) => fetch(base + '/api/command', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cmds }) }).then(r => r.json());
  return { base, get, command };
}

test('re-record guards against stale and on-air writes and makes a single undoable change', async t => {
  const { get, command } = await fixture(t);
  const space = 'interview';
  const { revision } = await get('/api/library?kind=look&id=day');
  const initial = await get('/api/show');
  const changes = [{ fixture: 'key-l', level: 0 }, { fixture: 'work', level: 42 }];
  const save = { op: 'lookchannel', kind: 'look', id: 'day', space, revision, changes };
  assert.equal((await command({ ...save, revision: 'previous-server:1' })).conflict, 'revision');
  assert.equal((await command(save, { op: 'fire', look: 'day', space })).ok, false);
  assert.equal((await command({ ...save, changes: [...changes, { fixture: 'flash1-key', level: 80 }] })).ok, false);
  assert.equal((await command({ ...save, changes: [...changes, { fixture: 'work', level: null }] })).ok, false, 'duplicate');
  assert.equal((await command({ ...save, changes: [changes[0], { fixture: 'work', level: null }] })).ok, false, 'late failure');
  assert.deepEqual(await get('/api/show'), initial, 'a failed batch never partially changes the document');
  assert.equal((await command({ op: 'fire', look: 'day', space }, { op: 'onair', space, on: true })).ok, true);
  assert.equal((await command(save)).conflict, 'onAir', 'tally changed after review');
  assert.equal((await command({ ...save, confirmedOnAir: true })).ok, true);
  const updated = await get('/api/show');
  assert.deepEqual(updated.looks.day.set, { ...initial.looks.day.set, 'key-l': { intensity: 0 }, work: { intensity: 42 } });
  assert.deepEqual(updated.looks.night, initial.looks.night);
  assert.deepEqual(updated.presets, initial.presets);
  assert.deepEqual((await get('/api/layers?space=interview')).programmer, []);
  assert.equal((await get('/api/state')).spaces.interview.look, 'day');
  assert.equal((await command({ ...save, confirmedOnAir: true })).conflict, 'revision', 'retries with the old revision fail closed');
  assert.equal((await command({ op: 'undo' })).ok, true);
  assert.deepEqual(await get('/api/show'), initial);
});

test('Programmer context shows held runtime entries without Manual or grand master', async t => {
  const { base, get, command } = await fixture(t);
  const space = 'interview';
  for (const cmd of [
    { op: 'fire', look: 'day', fade: 0 },
    { op: 'onair', on: true },
    { op: 'set', layer: 'manual', targets: ['fix:key-l', 'fix:key-r'], values: { intensity: 10 } },
    { op: 'set', layer: 'programmer', targets: ['fix:key-l'], values: { intensity: 55, cct: 4300 } },
    { op: 'gm', level: 50 },
  ]) assert.equal((await command({ space, ...cmd })).ok, true);
  const { show } = await get('/api/look');
  assert.deepEqual(show.fixtures['key-l'].ranges.cct, [2700, 6500]);
  assert.deepEqual(show.fixtures.fill.ranges.cct, [3200, 5600]);
  const live = (await get('/api/levels?space=interview')).spaces.interview.i;
  assert.equal(live[show.spaces[0].fixtures.indexOf('key-l')], 5);
  const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws');
  const preview = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.close(); reject(new Error('No Programmer frame')); }, 2000);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'levels', spaces: [space], programmer: true }));
    ws.onmessage = event => {
      const m = JSON.parse(event.data);
      if (m.type !== 'programmerLevels') return;
      clearTimeout(timer); ws.close(); resolve(m.spaces[space]);
    };
  });
  assert.equal(preview['key-l'].intensity, 55);
  assert.equal(preview['key-l'].cct, 4300);
  assert.equal(preview['key-r'].intensity, 75);
});
