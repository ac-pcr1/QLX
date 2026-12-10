// De Sisti fixture profiles (config/fixtures/desisti.json): every patchable mode loads,
// footprint matches used slots, and the manufacturer index lists ESTA 0x01CB.
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadProfileLibrary, listFixtureLibrary } from '../src/profiles.js';
import { normMode } from '../src/look/profile.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const doc = JSON.parse(fs.readFileSync(`${ROOT}config/fixtures/desisti.json`, 'utf8'));
const library = loadProfileLibrary(`${ROOT}config/fixtures`);
const desisti = Object.keys(library).filter(id => id.startsWith('desisti_'));
const mode = id => { const r = normMode(library[id], id); assert.deepEqual(r.errors, [], id); return r.mode; };

test('every De Sisti mode is offered on the Patch screen, unconfirmed, with a source', () => {
  const patchable = Object.entries(doc.types).filter(([, t]) => t.patchable !== false && t.footprint > 0 && Array.isArray(t.params));
  assert.equal(desisti.length, patchable.length);
  assert.ok(desisti.length >= 8);
  assert.equal(doc.status, 'unconfirmed');
  assert.equal(doc.rdm?.manufacturerId, '0x01CB');
  for (const id of desisti) {
    const t = library[id];
    assert.ok(t.unconfirmed, `${id} is unconfirmed until checked on a light`);
    assert.match(t.source, /config\/fixtures\/desisti\.json/);
    assert.ok(doc.types[id].source, `${id} names the De Sisti/OFL source it came from`);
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

test('Soft LED / Super LED / Piccoletto / Spacelight share verified VW and fixed maps', () => {
  for (const name of ['Soft LED 1', 'Soft LED 2', 'Soft LED 8', 'Super LED F6', 'Super LED F10', 'Super LED F14']) {
    assert.ok(doc.models[name]?.types.includes('desisti_fixed_8'), name);
    assert.ok(doc.models[name]?.types.includes('desisti_fixed_16'), name);
  }
  assert.ok(doc.models['Piccoletto F'].types.includes('desisti_fixed_8'));
  assert.ok(!doc.models['Piccoletto F'].types.includes('desisti_fixed_16'));
  for (const name of ['Soft LED 4 VW', 'Soft LED 8 VW', 'Super LED F4.7 VW', 'Super LED F10HP VW', 'Piccoletto VW', 'Spacelight VW']) {
    assert.ok(doc.models[name]?.types.includes('desisti_vw_3ch'), name);
  }
  assert.equal(library.desisti_vw_3ch.footprint, 3);
  assert.equal(library.desisti_fixed_16.footprint, 2);
});

test('Giotto Linear VW and Clio Muses of Light modes load; VW+C stubs stay unpatchable', () => {
  assert.ok(doc.models['Giotto Linear VW'].types.includes('desisti_giotto_vw_8'));
  assert.ok(doc.models['Giotto Linear VW'].types.includes('desisti_giotto_vw_16'));
  assert.ok(doc.models.Clio.types.includes('desisti_clio_8'));
  assert.ok(doc.models.Clio.types.includes('desisti_clio_16'));
  assert.ok(doc.models.Clio.types.includes('desisti_clio_storaro_1ch'));
  assert.equal(library.desisti_clio_8.cct.min, 2700);
  assert.equal(library.desisti_giotto_vw_8.cct.min, 2800);
  for (const id of ['desisti_vwc_unknown', 'desisti_vwc_simple_unknown', 'desisti_vwc_extended_unknown', 'desisti_giotto_vwc_unknown', 'desisti_piccoletto_color_unknown']) {
    assert.equal(doc.types[id].patchable, false);
    assert.equal(library[id], undefined, id);
  }
});

test('listFixtureLibrary indexes De Sisti from manifest with RDM manuf 0x01CB', () => {
  const { manufacturers } = listFixtureLibrary(path.join(ROOT, 'library/fixtures'));
  const des = manufacturers.find(m => m.id === 'desisti');
  assert.ok(des, 'desisti manufacturer');
  assert.equal(des.rdmManufacturerId, 0x01CB);
  assert.equal(des.pack, 'config/fixtures/desisti.json');
  assert.ok(des.models.some(m => m.name === 'Soft LED 4 VW'));
  assert.ok(des.models.some(m => m.name === 'Clio'));
  const softVw = des.models.find(m => m.name === 'Soft LED 4 VW');
  assert.ok(softVw.types.some(t => t.id === 'desisti_vw_3ch' && t.patchable && t.footprint === 3));
  const vwc = des.models.find(m => m.name === 'Soft LED 4 VW+C');
  assert.ok(vwc.types.some(t => t.id === 'desisti_vwc_unknown' && t.patchable === false));
});
