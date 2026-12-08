// The colour picker's engine side (AC, Dec 6): colour held as CIE xy, converted per fixture at output and clamped
// to what it can make; XY x y on the command line; one palette edit that sets xy, clears other colour and keeps a
// gel label; the gel table and its licence.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as C from '../src/look/colour.js';
import { normMode, modeParams, renderFixture, gamut } from '../src/look/profile.js';
import { GELS, GEL_SOURCE } from '../src/look/gels.js';
import { loadShowFile } from '../src/look/showfile.js';
import { loadShow } from '../src/look/show.js';
import { LookEngine } from '../src/look/engine.js';
import { parse } from '../src/look/cli/parse.js';
import { printCommand } from '../src/look/cli/print.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

test('colour maths: CCT and xy round trip, D65, hue/sat round trip, the spectral locus', () => {
  const d65 = C.xyToCct(0.3127, 0.3290);
  near(d65.cct, 6504, 60, 'D65 CCT'); near(d65.duv, 0.0032, 0.001, 'D65 Duv');
  for (const K of [2700, 3200, 4300, 5600, 10000]) for (const duv of [-0.01, 0, 0.012]) {
    const [x, y] = C.cctToXy(K, duv), r = C.xyToCct(x, y);
    near(r.cct, K, K * 0.004, `CCT ${K}`); near(r.duv, duv, 0.0005, `Duv at ${K}`);
  }
  for (const [h, s] of [[0, 100], [120, 60], [220, 85], [300, 30]]) {
    const [x, y] = C.hsToXy(h, s), r = C.xyToHs(x, y);
    near(r.hue, h, 0.5, 'hue'); near(r.sat, s, 0.5, 'sat'); assert.equal(r.out, false);
  }
  assert.equal(C.onChart(0.3127, 0.329), true);
  assert.equal(C.onChart(0.05, 0.05), false);
  assert.equal(C.onChart(0.7, 0.29), true);
});

const mode = m => { const r = normMode(m); assert.deepEqual(r.errors, []); return r.mode; };
const PANEL = mode({ footprint: 4, slots: [{ param: 'intensity', ch: 1 }, { param: 'cct', ch: 2, min: 2700, max: 6500 }, { param: 'tint', ch: 3 }, { param: 'strobe', ch: 4 }] });
const NO_TINT = mode({ footprint: 2, slots: [{ param: 'intensity', ch: 1 }, { param: 'cct', ch: 2, min: 3200, max: 5600 }] });
const RGB = mode({ footprint: 3, slots: [{ param: 'red', ch: 1 }, { param: 'green', ch: 2 }, { param: 'blue', ch: 3 }] });
const DIMMER = mode({ footprint: 1, slots: [{ param: 'intensity', ch: 1 }] });

test('which units take xy, and what kind of colour they make', () => {
  assert.equal(gamut(PANEL).kind, 'cct'); assert.deepEqual(gamut(PANEL).cct, [2700, 6500]); assert.equal(gamut(PANEL).tint, true);
  assert.equal(gamut(RGB).kind, 'rgb');
  assert.equal(gamut(DIMMER).kind, null);
  assert.ok(modeParams(PANEL).has('x') && modeParams(RGB).has('y'));
  assert.ok(!modeParams(DIMMER).has('x'));
});

test('xy out at the fixture: CCT units clamp to their range and tint, colour units to the RGB triangle', () => {
  const [x, y] = C.cctToXy(4300, 0.006);
  const a = C.xyFor(gamut(PANEL), x, y);
  near(a.values.cct, 4300, 20, 'in range'); near(a.values.tint, 30, 2, 'tint'); assert.equal(a.out, false);
  const b = C.xyFor(gamut(NO_TINT), x, y);
  near(b.values.cct, 4300, 20, 'cct'); assert.equal(b.values.tint, undefined); assert.equal(b.out, true, 'no tint: off the line');
  const c = C.xyFor(gamut(PANEL), ...C.cctToXy(10000));
  assert.equal(c.values.cct, 6500); assert.equal(c.out, true);
  const red = C.xyFor(gamut(RGB), 0.69, 0.30);   // deep red, outside sRGB
  assert.equal(red.out, true); assert.equal(red.cm, 'hs');
  // DMX: the panel gets the CCT / tint it can make; the RGB unit gets mostly red
  const data = new Uint8Array(512);
  renderFixture(PANEL, { intensity: 100, x, y, _cm: 'xy' }, data, 1);
  near(data[1], Math.round((4300 - 2700) / (6500 - 2700) * 255), 3, 'cct slot');
  assert.ok(data[2] > 128, 'green tint above the midpoint');
  const d2 = new Uint8Array(512);
  renderFixture(RGB, { intensity: 100, x: 0.69, y: 0.30, _cm: 'xy' }, d2, 1);
  assert.ok(d2[0] > 200 && d2[1] < 60 && d2[2] < 60, `red: ${[...d2.slice(0, 3)]}`);
});

test('XY on the command line: parse, print and run against the selection', () => {
  const { doc } = loadShowFile('examples/sample-show.qlx.json');
  const loaded = loadShow(doc); assert.deepEqual(loaded.errors, []);
  const e = new LookEngine(loaded.show, { now: () => 0, doc: loaded.doc });
  const p = parse('GROUP keys XY 0.4476 0.4074', { space: 'interview', mode: 'edit', selection: [], open: null }, e.show);
  assert.equal(p.ok, true, p.message);
  const set = p.commands.find(c => c.op === 'set');
  assert.deepEqual(set.values, { x: 0.4476, y: 0.4074 });
  assert.match(printCommand(e.show, set), /XY 0\.4476 0\.4074/);
  for (const c of p.commands) assert.equal(e.exec(c).ok, true);
  const bad = parse('GROUP keys XY 0.9', { space: 'interview', mode: 'edit', selection: [], open: null }, e.show);
  assert.equal(bad.ok, false);
});

test('a palette edit sets xy and clears other colour in one step, keeps the gel label, and UNDO takes it back', () => {
  const { doc } = loadShowFile('examples/sample-show.qlx.json');
  const loaded = loadShow(doc);
  const e = new LookEngine(loaded.show, { now: () => 0, doc: loaded.doc, onShowChange: () => {} });
  const [x, y] = GELS.find(g => g[0] === 'L201').slice(4, 6);
  const r = e.exec({ op: 'palvalue', id: 'key-day', gel: 'L201', set: { 'key-l': { x, y, cct: null }, 'key-r': { x, y, cct: null } } });
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /2 FIXTURES GEL L201/);
  assert.equal(e.doc.presets['key-day'].gel, 'L201');
  const P = e.show.presets['key-day'];
  assert.equal(P.gel, 'L201');
  assert.equal(P.values['key-l'].x, x); assert.equal(P.values['key-l'].cct, undefined, 'cct taken out');
  assert.equal(P.values['key-l'].intensity, 75, 'intensity kept');
  // bad edits are refused
  assert.equal(e.exec({ op: 'palvalue', id: 'key-day', set: { 'key-l': { x: 2 } } }).ok, false);
  assert.equal(e.exec({ op: 'palvalue', id: 'key-day', set: { nobody: { x: 0.3 } } }).ok, false);
  assert.equal(e.exec({ op: 'palvalue', id: 'key-day', gel: 5, set: { 'key-l': { x: 0.3, y: 0.3 } } }).ok, false);
  const u = e.exec({ op: 'undo' });
  assert.equal(u.ok, true, u.message);
  assert.equal(e.show.presets['key-day'].gel, undefined);
  assert.equal(e.show.presets['key-day'].values['key-l'].cct, 5600);
});

test('xy beats colour values a palette gives a fixture by type or group', () => {
  const { doc } = loadShowFile('examples/sample-show.qlx.json');
  const d = structuredClone(doc);
  d.presets['home-white'].values['key-l'] = { x: 0.3127, y: 0.329 };
  const { show, errors } = loadShow(d); assert.deepEqual(errors, []);
  assert.deepEqual(show.presets['home-white'].values['key-l'], { x: 0.3127, y: 0.329 });
  assert.equal(show.presets['home-white'].values['key-r'].cct, 5520);
});

test('gel table: books, codes, sane xy, licence and attribution present', () => {
  assert.equal(GEL_SOURCE.dataset, 'color-filter-sds');
  assert.ok(GELS.length > 1000);
  const books = new Set(GELS.map(g => g[1]));
  for (const b of ['Lee', 'Roscolux', 'GamColor', 'E-Colour+', 'Apollo']) assert.ok(books.has(b), b);
  const codes = new Set();
  for (const [code, , , name, x, y, T, src] of GELS) {
    assert.ok(!codes.has(code), `duplicate ${code}`); codes.add(code);
    assert.ok(name && C.onChart(x, y), `${code} on the chart`);
    assert.ok(T == null || (T >= 0 && T <= 100), `${code} transmission`);
    assert.match(src, /^(A|sd|rgb|xref L\d+)$/);
  }
  // L201 Full CT Blue: blue of tungsten, toward daylight
  const l201 = GELS.find(g => g[0] === 'L201');
  assert.ok(C.xyToCct(l201[4], l201[5]).cct > 4500, 'L201 converts tungsten toward daylight');
  assert.ok(GELS.some(g => g[1] === 'GamColor' && g[7].startsWith('xref')), 'GAM crossover entries');
  assert.match(fs.readFileSync('third_party/color-filter-sds/LICENSE', 'utf8'), /MIT/);
  assert.ok(fs.existsSync('third_party/color-filter-sds/README.md'));
});

// Emitter sliders in the picker (AC, Dec 6: "RGB or RGBA or RGBAL ... the color sample should reflect ... if I'm
// running the slider up, it should see that change").
test('emitter levels mix to one colour, live, and round-trip from xy', async () => {
  const C = await import('../src/look/colour.js');
  assert.equal(C.emitMix({}), null, 'all at 0 is dark');
  const red = C.emitMix({ red: 100 });
  assert.ok(Math.abs(red.xy[0] - 0.64) < 1e-3 && Math.abs(red.xy[1] - 0.33) < 1e-3);
  const half = C.emitMix({ red: 50 });
  assert.ok(half.Y < red.Y && half.rgb[0] < red.rgb[0], 'a lower slider is a darker swatch');
  const warm = C.emitMix({ red: 100, green: 100, blue: 100, amber: 100 });
  assert.ok(warm.xy[0] > C.SRGB.w[0], 'amber warms white');
  const v = C.xyToEmit(...C.cctToXy(3200), ['red', 'green', 'blue', 'white']);
  const back = C.emitMix(v).xy, want = C.cctToXy(3200);
  assert.ok(Math.hypot(back[0] - want[0], back[1] - want[1]) < 2e-3, 'xy -> levels -> xy');
  assert.ok(v.white > 0 && Math.min(v.red, v.green, v.blue) < 1e-6, 'white takes the common part');
  const g = C.gamutOf({ slots: ['intensity', 'red', 'green', 'blue', 'amber', 'lime'].map((param, i) => ({ param, ch: i + 1 })) });
  assert.deepEqual(g.emitters, ['red', 'green', 'blue', 'amber', 'lime']);
  assert.equal(g.kind, 'rgb');
});

test('the picker has emitter sliders, a live mix swatch, and sends live from the programmer', async () => {
  const fs = await import('node:fs');
  const pk = fs.readFileSync('public/look/picker.js', 'utf8'), ed = fs.readFileSync('public/look/edit.js', 'utf8');
  assert.match(pk, /C\.emitMix\(lv\)/);
  assert.match(pk, /if \(committed\) \{[^\n]+liveNow\(false\);[^\n]+\}\s+else sendLive\(\);/, 'discrete live picks echo; intermediate changes are throttled');
  assert.match(ed, /live: \(\{ x, y \}, opts\) => Q\.line\(`XY \$\{x\} \$\{y\}`, \{\}, opts\)/);
  assert.match(ed, /preview: preview\(r, p\)/, 'preset table swatch follows a dragged value');
});
