// Viewer pack: the 3D studio the VIEWER page draws the rig in. A folder holding two files:
//   model.glb   the room (optional; without it the viewer draws a floor and the rig only)
//   rig.json    where each fixture hangs and what it points at, keyed by QLX fixture id
//
// rig.json:
//   { "qlxViewerPack": 1, "name": "Studio 1", "units": "ft" | "m",
//     "station": "kgo" | ["kgo"],     optional: only apply when the server runs that station
//     "showName": "KGO" | ["KGO"],    optional: only apply when the show name matches (case-insensitive)
//     "camera": { "pos": [x, y, z], "target": [x, y, z] },                       optional
//     "show": ["Studio1_", "SET_"],   name prefixes of the model's top-level nodes to keep; the rest hidden  optional
//     "hide": ["SET_fixtures"],       node names to hide                                                     optional
//     "clip": { "min": [x, y, z], "max": [x, y, z] },   the model is cut to this box                          optional
//     "layers": { "WALLS": ["F1_walls"] },   HUD toggles, each a list of top-level node name prefixes           optional
//     "xray": ["SET_walls"],          prefixes X-RAY makes see-through (default: the whole model)            optional
//     "fixtures": { "<fixture id>": { "pos": [x, y, z], "target": [x, y, z],     model coordinates, y up
//                                     "kind": "spot" | "fresnel" | "panel",      optional (default spot)
//                                     "type": "...", "label": "..." } } }        optional
//
// A pack is local to the box (it can hold a building model that is not public): --viewer-pack=dir, QLX_VIEWER_PACK,
// <--data>/viewer, ~/QLX/viewer/<station>, or ~/QLX/viewer, the first that exists and matches the station/show.
// tools/kgo3d-viewer-pack.js makes one from a kgo3D checkout (stamped station: "kgo").
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VIEWER_PACK_FILES = { 'model.glb': 'model/gltf-binary', 'rig.json': 'application/json; charset=utf-8' };

const asList = v => {
  if (v == null || v === '') return [];
  if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return [v.trim()];
  return null; // present but wrong type
};

const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

// Whether this pack may apply for the running station / show. Unbound packs (no station, no showName) apply everywhere.
// Legacy KGO Studio 1 packs (name only, pre-station stamp) bind as station "kgo" so they do not land on every show.
export function packMatches(rig, { station = null, showName = null } = {}) {
  if (!rig || typeof rig !== 'object') return false;
  let stations = asList(rig.station) || [];
  const names = asList(rig.showName) || [];
  if (!stations.length && !names.length && sameName(rig.name, 'KGO Studio 1')) stations = ['kgo'];
  if (!stations.length && !names.length) return true;
  if (stations.length && station != null && stations.some(s => sameName(s, station))) return true;
  if (names.length && showName != null && names.some(n => sameName(n, showName))) return true;
  return false;
}

export function viewerPackDir(opts = {}, ctx = {}) {
  const station = ctx.station != null ? String(ctx.station) : (opts.station != null ? String(opts.station) : null);
  const showName = ctx.showName != null ? String(ctx.showName) : null;
  const home = path.join(os.homedir(), 'QLX', 'viewer');
  const tries = [
    opts.viewerPack,
    opts.data && path.join(opts.data, 'viewer'),
    station ? path.join(home, station) : null,
    // Legacy ~/QLX/viewer only when not forced off by an explicit empty viewerPack, and not when --data is set
    // (same as before: with --data, home is skipped unless the pack lives under <data>/viewer).
    opts.viewerPack === undefined && !opts.data ? home : null,
  ];
  for (const d of tries) {
    if (!d || typeof d !== 'string') continue;
    if (!fs.existsSync(path.join(d, 'rig.json'))) continue;
    const abs = path.resolve(d);
    let rig = null;
    try { rig = JSON.parse(fs.readFileSync(path.join(abs, 'rig.json'), 'utf8')); }
    catch { return abs; } // broken pack: surface via viewerPackInfo /api/viewer problems
    if (!packMatches(rig, { station, showName })) continue;
    return abs;
  }
  return null;
}

const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n));

// Problems with a rig.json document ([] = fine).
export function rigProblems(rig) {
  const p = [];
  if (!rig || typeof rig !== 'object') return ['rig.json: not an object'];
  if (rig.qlxViewerPack !== 1) p.push('rig.json: qlxViewerPack must be 1');
  if (rig.units != null && !['ft', 'm'].includes(rig.units)) p.push('rig.json: units ft or m');
  if (rig.station != null && asList(rig.station) == null) p.push('rig.json: station is a station id or a list of them');
  if (rig.showName != null && asList(rig.showName) == null) p.push('rig.json: showName is a show name or a list of them');
  if (!rig.fixtures || typeof rig.fixtures !== 'object') p.push('rig.json: no fixtures');
  else for (const [id, f] of Object.entries(rig.fixtures)) {
    if (!vec3(f?.pos)) p.push(`fixture ${id}: pos [x, y, z]`);
    if (f?.target != null && !vec3(f.target)) p.push(`fixture ${id}: target [x, y, z]`);
    if (f?.kind != null && !['spot', 'fresnel', 'panel'].includes(f.kind)) p.push(`fixture ${id}: kind spot, fresnel or panel`);
  }
  if (rig.camera != null && !(vec3(rig.camera.pos) && vec3(rig.camera.target))) p.push('rig.json: camera pos and target [x, y, z]');
  if (rig.layers != null && !(typeof rig.layers === 'object' && !Array.isArray(rig.layers) && Object.values(rig.layers).every(v => Array.isArray(v) && v.every(n => typeof n === 'string')))) p.push('rig.json: layers is { NAME: [node name prefixes] }');
  for (const k of ['show', 'hide', 'xray']) if (rig[k] != null && !(Array.isArray(rig[k]) && rig[k].every(n => typeof n === 'string'))) p.push(`rig.json: ${k} is a list of node names`);
  if (rig.clip != null && !(vec3(rig.clip.min) && vec3(rig.clip.max) && rig.clip.min.every((v, i) => v < rig.clip.max[i]))) p.push('rig.json: clip min and max [x, y, z], min below max');
  return p;
}

// What the page needs to know before it loads the files. The folder path stays on the box.
export function viewerPackInfo(dir) {
  if (!dir) return null;
  let rig = null, problems = [];
  try { rig = JSON.parse(fs.readFileSync(path.join(dir, 'rig.json'), 'utf8')); problems = rigProblems(rig); }
  catch (e) { problems = [`rig.json: ${e.message}`]; }
  const stations = asList(rig?.station) || [];
  const showNames = asList(rig?.showName) || [];
  return {
    name: rig?.name || path.basename(dir),
    model: fs.existsSync(path.join(dir, 'model.glb')),
    fixtures: rig?.fixtures ? Object.keys(rig.fixtures).length : 0,
    problems,
    ...(stations.length ? { station: stations.length === 1 ? stations[0] : stations } : {}),
    ...(showNames.length ? { showName: showNames.length === 1 ? showNames[0] : showNames } : {}),
  };
}
