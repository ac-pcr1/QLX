// QLX look engine: fixture profiles. A profile mode lists DMX slots, each carrying one parameter in physical
// units; this file turns a fixture's resolved parameters into DMX bytes. Pure JavaScript, no Node imports.
//
// Native profile (show file "profiles"):
//   { "name": "Bicolour panel", "modes": { "2ch": { "footprint": 2, "slots": [
//       { "param": "intensity", "ch": 1, "bits": 16 },           ch is 1-based like a DMX chart; 16-bit fine = ch+1
//       { "param": "cct", "ch": 3, "min": 2700, "max": 6500 },   physical range mapped to DMX 0..full
//       { "param": "fan", "ch": 4, "fixed": 0 },                 a control channel held at one DMX value
//       { "param": "tint", "ch": 5, "points": [[-100, 15], [-99, 21], [-1, 119], [0, 132], [1, 146], [99, 244], [100, 250]] } ] } } }
//                                                                 a channel that isn't linear: [value, DMX] pairs, values
//                                                                 rising, DMX in the slot's own resolution (0-255, or 0-65535
//                                                                 at 16 bits); straight lines between, held flat past the ends
//   A mode with "warm" and "cool" slots and "bicolour": { "warm": 2700, "cool": 6500 } splits intensity and
//   CCT into the two emitters. A mode with red/green/blue(/white/amber) slots and no cct/hue slot takes its
//   colour from whichever model the look used (hue+sat, CCT+tint, or raw emitters).
//   A mode with no intensity slot scales its emitters by intensity (virtual intensity).
//
// Eos-style types (station files and config/fixtures) are read too:
//   { "footprint": 5, "params": [["Red", 1, 1], ["Color_Temperature", 4, 1]], "cct": { "min": 2700, "max": 6200 } }
//   "ranges": { "<param name as in params>": { min, max, home, fixed, points } } gives a parameter the same
//   options a native slot has (the Aputure profiles use it for their green/magenta and strobe bands).
import { EMITTERS, rangeOf, clamp, HOME_DEFAULT } from './params.js';
import { gamutOf, xyFor } from './colour.js';

const EOS_NAMES = {
  intens: 'intensity', intensity: 'intensity', dimmer: 'intensity',
  red: 'red', green: 'green', blue: 'blue', white: 'white', amber: 'amber', lime: 'lime',
  color_temperature: 'cct', colour_temperature: 'cct', cct: 'cct', ctc: 'cct',
  tint: 'tint', green_magenta: 'tint', hue: 'hue', saturation: 'sat', sat: 'sat',
  strobe: 'strobe', shutter_strobe: 'strobe',
};
const SLOT_OPTIONS = ['min', 'max', 'home', 'fixed', 'points', 'invert'];
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
// An Eos (or GDTF-style) parameter name as a look-engine parameter: Intens -> intensity, Color_Temperature -> cct.
export const eosParam = name => EOS_NAMES[slug(name)] || slug(name);

// One normalized mode: { footprint, slots: [{ param, ch, bits, fine, min, max, invert, home, fixed }], bicolour, cct }
export function normMode(m, where = 'mode') {
  const errors = [];
  if (!m || typeof m !== 'object') return { mode: null, errors: [`${where}: not an object`] };
  let slots;
  if (Array.isArray(m.slots)) slots = m.slots.map(s => ({ ...s }));
  else if (Array.isArray(m.params)) {
    slots = m.params.map(([name, ch, size]) => {
      const p = EOS_NAMES[slug(name)] || slug(name);
      const s = { param: p, ch: Number(ch), bits: Number(size) === 2 ? 16 : 8 };
      if (p === 'cct') { s.min = m.cct?.min ?? 2700; s.max = m.cct?.max ?? 6500; }
      const r = m.ranges?.[name];
      if (r && typeof r === 'object') for (const k of SLOT_OPTIONS) if (r[k] != null) s[k] = r[k];
      return s;
    });
  } else return { mode: null, errors: [`${where}: needs "slots" (or Eos-style "params")`] };
  const footprint = Number(m.footprint) || Math.max(0, ...slots.map(s => (s.bits === 16 ? s.fine ?? s.ch + 1 : s.ch)));
  const used = new Map();
  for (const s of slots) {
    if (!s.param || typeof s.param !== 'string') errors.push(`${where}: a slot has no param`);
    if (!Number.isInteger(s.ch) || s.ch < 1 || s.ch > footprint) errors.push(`${where}: slot ${s.param} ch ${s.ch} is outside 1..${footprint}`);
    s.bits = s.bits === 16 ? 16 : 8;
    if (s.bits === 16) s.fine = s.fine ?? s.ch + 1;
    if (s.min == null || s.max == null) { const [lo, hi] = rangeOf(s.param); s.min ??= lo; s.max ??= hi; }
    if (s.points != null) {
      const full = s.bits === 16 ? 65535 : 255, pts = s.points;
      if (!Array.isArray(pts) || pts.length < 2 || pts.some(q => !Array.isArray(q) || q.length !== 2 || !Number.isFinite(q[0]) || !Number.isFinite(q[1]) || q[1] < 0 || q[1] > full))
        errors.push(`${where}: slot ${s.param} "points" needs two or more [value, DMX 0-${full}] pairs`);
      else if (pts.some((q, i) => i && q[0] <= pts[i - 1][0])) errors.push(`${where}: slot ${s.param} "points" values must rise`);
    }
    for (const c of s.bits === 16 ? [s.ch, s.fine] : [s.ch]) {
      if (used.has(c)) errors.push(`${where}: ch ${c} is used by both ${used.get(c)} and ${s.param}`);
      used.set(c, s.param);
    }
  }
  const mode = { footprint, slots, ...(m.bicolour ? { bicolour: { warm: +m.bicolour.warm, cool: +m.bicolour.cool } } : {}) };
  const has = p => slots.some(s => s.param === p);
  if (mode.bicolour && !(has('warm') && has('cool'))) errors.push(`${where}: "bicolour" needs a warm and a cool slot`);
  if ((has('warm') || has('cool')) && !mode.bicolour) errors.push(`${where}: warm/cool slots need "bicolour": { "warm": K, "cool": K }`);
  return { mode, errors };
}

// The parameters a mode understands, for validation ("look sets hue on a dimmer").
export function modeParams(mode) {
  const ps = new Set(['intensity']);
  for (const s of mode.slots) {
    if (s.fixed != null) continue;
    if (s.param === 'warm' || s.param === 'cool') { ps.add('cct'); continue; }
    ps.add(s.param);
  }
  if (mode.slots.some(s => EMITTERS.includes(s.param))) for (const p of ['cct', 'tint', 'hue', 'sat']) ps.add(p);
  if (gamut(mode).kind) { ps.add('x'); ps.add('y'); }   // a colour as CIE xy (colour.js), for any unit that makes colour
  return ps;
}
const gamuts = new WeakMap();
export function gamut(mode) {
  let g = gamuts.get(mode);
  if (!g) gamuts.set(mode, g = gamutOf(mode));
  return g;
}

// Where a fixture rests when nothing sets a parameter.
export function slotHome(mode, p) {
  const s = mode.slots.find(x => x.param === p && x.home != null);
  return s ? s.home : HOME_DEFAULT[p] ?? 0;
}

// Kelvin to normalized RGB (0..1, max channel 1). Tanner Helland's fit; good enough to tint RGB units, and
// only used where the fixture has no CCT channel of its own.
export function kelvinRgb(k) {
  const t = clamp(k, 1000, 40000) / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const c = [r, g, b].map(v => clamp(v, 0, 255) / 255);
  const m = Math.max(...c);
  return c.map(v => v / m);
}
export function hsvRgb(h, s) {
  const S = clamp(s, 0, 100) / 100, H = (((h % 360) + 360) % 360) / 60;
  const i = Math.floor(H), f = H - i;
  const p = 1 - S, q = 1 - S * f, t = 1 - S * (1 - f);
  return [[1, t, p], [q, 1, p], [p, 1, t], [p, q, 1], [t, p, 1], [1, p, q]][i % 6];
}

// Emitter levels (0..100) for a mode with emitter slots, from whichever colour model the values use.
function emitters(mode, v) {
  const want = new Set(mode.slots.map(s => s.param).filter(p => EMITTERS.includes(p)));
  const out = {};
  // A unit with its own CCT or hue channel mixes colour itself; its emitter channels only carry what a look
  // sets on them directly.
  const own = mode.slots.some(s => s.param === 'cct' || s.param === 'hue');
  if (own || v._cm === 'emit' || EMITTERS.some(p => v[p] != null && v._cm == null)) {
    for (const p of want) out[p] = v[p] ?? 0;
    return out;
  }
  let rgb;
  if (v._cm === 'hs' || (v._cm == null && (v.sat ?? 0) > 0)) rgb = hsvRgb(v.hue ?? 0, v.sat ?? 0);
  else {
    rgb = kelvinRgb(v.cct ?? HOME_DEFAULT.cct);
    const tint = clamp(v.tint ?? 0, -100, 100) / 100; // plus = green, minus = magenta
    if (tint > 0) { rgb[0] *= 1 - tint * 0.5; rgb[2] *= 1 - tint * 0.5; } else if (tint < 0) rgb[1] *= 1 + tint * 0.5;
  }
  let [r, g, b] = rgb;
  if (want.has('white')) { const w = Math.min(r, g, b); out.white = w * 100; r -= w; g -= w; b -= w; }
  out.red = r * 100; out.green = g * 100; out.blue = b * 100;
  for (const p of want) out[p] ??= 0;
  return out;
}

// Warm/cool levels (0..100) for a bicolour unit: the mix is linear in mireds between its two emitters, scaled
// so the stronger emitter carries the intensity (full output at every CCT, as most bicolour panels do).
export function bicolourSplit(bi, cct, intensity) {
  const mw = 1e6 / bi.warm, mc = 1e6 / bi.cool, m = 1e6 / clamp(cct, Math.min(bi.warm, bi.cool), Math.max(bi.warm, bi.cool));
  const w = clamp((m - mc) / (mw - mc), 0, 1);
  const k = Math.max(w, 1 - w) || 1;
  return { warm: intensity * w / k, cool: intensity * (1 - w) / k };
}

// A slot's DMX fraction (0..1) from its "points" table: straight lines between the pairs, flat past the ends.
function fromPoints(pts, value, full) {
  if (value <= pts[0][0]) return pts[0][1] / full;
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    if (value <= x1) { const [x0, y0] = pts[i - 1]; return (y0 + (y1 - y0) * (value - x0) / (x1 - x0)) / full; }
  }
  return pts.at(-1)[1] / full;
}

function writeSlot(data, base, s, value) {
  let n = Array.isArray(s.points) ? fromPoints(s.points, value, s.bits === 16 ? 65535 : 255)
    : s.max === s.min ? 0 : clamp((value - s.min) / (s.max - s.min), 0, 1);
  if (s.invert) n = 1 - n;
  const i = base + s.ch - 1;
  if (s.bits === 16) {
    const v = Math.round(n * 65535);
    if (i < data.length) data[i] = v >> 8;
    const j = base + s.fine - 1;
    if (j < data.length) data[j] = v & 0xff;
  } else if (i < data.length) data[i] = Math.round(n * 255);
}

// Write one fixture into a 512-slot universe buffer at a 1-based address.
// values: resolved parameters (intensity 0..100, cct K, ...), after trim.
export function renderFixture(mode, values, data, address) {
  // A colour held as xy becomes this unit's own hue/sat or CCT/tint, clamped to what it can make.
  if (values._cm === 'xy' && values.x != null && values.y != null) {
    const c = xyFor(gamut(mode), values.x, values.y);
    if (c) values = { ...values, ...c.values, _cm: c.cm };
  }
  const base = address - 1;
  const I = clamp(values.intensity ?? 0, 0, 100);
  const hasI = mode.slots.some(s => s.param === 'intensity');
  const scale = hasI ? 1 : I / 100;
  const em = mode.slots.some(s => EMITTERS.includes(s.param)) ? emitters(mode, values) : null;
  const bi = mode.bicolour ? bicolourSplit(mode.bicolour, values.cct ?? slotHome(mode, 'cct'), I) : null;
  for (const s of mode.slots) {
    if (s.fixed != null) { const i = base + s.ch - 1; if (i < data.length) data[i] = clamp(Math.round(s.fixed), 0, 255); continue; }
    let v;
    if (s.param === 'intensity') v = I;
    else if (bi && (s.param === 'warm' || s.param === 'cool')) v = bi[s.param];
    else if (em && s.param in em) v = em[s.param] * scale;
    else v = values[s.param] ?? s.home ?? HOME_DEFAULT[s.param] ?? s.min;
    writeSlot(data, base, s, v);
  }
}
