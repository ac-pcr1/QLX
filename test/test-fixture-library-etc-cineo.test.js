// ETC and Cineo fixture packs (config/fixtures/etc.json, cineo.json) plus library/fixtures/manifest.json.
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadProfileLibrary, listFixtureLibrary } from '../src/profiles.js';
import { normMode } from '../src/look/profile.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const library = loadProfileLibrary(`${ROOT}config/fixtures`);
const etcDoc = JSON.parse(fs.readFileSync(`${ROOT}config/fixtures/etc.json`, 'utf8'));
const cineoDoc = JSON.parse(fs.readFileSync(`${ROOT}config/fixtures/cineo.json`, 'utf8'));
const etcIds = Object.keys(library).filter(id => id.startsWith('etc_'));
const cineoIds = Object.keys(library).filter(id => id.startsWith('cineo_'));
const mode = id => { const r = normMode(library[id], id); assert.deepEqual(r.errors, [], id); return r.mode; };
const hasIntensity = t => t.params.some(p => p[3] === 1 || String(p[0]).toLowerCase() === 'intensity') || t.virtualIntensity;

test('loadProfileLibrary includes ETC and Cineo patchable types', () => {
  assert.ok(etcIds.length >= 20, `etc count ${etcIds.length}`);
  assert.ok(cineoIds.length >= 2, `cineo count ${cineoIds.length}`);
  for (const id of Object.keys(etcDoc.types)) {
    const t = etcDoc.types[id];
    if (t.patchable === false) assert.equal(library[id], undefined, id);
    else assert.ok(library[id], id);
  }
  for (const id of Object.keys(cineoDoc.types)) {
    const t = cineoDoc.types[id];
    if (t.patchable === false) assert.equal(library[id], undefined, id);
    else assert.ok(library[id], id);
  }
  assert.equal(cineoIds.length, 2);
  assert.ok(library.cineo_hs2_1ch);
  assert.ok(library.cineo_hs2_3ch);
  assert.equal(library.cineo_matchbox_unknown, undefined);
});

test('every loaded ETC/Cineo type has clean normMode and intensity where expected', () => {
  for (const id of [...etcIds, ...cineoIds]) {
    const t = library[id];
    assert.ok(t.unconfirmed, `${id} unconfirmed`);
    assert.match(t.source, /config\/fixtures\/(etc|cineo)\.json/);
    const m = mode(id);
    const used = m.slots.flatMap(s => (s.bits === 16 ? [s.ch, s.fine] : [s.ch]));
    assert.equal(Math.max(...used), t.footprint, `${id} footprint`);
    assert.equal(new Set(used).size, used.length, `${id} no duplicate channels`);
    assert.ok(hasIntensity(t), `${id} intensity (or virtualIntensity)`);
  }
  // D60 Studio leaves ch 4 unused in the published chart
  const d60 = mode('etc_desire_d60_studio');
  const used = new Set(d60.slots.flatMap(s => (s.bits === 16 ? [s.ch, s.fine] : [s.ch])));
  assert.ok(!used.has(4), 'D60 Studio ch 4 unused');
  assert.equal(library.etc_desire_d60_studio.footprint, 6);
});

test('ETC models point at library types; ColorSource RDM manuf 0x6574 personalities 1-4', () => {
  for (const [name, mdl] of Object.entries(etcDoc.models)) {
    for (const id of mdl.types) assert.ok(etcDoc.types[id], `${name}: ${id} defined`);
    for (const id of mdl.types) if (etcDoc.types[id].patchable !== false) assert.ok(library[id], `${name}: ${id}`);
  }
  assert.ok(etcDoc.models['ColorSource Spot'].types.includes('etc_colorsource_5ch'));
  assert.equal(etcDoc.models['ColorSource Spot'].rdm.manufacturerId, 0x6574);
  assert.equal(etcDoc.types.etc_colorsource_5ch.rdm.personality, 1);
  assert.equal(etcDoc.types.etc_colorsource_direct.rdm.personality, 2);
  assert.equal(etcDoc.types.etc_colorsource_1ch.rdm.personality, 3);
  assert.equal(etcDoc.types.etc_colorsource_rgb.rdm.personality, 4);
  assert.ok(etcDoc._about.includes('ColorSource CYC'), 'CYC deferred noted');
});

test('listFixtureLibrary indexes ETC and Cineo from manifest', () => {
  const { manufacturers } = listFixtureLibrary(path.join(ROOT, 'library/fixtures'));
  const etc = manufacturers.find(m => m.id === 'etc');
  const cineo = manufacturers.find(m => m.id === 'cineo');
  assert.ok(etc, 'etc manufacturer');
  assert.ok(cineo, 'cineo manufacturer');
  assert.equal(etc.rdmManufacturerId, 0x6574);
  assert.ok(etc.models.some(m => m.name === 'Source Four LED Series 3 Lustr X8'));
  assert.ok(etc.models.some(m => m.name === 'ColorSource Spot'));
  const spot = etc.models.find(m => m.name === 'ColorSource Spot');
  assert.ok(spot.types.some(t => t.id === 'etc_colorsource_5ch' && t.patchable && t.footprint === 5));
  const hs2 = cineo.models.find(m => m.name === 'HS2 Wave');
  assert.ok(hs2.types.some(t => t.id === 'cineo_hs2_1ch' && t.patchable));
  const stub = cineo.models.find(m => m.name === 'Matchbox');
  assert.ok(stub.types.some(t => t.id === 'cineo_matchbox_unknown' && t.patchable === false));
});
