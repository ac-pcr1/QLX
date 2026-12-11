#!/usr/bin/env node
// Makes a QLX viewer pack (src/look/viewer-pack.js) from a KGO 3D checkout: the studios model and the Studio 1 rig
// (fixture positions and aims from the Eos plot), keyed by Eos channel, which is the QLX fixture id in a show
// imported from Eos (tools/eos-to-qlx.js).
//
//   node tools/kgo3d-viewer-pack.js --kgo3d=<KGO 3D checkout> --station=<id> [--out=%USERPROFILE%\QLX\viewer\<id>] [--cd80=stations/<id>/cd80-dimmers.json]
//
// Reads, in the KGO 3D checkout:
//   src/studios/kgo-studios-model.glb                       copied to <out>/model.glb
//   src/studios/kgo-studios-labels.json                     the Studio 1 label (plan origin of the rig)
//   src/900-front/kgo-900front-studio1-fixtures.json        113 fixtures: plan x, y (ft), trim, aim, type, label
//   src/900-front/kgo-900front-studio1-grid.json            circuit boxes, for the dimmers in the --cd80 schedule
// The placement is the KGO 3D studios viewer's own (src/studios/build/viewer_app.js): model x = plan x - CX,
// model z = -(plan y - CY), heads 1 ft under the 14.9 ft pipe (1.1 ft for soft panels), aimed 8 ft along the plot
// aim at 5.2 ft, or, where the plot has no aim, at the area its channel block serves (see areaTargets).
//
// The pack stays on this computer: it holds the station's building model, which does not go in the QLX repo.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PIPE = 14.9, TALENT = 5.2;
const KIND = t => (/^(Cineo_Quantum|Area_48|Miro|_1X1)/.test(t || '') ? 'panel' : /^(PL_1|Force_V)/.test(t || '') ? 'fresnel' : 'spot');
// The area a channel block serves (KGO 3D: 1xx anchor desk, 2xx/3xx weather, 5xx and up interview, 4-digit green
// screen, 4xx the nearest area). Here each area is where the block's plot-aimed fixtures point, so a fixture with no
// aim on the plot points there too.
const blockOf = ch => (ch.length === 4 ? 'gs' : ch[0] === '1' ? 'ad' : ch[0] === '2' || ch[0] === '3' ? 'wx' : ch[0] >= '5' ? 'int' : null);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
function areaTargets(rows) {
  const sum = {};
  for (const r of rows) { const b = blockOf(r.ch); if (!b || !r.aimed) continue; const s = sum[b] ||= [0, 0, 0, 0]; s[0] += r.target[0]; s[2] += r.target[2]; s[3]++; }
  return Object.fromEntries(Object.entries(sum).map(([b, s]) => [b, [s[0] / s[3], TALENT, s[2] / s[3]]]));
}
const r2 = n => Math.round(n * 100) / 100;

// Studio 1 dimmers (the --cd80 schedule, stations/<id>/cd80-dimmers.json: dimmer number = DMX address on the studio universe -> load
// circuit), each at its circuit's box on the grid drawing (src/900-front/kgo-900front-studio1-grid.json), keyed by
// address. STAGE places the dimmers that carry levels from this; circuits the drawing doesn't place are left out.
export function dimmersAt({ grid, cd80, CX, CY }) {
  const box = new Map((grid?.circuits || []).filter(c => c.pos !== 'unplaced' && Number.isFinite(c.x) && Number.isFinite(c.y)).map(c => [c.n, c]));
  const at = {};
  for (const d of cd80?.dimmers || []) {
    const c = box.get(d.circuit);
    if (c) at[d.dimmer] = { pos: [c.x - CX, PIPE - 1.0, -(c.y - CY)].map(r2), circuit: d.circuit, ...(c.pipe ? { pipe: c.pipe } : c.wall ? { wall: c.wall } : {}) };
  }
  return at;
}

export function rigFromKgo3d({ labels, fixtures, grid = null, cd80 = null }) {
  const L1 = (labels.labels || []).find(l => l.name === 'Studio 1');
  if (!L1) throw new Error('kgo-studios-labels.json has no "Studio 1" label');
  const CX = L1.x - L1.px, CY = L1.y + L1.pz;
  const rows = [], skipped = [];
  for (const f of fixtures.fixtures || []) {
    if (f.x == null || f.y == null) { skipped.push(f.n); continue; }
    const ch = String(f.n), kind = KIND(f.type);
    const p = [f.x - CX, 0, -(f.y - CY)];
    const pos = [p[0], PIPE - (kind === 'panel' ? 1.1 : 1.0), p[2]];
    const aimed = f.aim != null;
    const target = aimed ? [p[0] + 8 * Math.cos(f.aim * Math.PI / 180), TALENT, p[2] - 8 * Math.sin(f.aim * Math.PI / 180)] : null;
    rows.push({ f, ch, kind, p, pos, aimed, target });
  }
  const areas = areaTargets(rows), list = Object.values(areas);
  const out = {};
  for (const r of rows) {
    let t = r.target;
    if (!t) t = areas[blockOf(r.ch)] || (list.length ? list.reduce((best, a) => (dist(r.p, a) < dist(r.p, best) ? a : best)) : [r.p[0], TALENT, r.p[2] + 4]);
    out[r.ch] = { pos: r.pos.map(r2), target: t.map(r2), kind: r.kind, ...(r.f.type ? { type: r.f.type } : {}), ...(r.f.label ? { label: r.f.label } : {}) };
  }
  // The model is the whole building: keep the first floor's studio parts and the set, and cut it to the rig's
  // footprint (12 ft round the fixtures, floor to just over the steel) so the roof and the other rooms drop away.
  const P = Object.values(out).map(f => f.pos);
  const clip = P.length ? { min: [Math.min(...P.map(q => q[0])) - 12, -2, Math.min(...P.map(q => q[2])) - 12].map(r2), max: [Math.max(...P.map(q => q[0])) + 12, Math.max(...P.map(q => q[1])) + 12, Math.max(...P.map(q => q[2])) + 12].map(r2) } : null;
  return { rig: { qlxViewerPack: 1, name: 'KGO Studio 1', units: 'ft',
    show: ['Studio1_', 'SET_', 'F1_slab', 'F1_studio_walls', 'F1_walls', 'F1_glazing', 'F1_door', 'Columns'],
    hide: ['SET_fixtures', 'SET_greenscreen', 'SET_proposal_talent_prep', 'SET_proposal_prep_shelf', 'SET_proposal_prep_table', 'SET_proposal_prep_mirror', 'SET_proposal_prep_bulbs', 'SET_proposal_prep_chairs'],
    // HUD toggles, and what X-RAY makes see-through (walls and scenery; the floor and desks stay solid so the light on them shows).
    layers: { WALLS: ['F1_walls', 'F1_studio_walls', 'F1_glazing', 'F1_door', 'Columns'], GRID: ['Studio1_'] },
    xray: ['F1_walls', 'F1_studio_walls', 'F1_glazing', 'F1_door', 'Columns', 'Studio1_', 'SET_walls', 'SET_header', 'SET_columns', 'SET_curve', 'SET_wx_wall',
      'SET_led', 'SET_louvre', 'SET_portrait', 'SET_beach_wood', 'SET_monitors', 'SET_cameras', 'SET_jib_'],
    ...(clip ? { clip } : {}), fixtures: out,
    ...(grid && cd80 ? { dimmers: { universe: cd80.universe ?? 1, at: dimmersAt({ grid, cd80, CX, CY }) } } : {}) }, skipped };
}

function main(argv) {
  const a = Object.fromEntries(argv.map(s => { const m = s.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [s, true]; }));
  const station = typeof a.station === 'string' && a.station.trim() ? a.station.trim() : '';
  if (!a.kgo3d || a.kgo3d === true || !station) {
    console.error('usage: node tools/kgo3d-viewer-pack.js --kgo3d=<KGO 3D checkout> --station=<id> [--out=<dir>] [--cd80=<dimmer schedule>]');
    process.exit(2);
  }
  const k = path.resolve(a.kgo3d);
  const out = path.resolve(a.out && a.out !== true ? a.out : path.join(os.homedir(), 'QLX', 'viewer', station));
  const glb = [path.join(k, 'src/studios/kgo-studios-model.glb'), path.join(k, 'studios/kgo-studios-model.glb')].find(f => fs.existsSync(f));
  const read = f => JSON.parse(fs.readFileSync(path.join(k, f), 'utf8'));
  const gridFile = path.join(k, 'src/900-front/kgo-900front-studio1-grid.json');
  const cd80File = a.cd80 && a.cd80 !== true ? path.resolve(a.cd80) : null;
  if (cd80File && !fs.existsSync(cd80File)) { console.error(`no dimmer schedule at ${cd80File}`); process.exit(2); }
  const grid = fs.existsSync(gridFile) ? JSON.parse(fs.readFileSync(gridFile, 'utf8')) : null;
  const cd80 = cd80File ? JSON.parse(fs.readFileSync(cd80File, 'utf8')) : null;
  const { rig, skipped } = rigFromKgo3d({ labels: read('src/studios/kgo-studios-labels.json'), fixtures: read('src/900-front/kgo-900front-studio1-fixtures.json'), grid, cd80 });
  rig.station = station;
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'rig.json'), JSON.stringify(rig, null, 1));
  if (glb) fs.copyFileSync(glb, path.join(out, 'model.glb'));
  const dimmerNote = rig.dimmers ? `, ${Object.keys(rig.dimmers.at).length} dimmers at their circuit boxes (universe ${rig.dimmers.universe})` : `, no dimmers (${!cd80 ? 'pass --cd80=<dimmer schedule>' : 'no Studio 1 grid in the checkout'})`;
  console.log(`${out}\n  rig.json  ${Object.keys(rig.fixtures).length} fixtures${skipped.length ? `, ${skipped.length} without a position (${skipped.join(', ')})` : ''}${dimmerNote} · station ${station}\n  model.glb ${glb ? `${(fs.statSync(glb).size / 1e6).toFixed(1)} MB` : 'NOT FOUND (rig only)'}`);
  console.log(`Run the server with --station=${station} (pack under ~/QLX/viewer/${station} or --viewer-pack="${out}"), then open /viewer.`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
