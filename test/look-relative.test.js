import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse } from '../src/look/cli/parse.js';
import { printCommand } from '../src/look/cli/print.js';
import { checkCommand } from '../src/look/commands.js';
import { LookEngine } from '../src/look/engine.js';
import { startLookServer } from '../src/look/server.js';
import { loadShowFile } from '../src/look/showfile.js';

const sample = 'examples/sample-show.qlx.json';
const { show } = loadShowFile(sample);
const ctx = { space: 'interview', mode: 'edit', selection: ['fix:fill'] };

test('proportional intensity parses and prints distinctly from point and absolute levels', () => {
  for (const [line, level, canonical] of [
    ['AT +5%', { relPercent: 5 }, 'AT +5%'],
    ['@-2%', { relPercent: -2 }, 'AT -2%'],
    ['A+.25%', { relPercent: 0.25 }, 'AT +0.25%'],
    ['INTENSITY -0%', { relPercent: 0 }, 'AT +0%'],
    ['AT +0.0000000001%', { relPercent: 0.0000000001 }, 'AT +0.0000000001%'],
    ['AT +5', { rel: 5 }, 'AT +5'],
    ['AT -2', { rel: -2 }, 'AT -2'],
    ['AT 50', 50, 'AT 50'],
  ]) {
    const result = parse(line, ctx, show);
    assert.ok(result.ok, `${line}: ${result.message}`);
    const [cmd] = result.commands;
    assert.deepEqual(cmd.values.intensity, level);
    assert.equal(checkCommand(show, cmd), null);
    assert.equal(result.echo, `FIX fill ${canonical}`);
    assert.deepEqual(parse(printCommand(show, cmd, ctx), ctx, show).commands, [cmd]);
  }
  for (const relPercent of [Number.MAX_VALUE, Number.MIN_VALUE, -1.1234567891234567]) {
    const [cmd] = parse('AT +0%', ctx, show).commands;
    cmd.values.intensity.relPercent = relPercent;
    assert.deepEqual(parse(printCommand(show, cmd, ctx), ctx, show).commands, [cmd]);
  }
});

test('proportional syntax requires a signed finite percent and applies only to intensity layer edits', () => {
  for (const line of ['AT 5%', 'AT +5%%', 'AT + 5%', 'AT -Infinity%', `AT +${'9'.repeat(310)}%`,
    'CCT +5%', 'GM +5%', 'LOOK day CHANNEL fill AT -2%']) {
    assert.equal(parse(line, ctx, show).ok, false, line);
  }
  const [cmd] = parse('AT +5%', ctx, show).commands;
  for (const intensity of [{ relPercent: Infinity }, { relPercent: '5' }, { relPercent: 5, rel: 2 }]) {
    assert.match(checkCommand(show, { ...cmd, values: { intensity } }), /relPercent/);
  }
  assert.match(checkCommand(show, { ...cmd, values: { cct: { relPercent: 5 } } }), /only for intensity/);
});

test('proportional intensity scales each selected fixture through the active layer and clamps', () => {
  let now = 100_000;
  const engine = new LookEngine(show, { now: () => now });
  const selection = ['group:talent', '-group:backs', 'fix:work', 'fix:flash1-key'];
  const run = (line, targets = selection) => {
    const parsed = parse(line, { ...ctx, selection: targets }, show);
    assert.ok(parsed.ok, parsed.message);
    for (const cmd of parsed.commands) { const result = engine.exec(cmd); assert.ok(result.ok, result.message); }
  };
  const read = (...fixtures) => fixtures.map(id => engine.resolved(now, { preview: true })[show.fixtures[id].space][id].intensity);

  run('TAKE LOOK day TIME 0');
  run('SPACE flash1 TAKE LOOK flash-on TIME 0');
  run('MANUAL AT 20', ['fix:fill']);
  run('AT +25% TIME 2');
  assert.deepEqual(read('key-l', 'fill', 'work', 'back-l', 'flash1-key'), [75, 20, 0, 70, 80]);
  now += 1_000;
  assert.deepEqual(read('key-l', 'fill', 'work', 'back-l', 'flash1-key'), [84.375, 22.5, 0, 70, 90]);
  // Reapply before the fade is done: it scales the currently interpolated values, not the old targets.
  run('AT -20%');
  assert.deepEqual(read('key-l', 'fill', 'work', 'back-l', 'flash1-key'), [67.5, 18, 0, 70, 72]);
  run('AT +100%');
  assert.deepEqual(read('key-l', 'fill', 'work', 'back-l', 'flash1-key'), [100, 36, 0, 70, 100]);
  run('AT -125%');
  assert.deepEqual(read('key-l', 'fill', 'work', 'back-l', 'flash1-key'), [0, 0, 0, 70, 0]);

  run('GM 50');
  run('MANUAL AT -50%', ['fix:fill', 'fix:back-l']);
  assert.deepEqual(engine.rt('interview').manual.filter(e => e.p === 'intensity').map(e => [e.f, e.v]),
    [['fill', 10], ['back-l', 35]], 'Manual resolves below Programmer and before GM');
  assert.deepEqual(read('fill', 'back-l'), [0, 17.5]);
  run('AT +5', ['fix:fill']);
  assert.equal(engine.rt('interview').programmer.at(-1).v, 5, 'plain signed AT is still a point nudge and can lift zero');
  run('TAKE OVERLAY goal');
  run('AT -25%', ['fix:bg-1']);
  assert.equal(engine.rt('interview').programmer.at(-1).v, 75, 'scales the active 100% overlay before GM, not the 50% look');
});

test('Library channel selection feeds proportional AT in the bar without editing stored levels', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qlx-relative-'));
  let server;
  t.after(async () => { await server?.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const showFile = path.join(dir, 'show.qlx.json');
  await fs.copyFile(sample, showFile);
  server = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0,
    sacn: false, tsl: false, log: false, quiet: true });
  const origin = `http://127.0.0.1:${server.port}`;
  const command = async fields => (await fetch(`${origin}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client: 'relative-test', ...fields }) })).json();
  assert.ok((await command({ line: 'TAKE LOOK day TIME 0' })).ok);
  const opened = await command({ line: 'LOOK day' });
  const { show: { seq } } = await (await fetch(`${origin}/api/look`)).json();
  const scope = { expectedOpen: opened.bar.openRevision, expectedShow: seq };
  const selection = await command({ ...scope, librarySelection: { space: 'interview', kind: 'look', id: 'day', fixtures: ['key-r', 'fill'] } });
  assert.deepEqual(selection.bar.targets, ['fix:key-r', 'fix:fill']);
  const before = structuredClone(server.engine.doc);
  const changed = await command({ line: 'AT +20%', mode: 'edit', ...scope });
  assert.ok(changed.ok, changed.message);
  assert.equal(changed.echo, 'FIX key-r + FIX fill AT +20%');
  assert.deepEqual(server.engine.rt('interview').programmer.map(({ f, p, v }) => [f, p, v]),
    [['key-r', 'intensity', 90], ['fill', 'intensity', 48]]);
  assert.deepEqual(server.engine.doc, before);
});
