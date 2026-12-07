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
      // Layered looks without base (talent overlays: couch, weekend) are overlays now, not base looks.
      if (!r.show.looks[id]) continue;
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
  assert.deepEqual(e.rt('main').overlays.filter(i => i.rel == null).map(i => i.overlay), ['main.set_am']);
  handleRossTalkLine(e, 'macro on STUDIO_A-PM');
  assert.deepEqual(e.rt('main').overlays.filter(i => i.rel == null).map(i => i.overlay), ['main.set_pm'], 'one set look at a time');
});

test('kgo: talent layer — couch/weekend are overlays; a talent base TAKE clears them', () => {
  const cfg = JSON.parse(fs.readFileSync('stations/kgo/station.json', 'utf8'));
  const { show, report } = showFromStation(cfg);
  const { show: loaded, errors } = loadShow(show);
  assert.deepEqual(errors, []);
  assert.ok(!report.some(l => /was layered on top/i.test(l)), report.filter(l => /layered/i.test(l)).join('; '));
  for (const n of ['couch', 'wknd_am', 'wknd_pm', 'wknd_night']) {
    assert.ok(loaded.overlays[`main.${n}`], `${n} should be a talent overlay`);
    assert.equal(loaded.overlays[`main.${n}`].exclusive, 'main.talent');
    assert.ok(!loaded.looks[`main.${n}`], `${n} must not be a base look`);
  }
  assert.ok(loaded.looks['main.promo'], 'promo is an Allfade base look');
  assert.ok(!loaded.overlays['main.promo']);
  assert.deepEqual(loaded.looks['main.am'].releaseExclusive, ['main.talent']);

  let t = 0;
  const e = new LookEngine(loaded, { now: () => t });
  e.exec({ op: 'fire', look: 'main.am', fade: 0 });
  e.exec({ op: 'overlay', overlay: 'main.set_am', on: true });
  e.exec({ op: 'overlay', overlay: 'main.couch', on: true });
  assert.deepEqual(e.rt('main').overlays.filter(i => i.rel == null).map(i => i.overlay).sort(),
    ['main.couch', 'main.set_am']);
  // Panel TAKE of Morning (or the switcher macro) clears the talent overlay and keeps / refreshes scenic.
  e.exec({ op: 'fire', look: 'main.am', fade: 0 });
  assert.deepEqual(e.rt('main').overlays.filter(i => i.rel == null).map(i => i.overlay), ['main.set_am'],
    'talent base TAKE clears couch; scenic set stays until replaced');
  handleRossTalkLine(e, 'macro on STUDIO_A-AM');
  assert.deepEqual(e.rt('main').overlays.filter(i => i.rel == null).map(i => i.overlay), ['main.set_am']);
});

test('layers fixture: talent overlays import and sit over the base look', () => {
  const cfg = JSON.parse(fs.readFileSync('test/fixtures/layers-station.json', 'utf8'));
  const { show } = loadShow(showFromStation(cfg).show);
  assert.ok(show.looks['main.am']);
  assert.ok(show.overlays['main.couch']);
  assert.equal(show.overlays['main.couch'].exclusive, 'main.talent');
  assert.ok(show.overlays['main.set_am']);
  assert.equal(show.overlays['main.set_am'].exclusive, 'main.scenic');
  let t = 0;
  const e = new LookEngine(show, { now: () => t });
  e.exec({ op: 'fire', look: 'main.am', fade: 0 });
  e.exec({ op: 'overlay', overlay: 'main.set_am', on: true });
  e.exec({ op: 'overlay', overlay: 'main.couch', on: true });
  t = 10_000;
  const res = e.resolved().main;
  // Imported as one-channel dimmers d1.<addr>: Morning talent, couch on ch 3, set_am on set.
  assert.equal(res['d1.1']?.intensity, 80);
  assert.equal(res['d1.3']?.intensity, 40);
  assert.equal(res['d1.5']?.intensity, 80);
  e.exec({ op: 'fire', look: 'main.night', fade: 0 });
  assert.ok(!e.rt('main').overlays.some(i => i.overlay === 'main.couch' && i.rel == null),
    'Night (talent base) releases the couch talent overlay');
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
