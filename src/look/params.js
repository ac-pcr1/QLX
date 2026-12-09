// QLX look engine: parameters in physical units, their fade class, and how each one interpolates.
// Pure JavaScript, no Node imports.

// Logical parameters a look, overlay, preset or programmer can set. Units:
//   intensity 0..100 %, cct Kelvin, tint -100..100 (minus = magenta, plus = green), hue 0..360, sat 0..100 %,
//   red/green/blue/white/amber/lime 0..100 % (raw emitters, for when no colour model fits), strobe 0..100 %,
//   x/y CIE 1931 chromaticity (a colour any fixture turns into its own parameters at output; colour.js).
// Anything else a profile names as a slot ("zoom", "fan", "raw7") is an "other" parameter, 0..100 % unless the
// profile slot gives its own min and max.
export const PARAMS = ['intensity', 'cct', 'tint', 'hue', 'sat', 'x', 'y', 'red', 'green', 'blue', 'white', 'amber', 'lime', 'strobe'];
export const EMITTERS = ['red', 'green', 'blue', 'white', 'amber', 'lime'];

const COLOR = new Set(['cct', 'tint', 'hue', 'sat', 'x', 'y', ...EMITTERS]);
// Strobe and shutter parameters (a profile's "strobe", "shutter", "strobe_rate"…): held at the profile's home,
// which is open, while the show's strobe lock is on and under SAFE (AC, Dec 6).
export const isStrobe = p => /^(strobe|shutter)/.test(p);
export const classOf = p => (p === 'intensity' ? 'intensity' : COLOR.has(p) ? 'color' : 'other');

// Default physical range per parameter (a profile slot can narrow it, e.g. a bicolour unit's 2700..6500 K).
export const RANGE = { intensity: [0, 100], cct: [1000, 20000], tint: [-100, 100], hue: [0, 360], sat: [0, 100], x: [0, 0.8], y: [0, 0.9] };
export const rangeOf = p => Object.hasOwn(RANGE, p) ? RANGE[p] : [0, 100];

// Where a fixture sits when nothing sets a parameter and its profile slot gives no home.
export const HOME_DEFAULT = { intensity: 0, cct: 5600, tint: 0, hue: 0, sat: 0, strobe: 0 };

// Physical metadata used by profile readers; a custom slot can override the
// numeric range but the show format has no field for its engineering units.
export function parameterSpec(id) {
  const [min, max] = rangeOf(id);
  const unit = id === 'cct' ? 'K' : id === 'hue' ? '°' : ['tint', 'x', 'y'].includes(id) ? null
    : PARAMS.includes(id) || id === 'warm' || id === 'cool' ? '%' : null;
  return { id, kind: classOf(id), unit, min, max, home: Object.hasOwn(HOME_DEFAULT, id) ? HOME_DEFAULT[id] : null };
}

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Interpolate one parameter from a to b, f in 0..1. CCT moves in mireds (even steps to the eye),
// hue takes the short way round the wheel, everything else is linear.
export function lerpParam(p, a, b, f) {
  if (f <= 0 || a === b) return f >= 1 ? b : a;
  if (f >= 1) return b;
  if (p === 'cct' && a > 0 && b > 0) return 1e6 / (1e6 / a + (1e6 / b - 1e6 / a) * f);
  if (p === 'hue') {
    let d = ((b - a) % 360 + 540) % 360 - 180;
    return ((a + d * f) % 360 + 360) % 360;
  }
  return a + (b - a) * f;
}

// Fade progress 0..1 for something that started at `at` (ms) with a delay and a time (seconds), at `now` (ms).
// A pure function of timestamps, so a standby copy given the same record draws the same frame.
export function progress(now, at, timeS = 0, delayS = 0) {
  const t = now - at - (delayS || 0) * 1000;
  if (t < 0) return 0;
  if (!(timeS > 0)) return 1;
  return Math.min(1, t / (timeS * 1000));
}

// Fade times per class. A timing object is { intensity, color, other, delay }; intensity may be a number or
// { up, down } (Eos-style split times). Missing values fall back to the space default.
export function classTime(timing, dflt, cls, rising) {
  const pick = t => {
    if (!t) return undefined;
    const v = t[cls];
    if (v == null) return undefined;
    if (typeof v === 'object') return rising ? v.up ?? v.down : v.down ?? v.up;
    return v;
  };
  return pick(timing) ?? pick(dflt) ?? 0;
}
export const delayOf = (timing, dflt) => timing?.delay ?? dflt?.delay ?? 0;
