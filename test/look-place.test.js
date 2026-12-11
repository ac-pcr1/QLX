// STAGE plan positions ({ op: 'place' }): any number of fixtures in one edit, one undo step, no Setup PIN, and no
// change to what goes out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadShowFile } from '../src/look/showfile.js';
import { LookEngine } from '../src/look/engine.js';
import { allFrames } from '../src/look/output.js';
import { printCommand } from '../src/look/cli/print.js';

function rig() {
  const { show, doc } = loadShowFile('examples/news-studio.qlx.json');
  let t = 1_000_000;
  const e = new LookEngine(show, { doc, now: () => t });
  return { e, at: ms => { t = 1_000_000 + ms; e.tick(t); } };
}

test('place: many fixtures in one edit, rounded to 0.1 %, one UNDO takes them all back', () => {
  const { e } = rig();
  const positions = Object.fromEntries(['1', '2', '3'].map((id, k) => [id, { x: 10.04 + k * 10, y: 33.36 }]));
  const r = e.exec({ op: 'place', positions });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.message, 'PLACED 3');
  assert.deepEqual(e.show.fixtures['1'].map, { x: 10, y: 33.4 });
  assert.deepEqual(e.doc.fixtures['3'].map, { x: 30, y: 33.4 });
  assert.equal(e.exec({ op: 'undo' }).ok, true);
  for (const id of ['1', '2', '3']) assert.equal(e.show.fixtures[id].map ?? null, null, `fixture ${id} is off the plan again`);
});

test('place: null takes a fixture off the plan; nothing to change is refused', () => {
  const { e } = rig();
  assert.equal(e.exec({ op: 'place', positions: { '5': { x: 50, y: 50 } } }).ok, true);
  const r = e.exec({ op: 'place', positions: { '5': null } });
  assert.equal(r.message, 'TOOK 1 OFF THE PLAN');
  assert.equal(e.show.fixtures['5'].map ?? null, null);
  assert.equal(e.exec({ op: 'place', positions: { '5': null } }).message, 'NOTHING TO PLACE');
});

test('place: bad positions are refused before anything changes', () => {
  const { e } = rig();
  for (const [positions, message] of [
    [{ '1': { x: 120, y: 5 } }, /X AND Y ARE 0..100/],
    [{ '1': { x: -1, y: 5 } }, /X AND Y ARE 0..100/],
    [{ '1': { x: 'a', y: 5 } }, /POSITION MUST BE \{ X, Y \}/],
    [{ '1': { x: 1, y: 2, z: 3 } }, /POSITION MUST BE \{ X, Y \}/],
    [{ nope: { x: 1, y: 2 } }, /NO FIXTURE "NOPE"/],
    [{}, /PLACE NEEDS FIXTURES/],
    [null, /PLACE NEEDS POSITIONS/],
  ]) {
    const r = e.exec({ op: 'place', positions });
    assert.equal(r.ok, false, JSON.stringify(positions));
    assert.match(r.message, message);
  }
  assert.equal(e.show.fixtures['1'].map ?? null, null);
});

test('place: needs no Setup PIN and changes no output', () => {
  const { e, at } = rig();
  assert.equal(e.exec({ op: 'fire', look: 'morning', fade: 0 }).ok, true);
  at(5_000);
  const before = JSON.stringify(allFrames(e.show, e.resolved()));
  const r = e.exec({ op: 'place', positions: { '1': { x: 20, y: 20 }, '700': { x: 80, y: 60 } } }, { setup: false });
  assert.equal(r.ok, true, r.message);
  at(6_000);
  assert.equal(JSON.stringify(allFrames(e.show, e.resolved())), before);
});

test('place: the log reads PLACE n FIXTURES', () => {
  const { e } = rig();
  assert.equal(printCommand(e.show, { op: 'place', positions: { '1': { x: 1, y: 1 }, '2': null } }), 'PLACE 2 FIXTURES');
  assert.equal(printCommand(e.show, { op: 'place', positions: { '1': { x: 1, y: 1 } } }), 'PLACE 1 FIXTURE');
});
