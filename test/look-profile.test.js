import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeMode, normMode, profileAttributes, renderFixture } from '../src/look/profile.js';
import { loadShow } from '../src/look/show.js';

const attribute = (mode, id) => mode.attributes.find(a => a.id === id);

test('mode contract has a stable physical footprint, including fine, fixed and reserved bytes', () => {
  const raw = { footprint: 7, slots: [
    { param: 'cct', ch: 5, min: 2700, max: 6500, home: 4400 },
    { param: 'intensity', ch: 1, bits: 16, fine: 4 },
    { param: 'fan', ch: 3, fixed: 42 },
  ] };
  const saved = structuredClone(raw);
  const mode = describeMode(raw);
  assert.deepEqual(mode.issues, []);
  assert.equal(mode.footprint, 7);
  assert.deepEqual(mode.slots.map(({ offset, role }) => [offset, role]), [
    [1, 'coarse'], [2, 'reserved'], [3, 'fixed'], [4, 'fine'], [5, 'mapped'], [6, 'reserved'], [7, 'reserved'],
  ]);
  assert.deepEqual(mode.slots[3].mappings[0], { ...mode.slots[0].mappings[0], role: 'fine' });
  assert.deepEqual(mode.slots[2].mappings[0], { index: 2, param: 'fan', coarse: 3, bits: 8, role: 'fixed', fixed: 42 });
  assert.equal(attribute(mode, 'fan'), undefined);
  assert.deepEqual(attribute(mode, 'cct'), { id: 'cct', kind: 'color', unit: 'K', min: 2700, max: 6500, home: 4400, offsets: [5], derived: false });
  assert.equal(attribute(mode, 'x').derived, true);
  assert.deepEqual(raw, saved);
});

test('inferred footprint and implicit fine match normalization; custom and derived attributes have honest metadata', () => {
  const raw = { slots: [
    { param: 'zoom', ch: 3, min: 20, max: 55 },
    { param: 'red', ch: 4, bits: 16, invert: true, points: [[0, 0], [100, 65535]] },
  ] };
  const mode = describeMode(raw);
  assert.deepEqual(mode.issues, []);
  assert.equal(mode.footprint, normMode(raw).mode.footprint);
  assert.equal(mode.footprint, 5);
  assert.equal(mode.slots[4].mappings[0].coarse, 4);
  assert.deepEqual(mode.slots[4].mappings[0].points, raw.slots[1].points);
  mode.slots[4].mappings[0].points[0][1] = 100;
  assert.equal(raw.slots[1].points[0][1], 0);
  assert.deepEqual(attribute(mode, 'zoom'), { id: 'zoom', kind: 'other', unit: null, min: 20, max: 55, home: 20, offsets: [3], derived: false });
  assert.deepEqual(attribute(mode, 'intensity').offsets, []);
  assert.equal(attribute(mode, 'intensity').derived, true);
  assert.equal(profileAttributes().find(a => a.id === 'hue').unit, '°');
  assert.equal(profileAttributes().find(a => a.id === 'cct').home, 5600);
  assert.equal(profileAttributes().find(a => a.id === 'x').max, 0.8);

  const bicolour = describeMode({ bicolour: { warm: 3100, cool: 6000 }, slots: [{ param: 'warm', ch: 1 }, { param: 'cool', ch: 2 }] });
  assert.deepEqual(bicolour.issues, []);
  assert.deepEqual(attribute(bicolour, 'cct'), { id: 'cct', kind: 'color', unit: 'K', min: 3100, max: 6000, home: 5600, offsets: [], derived: true });
  assert.equal(attribute(bicolour, 'warm'), undefined);
  assert.equal(bicolour.slots[0].mappings[0].unit, '%');
});

test('issues identify source, row, field and offset without turning authoring checks into loader errors', () => {
  const raw = { footprint: 5, slots: [
    { param: 'hue', ch: 1, bits: 16, fine: 7 },
    { param: 'zoom', ch: 2, min: 70, max: 80, home: 40 },
    { param: 'tint', ch: 2, points: [[0, 0], [0, 50]] },
    { param: 'fan', ch: 4, fixed: 300 },
  ] };
  const mode = describeMode(raw, 'studio');
  assert.deepEqual(mode.slots[1].mappings.map(s => s.param), ['zoom', 'tint']);
  assert.equal(mode.slots[1].role, 'conflict');
  assert.deepEqual(mode.issues.map(({ code, source, index, field, offset }) => [code, source, index, field, offset]), [
    ['curve-order', 'runtime', 2, 'points', 2],
    ['offset-conflict', 'runtime', 2, 'ch', 2],
    ['fine-range', 'authoring', 0, 'fine', 1],
    ['parameter-home', 'authoring', 1, 'home', 2],
    ['fixed-byte', 'authoring', 3, 'fixed', 4],
  ]);
  assert.deepEqual(normMode(raw, 'studio').errors, mode.issues.filter(i => i.source === 'runtime').map(i => i.message));
  assert.deepEqual(describeMode({ footprint: 5_000_000, slots: [] }).slots, []);
  assert.equal(describeMode({ footprint: 0, slots: [{ param: 'intensity', ch: 1 }] }).issues[0].code, 'footprint-range');
  assert.equal(describeMode(null).issues[0].code, 'mode-object');
  assert.equal(describeMode({ params: [null] }).issues[0].code, 'legacy-slot');
  assert.deepEqual(normMode({ footprint: 1, slots: [{ param: 'x', ch: 1, bits: 16 }] }).errors, []);
});

test('real Film Set Eos mode shares the loader’s normalized capabilities and rendered byte mapping', () => {
  const doc = JSON.parse(readFileSync(new URL('../examples/film-set.qlx.json', import.meta.url), 'utf8'));
  const loaded = loadShow(doc);
  assert.deepEqual(loaded.errors, []);
  const fixture = loaded.show.fixtures.key;
  const { profile, mode } = doc.fixtures.key;
  const raw = doc.profiles[profile].modes[mode];
  const saved = structuredClone(raw);
  const view = describeMode(raw);
  assert.deepEqual(view.issues, []);
  assert.deepEqual(view.attributes.map(a => a.id), [...fixture.params]);
  const fine = view.slots[3].mappings[0];
  assert.equal(view.footprint, fixture.mode.footprint);
  assert.deepEqual({ param: fine.param, coarse: fine.coarse, fine: fine.fine, role: fine.role, unit: fine.unit, min: fine.min, max: fine.max },
    { param: 'cct', coarse: 3, fine: 4, role: 'fine', unit: 'K', min: 2500, max: 10000 });
  const bytes = new Uint8Array(view.footprint);
  renderFixture(fixture.mode, { cct: 5000 }, bytes, 1);
  assert.deepEqual([...bytes.slice(fine.coarse - 1, fine.fine)], [85, 85]);
  assert.deepEqual(raw, saved);
});
