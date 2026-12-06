// QLX look engine: RossTalk and closures in, sACN out (fixed rate, priorities, sync), the trigger log,
// and the headless runner end to end.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { loadShowFile } from '../src/look/showfile.js';
import { LookEngine } from '../src/look/engine.js';
import { rossTalkCommand, handleRossTalkLine, handleClosureInput } from '../src/look/triggers.js';
import { SacnOutput, allFrames } from '../src/look/output.js';
import { parsePacket, multicastAddress } from '../src/sacn.js';

const { show } = loadShowFile('examples/sample-show.qlx.json');
const rig = () => { let t = 5000; const e = new LookEngine(show, { now: () => t }); return { e, at: ms => { t = 5000 + ms; } }; };

test('RossTalk: GPI, mapped text (case sensitive) and built-in verbs (not)', () => {
  assert.deepEqual(rossTalkCommand(show, 'GPI 2').cmd, { op: 'fire', space: 'interview', look: 'night' });
  assert.deepEqual(rossTalkCommand(show, 'GPI 02').cmd, { op: 'fire', space: 'interview', look: 'night' });
  assert.equal(rossTalkCommand(show, 'GPI 40').error, 'GPI 40 NOT MAPPED');
  assert.equal(rossTalkCommand(show, 'macro on INTERVIEW-DAY').cmd.look, 'day');
  assert.equal(rossTalkCommand(show, 'macro on interview-day').error, 'UNMAPPED');
  assert.deepEqual(rossTalkCommand(show, 'look interview day').cmd, { op: 'fire', space: 'interview', look: 'day' });
  assert.deepEqual(rossTalkCommand(show, 'OVERLAY interview bg-red OFF').cmd, { op: 'overlay', space: 'interview', overlay: 'bg-red', on: false });
  assert.deepEqual(rossTalkCommand(show, 'HIT interview goal').cmd, { op: 'overlay', space: 'interview', overlay: 'goal', on: true });
  assert.deepEqual(rossTalkCommand(show, 'RELEASE ALL').cmd, { op: 'release', space: 'all' });
  assert.deepEqual(rossTalkCommand(show, 'PANIC all').cmd, { op: 'panic', space: 'all', on: true });
  assert.deepEqual(rossTalkCommand(show, 'SAFE interview OFF').cmd, { op: 'panic', space: 'interview', on: false });
  assert.deepEqual(rossTalkCommand(show, 'GM interview 40 TIME 2').cmd, { op: 'gm', space: 'interview', level: 40, time: 2 });
  assert.deepEqual(rossTalkCommand(show, 'BLACKOUT flash1').cmd, { op: 'blackout', space: 'flash1', on: true });
  assert.equal(rossTalkCommand(show, '  '), null);
});

test('the trigger log keeps every input: what came in, from whom, and what it did', () => {
  const { e } = rig();
  handleRossTalkLine(e, 'GPI 1', 'rosstalk 10.0.0.5');
  handleRossTalkLine(e, 'GPI 77', 'rosstalk 10.0.0.5');
  handleRossTalkLine(e, 'LOOK interview nope', 'rosstalk 10.0.0.5');
  assert.deepEqual(e.log.map(l => [l.input, l.by, l.ok, l.message]), [
    ['GPI 1', 'rosstalk 10.0.0.5', true, 'TAKE DAY'],
    ['GPI 77', 'rosstalk 10.0.0.5', false, 'GPI 77 NOT MAPPED'],
    ['RossTalk "LOOK interview nope"', 'rosstalk 10.0.0.5', false, 'NO LOOK "NOPE"'],
  ]);
  assert.equal(e.rt('interview').base.look, 'day');
});

test('closures: close fires, open fires onOpen', () => {
  const { e } = rig();
  handleClosureInput(e, 1, 'close');
  assert.equal(e.rt('flash1').base.look, 'flash-on');
  handleClosureInput(e, 1, 'open');
  assert.equal(e.rt('flash1').base.look, null);
  assert.equal(handleClosureInput(e, 9, 'close').ok, false);
});

test('sACN out: every owned universe each frame, at its priority, tagged for sync, then one sync packet', () => {
  const sent = [];
  const sock = { send: (buf, port, addr, cb) => { sent.push({ buf, port, addr }); cb?.(); }, close() {} };
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'day', fade: 0 });
  at(10);
  const out = new SacnOutput({ show, socket: sock, frame: () => allFrames(show, e.resolved()) });
  out.tick(); out.tick();
  // per frame: universe 6 (synced), sync packet for 6, universe 8 (no sync)
  assert.equal(sent.length, 6);
  const data = sent.filter(s => s.buf.length === 638).map(s => ({ ...parsePacket(s.buf), addr: s.addr, port: s.port }));
  const u6 = data.filter(p => p.universe === 6);
  assert.equal(u6.length, 2);
  assert.equal(u6[0].priority, 150);
  assert.equal(u6[0].syncAddress, 6);
  assert.equal(u6[0].addr, multicastAddress(6));
  assert.equal(u6[0].port, 5568);
  assert.equal(u6[1].sequence, (u6[0].sequence + 1) & 0xff);
  assert.equal(u6[0].data[8], 179, 'back-l at 70 %');
  assert.equal(data.find(p => p.universe === 8).syncAddress, 0);
  const syncs = sent.filter(s => s.buf.length === 49);
  assert.equal(syncs.length, 2);
  assert.equal(syncs[0].buf.readUInt32BE(18), 8);   // VECTOR_ROOT_E131_EXTENDED
  assert.equal(syncs[0].buf.readUInt32BE(40), 1);   // VECTOR_E131_EXTENDED_SYNCHRONIZATION
  assert.equal(syncs[0].buf.readUInt16BE(45), 6);
  sent.length = 0;
  out.stop();
  assert.equal(sent.filter(s => parsePacket(s.buf)?.terminated).length, 6, 'stream terminated three times per universe');
});

test('headless runner: --check, then RossTalk in over TCP and the state saved on the way out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-'));
  const chk = spawn(process.execPath, ['src/look/headless.js', '--show=examples/sample-show.qlx.json', '--check']);
  let txt = ''; chk.stdout.on('data', d => { txt += d; });
  assert.equal(await new Promise(r => chk.on('exit', r)), 0);
  assert.match(txt, /OK \(2 spaces, 10 fixtures/);

  const port = 20000 + Math.floor(Math.random() * 20000);
  const state = path.join(dir, 'state.json'), log = path.join(dir, 'log.jsonl');
  const p = spawn(process.execPath, ['src/look/headless.js', '--show=examples/sample-show.qlx.json', `--rosstalk=${port}`, '--closures=0', '--no-sacn', `--state=${state}`, `--log=${log}`]);
  let out = ''; p.stdout.on('data', d => { out += d; });
  for (let i = 0; i < 50 && !/QLX headless/.test(out); i++) await new Promise(r => setTimeout(r, 100));
  await new Promise((res, rej) => { const s = net.connect(port, '127.0.0.1', () => { s.end('GPI 2\r\nHIT interview goal\r\n'); res(); }); s.on('error', rej); });
  for (let i = 0; i < 50 && !/HIT GOAL/.test(out); i++) await new Promise(r => setTimeout(r, 100));
  p.kill('SIGTERM');
  await new Promise(r => p.on('exit', r));
  const st = JSON.parse(fs.readFileSync(state, 'utf8'));
  assert.equal(st.spaces.interview.base.look, 'night');
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(lines.map(l => l.input), ['GPI 2', 'RossTalk "HIT interview goal"']);
  fs.rmSync(dir, { recursive: true, force: true });
});
