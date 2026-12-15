// QLX look engine: a fixture's resolved parameters as one display colour and level, for the stage map and the
// boards. Only for drawing; nothing here reaches DMX. Pure JavaScript, no Node imports.

import { xyToRgb, encode } from './colour.js';

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);
const hex = (r, g, b) => '#' + [r, g, b].map(v => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0')).join('');

// Black-body approximation (Tanner Helland), Kelvin to 0..1 RGB.
export function kelvinRgb(k) {
  const t = Math.max(1000, Math.min(40000, k)) / 100;
  let r, g, b;
  if (t <= 66) { r = 255; g = 99.4708025861 * Math.log(t) - 161.1195681661; }
  else { r = 329.698727446 * Math.pow(t - 60, -0.1332047592); g = 288.1221695283 * Math.pow(t - 60, -0.0755148492); }
  if (t >= 66) b = 255; else if (t <= 19) b = 0; else b = 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [clamp01(r / 255), clamp01(g / 255), clamp01(b / 255)];
}

export function hsvRgb(h, s, v = 1) {
  h = ((h % 360) + 360) % 360 / 60;
  const c = v * s, x = c * (1 - Math.abs(h % 2 - 1)), m = v - c;
  const [r, g, b] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}

// The colour a fixture shows at full, from whichever colour model it has. null: no colour parameters (a dimmer).
export function fixtureRgb(v) {
  if (!v) return null;
  if (v._cm === 'xy' && v.x != null && v.y != null) return xyToRgb(v.x, v.y).rgb.map(encode);
  const em = ['red', 'green', 'blue', 'white', 'amber', 'lime'].filter(p => v[p] != null);
  if (v.hue != null || v.sat != null) {
    const base = v.cct != null ? kelvinRgb(v.cct) : [1, 1, 1];
    const sat = (v.sat ?? 0) / 100, c = hsvRgb(v.hue ?? 0, 1);
    return base.map((w, i) => w * (1 - sat) + c[i] * sat);
  }
  if (v.cct != null) {
    const c = kelvinRgb(v.cct), t = (v.tint ?? 0) / 100;
    return [c[0] * (1 - Math.max(0, t) * 0.25), c[1] * (1 - Math.max(0, -t) * 0.3), c[2] * (1 - Math.max(0, t) * 0.25)];
  }
  if (em.length) {
    const r = (v.red ?? 0) + (v.white ?? 0) + (v.amber ?? 0) + (v.lime ?? 0) * 0.6;
    const g = (v.green ?? 0) + (v.white ?? 0) + (v.amber ?? 0) * 0.55 + (v.lime ?? 0);
    const b = (v.blue ?? 0) + (v.white ?? 0) * 0.9;
    const m = Math.max(r, g, b, 1);
    return [r / m, g / m, b / m];
  }
  return null;
}

// [intensity 0..100 (rounded), '#rrggbb' at full or ''] for one fixture.
export function swatch(v) {
  const i = v?.intensity ?? (['red', 'green', 'blue', 'white'].some(p => v?.[p] != null)
    ? Math.max(v.red ?? 0, v.green ?? 0, v.blue ?? 0, v.white ?? 0) : 0);
  const c = fixtureRgb(v);
  return [Math.round(i), c ? hex(...c) : ''];
}

// A whole space, in the order given: { i: [levels], c: [colours] }. Compact enough to send several times a second.
export function spaceSwatches(order, resolvedSpace) {
  const i = [], c = [];
  for (const id of order) { const [a, b] = swatch(resolvedSpace?.[id]); i.push(a); c.push(b); }
  return { i, c };
}
