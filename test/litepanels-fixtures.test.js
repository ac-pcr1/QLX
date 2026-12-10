// Litepanels fixture pack (config/fixtures/litepanels.json): every patchable mode loads,
// footprint matches slots used, and the manufacturer manifest indexes Gemini / Astra / Studio X.
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadProfileLibrary, listFixtureLibrary } from '../src/profiles.js';
import { normMode } from '../src/look/profile.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const doc = JSON.parse(fs.readFileSync(`${ROOT}config/fixtures/litepanels.json`, 'utf8'));
const library = loadProfileLibrary(`${ROOT}config/fixtures`);
const lp = Object.keys(library).filter(id => id.startsWith('litepanels_'));
const mode = id => {
  const r = normMode(library[id], id);
  assert.deepEqual(r.errors, [], id);
  return r.mode;
};

test('every Litepanels mode is offered on the Patch screen, unconfirmed, with a source', () => {
  const patchable = Object.entries(doc.types).filter(([, t]) => t.patchable !== false && t.footprint > 0 && Array.isArray(t.params));
  assert.equal(lp.length, patchable.length);
  assert.ok(lp.length >= 15, `expected expanded pack, got ${lp.length}`);
  assert.equal(doc.status, 'unconfirmed');
  assert.equal(doc.rdm?.manufacturerId, '0x01AA');
  assert.equal(library.litepanels_lykos_no_dmx, undefined);
  for (const id of lp) {
    const t = library[id];
    assert.ok(t.unconfirmed, `${id} is unconfirmed until checked on a light`);
    assert.match(t.source, /config\/fixtures\/litepanels\.json/);
    assert.ok(doc.types[id].source, `${id} names the Litepanels chart it came from`);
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

test('Gemini Soft/Hard share P-profiles; Astra IP and Studio X expose expected modes', () => {
  for (const name of ['Gemini 1x1 Soft', 'Gemini 1x1 Hard', 'Gemini 2x1 Soft', 'Gemini 2x1 Hard']) {
    assert.ok(doc.models[name]?.types.includes('litepanels_gemini_cct6'), name);
    assert.ok(doc.models[name]?.types.includes('litepanels_gemini_cct_rgbw12'), name);
    assert.ok(doc.models[name]?.types.includes('litepanels_gemini_hsi6'), name);
  }
  assert.equal(doc.types.litepanels_gemini_cct6.rdm.personality, 2);
  assert.equal(doc.types.litepanels_gemini_cct_rgbw12.rdm.personality, 1);
  assert.equal(doc.types.litepanels_gemini_rgbw8.params[2][0], 'White');
  assert.equal(doc.types.litepanels_gemini_rgbw8.params[3][0], 'Red');

  const astraIp = doc.models['Astra IP 1x1 Bi-Color'];
  assert.ok(astraIp.types.includes('litepanels_astra_ip_cct4'));
  assert.ok(astraIp.types.includes('litepanels_astra_ip_cct16'));
  assert.equal(doc.types.litepanels_astra_ip_cct4.footprint, 4);
  assert.equal(doc.types.litepanels_astra_ip_cct16.footprint, 6);

  assert.ok(doc.models['Astra 6X Bi-Color'].types.includes('litepanels_astra_bi3'));
  assert.ok(doc.models['Sola 6 / Sola 6+'].types.includes('litepanels_sola6_2ch'));
  assert.ok(doc.models['Inca 6'].types.includes('litepanels_sola6_2ch'));
  assert.ok(doc.models['Studio X2–X7 Bi-Color'].types.includes('litepanels_studiox_bi2'));
  assert.ok(doc.models['Studio X2–X7 Daylight / Tungsten'].types.includes('litepanels_studiox_mono1'));
  assert.equal(doc.types.litepanels_lykos_no_dmx.patchable, false);
});

test('listFixtureLibrary indexes Litepanels with RDM manufacturer 0x01AA', () => {
  const { manufacturers } = listFixtureLibrary(path.join(ROOT, 'library/fixtures'));
  const lite = manufacturers.find(m => m.id === 'litepanels');
  assert.ok(lite, 'litepanels manufacturer');
  assert.equal(lite.rdmManufacturerId, 0x01AA);
  assert.ok(lite.models.some(m => m.name === 'Gemini 1x1 Soft'));
  assert.ok(lite.models.some(m => m.name === 'Astra IP 1x1 Bi-Color'));
  assert.ok(lite.models.some(m => m.name === 'Studio X2–X7 Bi-Color'));
  const gemini = lite.models.find(m => m.name === 'Gemini 1x1 Soft');
  assert.ok(gemini.types.some(t => t.id === 'litepanels_gemini_cct6' && t.patchable && t.footprint === 6 && t.rdmPersonality === 2));
  const lykos = lite.models.find(m => m.name === 'Lykos+ Bi-Color');
  assert.ok(lykos.types.some(t => t.id === 'litepanels_lykos_no_dmx' && t.patchable === false));
});
