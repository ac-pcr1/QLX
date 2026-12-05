// Cue lists and tracking: docs/design/tracking-spec.md, section 11 (worked examples in section 8).
// rust/tests/cuelists.rs runs the same checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Engine } from '../src/engine.js';

const config = JSON.parse(fs.readFileSync(new URL('./fixtures/cuelist-station.json', import.meta.url)));
function make(ctl = {}) {
  let t = 1_000_000;
  const cfg = structuredClone(config);
  Object.assign(cfg.controller, ctl);
  const e = new Engine(cfg, { now: () => t });
  const pct = c => Math.round(e.outputs()[1].data[c - 1] / 2.55);
  // K F W H, as in the spec's tables
  const kfwh = () => [1, 2, 3, 4].map(pct);
  return { e, adv: ms => { t += ms; e.tick(); }, pct, kfwh, at: () => t };
}
const K = '1/1', F = '1/2', W = '1/3', H = '1/4';
const RED = 20, BLUE = 40, GREEN = 60, WHITE = 100;
const exampleA = mode => ({
  label: 'Example', mode,
  cues: [{ q: 1, moves: { [H]: 40 } }, { q: 2, moves: { [W]: RED } }, { q: 3, moves: { [K]: 85, [F]: 70 } }, { q: 4, moves: { [W]: BLUE } }],
});

test('1. TRACK state at each cue is example A, and GOTO lands where stepping GO does', () => {
  const { e, adv, kfwh } = make();
  e.fire('main', 'night'); e.saveList('main', '2', exampleA('track'));
  const want = [[60, 50, WHITE, 40], [60, 50, RED, 40], [85, 70, RED, 40], [85, 70, BLUE, 40]];
  for (const w of want) { assert.equal(e.goList('main', '2').ok, true); adv(10); assert.deepEqual(kfwh(), w); }
  assert.equal(e.goList('main', '2').end, true, 'no cue after the last');
  // GOTO 4 straight from cue 1
  const b = make();
  b.e.fire('main', 'night'); b.e.saveList('main', '2', exampleA('track'));
  b.e.gotoCue('main', '2', 1); b.adv(10);
  b.e.gotoCue('main', '2', '4'); b.adv(10);
  assert.deepEqual(b.kfwh(), want[3]);
  // the sheet marks tracked values
  const sheet = e.cueSheet('main', '2');
  assert.deepEqual(sheet.cues[3].values[K], { v: 85, t: true });
  assert.deepEqual(sheet.cues[3].values[W], { v: BLUE });
  assert.equal(sheet.cues[0].values[K], undefined, 'cue 1 does not assert K');
  // BACK goes to cue 3 on the BACK time
  e.backList('main', '2'); adv(500);
  assert.equal(kfwh()[2], 30, 'half way on the 1 s BACK time');
  adv(600);
  assert.deepEqual(kfwh(), want[2]);
});

test('2. CUE ONLY: addresses a cue does not hold go back to the layers below (example B)', () => {
  const { e, adv, kfwh } = make();
  e.fire('main', 'night'); e.saveList('main', '2', exampleA('cue-only'));
  e.goList('main', '2'); adv(10); assert.deepEqual(kfwh(), [60, 50, WHITE, 40]);
  e.goList('main', '2'); adv(10); assert.deepEqual(kfwh(), [60, 50, RED, 70]);
  e.goList('main', '2'); adv(10); assert.deepEqual(kfwh(), [85, 70, WHITE, 70]);
  e.releaseList('main', '2'); adv(10); assert.deepEqual(kfwh(), [60, 50, WHITE, 70]);
  assert.equal(e.listsState('main')[0].q, null);
});

test('3. UPDATE: TRACK carries the new value on, CUE ONLY keeps the next cue as it was (example C)', () => {
  for (const [mode, f4] of [['track', 60], ['cue-only', 70]]) {
    const { e, adv, kfwh } = make();
    e.fire('main', 'night'); e.saveList('main', '2', exampleA('track'));
    e.gotoCue('main', '2', 3); adv(10);
    e.setManual('main', { channels: { [F]: 60 } });
    assert.equal(e.updateCue('main', '2', { mode }).q, '3');
    e.setManual('main', { clear: true });
    adv(10); assert.equal(kfwh()[1], 60);
    e.goList('main', '2'); adv(10);
    assert.equal(kfwh()[1], f4, `${mode}: cue 4 fill`);
    if (mode === 'cue-only') assert.equal(e.listDef('main', '2').cues[3].moves[F], 70);
  }
});

test('4. GO mid-fade: each address finishes or is taken over on its own (example D)', () => {
  for (const kIn4 of [null, 40]) {
    const { e, adv, pct } = make();
    e.fire('main', 'night');
    const list = exampleA('track');
    list.cues[2].time = { up: 5, down: 5 };
    list.cues[3].time = { up: 1, down: 2 };
    if (kIn4 != null) list.cues[3].moves[K] = kIn4;
    e.saveList('main', '2', list);
    e.gotoCue('main', '2', 2); adv(10);
    e.goList('main', '2'); adv(2000);
    assert.equal(pct(1), 70, 'K is 2 s into 60 -> 85 over 5 s');
    e.goList('main', '2'); adv(1000);
    if (kIn4 == null) {
      assert.equal(pct(1), 75, 'K keeps fading on cue 3 time');
      assert.equal(pct(3), BLUE, 'W fades on cue 4 time');
      adv(2000); assert.equal(pct(1), 85);
    } else {
      assert.equal(pct(1), 55, 'K goes 70 -> 40 on cue 4 DOWN time');
      adv(1000); assert.equal(pct(1), 40);
    }
  }
});

test('5. a base look TAKE leaves a list running unless the list releases on base (example E)', () => {
  for (const releaseOnBase of [false, true]) {
    const { e, adv, pct } = make();
    e.fire('main', 'night'); e.saveList('main', '2', { ...exampleA('track'), releaseOnBase });
    e.gotoCue('main', '2', 3); adv(10);
    e.fire('main', 'morning', { source: 'rosstalk' }); adv(10);
    assert.equal(pct(1), releaseOnBase ? 50 : 85);
    assert.equal(e.listsState('main')[0].q, releaseOnBase ? null : '3');
  }
  // priority: a list at 3 gives way to the look under it; a look fired after a list at the same priority wins
  const { e, adv, pct } = make();
  e.fire('main', 'night');
  e.saveList('main', '2', { mode: 'track', priority: 3, cues: [{ q: 1, moves: { [K]: 85, '1/5': 10 } }] });
  e.goList('main', '2'); adv(10);
  assert.equal(pct(1), 60);
  e.setListOptions('main', '2', { priority: 5 }); adv(1100);
  assert.equal(pct(1), 85);
  assert.equal(pct(5), 10);
  e.fire('main', 'desk'); adv(10);
  assert.equal(pct(5), 80, 'latest takes precedence at the same priority');
  e.goList('main', '2'); // last cue: nothing happens
  e.gotoCue('main', '2', 1); adv(10);
  assert.equal(pct(5), 10, 'GOTO takes the address back');
  const src = e.sourceOf('main', '1/1');
  assert.equal(src.layer, 'list');
  assert.match(src.name, /LIST 2 cue 1/);
});

test('6. BLOCK stops a TRACK edit; ALLFADE releases what the cue does not move (example F)', () => {
  const { e, adv, kfwh } = make();
  e.fire('main', 'night');
  const list = exampleA('track');
  list.cues.push({ q: 5, block: true }, { q: 6, moves: { [K]: 90 } }, { q: 7, allfade: true, moves: { [H]: 10 } });
  e.saveList('main', '2', list);
  assert.equal(e.listDef('main', '2').cues[4].blocked[W], BLUE);
  // change cue 4's W (the owner) to green with TRACK: cue 5 still shows blue
  e.editCue('main', '2', 4, { moves: { [W]: GREEN } });
  e.gotoCue('main', '2', 4); adv(10); assert.equal(kfwh()[2], GREEN);
  e.goList('main', '2'); adv(10); assert.equal(kfwh()[2], BLUE, 'blocked');
  e.goList('main', '2'); adv(10); assert.deepEqual(kfwh(), [90, 70, BLUE, 40]);
  e.goList('main', '2'); adv(10); assert.deepEqual(kfwh(), [60, 50, WHITE, 10], 'ALLFADE releases K F W to NIGHT');
  // TRACK update of cue 2 stops at the block
  e.updateCue('main', '2', { q: '2', values: { [W]: GREEN } });
  e.gotoCue('main', '2', 3); adv(10); assert.equal(kfwh()[2], GREEN);
  e.gotoCue('main', '2', 5); adv(10); assert.equal(kfwh()[2], BLUE);
});

test('7. DELETE CUE ONLY keeps later cues as they were; DELETE TRACK lets them change', () => {
  for (const [mode, want] of [['cue-only', [85, 70, BLUE, 40]], ['track', [60, 50, BLUE, 40]]]) {
    const { e, adv, kfwh } = make();
    e.fire('main', 'night'); e.saveList('main', '2', exampleA('track'));
    e.deleteCue('main', '2', 3, { mode });
    e.gotoCue('main', '2', 4); adv(10);
    assert.deepEqual(kfwh(), want, mode);
  }
  const { e } = make();
  e.saveList('main', '2', exampleA('cue-only'));
  e.deleteCue('main', '2', 3);
  assert.deepEqual(e.listDef('main', '2').cues[2].moves, { [W]: BLUE }, 'a cue-only list never changes another cue');
});

test('8. a point cue shows the cue before it; recorded values track on unless the next cue moves them', () => {
  const { e, adv, kfwh } = make();
  e.fire('main', 'night'); e.saveList('main', '2', exampleA('track'));
  assert.equal(e.editCue('main', '2', '2.5', { label: 'Point' }).created, true);
  e.gotoCue('main', '2', '2.5'); adv(10);
  assert.deepEqual(kfwh(), [60, 50, RED, 40]);
  const r = e.recordCue('main', '2', '2.5', { values: { [F]: 30, [H]: 40 } });
  assert.equal(r.moves, 1, 'H 40 is already the state: only F is a change');
  e.gotoCue('main', '2', 3); adv(10); assert.equal(kfwh()[1], 70, 'cue 3 moves F itself');
  e.recordCue('main', '2', '2.7', { values: { [K]: 20 } });
  e.gotoCue('main', '2', 3); adv(10); assert.equal(kfwh()[0], 85);
  // recording a new cue after the last
  assert.equal(e.recordCue('main', '2', null, { values: { [H]: 5 } }).q, '5');
  // in a cue-only list a new cue holds the whole state
  e.saveList('main', '3', exampleA('cue-only'));
  e.recordCue('main', '3', '3.5', { values: { [H]: 10 } });
  assert.deepEqual(e.listDef('main', '3').cues[3].moves, { [K]: 85, [F]: 70, [H]: 10 });
});

test('9. a look edit changes every cue that uses it', () => {
  const { e, adv, pct } = make();
  e.fire('main', 'night');
  e.saveList('main', '2', { mode: 'track', cues: [{ q: 1, look: 'desk' }, { q: 2, look: 'desk', only: ['1/6'], moves: { [K]: 90 } }, { q: 3, moves: { [H]: 0 } }] });
  e.gotoCue('main', '2', 3); adv(10);
  assert.equal(pct(5), 80); assert.equal(pct(1), 90);
  e.saveLook('main', 'desk', { label: 'Desk', fade: 0, channels: { '1/5': 30, '1/6': 45 } });
  adv(2000);
  assert.equal(pct(5), 30, 'cue 1 look tracks through');
  assert.equal(pct(6), 45);
  assert.deepEqual(e.cueSheet('main', '2').cues[2].values['1/6'], { v: 45, t: true });
});

test('10. a restart mid-list lands on the same output and carries on', () => {
  const { e, adv, kfwh } = make();
  e.fire('main', 'night'); e.saveList('main', '2', exampleA('track'));
  e.gotoCue('main', '2', 3); adv(10);
  const before = kfwh();
  const snap = JSON.parse(JSON.stringify(e.exportState()));
  const b = make();
  // a fresh engine with the saved lists, as the server boots one
  const c = new Engine(structuredClone(config), { now: () => b.at(), listsState: structuredClone(e.cueLists) });
  c.importState(snap, { resumeFades: false });
  const pct = n => Math.round(c.outputs()[1].data[n - 1] / 2.55);
  assert.deepEqual([1, 2, 3, 4].map(pct), before);
  c.release('main'); c.tick();
  assert.deepEqual([1, 2, 3, 4].map(pct), before, 'recomputed from the list data, not replayed');
  c.goList('main', '2'); c.tick();
  assert.deepEqual([1, 2, 3, 4].map(pct), [85, 70, BLUE, 40]);
});

test('11. work light, PARK and MANUAL sit over a running list', () => {
  const { e, adv, kfwh, pct } = make();
  e.fire('main', 'night'); e.saveList('main', '2', exampleA('track'));
  e.gotoCue('main', '2', 4); adv(10);
  e.setManual('main', { channels: { [K]: 10 } }); adv(10);
  assert.equal(pct(1), 10);
  e.setPark('main', { channels: { [K]: 33 } }); adv(10);
  assert.equal(pct(1), 33);
  e.setPark('main', { clear: true }); e.setManual('main', { clear: true }); adv(10);
  assert.equal(pct(1), 85);
  e.panic('main'); adv(10);
  assert.deepEqual(kfwh(), [100, 100, 100, 100]);
  e.release('main'); adv(10);
  assert.deepEqual(kfwh(), [85, 70, BLUE, 40]);
});

test('12. manual GO on air: ask, allow or block; automation never asks', () => {
  for (const [mode, manualOk] of [['ask', false], ['allow', true], ['block', false]]) {
    const { e } = make({ manualGoOnAir: mode });
    e.fire('main', 'night'); e.saveList('main', '2', exampleA('track'));
    e.setOnAir('main', true);
    const r = e.goList('main', '2');
    assert.equal(r.ok, manualOk, mode);
    if (mode === 'ask') { assert.equal(r.ask, true); assert.equal(e.goList('main', '2', { override: true }).ok, true, 'confirmed'); }
    if (mode === 'block') assert.equal(e.goList('main', '2', { override: true }).ok, false, 'block means block');
    assert.equal(e.goList('main', '2', { source: 'rosstalk' }).ok, true, 'automation');
  }
});

test('FOLLOW, HANG, LINK and LOOP', () => {
  const { e, adv, pct } = make();
  e.fire('main', 'night');
  e.saveList('main', '2', { mode: 'cue-only', cues: [
    { q: 1, moves: { [H]: 10 }, time: 2, follow: 1 },       // completes at 2 s, next GO at 3 s
    { q: 2, moves: { [H]: 20 }, hang: 0.5 },                 // GO 0.5 s after it starts
    { q: 3, moves: { [H]: 30 }, link: 2, loop: 2 },          // back to 2, twice
    { q: 4, moves: { [H]: 40 } },
  ] });
  const at = () => e.listsState('main')[0].q;
  e.goList('main', '2');
  adv(2900); assert.equal(at(), '1');
  adv(200); assert.equal(at(), '2');
  adv(600); assert.equal(at(), '3');
  assert.equal(pct(4), 30);
  e.goList('main', '2'); adv(10); assert.equal(at(), '2', 'link 1');
  adv(600); e.goList('main', '2'); adv(10); assert.equal(at(), '2', 'link 2');
  adv(600); e.goList('main', '2'); adv(10); assert.equal(at(), '4', 'loop done');
});

test('HOLD freezes a list and GO resumes it; GO in a delay starts it, GO again cuts to the end', () => {
  const { e, adv, pct } = make();
  e.fire('main', 'night');
  e.saveList('main', '2', { mode: 'track', cues: [{ q: 1, moves: { [H]: 20 }, time: { up: 4, down: 4 } }, { q: 2, moves: { [K]: 100 }, time: { up: 4, down: 4, delayUp: 10 } }] });
  e.goList('main', '2'); adv(2000);
  assert.equal(pct(4), 45);
  e.holdList('main', '2'); adv(3000);
  assert.equal(pct(4), 45, 'held');
  assert.equal(e.goList('main', '2').resumed, true);
  adv(1000); assert.equal(pct(4), 33);
  adv(1000); assert.equal(pct(4), 20);
  e.goList('main', '2'); adv(1000);
  assert.equal(pct(1), 60, 'in its delay');
  assert.equal(e.goList('main', '2').delayStarted, true);
  adv(1000); assert.equal(pct(1), 70);
  assert.equal(e.goList('main', '2').cut, true);
  adv(10); assert.equal(pct(1), 100);
});

test('discrete times per target and attribute', () => {
  const { e, adv, pct } = make();
  e.fire('main', 'night');
  e.saveList('main', '2', { mode: 'track', cues: [{ q: 1, moves: { [K]: 100, [F]: 100 }, time: 2, discrete: [{ target: 'group:fill', attr: 'intensity', up: 10 }] }] });
  e.goList('main', '2'); adv(1000);
  assert.equal(pct(1), 80);
  assert.equal(pct(2), 55);
  assert.ok(e.listsState('main')[0].running, 'complete only when the longest fade ends');
  adv(9100); assert.equal(e.listsState('main')[0].running, false);
});

test('RossTalk and trigger map drive lists without asking on air', async () => {
  const { handleRossTalk, runAction } = await import('../src/triggers.js');
  const { e, adv, kfwh } = make();
  e.fire('main', 'night'); e.saveList('main', '2', exampleA('track'));
  e.setOnAir('main', true);
  assert.equal(handleRossTalk(e, {}, 'GO LIST 2').q, '1');
  assert.equal(handleRossTalk(e, {}, 'GOTO main 2/4 TIME 0').q, '4');
  adv(10); assert.deepEqual(kfwh(), [85, 70, BLUE, 40]);
  assert.equal(handleRossTalk(e, {}, 'BACK LIST main 2').q, '3');
  assert.equal(handleRossTalk(e, {}, 'HOLD LIST 2').held, true);
  assert.equal(runAction(e, { list: '2', cue: '1' }, 'closure').q, '1');
  assert.equal(handleRossTalk(e, {}, 'RELEASE LIST 2 TIME 0').released, true);
  adv(10); assert.deepEqual(kfwh(), [60, 50, WHITE, 70]);
});
