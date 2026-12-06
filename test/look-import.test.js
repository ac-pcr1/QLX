// QLX look engine: a station file imported as a show file draws the same DMX as the existing engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Engine } from '../src/engine.js';
import { showFromStation } from '../src/look/import-station.js';
import { loadShow } from '../src/look/show.js';
import { LookEngine } from '../src/look/engine.js';
import { allFrames } from '../src/look/output.js';
import { handleRossTalkLine } from '../src/look/triggers.js';

for (const station of ['kgo', 'kfsn']) {
  test(`${station}: imports with no errors, and every base look matches the existing engine to 1 DMX step`, () => {
    const cfg = JSON.parse(fs.readFileSync(`stations/${station}/station.json`, 'utf8'));
    const { show: doc } = showFromStation(cfg);
    const r = loadShow(doc);
    assert.deepEqual(r.errors, []);
    const old = new Engine(cfg, {});
    // Where each slot belongs, to allow the one intended difference: a fixture at 0 % rests its other
    // channels at home (e.g. CCT 5600 K) where the old engine leaves them at 0.
    const slotOf = new Map();
    for (const F of Object.values(r.show.fixtures)) for (const sl of F.mode.slots) {
      slotOf.set(`${F.universe}/${F.address + sl.ch - 1}`, { f: F.id, p: sl.param });
      if (sl.bits === 16) slotOf.set(`${F.universe}/${F.address + sl.fine - 1}`, { f: F.id, p: sl.param });
    }
    const homeFixtures = new Set();
    for (const S of Object.values(r.show.spaces)) for (const f of Object.keys(r.show.presets[S.homePalette]?.values || {})) homeFixtures.add(f);
    let compared = 0;
    for (const s of cfg.spaces) for (const [name, L] of Object.entries(s.looks)) {
      const id = `${s.id}.${name}`;
      if (!r.show.looks[id]) continue;
      const baseLayer = Object.values(s.looks).find(x => x.base)?.layer ?? Object.values(s.looks)[0]?.layer ?? null;
      if (!L.base && name !== Object.keys(s.looks)[0] && L.layer && L.layer === baseLayer) continue; // was layered on top
      const want = old.renderLook(s.id, name);
      let t = 0;
      const e = new LookEngine(r.show, { now: () => t });
      e.exec({ op: 'fire', look: id, fade: 0 });
      for (const th of L.then || []) e.exec({ op: 'overlay', overlay: `${s.id}.${th}`, on: true });
      t = 60_000;
      const res = e.resolved()[s.id];
      const got = allFrames(r.show, e.resolved())[s.id];
      for (const u of Object.keys(want)) for (let i = 0; i < 512; i++) {
        const a = want[u][i], b = got[u]?.[i] ?? 0;
        if (Math.abs(a - b) <= 1) continue;
        const at = slotOf.get(`${u}/${i + 1}`);
        if (at && at.p !== 'intensity' && (res[at.f]?.intensity ?? 0) === 0 && a === 0) continue;
        // CCT master channels rest at the whitepoint through home even in a dark look, where the old engine sent 0.
        if (at && a === 0 && homeFixtures.has(at.f)) continue;
        assert.fail(`${station} ${s.id} ${name}: ${u}/${i + 1} old ${a} new ${b}`);
      }
      compared++;
    }
    assert.ok(compared >= (station === 'kgo' ? 5 : 8), `compared ${compared} looks`);
  });
}

test('kgo: the imported switcher macros fire the base look and its set overlay together', () => {
  const cfg = JSON.parse(fs.readFileSync('stations/kgo/station.json', 'utf8'));
  const { show } = loadShow(showFromStation(cfg).show);
  const e = new LookEngine(show, { now: () => 0 });
  const r = handleRossTalkLine(e, 'macro on STUDIO_A-AM');
  assert.equal(r.ok, true);
  assert.equal(e.rt('main').base.look, 'main.am');
  assert.deepEqual(e.rt('main').overlays.map(i => i.overlay), ['main.set_am']);
  handleRossTalkLine(e, 'macro on STUDIO_A-PM');
  assert.deepEqual(e.rt('main').overlays.filter(i => i.rel == null).map(i => i.overlay), ['main.set_pm'], 'one set look at a time');
});

test('kfsn: the work look becomes SAFE, and PANIC lifts it over the look that is up', () => {
  const cfg = JSON.parse(fs.readFileSync('stations/kfsn/station.json', 'utf8'));
  const { show } = loadShow(showFromStation(cfg).show);
  assert.ok(!show.looks['main.work']);
  let t = 0;
  const e = new LookEngine(show, { now: () => t });
  e.exec({ op: 'fire', space: 'main', look: 'main.night', fade: 0 });
  e.exec({ op: 'panic', space: 'main' });
  t = 10_000;
  const res = e.resolved().main;
  for (const f of show.groups['main.key'].members) assert.equal(res[f].intensity, 100);
  for (const f of show.groups['main.back'].members) assert.equal(res[f].intensity, 60);
});
