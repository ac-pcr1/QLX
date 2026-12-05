// Look timing (control model, Phase 1): UP / DOWN split and delays, decided per address by direction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Engine, parseFade } from '../src/engine.js';

const config = JSON.parse(fs.readFileSync(new URL('./fixtures/layers-station.json', import.meta.url)));
function make() {
  let t = 1_000_000;
  const e = new Engine(structuredClone(config), { now: () => t });
  return { e, adv: ms => { t += ms; e.tick(); }, pct: c => Math.round(e.outputs()[1].data[c - 1] / 2.55) };
}

test('fade times parse: number, up/down, delays, object', () => {
  assert.deepEqual(parseFade(3), { up: 3, down: 3, delayUp: 0, delayDown: 0 });
  assert.deepEqual(parseFade('5/3'), { up: 5, down: 3, delayUp: 0, delayDown: 0 });
  assert.deepEqual(parseFade('5/3 0/1'), { up: 5, down: 3, delayUp: 0, delayDown: 1 });
  assert.deepEqual(parseFade({ up: 2 }), { up: 2, down: 2, delayUp: 0, delayDown: 0 });
});

test('levels going up use UP, levels going down use DOWN and its delay', () => {
  const { e, adv, pct } = make();
  e.fire('main', 'night'); adv(10);          // 1/1 60, 1/5 0
  e.fire('main', 'am', { fade: '4/2 0/1' });  // 1/1 -> 80 (up), 1/5 -> 80 (up) ... night->am: 1/1 60->80
  e.fire('main', 'night', { fade: 0 }); adv(10);
  e.fire('main', 'atg', { fade: 0 }); adv(10); // 1/5 100, 1/6 0
  e.fire('main', 'night', { fade: '4/2 0/1' }); // night is base: 1/5 100 -> 0 (down, delay 1, 2 s)
  adv(1000);
  assert.equal(pct(5), 100, 'down waits for its delay');
  adv(1000);
  assert.equal(pct(5), 50, 'half way through the 2 s DOWN');
  adv(1000);
  assert.equal(pct(5), 0);
});

test('the fire result reports a split fade', () => {
  const { e } = make();
  assert.deepEqual(e.fire('main', 'night', { fade: '5/3' }).fade, { up: 5, down: 3, delayUp: 0, delayDown: 0 });
  assert.equal(e.fire('main', 'am', { fade: 2 }).fade, 2);
});
