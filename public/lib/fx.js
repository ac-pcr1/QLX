// QLX look engine: FX (milestone 3). Pure JavaScript, no Node imports.
//
// An FX is a small, separate layer that sits above the overlays and below MANUAL and the programmer. It moves the
// values under it; when it stops, the look underneath is already there (including a look taken while it ran).
// Three kinds (reference design, AC's data model chat, 2026-12-06):
//   wave    one parameter follows a shape (sine, triangle, square, ramp, saw) between LOW and HIGH, or SIZE either
//           side of whatever is under it
//   chase   steps through a list of states (palettes, levels or set blocks) with a crossfade (FADE, % of a step);
//           a fixture a step leaves out shows what is under the FX
//   random  one parameter jumps (or glides, SMOOTH) to a new value each cycle, per fixture, seeded
// Spread is the phase offset across the selection, in its order (0 = all together, 100 = one full cycle across),
// which is what turns a pulse into a wave or a chase into a wipe.
//
// Phase is clock-anchored, never counted from frames (AC: "fx should not jump"). A running FX keeps
//   anchor = { at: ms, cycles, hz }        cycles(t) = anchor.cycles + hz * (t - at) / 1000
// A rate change writes a new anchor from the current phase, so the wave carries on from where it was. Random
// values come from a hash of (seed, fixture, cycle), never Math.random. So the standby copy, or a restarted primary,
// draws the same frame from the runtime record alone.
//
// Show file:
//   "fx": { "<id>": { "name", "space", "type": "wave" | "chase" | "random",
//       "targets": ["<group or fixture id>", ...]   ordered: the order drives the spread
//       rate: one of "rate": Hz | "bpm": n | "period": seconds per cycle     (default 1 Hz)
//             a chase's cycle is its whole step list, and its BPM counts steps (a step of weight 1 per beat)
//       "spread": 0..100, "order": "forward" | "reverse" | "out" | "in"
//       "in", "out": seconds (the FX fades in when it starts and out when it stops), "priority": n,
//       "duration": seconds (stops itself; leave out to loop), "stopOnTake": true (a TAKE in its space stops it),
//       "exclusive": "<name>" (starting one stops the others with the same name)
//     wave:   "param", "shape", "low" + "high" (absolute) or "size" (either side of the value underneath)
//     random: "param", "low" + "high" or "size", "smooth": 0..100 (% of a cycle spent gliding), "seed": n
//     chase:  "steps": [ step, ... ], "fade": 0..100, "direction": "forward" | "reverse" | "bounce" | "random"
//             step = { "<param>": value, ... } or { "preset": id } for every target, or { "set": { <target>: {...} } },
//             or { "under": true }: a rest, where every target shows what is under the FX (Eos "Bkgrd");
//             a step may carry "weight" (relative length, default 1) and its own "fade" } }
import { PARAMS, rangeOf, clamp, lerpParam, progress, EMITTERS } from './params.js';

export const FX_TYPES = ['wave', 'chase', 'random'];
export const SHAPES = ['sine', 'triangle', 'square', 'ramp', 'saw'];
export const ORDERS = ['forward', 'reverse', 'out', 'in', 'random'];
export const DIRECTIONS = ['forward', 'reverse', 'bounce', 'random'];
// Fields that belong to one type only (dropped when an FX changes type).
export const TYPE_FIELDS = { wave: ['param', 'shape', 'low', 'high', 'size'], random: ['param', 'low', 'high', 'size', 'smooth', 'seed'], chase: ['steps', 'fade', 'direction'] };
// What RECORD FX writes for a new one.
export function fxDefaults(type = 'wave', param = 'intensity') {
  const [lo, hi] = rangeOf(param);
  if (type === 'chase') return { type, steps: [{ intensity: 100 }, { intensity: 0 }], period: 1, spread: 100 };
  if (type === 'random') return { type, param, low: lo, high: hi, rate: 4, smooth: 50, seed: 1 };
  return { type: 'wave', param, shape: 'sine', low: lo, high: hi, period: 2, spread: 100 };
}

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const num = v => typeof v === 'number' && Number.isFinite(v);
const frac = x => x - Math.floor(x);
const HS = new Set(['hue', 'sat']), CT = new Set(['cct', 'tint']), EM = new Set(EMITTERS), XY = new Set(['x', 'y']);
export const cmOf = p => (HS.has(p) ? 'hs' : CT.has(p) ? 'cct' : EM.has(p) ? 'emit' : XY.has(p) ? 'xy' : null);

// ---- deterministic noise ----
export function hash32(...xs) {
  let h = 0x9e3779b9;
  for (const x of xs) {
    h = Math.imul(h ^ (x | 0), 0x85ebca6b); h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  }
  return h >>> 0;
}
const hash01 = (...xs) => hash32(...xs) / 4294967296;

// ---- shapes, 0..1 over one cycle, starting low ----
export function shapeAt(shape, ph) {
  switch (shape) {
    case 'square': return ph < 0.5 ? 1 : 0;
    case 'ramp': return ph;
    case 'saw': return 1 - ph;
    case 'triangle': return ph < 0.5 ? ph * 2 : 2 - ph * 2;
    default: return (1 - Math.cos(2 * Math.PI * ph)) / 2;
  }
}

// ---- compile (called from show.js with its helpers) ----
// ctx: { show, err, warn, targetFixtures(t, where), compileSet(set, space, where), checkValue(where, p, v) }
export function compileFx(id, X, ctx) {
  const { show, err, warn } = ctx;
  const where = `FX ${id}`;
  if (!show.spaces[X.space]) { err(`${where}: no space "${X.space}"`); return null; }
  const type = X.type ?? 'wave';
  if (!FX_TYPES.includes(type)) { err(`${where}: type must be wave, chase or random`); return null; }
  const fx = { id, name: X.name || id, space: X.space, type, priority: 0, in: 0, out: 0, duration: null, stopOnTake: !!X.stopOnTake,
    exclusive: X.exclusive ?? null, spread: X.spread ?? 0, order: X.order ?? 'forward', seed: X.seed ?? 1, fixtures: [], pos: {} };
  for (const k of ['in', 'out']) if (X[k] != null) { if (num(X[k]) && X[k] >= 0) fx[k] = X[k]; else err(`${where}: ${k} must be seconds`); }
  if (X.priority != null) { if (Number.isInteger(X.priority)) fx.priority = X.priority; else err(`${where}: priority must be a whole number`); }
  if (X.duration != null) { if (num(X.duration) && X.duration > 0) fx.duration = X.duration; else err(`${where}: duration must be seconds above 0 (leave it out to loop)`); }
  if (X.stopOnTake != null && typeof X.stopOnTake !== 'boolean') err(`${where}: stopOnTake must be true or false`);
  if (X.exclusive != null && typeof X.exclusive !== 'string') err(`${where}: exclusive must be a name`);
  if (!(num(fx.spread) && fx.spread >= 0 && fx.spread <= 100)) err(`${where}: spread must be 0..100`);
  if (!ORDERS.includes(fx.order)) err(`${where}: order must be forward, reverse, out or in`);
  if (!Number.isInteger(fx.seed)) err(`${where}: seed must be a whole number`);

  // Targets, in order.
  const tlist = X.targets == null ? [] : Array.isArray(X.targets) ? X.targets : [X.targets];
  const add = f => { if (!fx.fixtures.includes(f)) fx.fixtures.push(f); };
  for (const t of tlist) {
    const fs = ctx.targetFixtures(String(t), where);
    if (!fs) continue;
    const wrong = fs.filter(f => show.fixtures[f].space !== X.space);
    if (wrong.length) err(`${where}: ${t} includes ${wrong.join(', ')}, not in space ${X.space}`);
    fs.filter(f => show.fixtures[f].space === X.space).forEach(add);
  }

  // Rate: one of rate (Hz), bpm, period.
  const given = ['rate', 'bpm', 'period'].filter(k => X[k] != null);
  if (given.length > 1) err(`${where}: give one of rate, bpm or period`);
  const rk = given[0];
  if (rk && !(num(X[rk]) && X[rk] > 0)) err(`${where}: ${rk} must be above 0`);
  fx.rate = rk ? { [rk === 'rate' ? 'hz' : rk]: X[rk] } : { hz: 1 };

  if (type === 'chase') {
    if (!Array.isArray(X.steps) || !X.steps.length) { err(`${where}: a chase needs steps`); return null; }
    fx.fade = pct(X.fade ?? 0, `${where}: fade`, err);
    fx.direction = X.direction ?? 'forward';
    if (!DIRECTIONS.includes(fx.direction)) err(`${where}: direction must be forward, reverse, bounce or random`);
    fx.steps = [];
    X.steps.forEach((st, i) => {
      const w = `${where} step ${i + 1}`;
      if (!isObj(st)) { err(`${w}: expected an object`); return; }
      const { weight = 1, fade, set, under, ...vals } = st;
      if (!(num(weight) && weight > 0)) err(`${w}: weight must be above 0`);
      if (under != null && under !== true) err(`${w}: under must be true`);
      if (under === true) { // a rest: every target shows what is under the FX (Eos "Bkgrd")
        if (set != null || Object.keys(vals).length) err(`${w}: an "under" step holds no values`);
        fx.steps.push({ entries: [], weight: num(weight) && weight > 0 ? weight : 1, fade: fade == null ? null : pct(fade, `${w}: fade`, err) });
        return;
      }
      let block;
      if (set != null) { block = set; if (Object.keys(vals).length) err(`${w}: use either set or values for the targets, not both`); }
      else {
        if (!Object.keys(vals).length) { err(`${w}: nothing in it`); return; }
        if (!tlist.length) {
          if (ctx.busRecipe) {
            fx.steps.push({
              entries: [], weight: num(weight) && weight > 0 ? weight : 1,
              fade: fade == null ? null : pct(fade, `${w}: fade`, err), _vals: vals,
            });
            return;
          }
          err(`${w}: values need targets on the FX (or use "set")`);
          return;
        }
        block = Object.fromEntries(tlist.map(t => [t, vals]));
      }
      // { preset, ...values }: the palette for every target, with the values on top.
      let entries = [];
      if (set == null && vals.preset != null && Object.keys(vals).length > 1) {
        const { preset, ...rest } = vals;
        entries = ctx.compileSet(Object.fromEntries(tlist.map(t => [t, { preset }])), X.space, w);
        block = Object.fromEntries(tlist.map(t => [t, rest]));
      }
      entries = [...entries, ...ctx.compileSet(block, X.space, w)];
      for (const e of entries) add(e.f);
      fx.steps.push({ entries, weight: num(weight) && weight > 0 ? weight : 1, fade: fade == null ? null : pct(fade, `${w}: fade`, err) });
    });
    if (!fx.steps.length) return null;
    fx.params = {};
    for (const s of fx.steps) for (const e of s.entries) (fx.params[e.f] ||= new Set()).add(e.p);
    fx.seq = sequence(fx.steps.length, fx.direction);
    fx.cycleWeight = fx.direction === 'random' ? fx.steps.length : fx.seq.reduce((a, i) => a + fx.steps[i].weight, 0);
  } else {
    if (!tlist.length && !ctx.busRecipe) err(`${where}: needs targets`);
    const p = X.param ?? 'intensity';
    if (!PARAMS.includes(p) && !/^[a-z][a-z0-9_]*$/.test(p)) err(`${where}: "${p}" is not a parameter name`);
    fx.param = p;
    if (fx.fixtures.length && !fx.fixtures.some(f => show.fixtures[f].params.has(p))) warn(`${where}: no target has a ${p} parameter`);
    if (type === 'wave') {
      fx.shape = X.shape ?? 'sine';
      if (!SHAPES.includes(fx.shape)) err(`${where}: shape must be ${SHAPES.join(', ')}`);
    } else fx.smooth = pct(X.smooth ?? 0, `${where}: smooth`, err);
    const [lo, hi] = rangeOf(p);
    if (X.size != null) {
      if (X.low != null || X.high != null) err(`${where}: give size (around the value under it) or low and high, not both`);
      if (!(num(X.size) && X.size >= 0)) err(`${where}: size must be 0 or more`);
      fx.mode = 'rel'; fx.size = X.size;
    } else {
      fx.mode = 'abs'; fx.low = X.low ?? lo; fx.high = X.high ?? hi;
      for (const k of ['low', 'high']) if (!num(fx[k])) err(`${where}: ${k} must be a number`);
      else ctx.checkValue(`${where} ${k}`, p, fx[k]);
      if (p === 'hue' && (X.satLow != null || X.satHigh != null)) {
        if (X.satLow == null || X.satHigh == null) err(`${where}: satLow and satHigh must both be set`);
        else {
          for (const k of ['satLow', 'satHigh']) {
            if (!num(X[k])) err(`${where}: ${k} must be a number`);
            else ctx.checkValue(`${where} ${k}`, 'sat', X[k]);
          }
          fx.satLow = X.satLow;
          fx.satHigh = X.satHigh;
        }
      }
    }
  }
  // A bus recipe given no targets is an unassigned template (new shows start with six); the engine flags it when
  // started. Warn when targets were given and none landed, or for any show FX.
  if (!fx.fixtures.length && !(ctx.busRecipe && !tlist.length)) warn(`${where}: touches no fixtures`);
  fx.pos = positions(fx.fixtures, fx.order, fx.seed);
  fx.index = Object.fromEntries(fx.fixtures.map((f, i) => [f, i]));
  return fx;
}

function pct(v, where, err) {
  if (!(num(v) && v >= 0 && v <= 100)) { err(`${where} must be 0..100 %`); return 0; }
  return v / 100;
}

// Where each fixture sits along the spread, 0..1 (its phase lags by pos * spread).
export function positions(list, order, seed = 1) {
  const n = list.length, out = {};
  if (n === 0) return out;
  if (order === 'random') {
    const idx = [...Array(n).keys()];
    for (let i = n - 1; i > 0; i--) {
      const j = hash32(seed, 0, i) % (i + 1);
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    idx.forEach((from, rank) => { out[list[from]] = rank / n; });
    return out;
  }
  if (order === 'out' || order === 'in') {
    const d = list.map((_, i) => Math.floor(Math.abs(i - (n - 1) / 2)));
    const m = Math.max(0, ...d);
    list.forEach((f, i) => { out[f] = (order === 'out' ? d[i] : m - d[i]) / (m + 1); });
  } else list.forEach((f, i) => { out[f] = (order === 'reverse' ? n - 1 - i : i) / n; });
  return out;
}

function sequence(n, direction) {
  const fw = [...Array(n).keys()];
  if (direction === 'reverse') return fw.reverse();
  if (direction === 'bounce' && n > 2) return [...fw, ...fw.slice(1, -1).reverse()];
  return fw;
}

// The step order for one pass of a random chase: a shuffle per pass, never the same step twice in a row.
function shuffled(n, seed, pass) {
  const raw = p => {
    const a = [...Array(n).keys()];
    for (let i = n - 1; i > 0; i--) { const j = hash32(seed, p, i) % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  const a = raw(pass);
  if (n > 2 && a[0] === raw(pass - 1)[n - 1]) [a[0], a[1]] = [a[1], a[0]];
  return a;
}

// ---- rate and phase ----
export function rateHz(X, rate = X.rate) {
  if (rate?.hz != null) return rate.hz;
  if (rate?.period != null) return 1 / rate.period;
  if (rate?.bpm != null) return rate.bpm / 60 / (X.type === 'chase' ? X.cycleWeight : 1);
  return 1;
}
export const fxCycles = (inst, now) => inst.anchor.cycles + inst.anchor.hz * (now - inst.anchor.at) / 1000;
// A new anchor at now: the phase carries on, at the new rate.
export const reanchor = (inst, now, hz) => ({ at: now, cycles: fxCycles(inst, now), hz });

// ---- level: fades in on start, out on stop (or when its duration runs out) ----
// inst = { fx, at, p0, rel, anchor, rate? }  rate: a live override ({ hz | bpm | period }) from RATE.
export function fxReleaseAt(X, inst) {
  if (inst.rel != null) return inst.rel;
  if (X?.duration != null) return inst.at + ((1 - (inst.p0 || 0)) * X.in + X.duration) * 1000;
  return null;
}
export function fxLevel(X, inst, now) {
  const p0 = inst.p0 || 0;
  const pin = t => p0 + (1 - p0) * progress(t, inst.at, (1 - p0) * X.in);
  const r = fxReleaseAt(X, inst);
  if (r == null || now < r) return pin(now);
  return pin(r) * (1 - progress(now, r, X.out));
}
export function fxDone(X, inst, now) {
  if (!X) return true;
  const r = fxReleaseAt(X, inst);
  return r != null && now >= r && progress(now, r, X.out) >= 1;
}
export const fxOrder = (show, list) => [...list].sort((a, b) =>
  (show.fx[a.fx]?.priority ?? 0) - (show.fx[b.fx]?.priority ?? 0) || a.at - b.at);

// ---- values ----
function mapShape(X, p, s, under) {
  if (X.mode === 'abs') {
    if (p === 'hue') return ((X.low + (X.high - X.low) * s) % 360 + 360) % 360; // 0..360 goes all the way round
    return lerpParam(p, X.low, X.high, s); // CCT in mireds
  }
  const v = under + X.size * (2 * s - 1);
  if (p === 'hue') return (v % 360 + 360) % 360;
  const [lo, hi] = rangeOf(p);
  return clamp(v, lo, hi);
}

// The value an FX asks of one fixture's parameter now (before its own level), or undefined to leave it.
function stepMaps(show, X, entryValue) {
  return X.steps.map(s => {
    const m = {};
    for (const e of s.entries) { const v = entryValue(show, e); if (v != null) (m[e.f] ||= {})[e.p] = v; }
    return m;
  });
}

// Apply running FX to a state { fixture: { param: value, _cm } }, in priority then start order (a later FX on the
// same parameter wins, and a relative one moves what the one before it left).
export function applyFx(show, state, insts, now, entryValue) {
  for (const inst of fxOrder(show, insts)) {
    const X = show.fx[inst.fx];
    if (!X) continue;
    const k = fxLevel(X, inst, now);
    if (k <= 0) continue;
    const c = fxCycles(inst, now);
    const sp = X.spread / 100;
    const write = (f, p, v) => {
      const st = state[f] ||= {};
      const u = st[p] ?? 0;
      st[p] = k >= 1 ? v : lerpParam(p, u, v, k);
      const cm = cmOf(p);
      if (cm) st._cm = cm;
    };
    if (X.type === 'chase') {
      const maps = stepMaps(show, X, entryValue);
      const n = X.steps.length;
      for (const f of X.fixtures) {
        const ps = X.params[f];
        if (!ps) continue;
        const F = show.fixtures[f];
        const cf = c - X.pos[f] * sp;
        const pass = Math.floor(cf);
        let cur, prev, u;
        if (X.direction === 'random') {
          const x = frac(cf) * n, j = Math.floor(x);
          const seq = shuffled(n, X.seed, pass);
          cur = seq[j]; u = x - j;
          prev = j > 0 ? seq[j - 1] : shuffled(n, X.seed, pass - 1)[n - 1];
          if (pass === 0 && j === 0) prev = -1;
        } else {
          let x = frac(cf) * X.cycleWeight, j = 0;
          while (j < X.seq.length - 1 && x >= X.steps[X.seq[j]].weight) { x -= X.steps[X.seq[j]].weight; j++; }
          cur = X.seq[j]; u = Math.min(1, x / X.steps[cur].weight);
          prev = j > 0 ? X.seq[j - 1] : X.seq[X.seq.length - 1];
          if (pass === 0 && j === 0) prev = -1; // the first step fades from what is under the FX
        }
        const fd = X.steps[cur].fade ?? X.fade;
        const kk = fd > 0 ? Math.min(1, u / fd) : 1;
        for (const p of ps) {
          if (!F.params.has(p)) continue;
          const under = state[f]?.[p] ?? 0;
          const b = maps[cur][f]?.[p] ?? under;
          const a = prev < 0 ? under : maps[prev][f]?.[p] ?? under;
          write(f, p, lerpParam(p, a, b, kk));
        }
      }
      continue;
    }
    const p = X.param;
    for (const f of X.fixtures) {
      if (!show.fixtures[f].params.has(p)) continue;
      const under = state[f]?.[p] ?? 0;
      const cf = c - X.pos[f] * sp;
      let s;
      if (X.type === 'wave') s = shapeAt(X.shape, frac(cf));
      else {
        const b = Math.floor(cf), u = cf - b, i = X.index[f];
        const r1 = hash01(X.seed, i, b);
        s = X.smooth > 0 && u < X.smooth ? hash01(X.seed, i, b - 1) + (r1 - hash01(X.seed, i, b - 1)) * (u / X.smooth) : r1;
      }
      write(f, p, mapShape(X, p, s, under));
      if (p === 'hue' && X.satLow != null && X.satHigh != null && show.fixtures[f].params.has('sat')) {
        write(f, 'sat', lerpParam('sat', X.satLow, X.satHigh, s));
      }
    }
  }
}
