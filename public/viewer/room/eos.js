// Eos ASCII show export (USITT ASCII with ETC $$ records) for the room builder: Augment3d fixture positions and
// magic sheets. Reads text only (no file or zlib access), so the room editor page uses it as well as Node.
//
//   readEos(text)            -> { title, channels, names, sheets }
//   sheetSvg(sheet, names)   -> SVG text of one magic sheet (reference drawing: shapes, symbols, buttons, text)
//   sheetSymbols(sheet)      -> channel symbols with their centres, in sheet units
//   roomFromEos(eos, opts)   -> qlxRoom 1 spec from the Augment3d positions and focus; opts.sheet adds a magic sheet
//                               as the editor underlay, fitted to the rig, and places the channels only it shows
//   fitSheet(pairs)          -> sheet-to-plan similarity fit, sheetUnderlay(eos, n, fit) -> underlay for the editor
//
// Augment3d: metres, x across, y depth (+ away from the house), z up. Orientation x/y/z degrees, applied x, then
// y, then z, to a beam pointing down. A room spec: x across, y up, -z upstage, so z = -y.
// Magic sheet units: x right, y down; Pos is the top-left of Rect; Rot turns about the centre, clockwise.
// Group members are placed relative to the group.

const M_TO_FT = 1 / 0.3048;
const r2 = v => Math.round(v * 100) / 100;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Record types whose "Text" line names them, keyed by the word a magic sheet target uses.
const NAMED = { $Group: 'group', $MacroDef: 'macro', $IntensPalette: 'ip', $ColorPalette: 'cp', $FocusPalette: 'fp', $BeamPalette: 'bp',
  Group: 'preset', $Effect: 'effect', $CueList: 'cuelist', $Curve: 'curve', $Partition: 'partition', $Personality: 'personality' };
const TARGET_KIND = { Manual: 'chan', Group: 'group', Macro: 'macro', IntensPalette: 'ip', ColorPalette: 'cp', FocusPalette: 'fp', BeamPalette: 'bp',
  Preset: 'preset', Effect: 'effect', User: 'user', Cue: 'cue', Sub: 'sub', Submaster: 'sub', Fader: 'fader' };
const KIND_ABBR = { chan: 'CH', group: 'GR', macro: 'MACRO', ip: 'IP', cp: 'CP', fp: 'FP', bp: 'BP', preset: 'PR', effect: 'FX', user: 'USER', cue: 'Q', sub: 'SUB', fader: 'FADER' };

// ---------------------------------------------------------------- read
export function readEos(text) {
  const lines = String(text).split(/\r?\n/);
  const out = { title: '', metric: null, channels: {}, names: {}, sheets: [] };
  let rec = null, sheet = null, item = null, field = null, stack = [];
  const newItem = type => ({ type, data: {}, verts: [], fields: [], children: [] });
  for (const raw of lines) {
    if (!raw.trim() || raw.trimStart().startsWith('!')) continue;
    const top = !/^\s/.test(raw), line = raw.trim();
    const words = line.split(/\s+/), key = words[0];
    if (top && !key.startsWith('$$')) {
      rec = { type: key, id: words[1] ?? '' };
      sheet = item = field = null; stack = [];
      if (key === '$Patch') out.channels[rec.id] = { id: rec.id, label: '', pos: null, orient: null, beam: null, type: '' };
      if (key === '$MagicSheet') { sheet = { number: rec.id, label: '', data: {}, items: [] }; out.sheets.push(sheet); }
      continue;
    }
    if (top && key === '$$Title') { out.title = line.slice(8).trim(); continue; }
    if (top && key === '$$Setting' && words[1] === 'MetricMode') { out.metric = Number(words[2]); continue; }
    if (!rec) continue;
    if (rec.type === '$Patch') {
      const ch = out.channels[rec.id];
      if (key === 'Text') ch.label = line.slice(5).trim();
      else if (key === '$$Pers') ch.type = words.slice(1).join(' ');
      else if (key === '$$Position') ch.pos = words.slice(1, 4).map(Number);
      else if (key === '$$Orientation') ch.orient = words.slice(1, 4).map(Number);
      else if (key === '$$Data' && words[1] === 'BeamAngle') ch.beam = Number(words[2]);
      continue;
    }
    if (NAMED[rec.type] && key === 'Text' && !(out.names[NAMED[rec.type]] || {})[rec.id]) {
      (out.names[NAMED[rec.type]] ||= {})[rec.id] = line.slice(5).trim();
      continue;
    }
    if (!sheet) continue;
    if (key === '$$HD' || key === '$$UText') continue;
    if (key === 'Text' && !item) { sheet.label = line.slice(5).trim(); continue; }
    if (key === '$$MSItem') { item = newItem(words[1] || ''); sheet.items.push(item); stack = []; field = null; continue; }
    if (key === '$$MSChildren') { if (item) stack.push(item); field = null; continue; }
    if (key === '$$MSChild') { const c = newItem(words[1] || ''); (stack.at(-1) || item)?.children.push(c); item = c; field = null; continue; }
    if (key === '$$MSEndChildren') { item = stack.pop() || item; field = null; continue; }
    if (key === '$$MSField') { field = { data: {} }; item?.fields.push(field); continue; }
    if (key !== '$$Data') continue;
    const k = words[1], args = line.slice(line.indexOf(k) + k.length).trim();
    const target = field || item || sheet;
    if (k === 'Vert' && target === item) item.verts.push(args.split(/\s+/).slice(0, 2).map(Number));
    else target.data[k] = args;
  }
  out.names.chanLabels = Object.fromEntries(Object.values(out.channels).filter(c => c.label).map(c => [c.id, c.label]));
  return out;
}

// ---------------------------------------------------------------- magic sheet geometry
const nums = s => String(s ?? '').split('!')[0].trim().split(/\s+/).map(Number);
function geom(it) {
  const [x, y] = nums(it.data.Pos), r = nums(it.data.Rect);
  const w = r[2], h = r[3];
  return { x: Number.isFinite(x) ? x : null, y: Number.isFinite(y) ? y : null, w: Number.isFinite(w) ? w : 0, h: Number.isFinite(h) ? h : 0, rot: nums(it.data.Rot)[0] || 0 };
}
function color(s, fallback = 'none') {
  const m = /#([0-9a-f]{8})/i.exec(s || '');
  if (!m) return { c: fallback, a: 1 };
  const a = parseInt(m[1].slice(0, 2), 16) / 255;
  return { c: `#${m[1].slice(2)}`, a: r2(a) };
}
// Pen "#argb width style", Brush "#argb style": style 0 draws nothing.
function pen(s) { const p = String(s || '').split(/\s+/); const { c, a } = color(s); return p.length > 2 && p[2] === '0' || !a ? null : { c, a, w: Number(p[1]) || 1 }; }
function brush(s) { const p = String(s || '').split(/\s+/); const { c, a } = color(s); return p[1] === '0' || !a ? null : { c, a }; }
export function targetOf(it) {
  const t = it.data.Target; if (!t) return null;
  const [c, , raw] = t.split('!')[0].trim().split(/\s+/), code = Number(c), word = (t.split('!')[1] || '').trim();
  // Cue targets: list and cue ("1 1001") or "list/cue" in the id ("6 6/1").
  const id = raw == null ? '' : /^-?[\d.]+$/.test(raw) ? String(Number(raw)) : raw;
  return { code, id, kind: TARGET_KIND[word] || (code === 20 ? 'chan' : word.toLowerCase() || String(code)) };
}

// Channel symbols: { chan, x, y } at the symbol's centre, group offsets applied.
export function sheetSymbols(sheet) {
  const out = [];
  const walk = (items, ox, oy) => {
    for (const it of items) {
      const g = geom(it); if (g.x == null) continue;
      const t = targetOf(it);
      if (it.type === 'Symbol' && t?.kind === 'chan') out.push({ chan: t.id, x: r2(ox + g.x + g.w / 2), y: r2(oy + g.y + g.h / 2), rot: g.rot });
      if (it.children.length) walk(it.children, ox + g.x, oy + g.y);
    }
  };
  walk(sheet.items, 0, 0);
  return out;
}

// Extent of the drawn items, in sheet units.
export function sheetBounds(sheet) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const walk = (items, ox, oy) => {
    for (const it of items) {
      const g = geom(it); if (g.x == null) continue;
      const cx = ox + g.x + g.w / 2, cy = oy + g.y + g.h / 2, a = (g.rot * Math.PI) / 180;
      const hw = (Math.abs(g.w * Math.cos(a)) + Math.abs(g.h * Math.sin(a))) / 2, hh = (Math.abs(g.w * Math.sin(a)) + Math.abs(g.h * Math.cos(a))) / 2;
      x0 = Math.min(x0, cx - hw); x1 = Math.max(x1, cx + hw); y0 = Math.min(y0, cy - hh); y1 = Math.max(y1, cy + hh);
      if (it.children.length) walk(it.children, ox + g.x, oy + g.y);
    }
  };
  walk(sheet.items, 0, 0);
  return Number.isFinite(x0) ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 100, h: 100 };
}

const BUTTONS = new Set(['Button', 'GroupButton', 'MacroButton', 'IPButton', 'CPButton', 'FPButton', 'BPButton', 'PresetButton', 'ChannelButton',
  'EffectButton', 'CueButton', 'SubButton', 'Tab']);

// What a target button shows: the record's name from the show, else its type and number.
function targetLabel(t, names) {
  if (!t) return '';
  const name = names?.[t.kind]?.[t.id] ?? (t.kind === 'chan' ? names?.chanLabels?.[t.id] : null);
  const abbr = `${KIND_ABBR[t.kind] || t.kind.toUpperCase()} ${t.id}`;
  return t.kind === 'chan' ? t.id : name || abbr;
}

// One magic sheet as an SVG drawing, in sheet units (viewBox = the drawn extent plus a margin).
export function sheetSvg(sheet, names = {}, { margin = 40, inner = false, background = true } = {}) {
  const parts = [];
  const fs = it => Math.max(8, nums(it.data.FontAttr)[0] || 20);
  const style = it => {
    const p = pen(it.data.Pen), b = brush(it.data.Brush);
    return `fill="${b ? b.c : 'none'}"${b && b.a < 1 ? ` fill-opacity="${b.a}"` : ''} stroke="${p ? p.c : 'none'}"${p ? ` stroke-width="${p.w}"` : ''}${p && p.a < 1 ? ` stroke-opacity="${p.a}"` : ''}`;
  };
  const textCol = it => color(it.data.TextPen || it.data.FontPen, '#ffffff').c;
  const label = (it, x, y, s, size) => (s === '' || s == null ? '' : `<text x="${r2(x)}" y="${r2(y)}" font-size="${size}" fill="${textCol(it)}" text-anchor="middle" dominant-baseline="central" font-family="sans-serif">${esc(s)}</text>`);
  const draw = (items, ox, oy) => {
    for (const it of items) {
      const g = geom(it);
      if (g.x == null) continue;
      const x = ox + g.x, y = oy + g.y, cx = x + g.w / 2, cy = y + g.h / 2, t = targetOf(it);
      const rot = g.rot ? ` transform="rotate(${g.rot} ${r2(cx)} ${r2(cy)})"` : '';
      const ty = it.type;
      if (ty === 'Group') { parts.push(`<g data-ms="group">`); draw(it.children, x, y); parts.push('</g>'); continue; }
      if (ty === 'Pipe') {
        const p = pen(it.data.Pen) || { c: '#8a929e', w: 3, a: 1 }, th = Math.max(g.h, 6);
        const b = brush(it.data.Brush);
        parts.push(`<rect x="${r2(x)}" y="${r2(cy - th / 2)}" width="${r2(g.w)}" height="${r2(th)}" fill="${b ? b.c : 'none'}" stroke="${p.c}" stroke-width="${p.w}"${rot}/>`);
        continue;
      }
      if (ty === 'Symbol') {
        const body = `<rect x="${r2(x)}" y="${r2(y)}" width="${r2(g.w)}" height="${r2(g.h)}" rx="${r2(g.w * 0.25)}" fill="#111" stroke="#4b4b4b" stroke-width="2"${rot}/>`
          + `<rect x="${r2(x + g.w * 0.1)}" y="${r2(y + g.h * 0.82)}" width="${r2(g.w * 0.8)}" height="${r2(g.h * 0.18)}" fill="#2d2d2d"${rot}/>`;
        parts.push(`<g data-ms="symbol"${t?.kind === 'chan' ? ` data-chan="${esc(t.id)}"` : ''}>${body}${label(it, cx, cy, targetLabel(t, names), Math.max(22, Math.min(g.w, g.h) * 0.3))}</g>`);
        continue;
      }
      if (ty === 'SemiEllipse') {
        parts.push(`<path d="M${r2(x)} ${r2(y + g.h)}A${r2(g.w / 2)} ${r2(g.h)} 0 0 1 ${r2(x + g.w)} ${r2(y + g.h)}Z" ${style(it)}${rot}/>`);
        continue;
      }
      if (it.verts.length > 2 && ['Polygon', 'Square', 'Line', 'Polyline'].includes(ty)) {
        const pts = it.verts.filter(v => v.every(Number.isFinite)).map(([vx, vy]) => `${r2(x + vx)},${r2(y + vy)}`).join(' ');
        parts.push(`<polygon points="${pts}" ${style(it)}${rot}/>`);
      } else if (ty === 'Line' && it.verts.length === 2) {
        const [[ax, ay], [bx, by]] = it.verts;
        parts.push(`<line x1="${r2(x + ax)}" y1="${r2(y + ay)}" x2="${r2(x + bx)}" y2="${r2(y + by)}" ${style(it)}${rot}/>`);
      } else if (ty === 'Ellipse' || ty === 'Circle') {
        parts.push(`<ellipse cx="${r2(cx)}" cy="${r2(cy)}" rx="${r2(g.w / 2)}" ry="${r2(g.h / 2)}" ${style(it)}${rot}/>`);
      } else if (ty !== 'Text' || brush(it.data.Brush)) {
        const rx = ty === 'RoundRect' || BUTTONS.has(ty) ? r2(Math.min(g.w, g.h) * 0.15) : 0;
        parts.push(`<rect x="${r2(x)}" y="${r2(y)}" width="${r2(g.w)}" height="${r2(g.h)}" rx="${rx}" ${style(it)}${rot}/>`);
      }
      // Text: the item's own Text, then its fields (Label / Target Name / Target Id), each placed by its
      // alignment flags (T top, B bottom, else centred). Items with no fields fall back to the target's name.
      const lines = [], fsz = d => Math.min(Math.max(8, nums(d.FontAttr)[0] || 20), Math.max(10, g.h * 0.6));
      const at = d => { const f = String(d.FontAttr || '').split('!')[1] || ''; return / T\b|^T\b/.test(f) ? 'T' : / B\b|^B\b|Bold HC B/.test(f) && !/VC/.test(f) ? 'B' : 'C'; };
      if (['Clock', 'Fader', 'CommandLine', 'Resource'].includes(ty)) lines.push([ty.toUpperCase(), it.data, 'C']);
      else if (it.data.Text != null && it.data.Text !== '') lines.push([it.data.Text, it.data, ty === 'Text' ? 'C' : at(it.data)]);
      for (const f of it.fields) {
        const m = (String(f.data.Mode || '').split('!')[1] || '').trim();
        if (m === 'Label' || m === 'Target Name') lines.push([t ? (t.kind === 'chan' ? names?.chanLabels?.[t.id] : names?.[t.kind]?.[t.id]) ?? (m === 'Target Name' ? targetLabel(t, names) : '') : '', f.data, at(f.data)]);
        else if (m === 'Target Id' && t && ty !== 'Symbol') lines.push([t.id, f.data, at(f.data)]);
      }
      if (!lines.length && ty !== 'Text' && t && t.kind !== 'chan' && (BUTTONS.has(ty) || (!it.children.length && g.w * g.h > 0 && !['RoundRect', 'SemiEllipse', 'Square'].includes(ty))))
        lines.push([targetLabel(t, names), it.data, 'C']);
      for (const [str, d, pos] of lines) {
        if (str === '' || str == null) continue;
        const size = fsz(d), ly = pos === 'T' ? y + size * 0.7 : pos === 'B' ? y + g.h - size * 0.6 : cy;
        parts.push(label(it, cx, ly, str, size));
      }
    }
  };
  draw(sheet.items, 0, 0);
  const b = sheetBounds(sheet), vb = [b.x - margin, b.y - margin, b.w + 2 * margin, b.h + 2 * margin].map(r2);
  if (inner) return { body: parts.join(''), viewBox: vb };
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.join(' ')}" width="${Math.round(vb[2] / 2)}" height="${Math.round(vb[3] / 2)}">`
    + (background ? `<rect x="${vb[0]}" y="${vb[1]}" width="${vb[2]}" height="${vb[3]}" fill="#0b0e12"/>` : '') + `${parts.join('')}</svg>`;
}

// Short description of each sheet, for picking the real ones out of scratch and older copies.
export function sheetList(eos) {
  return eos.sheets.map(s => {
    const counts = {}, kinds = {};
    const walk = items => { for (const it of items) { counts[it.type] = (counts[it.type] || 0) + 1; const t = targetOf(it); if (t) kinds[t.kind] = (kinds[t.kind] || 0) + 1; walk(it.children); } };
    walk(s.items);
    return { number: s.number, label: s.label, items: s.items.length, counts, targets: kinds, symbols: sheetSymbols(s).length };
  });
}

// ---------------------------------------------------------------- Augment3d
function rot(ax, deg) {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return { x: [[1, 0, 0], [0, c, -s], [0, s, c]], y: [[c, 0, s], [0, 1, 0], [-s, 0, c]], z: [[c, -s, 0], [s, c, 0], [0, 0, 1]] }[ax];
}
const mul = (A, B) => A.map((row, i) => [0, 1, 2].map(j => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));
const mv = (A, v) => A.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);

// Beam direction of an Augment3d orientation, in Augment3d axes.
export function beamDir([rx, ry, rz]) { return mv(mul(mul(rot('z', rz), rot('y', ry)), rot('x', rx)), [0, 0, -1]); }

// Augment3d fixtures in room axes and units: { id, label, type, pos [x, y, z], dir [x, y, z], beam }.
export function augmentFixtures(eos, units = 'ft') {
  const k = units === 'm' ? 1 : M_TO_FT, out = [], missing = [];
  for (const ch of Object.values(eos.channels)) {
    if (!ch.pos || ch.pos.some(v => !Number.isFinite(v))) { missing.push(ch.id); continue; }
    const [x, y, z] = ch.pos, d = ch.orient ? beamDir(ch.orient) : [0, 0, -1];
    out.push({ id: ch.id, label: ch.label, type: ch.type, pos: [x * k, z * k, -y * k], dir: [d[0], d[2], -d[1]], beam: ch.beam });
  }
  return { fixtures: out, missing };
}

// A room spec from the Augment3d positions. Fixtures that share a spot in plan become a vertical pipe; fixtures
// at one height on a line become a pipe along it; the rest keep their own position. Each fixture aims where its
// focus meets talent height; fixtures whose focus names (patch text) match and land close together share a mark.
export function roomFromEos(eos, { units = 'ft', name = null, spaceId = 'space', margin = null, tol = null, sheet = null } = {}) {
  const u = units === 'm' ? 0.3048 : 1, T = 5.2 * u, M = margin ?? 6 * u, TOL = tol ?? 0.25 * u;
  const { fixtures: fx, missing } = augmentFixtures(eos, units);
  const notes = [];
  // Aim points.
  for (const f of fx) {
    const [px, py, pz] = f.pos, [dx, dy, dz] = f.dir;
    if (dy < -0.05 && py > T) { const t = (T - py) / dy; f.aim = [px + dx * t, T, pz + dz * t]; }
    else f.aim = [px + dx * 20 * u, py + dy * 20 * u, pz + dz * 20 * u];
  }
  // Centre the room on the rig and its focus.
  const xs = fx.flatMap(f => [f.pos[0], f.aim[0]]), zs = fx.flatMap(f => [f.pos[2], f.aim[2]]);
  const cx = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0, cz = zs.length ? (Math.min(...zs) + Math.max(...zs)) / 2 : 0;
  const W = xs.length ? Math.max(...xs) - Math.min(...xs) + 2 * M : 40 * u, D = zs.length ? Math.max(...zs) - Math.min(...zs) + 2 * M : 30 * u;
  const H = Math.max(...fx.map(f => f.pos[1]), 10 * u) + 3 * u;
  for (const f of fx) { f.pos = [r2(f.pos[0] - cx), r2(f.pos[1]), r2(f.pos[2] - cz)]; f.aim = [r2(f.aim[0] - cx), r2(f.aim[1]), r2(f.aim[2] - cz)]; }
  // Positions.
  const positions = [], used = new Set(), side = x => (x < 0 ? 'L' : 'R');
  const near = (a, b) => Math.abs(a - b) <= TOL;
  const vert = [];
  for (const f of fx) {
    if (used.has(f)) continue;
    const g = fx.filter(o => !used.has(o) && near(o.pos[0], f.pos[0]) && near(o.pos[2], f.pos[2]));
    if (g.length < 2) continue;
    g.forEach(o => used.add(o)); vert.push(g);
  }
  // Vertical pipes named by side, numbered from the house (largest z) upstage.
  for (const s of ['L', 'R']) {
    vert.filter(g => side(g[0].pos[0]) === s).sort((a, b) => b[0].pos[2] - a[0].pos[2]).forEach((g, i) => {
      const id = `${s}${i + 1}`, ys = g.map(o => o.pos[1]);
      positions.push({ id, type: 'pipe', axis: 'y', x: g[0].pos[0], z: g[0].pos[2], from: r2(Math.min(...ys) - 1.5 * u), to: r2(Math.max(...ys) + 1.5 * u) });
      for (const o of g) { o.position = id; o.at = o.pos[1]; }
    });
  }
  // Horizontal runs: three or more at one height on one line.
  for (const ax of ['x', 'z']) {
    const k = ax === 'x' ? 2 : 0;
    for (const f of fx) {
      if (used.has(f)) continue;
      const g = fx.filter(o => !used.has(o) && near(o.pos[1], f.pos[1]) && near(o.pos[k], f.pos[k]));
      if (g.length < 3) continue;
      g.forEach(o => used.add(o));
      const along = g.map(o => o.pos[ax === 'x' ? 0 : 2]), id = `P${positions.filter(q => q.axis !== 'y').length + 1}`;
      positions.push({ id, type: 'pipe', axis: ax, at: g[0].pos[k], height: r2(g[0].pos[1] + 1 * u), from: r2(Math.min(...along) - 1.5 * u), to: r2(Math.max(...along) + 1.5 * u) });
      for (const o of g) { o.position = id; o.at = o.pos[ax === 'x' ? 0 : 2]; }
    }
  }
  // Marks: one per focus name, split where the same name lands far apart.
  const areas = [], byName = new Map();
  for (const f of fx) if (f.label && f.aim[1] === r2(T)) (byName.get(f.label) || byName.set(f.label, []).get(f.label)).push(f);
  const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'mark';
  for (const [label, list] of byName) {
    const groups = [];
    for (const f of list) {
      const g = groups.find(g => Math.hypot(g.x / g.n - f.aim[0], g.z / g.n - f.aim[2]) <= 6 * u);
      if (g) { g.n++; g.x += f.aim[0]; g.z += f.aim[2]; g.f.push(f); } else groups.push({ n: 1, x: f.aim[0], z: f.aim[2], f: [f] });
    }
    groups.forEach((g, i) => {
      let id = slug(label) + (groups.length > 1 ? `-${i + 1}` : ''), n = 2;
      while (areas.some(a => a.id === id)) id = `${slug(label)}-${n++}`;
      areas.push({ id, name: label, x: r2(g.x / g.n), y: r2(T), z: r2(g.z / g.n) });
      for (const f of g.f) f.area = id;
    });
  }
  const kindOf = beam => (beam != null && beam >= 40 ? 'fresnel' : 'spot');
  // A magic sheet: fitted to the placed fixtures, places the channels it shows that Augment3d doesn't, and rides
  // along as the editor's underlay.
  let underlay = null, W2 = W, D2 = D;
  const ms = sheet == null ? null : eos.sheets.find(q => String(q.number) === String(sheet));
  if (sheet != null && !ms) notes.push(`magic sheet ${sheet}: not in the show`);
  if (ms) {
    const syms = sheetSymbols(ms), plan = Object.fromEntries(fx.map(f => [String(f.id), [f.pos[0], f.pos[2]]]));
    const fit = fitSheet(symbolPairs(syms, plan));
    underlay = sheetUnderlay(eos, ms.number, fit);
    if (!fit) notes.push(`magic sheet ${ms.number}: fewer than two placed channels on it, not fitted`);
    else {
      const hs = fx.map(f => f.pos[1]).sort((a, b) => a - b), hMed = hs.length ? hs[hs.length >> 1] : 15 * u, done = new Set(fx.map(f => String(f.id))), add = [];
      for (const q of syms) {
        const ch = eos.channels[q.chan];
        if (done.has(q.chan) || !ch) continue;
        done.add(q.chan);
        const [x, z] = applyFit(fit, [q.x, q.y]);
        fx.push({ id: q.chan, label: ch.label, type: ch.type, beam: ch.beam, pos: [r2(x), r2(hMed), r2(z)], aim: null, fromSheet: true });
        add.push(q.chan);
      }
      if (add.length) notes.push(`${add.length} channels placed from magic sheet ${ms.number}, height guessed (${add.join(', ')})`);
      notes.push(`magic sheet ${ms.number} fit: ${fit.used} of ${fit.pairs} plan points, ${r2(fit.rms)} ${units} rms${fit.dropped.length ? `; ignored ${fit.dropped.join(', ')}` : ''}`);
      for (const f of fx.filter(f => f.fromSheet)) { W2 = Math.max(W2, 2 * Math.abs(f.pos[0]) + 2 * u); D2 = Math.max(D2, 2 * Math.abs(f.pos[2]) + 2 * u); }
    }
  }
  const still = missing.filter(id => !fx.some(f => String(f.id) === String(id)));
  if (still.length) notes.unshift(`${still.length} channels with no Augment3d position${ms ? ' or magic sheet symbol' : ''}: not placed (${still.slice(0, 16).join(', ')}${still.length > 16 ? ', ...' : ''})`);
  const fixtures = fx.sort((a, b) => Number(a.id) - Number(b.id) || String(a.id).localeCompare(String(b.id))).map(f => ({
    id: String(f.id), space: spaceId, ...(f.position ? { position: f.position, at: r2(f.at) } : { pos: f.pos }),
    ...(f.area ? { aim: { area: f.area } } : f.aim ? { aim: f.aim } : {}), kind: kindOf(f.beam), type: f.type, label: f.label || String(f.id),
  }));
  const spec = {
    qlxRoom: 1, name: name || eos.title || 'Eos show', units: units === 'm' ? 'm' : 'ft',
    spaces: [{ id: spaceId, name: name || eos.title || 'Space', width: r2(W2), depth: r2(D2), height: r2(H), positions, areas, set: [], ...(underlay ? { underlay } : {}) }],
    fixtures,
  };
  return { spec, notes, centre: [r2(cx), r2(cz)] };
}

// Similarity transform (scale, turn, move) taking sheet points onto plan points, least squares.
// pairs: [[sx, sy], [px, pz]]. Returns { scale, rot (degrees, clockwise in plan view), x, z, rms, used, pairs, dropped }
// with plan = R(rot) * scale * sheet + [x, z], or null with fewer than two distinct points. Pairs far off the first
// fit (a channel drawn twice, a symbol parked off to one side) are dropped and the rest fitted again.
export function fitSheet(pairs, { robust = true } = {}) {
  const one = list => {
    const n = list.length; if (n < 2) return null;
    const ms = [0, 0], mp = [0, 0];
    for (const [s, p] of list) { ms[0] += s[0] / n; ms[1] += s[1] / n; mp[0] += p[0] / n; mp[1] += p[1] / n; }
    let a = 0, b = 0, ss = 0;
    for (const [s, p] of list) {
      const sx = s[0] - ms[0], sy = s[1] - ms[1], px = p[0] - mp[0], py = p[1] - mp[1];
      a += sx * px + sy * py; b += sx * py - sy * px; ss += sx * sx + sy * sy;
    }
    if (ss < 1e-9 || Math.hypot(a, b) < 1e-12) return null;
    const th = Math.atan2(b, a), scale = Math.hypot(a, b) / ss, c = Math.cos(th) * scale, sn = Math.sin(th) * scale;
    return { scale, rot: (th * 180) / Math.PI, x: mp[0] - (c * ms[0] - sn * ms[1]), z: mp[1] - (sn * ms[0] + c * ms[1]) };
  };
  const res = (t, [s, p]) => Math.hypot(...applyFit(t, s).map((v, i) => v - p[i]));
  let t = one(pairs), keep = pairs;
  if (!t) return null;
  if (robust && pairs.length > 3) {
    const r = pairs.map(q => res(t, q)), med = [...r].sort((a, b) => a - b)[r.length >> 1];
    const lim = Math.max(3 * med, 1e-6), k = pairs.filter((q, i) => r[i] <= lim);
    if (k.length >= 2 && k.length < pairs.length) { const t2 = one(k); if (t2) { t = t2; keep = k; } }
  }
  const rms = Math.sqrt(keep.reduce((n, q) => n + res(t, q) ** 2, 0) / keep.length);
  const dropped = pairs.filter(q => !keep.includes(q)).map(q => q[2] ?? `${r2(q[0][0])},${r2(q[0][1])}`);
  return { ...t, rms, used: keep.length, pairs: pairs.length, dropped };
}
export function applyFit(t, [sx, sy]) {
  const a = (t.rot * Math.PI) / 180, c = Math.cos(a) * t.scale, s = Math.sin(a) * t.scale;
  return [c * sx - s * sy + t.x, s * sx + c * sy + t.z];
}

// Pairs for fitSheet from channel symbols [{ chan, x, y }] and plan points { chan: [x, z] }. Channels hung at one
// plan point (a vertical pipe, drawn on the sheet as a column of symbols) become one pair at their centre. A channel
// drawn twice keeps the symbol nearest the others at its point.
export function symbolPairs(symbols, plan) {
  const groups = new Map();
  for (const q of symbols) {
    const p = plan[q.chan]; if (!p) continue;
    const k = `${r2(p[0])},${r2(p[1])}`;
    (groups.get(k) || groups.set(k, { p, list: [] }).get(k)).list.push(q);
  }
  const out = [];
  for (const { p, list } of groups.values()) {
    const count = {}; for (const q of list) count[q.chan] = (count[q.chan] || 0) + 1;
    const single = list.filter(q => count[q.chan] === 1), ref = single.length ? single : list;
    const mx = ref.reduce((n, q) => n + q.x, 0) / ref.length, my = ref.reduce((n, q) => n + q.y, 0) / ref.length;
    const keep = [...single];
    for (const ch of Object.keys(count).filter(c => count[c] > 1)) {
      keep.push(list.filter(q => q.chan === ch).sort((a, b) => Math.hypot(a.x - mx, a.y - my) - Math.hypot(b.x - mx, b.y - my))[0]);
    }
    out.push([[keep.reduce((n, q) => n + q.x, 0) / keep.length, keep.reduce((n, q) => n + q.y, 0) / keep.length], p, keep.map(q => q.chan).join('+')]);
  }
  return out;
}

// A magic sheet as the room editor's underlay: the drawing (standalone SVG), its extent and the channel symbols
// (to fit it to the rig), with a fit when one is given. Sits under the plan only; the builder ignores it.
export function sheetUnderlay(eos, number, fit = null) {
  const ms = eos.sheets.find(q => String(q.number) === String(number)); if (!ms) return null;
  const { viewBox } = sheetSvg(ms, eos.names, { inner: true });
  const out = { name: `${eos.title || 'show'} MS ${ms.number}${ms.label ? ` ${ms.label}` : ''}`, sheet: String(ms.number), svg: sheetSvg(ms, eos.names, { background: false }),
    viewBox, symbols: sheetSymbols(ms).map(q => [q.chan, q.x, q.y]), opacity: 0.45 };
  if (fit) Object.assign(out, { scale: fit.scale, rot: r2(fit.rot), x: r2(fit.x), z: r2(fit.z) });
  return out;
}
