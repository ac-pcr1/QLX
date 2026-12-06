// OTHER parameters and the strobe lock (AC, Dec 6). A profile's own parameters (zoom, strobe, shutter…) can be
// typed and recorded; strobe and shutter are held at the profile's home (open) unless the show allows strobe, and
// always under SAFE: "the last thing I want to do is have a strobing light".
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadShow } from '../src/look/show.js';
import { LookEngine } from '../src/look/engine.js';
import { allFrames } from '../src/look/output.js';
import { parse } from '../src/look/cli/parse.js';
import { printCommand } from '../src/look/cli/print.js';

const doc = strobe => ({
  qlx: 1, name: 'Strobe', output: { rateHz: 40, sourceName: 'QLX', priority: 100, ...(strobe ? { strobe } : {}) },
  spaces: { st: { name: 'Studio', universes: { 1: { priority: 100 } }, safe: { s1: { intensity: 100 } } } },
  profiles: { spot: { name: 'Spot', modes: { std: { footprint: 4, slots: [
    { param: 'intensity', ch: 1 }, { param: 'strobe', ch: 2, home: 0 }, { param: 'zoom', ch: 3 }, { param: 'shutter', ch: 4, home: 100 }] } } } },
  fixtures: { s1: { label: 'Spot 1', profile: 'spot', mode: 'std', space: 'st', universe: 1, address: 1 } },
  groups: {}, presets: {}, looks: { flash: { name: 'Flash', space: 'st', set: { s1: { intensity: 100, strobe: 80, zoom: 40, shutter: 30 } } } },
  overlays: {}, fx: {}, triggers: { gpi: {}, rosstalk: {}, closures: {} },
});
const rig = strobe => { const r = loadShow(doc(strobe)); assert.deepEqual(r.errors, []); let t = 1e6; return new LookEngine(r.show, { now: () => t }); };
const ch = (e, n) => allFrames(e.show, e.resolved()).st[1][n - 1];

test('strobe lock is on unless the show allows it: strobe and shutter stay at their home', () => {
  const e = rig();
  assert.equal(e.show.output.strobe, 'lock');
  e.exec({ op: 'fire', look: 'flash', fade: 0 });
  assert.equal(ch(e, 1), 255);
  assert.equal(ch(e, 2), 0, 'strobe held at home (no strobe)');
  assert.equal(ch(e, 3), Math.round(0.4 * 255), 'zoom is not held');
  assert.equal(ch(e, 4), 255, 'shutter held at home (open)');
});

test('with strobe allowed the look strobes, and SAFE still holds it open', () => {
  const e = rig('allow');
  e.exec({ op: 'fire', look: 'flash', fade: 0 });
  assert.equal(ch(e, 2), Math.round(0.8 * 255));
  assert.equal(ch(e, 4), Math.round(0.3 * 255));
  e.exec({ op: 'panic', space: 'st', on: true });
  assert.equal(ch(e, 2), 0);
  assert.equal(ch(e, 4), 255);
});

test('a bad strobe setting is refused', () => {
  assert.match(loadShow(doc('sometimes')).errors.join(), /output\.strobe/);
});

test('a profile parameter can be typed (ZOOM 40), printed back, and set in the programmer', () => {
  const e = rig('allow');
  const p = parse('FIX s1 ZOOM 40 STROBE 20', { space: 'st', mode: 'edit', selection: [], open: null }, e.show);
  assert.equal(p.ok, true, p.message);
  const cmd = p.commands[0];
  assert.deepEqual(cmd.values, { zoom: 40, strobe: 20 });
  assert.equal(e.exec(cmd).ok, true);
  assert.equal(ch(e, 3), Math.round(0.4 * 255));
  assert.match(printCommand(e.show, cmd), /ZOOM 40/);
  assert.equal(parse('FIX s1 GOBO 3', { space: 'st', mode: 'edit', selection: [], open: null }, e.show).ok, false, 'no fixture has a gobo');
  assert.equal(e.exec({ ...cmd, values: { gobo: 3 } }).ok, false);
});
