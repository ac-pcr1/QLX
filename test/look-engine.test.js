// QLX look engine: profiles to DMX, the resolver, fades, overlays and hits, GM and safe, state hand-over.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadShowFile } from '../src/look/showfile.js';
import { loadShow } from '../src/look/show.js';
import { normMode, renderFixture, bicolourSplit, kelvinRgb } from '../src/look/profile.js';
import { lerpParam, progress } from '../src/look/params.js';
import { LookEngine } from '../src/look/engine.js';
import { allFrames } from '../src/look/output.js';
import fs from 'node:fs';

const { show } = loadShowFile('examples/sample-show.qlx.json');
function rig(s = show) { let t = 1_000_000; const e = new LookEngine(s, { now: () => t }); return { e, at: ms => { t = 1_000_000 + ms; }, now: () => t }; }
const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b} (+/- ${eps})`);
const dmx = (e, space, u) => allFrames(e.show, e.resolved())[space][u];

// ---------- profiles ----------
test('profile: 8- and 16-bit slots, physical ranges, invert and fixed control channels', () => {
  const { mode } = normMode({ footprint: 5, slots: [
    { param: 'intensity', ch: 1, bits: 16 }, { param: 'cct', ch: 3, min: 2700, max: 6500 },
    { param: 'zoom', ch: 4, invert: true }, { param: 'fan', ch: 5, fixed: 17 }] });
  const d = new Uint8Array(512);
  renderFixture(mode, { intensity: 50, cct: 4600, zoom: 25 }, d, 11);
  assert.deepEqual([...d.slice(10, 15)], [0x80, 0x00, 128, 191, 17]); // 50 % = 32768; (4600-2700)/3800 = .5; zoom inverted
  renderFixture(mode, { intensity: 100, cct: 9000 }, d, 11);
  assert.deepEqual([...d.slice(10, 13)], [255, 255, 255]); // clamped to the slot's range
});

test('profile: bicolour split is linear in mireds and keeps full output', () => {
  const bi = { warm: 3200, cool: 5600 };
  assert.deepEqual(bicolourSplit(bi, 3200, 80), { warm: 80, cool: 0 });
  assert.deepEqual(bicolourSplit(bi, 5600, 80), { warm: 0, cool: 80 });
  const mid = 1e6 / ((1e6 / 3200 + 1e6 / 5600) / 2);
  const s = bicolourSplit(bi, mid, 80);
  near(s.warm, 80); near(s.cool, 80);
});

test('profile: RGBW from hue/sat or CCT, scaled by intensity when there is no dimmer channel', () => {
  const { mode } = normMode({ footprint: 4, slots: ['red', 'green', 'blue', 'white'].map((p, i) => ({ param: p, ch: i + 1 })) });
  const d = new Uint8Array(512);
  renderFixture(mode, { intensity: 100, hue: 0, sat: 100, _cm: 'hs' }, d, 1);
  assert.deepEqual([...d.slice(0, 4)], [255, 0, 0, 0]);
  renderFixture(mode, { intensity: 50, hue: 0, sat: 0, _cm: 'hs' }, d, 1);
  assert.deepEqual([...d.slice(0, 4)], [0, 0, 0, 128]); // white only
  renderFixture(mode, { intensity: 100, cct: 3000, _cm: 'cct' }, d, 1);
  assert.ok(d[0] > d[2], 'warm white has more red than blue');
  renderFixture(mode, { intensity: 100, red: 10, green: 20, blue: 30, white: 40, _cm: 'emit' }, d, 1);
  assert.deepEqual([...d.slice(0, 4)], [26, 51, 77, 102]);
  assert.deepEqual(kelvinRgb(6600).map(v => Math.round(v * 100)), [100, 100, 100]);
});

// ---------- golden frame ----------
test('golden DMX frame: Day fully up on the interview universe', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', space: 'interview', look: 'day' });
  at(10_000);
  const u = dmx(e, 'interview', 6);
  assert.deepEqual([...u.slice(0, 10)], [191, 255, 195, 176, 163, 195, 0, 102, 179, 179]);
  // key-l 75 % 16-bit; 5600 K in 2700..6500; key-r trimmed to 92 %; fill all cool at 40 %; backs 70 %
  assert.equal(u[99], 0, 'work light off');
  assert.equal(u.slice(10, 20).reduce((a, b) => a + b, 0), 0, 'unpatched slots stay 0');
});

// ---------- base looks ----------
test('base looks are absolute: what the next look does not set goes home', () => {
  const s2 = JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
  s2.looks.keysonly = { space: 'interview', set: { keys: { intensity: 50 } } };
  const { e, at } = rig(loadShow(s2).show);
  e.exec({ op: 'fire', look: 'day' }); at(10_000);
  assert.equal(e.space('interview')['back-l'].intensity, 70);
  e.exec({ op: 'fire', look: 'keysonly' }); at(20_000);
  assert.equal(e.space('interview')['back-l'].intensity, 0, 'backs went home');
  assert.equal(e.space('interview')['key-l'].cct, 5600, 'cct back to home');
});

test('fades: per-class time, split up/down, CCT in mireds, no jump when a look is re-fired mid-fade', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'day' });              // 3 s space default
  at(1500);
  near(e.space('interview')['back-l'].intensity, 35); // halfway to 70
  at(10_000);
  e.exec({ op: 'fire', look: 'night' });            // intensity up 2 / down 4, colour 4
  at(12_000);
  const s = e.space('interview');
  near(s['back-l'].intensity, 70 - 10 * 0.5);       // 70 -> 60 is down: half of 4 s
  near(s['bg-1'].intensity, 60);                    // 50 -> 60 is up: done in 2 s
  near(s['key-l'].cct, lerpParam('cct', 5600, 3600, 0.5));
  near(s['key-l'].cct, 1e6 / ((1e6 / 5600 + 1e6 / 3600) / 2));
  // Re-fire Day mid-fade: the frame just before and just after the press are the same.
  at(13_000);
  const before = JSON.stringify(allFrames(show, e.resolved()));
  e.exec({ op: 'fire', look: 'day' });
  assert.equal(JSON.stringify(allFrames(show, e.resolved())), before);
});

test('TAKE is idempotent: the same look twice gives the same output', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'night' }); at(10_000);
  const a = JSON.stringify(dmx(e, 'interview', 6));
  e.exec({ op: 'fire', look: 'day' }); at(11_000);
  e.exec({ op: 'fire', look: 'night' }); at(30_000);
  assert.equal(JSON.stringify(dmx(e, 'interview', 6)), a);
});

test('a fade time on the command overrides the look', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'day', fade: 0 });
  assert.equal(e.space('interview')['back-l'].intensity, 70);
  e.exec({ op: 'fire', look: 'night', fade: 10 }); at(5000);
  near(e.space('interview')['back-l'].intensity, 65);
});

test('looks follow their presets: change the preset, every look using it changes', () => {
  const s2 = JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
  s2.presets['key-day'].values.keys.intensity = 40;
  const { e, at } = rig(loadShow(s2).show);
  e.exec({ op: 'fire', look: 'day' }); at(10_000);
  assert.equal(e.space('interview')['key-l'].intensity, 40);
});

test('spaces are isolated: a look in one space leaves the other alone', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'flash-on' }); at(10_000);
  assert.equal(e.space('flash1')['flash1-key'].intensity, 80);
  assert.equal(e.space('interview')['key-l'].intensity, 0);
});

// ---------- overlays and hits ----------
test('overlay: LTP crossfade in, release back to the look underneath', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'night', fade: 0 });
  e.exec({ op: 'overlay', overlay: 'bg-red', on: true }); at(250);   // in 0.5 s
  near(e.space('interview')['bg-1'].hue, lerpParam('hue', 220, 0, 0.5)); // short way round: 220 -> 360
  at(1000);
  assert.equal(e.space('interview')['bg-1'].hue, 0);
  e.exec({ op: 'overlay', overlay: 'bg-red', on: false }); at(1500); // out 1 s
  near(e.space('interview')['bg-1'].hue, lerpParam('hue', 220, 0, 0.5));
  at(2000); e.tick();
  assert.equal(e.space('interview')['bg-1'].hue, 220);
  assert.equal(e.rt('interview').overlays.length, 0, 'finished overlay pruned');
});

test('overlay: an exclusive group swaps one for the other', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'night', fade: 0 });
  e.exec({ op: 'overlay', overlay: 'bg-red', on: true }); at(1000);
  e.exec({ op: 'overlay', overlay: 'bg-gold', on: true }); at(3000); e.tick();
  assert.deepEqual(e.status().interview.overlays, [{ overlay: 'bg-gold', level: 100 }]);
  assert.equal(e.space('interview')['bg-1'].hue, 45);
});

test('hit: in, hold, out, then gone; HTP so it never dims what is under it', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'night', fade: 0 });             // bg at 60
  e.exec({ op: 'overlay', overlay: 'goal', on: true });       // in 0, hold 2, out 1.5
  at(1000); assert.equal(e.space('interview')['bg-1'].intensity, 100);
  at(2750); near(e.space('interview')['bg-1'].intensity, 60); // halfway out: max(60, 100 * .5)
  at(2000 + 1500 * 0.1); near(e.space('interview')['bg-1'].intensity, 90);
  at(4000); e.tick();
  assert.equal(e.space('interview')['bg-1'].intensity, 60);
  assert.equal(e.rt('interview').overlays.length, 0);
});

test('hit retrigger: restart picks up from where it is; ignore and stack', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'night', fade: 0 });
  e.exec({ op: 'overlay', overlay: 'goal', on: true }); at(2750);
  e.exec({ op: 'overlay', overlay: 'goal', on: true });       // restart
  assert.equal(e.rt('interview').overlays.length, 1);
  at(3000); assert.equal(e.space('interview')['bg-1'].intensity, 100);
  at(4500); assert.equal(e.space('interview')['bg-1'].intensity, 100, 'hold restarted');

  const s2 = JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
  s2.overlays.goal.hit.retrigger = 'ignore';
  const r2 = rig(loadShow(s2).show);
  r2.e.exec({ op: 'overlay', overlay: 'goal', on: true }); r2.at(1000);
  assert.equal(r2.e.exec({ op: 'overlay', overlay: 'goal', on: true }).ignored, true);
  s2.overlays.goal.hit.retrigger = 'stack';
  const r3 = rig(loadShow(s2).show);
  r3.e.exec({ op: 'overlay', overlay: 'goal', on: true }); r3.at(1000);
  r3.e.exec({ op: 'overlay', overlay: 'goal', on: true });
  assert.equal(r3.e.rt('interview').overlays.length, 2);
});

// ---------- release, GM, safe ----------
test('release: base, overlays and programmer back to home over the space fade', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'day', fade: 0 });
  e.exec({ op: 'overlay', overlay: 'bg-red', on: true });
  e.rt('interview').programmer = [{ f: 'back-l', p: 'intensity', v: 5 }];
  at(1000);
  assert.equal(e.space('interview')['back-l'].intensity, 5, 'programmer on top');
  e.exec({ op: 'release', space: 'interview' }); at(2500);
  near(e.space('interview')['back-l'].intensity, 35);         // 70 -> 0 over 3 s, programmer gone
  at(10_000); e.tick();
  assert.equal(e.space('interview')['key-l'].intensity, 0);
  assert.equal(e.rt('interview').overlays.length, 0);
});

test('grand master scales intensity only, and never the work light', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'day', fade: 0 });
  e.exec({ op: 'gm', space: 'interview', level: 50, time: 2 }); at(1000);
  near(e.space('interview')['back-l'].intensity, 70 * 0.75);
  at(5000);
  near(e.space('interview')['back-l'].intensity, 35);
  assert.equal(e.space('interview')['key-l'].cct, 5600, 'colour untouched');
  e.exec({ op: 'blackout', space: 'interview' });
  e.exec({ op: 'panic', space: 'all' });
  const u = dmx(e, 'interview', 6);
  assert.equal(u[8], 0, 'backs blacked out');
  assert.equal(u[99], 255, 'work light at full over blackout');
  e.exec({ op: 'panic', space: 'all', on: false });
  assert.equal(dmx(e, 'interview', 6)[99], 0);
});

// ---------- state hand-over ----------
test('a second copy given the state record draws the same frame, mid-fade and mid-hit', () => {
  const a = rig();
  a.e.exec({ op: 'fire', look: 'day' }); a.at(1000);
  a.e.exec({ op: 'overlay', overlay: 'goal', on: true }); a.at(2200);
  const b = rig();
  b.at(2200);
  assert.equal(b.e.loadState(JSON.parse(JSON.stringify(a.e.state()))), true);
  assert.deepEqual(allFrames(show, b.e.resolved()), allFrames(show, a.e.resolved()));
  // An older record is refused.
  a.e.exec({ op: 'fire', look: 'night' });
  const old = b.e.state(); old.seq = 0;
  b.e.runtime.seq = 5;
  assert.equal(b.e.loadState(old), false);
});

test('fade math is a pure function of timestamps', () => {
  assert.equal(progress(1000, 0, 2, 0), 0.5);
  assert.equal(progress(1000, 0, 2, 1), 0);
  assert.equal(progress(1000, 0, 0, 0), 1);
  assert.equal(lerpParam('hue', 350, 10, 0.5), 0);
});

test('reloading the show keeps what is up, and drops what no longer exists', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'night', fade: 0 });
  e.exec({ op: 'overlay', overlay: 'bg-red', on: true }); at(1000);
  const s2 = JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
  delete s2.overlays['bg-red']; delete s2.triggers.gpi['3']; delete s2.triggers.gpi['4'];
  e.setShow(loadShow(s2).show);
  assert.equal(e.rt('interview').base.look, 'night');
  assert.equal(e.rt('interview').overlays.length, 0);
});

test('home is a palette: by fixture type, then measured tweaks per fixture; looks call other values', () => {
  const { e, at } = rig();
  const want = { 'key-l': 5600, 'key-r': 5520, fill: 5450, 'flash1-key': 5600 }; // type setpoints, key-r tweaked
  for (const [f, k] of Object.entries(want)) near(e.resolved()[show.fixtures[f].space][f].cct, k);
  e.exec({ op: 'fire', space: 'interview', look: 'night', fade: 0 });
  at(1);
  near(e.resolved().interview['key-l'].cct, 3600);
  e.exec({ op: 'release', space: 'interview' });
  at(120_000);
  for (const f of ['key-l', 'key-r', 'fill']) { near(e.resolved().interview[f].cct, want[f]); near(e.resolved().interview[f].intensity, 0); }
});

test('home palette: a space can pick its own, its home block wins, and a missing setpoint is a warning', () => {
  const raw = JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
  raw.presets['home-3200'] = { name: 'Home 3200', profiles: { 'bicolour-panel': { cct: 3200 } } };
  raw.spaces.flash1.homePalette = 'home-3200';
  raw.spaces.interview.home = { 'key-l': { cct: 4000 } };
  let r = loadShow(raw);
  assert.deepEqual(r.errors, []);
  const e = new LookEngine(r.show, { now: () => 0 });
  near(e.resolved().flash1['flash1-key'].cct, 3200);
  near(e.resolved().interview['key-l'].cct, 4000);
  near(e.resolved().interview['key-r'].cct, 5520);
  delete raw.homePalette;
  delete raw.spaces.flash1.homePalette;
  r = loadShow(raw);
  assert.ok(r.warnings.some(w => /no home CCT setpoint for bicolour-panel, bicolour-raw/.test(w)), r.warnings.join('\n'));
  raw.spaces.flash1.homePalette = 'nope';
  assert.ok(loadShow(raw).errors.some(x => /homePalette: no preset "nope"/.test(x)));
});

test('status: a running fade, overlay or hit says how long it runs and how long is left, for the button fill', () => {
  const { e, at } = rig();
  e.exec({ op: 'fire', look: 'night' });                       // intensity up 2 down 4, colour 4: 4 s in all
  at(1000);
  assert.deepEqual(e.status().interview.fade, { ms: 4000, left: 3000, look: 'night', via: 'take' });
  at(4000); assert.equal(e.status().interview.fade, undefined, 'done');
  e.exec({ op: 'back', space: 'interview' });                 // backFade unset: 2 s
  at(4500); assert.deepEqual(e.status().interview.fade, { ms: 2000, left: 1500, look: null, via: 'back' });
  e.exec({ op: 'overlay', overlay: 'bg-red', on: true });      // in 0.5
  at(4600); assert.deepEqual(e.status().interview.overlays[0].run, { ms: 500, left: 400, dir: 'in' });
  at(5000); e.exec({ op: 'overlay', overlay: 'bg-red', on: false });   // out 1
  at(5250); assert.deepEqual(e.status().interview.overlays[0].run, { ms: 1000, left: 750, dir: 'out' });
  e.exec({ op: 'overlay', overlay: 'goal', on: true });        // hit: in 0, hold 2, out 1.5
  at(6250); assert.deepEqual(e.status().interview.overlays.find(o => o.overlay === 'goal').run, { ms: 3500, left: 2500, dir: 'hit' });
});
