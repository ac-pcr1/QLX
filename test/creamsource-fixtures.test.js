// Creamsource Vortex pack (config/fixtures/creamsource.json): preserved V3.0 modes 2–5,
// expanded V3.1 single + multi-zone Soft siblings, unconfirmed with sources.
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadProfileLibrary, listFixtureLibrary } from '../src/profiles.js';
import { normMode } from '../src/look/profile.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const doc = JSON.parse(fs.readFileSync(`${ROOT}config/fixtures/creamsource.json`, 'utf8'));
const library = loadProfileLibrary(`${ROOT}config/fixtures`);
const cs = Object.keys(library).filter(id => id.startsWith('creamsource_'));
const mode = id => {
  const r = normMode(library[id], id);
  assert.deepEqual(r.errors, [], id);
  return r.mode;
};

test('every Creamsource mode is offered on the Patch screen, unconfirmed, with a source', () => {
  const patchable = Object.entries(doc.types).filter(([, t]) => t.patchable !== false && t.footprint > 0 && Array.isArray(t.params));
  assert.equal(cs.length, patchable.length);
  assert.ok(cs.length >= 20, `expected expanded Vortex pack, got ${cs.length}`);
  assert.equal(doc.status, 'unconfirmed');
  assert.equal(library.creamsource_vortex_flex_unknown, undefined);
  for (const id of cs) {
    const t = library[id];
    assert.ok(t.unconfirmed, `${id} is unconfirmed until checked on a light`);
    assert.match(t.source, /config\/fixtures\/creamsource\.json/);
    assert.ok(doc.types[id].source, `${id} names the Vortex DMX table it came from`);
    const m = mode(id);
    const used = m.slots.flatMap(s => (s.bits === 16 ? [s.ch, s.fine] : [s.ch]));
    assert.equal(Math.max(...used), t.footprint, `${id} footprint`);
    assert.equal(new Set(used).size, used.length, `${id} has no channel twice`);
    assert.ok(t.params.some(p => p[3] === 1), `${id} has an intensity channel`);
  }
  for (const [name, mdl] of Object.entries(doc.models)) {
    for (const id of mdl.types) assert.ok(doc.types[id], `${name}: ${id}`);
  }
});

test('preserves Vortex modes 2–5 channel maps and expands Soft / multi-zone siblings', () => {
  assert.equal(doc.types.creamsource_vortex_cct5.footprint, 5);
  assert.equal(doc.types.creamsource_vortex_cct5.params[0][0], 'Intensity');
  assert.equal(doc.types.creamsource_vortex_cct5.params[1][0], 'Color_Temperature');
  assert.equal(doc.types.creamsource_vortex_ccthsi8.footprint, 8);
  assert.equal(doc.types.creamsource_vortex_rgbw7.footprint, 7);
  assert.equal(doc.types.creamsource_vortex_hsi5.footprint, 5);
  assert.equal(doc.types.creamsource_vortex_cct5.rdm.personality, 2);

  assert.equal(doc.types.creamsource_vortex_cctrgbw10.footprint, 10);
  assert.equal(doc.types.creamsource_vortex_cctrgbw16.footprint, 18);
  assert.equal(doc.types.creamsource_vortex_cct16.footprint, 8);
  assert.equal(doc.types.creamsource_vortex_xy5.footprint, 5);
  assert.equal(doc.types.creamsource_vortex_gels6.footprint, 6);

  assert.equal(doc.types.creamsource_vortex4_mz_cctrgbw34.footprint, 34);
  assert.equal(doc.types.creamsource_vortex8_mz_cctrgbw66.footprint, 66);
  assert.equal(doc.types.creamsource_vortex24_mz_cctrgbw194.footprint, 194);
  assert.equal(doc.types.creamsource_vortex_split_cctrgbw19.footprint, 19);

  for (const name of ['Vortex4', 'Vortex4 Soft', 'Vortex8', 'Vortex8 Soft', 'Vortex24', 'Vortex24 Soft']) {
    assert.ok(doc.models[name]?.types.includes('creamsource_vortex_cct5'), name);
    assert.ok(doc.models[name]?.types.includes('creamsource_vortex_cctrgbw10'), name);
  }
  assert.ok(doc.models.Vortex4.types.includes('creamsource_vortex4_mz_cctrgbw34'));
  assert.ok(doc.models['Vortex4 Soft'].types.includes('creamsource_vortex4_mz_hsi14'));
  assert.ok(doc.models.Vortex8.types.includes('creamsource_vortex8_mz_cctrgbw66'));
  assert.ok(doc.models['Vortex24 Soft'].types.includes('creamsource_vortex24_mz_cctrgbw194'));
  assert.equal(doc.types.creamsource_vortex_flex_unknown.patchable, false);
});

test('listFixtureLibrary indexes expanded Creamsource Vortex Soft family', () => {
  const { manufacturers } = listFixtureLibrary(path.join(ROOT, 'library/fixtures'));
  const cream = manufacturers.find(m => m.id === 'creamsource');
  assert.ok(cream, 'creamsource manufacturer');
  assert.equal(cream.pack, 'config/fixtures/creamsource.json');
  assert.ok(cream.models.some(m => m.name === 'Vortex4 Soft'));
  assert.ok(cream.models.some(m => m.name === 'Vortex24 Soft'));
  const v4 = cream.models.find(m => m.name === 'Vortex4');
  assert.ok(v4.types.some(t => t.id === 'creamsource_vortex_cct5' && t.patchable && t.footprint === 5 && t.rdmPersonality === 2));
  assert.ok(v4.types.some(t => t.id === 'creamsource_vortex4_mz_cctrgbw34' && t.patchable && t.footprint === 34));
  assert.ok(v4.types.some(t => t.id === 'creamsource_vortex_flex_unknown' && t.patchable === false));
});
