// QLX look engine: live effects bus (chase / pulse / wash overlay).
//
// Distinct from show FX (show.fx / M3): recipes live under effectsBus.recipes in the show file;
// running instances and FXGM live in runtime per space. FXGM → 0 or BUS OFF kills the bus without
// touching the base look, cue list, or main GM intent.
//
// SPEC: docs/design/2026-12-10-live-effects-bus.md
// Generators reuse the show FX layer (wave / chase / random) in fx.js:
//   pulse → wave, wash → wave (colour), chase → chase (random allowed as type override).
import {
  compileFx, applyFx, fxLevel, fxDone, fxReleaseAt, rateHz, reanchor, fxOrder,
} from './fx.js';
import { lerpParam, progress } from './params.js';

export const BUS_KINDS = ['pulse', 'wash', 'chase'];
export const kindToFxType = kind => (kind === 'chase' ? 'chase' : 'wave');

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const num = v => typeof v === 'number' && Number.isFinite(v);

export function recipeFxDefaults(kind) {
  if (kind === 'chase') {
    return { type: 'chase', steps: [{ intensity: 100 }, { intensity: 0 }], period: 1, fade: 20, spread: 100 };
  }
  if (kind === 'wash') {
    return { type: 'wave', param: 'hue', shape: 'sine', low: 0, high: 360, period: 30, spread: 0 };
  }
  return { type: 'wave', param: 'intensity', shape: 'sine', size: 30, period: 1, spread: 100 };
}

function resolveKind(raw) {
  if (BUS_KINDS.includes(raw.kind)) return raw.kind;
  if (raw.type === 'chase') return 'chase';
  if (raw.param && ['hue', 'sat', 'cct', 'x', 'y'].includes(raw.param)) return 'wash';
  return 'pulse';
}

// Compile one bus recipe. Same helpers as compileFx (from show.js).
export function compileRecipe(id, raw, ctx) {
  const { err } = ctx;
  const where = `Bus recipe ${id}`;
  if (!isObj(raw)) { err(`${where}: expected an object`); return null; }
  if (raw.kind != null && !BUS_KINDS.includes(raw.kind)) {
    err(`${where}: kind must be pulse, wash or chase`);
    return null;
  }
  const busKind = resolveKind(raw);
  const defaults = recipeFxDefaults(busKind);
  const type = raw.type && ['wave', 'chase', 'random'].includes(raw.type)
    ? raw.type
    : kindToFxType(busKind);
  const merged = { ...defaults, ...raw, type, space: raw.space };
  if (raw.bpm != null || raw.rate != null) delete merged.period;
  if (raw.period != null) { delete merged.bpm; delete merged.rate; }
  if (raw.low != null || raw.high != null) delete merged.size;
  if (raw.size != null) {
    delete merged.low;
    delete merged.high;
  }
  const fx = compileFx(id, merged, { ...ctx, busRecipe: true });
  if (!fx) return null;
  const merge = raw.merge ?? (busKind === 'pulse' ? 'htp' : 'ltp');
  if (!['ltp', 'htp'].includes(merge)) err(`${where}: merge must be ltp or htp`);
  const level = raw.level == null ? 1 : raw.level;
  if (!(num(level) && level >= 0 && level <= 1)) err(`${where}: level must be 0..1`);
  return {
    ...fx,
    kind: busKind,
    merge,
    clearBusOnCueGo: !!raw.clearBusOnCueGo,
    level: num(level) && level >= 0 && level <= 1 ? level : 1,
  };
}

// The recipe editor's edit ({ op: 'recipe', id, recipe | null }): one recipe written whole, or deleted. The engine
// reloads the show from the result, so a bad recipe is refused with the compiler's message and nothing changes.
export function recipeEdit(doc, cmd) {
  const next = structuredClone(doc);
  const bus = next.effectsBus = isObj(next.effectsBus) ? next.effectsBus : {};
  const recipes = bus.recipes = isObj(bus.recipes) ? bus.recipes : {};
  const word = String(cmd.recipe?.name || recipes[cmd.id]?.name || cmd.id).toUpperCase();
  if (cmd.recipe === null) {
    if (!isObj(recipes[cmd.id])) return { ok: false, message: `NO RECIPE ${String(cmd.id).toUpperCase()}` };
    delete recipes[cmd.id];
    return { ok: true, doc: next, message: `DELETED RECIPE ${word}` };
  }
  const isNew = !isObj(recipes[cmd.id]);
  recipes[cmd.id] = structuredClone(cmd.recipe);
  return { ok: true, doc: next, message: `${isNew ? 'RECORDED' : 'UPDATED'} RECIPE ${word}` };
}

// FXGM now (0..100). Blackout is the main GM's business: the bus goes dark with the stage there, not here.
export function fxgmLevel(rt, now) {
  const g = rt?.fxgm;
  if (!g) return 100;
  return lerpParam('intensity', g.from ?? g.level, g.level, progress(now, g.at ?? 0, g.time ?? 0));
}

export {
  fxLevel as busInstLevel,
  fxDone as busDone,
  fxReleaseAt as busReleaseAt,
  rateHz as busRateHz,
  reanchor as busReanchor,
};

const snap = st => Object.fromEntries(Object.entries(st).map(([f, v]) => [f, { ...v }]));

// Apply running bus instances after show FX. Effective write level =
//   fx in/out level × instance.level × (FXGM / 100)
// so FXGM 0 restores the pre-bus look while instances stay armed.
export function applyBus(show, state, insts, now, entryValue, fxgmPct = 100) {
  if (!insts?.length || fxgmPct <= 0) return;
  const recipes = show.effectsBus?.recipes;
  if (!recipes) return;
  const fakeShow = { fx: recipes, fixtures: show.fixtures, presets: show.presets };
  const list = insts
    .filter(i => recipes[i.recipe])
    .map(i => ({ ...i, fx: i.recipe }));
  for (const inst of fxOrder(fakeShow, list)) {
    const R = recipes[inst.recipe];
    const scale = (inst.level ?? R.level ?? 1) * (fxgmPct / 100);
    if (scale <= 0) continue;
    const before = snap(state);
    applyFx(fakeShow, state, [inst], now, entryValue);
    if (scale >= 1 - 1e-12) continue;
    // applyFx wrote lerp(pre, target, k). Blending back by `scale` yields lerp(pre, target, k*scale).
    for (const [f, st] of Object.entries(state)) {
      const prev = before[f] || {};
      for (const [p, v] of Object.entries(st)) {
        if (p === '_cm') continue;
        const u = prev[p] ?? 0;
        if (Math.abs(v - u) < 1e-12) continue;
        st[p] = lerpParam(p, u, v, scale);
      }
      if (st._cm == null && prev._cm != null) st._cm = prev._cm;
    }
  }
}

export function busStatusRow(R, inst, now, fxgmPct) {
  const fade = fxLevel(R, inst, now);
  const lvl = Math.round(fade * (inst.level ?? R.level ?? 1) * (fxgmPct / 100) * 100);
  return {
    id: inst.id,
    recipe: inst.recipe,
    kind: R.kind,
    level: lvl,
    hz: Math.round(inst.anchor.hz * 1000) / 1000,
    ...(inst.rate ? { rate: inst.rate } : {}),
  };
}
