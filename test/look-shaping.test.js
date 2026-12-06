// QLX look engine: BACK fade (operator setting, 2 s when unset) and per-fixture dimmer curves (AC, 2026-12-06).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadShowFile } from '../src/look/showfile.js';
import { loadShow, curveProblem } from '../src/look/show.js';
import { LookEngine } from '../src/look/engine.js';
import { allFrames, applyCurve } from '../src/look/output.js';

const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b} (+/- ${eps})`);
function rig(edit = () => {}) {
  const { doc } = loadShowFile('examples/sample-show.qlx.json');
  edit(doc);
  const { show, errors } = loadShow(doc);
  assert.deepEqual(errors, []);
  let t = 1_000_000;
  const e = new LookEngine(show, { now: () => t, doc });
  const run = cmd => e.exec({ space: 'interview', ...cmd });
  return { e, show, run, out: () => e.resolved(t).interview, at: ms => { t = 1_000_000 + ms; } };
}

test('BACK fades over 2 s when the space sets no backFade, over backFade when set, and over TIME when typed', () => {
  const back = (edit, cmd = {}) => {
    const { run, out, at } = rig(edit);
    run({ op: 'fire', look: 'day' }); at(10_000);
    const day = out().fill.intensity;
    run({ op: 'fire', look: 'night' }); at(20_000);
    const night = out().fill.intensity;
    assert.notEqual(day, night);
    run({ op: 'back', ...cmd });
    return { day, night, out, at };
  };
  const a = back(() => {});
  assert.equal(a.out().fill.intensity, a.night);
  a.at(21_000); near(a.out().fill.intensity, (a.day + a.night) / 2);
  a.at(22_000); near(a.out().fill.intensity, a.day);

  const b = back(doc => { doc.spaces.interview.backFade = 5; });
  b.at(22_500); near(b.out().fill.intensity, (b.day + b.night) / 2);
  b.at(25_000); near(b.out().fill.intensity, b.day);

  const c = back(doc => { doc.spaces.interview.backFade = 5; }, { fade: 0 });
  near(c.out().fill.intensity, c.day);

  const { doc } = loadShowFile('examples/sample-show.qlx.json');
  doc.spaces.interview.backFade = -1;
  assert.match(loadShow(doc).errors.join('\n'), /backFade/);
});

test('dimmer curves: linear, s, square, log and custom points, steps included', () => {
  for (const x of [0, 25, 50, 100]) assert.equal(applyCurve('linear', x), x);
  near(applyCurve('square', 50), 25);
  near(applyCurve('s', 50), 50); near(applyCurve('s', 25), 15.625);
  near(applyCurve('log', 0), 0); near(applyCurve('log', 100), 100); assert.ok(applyCurve('log', 25) > 25);
  const sw = [[0, 0], [100, 0], [100, 100]];           // a dimmer as a switched circuit
  assert.equal(applyCurve(sw, 0), 0); assert.equal(applyCurve(sw, 99.9), 0); assert.equal(applyCurve(sw, 100), 100);
  const half = [[0, 0], [50, 0], [50, 100], [100, 100]];
  assert.equal(applyCurve(half, 49), 0); assert.equal(applyCurve(half, 50), 100);
  near(applyCurve([[0, 10], [100, 90]], 50), 50);       // preheat 10 %, cap 90 %
  assert.equal(curveProblem('linear'), null);
  assert.equal(curveProblem(sw), null);
  assert.match(curveProblem('cubic'), /must be/);
  assert.match(curveProblem([[0, 0]]), /two points/);
  assert.match(curveProblem([[50, 0], [10, 100]]), /goes back/);
  assert.match(curveProblem([[0, 0], [0, 50], [0, 100]]), /three points/);
  assert.match(curveProblem([[0, 0], [100, 120]]), /0\.\.100/);
});

test('a fixture curve shapes DMX only, after trim and the grand master; levels and the stage map stay linear', () => {
  const { e, run, at } = rig(doc => { doc.fixtures['back-l'].curve = 'square'; doc.fixtures['back-r'].curve = [[0, 0], [100, 0], [100, 100]]; });
  assert.equal(e.show.fixtures['key-l'].curve, 'linear', 'linear when unset');
  run({ op: 'fire', look: 'day' }); at(10_000);
  const lvl = e.resolved().interview;
  const u = allFrames(e.show, e.resolved()).interview[6];
  near(u[8], Math.round(255 * (lvl['back-l'].intensity / 100) ** 2), 1);   // back-l on square
  assert.equal(u[9], lvl['back-r'].intensity >= 100 ? 255 : 0, 'switched: off below full');
  assert.equal(lvl['back-l'].intensity, 70, 'the resolved level is not curved');
  const { doc } = loadShowFile('examples/sample-show.qlx.json');
  doc.fixtures['key-l'].curve = 'cubic';
  assert.match(loadShow(doc).errors.join('\n'), /Fixture key-l: curve/);
});
