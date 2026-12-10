// Prolights (Music & Lights) fixture pack: full catalog loads, patchable modes normalize, manifest indexes them.
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadProfileLibrary, listFixtureLibrary } from '../src/profiles.js';
import { normMode } from '../src/look/profile.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const doc = JSON.parse(fs.readFileSync(`${ROOT}config/fixtures/prolights.json`, 'utf8'));
const library = loadProfileLibrary(`${ROOT}config/fixtures`);
const prolights = Object.keys(library).filter(id => id.startsWith('prolights_'));
const patchableTypes = Object.entries(doc.types).filter(([, t]) => t.patchable !== false && t.footprint > 0 && Array.isArray(t.params));
const mode = id => { const r = normMode(library[id], id); assert.deepEqual(r.errors, [], id); return r.mode; };

test('Prolights pack is the full unconfirmed catalog with RDM manufacturer id', () => {
  assert.equal(doc.status, 'unconfirmed');
  assert.equal(doc.manufacturer, 'Prolights');
  assert.equal(doc.rdm?.manufacturerId, '0x15D0');
  assert.equal(doc.rdm?.manufacturerIdDecimal, 5584);
  assert.ok(Object.keys(doc.models).length >= 360, 'complete Prolights catalog (studio + architectural)');
  assert.ok(Object.keys(doc.types).length >= 2400, 'GDTF personalities across the catalog');
  assert.equal(prolights.length, patchableTypes.length);
  assert.ok(prolights.length >= 2400);
});

test('every patchable Prolights mode loads, footprint matches slots, and has a source', () => {
  for (const id of prolights) {
    const t = library[id];
    assert.ok(t.unconfirmed, `${id} is unconfirmed until checked on a light`);
    assert.match(t.source, /config\/fixtures\/prolights\.json/);
    assert.ok(doc.types[id].source, `${id} names the Prolights/GDTF source`);
    const m = mode(id);
    const used = m.slots.flatMap(s => (s.bits === 16 ? [s.ch, s.fine] : [s.ch]));
    assert.equal(Math.max(...used), t.footprint, `${id} footprint`);
    assert.equal(new Set(used).size, used.length, `${id} has no channel twice`);
    const hasIntensity = t.params.some(p => p[3] === 1 || /^intens/i.test(p[0]));
    assert.ok(hasIntensity || t.virtualIntensity || t.params.length > 0, `${id} has channels`);
  }
});

test('models cover studio Fresnels, architectural ArcPod, and movers; each type resolves', () => {
  for (const [name, mdl] of Object.entries(doc.models)) {
    assert.ok(mdl.types?.length, `${name} lists personalities`);
    for (const id of mdl.types) assert.ok(doc.types[id], `${name}: ${id}`);
  }
  assert.ok(doc.models.EclFresnel2KTW, 'EclFresnel 2KTW');
  assert.ok(doc.models.EclFresnel2KTW.types.some(id => library[id]), 'EclFresnel 2KTW patchable');
  assert.ok(doc.models.ArcPod96Q, 'architectural ArcPod 96Q');
  assert.ok(doc.models.AstraWash19PIX, 'Astra Wash19Pix mover');
  assert.ok(doc.models.EclCyclorama050, 'EclCyclorama');
  assert.ok(doc.models.EclProfileCTPlusHP || Object.keys(doc.models).some(k => /EclProfileCTPlusHP/i.test(k)), 'EclProfile CT+');
});

test('library manifest indexes Prolights for manufacturer lookup', () => {
  const idx = listFixtureLibrary(path.join(ROOT, 'library/fixtures'));
  const m = idx.manufacturers.find(x => x.id === 'prolights');
  assert.ok(m, 'prolights manufacturer in manifest');
  assert.equal(m.rdmManufacturerId, 5584);
  assert.equal(m.pack, 'config/fixtures/prolights.json');
  assert.ok(m.models.length >= 360);
  const ecl = m.models.find(x => /eclfresnel2ktw/i.test(x.id) || /eclfresnel2ktw/i.test(x.name));
  assert.ok(ecl, 'EclFresnel2KTW in manifest');
  assert.ok(ecl.types.some(t => t.patchable && t.footprint > 0));
  const patchable = m.models.flatMap(model => model.types).filter(t => t.patchable);
  assert.equal(patchable.length, prolights.length);
});
