// QLX look engine: RECORD SAFE / UPDATE SAFE, the programmer as a space's work lights (the WORK LIGHTS button).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadShowFile } from '../src/look/showfile.js';
import { loadShow } from '../src/look/show.js';
import { LookEngine } from '../src/look/engine.js';
import { checkCommand } from '../src/look/commands.js';
import { parse } from '../src/look/cli/parse.js';
import { printCommand } from '../src/look/cli/print.js';
import { previewLine } from '../src/look/cli/preview.js';

const ctx = { space: 'interview', mode: 'edit', selection: [], open: null };
function rig(edit) {
  const { doc } = loadShowFile('examples/sample-show.qlx.json');
  edit?.(doc);
  const { show, doc: d } = loadShow(doc);
  let t = 1_000_000;
  const e = new LookEngine(show, { now: () => t, doc: d });
  const run = cmd => e.exec({ space: 'interview', ...cmd });
  const set = (targets, values) => run({ op: 'set', layer: 'programmer', targets, values });
  return { e, run, set, at: ms => { t = 1_000_000 + ms; } };
}
const safeOf = e => e.doc.spaces.interview.safe;

test('parse: RECORD SAFE, UPDATE SAFE, REPLACE and a selection on the line; print gives the line back', () => {
  const { show } = loadShowFile('examples/sample-show.qlx.json');
  const one = line => { const p = parse(line, ctx, show); assert.equal(p.ok, true, `${line}: ${p.message}`); return p.commands; };
  assert.deepEqual(one('RECORD SAFE'), [{ op: 'record', space: 'interview', kind: 'safe', mode: 'record' }]);
  assert.deepEqual(one('UPDATE SAFE'), [{ op: 'record', space: 'interview', kind: 'safe', mode: 'update' }]);
  assert.deepEqual(one('RECORD SAFE REPLACE'), [{ op: 'record', space: 'interview', kind: 'safe', mode: 'record', replace: true }]);
  const [withSel] = one('GROUP keys RECORD SAFE');
  assert.deepEqual(withSel.targets, ['group:keys']);
  assert.equal(parse('UPDATE SAFE REPLACE', ctx, show).ok, false);
  assert.equal(parse('RECORD SAFE STAGE', ctx, show).ok, false);
  for (const cmd of [...one('RECORD SAFE'), ...one('UPDATE SAFE'), ...one('RECORD SAFE REPLACE')]) {
    assert.deepEqual(parse(printCommand(show, cmd, ctx), ctx, show).commands, [cmd]);
  }
});

test('checkCommand: a safe record needs record or update, and good targets', () => {
  const { show } = loadShowFile('examples/sample-show.qlx.json');
  assert.equal(checkCommand(show, { op: 'record', space: 'interview', kind: 'safe', mode: 'record' }), null);
  assert.match(checkCommand(show, { op: 'record', space: 'interview', kind: 'safe', mode: 'stage' }), /mode/);
  assert.match(checkCommand(show, { op: 'record', space: 'nowhere', kind: 'safe', mode: 'record' }), /no space/);
  assert.match(checkCommand(show, { op: 'record', space: 'interview', kind: 'safe', mode: 'record', targets: ['nope'] }), /bad target/);
});

test('RECORD SAFE: asks REPLACE over existing work lights, then the programmer is all SAFE brings up', () => {
  const { e, run, set, at } = rig();
  assert.ok(safeOf(e).work, 'the sample show starts with group WORK as its work lights');
  set(['fix:key-l'], { intensity: 40 });
  const asked = run({ op: 'record', kind: 'safe', mode: 'record' });
  assert.equal(asked.ok, false);
  assert.equal(asked.ask.options[0].cmd.replace, true);
  assert.ok(safeOf(e).work, 'nothing changes until REPLACE');
  const r = run(asked.ask.options[0].cmd);
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /RECORDED SAFE INTERVIEW \(1 FIXTURE\)/);
  assert.deepEqual(safeOf(e), { 'key-l': { intensity: 40 } });
  run({ op: 'clear', layer: 'programmer' });
  run({ op: 'panic', on: true }); at(100);
  assert.equal(e.resolved().interview['key-l'].intensity, 40);
});

test('UPDATE SAFE: adds the programmer to the work lights and keeps the rest', () => {
  const { e, run, set } = rig();
  const before = e.show.spaces.interview.safe.map(x => ({ f: x.f, p: x.p, v: x.v }));
  set(['fix:fill'], { intensity: 60 });
  const r = run({ op: 'record', kind: 'safe', mode: 'update' });
  assert.equal(r.ok, true, r.message);
  const S = e.show.spaces.interview.safe;
  assert.ok(S.some(x => x.f === 'fill' && x.p === 'intensity' && x.v === 60));
  assert.ok(before.length && before.every(b => S.some(x => x.f === b.f && x.p === b.p && x.v === b.v)), 'the earlier work lights stay');
});

test('RECORD SAFE: palette values are stored as numbers, so a later palette edit does not move the work lights', () => {
  const { e, run } = rig();
  const [pid, P] = Object.entries(e.show.presets).find(([, p]) => Object.values(p.values).some(v => Object.keys(v).length));
  const [f, vals] = Object.entries(P.values).find(([fx, v]) => Object.keys(v).length && e.show.fixtures[fx].space === 'interview');
  const param = Object.keys(vals)[0];
  run({ op: 'set', layer: 'programmer', targets: [`fix:${f}`], presets: [pid] });
  const r = run({ op: 'record', kind: 'safe', mode: 'record', replace: true });
  assert.equal(r.ok, true, r.message);
  const stored = e.show.spaces.interview.safe.find(x => x.f === f && x.p === param);
  assert.equal(typeof stored.v, 'number');
  assert.equal(stored.v, vals[param]);
});

test('RECORD SAFE: nothing in the programmer, and UPDATE with no work lights yet, are refused; undo puts them back', () => {
  const { e, run, set } = rig(doc => { delete doc.spaces.interview.safe; });
  assert.match(run({ op: 'record', kind: 'safe', mode: 'record' }).message, /NOTHING SELECTED/);
  set(['fix:key-r'], { intensity: 55 });
  assert.match(run({ op: 'record', kind: 'safe', mode: 'update' }).message, /NO SAFE INTERVIEW YET/);
  const r = run({ op: 'record', kind: 'safe', mode: 'record' });
  assert.equal(r.ok, true, 'no work lights yet: records without asking');
  assert.deepEqual(safeOf(e), { 'key-r': { intensity: 55 } });
  assert.equal(e.exec({ op: 'undo' }).ok, true);
  assert.equal(safeOf(e), undefined);
});

test('preview: the DOES panel names the work lights and the space', () => {
  const { show } = loadShowFile('examples/sample-show.qlx.json');
  const text = previewLine(show, parse('RECORD SAFE', ctx, show));
  assert.match(text, /WORK LIGHTS \(SAFE\)/);
  assert.match(text, /INTERVIEW/);
});
