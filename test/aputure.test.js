// Aputure fixture profiles (config/fixtures/aputure.json): every mode loads in both engines, and the channels
// Aputure doesn't map in a straight line (green/magenta, strobe, HSI base CCT) land in the right DMX bands.
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadProfileLibrary } from '../src/profiles.js';
import { normMode, renderFixture } from '../src/look/profile.js';
import { showFromStation } from '../src/look/import-station.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const doc = JSON.parse(fs.readFileSync(`${ROOT}config/fixtures/aputure.json`, 'utf8'));
const library = loadProfileLibrary(`${ROOT}config/fixtures`);
const aputure = Object.keys(library).filter(id => id.startsWith('aputure_'));
const mode = id => { const r = normMode(library[id], id); assert.deepEqual(r.errors, [], id); return r.mode; };
// Render one fixture at address 1 and return its footprint as DMX bytes.
const out = (id, values) => { const m = mode(id); const d = new Uint8Array(512); renderFixture(m, values, d, 1); return [...d.slice(0, m.footprint)]; };
const w16 = (b, ch) => (b[ch - 1] << 8) | b[ch];

test('every Aputure mode is offered on the Patch screen, unconfirmed, with a source', () => {
  const patchable = Object.entries(doc.types).filter(([, t]) => t.patchable !== false && t.footprint > 0 && Array.isArray(t.params) && t.params.length);
  assert.equal(aputure.length, patchable.length);
  assert.ok(aputure.length >= 20);
  for (const id of aputure) {
    const t = library[id];
    assert.ok(t.unconfirmed, `${id} is unconfirmed until checked on a light`);
    assert.match(t.source, /config\/fixtures\/aputure\.json/);
    assert.ok(doc.types[id].source, `${id} names the Aputure spec it came from`);
    // every channel inside the footprint, and the footprint is exactly what the channels use
    const m = mode(id);
    const used = m.slots.flatMap(s => (s.bits === 16 ? [s.ch, s.fine] : [s.ch]));
    assert.equal(Math.max(...used), t.footprint, `${id} footprint`);
    assert.equal(new Set(used).size, used.length, `${id} has no channel twice`);
    assert.ok(t.params.some(p => p[3] === 1), `${id} has an intensity channel`);
  }
  for (const [name, mdl] of Object.entries(doc.models)) {
    for (const id of mdl.types) {
      if (doc.types[id]?.patchable === false) continue;
      assert.ok(library[id], `${name}: ${id}`);
    }
  }
  assert.ok(doc.models['LS 600d Pro'].types.includes('aputure_ls_d_5ch'));
  assert.ok(doc.models['LS 600x Pro']?.types.includes('aputure_ls600x_2ch'));
  assert.ok(doc.models['Electro Storm CS15']?.types.includes('aputure_cs15_cct8'));
});

test('LS 600d Pro: intensity dims, everything else rests at normal lighting mode', () => {
  assert.deepEqual(out('aputure_ls_d_5ch', { intensity: 100 }), [255, 0, 0, 0, 0]);
  assert.deepEqual(out('aputure_ls_d_5ch', { intensity: 50 }), [128, 0, 0, 0, 0]);
});

test('8-bit green/magenta: 0 is neutral, +/-99 are the ends of the ramps, +/-100 are full plus and minus green', () => {
  const gm = tint => out('aputure_ls600c_cct8', { intensity: 100, cct: 5600, tint })[2];
  assert.equal(gm(0), 132); // neutral band 120-145
  assert.equal(gm(-99), 21); assert.equal(gm(-1), 119); assert.equal(gm(-50), 70);
  assert.equal(gm(1), 146); assert.equal(gm(99), 244); assert.equal(gm(50), 195);
  assert.ok(gm(-100) >= 11 && gm(-100) <= 20, 'full minus green band');
  assert.ok(gm(100) >= 245, 'full plus green band');
  // never the "no effect, do not patch" band at the bottom
  for (let t = -100; t <= 100; t += 5) assert.ok(gm(t) >= 11, `tint ${t}`);
  // the same bands on every 8-bit Aputure G/M channel
  for (const id of ['aputure_novap300c_cct8', 'aputure_stormx_cctplus8', 'aputure_blaircg_hsicplus8']) assert.equal(out(id, { intensity: 100, tint: -50 })[2], 70, id);
});

test('16-bit green/magenta: two Aputure band layouts, each neutral at 0', () => {
  const classic = tint => w16(out('aputure_ls600c_cct16', { intensity: 100, tint }), 5);
  assert.ok(classic(0) >= 30146 && classic(0) <= 39976);
  assert.equal(classic(-99), 9831); assert.equal(classic(99), 60292);
  assert.ok(classic(-100) >= 4588 && classic(-100) <= 9830);
  const plus = tint => w16(out('aputure_stormx_cctplus16', { intensity: 100, tint }), 5);
  assert.ok(plus(0) >= 30147 && plus(0) <= 37355);
  assert.equal(plus(-99), 5244); assert.equal(plus(99), 62914);
  assert.ok(plus(100) >= 62915);
  assert.ok(w16(out('aputure_blaircg_cctplus16', { intensity: 100, tint: 0 }), 5) >= 30147);
});

test('CCT follows each light\'s own range (Aputure quick charts)', () => {
  assert.equal(out('aputure_stormx_cctplus8', { intensity: 100, cct: 3200 })[1], 24);
  assert.equal(out('aputure_stormx_cctplus8', { intensity: 100, cct: 6500 })[1], 136);
  assert.ok(Math.abs(w16(out('aputure_stormx_cctplus16', { intensity: 100, cct: 3200 }), 3) - 6117) <= 1);
  assert.equal(out('aputure_blaircg_cctplus8', { intensity: 100, cct: 3200 })[1], 20);
  assert.deepEqual(out('aputure_ls600c_cct8', { intensity: 100, cct: 2300 }).slice(0, 2), [255, 0]);
  assert.equal(out('aputure_ls600c_cct8', { intensity: 100, cct: 10000 })[1], 255);
  assert.equal(out('aputure_novap600c_cct8', { intensity: 100, cct: 6000 })[1], 128);
});

test('strobe 0 is off, the first step is the slowest strobe; HSI base CCT rests at 6500 K; crossfade rests on CCT', () => {
  assert.equal(out('aputure_ls600c_cct8', { intensity: 100 })[3], 0);
  assert.equal(out('aputure_ls600c_cct8', { intensity: 100, strobe: 1 })[3], 20);   // 1 Hz
  assert.equal(out('aputure_ls600c_cct8', { intensity: 100, strobe: 100 })[3], 255); // 25 Hz
  assert.equal(out('aputure_stormx_cctplus_control8', { intensity: 100, strobe: 1 })[3], 129, 'constant strobe, not random');
  const hsi = out('aputure_ls600c_hsi8', { intensity: 100, hue: 120, sat: 100 });
  assert.equal(hsi[3], 144, 'base CCT 6500 K on the 2300-10000 K ramp');
  assert.equal(out('aputure_ls600c_hsi8', { intensity: 100, hsi_base_cct: 2300 })[3], 11);
  assert.equal(out('aputure_novap600c_hsi8', { intensity: 100 })[3], Math.round(4500 / 8000 * 255));
  const xf = out('aputure_ls600c_ccthsi8', { intensity: 100, cct: 5600 });
  assert.equal(xf[3], 0, 'crossfade 0 = CCT');
  assert.equal(out('aputure_ls600c_ccthsi8', { intensity: 100, crossfade: 100, hue: 240, sat: 100 })[3], 255);
  assert.equal(out('aputure_stormx_cctplus_control8', { intensity: 100 })[4], 0, 'control channel held at 0');
});

test('patched on a station and run on the look engine, a profile keeps its G/M bands', () => {
  const t = library.aputure_stormx_cctplus8;
  const cfg = { station: { id: 't' }, spaces: [{ id: 's', name: 'S', universe: 1, priority: 100,
    fixtureTypes: { storm: { model: t.model, footprint: t.footprint, params: t.params, cct: t.cct, ranges: t.ranges } },
    fixtures: [[1, 'storm', 1, 1, 'Key']], groups: {}, looks: {} }] };
  const { show } = showFromStation(cfg);
  const m = normMode(show.profiles['s.storm'].modes.std).mode;
  const d = new Uint8Array(512);
  renderFixture(m, { intensity: 100, cct: 3200, tint: 0 }, d, 1);
  assert.deepEqual([...d.slice(0, 3)], [255, 24, 132]);
});

test('a bad points table is refused', () => {
  const bad = normMode({ footprint: 1, slots: [{ param: 'tint', ch: 1, points: [[0, 10], [0, 20]] }] });
  assert.match(bad.errors[0], /must rise/);
  const big = normMode({ footprint: 1, slots: [{ param: 'tint', ch: 1, points: [[0, 0], [1, 300]] }] });
  assert.match(big.errors[0], /DMX 0-255/);
});

test('the rest of the Aputure range: LS 300x steps, pixel lights, INFINIMAT, and lights that share a family', () => {
  // LS 300x: 100 K per 5 DMX, 2700 K at the bottom; FX channels rest at 0
  assert.deepEqual(out('aputure_ls300x_6ch', { intensity: 100, cct: 2700 }), [255, 2, 0, 0, 0, 0]);
  const k = dmx => 2700 + 100 * Math.floor(dmx / 5); // Aputure's step table (5 DMX per 100 K)
  for (const cct of [3200, 4300, 5600, 6500]) assert.equal(k(out('aputure_ls300x_6ch', { intensity: 100, cct })[1]), cct, `${cct} K`);
  // INFINIBAR / MT Pro / MC Pro 8-bit: MT Pro's CCT chart (3200 K = 38, 5600 K = 115, 6500 K = 143)
  assert.equal(out('aputure_pixel_cct8', { intensity: 100, cct: 3200 })[1], 38);
  assert.equal(out('aputure_pixel_cct8', { intensity: 100, cct: 5600 })[1], 115);
  assert.equal(out('aputure_pixel_cct8', { intensity: 100, cct: 6500 })[1], 143);
  assert.equal(out('aputure_pixel_cct8', { intensity: 100, tint: 0 })[2], 132);
  assert.ok(out('aputure_pixel_hsi8', { intensity: 100, hsi_base_cct: 2000 })[3] >= 11, 'base CCT stays off the 6500 K band');
  // MC Pro 16-bit: 3200 K is 9831 on Aputure's chart, the base CCT ramp starts at 2622
  assert.ok(Math.abs(w16(out('aputure_mcpro_cct16', { intensity: 100, cct: 3200 }), 3) - 9831) <= 1);
  assert.equal(w16(out('aputure_mcpro_hsic16', { intensity: 100, hsi_base_cct: 2000 }), 7), 2622);
  // INFINIMAT: fan rests at Smart, the light's own dimming curve held at Linear
  const im = out('aputure_infinimat_cct8', { intensity: 100, cct: 5600, tint: 0 });
  assert.deepEqual([im[4], im[5]], [0, 0]);
  assert.equal(out('aputure_infinimat_advhsi8', { intensity: 100, hsi_base_cct: 2000 })[3], 10);
  // shared families
  for (const name of ['STORM XT52', 'STORM 1000c', 'STORM 80c', 'INFINIBAR PB3 / PB6 / PB12', 'MT Pro', 'MC Pro', 'INFINIMAT', 'LS 300x', 'LS 600d'])
    assert.ok(doc.models[name]?.types.length, name);
  assert.ok(doc.models['STORM 1000c'].types.includes('aputure_blaircg_cctplus8'));
  assert.ok(doc.models['STORM XT52'].types.includes('aputure_stormx_cctplus8'));
});
