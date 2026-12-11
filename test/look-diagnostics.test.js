// DIAGNOSTICS: who sent each command (Trigger Log DETAIL), the log kept across a restart, and the exports.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-diag-'));
const showFile = path.join(tmp, 'show.qlx.json');
fs.copyFileSync('examples/sample-show.qlx.json', showFile);
const logFile = path.join(tmp, 'show.log.jsonl');
const OPTS = { show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: logFile, setupPin: '1234' };

const client = s => {
  const base = `http://127.0.0.1:${s.port}`;
  return {
    get: async p => { const r = await fetch(base + p); return { status: r.status, type: r.headers.get('content-type'), disposition: r.headers.get('content-disposition'), text: await r.text() }; },
    post: async (p, body, headers = {}) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })).json(),
  };
};

test('Trigger Log entries carry who sent them; exports and a restart keep them', async () => {
  let s = await startLookServer(OPTS);
  try {
    const { get, post } = client(s);
    const r = await post('/api/command', { cmds: [{ op: 'onair', space: 'interview', on: true }], by: 'panel' },
      { 'x-qlx-operator': encodeURIComponent('LX 1 · Ana'), 'x-qlx-mode': 'run', 'user-agent': 'QLX-Test/1.0' });
    assert.equal(r.ok, true);
    const log = JSON.parse((await get('/api/log?n=50')).text);
    assert.equal(log[0].input, 'SYSTEM');
    assert.match(log[0].message, /^QLX .+ STARTED/);
    const air = log.find(e => e.line.includes('ONAIR'));
    assert.equal(air.space, 'interview');
    assert.deepEqual(air.who, { ip: '127.0.0.1', operator: 'LX 1 · Ana', device: 'QLX-Test/1.0', mode: 'run', setup: false });

    // An input that isn't a web request (OSC) has no who.
    s.handleOsc(Buffer.from('not osc'));
    assert.equal(JSON.parse((await get('/api/log?n=50')).text).at(-1).who, undefined);

    const csv = await get('/api/log/export?format=csv');
    assert.match(csv.type, /text\/csv/);
    assert.match(csv.disposition, /attachment; filename="qlx-trigger-log-.+\.csv"/);
    assert.ok(csv.text.includes(',interview,LX 1 · Ana,127.0.0.1,run,no,QLX-Test/1.0'));

    const all = JSON.parse((await get('/api/diagnostics/export?part=all')).text);
    assert.equal(all.report, 'all');
    assert.equal(all.state.spaces.interview.onAir, true);
    assert.ok(all.health && all.about && Array.isArray(all.warnings) && all.sacn);
    assert.ok(all.log.some(e => e.who?.operator === 'LX 1 · Ana'));
    const overview = JSON.parse((await get('/api/diagnostics/export?part=overview')).text);
    assert.equal(overview.log, undefined);
    assert.equal(overview.sacn, undefined);
    const sacn = JSON.parse((await get('/api/diagnostics/export?part=sacn')).text);
    assert.equal(sacn.state, undefined);
    assert.deepEqual(sacn.sacn, { disabled: true });
  } finally { await s.close(); }

  s = await startLookServer(OPTS);
  try {
    const log = JSON.parse((await client(s).get('/api/log?n=500')).text);
    assert.ok(log.some(e => e.who?.operator === 'LX 1 · Ana'), 'reloaded from disk');
    assert.equal(log.filter(e => e.input === 'SYSTEM').length, 2);
  } finally { await s.close(); }
});

test('operator header: control characters stripped, length capped, bad encoding kept as sent', async () => {
  const s = await startLookServer({ ...OPTS, log: false });
  try {
    const { get, post } = client(s);
    await post('/api/command', { cmds: [{ op: 'onair', space: 'interview', on: false }] }, { 'x-qlx-operator': encodeURIComponent(`a\u0007b${'x'.repeat(80)}`), 'x-qlx-mode': 'bogus' });
    await post('/api/command', { cmds: [{ op: 'onair', space: 'interview', on: false }] }, { 'x-qlx-operator': '%E0%A4%A' });
    const [first, second] = JSON.parse((await get('/api/log?n=50')).text).filter(e => e.line.includes('ONAIR'));
    assert.equal(first.who.operator, `ab${'x'.repeat(38)}`);
    assert.equal(first.who.mode, null);
    assert.equal(second.who.operator, '%E0%A4%A');
  } finally { await s.close(); }
});
