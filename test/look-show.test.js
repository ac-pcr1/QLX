// QLX look engine: show file loading, migration and validation.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadShow, compileShow, migrateShow, SHOW_VERSION } from '../src/look/show.js';
import { loadShowFile } from '../src/look/showfile.js';

const SAMPLE = 'examples/sample-show.qlx.json';
const sample = () => JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
const errorsOf = mutate => { const d = sample(); mutate(d); return loadShow(d).errors; };
const has = (errors, re) => assert.ok(errors.some(e => re.test(e)), `expected an error matching ${re}, got:\n  ${errors.join('\n  ')}`);

test('the sample show loads with no errors or warnings', () => {
  const r = loadShowFile(SAMPLE);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(Object.keys(r.show.fixtures).length, 10);
  assert.deepEqual(r.show.groups.talent.members, ['key-l', 'key-r', 'fill', 'back-l', 'back-r']); // nested group, order kept
});

test('version: a missing version reads as current, a newer one is refused', () => {
  const d = sample(); delete d.qlx;
  assert.equal(migrateShow(d).doc.qlx, SHOW_VERSION);
  assert.throws(() => migrateShow({ ...sample(), qlx: SHOW_VERSION + 1 }), /this build reads up to/);
});

test('dangling preset references are caught at load', () => {
  has(errorsOf(d => { d.looks.day.set.keys = { preset: 'nope' }; }), /Look day, keys: no preset "nope"/);
  has(errorsOf(d => { d.looks.night.set.bg.hue = { preset: 'gone' }; }), /Look night, bg\.hue: no preset "gone"/);
});

test('address overlaps, out-of-range addresses and unowned universes are caught', () => {
  has(errorsOf(d => { d.fixtures['key-r'].address = 2; }), /Fixture key-r \(6\/2\) overlaps key-l at 6\/2/);
  has(errorsOf(d => { d.fixtures.work.address = 512; d.fixtures.work.profile = 'bicolour-panel'; d.fixtures.work.mode = '3ch'; }), /does not fit 1\.\.512/);
  has(errorsOf(d => { d.fixtures.work.universe = 8; }), /Fixture work: universe 8 is not one of space interview's universes/);
  has(errorsOf(d => { d.spaces.flash1.universes = [6]; }), /Universe 6 is owned by both interview and flash1/);
});

test('a look cannot reach fixtures in another space', () => {
  has(errorsOf(d => { d.looks.day.set['flash1-key'] = { intensity: 50 }; }), /Look day: flash1-key includes flash1-key, which is not in space interview/);
});

test('groups: unknown members, loops and id clashes', () => {
  has(errorsOf(d => { d.groups.keys.members.push('ghost'); }), /Group keys: no fixture or group "ghost"/);
  has(errorsOf(d => { d.groups.a = { members: ['b'] }; d.groups.b = { members: ['a'] }; }), /Group loop/);
  has(errorsOf(d => { d.groups.fill = { members: ['key-l'] }; }), /Group fill: id is also a fixture id/);
});

test('triggers must name looks and overlays that exist, in the right space', () => {
  has(errorsOf(d => { d.triggers.gpi['7'] = { op: 'fire', look: 'nope' }; }), /Trigger gpi "7": no look "nope"/);
  has(errorsOf(d => { d.triggers.gpi['7'] = { op: 'fire', space: 'flash1', look: 'day' }; }), /look "day" is in space interview, not flash1/);
  has(errorsOf(d => { d.triggers.gpi['7'] = { op: 'jump' }; }), /unknown op "jump"/);
  has(errorsOf(d => { d.triggers.closures['1'].onOpen = { op: 'release', space: 'mars' }; }), /onOpen: no space "mars"/);
});

test('profiles: bicolour needs both emitters, slots must fit the footprint', () => {
  has(errorsOf(d => { d.profiles['bicolour-raw'].modes['2ch'].slots.pop(); }), /"bicolour" needs a warm and a cool slot/);
  has(errorsOf(d => { d.profiles.dimmer.modes['1ch'].slots[0].ch = 2; }), /slot intensity ch 2 is outside 1\.\.1/);
  has(errorsOf(d => { d.profiles['rgbw-par'].modes['4ch'].slots[1].ch = 1; }), /ch 1 is used by both red and green/);
});

test('warnings: out-of-range values, parameters a fixture lacks; a space with no safe values is not one', () => {
  const d = sample();
  d.looks.day.set.backs = { intensity: 140, hue: 20 };
  delete d.spaces.flash1.safe;
  const r = compileShow(migrateShow(d).doc);
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.some(w => /backs\.intensity: 140 is outside 0\.\.100/.test(w)));
  assert.ok(r.warnings.some(w => /backs\.hue: no fixture in backs has a hue parameter/.test(w)));
  assert.ok(!r.warnings.some(w => /no safe/.test(w)), 'no SAFE values is a normal setup, not a warning');
});

test('a fixture named alone wins over a group it is in', () => {
  const d = sample();
  d.looks.day.set['key-l'] = { intensity: 10 };
  const { show } = loadShow(d);
  const e = show.looks.day.entries.filter(x => x.f === 'key-l' && x.p === 'intensity');
  assert.equal(e.at(-1).v, 10);
});

test('Eos-style fixture types from station files load as profiles', () => {
  const d = sample();
  d.profiles.quantum = { modes: { std: { footprint: 5, params: [['Red', 1, 1, 3], ['Green', 2, 1, 3], ['Blue', 3, 1, 3], ['Color_Temperature', 4, 1, 3], ['Tint', 5, 1, 3]] } } };
  d.fixtures.q1 = { profile: 'quantum', mode: 'std', space: 'interview', universe: 6, address: 200 };
  const r = loadShow(d);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.show.fixtures.q1.mode.slots.map(s => s.param), ['red', 'green', 'blue', 'cct', 'tint']);
});
