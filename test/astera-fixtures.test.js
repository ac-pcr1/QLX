// Astera fixture pack (config/fixtures/astera.json): every patchable mode loads,
// footprint matches used slots, and the manufacturer index lists ESTA 0x4173.
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadProfileLibrary, listFixtureLibrary } from '../src/profiles.js';
import { normMode } from '../src/look/profile.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const doc = JSON.parse(fs.readFileSync(`${ROOT}config/fixtures/astera.json`, 'utf8'));
const library = loadProfileLibrary(`${ROOT}config/fixtures`);
const astera = Object.keys(library).filter(id => id.startsWith('astera_'));
const mode = id => {
  const r = normMode(library[id], id);
  assert.deepEqual(r.errors, [], id);
  return r.mode;
};
const hasIntensity = t => t.params.some(p => p[3] === 1) || t.virtualIntensity;

test('every Astera mode is offered on the Patch screen, unconfirmed, with a source', () => {
  const patchable = Object.entries(doc.types).filter(([, t]) => t.patchable !== false && t.footprint > 0 && Array.isArray(t.params));
  assert.equal(astera.length, patchable.length);
  assert.ok(astera.length >= 25, `expected expanded Astera pack, got ${astera.length}`);
  assert.equal(doc.status, 'unconfirmed');
  assert.equal(doc.rdm?.manufacturerId, '0x4173');
  assert.equal(library.astera_multipixel_cct_unknown, undefined);
  for (const id of astera) {
    const t = library[id];
    assert.ok(t.unconfirmed, `${id} is unconfirmed until checked on a light`);
    assert.match(t.source, /config\/fixtures\/astera\.json/);
    assert.ok(doc.types[id].source, `${id} names the Astera/OFL chart it came from`);
    const m = mode(id);
    const used = m.slots.flatMap(s => (s.bits === 16 ? [s.ch, s.fine] : [s.ch]));
    assert.equal(Math.max(...used), t.footprint, `${id} footprint`);
    assert.equal(new Set(used).size, used.length, `${id} has no channel twice`);
    assert.ok(hasIntensity(t), `${id} intensity (or virtualIntensity)`);
  }
  for (const [name, mdl] of Object.entries(doc.models)) {
    for (const id of mdl.types) assert.ok(doc.types[id], `${name}: ${id}`);
  }
});

test('tubes, HydraPanel, Pluto, Quik, and NYX expose expected modes', () => {
  for (const name of ['Titan Tube', 'Helios Tube', 'Hyperion Tube', 'HydraPanel', 'PlutoFresnel', 'NYX Bulb']) {
    assert.ok(doc.models[name]?.types.includes('astera_dim_rgb4'), name);
    assert.ok(doc.models[name]?.types.includes('astera_d_cct_gm_hue_sat5'), name);
    assert.ok(doc.models[name]?.types.includes('astera_d16_cct_gm_c_rgb8'), name);
  }
  assert.ok(doc.models['Titan Tube'].types.includes('astera_titan_rgb_px16'));
  assert.ok(doc.models['Helios Tube'].types.includes('astera_helios_rgb_px2'));
  assert.ok(doc.models['Hyperion Tube'].types.includes('astera_hyperion_rgb_px32'));
  assert.ok(doc.models.HydraPanel.types.includes('astera_hydra_rgb_px6'));
  for (const name of ['QuikBeam', 'QuikSpot', 'QuikPunch']) {
    assert.ok(doc.models[name].types.includes('astera_rgb_fan4'), name);
    assert.ok(doc.models[name].types.includes('astera_d_cct_gm_hue_sat_fan6'), name);
  }
  assert.equal(doc.types.astera_rgb3.virtualIntensity, true);
  assert.equal(doc.types.astera_d16_cct_gm_h_sat7.footprint, 7);
  assert.equal(doc.types.astera_d16_cct_gm_h_sat7.rdm.personality, 92);
  assert.equal(doc.types.astera_multipixel_cct_unknown.patchable, false);
});

test('listFixtureLibrary indexes Astera with RDM manufacturer 0x4173', () => {
  const { manufacturers } = listFixtureLibrary(path.join(ROOT, 'library/fixtures'));
  const a = manufacturers.find(m => m.id === 'astera');
  assert.ok(a, 'astera manufacturer');
  assert.equal(a.rdmManufacturerId, 0x4173);
  assert.equal(a.pack, 'config/fixtures/astera.json');
  assert.ok(a.models.some(m => m.name === 'Titan Tube'));
  assert.ok(a.models.some(m => m.name === 'QuikBeam'));
  assert.ok(a.models.some(m => m.name === 'NYX Bulb'));
  const titan = a.models.find(m => m.name === 'Titan Tube');
  assert.ok(titan.types.some(t => t.id === 'astera_dim_rgb4' && t.patchable && t.footprint === 4 && t.rdmPersonality === 4));
  assert.ok(titan.types.some(t => t.id === 'astera_multipixel_cct_unknown' && t.patchable === false));
});
