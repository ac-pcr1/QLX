// Cue edits from the KGO 3D cue editor: levels by channel number, mapped through the patch, saved as one look per cue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Engine } from '../src/engine.js';

const config = JSON.parse(fs.readFileSync(new URL('./fixtures/layers-station.json', import.meta.url)));
config.spaces[0].fixtureTypes = { dim: { footprint: 1, params: [['intensity', 1]] }, rgbi: { footprint: 4, params: [['Red', 1], ['Green', 2], ['Blue', 3], ['Intens', 4]] }, rgb: { footprint: 3, params: [['Red', 1], ['Green', 2], ['Blue', 3]] } };
config.spaces[0].fixtures = [[101, 'dim', 1, 1], [102, 'rgbi', 1, 20], [103, 'rgb', 1, 40]];
function make() {
  let t = 1_000_000;
  const e = new Engine(structuredClone(config), { now: () => t });
  return { e, adv: ms => { t += ms; e.tick(); }, pct: c => Math.round(e.outputs()[1].data[c - 1] / 2.55) };
}

test('channel numbers map to intensity addresses; unknown channels are reported, not guessed', () => {
  const { e } = make();
  const r = e.saveCueLooks('main', [{ look: 'q201-4_5', label: 'Q 201/4.5 Night', levels: { 101: 45, 102: 80, 103: 60, 999: 50 } }], { by: 'KGO 3D' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.missing, [999]);
  assert.deepEqual(r.noIntensity, []);
  assert.deepEqual(r.virtualIntensity, [103], 'an RGB-only fixture runs on virtual intensity');
  assert.match(r.message, /CH 999/);
  const def = e.lookDef('main', 'q201-4_5');
  assert.deepEqual(def.channels, { '1/1': 45, '1/23': 80, '1/40': 60, '1/41': 60, '1/42': 60 }, 'no colour sent: white at the level');
  assert.equal(def.label, 'Q 201/4.5 Night');
});

test('virtual intensity scales the cue colour; a fixture with intensity keeps its colour as sent', () => {
  const { e } = make();
  e.saveCueLooks('main', [{ look: 'q1', levels: { 102: 80, 103: 50 }, colors: { 102: { red: 100, green: 20, blue: 0 }, 103: { red: 100, green: 50, blue: 0 } } }]);
  assert.deepEqual(e.lookDef('main', 'q1').channels, { '1/23': 80, '1/20': 100, '1/21': 20, '1/22': 0, '1/40': 50, '1/41': 25, '1/42': 0 });
});

test('a saved cue is a look that fires; saving again makes a new version; delete removes it', () => {
  const { e, adv, pct } = make();
  e.saveCueLooks('main', [{ look: 'q1', levels: { 101: 30 } }]);
  e.fire('main', 'q1'); adv(5000);
  assert.equal(pct(1), 30);
  const r2 = e.saveCueLooks('main', [{ look: 'q1', levels: { 101: 70 } }], { note: 'brighter' });
  assert.equal(r2.saved[0].version, 2);
  assert.throws(() => e.saveCueLooks('main', [{ look: 'q1', delete: true }]), /live/, 'a live cue look is not deleted');
  e.fire('main', 'night'); adv(10);
  const r3 = e.saveCueLooks('main', [{ look: 'q1', delete: true }]);
  assert.deepEqual(r3.deleted, ['q1']);
});

test('nothing to save is refused', () => {
  const { e } = make();
  assert.throws(() => e.saveCueLooks('main', []), /No cues/);
});
