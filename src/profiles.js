// Fixture profiles that aren't in a station's Eos export, offered on the Patch screen: the shared library
// (config/fixtures/*.json) and any a station keeps for itself (stations/<id>/fixtures/*.json).
// A file with "status": "unconfirmed" marks every profile in it UNCONFIRMED until checked on a real fixture.
// Profiles whose channel layout isn't known ("patchable": false, or no footprint or params) are left out.
// Manufacturer index for patch-wizard lookup: library/fixtures/manifest.json (local cache) lists packs + type ids.
import fs from 'node:fs';
import path from 'node:path';

export function loadProfileLibrary(dir, label = 'config/fixtures') {
  const out = {};
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort(); } catch { return out; }
  for (const f of files) {
    let doc;
    try { doc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { console.warn(`Fixture profiles ${f}: ${e.message}`); continue; }
    for (const [id, t] of Object.entries(doc.types || {})) {
      if (t.patchable === false || !(t.footprint > 0) || !Array.isArray(t.params)) continue;
      out[id] = { model: t.model || id, footprint: t.footprint, params: t.params, ...(t.virtualIntensity ? { virtualIntensity: true } : {}), ...(t.cct ? { cct: t.cct } : {}), ...(t.ranges ? { ranges: t.ranges } : {}),
        ...(doc.status === 'unconfirmed' || t.unconfirmed ? { unconfirmed: true } : {}), source: `${label}/${f}`, ...(t._note ? { note: t._note } : {}) };
    }
  }
  return out;
}

// Manufacturer / model / type index for patch-wizard library search. `dir` is usually the repo's
// library/fixtures folder (manifest.json). Returns { manufacturers: [{ id, name, models: [...] }] }.
// Each model lists type ids (and footprint when known); unknown/stub types stay in the index with patchable:false.
export function listFixtureLibrary(dir) {
  const manufacturers = [];
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); }
  catch { return { manufacturers }; }
  const root = path.resolve(dir, '../..');
  for (const m of manifest.manufacturers || []) {
    let pack = null;
    if (m.pack) {
      try { pack = JSON.parse(fs.readFileSync(path.join(root, m.pack), 'utf8')); }
      catch (e) { console.warn(`Fixture library pack ${m.pack}: ${e.message}`); }
    }
    const models = [];
    for (const model of m.models || []) {
      const types = (model.types || []).map(t => {
        const id = typeof t === 'string' ? t : t.id;
        const fromPack = pack?.types?.[id];
        const footprint = fromPack?.footprint ?? (typeof t === 'object' ? t.footprint : null);
        const patchable = fromPack
          ? fromPack.patchable !== false && footprint > 0 && Array.isArray(fromPack.params)
          : (typeof t === 'object' ? t.patchable !== false : true);
        return {
          id,
          ...(fromPack?.model || t.model ? { model: fromPack?.model || t.model } : {}),
          ...(footprint != null ? { footprint } : {}),
          patchable: !!patchable,
          ...(typeof t === 'object' && t.rdmPersonality != null ? { rdmPersonality: t.rdmPersonality }
            : fromPack?.rdm?.personality != null ? { rdmPersonality: fromPack.rdm.personality } : {}),
        };
      });
      models.push({
        id: model.id,
        name: model.name || model.id,
        ...(model.rdmModelId != null ? { rdmModelId: model.rdmModelId } : {}),
        types,
      });
    }
    manufacturers.push({
      id: m.id,
      name: m.name || m.id,
      ...(m.rdmManufacturerId != null ? { rdmManufacturerId: m.rdmManufacturerId } : {}),
      ...(m.pack ? { pack: m.pack } : {}),
      models,
    });
  }
  return { manufacturers };
}
