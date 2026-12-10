// ARRI fixture profiles (config/fixtures/arri.json): every mode loads, and footprint matches the slots used.
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadProfileLibrary } from '../src/profiles.js';
import { normMode } from '../src/look/profile.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const doc = JSON.parse(fs.readFileSync(`${ROOT}config/fixtures/arri.json`, 'utf8'));
const library = loadProfileLibrary(`${ROOT}config/fixtures`);
const arri = Object.keys(library).filter(id => id.startsWith('arri_'));
const mode = id => { const r = normMode(library[id], id); assert.deepEqual(r.errors, [], id); return r.mode; };

test('every ARRI mode is offered on the Patch screen, unconfirmed, with a source', () => {
  assert.equal(arri.length, Object.keys(doc.types).length);
  assert.ok(arri.length >= 15);
  assert.equal(doc.status, 'unconfirmed');
  assert.equal(doc.rdm?.manufacturerId, '0x20B9');
  for (const id of arri) {
    const t = library[id];
    assert.ok(t.unconfirmed, `${id} is unconfirmed until checked on a light`);
    assert.match(t.source, /config\/fixtures\/arri\.json/);
    assert.ok(doc.types[id].source, `${id} names the ARRI spec it came from`);
    const m = mode(id);
    const used = m.slots.flatMap(s => (s.bits === 16 ? [s.ch, s.fine] : [s.ch]));
    assert.equal(Math.max(...used), t.footprint, `${id} footprint`);
    assert.equal(new Set(used).size, used.length, `${id} has no channel twice`);
    assert.ok(t.params.some(p => p[3] === 1), `${id} has an intensity channel`);
  }
  for (const [name, mdl] of Object.entries(doc.models)) for (const id of mdl.types) assert.ok(library[id], `${name}: ${id}`);
  assert.ok(doc.models['SkyPanel S60-C'].types.includes('arri_skypanel_cct8'));
  assert.ok(doc.models.Orbiter.types.includes('arri_orbiter_rgbacl8'));
  assert.ok(doc.models['L7-C'].types.includes('arri_lseries_cct8'));
});

test('SkyPanel, Orbiter and L-Series families share the expected common modes', () => {
  for (const name of ['SkyPanel S30-C', 'SkyPanel S60-C', 'SkyPanel S120-C', 'SkyPanel S360-C']) {
    assert.ok(doc.models[name]?.types.includes('arri_skypanel_cct8'), name);
    assert.ok(doc.models[name]?.types.includes('arri_skypanel_hsi8'), name);
    assert.ok(doc.models[name]?.types.includes('arri_skypanel_rgbw8'), name);
    assert.ok(doc.models[name]?.types.includes('arri_skypanel_effects8'), name);
  }
  for (const id of ['arri_orbiter_cct8', 'arri_orbiter_hsi8', 'arri_orbiter_gel8', 'arri_orbiter_effects8']) {
    assert.ok(doc.models.Orbiter.types.includes(id), id);
  }
  for (const name of ['L5-C', 'L7-C', 'L10-C']) {
    assert.ok(doc.models[name]?.types.includes('arri_lseries_cct8'), name);
    assert.ok(doc.models[name]?.types.includes('arri_lseries_cct16'), name);
  }
});
