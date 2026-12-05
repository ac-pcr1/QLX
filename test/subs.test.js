// Submasters sit above cues by priority. Manual values sit above both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Engine } from '../src/engine.js';

const config = JSON.parse(fs.readFileSync(new URL('./fixtures/layers-station.json', import.meta.url)));
function make() {
  let t = 1_000_000;
  const e = new Engine(structuredClone(config), { now: () => t });
  return { e, adv: ms => { t += ms; e.tick(); }, ch: c => e.outputs()[1].data[c - 1], pct: c => Math.round(e.outputs()[1].data[c - 1] / 2.55) };
}

test('a submaster at priority 8 replaces a normal cue, and a fader at 0 leaves the cue alone', () => {
  const { e, adv, pct } = make();
  e.fire('main', 'night'); adv(10);
  assert.equal(pct(1), 60);
  const s = e.saveSub('main', { label: 'House', channels: '1/1@100', priority: 8, intensity: 'htp' });
  assert.equal(s.priority, 8);
  adv(10);
  assert.equal(pct(1), 60, 'fader at 0 contributes nothing');
  e.setSubLevel('main', s.id, 50); adv(10);
  assert.equal(pct(1), 50, 'priority 8 wins over the cue at 5, scaled by the fader');
  assert.equal(pct(2), 60, 'an address the submaster does not own stays with the cue');
});

test('a cue raised above the submaster keeps its address, and HTP applies at the same priority', () => {
  const { e, adv, pct } = make();
  e.fire('main', 'night'); adv(10);
  e.setLookPlayback('main', 'night', { priority: 10 });
  const s = e.saveSub('main', { label: 'House', channels: '1/1@100' });
  e.setSubLevel('main', s.id, 100); adv(10);
  assert.equal(pct(1), 60, 'cue priority 10 keeps the address from a submaster at 8');
  e.setLookPlayback('main', 'night', { priority: 8 });
  e.fire('main', 'night'); adv(10);
  assert.equal(pct(1), 100, 'at the same priority an HTP submaster takes the brighter level');
});

test('manual values win over the cue and the submaster', () => {
  const { e, adv, pct } = make();
  e.fire('main', 'night'); adv(10);
  const s = e.saveSub('main', { label: 'House', channels: '1/1@100' });
  e.setSubLevel('main', s.id, 100); adv(10);
  assert.equal(pct(1), 100);
  e.setManual('main', { channels: '1/1@15' }); adv(10);
  assert.equal(pct(1), 15);
  e.setManual('main', { clear: true }); adv(10);
  assert.equal(pct(1), 100, 'clearing manual gives the address back to the submaster');
});

test('a submaster of fixture channels plays those fixtures, not DMX numbers typed as channels', () => {
  const { e, adv, pct } = make();
  const S = e.space('main');
  S.cfg.fixtures = [[101, 'dim', 1, 1], [102, 'dim', 1, 2]];
  S.cfg.fixtureTypes = { dim: { model: 'Dim', footprint: 1, params: [['Intens', 1, 1, 1]] } };
  e.fire('main', 'night'); adv(10);
  const s = e.saveSub('main', { label: 'Chans', channels: '101-102@80' });
  assert.deepEqual(s && e.subState('main').find(x => x.id === s.id).fixtures, { '101': 80, '102': 80 });
  e.setSubLevel('main', s.id, 100); adv(10);
  assert.equal(pct(1), 80);
  assert.equal(pct(2), 80);
  assert.equal(pct(5), 0, 'a channel the submaster does not name stays with the cue');
});

test('an inhibitive submaster scales the cue down and is transparent at full', () => {
  const { e, adv, pct } = make();
  e.fire('main', 'night'); adv(10);
  const s = e.saveSub('main', { label: 'Cap', channels: '1/1@100', inhibit: true });
  assert.equal(s.level, 100);
  adv(10);
  assert.equal(pct(1), 60, 'fader at full leaves the cue');
  e.setSubLevel('main', s.id, 50); adv(10);
  assert.equal(pct(1), 30, 'half fader allows half of the cue');
  assert.equal(pct(2), 60, 'a channel outside the sub stays with the cue');
  e.setSubLevel('main', s.id, 0); adv(10);
  assert.equal(pct(1), 0, 'fader at 0 inhibits the channel to zero');
});

test('submaster levels and manual values travel with the state snapshot', () => {
  const { e, adv } = make();
  const s = e.saveSub('main', { label: 'House', channels: { '1/1': 100 } });
  e.setSubLevel('main', s.id, 40);
  e.setManual('main', { channels: { '1/2': 10 } });
  adv(10);
  const b = make();
  b.e.importState(e.exportState({ withLooks: true }));
  b.adv(10);
  assert.equal(b.e.subState('main')[0].level, 40);
  assert.equal(b.e.state().spaces[0].manual['1/2'], 10);
  assert.equal(b.pct(1), 40);
});
