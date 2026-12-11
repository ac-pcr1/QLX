// QLX look engine milestone 3: FX (Wave, Chase, Random) with clock-anchored phase.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadShowFile } from '../src/look/showfile.js';
import { loadShow } from '../src/look/show.js';
import { LookEngine } from '../src/look/engine.js';
import { allFrames } from '../src/look/output.js';
import { rossTalkCommand } from '../src/look/triggers.js';
import { showFromStation } from '../src/look/import-station.js';
import { shapeAt } from '../src/look/fx.js';

const SAMPLE = 'examples/sample-show.qlx.json';
const { show } = loadShowFile(SAMPLE);
const sample = () => JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
const T0 = 1_000_000;
function rig(s = show, doc = undefined) { let t = T0; const e = new LookEngine(s, { now: () => t, doc }); return { e, at: ms => { t = T0 + ms; }, now: () => t }; }
const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b} (+/- ${eps})`);
const val = (e, f, p = 'intensity') => e.resolved().interview[f][p];
// Day up and settled at 10 s; FX start at 10 s in these tests.
function dayRig(editable = false) { const f = editable ? loadShowFile(SAMPLE) : { show }; const r = rig(f.show, f.doc); r.e.exec({ op: 'fire', look: 'day' }); r.at(10_000); return r; }
const errorsOf = mutate => { const d = sample(); mutate(d); return loadShow(d).errors; };
const has = (errors, re) => assert.ok(errors.some(x => re.test(x)), `expected an error matching ${re}, got:\n  ${errors.join('\n  ')}`);

// ---------- wave ----------
test('wave: shapes', () => {
  near(shapeAt('sine', 0), 0); near(shapeAt('sine', 0.5), 1); near(shapeAt('sine', 0.25), 0.5);
  assert.equal(shapeAt('square', 0.2), 1); assert.equal(shapeAt('square', 0.7), 0);
  near(shapeAt('triangle', 0.25), 0.5); near(shapeAt('ramp', 0.3), 0.3); near(shapeAt('saw', 0.3), 0.7);
});

test('wave: size swings either side of the value underneath, spread offsets the phase across the selection', () => {
  const { e, at } = dayRig();
  assert.equal(e.exec({ op: 'fx', fx: 'back-pulse', on: true }).message, 'FX BACK PULSE ON');
  // backs are at 70 in Day; size 20 over a 2 s period; back-r is half a cycle behind back-l (spread 100, two fixtures).
  at(11_000); near(val(e, 'back-l'), 90); near(val(e, 'back-r'), 50);
  at(12_000); near(val(e, 'back-l'), 50); near(val(e, 'back-r'), 90);
  at(12_500); near(val(e, 'back-l'), 70); near(val(e, 'back-r'), 70);
  // keys are not in the FX
  near(val(e, 'key-l'), 75);
});

test('wave: the level fades in over IN, so the first moment is the look underneath', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  near(val(e, 'back-l'), 70); near(val(e, 'back-r'), 70);
  at(10_500); assert.equal(e.status().interview.fx[0].level, 50);
});

test('wave: absolute low/high on hue goes all the way round the wheel', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'bg-rainbow', on: true });
  // ramp 0..360 over 6 s, spread 100 over three fixtures: bg-1 leads, bg-2 a third behind
  at(13_000); near(val(e, 'bg-1', 'hue'), 180); near(val(e, 'bg-2', 'hue'), 60); near(val(e, 'bg-3', 'hue'), 300);
});

// ---------- the clock ----------
test('phase is anchored to the clock: a second copy given the state record draws the same frame, now and later', () => {
  const a = dayRig();
  a.e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  a.e.exec({ op: 'fx', fx: 'bg-flicker', on: true });
  a.at(13_337);
  const b = rig(); b.at(13_337);
  assert.equal(b.e.loadState(JSON.parse(JSON.stringify(a.e.state()))), true);
  assert.deepEqual(allFrames(show, b.e.resolved()), allFrames(show, a.e.resolved()));
  // No ticks or messages between them: each copy works the frame out from the clock alone.
  for (const ms of [14_000, 17_123, 25_001]) { a.at(ms); b.at(ms); assert.deepEqual(allFrames(show, b.e.resolved()), allFrames(show, a.e.resolved()), `at ${ms}`); }
});

test('RATE changes speed in place: no jump, and RESET goes back to the show rate from where it got to', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  at(11_300);
  const before = val(e, 'back-l');
  assert.equal(e.exec({ op: 'fxrate', fx: 'back-pulse', rate: { hz: 1 } }).message, 'FX BACK PULSE RATE 1 HZ');
  near(val(e, 'back-l'), before, 1e-9);
  assert.deepEqual(e.status().interview.fx[0], { fx: 'back-pulse', level: 100, hz: 1, rate: { hz: 1 } });
  // a whole cycle at 1 Hz later it is back where it was
  at(12_300); near(val(e, 'back-l'), before, 1e-6);
  at(12_550);
  const mid = val(e, 'back-l');
  assert.equal(e.exec({ op: 'fxrate', fx: 'back-pulse', rate: null }).message, 'FX BACK PULSE RATE FROM SHOW');
  near(val(e, 'back-l'), mid, 1e-9);
  assert.equal(e.status().interview.fx[0].hz, 0.5);
  // BPM and PERIOD are the same thing said another way
  e.exec({ op: 'fxrate', fx: 'back-pulse', rate: { bpm: 90 } }); assert.equal(e.status().interview.fx[0].hz, 1.5);
  e.exec({ op: 'fxrate', fx: 'back-pulse', rate: { period: 4 } }); assert.equal(e.status().interview.fx[0].hz, 0.25);
  assert.equal(e.exec({ op: 'fxrate', fx: 'bg-wipe', rate: { hz: 1 } }).ok, false, 'not running');
  assert.equal(e.exec({ op: 'fxrate', fx: 'back-pulse', rate: { hz: 0 } }).ok, false);
});

test('editing the rate in the show re-anchors a running FX: no jump', () => {
  const { e, at } = dayRig(true);
  e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  at(11_300);
  const before = val(e, 'back-l');
  assert.equal(e.exec({ op: 'fields', kind: 'fx', id: 'back-pulse', set: { rate: { hz: 2 } } }).ok, true);
  near(val(e, 'back-l'), before, 1e-9);
  assert.equal(e.status().interview.fx[0].hz, 2);
});

// ---------- chase ----------
test('chase: weighted steps, a fade at the head of each step, and a left-out parameter shows what is under it', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'win', on: true });
  // 1.25 s a pass; weights 1, 1, 0.5, so steps start at 0, 0.5 and 1.0 s; fade 20 % of each step
  at(10_300); near(val(e, 'bg-1'), 100); near(val(e, 'bg-1', 'hue'), 0); near(val(e, 'bg-1', 'sat'), 100);
  at(10_800); near(val(e, 'bg-1', 'hue'), 220); near(val(e, 'bg-1', 'sat'), 85);
  at(11_150); near(val(e, 'bg-1'), 20);
  // the next pass fades up from the last step, not from the look
  at(11_300); near(val(e, 'bg-1'), 60);
  at(11_400); near(val(e, 'bg-1'), 100); near(val(e, 'bg-1', 'hue'), 0);
  // spread 0: all three together
  assert.deepEqual(['bg-1', 'bg-2', 'bg-3'].map(f => val(e, f, 'hue')), [0, 0, 0]);
  // the first step fades in from the look underneath (bg at 50 in Day)
  const r2 = dayRig(); r2.e.exec({ op: 'fx', fx: 'win', on: true }); r2.at(10_050); near(val(r2.e, 'bg-1'), 75);
});

test('chase: BPM counts steps, bounce runs there and back without repeating the end steps, spread spreads the steps', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'bg-wipe', on: true });
  assert.equal(e.status().interview.fx[0].hz, 1, '120 BPM over two steps is one pass a second');
  // Bounce over two steps is 0, 1, 0, 1: bg-1 at full on step 0, out on step 1.
  at(10_400); near(val(e, 'bg-1'), 100);
  at(10_900); near(val(e, 'bg-1'), 0);
  at(11_400); near(val(e, 'bg-1'), 100);
  // palette steps: hue from bg-blue all the way
  const blue = show.presets['bg-blue'].values['bg-1'].hue;
  for (const ms of [10_400, 10_650, 10_900]) { at(ms); near(val(e, 'bg-1', 'hue'), blue); }
});

test('chase: bounce over three steps runs 0 1 2 1 and round again; reverse runs backwards', () => {
  const d = sample();
  const steps = [{ intensity: 10 }, { intensity: 20 }, { intensity: 30 }];
  d.fx.b = { name: 'B', space: 'interview', type: 'chase', targets: ['bg'], direction: 'bounce', spread: 0, steps, bpm: 60 };
  d.fx.r = { name: 'R', space: 'interview', type: 'chase', targets: ['backs'], direction: 'reverse', spread: 0, steps, bpm: 60 };
  const { e, at } = rig(loadShow(d).show);
  e.exec({ op: 'fire', look: 'day', fade: 0 }); e.exec({ op: 'fx', fx: 'b', on: true }); e.exec({ op: 'fx', fx: 'r', on: true });
  const got = [], rev = [];
  for (let k = 0; k < 8; k++) { at(k * 1000 + 500); got.push(val(e, 'bg-1')); rev.push(val(e, 'back-l')); }
  assert.deepEqual(got, [10, 20, 30, 20, 10, 20, 30, 20]);
  assert.deepEqual(rev, [30, 20, 10, 30, 20, 10, 30, 20]);
});

test('chase: random direction is a shuffle that repeats exactly on every copy, with no step twice in a row', () => {
  const d = sample();
  d.fx.shuffle = { name: 'Shuffle', space: 'interview', type: 'chase', targets: ['bg'], direction: 'random', spread: 0,
    steps: [{ intensity: 10 }, { intensity: 20 }, { intensity: 30 }, { intensity: 40 }], bpm: 60 };
  const s = loadShow(d).show;
  const a = rig(s), b = rig(s);
  for (const r of [a, b]) { r.e.exec({ op: 'fire', look: 'day', fade: 0 }); r.e.exec({ op: 'fx', fx: 'shuffle', on: true }); }
  const seen = [];
  for (let k = 0; k < 24; k++) {
    a.at(k * 1000 + 600); b.at(k * 1000 + 600);
    const v = val(a.e, 'bg-1');
    assert.equal(v, val(b.e, 'bg-1'));
    if (k > 0) assert.notEqual(v, seen[k - 1], `step ${k} repeats`);
    seen.push(v);
  }
  for (let p = 0; p < 6; p++) assert.deepEqual(seen.slice(p * 4, p * 4 + 4).sort(), [10, 20, 30, 40], `pass ${p} plays each step once`);
});

// ---------- random ----------
test('random: stays inside low..high, the same on every copy, and a new seed gives a new pattern', () => {
  const a = dayRig(), b = dayRig();
  a.e.exec({ op: 'fx', fx: 'bg-flicker', on: true }); b.e.exec({ op: 'fx', fx: 'bg-flicker', on: true });
  const d = sample(); d.fx['bg-flicker'].seed = 8;
  const c = rig(loadShow(d).show); c.e.exec({ op: 'fire', look: 'day' }); c.at(10_000); c.e.exec({ op: 'fx', fx: 'bg-flicker', on: true });
  let differs = false;
  const values = new Set();
  for (let ms = 10_000; ms < 14_000; ms += 37) {
    a.at(ms); b.at(ms); c.at(ms);
    const v = val(a.e, 'bg-2');
    assert.equal(v, val(b.e, 'bg-2'));
    if (ms >= 10_000 + 8) { assert.ok(v >= 40 - 1e-9 && v <= 100 + 1e-9, `${v} out of range`); values.add(Math.round(v)); }
    if (Math.abs(v - val(c.e, 'bg-2')) > 1) differs = true;
  }
  assert.ok(values.size > 10, 'it moves');
  assert.ok(differs, 'seed 8 is not seed 7');
});

test('random: smooth glides between values, smooth 0 jumps', () => {
  const d = sample(); d.fx['bg-flicker'].smooth = 0;
  const hard = rig(loadShow(d).show); hard.e.exec({ op: 'fire', look: 'day', fade: 0 }); hard.e.exec({ op: 'fx', fx: 'bg-flicker', on: true });
  // rate 8: a new value every 125 ms; with smooth 0 it holds flat inside a bucket
  hard.at(1_010); const x = val(hard.e, 'bg-1'); hard.at(1_110); assert.equal(val(hard.e, 'bg-1'), x);
  const soft = rig(); soft.e.exec({ op: 'fire', look: 'day', fade: 0 }); soft.e.exec({ op: 'fx', fx: 'bg-flicker', on: true });
  // smooth 50: the first half of each bucket glides from the last value, the second half holds
  soft.at(1_070); const y = val(soft.e, 'bg-1'); soft.at(1_120); assert.equal(val(soft.e, 'bg-1'), y);
  let steps = 0, last = null;
  for (let ms = 1_000; ms < 1_062; ms += 4) { soft.at(ms); const v = val(soft.e, 'bg-1'); if (last != null && Math.abs(v - last) > 1e-9) steps++; last = v; }
  assert.ok(steps > 5, 'glides');
});

// ---------- start, stop, take ----------
test('a duration runs out and fades over OUT; TAKE stops an FX set to stop on a TAKE and nothing else', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'win', on: true });
  e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  at(20_000); assert.equal(e.status().interview.fx.find(f => f.fx === 'win').level, 100);
  at(21_000); assert.equal(e.status().interview.fx.find(f => f.fx === 'win').level, 50);
  at(22_001); e.tick();
  assert.deepEqual(e.rt('interview').fx.map(i => i.fx), ['back-pulse']);
  e.exec({ op: 'fx', fx: 'win', on: true });
  at(23_000);
  e.exec({ op: 'fire', look: 'night' });
  at(24_000);
  const fx = e.status().interview.fx;
  assert.equal(fx.find(f => f.fx === 'win').level, 50, 'win fades over its OUT');
  assert.equal(fx.find(f => f.fx === 'back-pulse').level, 100, 'back pulse keeps running over the new look');
});

test('BACK moves only the base look: FX keep running, and one a TAKE stopped does not come back', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  e.exec({ op: 'fx', fx: 'win', on: true });
  at(11_000);
  e.exec({ op: 'fire', look: 'night' });
  at(16_000);
  assert.deepEqual(e.status().interview.fx.map(f => f.fx), ['back-pulse']);
  assert.equal(e.exec({ op: 'back', space: 'interview' }).message, 'BACK TO DAY');
  at(17_000);
  assert.deepEqual(e.status().interview.fx.map(f => [f.fx, f.level]), [['back-pulse', 100]]);
  // and the pulse rides on Day again, on the same phase it had all along (15 s = 7.5 cycles: back-l at the top)
  at(25_000); near(val(e, 'back-l'), 90); near(val(e, 'back-r'), 50);
});

test('RELEASE takes every FX in the space out with its OUT time; RELEASE FX with no name does the same, alone', () => {
  const a = dayRig();
  a.e.exec({ op: 'fx', fx: 'back-pulse', on: true }); a.e.exec({ op: 'fx', fx: 'bg-rainbow', on: true });
  a.at(12_000);
  a.e.exec({ op: 'release', space: 'interview' });
  a.at(12_500);
  assert.deepEqual(a.e.status().interview.fx.map(f => [f.fx, f.level]), [['back-pulse', 50]]);
  const b = dayRig();
  b.e.exec({ op: 'fx', fx: 'back-pulse', on: true }); b.e.exec({ op: 'fx', fx: 'bg-rainbow', on: true });
  b.at(12_000);
  assert.equal(b.e.exec({ op: 'fx', space: 'interview', fx: 'all', on: false }).message, 'FX INTERVIEW OFF');
  assert.equal(b.e.rt('interview').base.look, 'day', 'the look stays');
  b.at(14_000); b.e.tick();
  assert.deepEqual(b.e.rt('interview').fx, []);
  assert.equal(b.e.exec({ op: 'fx', space: 'interview', fx: 'all', on: false }).ignored, true);
});

test('RELEASE FX! / cut drops every FX now with no OUT fade', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'back-pulse', on: true }); e.exec({ op: 'fx', fx: 'bg-rainbow', on: true });
  at(12_000);
  assert.equal(e.exec({ op: 'fx', space: 'interview', fx: 'all', on: false, cut: true }).message, 'FX INTERVIEW CUT');
  assert.deepEqual(e.rt('interview').fx, []);
  assert.deepEqual(e.status().interview.fx, []);
  assert.equal(e.rt('interview').base.look, 'day', 'the look stays');
});

test('STOP ALL FX!! cuts FX in every space; STOP ALL FX! cuts only the named space', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  at(12_000);
  assert.ok(e.status().interview.fx.length);
  assert.equal(e.exec({ op: 'fx', space: 'interview', fx: 'all', on: false, cut: true }).message, 'FX INTERVIEW CUT');
  assert.deepEqual(e.status().interview.fx, []);
  e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  at(13_000);
  assert.equal(e.exec({ op: 'fx', space: 'all', fx: 'all', on: false, cut: true }).message, 'FX ALL CUT');
  for (const sid of Object.keys(e.status())) assert.deepEqual(e.status()[sid].fx, [], sid);
});

test('exclusive: starting one background FX takes the other out', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'bg-rainbow', on: true });
  at(11_000);
  e.exec({ op: 'fx', fx: 'bg-wipe', on: true });
  at(11_001);
  assert.deepEqual(e.status().interview.fx.map(f => f.fx), ['bg-wipe']);
});

test('started again while running it is ignored; started again while fading out it comes back on the same phase', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  at(12_000);
  const r = e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  assert.equal(r.ignored, true); assert.equal(r.message, 'FX BACK PULSE ALREADY RUNNING');
  e.exec({ op: 'fx', fx: 'back-pulse', on: false });
  at(12_500);
  e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  const inst = e.rt('interview').fx;
  assert.equal(inst.length, 1);
  assert.equal(inst[0].anchor.at, T0 + 10_000, 'same phase');
  assert.equal(e.status().interview.fx[0].level, 50, 'up from where it got to');
  at(13_000); assert.equal(e.status().interview.fx[0].level, 100);
});

test('GM and SAFE sit above FX; the record of the programmer leaves FX out', () => {
  const { e, at } = dayRig();
  e.exec({ op: 'fx', fx: 'back-pulse', on: true });
  at(11_000);
  e.exec({ op: 'gm', space: 'interview', level: 50 });
  near(val(e, 'back-l'), 45);
  e.exec({ op: 'gm', space: 'interview', level: 0 });
  assert.equal(val(e, 'back-l'), 0);
  // the programmer's view of "what is up" for a relative set is the stage without FX
  e.exec({ op: 'gm', space: 'interview', level: 100 });
  e.exec({ op: 'set', space: 'interview', layer: 'programmer', targets: ['fix:back-l'], values: { intensity: { rel: 10 } } });
  at(20_000); near(val(e, 'back-l'), 80);
});

// ---------- the show file ----------
test('show file: FX are checked like everything else', () => {
  has(errorsOf(d => { d.fx.x = { space: 'interview', type: 'spin', targets: ['bg'] }; }), /FX x: type/);
  has(errorsOf(d => { d.fx.x = { space: 'interview', type: 'wave', targets: ['bg'], size: 10, low: 0 }; }), /size.*not both/);
  has(errorsOf(d => { d.fx.x = { space: 'interview', type: 'wave', targets: ['bg'], period: 2, rate: 1 }; }), /FX x/);
  has(errorsOf(d => { d.fx.x = { space: 'interview', type: 'chase', targets: ['bg'], steps: [] }; }), /FX x.*step/);
  has(errorsOf(d => { d.fx.x = { space: 'interview', type: 'wave', targets: ['nope'] }; }), /FX x/);
  { const d = sample(); d.fx.x = { space: 'interview', type: 'wave', param: 'zoom', targets: ['bg'] }; has(loadShow(d).warnings, /FX x: no target has a zoom/); }
  has(errorsOf(d => { d.triggers.gpi['7'] = { op: 'fx', space: 'interview', fx: 'nope', on: true }; }), /nope/i);
  assert.deepEqual(errorsOf(() => {}), []);
});

test('RossTalk: FX on and off, all off, and a live rate', () => {
  const cmd = line => rossTalkCommand(show, line).cmd;
  assert.deepEqual(cmd('FX interview back-pulse'), { op: 'fx', space: 'interview', fx: 'back-pulse', on: true });
  assert.deepEqual(cmd('FX interview back-pulse OFF'), { op: 'fx', space: 'interview', fx: 'back-pulse', on: false });
  assert.deepEqual(cmd('FX interview ALL OFF'), { op: 'fx', space: 'interview', fx: 'all', on: false });
  assert.deepEqual(cmd('FXRATE interview back-pulse BPM 128'), { op: 'fxrate', space: 'interview', fx: 'back-pulse', rate: { bpm: 128 } });
  assert.deepEqual(cmd('FXRATE interview back-pulse 2.5'), { op: 'fxrate', space: 'interview', fx: 'back-pulse', rate: { hz: 2.5 } });
  assert.deepEqual(cmd('FXRATE interview back-pulse RESET'), { op: 'fxrate', space: 'interview', fx: 'back-pulse', rate: null });
});

// ---------- programming ----------
test('RECORD FX makes a wave on the selection with no Setup PIN; UPDATE changes its type; DELETE takes it out of the stage', () => {
  const { e, at } = dayRig(true);
  let r = e.exec({ op: 'record', space: 'interview', kind: 'fx', id: 'keys-wave', mode: 'record', targets: ['group:keys'] });
  assert.equal(r.ok, true, r.message);
  assert.equal(e.show.fx['keys-wave'].type, 'wave');
  assert.deepEqual(e.show.fx['keys-wave'].fixtures, ['key-l', 'key-r']);
  r = e.exec({ op: 'fields', kind: 'fx', id: 'keys-wave', set: { size: 10, rate: { bpm: 30 } } });
  assert.equal(r.ok, true, r.message);
  e.exec({ op: 'fx', fx: 'keys-wave', on: true });
  at(13_000); near(val(e, 'key-l'), 85); // 30 BPM = 0.5 Hz; 3 s = 1.5 cycles, key-l at the top
  r = e.exec({ op: 'record', space: 'interview', kind: 'fx', id: 'keys-wave', mode: 'update', type: 'chase' });
  assert.equal(r.ok, true, r.message);
  assert.equal(e.show.fx['keys-wave'].type, 'chase');
  assert.equal(e.show.fx['keys-wave'].size, undefined);
  assert.equal(e.exec({ op: 'fields', kind: 'fx', id: 'keys-wave', set: { shape: 'sine' } }).message, 'FX KEYS-WAVE IS A CHASE: NO SHAPE');
  assert.equal(e.exec({ op: 'delete', kind: 'fx', id: 'keys-wave' }).ok, true);
  assert.deepEqual(e.rt('interview').fx, []);
  // an FX a trigger uses cannot be deleted
  assert.equal(e.exec({ op: 'delete', kind: 'fx', id: 'win' }).ok, false);
});

// ---------- import ----------
test('kfsn: a station chase becomes a chase FX that holds each step and lets the look show through the groups it leaves out', () => {
  const cfg = JSON.parse(fs.readFileSync('stations/kfsn/station.json', 'utf8'));
  const { show: s } = loadShow(showFromStation(cfg).show);
  const X = s.fx['main.bigwin'];
  assert.equal(X.type, 'chase'); assert.equal(X.duration, 20); assert.equal(X.out, 2); assert.equal(X.exclusive, 'main.chases');
  const C = cfg.spaces.find(x => x.id === 'main').chases.bigwin;
  let t = 0;
  const e = new LookEngine(s, { now: () => t });
  e.exec({ op: 'fire', space: 'main', look: 'main.night', fade: 0 });
  t = 10_000;
  const under = e.resolved().main;
  e.exec({ op: 'fx', fx: 'main.bigwin', on: true });
  let start = 10_000;
  for (const st of C.steps.slice(0, 3)) {
    t = start + (st.fade + st.hold / 2) * 1000;
    const res = e.resolved().main;
    for (const [g, level] of Object.entries(st.groups)) for (const f of s.groups[`main.${g}`].members) {
      const p = s.fixtures[f].params.has('intensity') ? 'intensity' : Object.keys(res[f])[0];
      near(res[f][p], level, 0.5);
    }
    const named = new Set(Object.keys(st.groups).flatMap(g => s.groups[`main.${g}`].members));
    for (const f of Object.keys(under)) if (!named.has(f) && !X.fixtures.includes(f)) assert.deepEqual(res[f], under[f], f);
    start += (st.fade + st.hold) * 1000;
  }
});
