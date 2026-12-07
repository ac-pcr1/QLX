// The viewer's room: a pack (rig.json + model.glb) built from a room spec (room.json) by the room builder in
// tools/room. Part of the studio viewer add-on: when tools/room is not installed (a build without the viewer), none
// of this runs and the look server works as before.
//
//   roomTools(root)                          -> { roomFromAsc, packFromRoom } or null (room builder not installed)
//   writePack(dir, { room, rig, glb })       writes room.json, rig.json, model.glb; the files it replaces go to dir/.prev/
//   readRoom(dir)                            -> the room spec in dir/room.json, or null
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeJsonAtomic } from './showfile.js';

const FILES = ['room.json', 'rig.json', 'model.glb'];

export async function roomTools(root) {
  const dir = path.join(root, 'tools', 'room');
  if (!['room.js', 'eos.js', 'room-pack.js'].every(f => fs.existsSync(path.join(dir, f)))) return null;
  const load = f => import(pathToFileURL(path.join(dir, f)).href);
  const [E, P] = await Promise.all([load('eos.js'), load('room-pack.js')]);
  return {
    // A room from an Eos ASCII export: positions from Augment3d, the busiest magic sheet under the plan.
    roomFromAsc(text, { spaceId = 'space', name = null } = {}) {
      const eos = E.readEos(text);
      const r = E.roomFromEos(eos, { spaceId, name });
      const placed = (r.spec?.fixtures || []).length;
      return { spec: placed ? r.spec : null, placed, notes: r.notes || [] };
    },
    // A pack from a room spec; show fixtures with plan positions are placed too.
    packFromRoom(spec, show = null) {
      const r = P.roomPack(spec, { show });
      if (r.problems?.length) return { problems: r.problems };
      return { rig: r.rig, glb: Buffer.from(r.glb), notes: r.notes || [], problems: [] };
    },
  };
}

export function readRoom(dir) {
  if (!dir) return null;
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'room.json'), 'utf8')); } catch { return null; }
}

export function writePack(dir, { room, rig, glb }) {
  fs.mkdirSync(dir, { recursive: true });
  const prev = path.join(dir, '.prev');
  const old = FILES.filter(f => fs.existsSync(path.join(dir, f)));
  if (old.length) {
    fs.rmSync(prev, { recursive: true, force: true });
    fs.mkdirSync(prev, { recursive: true });
    for (const f of old) fs.copyFileSync(path.join(dir, f), path.join(prev, f));
  }
  writeJsonAtomic(path.join(dir, 'room.json'), room);
  writeJsonAtomic(path.join(dir, 'rig.json'), rig);
  const tmp = path.join(dir, `model.glb.${process.pid}.tmp`);
  fs.writeFileSync(tmp, glb);
  fs.renameSync(tmp, path.join(dir, 'model.glb'));
}
