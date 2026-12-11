// QLX look engine, milestone 2: the programmer and MANUAL layers, and recording into the show file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadShowFile } from '../src/look/showfile.js';
import { loadShow } from '../src/look/show.js';
import { LookEngine } from '../src/look/engine.js';

const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b} (+/- ${eps})`);
function rig() {
  const { show, doc } = loadShowFile('examples/sample-show.qlx.json');
  let t = 1_000_000;
  const saved = [];
  const e = new LookEngine(show, { now: () => t, doc, onShowChange: d => saved.push(d) });
  const run = cmd => e.exec({ space: 'interview', ...cmd });
  const set = (targets, values, more = {}) => run({ op: 'set', layer: 'programmer', targets, values, ...more });
  const out = (opts) => e.resolved(t, opts).interview;
  return { e, run, set, out, saved, at: ms => { t = 1_000_000 + ms; } };
}

// ---------- the programmer ----------
test('programmer: reaches stage off air, holds to the stage map on air', () => {
  const { e, run, set, out, at } = rig();
  run({ op: 'fire', look: 'day' }); at(10_000);
  assert.equal(set(['fix:key-l'], { intensity: 20 }).ok, true);
  near(out()['key-l'].intensity, 20);
  run({ op: 'onair', on: true });
  near(out()['key-l'].intensity, 75, 0.01);           // on air: the look, not the programmer
  near(out({ preview: true })['key-l'].intensity, 20); // the stage map still shows it
  assert.equal(e.status().interview.onStage, false);
  run({ op: 'onair', on: false });
  near(out()['key-l'].intensity, 20);
});

test('programmer: only clear and release take it away; TAKE keeps it, and clears MANUAL', () => {
  const { e, run, set, at } = rig();
  set(['group:keys'], { intensity: 30 });
  run({ op: 'set', layer: 'manual', targets: ['fix:fill'], values: { intensity: 90 } });
  run({ op: 'fire', look: 'night' }); at(5000);
  assert.equal(e.rt('interview').programmer.length, 2);
  assert.equal(e.rt('interview').manual.length, 0, 'TAKE clears MANUAL');
  run({ op: 'clear', layer: 'programmer', targets: ['fix:key-r'] });
  assert.deepEqual(e.rt('interview').programmer.map(x => x.f), ['key-l']);
  run({ op: 'release' });
  assert.equal(e.rt('interview').programmer.length, 0);
});

test('programmer: AT TIME fades the fixtures to what is underneath, then they leave the layer', () => {
  const { e, run, set, out, at } = rig();
  run({ op: 'fire', look: 'day' }); at(10_000);
  const look = out()['key-l'].intensity;
  set(['group:keys'], { intensity: 20 });
  set(['fix:fill'], { intensity: 90 });
  near(out()['key-l'].intensity, 20);
  assert.equal(run({ op: 'clear', layer: 'programmer', targets: ['group:keys'], time: 2 }).ok, true);
  assert.equal(e.status().interview.programmerFixtures, 1, 'fading-out fixtures no longer count as programmed');
  near(out()['key-l'].intensity, 20);
  at(11_000);
  near(out()['key-l'].intensity, (20 + look) / 2);
  assert.equal(e.tick(), false, 'still fading');
  at(12_000);
  near(out()['key-l'].intensity, look);
  assert.equal(e.tick(), true);
  assert.deepEqual(e.rt('interview').programmer.map(x => x.f), ['fill'], 'the keys are gone, the fill stays');
  near(out()['fill'].intensity, 90);
});

test('programmer: a TAKE during an AT TIME fade is followed, and RECORD skips the fading fixtures', () => {
  const plain = rig();
  plain.run({ op: 'fire', look: 'night', fade: 0 }); plain.at(10_000);
  const night = plain.out()['key-l'].intensity;
  const { e, run, set, out, at } = rig();
  run({ op: 'fire', look: 'day' }); at(10_000);
  set(['fix:key-l'], { intensity: 20 });
  set(['fix:fill'], { intensity: 90 });
  run({ op: 'clear', layer: 'programmer', targets: ['fix:key-l'], time: 4 });
  run({ op: 'fire', look: 'night', fade: 0 });
  at(12_000);
  near(out()['key-l'].intensity, (20 + night) / 2);
  at(14_000);
  near(out()['key-l'].intensity, night);
  at(12_000);
  assert.equal(run({ op: 'record', mode: 'record', kind: 'look', id: 'fading' }).ok, true);
  const rec = e.doc.looks.fading.set;
  assert.equal(JSON.stringify(rec).includes('key-l'), false, `key-l was fading out: ${JSON.stringify(rec)}`);
});

test('MANUAL: stays through TAKE when the space says keep, and shows on air', () => {
  const { show, doc } = loadShowFile('examples/sample-show.qlx.json');
  doc.spaces.interview.manualOnTake = 'keep';
  const { show: s2 } = loadShow(doc);
  let t = 0;
  const e = new LookEngine(s2, { now: () => t, doc });
  e.exec({ op: 'onair', space: 'interview', on: true });
  e.exec({ op: 'set', space: 'interview', layer: 'manual', targets: ['group:bg'], values: { intensity: 10 } });
  e.exec({ op: 'fire', space: 'interview', look: 'day' }); t = 10_000;
  near(e.resolved(t).interview['bg-1'].intensity, 10);
  assert.ok(show);
});

test('programmer: relative values and clamping start from what shows now', () => {
  const { e, set, out, run, at } = rig();
  run({ op: 'fire', look: 'day' }); at(10_000);
  set(['fix:fill'], { intensity: { rel: 15 } });
  near(out()['fill'].intensity, 55);
  set(['fix:fill'], { intensity: { rel: 80 } });
  near(out()['fill'].intensity, 100);
  assert.equal(e.rt('interview').programmer.at(-1).v, 100, 'clamped to the range');
  assert.match(set(['fix:fill'], { intensity: -20 }).message, /OUTSIDE 0\.\.100/);
});

test('programmer: TIME fades from what shows to the new value', () => {
  const { set, out, run, at } = rig();
  run({ op: 'fire', look: 'day' }); at(10_000);
  set(['fix:fill'], { intensity: 80 }, { time: 4 });
  at(12_000);
  near(out()['fill'].intensity, 60, 0.5);
  at(14_500);
  near(out()['fill'].intensity, 80);
});

test('programmer: palette references follow palette edits; GM and SAFE still win', () => {
  const { e, run, set, out } = rig();
  set(['group:keys'], {}, { presets: ['key-day'] });
  near(out()['key-l'].intensity, 75);
  assert.deepEqual(e.rt('interview').programmer[0].v, { preset: 'key-day' });
  e.doc.presets['key-day'].values.keys.intensity = 60;
  const r = loadShow(e.doc); e.setShow(r.show);
  near(out()['key-l'].intensity, 60);
  run({ op: 'gm', level: 50 });
  near(out()['key-l'].intensity, 30);
  run({ op: 'panic', on: true });
  near(out()['work'].intensity, 100);
});

test('programmer: errors name what was wrong', () => {
  const { e, set, run } = rig();
  assert.equal(set(['fix:nope'], { intensity: 5 }).ok, false);
  assert.equal(set(['group:backs'], { hue: 20 }).message, 'NO HUE IN SELECTION');
  assert.equal(run({ op: 'set', layer: 'programmer', targets: ['fix:flash1-key'], values: { intensity: 5 } }).ok, true);
  assert.equal(e.rt('flash1').programmer.some(x => x.f === 'flash1-key'), true);
});

test('triggers carry playback commands only', () => {
  const { doc } = loadShowFile('examples/sample-show.qlx.json');
  doc.triggers.gpi['7'] = { op: 'record', space: 'interview', kind: 'look', id: 'x', mode: 'record' };
  const r = loadShow(doc);
  assert.ok(r.errors.some(m => /not a playback command/.test(m)), r.errors.join('; '));
});

test('programmer state survives a hand-over (loadState) and drops what no longer exists', () => {
  const a = rig(), b = rig();
  a.set(['group:keys'], { intensity: 40 });
  assert.equal(b.e.loadState(a.e.state()), true);
  assert.equal(b.e.rt('interview').programmer.length, 2);
  b.run({ op: 'delete', kind: 'look', id: 'day' }); // refused: a trigger uses it
  assert.ok(b.e.show.looks.day);
});

// ---------- recording ----------
test('RECORD LOOK: new name creates from the programmer, compacts groups, saves the file', () => {
  const { e, set, run, saved } = rig();
  set(['group:keys'], { intensity: 70, cct: 4300 });
  set(['group:bg'], { intensity: 20 });
  const r = run({ op: 'record', mode: 'record', kind: 'look', id: 'chat' });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(e.doc.looks.chat.set, { keys: { intensity: 70, cct: 4300 }, bg: { intensity: 20 } });
  assert.equal(e.doc.looks.chat.space, 'interview');
  assert.equal(saved.length, 1);
  assert.ok(e.show.looks.chat);
});

test('RECORD LOOK: a name in use asks REPLACE once; an empty programmer records nothing', () => {
  const { e, set, run } = rig();
  assert.equal(run({ op: 'record', mode: 'record', kind: 'look', id: 'chat' }).message, 'NOTHING SELECTED');
  set(['fix:fill'], { intensity: 33 });
  const r = run({ op: 'record', mode: 'record', kind: 'look', id: 'day' });
  assert.equal(r.ok, false);
  assert.equal(r.ask.question, 'REPLACE LOOK DAY?');
  assert.equal(run(r.ask.options[0].cmd).ok, true);
  assert.deepEqual(e.doc.looks.day.set, { fill: { intensity: 33 } });
  assert.deepEqual(e.doc.looks.day.tags, ['day', '2shot'], 'other fields stay');
});

test('RECORD with a base look, and UPDATE, keep what the look had', () => {
  const { e, set, run } = rig();
  set(['fix:fill'], { intensity: 10 });
  assert.equal(run({ op: 'record', mode: 'record', kind: 'look', id: 'day2', base: 'day' }).ok, true);
  assert.equal(e.doc.looks.day2.set.fill.intensity, 10);
  assert.deepEqual(e.doc.looks.day2.set.keys, { preset: 'key-day' });
  run({ op: 'clear', layer: 'programmer' });
  set(['group:backs'], { intensity: 55 });
  assert.equal(run({ op: 'record', mode: 'update', kind: 'look', id: 'night' }).ok, true);
  assert.equal(e.doc.looks.night.set.backs.intensity, 55);
  assert.equal(e.doc.looks.night.set.fill.intensity, 30);
});

test('UPDATE over a palette asks once: update the palette, or this look only', () => {
  const { e, set, run } = rig();
  set(['group:keys'], { intensity: 50 });
  const r = run({ op: 'record', mode: 'update', kind: 'look', id: 'day' });
  assert.equal(r.ok, false);
  assert.match(r.ask.question, /UPDATE .* \/ THIS LOOK ONLY\?/);
  const [pal, only] = r.ask.options;
  const a = rig(); a.set(['group:keys'], { intensity: 50 });
  assert.equal(a.run(pal.cmd).ok, true);
  assert.equal(a.e.doc.presets['key-day'].values.keys.intensity, 50);
  assert.deepEqual(a.e.doc.looks.day.set.keys, { preset: 'key-day' });
  assert.equal(run(only.cmd).ok, true);
  assert.equal(e.doc.presets['key-day'].values.keys.intensity, 75);
  assert.equal(e.doc.looks.day.set.keys.intensity, 50);
});

test('RECORD STAGE records what shows, not only the programmer', () => {
  const { e, run, at } = rig();
  run({ op: 'fire', look: 'day' }); at(10_000);
  assert.equal(run({ op: 'record', mode: 'record', kind: 'look', id: 'snap', stage: true }).ok, true);
  const { show } = loadShow(e.doc);
  assert.ok(Object.keys(e.doc.looks.snap.set).length > 0);
  assert.ok(show.looks.snap);
});

test('RECORD palettes: CP keeps colour only, programmer turns into palette references', () => {
  const { e, set, run } = rig();
  set(['group:bg'], { intensity: 40, hue: 200, sat: 50 });
  const r = run({ op: 'record', mode: 'record', kind: 'preset', id: 'cp3', number: 3, palette: 'color' });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(e.doc.presets.cp3.values, { bg: { hue: 200, sat: 50 } });
  assert.equal(e.doc.presets.cp3.name, 'CP 3');
  const prog = e.rt('interview').programmer;
  assert.deepEqual(prog.filter(x => x.p === 'hue').map(x => x.v), [{ preset: 'cp3' }, { preset: 'cp3' }, { preset: 'cp3' }]);
  assert.equal(prog.find(x => x.p === 'intensity').v, 40);
  // A second CP 3 under another id is a duplicate number.
  e.doc.presets.other = { name: 'x', number: 3, palette: 'color', values: { bg: { hue: 1 } } };
  assert.ok(loadShow(e.doc).errors.some(m => /3/.test(m)));
});

test('RECORD GROUP: numbered groups, editing a group with itself does not ask', () => {
  const { e, run } = rig();
  assert.equal(run({ op: 'record', mode: 'record', kind: 'group', id: 'g9', number: 9, targets: ['fix:key-l', 'fix:fill'] }).ok, true);
  assert.deepEqual(e.doc.groups.g9, { name: 'Group 9', number: 9, members: ['key-l', 'fill'] });
  assert.equal(run({ op: 'record', mode: 'record', kind: 'group', id: 'g9', number: 9, targets: ['group:g9', 'group:backs'] }).ok, true);
  assert.deepEqual(e.doc.groups.g9.members, ['key-l', 'fill', 'back-l', 'back-r']);
  assert.equal(run({ op: 'record', mode: 'record', kind: 'group', id: 'keys', targets: ['fix:fill'] }).ask.question, 'REPLACE GROUP KEYS?');
  // A group can't take a fixture's id.
  assert.match(run({ op: 'record', mode: 'record', kind: 'group', id: 'fill', targets: ['fix:key-l'] }).message, /REFUSED/);
});

test('delete, copy, label and fields go through the same checks', () => {
  const { e, run } = rig();
  assert.match(run({ op: 'delete', kind: 'look', id: 'day' }).message, /^REFUSED/); // GPI 1 fires it
  assert.match(run({ op: 'delete', kind: 'preset', id: 'home-white' }).message, /HOME PALETTE/);
  assert.equal(run({ op: 'copy', kind: 'look', id: 'night', to: 'night2' }).ok, true);
  assert.equal(run({ op: 'copy', kind: 'look', id: 'night', to: 'night2' }).ok, false);
  assert.equal(run({ op: 'label', kind: 'look', id: 'night2', name: ' Late night ' }).ok, true);
  assert.equal(e.doc.looks.night2.name, 'Late night');
  assert.equal(run({ op: 'delete', kind: 'look', id: 'night2' }).ok, true);
  assert.equal(run({ op: 'fields', kind: 'overlay', id: 'goal', set: { priority: 4, retrigger: 'stack' } }).ok, true);
  assert.equal(e.doc.overlays.goal.priority, 4);
  assert.equal(e.doc.overlays.goal.hit.retrigger, 'stack');
  assert.match(run({ op: 'fields', kind: 'overlay', id: 'bg-red', set: { retrigger: 'stack' } }).message, /NOT A HIT/);
});

test('no PIN for show edits: looks, overlays, groups and palettes record straight away', () => {
  const { e } = rig();
  const x = cmd => e.exec({ space: 'interview', ...cmd });
  assert.equal(x({ op: 'set', layer: 'programmer', targets: ['group:bg'], values: { intensity: 20, hue: 10, sat: 50 } }).ok, true);
  assert.equal(x({ op: 'record', mode: 'record', kind: 'look', id: 'x' }).ok, true);
  assert.equal(x({ op: 'record', mode: 'record', kind: 'overlay', id: 'y' }).ok, true);
  assert.equal(x({ op: 'record', mode: 'record', kind: 'preset', id: 'cp3', number: 3, palette: 'color' }).ok, true);
  assert.equal(x({ op: 'record', mode: 'record', kind: 'group', id: 'g9', number: 9, targets: ['fix:fill'] }).ok, true);
  assert.ok(e.doc.looks.x && e.doc.overlays.y && e.doc.presets.cp3 && e.doc.groups.g9);
  assert.equal(x({ op: 'delete', kind: 'group', id: 'g9' }).ok, true);
});

test('a look recorded in one space can not be replaced from another', () => {
  const { e } = rig();
  e.exec({ op: 'set', space: 'flash1', layer: 'programmer', targets: ['fix:flash1-key'], values: { intensity: 50 } });
  const r = e.exec({ op: 'record', space: 'flash1', mode: 'record', kind: 'look', id: 'day', replace: true });
  assert.equal(r.message, 'LOOK DAY IS IN INTERVIEW');
});

// ---------- BACK (un-take) ----------
test('BACK returns to the look before the last TAKE with its timing; overlays, MANUAL and the programmer stay', () => {
  const { e, run, set, out, at } = rig();
  assert.equal(run({ op: 'back' }).message, 'NOTHING TO GO BACK TO');
  run({ op: 'fire', look: 'day' }); at(10_000);
  run({ op: 'fire', look: 'night' }); at(20_000);
  run({ op: 'overlay', overlay: 'bg-red', on: true });
  set(['fix:key-l'], { cct: 4000 });
  run({ op: 'set', layer: 'manual', targets: ['group:backs'], values: { intensity: 10 } });
  const r = run({ op: 'back' });
  assert.equal(r.ok, true);
  assert.equal(r.message, 'BACK TO DAY');
  assert.equal(e.rt('interview').base.look, 'day');
  assert.equal(e.rt('interview').overlays.length, 1);
  assert.equal(e.rt('interview').programmer.length, 1);
  assert.equal(e.rt('interview').manual.length, 2, 'BACK is not a TAKE: MANUAL stays');
  at(40_000);
  near(out()['fill'].intensity, 40);   // day's fill, back up
  near(out()['key-l'].cct, 4000);      // the programmer still on top
  near(out()['back-l'].intensity, 10); // MANUAL still on top
  assert.equal(run({ op: 'back' }).message, 'BACK TO NIGHT', 'BACK again swaps back');
});

test('BACK after RELEASE brings the look back; from the first TAKE it goes home; TIME and deleted looks', () => {
  const { e, run, at, out } = rig();
  run({ op: 'fire', look: 'night' }); at(10_000);
  run({ op: 'back', fade: 0 });
  assert.equal(e.rt('interview').base.look, null);
  near(out()['fill'].intensity, 0);
  run({ op: 'back' });
  run({ op: 'release' });
  assert.equal(run({ op: 'back' }).message, 'BACK TO NIGHT');
  // A look that has gone can't be gone back to.
  run({ op: 'copy', kind: 'look', id: 'night', to: 'n2' });
  run({ op: 'fire', look: 'n2' });
  run({ op: 'fire', look: 'day' });
  assert.equal(e.rt('interview').prev.look, 'n2');
  run({ op: 'delete', kind: 'look', id: 'n2' });
  assert.equal(run({ op: 'back' }).message, 'NOTHING TO GO BACK TO');
  // Triggers may carry it (a GPI un-take).
  const { doc } = loadShowFile('examples/sample-show.qlx.json');
  doc.triggers.gpi['7'] = { op: 'back', space: 'interview' };
  assert.deepEqual(loadShow(doc).errors, []);
});
