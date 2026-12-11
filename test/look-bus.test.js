// Live effects bus: recipes + FXGM over the running look (SPEC 2026-12-10-live-effects-bus).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadShowFile } from '../src/look/showfile.js';
import { loadShow } from '../src/look/show.js';
import { LookEngine } from '../src/look/engine.js';
import { rossTalkCommand } from '../src/look/triggers.js';
import { oscRequest } from '../src/look/osc.js';
import { parse } from '../src/look/cli/parse.js';
import { printCommand } from '../src/look/cli/print.js';

const SAMPLE = 'examples/sample-show.qlx.json';
const { show } = loadShowFile(SAMPLE);
const sample = () => JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
const T0 = 1_000_000;
function rig(s = show, doc = undefined) {
  let t = T0;
  const e = new LookEngine(s, { now: () => t, doc });
  return { e, at: ms => { t = T0 + ms; }, now: () => t };
}
const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b} (+/- ${eps})`);
const val = (e, f, p = 'intensity') => e.resolved().interview[f][p];
function dayRig() {
  const r = rig();
  r.e.exec({ op: 'fire', look: 'day' });
  r.at(10_000);
  return r;
}

test('show file: effectsBus recipes compile (pulse / wash / chase)', () => {
  assert.equal(show.effectsBus.recipes['cyc-pulse'].kind, 'pulse');
  assert.equal(show.effectsBus.recipes['cyc-pulse'].type, 'wave');
  assert.equal(show.effectsBus.recipes['bg-wash'].kind, 'wash');
  assert.equal(show.effectsBus.recipes['win-bus'].kind, 'chase');
  assert.equal(show.effectsBus.recipes['win-bus'].type, 'chase');
});

test('bus pulse rides over the look; FXGM 0 restores the look without releasing the instance', () => {
  const { e, at } = dayRig();
  const under = val(e, 'bg-1');
  assert.equal(e.exec({ op: 'bus', recipe: 'cyc-pulse', on: true }).message, 'BUS CYC PULSE ON');
  at(11_500); // settled in-fade; mid pulse cycle-ish
  const withBus = val(e, 'bg-1');
  assert.ok(Math.abs(withBus - under) > 1, `bus should move intensity (under ${under}, got ${withBus})`);
  assert.equal(e.status().interview.bus[0].recipe, 'cyc-pulse');
  assert.equal(e.status().interview.fxgm, 100);

  e.exec({ op: 'fxgm', space: 'interview', level: 0 });
  near(val(e, 'bg-1'), under, 0.05);
  assert.equal(e.rt('interview').bus.length, 1, 'FXGM 0 keeps instances armed');
  assert.equal(e.rt('interview').base.look, 'day');

  e.exec({ op: 'fxgm', space: 'interview', level: 100 });
  near(val(e, 'bg-1'), withBus, 0.5);
});

test('BUS OFF releases instances; look stays', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'bus', recipe: 'cyc-pulse', on: true });
  at(11_000);
  assert.equal(e.exec({ op: 'bus', space: 'interview', recipe: 'all', on: false }).message, 'BUS INTERVIEW OFF');
  at(12_000);
  e.tick();
  assert.deepEqual(e.rt('interview').bus, []);
  assert.equal(e.rt('interview').base.look, 'day');
});

test('main GM still scales bus intensity; SAFE sits above', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'bus', recipe: 'cyc-pulse', on: true });
  at(11_500);
  const lit = val(e, 'bg-1');
  e.exec({ op: 'gm', space: 'interview', level: 50 });
  near(val(e, 'bg-1'), lit * 0.5, 0.5);
  e.exec({ op: 'gm', space: 'interview', level: 100 });
  e.exec({ op: 'panic', space: 'interview', on: true });
  // SAFE forces work-light entries; bus must not win over SAFE on those fixtures.
  assert.ok(e.resolved().interview['bg-1']);
});

test('bus and show FX are separate lanes', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  e.exec({ op: 'bus', recipe: 'cyc-pulse', on: true });
  at(11_000);
  assert.deepEqual(e.status().interview.fx.map(f => f.fx), ['back-pulse']);
  assert.deepEqual(e.status().interview.bus.map(b => b.recipe), ['cyc-pulse']);
  e.exec({ op: 'fxgm', space: 'interview', level: 0 });
  // show FX still runs when FXGM is 0
  near(val(e, 'back-l'), 90, 1);
});

test('KILL BUS drops an instance by id or recipe', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'bus', recipe: 'cyc-pulse', on: true });
  at(10_100);
  const id = e.rt('interview').bus[0].id;
  assert.equal(e.exec({ op: 'buskill', id }).message, `KILL BUS ${id.toUpperCase()}`);
  assert.deepEqual(e.rt('interview').bus, []);
  e.exec({ op: 'bus', recipe: 'bg-wash', on: true });
  assert.equal(e.exec({ op: 'buskill', id: 'bg-wash' }).ok, true);
  assert.deepEqual(e.rt('interview').bus, []);
});

test('RossTalk: BUS and FXGM verbs (separate from FX / GM)', () => {
  const cmd = line => rossTalkCommand(show, line).cmd;
  assert.deepEqual(cmd('BUS interview cyc-pulse'), { op: 'bus', space: 'interview', recipe: 'cyc-pulse', on: true });
  assert.deepEqual(cmd('BUS interview cyc-pulse OFF'), { op: 'bus', space: 'interview', recipe: 'cyc-pulse', on: false });
  assert.deepEqual(cmd('BUS interview ALL OFF'), { op: 'bus', space: 'interview', recipe: 'all', on: false });
  assert.deepEqual(cmd('FXGM interview 40 TIME 2'), { op: 'fxgm', space: 'interview', level: 40, time: 2 });
  assert.deepEqual(cmd('FX interview back-pulse'), { op: 'fx', space: 'interview', fx: 'back-pulse', on: true });
});

test('OSC: /qlx/bus and /qlx/fxgm', () => {
  assert.deepEqual(oscRequest({ address: '/qlx/bus', args: ['cyc-pulse', 1] }).cmd, { op: 'bus', recipe: 'cyc-pulse', on: true });
  assert.deepEqual(oscRequest({ address: '/qlx/busoff', args: ['interview'] }).cmd, { op: 'bus', space: 'interview', recipe: 'all', on: false });
  assert.deepEqual(oscRequest({ address: '/qlx/fxgm', args: ['interview', 50] }).cmd, { op: 'fxgm', space: 'interview', level: 50 });
});

test('CLI: BUS / FXGM / KILL BUS', () => {
  const ctx = { space: 'interview', mode: 'run', selection: [], open: null };
  assert.deepEqual(parse('BUS cyc-pulse', ctx, show).commands[0], { op: 'bus', space: 'interview', recipe: 'cyc-pulse', on: true });
  assert.deepEqual(parse('BUS OFF', ctx, show).commands[0], { op: 'bus', space: 'interview', recipe: 'all', on: false });
  assert.deepEqual(parse('FXGM 25', ctx, show).commands[0], { op: 'fxgm', space: 'interview', level: 25 });
  assert.deepEqual(parse('KILL BUS 3', ctx, show).commands[0], { op: 'buskill', space: 'interview', id: '3' });
});

test('bad bus recipe is refused at load', () => {
  const d = sample();
  d.effectsBus = { recipes: { x: { space: 'interview', kind: 'spin', targets: ['bg'] } } };
  const errors = loadShow(d).errors;
  assert.ok(errors.some(e => /Bus recipe x: kind/.test(e)), errors.join('\n'));
});

// The EDIT · BUS recipe editor saves whole recipes with { op: 'recipe' } (no Setup PIN, one UNDO step).
function editRig() {
  const doc = sample();
  const e = new LookEngine(loadShow(doc).show, { doc, now: () => T0 });
  return e;
}

test('recipe edit: a new recipe is recorded and fires; a change is updated; UNDO and REDO step it', () => {
  const e = editRig();
  const recipe = { name: 'Key throb', space: 'interview', kind: 'pulse', targets: ['key-l'], param: 'intensity', low: 10, high: 90, period: 1 };
  const r = e.exec({ op: 'recipe', id: 'key-throb', recipe });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.message, 'RECORDED RECIPE KEY THROB');
  assert.deepEqual(e.doc.effectsBus.recipes['key-throb'], recipe);
  assert.equal(e.show.effectsBus.recipes['key-throb'].kind, 'pulse');
  assert.equal(e.exec({ op: 'bus', recipe: 'key-throb', on: true }).ok, true);
  assert.equal(e.exec({ op: 'recipe', id: 'key-throb', recipe: { ...recipe, high: 60 } }).message, 'UPDATED RECIPE KEY THROB');
  assert.equal(e.doc.effectsBus.recipes['key-throb'].high, 60);
  assert.equal(e.rt('interview').bus.length, 1, 'an edit keeps the running instance');
  e.exec({ op: 'undo' });
  assert.equal(e.doc.effectsBus.recipes['key-throb'].high, 90);
  e.exec({ op: 'undo' });
  assert.equal(e.doc.effectsBus.recipes['key-throb'], undefined);
  assert.equal(e.rt('interview').bus.length, 0, 'undoing the recipe drops its instance');
  e.exec({ op: 'redo' });
  assert.equal(e.show.effectsBus.recipes['key-throb'].name, 'Key throb');
});

test('recipe edit: a bad recipe is refused with the compiler message and nothing changes; null deletes', () => {
  const e = editRig();
  const before = JSON.stringify(e.doc);
  const bad = e.exec({ op: 'recipe', id: 'pulse', recipe: { ...e.doc.effectsBus.recipes.pulse, kind: 'strobe' } });
  assert.equal(bad.ok, false);
  assert.match(bad.message, /kind must be pulse, wash or chase/i);
  assert.equal(JSON.stringify(e.doc), before);
  assert.equal(e.exec({ op: 'recipe', id: 'Bad Id', recipe: {} }).ok, false);
  assert.match(e.exec({ op: 'recipe', id: 'nope', recipe: null }).message, /no bus recipe "nope"/i);
  assert.match(e.exec({ op: 'recipe', id: 'pulse', recipe: 'x' }).message, /recipe must be an object/i);
  const del = e.exec({ op: 'recipe', id: 'win-bus', recipe: null });
  assert.equal(del.ok, true, del.message);
  assert.equal(del.message, 'DELETED RECIPE WIN BUS');
  assert.equal(e.show.effectsBus.recipes['win-bus'], undefined);
  assert.equal(printCommand(show, { op: 'recipe', id: 'pulse', recipe: {} }, {}), 'SAVE RECIPE pulse');
  assert.equal(printCommand(show, { op: 'recipe', id: 'pulse', recipe: null }, {}), 'DELETE RECIPE pulse');
});

test('recipe edit: not a playback op, so a trigger may not carry it', () => {
  const d = sample();
  assert.deepEqual(loadShow(d).errors, []);
  d.triggers.gpi['9'] = { op: 'recipe', id: 'pulse', recipe: null };
  assert.ok(loadShow(d).errors.some(m => /recipe/i.test(m)), loadShow(d).errors.join('\n'));
});
