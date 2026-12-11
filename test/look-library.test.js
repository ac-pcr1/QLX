import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadShow } from '../src/look/show.js';
import { LookEngine } from '../src/look/engine.js';
import { parse } from '../src/look/cli/parse.js';
import { CommandLine } from '../src/look/cli/commandline.js';
import { mergeShow } from '../src/look/importers.js';

const sample = () => JSON.parse(readFileSync('examples/sample-show.qlx.json', 'utf8'));
const ctx = { space: 'interview', mode: 'edit', selection: [] };
const engine = raw => {
  const { show, doc, errors } = loadShow(raw);
  assert.deepEqual(errors, []);
  return new LookEngine(show, { doc });
};

test('library numbers preserve explicit values, are stored, and resolve by kind and space', () => {
  const raw = sample();
  raw.looks.day.number = 12;
  raw.looks['flash-on'].number = 12;
  raw.overlays.goal.number = 12;
  raw.fx['back-pulse'].number = 12;
  const e = engine(raw);
  for (const section of ['looks', 'overlays', 'fx']) for (const o of Object.values(e.doc[section])) assert.ok(o.number > 0);
  assert.deepEqual(loadShow(e.doc).doc, e.doc);
  for (const [line, id] of [['LOOK 12', 'day'], ['LOOK day', 'day'], ['SPACE flash1 LOOK 12', 'flash-on'], ['OVERLAY 12', 'goal'], ['FX 12', 'back-pulse']]) {
    assert.equal(parse(line, ctx, e.show).open?.id, id, line);
  }
  assert.equal(parse('TAKE LOOK 12', ctx, e.show).commands[0].look, 'day');
  assert.equal(parse('TAKE OVERLAY 12', ctx, e.show).commands[0].overlay, 'goal');
  assert.equal(parse('TAKE OVERLAY "Goal hit"', ctx, e.show).commands[0].overlay, 'goal');
  assert.equal(parse('TAKE FX 12', ctx, e.show).commands[0].fx, 'back-pulse');
  assert.equal(e.exec({ op: 'copy', kind: 'overlay', id: 'goal', to: 'promo' }).ok, true);
  assert.notEqual(e.doc.overlays.promo.number, 12);
  assert.equal(e.exec({ op: 'move', kind: 'overlay', id: 'promo', number: 12 }).ok, false);
  assert.equal(e.exec({ op: 'move', kind: 'overlay', id: 'goal', number: 22 }).ok, true);
  assert.equal(parse('OVERLAY 22', ctx, e.show).open?.id, 'goal');
  const updated = mergeShow(e.doc, { show: { overlays: { goal: { ...raw.overlays.goal, number: undefined } } } }, { sections: ['overlays'] });
  assert.equal(updated.overlays.goal.number, 22, 'a legacy import does not renumber an existing item');
  assert.equal(e.doc.triggers.gpi['5'].overlay, 'goal');
  assert.equal(e.exec(parse('FIX key-l AT 30', ctx, e.show).commands[0]).ok, true);
  assert.equal(e.exec(parse('RECORD LOOK promo', ctx, e.show).commands[0]).ok, true);
  assert.ok(e.doc.looks.promo.number > 0);
  const record = parse('FIX key-l RECORD FX 33 WAVE', ctx, e.show).commands[0];
  assert.equal(e.exec(record).ok, true);
  assert.equal(e.doc.fx[record.id].number, 33);
  raw.overlays['bg-red'].number = 12;
  assert.match(loadShow(raw).errors.join('\n'), /Overlay number 12 is used by both/);
});

test('channel editing saves live references, supports zero and removal, and leaves programmer alone', () => {
  const e = engine(sample());
  const run = line => e.exec(parse(line, ctx, e.show).commands[0]);
  const originalColour = e.show.looks.day.entries.find(x => x.f === 'key-l' && x.p === 'cct');
  assert.equal(run('LOOK day CHANNEL key-l AT 0').ok, true);
  assert.equal(e.show.looks.day.entries.filter(x => x.f === 'key-l' && x.p === 'intensity').at(-1).v, 0);
  assert.deepEqual(e.show.looks.day.entries.find(x => x.f === 'key-l' && x.p === 'cct'), originalColour);
  assert.equal(run('LOOK day CHANNEL work AT 42').ok, true);
  assert.equal(e.doc.looks.day.set.work.intensity, 42);
  assert.equal(run('LOOK day CHANNEL key-l REMOVE').ok, true);
  assert.ok(!e.show.looks.day.entries.some(x => x.f === 'key-l'));
  assert.ok(e.show.looks.day.entries.some(x => x.f === 'key-r'));
  assert.deepEqual(e.doc.looks.day.set.keys, { preset: 'key-day' });
  assert.equal(run('LOOK day CHANNEL key-l AT 7').ok, true);
  assert.deepEqual(e.show.looks.day.entries.filter(x => x.f === 'key-l'), [
    { f: 'key-l', p: 'intensity', v: 7, source: { kind: 'fixture', id: 'key-l' } },
  ]);
  assert.equal(run('OVERLAY goal CHANNEL bg-1 AT 40').ok, true);
  assert.equal(run('OVERLAY goal CHANNEL bg-1 REMOVE').ok, true);
  assert.ok(!e.show.overlays.goal.entries.some(x => x.f === 'bg-1'));
  assert.equal(e.exec({ op: 'undo' }).ok, true);
  assert.equal(e.doc.overlays.goal.set['bg-1'].intensity, 40);
  assert.equal(e.exec({ op: 'lookchannel', kind: 'look', id: 'day', space: 'interview', fixture: 'flash1-key', level: 40 }).ok, false);
  assert.deepEqual(e.rt('interview').programmer, []);
});

test('DELETE CHANNEL removes only the open item’s programming, not patch or shared group values', () => {
  const raw = sample();
  raw.fixtures['911'] = { ...raw.fixtures.work, address: 101 };
  raw.groups.test = { members: ['911', 'work'] };
  raw.looks.day.set.test = { intensity: 30 };
  raw.looks.night.set.test = { intensity: 40 };
  raw.overlays.goal.set.test = { intensity: 50 };
  const e = engine(raw);
  const bar = new CommandLine({ engine: e, space: ctx.space });
  assert.match(bar.enter('DELETE CHANNEL 911').message, /OPEN A LOOK OR OVERLAY/);
  assert.equal(bar.enter('LOOK day').ok, true);
  const old = bar.bar().openRevision;
  assert.equal(bar.enter('LOOK night').ok, true);
  assert.equal(bar.enter('LOOK day').ok, true);
  assert.match(bar.enter('DELETE CHANNEL 911', { expectedOpen: old }).message, /TARGET CHANGED/);
  assert.equal(bar.enter('DELETE CHANNEL 911', { expectedOpen: bar.bar().openRevision }).ok, true);
  assert.ok(e.doc.fixtures['911']);
  assert.deepEqual(e.doc.groups.test.members, ['911', 'work']);
  assert.deepEqual(e.doc.looks.day.set.test, { intensity: 30 });
  assert.ok(!e.show.looks.day.entries.some(entry => entry.f === '911'));
  assert.ok(e.show.looks.night.entries.some(entry => entry.f === '911'));
  assert.ok(e.show.overlays.goal.entries.some(entry => entry.f === '911'));
  assert.equal(bar.enter('OVERLAY goal').ok, true);
  assert.equal(bar.enter('DEL CH 911').ok, true);
  assert.ok(!e.show.overlays.goal.entries.some(entry => entry.f === '911'));
  assert.equal(bar.enter('SPACE flash1').ok, true);
  assert.match(bar.enter('DELETE CHANNEL 1').message, /OPEN A LOOK OR OVERLAY/);
});

test('contextual, explicit and direct channel edits all get the engine on-air guard', () => {
  const e = engine(sample());
  const bar = new CommandLine({ engine: e, space: ctx.space });
  assert.equal(bar.enter('TAKE LOOK day').ok, true);
  assert.equal(bar.enter('TAKE OVERLAY bg-red').ok, true);
  assert.equal(bar.enter('ONAIR').ok, true);
  assert.equal(bar.enter('LOOK day').ok, true);
  assert.equal(bar.enter('DELETE CHANNEL 1').ask.answers[0].label, 'SAVE ON AIR');
  assert.ok(e.show.looks.day.entries.some(entry => entry.f === 'key-l'));
  bar.setOpen(null);
  assert.match(bar.answer(0).message, /TARGET CHANGED/);
  assert.ok(e.show.looks.day.entries.some(entry => entry.f === 'key-l'));
  assert.ok(bar.enter('LOOK day CHANNEL key-l REMOVE').ask);
  assert.equal(bar.answer(0).ok, true);
  assert.ok(!e.show.looks.day.entries.some(entry => entry.f === 'key-l'));
  assert.ok(e.exec({ op: 'lookchannel', kind: 'overlay', id: 'bg-red', space: ctx.space, fixture: 'bg-1', level: null }).ask);
  assert.equal(bar.enter('OVERLAY bg-red CHANNEL bg-1 REMOVE !').ok, true);
  assert.ok(!e.show.overlays['bg-red'].entries.some(entry => entry.f === 'bg-1'));
  assert.ok(e.doc.fixtures['bg-1']);
});

test('batch intensity is atomic and overrides inherited HTP without removing other group attributes', () => {
  const raw = sample();
  raw.overlays.goal.set.bg.hue = 19;
  const e = engine(raw);
  const before = e.doc;
  const batch = { op: 'lookchannels', kind: 'overlay', id: 'goal', space: ctx.space, fixtures: ['bg-1', 'bg-2'], level: 0 };
  for (const invalid of [{ fixtures: [] }, { fixtures: ['bg-1', 'bg-1'] }, { fixtures: ['bg-1', 'work'] },
    { fixtures: ['bg-1', 'flash1-key'] }, { fixtures: ['bg-1', {}] }, { level: null }, { level: 101 }, { kind: 'fx' }]) {
    assert.equal(e.exec({ ...batch, ...invalid }).ok, false);
    assert.equal(e.doc, before);
    assert.equal(e.undoInfo().steps, 0);
  }
  assert.equal(e.exec(batch).ok, true);
  for (const fixture of batch.fixtures) {
    const entries = e.show.overlays.goal.entries.filter(entry => entry.f === fixture);
    assert.deepEqual(entries.filter(entry => entry.p === 'intensity').map(entry => entry.v), [0]);
    assert.ok(entries.some(entry => entry.p === 'hue' && entry.v === 19 && entry.source.kind === 'group'));
  }
  assert.deepEqual(e.doc.overlays.goal.set.bg, before.overlays.goal.set.bg);
  assert.deepEqual(e.doc.fixtures, before.fixtures);
  assert.deepEqual(e.rt('interview').programmer, []);
  assert.equal(e.undoInfo().steps, 1);
  assert.equal(e.exec({ op: 'undo' }).ok, true);
  assert.deepEqual(e.doc, before);
});
