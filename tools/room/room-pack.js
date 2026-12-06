#!/usr/bin/env node
// Viewer pack from a room spec or a site survey export, with fixtures from the spec, the survey or a QLX show.
//
//   node tools/room/room-pack.js <room.json | survey.json> --out=<dir> [options]
//
//   --show=<show.qlx.json>   also place this show's fixtures (patch import or hand-made show) from their map
//                            positions; fixtures the room spec places itself keep the spec's placement
//   --model=<file.glb>       use this model instead of the generated boxes; rig.json is the same either way
//   --model-units=ft|m|cm|mm|in   the model's units (default: the pack's)
//   --model-rotate=<deg>     turn the model about y (after scaling)
//   --model-offset=x,y,z     move the model, in pack units (after turning)
//   --check                  check the room spec only; write nothing
//
// Writes <out>/rig.json, <out>/model.glb (boxes or the supplied model) and <out>/boxes.json (the generated boxes).
// Exit: 0 written, 1 problems in the spec or the pack, 2 usage.
// The pack stays local: a site's room spec, show and model do not go in the QLX repo.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { roomSpec, roomProblems, buildRoom, fixturesFromShow, boxesToGlb, transformGlb, unitScale, ROOM_MATS } from './room.js';
import { rigProblems } from '../../src/look/viewer-pack.js';

export function roomPack(doc, { show = null, model = null, modelUnits = null, modelRotate = 0, modelOffset = [0, 0, 0] } = {}) {
  const spec = roomSpec(doc);
  const problems = roomProblems(doc);
  if (problems.length) return { problems };
  const fromShow = show ? fixturesFromShow(show, spec) : { fixtures: [], skipped: [] };
  const { rig, boxes, notes, problems: bp } = buildRoom(spec, { extraFixtures: fromShow.fixtures });
  if (!rig) return { problems: bp };
  if (fromShow.skipped.length) notes.push(`${fromShow.skipped.length} show fixtures with no map position or space: not placed (${fromShow.skipped.slice(0, 12).join(', ')}${fromShow.skipped.length > 12 ? ', ...' : ''})`);
  let glb = boxesToGlb(boxes), bounds = null;
  if (model) {
    const t = transformGlb(model, { scale: modelUnits ? unitScale(modelUnits, rig.units) : 1, rotateY: modelRotate, offset: modelOffset });
    glb = t.glb; bounds = t.bounds;
  }
  return { rig, boxes, glb, bounds, notes, problems: rigProblems(rig) };
}

function main(argv) {
  const a = Object.fromEntries(argv.filter(s => s.startsWith('--')).map(s => { const m = s.match(/^--([^=]+)(?:=(.*))?$/); return [m[1], m[2] ?? true]; }));
  const file = argv.find(s => !s.startsWith('--'));
  if (!file || (!a.out && !a.check)) {
    console.error('usage: node tools/room/room-pack.js <room.json | survey.json> --out=<dir> [--show=<show.qlx.json>] [--model=<file.glb> --model-units=m --model-rotate=deg --model-offset=x,y,z] [--check]');
    process.exit(2);
  }
  const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
  const doc = read(file);
  if (a.check) {
    const p = roomProblems(doc);
    console.log(p.length ? p.join('\n') : 'room: ok');
    process.exit(p.length ? 1 : 0);
  }
  const offset = a['model-offset'] && a['model-offset'] !== true ? a['model-offset'].split(',').map(Number) : [0, 0, 0];
  if (offset.length !== 3 || !offset.every(Number.isFinite)) { console.error('--model-offset=x,y,z'); process.exit(2); }
  const r = roomPack(doc, {
    show: a.show && a.show !== true ? read(a.show) : null,
    model: a.model && a.model !== true ? fs.readFileSync(a.model) : null,
    modelUnits: a['model-units'] && a['model-units'] !== true ? a['model-units'] : null,
    modelRotate: Number(a['model-rotate']) || 0, modelOffset: offset,
  });
  if (!r.rig) { console.error(r.problems.join('\n')); process.exit(1); }
  const out = path.resolve(a.out);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'rig.json'), JSON.stringify(r.rig, null, 1));
  fs.writeFileSync(path.join(out, 'model.glb'), r.glb);
  fs.writeFileSync(path.join(out, 'boxes.json'), JSON.stringify({ mats: ROOM_MATS, boxes: r.boxes }));
  const sp = Object.entries(r.rig.spaces).map(([id, s]) => `${id} ${s.width}x${s.depth} ${r.rig.units}, ${s.positions.length} positions`).join('; ');
  console.log(`${out}\n  rig.json   ${Object.keys(r.rig.fixtures).length} fixtures (${sp})\n  model.glb  ${a.model && a.model !== true ? `${path.basename(a.model)}${r.bounds ? `, bounds ${r.bounds.min.join(',')} to ${r.bounds.max.join(',')} ${r.rig.units}` : ''}` : `${r.boxes.length} boxes`}`);
  for (const n of r.notes) console.log(`  NOTE ${n}`);
  for (const p of r.problems) console.log(`  PROBLEM ${p}`);
  process.exit(r.problems.length ? 1 : 0);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
