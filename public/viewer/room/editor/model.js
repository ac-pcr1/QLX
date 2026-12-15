// Room editor: edits on a room spec (tools/room/room.js), with no DOM, so the plan view and the tests share them.
// Every edit works in one space's own coordinates (origin at the floor centre, -z upstage) and leaves a plain
// qlxRoom 1 document, the same one a typed spec or tools/room/room-pack.js reads.
import { roomSpec, buildRoom, boxesToGlb, POSITION_TYPES, SET_TYPES } from '../room.js';
import { readEos, roomFromEos, sheetUnderlay, sheetSymbols, symbolPairs, fitSheet } from '../eos.js';

const N = v => (v === '' || v == null ? null : Number.isFinite(+v) ? +v : null);
const r2 = v => Math.round(v * 100) / 100;
export const unitOf = spec => (spec.units === 'm' ? 0.3048 : 1);
export const LINE_TYPES = ['pipe', 'truss', 'catwalk'];
export const POINT_TYPES = ['boom', 'stand'];
export const ID_PREFIX = { pipe: 'P', truss: 'T', catwalk: 'C', boom: 'B', stand: 'S', grid: 'G', floor: 'F' };
// Set piece sizes when placed: [w, d, h, y], feet.
export const SET_SIZE = { box: [4, 4, 3, 0], desk: [8, 3, 3, 0], riser: [8, 8, 1, 0], flat: [8, 0.5, 8, 0], wall: [12, 0.5, 10, 0],
  screen: [10, 0.4, 6, 2], column: [1.5, 1.5, null, 0], green: [12, 0.3, 12, 0] };

export function blankSpec() {
  return { qlxRoom: 1, name: 'Room', units: 'ft', spaces: [blankSpace('space-1', 'Space 1')], fixtures: [] };
}
function blankSpace(id, name) { return { id, name, width: 40, depth: 30, gridHeight: 14, positions: [], areas: [], set: [] }; }

// Any room spec or survey export as an editable qlxRoom 1 document (survey pipes become positions).
export function normalize(doc) {
  const s = roomSpec(doc);
  if (!s) throw new Error('not a qlxRoom 1 or qlxSurvey 1 document');
  const spec = JSON.parse(JSON.stringify(s));
  delete spec.fromSurvey;
  spec.qlxRoom = 1; spec.units = spec.units === 'm' ? 'm' : 'ft'; spec.fixtures ||= [];
  for (const sp of spec.spaces || []) { sp.positions ||= []; sp.areas ||= []; sp.set ||= []; sp.id = String(sp.id); }
  for (const f of spec.fixtures) { f.id = String(f.id); for (const k of Object.keys(f)) if (f[k] == null || f[k] === '') delete f[k]; }
  return spec;
}

export const spaceOf = (spec, id) => spec.spaces.find(s => s.id === id) || null;
export function uniqueId(prefix, taken) { const t = new Set(taken.map(String)); let n = 1; while (t.has(`${prefix}${n}`)) n++; return `${prefix}${n}`; }
const half = (sp, ax) => (ax === 'x' ? N(sp.width) : N(sp.depth)) / 2;

// Plan shape of a position: line (a, b, axis), point, rect (grid) or null (floor).
export function shapeOf(sp, q, u = 1) {
  const t = q.type || 'pipe', ax = q.axis || 'x';
  if (POINT_TYPES.includes(t) || (t === 'pipe' && ax === 'y')) return { kind: 'point', p: [N(q.x) ?? 0, N(q.z) ?? 0] };
  if (LINE_TYPES.includes(t)) {
    const lo = N(q.from) ?? -half(sp, ax) + u, hi = N(q.to) ?? half(sp, ax) - u, at = N(q.at) ?? 0;
    return ax === 'x' ? { kind: 'line', axis: 'x', a: [lo, at], b: [hi, at] } : { kind: 'line', axis: 'z', a: [at, lo], b: [at, hi] };
  }
  if (t === 'grid') return { kind: 'rect', a: [N(q.from?.[0]) ?? -N(sp.width) / 2 + u, N(q.from?.[1]) ?? -N(sp.depth) / 2 + u], b: [N(q.to?.[0]) ?? N(sp.width) / 2 - u, N(q.to?.[1]) ?? N(sp.depth) / 2 - u] };
  return null;
}

// The position nearest a plan point within radius: lines and points first, then a grid the point is inside.
export function nearestPosition(sp, x, z, radius, u = 1) {
  let best = null;
  for (const q of sp.positions || []) {
    const s = shapeOf(sp, q, u); if (!s) continue;
    let d, along = null;
    if (s.kind === 'line') {
      const k = s.axis === 'x' ? 0 : 1, lo = Math.min(s.a[k], s.b[k]), hi = Math.max(s.a[k], s.b[k]);
      along = Math.min(hi, Math.max(lo, k === 0 ? x : z));
      d = Math.hypot((k === 0 ? along : s.a[0]) - x, (k === 0 ? s.a[1] : along) - z);
    } else if (s.kind === 'point') d = Math.hypot(s.p[0] - x, s.p[1] - z);
    else continue;
    if (d <= radius && (!best || d < best.d)) best = { q, d, along, kind: s.kind };
  }
  if (best) return best;
  for (const q of sp.positions || []) {
    const s = shapeOf(sp, q, u);
    if (s?.kind === 'rect' && x >= Math.min(s.a[0], s.b[0]) && x <= Math.max(s.a[0], s.b[0]) && z >= Math.min(s.a[1], s.b[1]) && z <= Math.max(s.a[1], s.b[1])) return { q, d: 0, kind: 'rect' };
  }
  return null;
}

// Selection refs: { t: 'space' } | { t: 'pos', id, end? } | { t: 'set', i, handle? } | { t: 'mark', id } | { t: 'fix', id } | { t: 'aim', id }
export function itemOf(spec, spaceId, ref) {
  const sp = spaceOf(spec, spaceId);
  if (!ref || !sp) return null;
  if (ref.t === 'space') return sp;
  if (ref.t === 'pos') return sp.positions.find(q => String(q.id) === String(ref.id)) || null;
  if (ref.t === 'set') return sp.set[ref.i] || null;
  if (ref.t === 'mark') return sp.areas.find(a => String(a.id) === String(ref.id)) || null;
  if (ref.t === 'fix' || ref.t === 'aim') return spec.fixtures.find(f => f.id === String(ref.id)) || null;
  return null;
}

// ---------------------------------------------------------------- add
export function addSpace(spec) {
  const id = uniqueId('space-', spec.spaces.map(s => s.id));
  spec.spaces.push(blankSpace(id, `Space ${id.slice(6)}`));
  return id;
}

export function addPosition(spec, spaceId, type, x, z, axis = 'x') {
  const sp = spaceOf(spec, spaceId), u = unitOf(spec);
  if (!POSITION_TYPES.includes(type)) throw new Error(`position type ${type}`);
  const id = uniqueId(ID_PREFIX[type], sp.positions.map(q => q.id));
  const q = { id, type };
  if (LINE_TYPES.includes(type)) {
    const hw = half(sp, axis), len = Math.min(20 * u, 2 * hw - 2 * u), c = axis === 'x' ? x : z;
    const lo = Math.max(-hw + u, Math.min(c - len / 2, hw - u - len));
    Object.assign(q, { axis, at: r2(axis === 'x' ? z : x), height: N(sp.gridHeight) ?? r2(14 * u), from: r2(lo), to: r2(lo + len) });
    if (type === 'catwalk') q.width = r2(3 * u);
  } else if (POINT_TYPES.includes(type)) Object.assign(q, { x: r2(x), z: r2(z), height: r2((type === 'stand' ? 10 : 12) * u) });
  else if (type === 'grid') Object.assign(q, { height: N(sp.gridHeight) ?? r2(14 * u), spacing: [r2(5 * u), r2(5 * u)] });
  sp.positions.push(q);
  return id;
}

export function addSet(spec, spaceId, type, x, z) {
  const sp = spaceOf(spec, spaceId), u = unitOf(spec);
  if (!SET_TYPES.includes(type)) throw new Error(`set type ${type}`);
  const [w, d, h, y] = SET_SIZE[type];
  const n = sp.set.filter(s => (s.type || 'box') === type).length + 1;
  const s = { name: `${type[0].toUpperCase()}${type.slice(1)} ${n}`, type, x: r2(x), z: r2(z), w: r2(w * u), d: r2(d * u) };
  if (h != null) s.h = r2(h * u);
  if (y) s.y = r2(y * u);
  sp.set.push(s);
  return sp.set.length - 1;
}

export function addMark(spec, spaceId, x, z) {
  const sp = spaceOf(spec, spaceId);
  const id = uniqueId('M', sp.areas.map(a => a.id));
  sp.areas.push({ id, name: id, x: r2(x), y: r2(5.2 * unitOf(spec)), z: r2(z) });
  return id;
}

export function addFixture(spec, spaceId, x, z, radius) {
  const nums = spec.fixtures.map(f => parseInt(f.id, 10)).filter(Number.isFinite);
  let n = nums.length ? Math.max(...nums) + 1 : 1;
  while (spec.fixtures.some(f => f.id === String(n))) n++;
  const f = { id: String(n), space: spaceId };
  spec.fixtures.push(f);
  dropFixture(spec, spaceId, f.id, x, z, radius);
  return f.id;
}

// ---------------------------------------------------------------- move
// Plan positions of the built rig, in each space's own coordinates: { id: { pos, target } }.
export function placed(spec) {
  let r;
  try { r = buildRoom(spec); } catch (e) { return { fixtures: {}, notes: [String(e.message || e)], problems: [] }; }
  if (!r.rig) return { fixtures: {}, notes: r.notes, problems: r.problems };
  const out = {};
  for (const [id, f] of Object.entries(r.rig.fixtures)) {
    const off = r.rig.spaces[f.space]?.offset || [0, 0];
    const loc = p => [r2(p[0] - off[0]), p[1], r2(p[2] - off[1])];
    out[id] = { pos: loc(f.pos), target: loc(f.target), kind: f.kind, space: f.space };
  }
  return { fixtures: out, notes: r.notes, problems: r.problems };
}

// Drag: the item as it was when the drag began (start), moved by (dx, dz). Handles set ends and sizes.
export function dragItem(spec, spaceId, ref, start, dx, dz, at) {
  const sp = spaceOf(spec, spaceId), it = itemOf(spec, spaceId, ref), u = unitOf(spec);
  if (!it || !start) return;
  if (ref.t === 'pos') {
    const t = it.type || 'pipe', ax = it.axis || 'x';
    if (LINE_TYPES.includes(t) && ax !== 'y') {
      const s = shapeOf(sp, start, u), k = ax === 'x' ? 0 : 1;
      if (ref.end) { it[ref.end] = r2(at[k]); return; }
      it.at = r2(N(start.at) + (ax === 'x' ? dz : dx));
      const d = ax === 'x' ? dx : dz;
      it.from = r2(s.a[k] + d); it.to = r2(s.b[k] + d);
    } else if (POINT_TYPES.includes(t) || (t === 'pipe' && ax === 'y')) { it.x = r2(N(start.x) + dx); it.z = r2(N(start.z) + dz); }
    else if (t === 'grid') {
      const s = shapeOf(sp, start, u);
      if (ref.end) { it[ref.end] = [r2(at[0]), r2(at[1])]; return; }
      it.from = [r2(s.a[0] + dx), r2(s.a[1] + dz)]; it.to = [r2(s.b[0] + dx), r2(s.b[1] + dz)];
    }
  } else if (ref.t === 'set') {
    if (ref.handle === 'size') {
      const a = (-(N(start.rot) || 0) * Math.PI) / 180, lx = at[0] - N(start.x), lz = at[1] - N(start.z);
      // Pointer in the piece's own frame (three.js turn about y): the corner sets half of w and d.
      const px = lx * Math.cos(a) + lz * Math.sin(a), pz = -lx * Math.sin(a) + lz * Math.cos(a);
      it.w = r2(Math.max(0.25 * u, 2 * Math.abs(px))); it.d = r2(Math.max(0.1 * u, 2 * Math.abs(pz)));
      return;
    }
    it.x = r2(N(start.x) + dx); it.z = r2(N(start.z) + dz);
  } else if (ref.t === 'mark') { it.x = r2(N(start.x) + dx); it.z = r2(N(start.z) + dz); }
}

// A fixture dropped at (x, z): onto the nearest position within radius, else free at that point.
export function dropFixture(spec, spaceId, id, x, z, radius, keepY = null) {
  const sp = spaceOf(spec, spaceId), f = spec.fixtures.find(g => g.id === String(id)), u = unitOf(spec);
  if (!sp || !f) return;
  const y = Array.isArray(f.pos) && N(f.pos[1]) != null ? N(f.pos[1]) : null;
  f.space = sp.id;
  delete f.at; delete f.position; delete f.pos;
  const n = nearestPosition(sp, x, z, radius, u);
  if (n?.kind === 'line') { f.position = String(n.q.id); f.at = r2(n.along); if (y != null) f.pos = [null, y, null]; }
  else if (n?.kind === 'point') { f.position = String(n.q.id); if (y != null) f.at = y; }
  else if (n?.kind === 'rect') { f.position = String(n.q.id); f.pos = [r2(x), y, r2(z)]; }
  else {
    const yy = y ?? (N(sp.gridHeight) != null ? null : keepY ?? r2(13 * u));
    f.pos = [r2(x), yy, r2(z)];
  }
}

// Aim dropped at (x, z): onto a mark within radius, else that floor point at talent height (or the old aim's height).
export function dropAim(spec, spaceId, id, x, z, radius) {
  const sp = spaceOf(spec, spaceId), f = spec.fixtures.find(g => g.id === String(id));
  if (!sp || !f) return;
  const m = (sp.areas || []).map(a => ({ a, d: Math.hypot(N(a.x) - x, N(a.z) - z) })).filter(o => o.d <= radius).sort((p, q) => p.d - q.d)[0];
  if (m) f.aim = { area: String(m.a.id) };
  else f.aim = [r2(x), Array.isArray(f.aim) && N(f.aim[1]) != null ? N(f.aim[1]) : r2(5.2 * unitOf(spec)), r2(z)];
}

// Change a position's type, keeping where it is: a line becomes a point at its middle, a point a line through it.
export function retype(spec, spaceId, id, type) {
  const sp = spaceOf(spec, spaceId), q = sp?.positions.find(p => String(p.id) === String(id)), u = unitOf(spec);
  if (!q || !POSITION_TYPES.includes(type) || (q.type || 'pipe') === type) return;
  const s = shapeOf(sp, q, u), mid = s?.kind === 'line' || s?.kind === 'rect' ? [(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2] : s?.kind === 'point' ? s.p : [0, 0];
  const keep = { id: q.id, ...(q.name ? { name: q.name } : {}) };
  const tmp = { ...spec, spaces: spec.spaces.map(x => (x === sp ? { ...sp, positions: [] } : x)) };
  addPosition(tmp, spaceId, type, mid[0], mid[1], LINE_TYPES.includes(type) ? (q.axis === 'z' ? 'z' : 'x') : 'x');
  const fresh = spaceOf(tmp, spaceId).positions[0];
  if (LINE_TYPES.includes(type) && s?.kind === 'line') Object.assign(fresh, { from: q.from, to: q.to, at: q.at, axis: q.axis || 'x' });
  for (const k of Object.keys(q)) delete q[k];
  Object.assign(q, keep, fresh, { id: keep.id });
  if (q.from === undefined) delete q.from;
  if (q.to === undefined) delete q.to;
  if (q.at === undefined) delete q.at;
  // Fixtures on it take the new type's default placement.
  for (const f of spec.fixtures) if (f.space === sp.id && String(f.position) === String(id)) { delete f.at; delete f.pos; }
}

// ---------------------------------------------------------------- remove, rename
export function removeItem(spec, spaceId, ref) {
  const sp = spaceOf(spec, spaceId);
  if (!sp || !ref) return;
  if (ref.t === 'pos') {
    // Fixtures on it keep where they were.
    const at = placed(spec).fixtures;
    for (const f of spec.fixtures) if (f.space === sp.id && String(f.position) === String(ref.id)) {
      const p = at[f.id]?.pos; delete f.position; delete f.at; if (p) f.pos = p;
    }
    sp.positions = sp.positions.filter(q => String(q.id) !== String(ref.id));
  } else if (ref.t === 'set') sp.set.splice(ref.i, 1);
  else if (ref.t === 'mark') {
    const a = sp.areas.find(x => String(x.id) === String(ref.id));
    for (const f of spec.fixtures) if (f.space === sp.id && f.aim?.area != null && String(f.aim.area) === String(ref.id) && a) f.aim = [N(a.x), N(a.y) ?? r2(5.2 * unitOf(spec)), N(a.z)];
    sp.areas = sp.areas.filter(x => String(x.id) !== String(ref.id));
  } else if (ref.t === 'fix' || ref.t === 'aim') spec.fixtures = spec.fixtures.filter(f => f.id !== String(ref.id));
  else if (ref.t === 'space' && spec.spaces.length > 1) {
    spec.spaces = spec.spaces.filter(s => s !== sp);
    spec.fixtures = spec.fixtures.filter(f => f.space !== sp.id);
  }
}

// Set one field; ids carry over to what refers to them. value '' or null clears the field (the default applies).
// Returns an error string, or null.
export function setField(spec, spaceId, ref, key, value) {
  const sp = spaceOf(spec, spaceId), it = itemOf(spec, spaceId, ref);
  if (!it) return 'nothing selected';
  if (key === 'id') {
    const v = String(value ?? '').trim();
    if (!v) return 'id required';
    if (ref.t === 'space') {
      if (spec.spaces.some(s => s !== it && s.id === v)) return `space ${v} exists`;
      for (const f of spec.fixtures) if (f.space === it.id) f.space = v;
      it.id = v; return null;
    }
    if (ref.t === 'pos') {
      if (sp.positions.some(q => q !== it && String(q.id) === v)) return `position ${v} exists`;
      for (const f of spec.fixtures) if (f.space === sp.id && String(f.position) === String(it.id)) f.position = v;
      it.id = v; return null;
    }
    if (ref.t === 'mark') {
      if (sp.areas.some(a => a !== it && String(a.id) === v)) return `mark ${v} exists`;
      for (const f of spec.fixtures) if (f.space === sp.id && f.aim?.area != null && String(f.aim.area) === String(it.id)) f.aim = { area: v };
      it.id = v; return null;
    }
    if (ref.t === 'fix') {
      if (spec.fixtures.some(f => f !== it && f.id === v)) return `fixture ${v} exists`;
      it.id = v; return null;
    }
  }
  if (value === '' || value == null) delete it[key];
  else it[key] = value;
  return null;
}

// ---------------------------------------------------------------- pack
// The spec as files: room spec text, rig.json text and model.glb bytes, or problems.
export function packFiles(spec) {
  const r = buildRoom(spec);
  if (!r.rig) return { problems: r.problems, notes: r.notes };
  return { room: JSON.stringify(spec, null, 1), rig: JSON.stringify(r.rig, null, 1), glb: boxesToGlb(r.boxes), notes: r.notes, problems: [] };
}

// ---------------------------------------------------------------- underlay
// A reference drawing under one space's plan: an Eos magic sheet or any SVG. Kept on the space as `underlay`
// { name, sheet, svg, viewBox [x, y, w, h], symbols [[chan, x, y]], scale, rot, x, z, opacity, hide }:
// plan = turn(rot) * scale * drawing + [x, z]. Editor only; the builder ignores it.

// The magic sheets in an Eos ASCII export: [{ number, label, items, symbols }] and the show, for underlayFromEos.
// best: the sheet with the most channel symbols.
export function eosSheets(text) {
  const eos = readEos(text);
  const sheets = eos.sheets.map(s => ({ number: String(s.number), label: s.label || '', items: s.items.length, symbols: sheetSymbols(s).length }));
  const best = [...sheets].sort((a, b) => b.symbols - a.symbols)[0]?.number ?? null;
  return { eos, sheets, best };
}

// Put a drawing under the space. Without a fit it spans the space's width, centred.
export function setUnderlay(spec, spaceId, ul) {
  const sp = spaceOf(spec, spaceId); if (!sp || !ul) return null;
  const [vx, vy, vw, vh] = ul.viewBox || [0, 0, 100, 100];
  if (N(ul.scale) == null) {
    const k = (N(sp.width) || 40) / (vw || 1);
    Object.assign(ul, { scale: k, rot: 0, x: r2(-(vx + vw / 2) * k), z: r2(-(vy + vh / 2) * k) });
  }
  sp.underlay = { opacity: 0.45, ...ul };
  return sp.underlay;
}
// A new room from an Eos export: Augment3d positions and focus, the busiest magic sheet as the underlay.
export function roomFromEosText(text, opts = {}) {
  const { eos, sheets, best } = eosSheets(text);
  if (!Object.keys(eos.channels).length) throw new Error('no patched channels in this file');
  const r = roomFromEos(eos, { name: eos.title || 'Eos show', spaceId: 'space-1', sheet: best, ...opts });
  return { spec: normalize(r.spec), notes: r.notes, eos, sheets };
}
export function underlayFromEos(spec, spaceId, eos, number) { return setUnderlay(spec, spaceId, sheetUnderlay(eos, number)); }

// Underlay from an SVG file: its viewBox (or width and height) gives the extent. A magic sheet exported by
// eos-import.js --svg and cleaned up in a drawing program keeps its channel symbols (data-chan), so FIT still works;
// loaded over the same sheet (same extent) it keeps the current fit.
export function underlayFromSvg(spec, spaceId, name, text) {
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (!tag) return null;
  const attr = (t, k) => new RegExp(`\\s${k}\\s*=\\s*["']([^"']*)["']`, 'i').exec(t)?.[1];
  let vb = (attr(tag, 'viewBox') || '').trim().split(/[\s,]+/).map(Number);
  if (vb.length !== 4 || !vb.every(Number.isFinite)) vb = [0, 0, parseFloat(attr(tag, 'width')) || 100, parseFloat(attr(tag, 'height')) || 100];
  const symbols = [];
  for (const m of text.matchAll(/<g\b[^>]*\sdata-chan\s*=\s*["']([^"']+)["'][^>]*>\s*<rect\b([^>]*)>/gi)) {
    const r = ` ${m[2]}`, [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => parseFloat(attr(r, k)));
    // A symbol turns about its own centre (rotate(a cx cy)), so the centre stands either way.
    if ([x, y, w, h].every(Number.isFinite)) symbols.push([m[1], r2(x + w / 2), r2(y + h / 2)]);
  }
  const old = spaceOf(spec, spaceId)?.underlay;
  const same = old && Array.isArray(old.viewBox) && old.viewBox.length === 4 && old.viewBox.every((v, i) => Math.abs(v - vb[i]) < 0.5);
  const keep = same ? { scale: old.scale, rot: old.rot, x: old.x, z: old.z, opacity: old.opacity } : {};
  return setUnderlay(spec, spaceId, { name, svg: text, viewBox: vb, symbols: symbols.length ? symbols : same ? old.symbols || [] : [], ...keep });
}

// Line the underlay up with the rig: channel symbols on the sheet onto the fixtures placed in this space.
// placedFixtures: placed(spec).fixtures. Returns the fit, or a message.
export function fitUnderlay(spec, spaceId, placedFixtures) {
  const sp = spaceOf(spec, spaceId), ul = sp?.underlay;
  if (!ul) return 'no underlay';
  if (!ul.symbols?.length) return 'no channel symbols on this drawing';
  const plan = {};
  for (const [id, f] of Object.entries(placedFixtures || {})) if (f.space === spaceId) plan[id] = [f.pos[0], f.pos[2]];
  const fit = fitSheet(symbolPairs(ul.symbols.map(([chan, x, y]) => ({ chan: String(chan), x, y })), plan));
  if (!fit) return 'fewer than two placed fixtures on the sheet';
  Object.assign(ul, { scale: fit.scale, rot: r2(fit.rot), x: r2(fit.x), z: r2(fit.z) });
  return fit;
}
export function clearUnderlay(spec, spaceId) { const sp = spaceOf(spec, spaceId); if (sp) delete sp.underlay; }

// ---------------------------------------------------------------- side view (heights)
// A vertical position (pipe on axis y, boom, stand) seen from the side: its span and the fixtures on it at their
// heights (at). Fixtures with no at hang at the top, as the builder places them. null for any other position.
export function elevationOf(spec, spaceId, posId) {
  const s = spaceOf(spec, spaceId), q = s?.positions.find(p => String(p.id) === String(posId)), u = unitOf(spec);
  if (!q) return null;
  const t = q.type || 'pipe', vertical = POINT_TYPES.includes(t) || (t === 'pipe' && q.axis === 'y');
  if (!vertical) return null;
  const v = POINT_TYPES.includes(t);
  const lo = v ? N(q.base) ?? 0 : N(q.from) ?? 0, hi = v ? N(q.height) ?? 10 * u : N(q.to) ?? N(q.height) ?? s.gridHeight ?? 12 * u;
  const fixtures = spec.fixtures.filter(f => f.space === s.id && String(f.position) === String(q.id))
    .map(f => ({ id: String(f.id), label: f.label || '', at: N(f.at) ?? hi, set: N(f.at) != null }));
  return { id: String(q.id), type: t, lo, hi, room: N(s.height) ?? Math.max(hi + 2 * u, 12 * u), fixtures };
}

// A fixture's height on its vertical position, snapped (0.5 ft, or 0.1 m) unless snap is false, kept on the span.
export function setHeight(spec, spaceId, fixId, y, { snap = true } = {}) {
  const f = spec.fixtures.find(x => String(x.id) === String(fixId) && x.space === spaceId);
  const e = f && elevationOf(spec, spaceId, f.position);
  if (!e) return null;
  const step = spec.units === 'm' ? 0.1 : 0.5;
  let at = snap ? Math.round(y / step) * step : y;
  at = Math.round(Math.min(e.hi, Math.max(e.lo, at)) * 100) / 100;
  f.at = at;
  return at;
}
