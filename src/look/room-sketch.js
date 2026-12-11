// Label-driven room sketch: fixture position + orientation tags on the show file → a box viewer pack
// (tools/room/room.js buildRoom + boxesToGlb). When no fixture labels yield positions, callers keep the
// existing KGO3D studio GLB pack (tools/kgo3d-viewer-pack.js) as today.
import { buildRoom, boxesToGlb, kindOf } from '../../tools/room/room.js';

const TALENT = 5.2;
const DEFAULT_Y = 14.9 - 1.0;
const PAD = 8;
const MIN_SPAN = 20;
const num = v => typeof v === 'number' && Number.isFinite(v);
const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(num);
const r2 = n => Math.round(n * 100) / 100;

function rot(axis, deg) {
  const a = (deg || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  if (axis === 'x') return [[1, 0, 0], [0, c, -s], [0, s, c]];
  if (axis === 'y') return [[c, 0, s], [0, 1, 0], [-s, 0, c]];
  return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
}
function mul(A, B) {
  const out = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) out[i][j] = A[i][0] * B[0][j] + A[i][1] * B[1][j] + A[i][2] * B[2][j];
  return out;
}
function mv(M, v) { return [M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2], M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2], M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2]]; }
// Augment3d orientation → beam direction in Augment3d axes, then mapped to room axes (x across, y up, -z upstage).
function beamDirRoom(orient) {
  const [rx, ry, rz] = orient;
  const d = mv(mul(mul(rot('z', rz), rot('y', ry)), rot('x', rx)), [0, 0, -1]);
  return [d[0], d[2], -d[1]];
}

function aimFromOrient(pos, orient) {
  if (orient == null) return [pos[0] * 0.45, TALENT, pos[2] * 0.45];
  if (num(orient)) {
    const a = orient * Math.PI / 180;
    return [r2(pos[0] + 8 * Math.cos(a)), TALENT, r2(pos[2] - 8 * Math.sin(a))];
  }
  if (Array.isArray(orient) && orient.length === 1 && num(orient[0])) return aimFromOrient(pos, orient[0]);
  if (vec3(orient)) {
    // Three numbers: Augment3d degrees when all look like angles (|v| <= 360 and not a far point), else a target point.
    const asAngles = orient.every(v => Math.abs(v) <= 360);
    if (asAngles) {
      const dir = beamDirRoom(orient);
      const [px, py, pz] = pos, [dx, dy, dz] = dir;
      if (dy < -0.05 && py > TALENT) {
        const t = (TALENT - py) / dy;
        return [r2(px + dx * t), TALENT, r2(pz + dz * t)];
      }
      return [r2(px + dx * 20), r2(py + dy * 20), r2(pz + dz * 20)];
    }
    return orient.map(r2);
  }
  return [pos[0] * 0.45, TALENT, pos[2] * 0.45];
}

// Position + orientation tags from a fixture's labels block (and common aliases).
//   labels: { pos: [x,y,z], orient?: degrees | [rx,ry,rz] | aim point via aim: [x,y,z] }
export function fixtureLabelPlacement(f) {
  const L = f?.labels;
  if (!isObj(L)) return null;
  const rawPos = L.pos ?? L.position;
  if (!vec3(rawPos)) return null;
  const pos = rawPos.map(n => +n);
  const aimDirect = vec3(L.aim) ? L.aim.map(n => +n) : null;
  const orient = L.orient ?? L.orientation ?? (aimDirect ? null : L.aim);
  const aim = aimDirect || aimFromOrient(pos, orient);
  return { pos, orient: orient ?? null, aim };
}

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

export function normalizeFixtureLabels(raw) {
  if (!isObj(raw)) return null;
  const place = fixtureLabelPlacement({ labels: raw });
  if (!place) return null;
  const out = { pos: place.pos.map(r2) };
  if (place.orient != null) {
    if (num(place.orient)) out.orient = place.orient;
    else if (Array.isArray(place.orient)) out.orient = place.orient.map(n => (num(n) ? r2(n) : n)).filter(n => num(n) || n === 0);
  }
  if (vec3(raw.aim) && !num(raw.orient) && !Array.isArray(raw.orient) && raw.orientation == null) out.aim = raw.aim.map(r2);
  return out;
}

// Fixtures on a show document (raw or compiled) that carry parseable label positions.
export function fixturesWithLabelPositions(show) {
  const out = [];
  for (const [id, f] of Object.entries(show?.fixtures || {})) {
    if (String(id).startsWith('_') || !f) continue;
    const place = fixtureLabelPlacement(f);
    if (!place) continue;
    const space = f.space || Object.keys(show.spaces || {})[0] || 'space';
    const type = f.type || f.profile || '';
    const kind = f.kind || kindOf(type || f.label || '');
    out.push({ id: String(id), space: String(space), label: f.label || String(id), type, kind, pos: place.pos, aim: place.aim, orient: place.orient });
  }
  return out;
}

// Minimal qlxRoom from label-placed fixtures: one space per used space id, floor only, fixtures at coords.
export function roomSpecFromLabels(show, { name = null, units = 'ft' } = {}) {
  const placed = fixturesWithLabelPositions(show);
  if (!placed.length) return null;
  const bySpace = new Map();
  for (const f of placed) {
    const list = bySpace.get(f.space) || [];
    list.push(f);
    bySpace.set(f.space, list);
  }
  const spaces = [];
  for (const [sid, list] of bySpace) {
    const xs = list.map(f => f.pos[0]), zs = list.map(f => f.pos[2]), ys = list.map(f => f.pos[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
    const spanX = Math.max(MIN_SPAN, maxX - minX + 2 * PAD), spanZ = Math.max(MIN_SPAN, maxZ - minZ + 2 * PAD);
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    const S = show.spaces?.[sid];
    const height = Math.max(16, ...ys, DEFAULT_Y) + 4;
    spaces.push({
      id: sid,
      name: S?.name || sid,
      width: r2(spanX),
      depth: r2(spanZ),
      height: r2(height),
      gridHeight: r2(Math.max(...ys, DEFAULT_Y) + 1),
      walls: false,
    });
    for (const f of list) {
      f._local = [r2(f.pos[0] - cx), r2(f.pos[1]), r2(f.pos[2] - cz)];
      f._aimLocal = [r2(f.aim[0] - cx), r2(f.aim[1]), r2(f.aim[2] - cz)];
    }
  }
  // Space-local coords; buildRoom lays spaces side by side and adds pack offsets.
  const fixtures = placed.map(f => ({
    id: f.id, space: f.space, pos: f._local, aim: f._aimLocal, kind: f.kind,
    ...(f.type ? { type: f.type } : {}), ...(f.label ? { label: f.label } : {}),
  }));
  return {
    qlxRoom: 1,
    name: name || show.name || 'Room sketch',
    units: units === 'm' ? 'm' : 'ft',
    sketch: true,
    spaces,
    fixtures,
  };
}

// Show → { rig, glb, boxes, notes, problems } or null when no label positions.
export function sketchPackFromShow(show, opts = {}) {
  const spec = roomSpecFromLabels(show, opts);
  if (!spec) return null;
  const { rig, boxes, problems, notes } = buildRoom(spec);
  if (!rig) return { rig: null, glb: null, boxes: [], problems, notes, mode: 'sketch', placed: 0 };
  const glb = boxesToGlb(boxes);
  return {
    rig: { ...rig, sketch: true, name: rig.name || spec.name },
    glb,
    boxes,
    notes,
    problems: problems || [],
    mode: 'sketch',
    placed: Object.keys(rig.fixtures || {}).length,
  };
}

// Persist a coordinate-only label override onto a show document (fixtures.<id>.labels).
export function setFixtureLabelOverride(doc, fixtureId, { pos, orient, aim } = {}) {
  if (!doc || typeof doc !== 'object') return { ok: false, message: 'NO SHOW' };
  const id = String(fixtureId ?? '');
  if (!id || !doc.fixtures?.[id]) return { ok: false, message: `NO FIXTURE ${id}` };
  if (!vec3(pos)) return { ok: false, message: 'POS [X, Y, Z] REQUIRED' };
  const labels = normalizeFixtureLabels({
    pos,
    ...(orient != null ? { orient } : {}),
    ...(aim != null ? { aim } : {}),
  });
  if (!labels) return { ok: false, message: 'BAD LABELS' };
  const next = structuredClone(doc);
  next.fixtures[id] = { ...next.fixtures[id], labels };
  return { ok: true, doc: next, labels, message: `LABEL ${id} @ ${labels.pos.join(', ')}` };
}
