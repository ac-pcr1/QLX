// Output shaping (control model, Phase 1): curve, range (min = preheat, max = cap), ramp. Last before DMX.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Engine, shapeCurve } from '../src/engine.js';

const config = JSON.parse(fs.readFileSync(new URL('./fixtures/layers-station.json', import.meta.url)));
function make(outputs) {
  let t = 1_000_000;
  const cfg = structuredClone(config); cfg.spaces[0].outputs = outputs;
  const e = new Engine(cfg, { now: () => t });
  return { e, adv: ms => { t += ms; e.tick(); }, dmx: c => e.outputs()[1].data[c - 1] };
}

test('curves', () => {
  assert.equal(shapeCurve('linear', 0.5), 0.5);
  assert.equal(shapeCurve('square', 0.5), 0.25);
  assert.equal(shapeCurve('s', 0.5), 0.5);
  assert.equal(shapeCurve([[0, 0], [50, 20], [100, 100]], 0.5), 0.2);
});

test('square law, preheat and cap apply on output only, after the stack', () => {
  const { e, adv, dmx } = make({ '1/1': { curve: 'square' }, '1/2': { min: 10, max: 80 } });
  e.fire('main', 'night'); adv(10); // 1/1 and 1/2 at 60
  assert.equal(dmx(1), Math.round(0.36 * 255));
  assert.equal(dmx(2), Math.round((0.1 + 0.7 * 0.6) * 255));
  e.fire('main', 'off'); adv(10);
  assert.equal(dmx(2), Math.round(0.1 * 255), 'preheat holds the minimum at 0');
  assert.equal(e.sourceOf('main', '1/1').value, 0, 'the stack value is not changed by shaping');
});

test('ramp limits how fast an address can move', () => {
  const { e, adv, dmx } = make({ '1/1': { rampUp: 4 } });
  e.fire('main', 'off'); adv(10); e.outputs();
  e.fire('main', 'am', { fade: 0 }); adv(1000); // target 80, ramp 0->full in 4 s: 25% after 1 s
  assert.equal(dmx(1), Math.round(0.25 * 255));
});
