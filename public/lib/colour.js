// QLX look engine: colour as CIE 1931 xy (AC, Dec 6: "save the XY"). A preset, look or the programmer can hold a
// colour as x and y, whichever picker made it (chart, wheel, CCT, gel); each fixture turns it into its own
// parameters at output, clamped to what it can make. Pure JavaScript, no Node imports.
//
// Gamuts. A fixture type's real emitter chromaticities aren't in its profile yet, so:
//   - a unit with its own hue/sat channel, or with red/green/blue emitters, is taken as an sRGB (Rec.709)
//     triangle, with the D65 white point. Targets outside are pulled in toward white along the line to white.
//   - a unit with a CCT channel (or a bicolour pair) makes the black-body line between its CCT limits, moved
//     off the line by its tint channel (TINT 100 = +0.02 Duv, green; -100 = magenta). Targets off that strip
//     land on the nearest CCT and tint it can make.

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ---- black body ----
// Planckian locus in CIE 1931 xy, Kim et al. (2002) cubic fit, 1667..25000 K.
export function planckXy(K) {
  const T = clamp(K, 1667, 25000), T2 = T * T, T3 = T2 * T;
  const x = T <= 4000 ? -0.2661239e9 / T3 - 0.2343589e6 / T2 + 0.8776956e3 / T + 0.179910
    : -3.0258469e9 / T3 + 2.1070379e6 / T2 + 0.2226347e3 / T + 0.240390;
  const x2 = x * x, x3 = x2 * x;
  const y = T <= 2222 ? -1.1063814 * x3 - 1.34811020 * x2 + 2.18555832 * x - 0.20219683
    : T <= 4000 ? -0.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - 0.16748867
      : 3.0817580 * x3 - 5.87338670 * x2 + 3.75112997 * x - 0.37001483;
  return [x, y];
}
// CIE 1960 uv (where CCT and Duv are measured).
export function xyToUv(x, y) { const d = -2 * x + 12 * y + 3; return [4 * x / d, 6 * y / d]; }
export function uvToXy(u, v) { const d = 2 * u - 8 * v + 4; return [3 * u / d, 2 * v / d]; }

export const TINT_DUV = 0.02;   // TINT 100 = +0.02 Duv
const uvAt = K => xyToUv(...planckXy(K));

// xy -> { cct, duv }: the nearest point on the black-body line (searched in mireds), and the signed distance from
// it in uv (plus = above the line, toward green). Clamped to 1667..25000 K.
export function xyToCct(x, y) {
  const [u, v] = xyToUv(x, y);
  const d2 = m => { const [a, b] = uvAt(1e6 / m); return (a - u) ** 2 + (b - v) ** 2; };
  let best = 40, bd = Infinity;
  for (let m = 40; m <= 600; m += 4) { const d = d2(m); if (d < bd) { bd = d; best = m; } }
  let lo = Math.max(40, best - 4), hi = Math.min(600, best + 4);
  for (let k = 0; k < 40; k++) { const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3; if (d2(a) < d2(b)) hi = b; else lo = a; }
  const m = (lo + hi) / 2, K = 1e6 / m;
  const [pu, pv] = uvAt(K);
  // plus above the line (higher v, toward green), minus below (magenta)
  return { cct: K, duv: (v >= pv ? 1 : -1) * Math.sqrt((u - pu) ** 2 + (v - pv) ** 2) };
}
// CCT + Duv -> xy (Duv along the locus normal, plus = green).
export function cctToXy(K, duv = 0) {
  const [pu, pv] = uvAt(K), [qu, qv] = uvAt(K * 1.001);
  let nu = -(qv - pv), nv = qu - pu; const n = Math.hypot(nu, nv) || 1; nu /= n; nv /= n;
  if (nv < 0) { nu = -nu; nv = -nv; }
  return uvToXy(pu + nu * duv, pv + nv * duv);
}

// ---- sRGB (linear, Rec.709 primaries, D65) ----
export const SRGB = { r: [0.64, 0.33], g: [0.30, 0.60], b: [0.15, 0.06], w: [0.3127, 0.3290] };
const M_XYZ_RGB = [[3.2404542, -1.5371385, -0.4985314], [-0.9692660, 1.8760108, 0.0415560], [0.0556434, -0.2040259, 1.0572252]];
const M_RGB_XYZ = [[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]];
const mul = (M, v) => M.map(r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);

// xy -> linear RGB, brightest (max channel 1). out: the target was outside the triangle and was pulled in toward
// white until it fits.
export function xyToRgb(x, y) {
  const Y = 1, X = x / y * Y, Z = (1 - x - y) / y * Y;
  let rgb = mul(M_XYZ_RGB, [X, Y, Z]);
  const mn = Math.min(...rgb);
  let out = false;
  if (mn < 0) {
    // mix with white (equal RGB at the same luminance) just enough to lift the lowest channel to 0
    out = mn < -1e-4;
    const w = 1, k = -mn / (w - mn);
    rgb = rgb.map(c => c * (1 - k) + w * k);
  }
  const mx = Math.max(...rgb) || 1;
  return { rgb: rgb.map(c => Math.max(0, c / mx)), out };
}
export function rgbToXy(r, g, b) {
  const [X, Y, Z] = mul(M_RGB_XYZ, [r, g, b]), s = X + Y + Z;
  return s > 0 ? [X / s, Y / s] : [...SRGB.w];
}
// linear RGB -> hue 0..360, sat 0..100 (the engine's own HSV, profile.js hsvRgb, is the inverse).
export function rgbToHs([r, g, b]) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (mx <= 0 || d <= 1e-9) return { hue: 0, sat: 0 };
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60; if (h < 0) h += 360;
  return { hue: h, sat: d / mx * 100 };
}
export function hsToRgb(h, s) {
  const S = clamp(s, 0, 100) / 100, H = (((h % 360) + 360) % 360) / 60;
  const i = Math.floor(H), f = H - i, p = 1 - S, q = 1 - S * f, t = 1 - S * (1 - f);
  return [[1, t, p], [q, 1, p], [p, 1, t], [p, q, 1], [t, p, 1], [1, p, q]][i % 6];
}
export const xyToHs = (x, y) => { const { rgb, out } = xyToRgb(x, y); return { ...rgbToHs(rgb), out }; };
export const hsToXy = (h, s) => rgbToXy(...hsToRgb(h, s));
// Display colour (gamma-encoded sRGB 0..1) for drawing a swatch.
export const encode = c => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

// CIE 1931 2° colour matching functions, Wyman, Sloan and Shirley (2013) multi-lobe fit (nm -> [x̄, ȳ, z̄]).
const lobe = (l, m, s1, s2) => { const t = (l - m) / (l < m ? s1 : s2); return Math.exp(-0.5 * t * t); };
export const cmf = l => [1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2),
  0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1),
  1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8)];
// The spectral locus, CIE 1931 2° chromaticity (nm, x, y): the picker's chart outline. Tabulated, because the
// lobe fit above is fine for integrating a spectrum but drifts at the ends of the spectrum.
export const LOCUS = [[380, 0.1741, 0.0050], [400, 0.1733, 0.0048], [420, 0.1714, 0.0051], [430, 0.1689, 0.0069], [440, 0.1644, 0.0109],
  [450, 0.1566, 0.0177], [460, 0.1440, 0.0297], [470, 0.1241, 0.0578], [475, 0.1096, 0.0868], [480, 0.0913, 0.1327], [485, 0.0687, 0.2007],
  [490, 0.0454, 0.2950], [495, 0.0235, 0.4127], [500, 0.0082, 0.5384], [505, 0.0039, 0.6548], [510, 0.0139, 0.7502], [515, 0.0389, 0.8120],
  [520, 0.0743, 0.8338], [525, 0.1142, 0.8262], [530, 0.1547, 0.8059], [540, 0.2296, 0.7543], [550, 0.3016, 0.6923], [560, 0.3731, 0.6245],
  [570, 0.4441, 0.5547], [580, 0.5125, 0.4866], [590, 0.5752, 0.4242], [600, 0.6270, 0.3725], [610, 0.6658, 0.3340], [620, 0.6915, 0.3083],
  [630, 0.7079, 0.2920], [640, 0.7190, 0.2809], [650, 0.7260, 0.2740], [660, 0.7300, 0.2700], [670, 0.7320, 0.2680], [680, 0.7334, 0.2666], [690, 0.7344, 0.2656], [700, 0.7347, 0.2653]];
// Inside the spectral locus (and its purple line)? Deep reds sit on the long-wave end, where x + y = 1: those count.
export function onChart(x, y) {
  if (x > 0.64 && x <= 0.7347 && Math.abs(x + y - 1) < 0.004) return true;
  let inside = false;
  for (let i = 0, j = LOCUS.length - 1; i < LOCUS.length; j = i++) {
    const [, xi, yi] = LOCUS[i], [, xj, yj] = LOCUS[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}


// ---- emitters ----
// Direct emitter levels (0..100) as one colour. Red, green and blue are the sRGB primaries (the model RGB units
// are driven with), white is D65 (= equal RGB). Amber and lime have no data in any profile yet: typical LED
// chromaticity and output, ESTIMATED. Y is each emitter's light at full, relative to white = 1.
export const EMITTER_MODEL = {
  red: { xy: SRGB.r, Y: 0.2126 }, green: { xy: SRGB.g, Y: 0.7152 }, blue: { xy: SRGB.b, Y: 0.0722 },
  white: { xy: SRGB.w, Y: 1 },
  amber: { xy: [0.570, 0.425], Y: 0.5, estimated: true }, lime: { xy: [0.410, 0.560], Y: 0.8, estimated: true },
};
export const EMITTER_ORDER = ['red', 'green', 'blue', 'white', 'amber', 'lime'];
// Levels { red: 0..100, ... } -> { xy, Y (light relative to white = 1), rgb (linear display colour, 0..1) } or null if dark.
export function emitMix(levels) {
  let X = 0, Y = 0, Z = 0;
  for (const p of EMITTER_ORDER) {
    const e = EMITTER_MODEL[p], k = clamp(+levels?.[p] || 0, 0, 100) / 100; if (!k) continue;
    const [x, y] = e.xy, L = k * e.Y;
    X += L * x / y; Y += L; Z += L * (1 - x - y) / y;
  }
  if (!(Y > 0)) return null;
  const s = X + Y + Z, rgb = mul(M_XYZ_RGB, [X, Y, Z]).map(c => Math.max(0, c)), mx = Math.max(1, ...rgb);
  return { xy: [X / s, Y / s], Y, rgb: rgb.map(c => c / mx) };
}
// A target xy as emitter levels for the given emitters (red/green/blue at least; white takes the common part),
// brightest: the picker's starting point for its emitter sliders.
export function xyToEmit(x, y, have) {
  const { rgb } = xyToRgb(x, y), out = {};
  let [r, g, b] = rgb;
  if (have.includes('white')) { const w = Math.min(r, g, b); out.white = w * 100; r -= w; g -= w; b -= w; }
  if (have.includes('red')) out.red = r * 100;
  if (have.includes('green')) out.green = g * 100;
  if (have.includes('blue')) out.blue = b * 100;
  for (const p of have) out[p] ??= 0;
  return out;
}

// ---- what a fixture can make ----
// From a normalized mode (profile.js): { kind: 'hs' | 'cct' | 'rgb' | null, cct: [lo, hi] | null, tint: bool,
//   emitters: the emitter slots it has, in EMITTER_ORDER }.
export function gamutOf(mode) {
  if (!mode) return { kind: null, cct: null, tint: false, emitters: [] };
  const slot = p => mode.slots.find(s => s.param === p && s.fixed == null);
  const emitters = EMITTER_ORDER.filter(p => slot(p));
  const cs = slot('cct');
  const cct = cs ? [Math.min(cs.min, cs.max), Math.max(cs.min, cs.max)] : mode.bicolour ? [Math.min(mode.bicolour.warm, mode.bicolour.cool), Math.max(mode.bicolour.warm, mode.bicolour.cool)] : null;
  const tint = !!slot('tint');
  if (slot('hue')) return { kind: 'hs', cct, tint, emitters };
  if (cct) return { kind: 'cct', cct, tint, emitters };
  if (['red', 'green', 'blue'].every(p => slot(p))) return { kind: 'rgb', cct: null, tint: false, emitters };
  return { kind: null, cct: null, tint: false, emitters };
}

// A target xy as one fixture's own parameters, and the xy it really makes:
//   { values: { hue, sat } | { cct, tint }, xy: [x, y], out: bool, cm: 'hs' | 'cct' } or null (no colour).
export function xyFor(gamut, x, y) {
  if (!gamut?.kind) return null;
  if (gamut.kind === 'hs' || gamut.kind === 'rgb') {
    const { rgb, out } = xyToRgb(x, y), hs = rgbToHs(rgb);
    return { values: { hue: Math.round(hs.hue * 10) / 10, sat: Math.round(hs.sat * 10) / 10 }, xy: rgbToXy(...rgb), out, cm: 'hs' };
  }
  const { cct, duv } = xyToCct(x, y);
  const K = clamp(cct, ...gamut.cct);
  const tint = gamut.tint ? clamp(duv / TINT_DUV * 100, -100, 100) : 0;
  const xy = cctToXy(K, tint / 100 * TINT_DUV);
  const out = Math.abs(K - cct) > 1 || Math.hypot(...xyToUv(...xy).map((c, i) => c - xyToUv(x, y)[i])) > 0.0015;
  return { values: { cct: Math.round(K), ...(gamut.tint ? { tint: Math.round(tint * 10) / 10 } : {}) }, xy, out, cm: 'cct' };
}

// The xy a fixture's own colour values make (for fading into an xy colour, and for drawing).
export function nativeXy(v) {
  if (!v) return null;
  if (v._cm === 'xy' && v.x != null && v.y != null) return [v.x, v.y];
  if (v._cm === 'hs' || (v._cm == null && (v.sat ?? 0) > 0)) return hsToXy(v.hue ?? 0, v.sat ?? 0);
  if (v.cct != null) return cctToXy(v.cct, (v.tint ?? 0) / 100 * TINT_DUV);
  return null;
}
