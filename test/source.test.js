// SOURCE: which layer owns an address (control model, Phase 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Engine } from '../src/engine.js';

const config = JSON.parse(fs.readFileSync(new URL('./fixtures/layers-station.json', import.meta.url)));
function make() {
  let t = 1_000_000;
  const e = new Engine(structuredClone(config), { now: () => t });
  return { e, adv: ms => { t += ms; e.tick(); } };
}

test('SOURCE names the top layer, then falls back as layers are released', () => {
  const { e, adv } = make();
  e.fire('main', 'night'); adv(10);
  assert.deepEqual([e.sourceOf('main', '1/1').layer, e.sourceOf('main', '1/1').name, e.sourceOf('main', '1/1').value], ['look', 'Night', 60]);
  e.fire('main', 'atg'); adv(10);
  assert.equal(e.sourceOf('main', '1/5').name, 'ATG', 'the later layer look owns the set');
  assert.equal(e.sourceOf('main', '1/1').name, 'Night', 'and leaves talent with the base');
  const s = e.saveSub('main', { label: 'Desk dim', channels: '1/1@100', intensity: 'inhibit' });
  e.setSubLevel('main', s.id, 70); adv(10);
  assert.equal(e.sourceOf('main', '1/1').layer, 'sub');
  assert.equal(e.sourceOf('main', '1/1').under.name, 'Night');
  e.setManual('main', { channels: '1/1@20' }); adv(10);
  assert.equal(e.sourceOf('main', '1/1').layer, 'manual');
  e.setPark('main', { channels: '1/1@100' }); adv(10);
  assert.deepEqual([e.sourceOf('main', '1/1').layer, e.sourceOf('main', '1/1').value], ['park', 100]);
  e.setPark('main', { clear: true }); e.setManual('main', { clear: true }); e.setSubLevel('main', s.id, 100); adv(10);
  assert.equal(e.sourceOf('main', '1/1').layer, 'look');
  assert.equal(e.sourceOf('main', '1/12').layer, 'none');
});
