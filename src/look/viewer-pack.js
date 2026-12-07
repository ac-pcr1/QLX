// Viewer pack: the 3D studio the VIEWER page draws the rig in. A folder holding two files:
//   model.glb   the room (optional; without it the viewer draws a floor and the rig only)
//   rig.json    where each fixture hangs and what it points at, keyed by QLX fixture id
//
// rig.json:
//   { "qlxViewerPack": 1, "name": "Studio 1", "units": "ft" | "m",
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
// <show>.viewer beside the show file (where IMPORT and the room editor write one), <--data>/viewer, or ~/QLX/viewer,
// the first that exists. tools/kgo3d-viewer-pack.js makes one from a kgo3D checkout.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const VIEWER_PACK_FILES = { 'model.glb': 'model/gltf-binary', 'rig.json': 'application/json; charset=utf-8' };

export function viewerPackDir(opts = {}) {
  const tries = [opts.viewerPack, opts.showPack, opts.data && path.join(opts.data, 'viewer'), opts.viewerPack === undefined && !opts.data ? path.join(os.homedir(), 'QLX', 'viewer') : null];
  for (const d of tries) if (d && typeof d === 'string' && fs.existsSync(path.join(d, 'rig.json'))) return path.resolve(d);
  return null;
}

const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n));

// Problems with a rig.json document ([] = fine).
export function rigProblems(rig) {
  const p = [];
  if (!rig || typeof rig !== 'object') return ['rig.json: not an object'];
  if (rig.qlxViewerPack !== 1) p.push('rig.json: qlxViewerPack must be 1');
  if (rig.units != null && !['ft', 'm'].includes(rig.units)) p.push('rig.json: units ft or m');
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
  return { name: rig?.name || path.basename(dir), model: fs.existsSync(path.join(dir, 'model.glb')), fixtures: rig?.fixtures ? Object.keys(rig.fixtures).length : 0, problems };
}
