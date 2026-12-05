// PARK (control model, AC 2026-12-05): forced values per address, layer 6 of the priority stack.
// Above manual and subs, below the work-light hold and the work light. Survives TAKE and CLEAR MANUAL;
// only UNPARK removes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Engine } from '../src/engine.js';

const config = JSON.parse(fs.readFileSync(new URL('./fixtures/layers-station.json', import.meta.url)));
function make() {
  let t = 1_000_000;
  const e = new Engine(structuredClone(config), { now: () => t });
  return { e, adv: ms => { t += ms; e.tick(); }, pct: c => Math.round(e.outputs()[1].data[c - 1] / 2.55) };
}

test('a parked address wins over the look, a sub and a manual value', () => {
  const { e, adv, pct } = make();
  e.fire('main', 'night'); adv(10);
  const s = e.saveSub('main', { label: 'Down', channels: '1/1@100', intensity: 'inhibit' });
  e.setSubLevel('main', s.id, 20);
  e.setManual('main', { channels: '1/1@5' });
  const r = e.setPark('main', { channels: '1/1@100' }); adv(10);
  assert.equal(r.ok, true);
  assert.equal(pct(1), 100);
  assert.equal(pct(2), 60, 'an address that is not parked stays with the look');
});

test('park survives a TAKE and CLEAR MANUAL; UNPARK hands the address back', () => {
  const { e, adv, pct } = make();
  e.fire('main', 'night'); adv(10);
  e.setPark('main', { channels: '1/1@90' });
  e.fire('main', 'am'); adv(10);
  assert.equal(pct(1), 90, 'survives a base look');
  e.setManual('main', { clear: true }); adv(10);
  assert.equal(pct(1), 90, 'survives CLEAR MANUAL');
  e.setPark('main', { release: '1/1' }); adv(10);
  assert.equal(pct(1), 80, 'UNPARK gives the address back to the look');
});

test('park is in the snapshot and the space state', () => {
  const { e } = make();
  e.setPark('main', { channels: '1/3@50' });
  assert.deepEqual(e.state().spaces.find(s => s.id === 'main').park, { '1/3': 50 });
  const snap = e.exportState();
  const e2 = new Engine(structuredClone(config), { now: () => 1 });
  e2.importState(snap);
  assert.deepEqual(e2.space('main').park, { '1/3': 50 });
});
