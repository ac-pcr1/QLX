// SUB n AT v TIME up/down (AC 2026-12-05): a sub fader can fade to a level; a hand move stays instant.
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

test('sub fades up on the UP time and down on the DOWN time', () => {
  const { e, adv } = make();
  const s = e.saveSub('main', { label: 'Desk', channels: '1/1@100' });
  const r = e.setSubLevel('main', s.id, 70, { time: '10/2' });
  assert.equal(r.time, 10);
  adv(5000);
  assert.equal(e.subState('main').find(x => x.id === s.id).level, 35);
  adv(5000);
  assert.equal(e.subState('main').find(x => x.id === s.id).level, 70);
  e.setSubLevel('main', s.id, 0, { time: '10/2' });
  adv(1000);
  assert.equal(e.subState('main').find(x => x.id === s.id).level, 35);
  adv(1000);
  assert.equal(e.subState('main').find(x => x.id === s.id).level, 0);
});

test('no time = instant, and a new level cancels a running sub fade', () => {
  const { e, adv } = make();
  const s = e.saveSub('main', { label: 'Desk', channels: '1/1@100' });
  e.setSubLevel('main', s.id, 100, { time: 10 });
  adv(2000);
  e.setSubLevel('main', s.id, 50);
  assert.equal(e.subState('main').find(x => x.id === s.id).level, 50);
  adv(5000);
  assert.equal(e.subState('main').find(x => x.id === s.id).level, 50);
});
