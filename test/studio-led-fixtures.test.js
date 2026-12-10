// Studio / broadcast LED manufacturer packs (Amaran, Nanlite, Nanlux, Godox, peers)
// plus the manufacturer lookup manifest. loadProfileLibrary must pick up new ids;
// every patchable type must normMode clean.
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadProfileLibrary } from '../src/profiles.js';
import { normMode } from '../src/look/profile.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIX = path.join(ROOT, 'config/fixtures');
const library = loadProfileLibrary(FIX);

const PACKS = [
  'amaran.json', 'nanlite.json', 'nanlux.json', 'godox.json',
  'litepanels.json', 'creamsource.json', 'quasar.json', 'aladdin.json',
  'hive.json', 'rotolight.json',
];

const PREFIXES = [
  'amaran_', 'nanlite_', 'nanlux_', 'godox_',
  'litepanels_', 'creamsource_', 'quasar_', 'aladdin_',
  'hive_', 'rotolight_',
];

test('manufacturer manifest lists studio LED packs for lookup', () => {
  const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'library/fixtures/manifest.json'), 'utf8'));
  assert.ok(Array.isArray(man.manufacturers));
  const byId = Object.fromEntries(man.manufacturers.map(m => [m.id, m]));
  // Peer packs from other agents must remain (do not clobber).
  for (const key of ['etc', 'cineo', 'arri']) assert.ok(byId[key], key);
  for (const key of ['aputure', 'amaran', 'nanlite', 'godox', 'nanlux', 'litepanels', 'astera', 'creamsource']) {
    assert.ok(byId[key], key);
    assert.ok(byId[key].pack.endsWith('.json'), key);
    assert.ok(fs.existsSync(path.join(ROOT, byId[key].pack)), byId[key].pack);
    assert.ok(Array.isArray(byId[key].models) && byId[key].models.length >= 1, `${key} models`);
  }
});

test('new manufacturer packs exist and expose patchable ids to loadProfileLibrary', () => {
  for (const f of PACKS) {
    const doc = JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));
    assert.equal(doc.status, 'unconfirmed', f);
    const patchable = Object.entries(doc.types).filter(([, t]) => t.patchable !== false && t.footprint > 0 && Array.isArray(t.params));
    assert.ok(patchable.length >= 1, `${f} has patchable types`);
    for (const [id] of patchable) {
      assert.ok(library[id], `${id} loaded from ${f}`);
      assert.ok(library[id].unconfirmed, id);
      assert.match(library[id].source, new RegExp(f.replace('.', '\\.')));
    }
    for (const [name, mdl] of Object.entries(doc.models)) {
      for (const id of mdl.types) assert.ok(doc.types[id], `${f} model ${name} -> ${id}`);
    }
  }
  const found = Object.keys(library).filter(id => PREFIXES.some(p => id.startsWith(p)));
  assert.ok(found.length >= 30, `expected many new ids, got ${found.length}`);
});

test('every patchable studio-LED type normMode is clean and has intensity', () => {
  const ids = Object.keys(library).filter(id => PREFIXES.some(p => id.startsWith(p)));
  assert.ok(ids.length > 0);
  for (const id of ids) {
    const r = normMode(library[id], id);
    assert.deepEqual(r.errors, [], id);
    const used = r.mode.slots.flatMap(s => (s.bits === 16 ? [s.ch, s.fine] : [s.ch]));
    assert.equal(Math.max(...used), library[id].footprint, `${id} footprint`);
    assert.equal(new Set(used).size, used.length, `${id} duplicate ch`);
    assert.ok(library[id].params.some(p => p[3] === 1), `${id} intensity category`);
  }
});

test('non-DMX stubs stay out of the patch library', () => {
  assert.equal(library.amaran_sidus_only, undefined);
  assert.equal(library.godox_no_dmx, undefined);
  assert.equal(library.aputure_spotlight_mount, undefined);
});
