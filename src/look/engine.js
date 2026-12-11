// QLX look engine: runtime state and the commands that change it. Pure JavaScript, no Node imports.
//
// The runtime state is small and plain JSON (which look is up and since when, which overlays, GM, safe), so it
// can be saved, shown and copied to the standby. Fades are worked out from it by resolve.js at any time.
//
// Commands: one shape for triggers, the command line, OSC and the panel. The list is in commands.js.
// Changes to the show file (record, update, delete, copy, label, fields) need no PIN (AC, Dec 6): the Setup PIN
// guards config, triggers, TSL, universes and patch on the server.
import { checkCommand, needsSetup } from './commands.js';
import { loadShow } from './show.js';
import { baseState, baseDuration, resolve, resolveSpace, overlayLevel, overlayDone, overlayReleaseAt, gmLevel, programmerOnStage, layerValue, layerOutDone } from './resolve.js';
import { expandTargets } from './targets.js';
import { rangeOf, clamp } from './params.js';
import { record, housekeeping, paletteValue, lookChannel } from './program.js';
import { configEdit, homeEdit, placeEdit } from './config.js';
import { fxLevel, fxDone, fxReleaseAt, rateHz, reanchor } from './fx.js';
import {
  fxgmLevel, busDone, busReleaseAt, busRateHz, busReanchor, busInstLevel, busStatusRow, recipeEdit,
} from './bus.js';
import { findTalent, findPosition } from './talent.js';

// Release an overlay instance now, or when it was already going to (a hit past its hold keeps fading out).
const releaseInst = (O, i, now) => { if (i.rel == null) i.rel = Math.min(now, (O && overlayReleaseAt(O, i)) ?? now); };
// A fade still running, for the progress fill on the button that started it (AC, Dec 6): { ms, left } in ms.
const running = (start, ms, now, extra) => { const left = Math.round(start + ms - now); return ms > 0 && left > 0 ? { ms: Math.round(ms), left, ...extra } : undefined; };
const opt = (k, v) => (v ? { [k]: v } : {});
const layerRun = (O, inst, release, now) => {
  if (!O) return undefined;
  const p0 = inst.p0 || 0, r = release(O, inst), inMs = (1 - p0) * (O.in || 0) * 1000;
  if (O.hit && inst.rel == null) return running(inst.at, inMs + (O.hit.hold || 0) * 1000 + (O.out || 0) * 1000, now, { dir: 'hit' });
  if (r == null || now < r) return running(inst.at, inMs, now, { dir: 'in' });
  return running(r, (O.out || 0) * 1000, now, { dir: 'out' });
};
const releaseFx = (X, i, now) => { if (i.rel == null) i.rel = Math.min(now, (X && fxReleaseAt(X, i)) ?? now); };
const releaseBus = (R, i, now) => { if (i.rel == null) i.rel = Math.min(now, (R && busReleaseAt(R, i)) ?? now); };

// prev: the base look before the last TAKE or RELEASE ({ look: id | null }), for BACK. null: nothing to go back to.
// fx: running FX instances { fx, at, p0, rel, anchor: { at, cycles, hz }, rate? } (see fx.js).
// bus: live effects-bus instances { id, recipe, at, p0, rel, anchor, rate?, level? }; fxgm: effects grand master.
const blankSpace = () => ({
  base: null, prev: null, overlays: [], fx: [], bus: [], busSeq: 0, fxgm: null,
  manual: [], programmer: [], talentAssign: {}, talentRecent: {}, onAir: false, gm: null, blackout: false, safe: false,
});
const fail = message => ({ ok: false, message });
const up = s => String(s).toUpperCase();
const recipesOf = show => show.effectsBus?.recipes || {};

export class LookEngine {
  // doc: the show document the compiled show came from (loadShow(...).doc). Without it the show can't be edited.
  // onShowChange(doc, warnings): called after every accepted edit, to save the file.
  // logContext(): who sent the command being logged ({ ip, operator, … }) or nothing; kept on the entry as who.
  constructor(show, { now = () => Date.now(), onLog = null, logSize = 500, doc = null, onShowChange = null, logContext = null } = {}) {
    this.show = show;
    this.doc = doc;
    this.onShowChange = onShowChange;
    this.now = now;
    this.onLog = onLog;
    this.logContext = logContext;
    this.logSize = logSize;
    this.log = [];
    this.runtime = { seq: 0, spaces: {} };
    // UNDO / REDO (AC, Dec 6): the show document before each edit. Never playback (BACK undoes a TAKE).
    this.undoStack = []; this.redoStack = [];
    for (const id of Object.keys(show.spaces)) this.runtime.spaces[id] = blankSpace();
  }

  // ---- state ----
  rt(space) { return this.runtime.spaces[space]; }
  state() { return structuredClone(this.runtime); }
  // Take over a saved or replicated state (a restart, or the standby taking the lead). Stale records are refused.
  loadState(st) {
    if (!st || typeof st !== 'object' || !st.spaces) return false;
    if ((st.seq ?? 0) < this.runtime.seq) return false;
    const next = { seq: st.seq ?? 0, spaces: {} };
    for (const id of Object.keys(this.show.spaces)) next.spaces[id] = { ...blankSpace(), ...(st.spaces[id] || {}) };
    this.runtime = structuredClone(next);
    this._dropMissing();
    return true;
  }
  // A new show file (reload after an edit). What is up stays up where it still exists.
  setShow(show) {
    this.show = show;
    // A running FX whose rate changed in the show file carries on from where it is, at the new rate (no jump).
    const now = this.now();
    for (const rt of Object.values(this.runtime.spaces)) for (const i of rt.fx || []) {
      const X = show.fx[i.fx];
      if (X && !i.rate && Math.abs(rateHz(X) - i.anchor.hz) > 1e-9) i.anchor = reanchor(i, now, rateHz(X));
    }
    for (const id of Object.keys(show.spaces)) this.runtime.spaces[id] ||= blankSpace();
    for (const id of Object.keys(this.runtime.spaces)) if (!show.spaces[id]) delete this.runtime.spaces[id];
    this._dropMissing();
    this.runtime.seq++;
  }
  _dropMissing() {
    for (const [sid, rt] of Object.entries(this.runtime.spaces)) {
      if (rt.base?.look && !this.show.looks[rt.base.look]) rt.base = { ...rt.base, look: null };
      if (rt.prev?.look && !this.show.looks[rt.prev.look]) rt.prev = null;
      rt.overlays = rt.overlays.filter(i => this.show.overlays[i.overlay]);
      rt.fx = (rt.fx || []).filter(i => this.show.fx[i.fx]?.space === sid);
      rt.bus = (rt.bus || []).filter(i => recipesOf(this.show)[i.recipe]?.space === sid);
      // Layer entries whose fixture, parameter or palette has gone.
      const ok = e => this.show.fixtures[e.f]?.params.has(e.p) && (typeof e.v === 'number' || this.show.presets[e.v?.preset]?.values[e.f]?.[e.p] != null);
      rt.manual = (rt.manual || []).filter(ok);
      rt.programmer = (rt.programmer || []).filter(ok);
    }
  }

  // ---- output ----
  // opts.preview: the stage map, where the programmer shows even on air.
  resolved(now = this.now(), opts) { return resolve(this.show, this.runtime, now, opts); }
  // Drop hits, released overlays and timed take-outs that have finished. Output is the same either way; this keeps
  // the state short.
  tick(now = this.now()) {
    let changed = false;
    for (const rt of Object.values(this.runtime.spaces)) {
      for (const layer of ['manual', 'programmer']) {
        const list = rt[layer] || [], kept = list.filter(e => !layerOutDone(e, now));
        if (kept.length !== list.length) { rt[layer] = kept; changed = true; }
      }
      const keep = rt.overlays.filter(i => !overlayDone(this.show.overlays[i.overlay], i, now));
      if (keep.length !== rt.overlays.length) { rt.overlays = keep; changed = true; }
      const fx = (rt.fx || []).filter(i => !fxDone(this.show.fx[i.fx], i, now));
      if (fx.length !== (rt.fx || []).length) { rt.fx = fx; changed = true; }
      const bus = (rt.bus || []).filter(i => !busDone(recipesOf(this.show)[i.recipe], i, now));
      if (bus.length !== (rt.bus || []).length) { rt.bus = bus; changed = true; }
    }
    if (changed) this.runtime.seq++;
    return changed;
  }

  // What each space is doing, for a status page or a log line.
  status(now = this.now()) {
    const out = {};
    for (const [id, rt] of Object.entries(this.runtime.spaces)) {
      out[id] = {
        look: rt.base?.look ?? null,
        overlays: rt.overlays.map(i => ({ overlay: i.overlay, level: Math.round(overlayLevel(this.show.overlays[i.overlay], i, now) * 100), ...opt('run', layerRun(this.show.overlays[i.overlay], i, overlayReleaseAt, now)) })).filter(o => o.level > 0 || o.run?.dir === 'in' || o.run?.dir === 'hit'),
        fx: (rt.fx || []).filter(i => this.show.fx[i.fx]).map(i => ({ fx: i.fx, level: Math.round(fxLevel(this.show.fx[i.fx], i, now) * 100),
          hz: Math.round(i.anchor.hz * 1000) / 1000, ...(i.rate ? { rate: i.rate } : {}), ...opt('run', layerRun(this.show.fx[i.fx], i, fxReleaseAt, now)) })).filter(o => o.level > 0 || o.run?.dir === 'in'),
        bus: (rt.bus || []).filter(i => recipesOf(this.show)[i.recipe]).map(i => {
          const R = recipesOf(this.show)[i.recipe];
          const row = busStatusRow(R, i, now, fxgmLevel(rt, now));
          return { ...row, ...opt('run', layerRun(R, i, busReleaseAt, now)) };
        }).filter(o => o.level > 0 || o.run?.dir === 'in'),
        fxgm: Math.round(fxgmLevel(rt, now)),
        ...opt('fade', rt.base && running(rt.base.at, baseDuration(this.show, this.show.spaces[id], rt.base) * 1000, now, { look: rt.base.look ?? null, via: rt.base.via || 'take' })),
        gm: Math.round(gmLevel(rt, now)), blackout: rt.blackout, safe: rt.safe, onAir: !!rt.onAir,
        manual: rt.manual.filter(e => !e.out).length, programmer: rt.programmer.filter(e => !e.out).length,
        programmerFixtures: new Set(rt.programmer.filter(e => !e.out).map(e => e.f)).size, onStage: programmerOnStage(rt),
        talentAssign: { ...(rt.talentAssign || {}) }, talentRecent: { ...(rt.talentRecent || {}) },
      };
    }
    return out;
  }

  // ---- commands ----
  // Every change comes through here and lands in the trigger log with the input that sent it.
  // setup: the caller has checked the Setup PIN. Only Setup edits (op config: patch, universes, TSL, triggers,
  // output) need it; nothing a command line, a trigger or a playback button sends does.
  exec(cmd, { input = null, by = null, setup = false } = {}) {
    const at = this.now();
    let r;
    const problem = checkCommand(this.show, cmd);
    if (problem) r = { ok: false, message: problem.toUpperCase() };
    else if (needsSetup(cmd) && !setup) r = { ok: false, message: 'SETUP PIN' };
    else {
      this._setup = setup;
      try { r = this._run(cmd, at); } catch (e) { r = { ok: false, message: String(e.message || e).toUpperCase() }; }
      if (r.ok && !r.ignored) this.runtime.seq++;
    }
    this._log({ at, input: input ?? `${cmd?.op ?? '?'}`, by: by ?? cmd?.by ?? cmd?.source ?? 'api', cmd, ok: r.ok, message: r.message });
    return r;
  }
  _log(e) {
    const who = e.who === undefined ? this.logContext?.() : null;
    if (who) e.who = who;
    this.log.push(e);
    if (this.log.length > this.logSize) this.log.splice(0, this.log.length - this.logSize);
    this.onLog?.(e);
  }
  _spaces(space) { return space === 'all' ? Object.keys(this.runtime.spaces) : [space]; }

  _run(cmd, now) {
    switch (cmd.op) {
      case 'fire': return this._fire(cmd.look, now, cmd.fade);
      case 'overlay': return cmd.on === false ? this._overlayOff(cmd.overlay, now) : this._overlayOn(cmd.overlay, now);
      case 'release': for (const s of this._spaces(cmd.space)) this._release(s, now); return { ok: true, message: `RELEASED ${String(cmd.space).toUpperCase()}` };
      case 'back': return this._back(cmd, now);
      case 'fx': return cmd.on === false ? this._fxOff(cmd, now) : this._fxOn(cmd.fx, now);
      case 'fxrate': return this._fxRate(cmd, now);
      case 'bus': return cmd.on === false ? this._busOff(cmd, now) : this._busOn(cmd, now);
      case 'fxgm':
        for (const s of this._spaces(cmd.space)) {
          const rt = this.rt(s);
          rt.fxgm = { from: fxgmLevel(rt, now), level: cmd.level, at: now, time: cmd.time ?? 0 };
        }
        return { ok: true, message: `FXGM ${cmd.level} ${String(cmd.space).toUpperCase()}` };
      case 'buskill': return this._busKill(cmd, now);
      case 'panic': for (const s of this._spaces(cmd.space)) this.rt(s).safe = cmd.on !== false; return { ok: true, message: `SAFE ${cmd.on === false ? 'OFF' : 'ON'} ${String(cmd.space).toUpperCase()}` };
      case 'gm':
        for (const s of this._spaces(cmd.space)) { const rt = this.rt(s); rt.gm = { from: gmLevel({ gm: rt.gm }, now), level: cmd.level, at: now, time: cmd.time ?? 0 }; }
        return { ok: true, message: `GM ${cmd.level} ${String(cmd.space).toUpperCase()}` };
      case 'blackout': for (const s of this._spaces(cmd.space)) this.rt(s).blackout = cmd.on !== false; return { ok: true, message: `BLACKOUT ${cmd.on === false ? 'OFF' : 'ON'} ${String(cmd.space).toUpperCase()}` };
      case 'onair': for (const s of this._spaces(cmd.space)) this.rt(s).onAir = !!cmd.on; return { ok: true, message: `${cmd.on ? 'ON AIR' : 'OFF AIR'} ${up(cmd.space)}` };
      case 'talent': return this._talent(cmd);
      case 'set': return this._set(cmd, now);
      case 'clear': return this._clear(cmd, now);
      case 'record': case 'delete': case 'copy': case 'label': case 'fields': case 'config': case 'home': case 'palvalue': case 'lookchannel': case 'lookchannels': case 'move': case 'place': case 'recipe': return this._edit(cmd, now);
      case 'undo': return this._undo(this.undoStack, this.redoStack, 'UNDONE', 'NOTHING TO UNDO');
      case 'redo': return this._undo(this.redoStack, this.undoStack, 'REDONE', 'NOTHING TO REDO');
    }
    throw new Error(`unknown op ${cmd.op}`);
  }

  // The base layer as it is right now, frozen, so the next fade starts exactly there.
  _snapshot(space, now) { return baseState(this.show, this.show.spaces[space], this.rt(space).base, now); }

  _fire(lookId, now, fade) {
    const L = this.show.looks[lookId];
    const rt = this.rt(L.space);
    rt.prev = { look: rt.base?.look ?? null };
    rt.base = { look: lookId, at: now, from: this._snapshot(L.space, now), via: 'take', ...(fade != null ? { fade } : {}) };
    // MANUAL is a quick fix for the look that was up; a new look clears it unless the space keeps it.
    if (this.show.spaces[L.space].manualOnTake !== 'keep') rt.manual = [];
    // FX are a layer and run on over the new look, except those set to stop on a TAKE.
    for (const i of rt.fx) { const X = this.show.fx[i.fx]; if (X?.stopOnTake) releaseFx(X, i, now); }
    return { ok: true, message: `TAKE ${L.name.toUpperCase()}` };
  }

  _release(space, now) {
    const rt = this.rt(space);
    rt.prev = { look: rt.base?.look ?? null };
    rt.base = { look: null, at: now, from: this._snapshot(space, now), via: 'release' };
    for (const i of rt.overlays) releaseInst(this.show.overlays[i.overlay], i, now);
    for (const i of rt.fx) releaseFx(this.show.fx[i.fx], i, now);
    rt.manual = [];
    rt.programmer = [];
  }

  // BACK: un-take. The look that was up before the last TAKE or RELEASE comes back over the space's backFade
  // (an operator setting, 2 s when unset; AC 2026-12-06), or TIME when typed;
  // overlays, MANUAL and the programmer stay as they are. Going back swaps the two, so BACK again returns.
  _back(cmd, now) {
    const spaces = this._spaces(cmd.space).filter(s => this.rt(s).prev);
    if (!spaces.length) return fail('NOTHING TO GO BACK TO');
    const names = [];
    for (const s of spaces) {
      const rt = this.rt(s), to = rt.prev.look;
      rt.prev = { look: rt.base?.look ?? null };
      rt.base = { look: to, at: now, from: this._snapshot(s, now), via: 'back', fade: cmd.fade ?? this.show.spaces[s].backFade ?? 2 };
      names.push(to ? this.show.looks[to].name.toUpperCase() : `HOME ${up(s)}`);
    }
    return { ok: true, message: `BACK TO ${names.join(', ')}` };
  }

  // ---- programming ----
  // Type values into a space's programmer or MANUAL. Only fixtures that have the parameter take it; a palette
  // reference only lands where the palette holds a value. Point nudges, proportional adjustments and fades start
  // from the same resolved snapshot.
  _set(cmd, now) {
    const show = this.show;
    const { fixtures, errors } = expandTargets(show, null, cmd.targets);
    if (errors.length) return fail(errors[0]);
    if (!fixtures.length) return fail('NOTHING SELECTED');
    // A channel lives in its own space. The bar's space is not which fixtures the line may touch.
    const by = new Map();
    for (const f of fixtures) {
      const sp = show.fixtures[f].space;
      if (!by.has(sp)) by.set(sp, []);
      by.get(sp).push(f);
    }
    const addsOf = (sp, fx) => {
      const rt = this.rt(sp), S = show.spaces[sp];
      const under = cmd.layer === 'programmer' ? rt : { ...rt, programmer: [] };
      const cur = resolveSpace(show, S, under, now, { preview: true, masters: false, fx: false });
      const adds = [];
      for (const f of fx) {
        const F = show.fixtures[f];
        for (const [p, v] of Object.entries(cmd.values || {})) {
          if (!F.params.has(p)) continue;
          const [lo, hi] = rangeOf(p);
          if (typeof v === 'number') adds.push({ f, p, v: clamp(v, lo, hi) });
          else if (Object.hasOwn(v, 'relPercent')) {
            const factor = Math.max(0, 1 + v.relPercent / 100);
            adds.push({ f, p, v: clamp((cur[f]?.[p] ?? 0) * factor, lo, hi) });
          }
          else if (v.rel != null) adds.push({ f, p, v: clamp((cur[f]?.[p] ?? 0) + v.rel, lo, hi) });
          else if (show.presets[v.preset]?.values[f]?.[p] != null) adds.push({ f, p, v: { preset: v.preset } });
        }
        for (const id of cmd.presets || []) for (const p of Object.keys(show.presets[id].values[f] || {})) {
          if (F.params.has(p)) adds.push({ f, p, v: { preset: id } });
        }
      }
      return { rt, cur, adds };
    };
    let n = 0;
    for (const [sp, fx] of by) {
      const { rt, cur, adds } = addsOf(sp, fx);
      if (!adds.length) continue;
      let list = rt[cmd.layer];
      for (const a of adds) {
        const e = { ...a, at: now };
        if (cmd.time != null) { e.from = cur[a.f]?.[a.p] ?? 0; e.t = cmd.time; }
        list = list.filter(x => !(x.f === a.f && x.p === a.p));
        list.push(e);
      }
      rt[cmd.layer] = list;
      n += new Set(adds.map(a => a.f)).size;
    }
    if (!n) {
      const what = [...Object.keys(cmd.values || {}), ...(cmd.presets || [])].map(up).join(' ');
      return fail(`NO ${what} IN SELECTION`);
    }
    return { ok: true, message: `${up(cmd.layer)} ${n} FIXTURE${n > 1 ? 'S' : ''}` };
  }

  // Empty a layer, or take some fixtures out of it. With release, the only way out of the programmer.
  // With a time (GROUP keys AT TIME 3) each entry fades from what it shows now to what is underneath, then goes.
  _clear(cmd, now) {
    if (!cmd.targets?.length) { this.rt(cmd.space)[cmd.layer] = []; return { ok: true, message: `CLEARED ${up(cmd.layer)}` }; }
    const { fixtures, errors } = expandTargets(this.show, null, cmd.targets);
    if (errors.length) return fail(errors[0]);
    const by = new Map();
    for (const f of fixtures) {
      const sp = this.show.fixtures[f].space;
      if (!by.has(sp)) by.set(sp, []);
      by.get(sp).push(f);
    }
    const timed = cmd.time != null && !(typeof cmd.time === 'number' && cmd.time <= 0);
    for (const [sp, fx] of by) {
      const rt = this.rt(sp);
      if (!timed) { rt[cmd.layer] = rt[cmd.layer].filter(e => !fx.includes(e.f)); continue; }
      const under = cmd.layer === 'programmer' ? rt : { ...rt, programmer: [] };
      const cur = resolveSpace(this.show, this.show.spaces[sp], under, now, { preview: true, masters: false, fx: false });
      rt[cmd.layer] = rt[cmd.layer].map(e => (fx.includes(e.f) && !e.out
        ? { f: e.f, p: e.p, v: e.v, out: true, from: cur[e.f]?.[e.p] ?? layerValue(this.show, e, now) ?? 0, at: now, t: cmd.time }
        : e));
    }
    return { ok: true, message: `${up(cmd.layer)} ${fixtures.length} OUT${timed ? ' (FADING)' : ''}` };
  }

  // Show-file edits: worked out on the document, reloaded and checked like a file from disk, then swapped in.
  _edit(cmd, now) {
    if (!this.doc) return fail('SHOW NOT EDITABLE');
    const channelEdit = cmd.op === 'lookchannel' || cmd.op === 'lookchannels';
    // Panel batch re-record uses confirmedOnAir; CLI confirm answers use confirmOnAir.
    if (channelEdit && cmd.confirmOnAir !== true && cmd.confirmedOnAir !== true) {
      const rt = this.rt(cmd.space);
      const live = cmd.kind === 'look' ? rt.base?.look === cmd.id
        : rt.overlays.some(inst => inst.overlay === cmd.id && !overlayDone(this.show.overlays[cmd.id], inst, now));
      if (rt.onAir && live) {
        const item = (cmd.kind === 'look' ? this.show.looks : this.show.overlays)[cmd.id];
        const change = cmd.op === 'lookchannels' ? `SET ${cmd.fixtures.length} CH AT ${cmd.level}%`
          : `${cmd.level === null ? 'REMOVE' : 'SET'} CHANNEL ${up(cmd.fixture)}`;
        const question = `${up(item.name)} IS ON AIR · ${change}?`;
        return { ok: false, message: question, ask: { question, options: [
          { label: 'SAVE ON AIR', cmd: { ...cmd, confirmOnAir: true } },
        ] } };
      }
    }
    const r = cmd.op === 'record' ? record(this.show, this.doc, this.rt(cmd.space), cmd, now)
      : cmd.op === 'config' ? configEdit(this.doc, cmd) : cmd.op === 'home' ? homeEdit(this.doc, cmd) : cmd.op === 'place' ? placeEdit(this.doc, cmd) : cmd.op === 'recipe' ? recipeEdit(this.doc, cmd) : cmd.op === 'palvalue' ? paletteValue(this.show, this.doc, cmd)
      : channelEdit ? lookChannel(this.show, this.doc, cmd) : housekeeping(this.show, this.doc, cmd);
    if (!r.ok) return r;
    const loaded = loadShow(r.doc);
    if (loaded.errors.length) return fail(`REFUSED: ${up(loaded.errors[0])}`);
    this._remember(this.undoStack, { doc: this.doc, label: r.message, setup: needsSetup(cmd) });
    this.redoStack = [];
    this.doc = loaded.doc;
    this.setShow(loaded.show);
    if (r.programmer && cmd.space) this.rt(cmd.space).programmer = r.programmer.filter(e => this.show.fixtures[e.f]);
    this.onShowChange?.(this.doc, loaded.warnings);
    return { ok: true, message: r.message };
  }

  _remember(stack, step) { stack.push(step); if (stack.length > 50) stack.splice(0, stack.length - 50); }
  // One step back (or forward): the show document as it was, checked and swapped in. A Setup edit (patch,
  // universes, triggers) needs the Setup PIN to undo too.
  _undo(from, to, word, none) {
    const step = from[from.length - 1];
    if (!step) return fail(none);
    if (step.setup && !this._setup) return fail('SETUP PIN');
    const loaded = loadShow(step.doc);
    if (loaded.errors.length) return fail(`REFUSED: ${up(loaded.errors[0])}`);
    from.pop();
    this._remember(to, { doc: this.doc, label: step.label, setup: step.setup });
    this.doc = loaded.doc;
    this.setShow(loaded.show);
    for (const id of Object.keys(this.show.spaces)) { const rt = this.rt(id); rt.programmer = (rt.programmer || []).filter(e => this.show.fixtures[e.f]); }
    this.onShowChange?.(this.doc, loaded.warnings);
    return { ok: true, message: `${word}: ${up(step.label || 'EDIT')}` };
  }
  undoInfo() { const u = this.undoStack.at(-1), r = this.redoStack.at(-1); return { undo: u?.label ?? null, redo: r?.label ?? null, steps: this.undoStack.length }; }

  // A whole new show document (IMPORT, RESTORE): checked like a file from disk, refused whole on the first error,
  // else swapped in as an edit is (what is up stays up where it still exists). Another show (OPEN SHOW, RESTORE, a
  // demo) clears UNDO; an import into this show (keepUndo) is one step UNDO can take back.
  replaceDoc(doc, why = 'IMPORT', { keepUndo = false } = {}) {
    const loaded = loadShow(doc);
    if (loaded.errors.length) return fail(`REFUSED: ${up(loaded.errors[0])}`);
    if (keepUndo) { this._remember(this.undoStack, { doc: this.doc, label: why, setup: true }); this.redoStack = []; }
    else { this.undoStack = []; this.redoStack = []; }
    this.doc = loaded.doc;
    this.setShow(loaded.show);
    for (const id of Object.keys(this.show.spaces)) { const rt = this.rt(id); rt.programmer = (rt.programmer || []).filter(e => this.show.fixtures[e.f]); }
    this.onShowChange?.(this.doc, loaded.warnings);
    return { ok: true, message: `${why}: ${Object.keys(this.show.fixtures).length} FIXTURES, ${Object.keys(this.show.looks).length} LOOKS` };
  }

  // The value a layer entry shows now (for a programmer sheet).
  layerValue(e, now = this.now()) { return layerValue(this.show, e, now); }

  _overlayOn(id, now) {
    const O = this.show.overlays[id];
    const rt = this.rt(O.space);
    // An exclusive group: taking one releases the others in it.
    if (O.exclusive) for (const i of rt.overlays) {
      const o = this.show.overlays[i.overlay];
      if (i.overlay !== id && o?.exclusive === O.exclusive) releaseInst(o, i, now);
    }
    const live = rt.overlays.filter(i => i.overlay === id && !overlayDone(O, i, now));
    if (O.hit) {
      const rule = O.hit.retrigger;
      if (live.length && rule === 'ignore') return { ok: true, ignored: true, message: `${O.name.toUpperCase()} ALREADY RUNNING` };
      if (live.length && rule === 'restart') {
        const p0 = Math.max(...live.map(i => overlayLevel(O, i, now)));
        rt.overlays = rt.overlays.filter(i => !live.includes(i));
        rt.overlays.push({ overlay: id, at: now, p0, rel: null });
        return { ok: true, message: `HIT ${O.name.toUpperCase()}` };
      }
      rt.overlays.push({ overlay: id, at: now, p0: 0, rel: null });
      return { ok: true, message: `HIT ${O.name.toUpperCase()}` };
    }
    const on = live.find(i => i.rel == null);
    if (on) return { ok: true, ignored: true, message: `${O.name.toUpperCase()} ALREADY IN` };
    const p0 = live.length ? Math.max(...live.map(i => overlayLevel(O, i, now))) : 0;
    rt.overlays = rt.overlays.filter(i => !live.includes(i));
    rt.overlays.push({ overlay: id, at: now, p0, rel: null });
    return { ok: true, message: `OVERLAY ${O.name.toUpperCase()} IN` };
  }

  // ---- FX ----
  _fxLive(id, now) { const X = this.show.fx[id]; return this.rt(X.space).fx.filter(i => i.fx === id && !fxDone(X, i, now)); }
  _fxOn(id, now) {
    const X = this.show.fx[id];
    const rt = this.rt(X.space);
    if (X.exclusive) for (const i of rt.fx) {
      const o = this.show.fx[i.fx];
      if (i.fx !== id && o?.exclusive === X.exclusive) releaseFx(o, i, now);
    }
    const live = this._fxLive(id, now);
    const run = live.find(i => i.rel == null && !(fxReleaseAt(X, i) != null && fxReleaseAt(X, i) <= now));
    if (run) return { ok: true, ignored: true, message: `FX ${up(X.name)} ALREADY RUNNING` };
    // Started again while fading out: it comes back up from where it got to, on the same phase (no jump).
    const old = live[live.length - 1];
    const p0 = old ? fxLevel(X, old, now) : 0;
    rt.fx = rt.fx.filter(i => !live.includes(i));
    const inst = { fx: id, at: now, p0, rel: null, anchor: old ? old.anchor : { at: now, cycles: 0, hz: rateHz(X) } };
    if (old?.rate) inst.rate = old.rate;
    rt.fx.push(inst);
    return { ok: true, message: `FX ${up(X.name)} ON` };
  }
  _fxOff(cmd, now) {
    // fx: 'all' may target one space or every space (STOP ALL FX → space: 'all').
    const spaces = cmd.fx === 'all' ? this._spaces(cmd.space) : [this.show.fx[cmd.fx].space];
    let hit = 0;
    for (const space of spaces) {
      const rt = this.rt(space);
      const live = rt.fx.filter(i => (cmd.fx === 'all' || i.fx === cmd.fx) && i.rel == null
        && !(fxReleaseAt(this.show.fx[i.fx], i) != null && fxReleaseAt(this.show.fx[i.fx], i) <= now));
      if (!live.length) continue;
      hit++;
      // cut (CLI trailing !): drop them now — no OUT fade. Emergency stop.
      if (cmd.cut) rt.fx = rt.fx.filter(i => !live.includes(i));
      else for (const i of live) releaseFx(this.show.fx[i.fx], i, now);
    }
    const what = cmd.fx === 'all' ? `FX ${up(cmd.space)}` : `FX ${up(this.show.fx[cmd.fx].name)}`;
    if (!hit) return { ok: true, ignored: true, message: `${what} NOT RUNNING` };
    return { ok: true, message: `${what} ${cmd.cut ? 'CUT' : 'OFF'}` };
  }
  // A live rate (tap, BPM from OSC): a new anchor from the current phase, so the FX speeds up or slows down in place.
  _fxRate(cmd, now) {
    const X = this.show.fx[cmd.fx];
    const live = this._fxLive(cmd.fx, now);
    if (!live.length) return fail(`FX ${up(X.name)} NOT RUNNING`);
    const hz = rateHz(X, cmd.rate ?? X.rate);
    for (const i of live) {
      i.anchor = reanchor(i, now, hz);
      if (cmd.rate) i.rate = cmd.rate; else delete i.rate;
    }
    return { ok: true, message: `FX ${up(X.name)} ${cmd.rate ? `RATE ${Math.round(hz * 1000) / 1000} HZ` : 'RATE FROM SHOW'}` };
  }

  // ---- live effects bus ----
  _busLive(recipe, now) {
    const R = recipesOf(this.show)[recipe];
    return this.rt(R.space).bus.filter(i => i.recipe === recipe && !busDone(R, i, now));
  }
  _busOn(cmd, now) {
    const R = recipesOf(this.show)[cmd.recipe];
    const rt = this.rt(R.space);
    rt.bus ||= [];
    if (R.exclusive) for (const i of rt.bus) {
      const o = recipesOf(this.show)[i.recipe];
      if (i.recipe !== cmd.recipe && o?.exclusive === R.exclusive) releaseBus(o, i, now);
    }
    const live = this._busLive(cmd.recipe, now);
    const run = live.find(i => i.rel == null && !(busReleaseAt(R, i) != null && busReleaseAt(R, i) <= now));
    if (run) {
      if (cmd.level != null) { run.level = cmd.level; return { ok: true, message: `BUS ${up(R.name)} LEVEL ${cmd.level}` }; }
      return { ok: true, ignored: true, message: `BUS ${up(R.name)} ALREADY RUNNING` };
    }
    const old = live[live.length - 1];
    const p0 = old ? busInstLevel(R, old, now) : 0;
    rt.bus = rt.bus.filter(i => !live.includes(i));
    rt.busSeq = (rt.busSeq || 0) + 1;
    const inst = {
      id: String(rt.busSeq),
      recipe: cmd.recipe,
      at: now,
      p0,
      rel: null,
      anchor: old ? old.anchor : { at: now, cycles: 0, hz: busRateHz(R) },
      level: cmd.level ?? R.level ?? 1,
    };
    if (old?.rate) inst.rate = old.rate;
    rt.bus.push(inst);
    return { ok: true, message: `BUS ${up(R.name)} ON` };
  }
  _busOff(cmd, now) {
    const spaces = cmd.recipe === 'all' ? this._spaces(cmd.space) : [recipesOf(this.show)[cmd.recipe].space];
    let hit = 0;
    for (const space of spaces) {
      const rt = this.rt(space);
      const live = (rt.bus || []).filter(i => (cmd.recipe === 'all' || i.recipe === cmd.recipe) && i.rel == null
        && !(busReleaseAt(recipesOf(this.show)[i.recipe], i) != null && busReleaseAt(recipesOf(this.show)[i.recipe], i) <= now));
      if (!live.length) continue;
      hit++;
      if (cmd.cut) rt.bus = rt.bus.filter(i => !live.includes(i));
      else for (const i of live) releaseBus(recipesOf(this.show)[i.recipe], i, now);
    }
    const what = cmd.recipe === 'all' ? `BUS ${up(cmd.space)}` : `BUS ${up(recipesOf(this.show)[cmd.recipe].name)}`;
    if (!hit) return { ok: true, ignored: true, message: `${what} NOT RUNNING` };
    return { ok: true, message: `${what} ${cmd.cut ? 'CUT' : 'OFF'}` };
  }
  _busKill(cmd, now) {
    const spaces = cmd.space != null ? this._spaces(cmd.space) : Object.keys(this.runtime.spaces);
    let hit = 0;
    for (const space of spaces) {
      const rt = this.rt(space);
      const before = (rt.bus || []).length;
      rt.bus = (rt.bus || []).filter(i => i.id !== cmd.id && i.recipe !== cmd.id);
      if (rt.bus.length !== before) hit++;
    }
    if (!hit) return { ok: true, ignored: true, message: `BUS ${up(cmd.id)} NOT RUNNING` };
    return { ok: true, message: `KILL BUS ${up(cmd.id)}` };
  }

  _overlayOff(id, now) {
    const O = this.show.overlays[id];
    const rt = this.rt(O.space);
    const live = rt.overlays.filter(i => i.overlay === id && i.rel == null && !(overlayReleaseAt(O, i) != null && overlayReleaseAt(O, i) <= now));
    if (!live.length) return { ok: true, ignored: true, message: `${O.name.toUpperCase()} NOT IN` };
    // A hit still fading in releases from where it got to, not from full.
    for (const i of live) releaseInst(O, i, now);
    return { ok: true, message: `OVERLAY ${O.name.toUpperCase()} OUT` };
  }

  // Assign or clear a talent person on a named position (KD-15). person null/NONE clears.
  _talent(cmd) {
    const S = this.show.spaces[cmd.space];
    if (!S) return fail(`NO SPACE ${up(cmd.space)}`);
    const pos = findPosition(S, cmd.position);
    if (!pos) return fail(`NO POSITION ${up(cmd.position)}`);
    const rt = this.rt(cmd.space);
    rt.talentAssign ||= {};
    rt.talentRecent ||= {};
    const who = cmd.person == null || up(cmd.person) === 'NONE' || cmd.person === '' ? null : findTalent(this.show, cmd.person);
    if (cmd.person && up(cmd.person) !== 'NONE' && cmd.person !== '' && !who) return fail(`NO TALENT ${up(cmd.person)}`);
    if (!who) {
      delete rt.talentAssign[pos.id];
      return { ok: true, message: `TALENT ${up(pos.name)} NONE` };
    }
    rt.talentAssign[pos.id] = who.id;
    const recent = (rt.talentRecent[pos.id] || []).filter(id => id !== who.id);
    recent.unshift(who.id);
    rt.talentRecent[pos.id] = recent.slice(0, 8);
    return { ok: true, message: `TALENT ${up(pos.name)} ${up(who.person.name || who.id)}` };
  }

  // Preview before TAKE (the stage map): what the space would show with this look taken and its fade done, over
  // what is up now (overlays, FX, MANUAL as TAKE would leave it, the programmer as the stage map shows it, GM, safe).
  // Nothing changes; null look previews RELEASE to home.
  preview(space, lookId, now = this.now()) {
    const S = this.show.spaces[space], rt = this.rt(space);
    if (!S || !rt) return null;
    if (lookId && this.show.looks[lookId]?.space !== space) return null;
    const next = structuredClone(rt);
    next.base = { look: lookId || null, at: now - 864e5, from: {} };
    if (!lookId) { next.overlays = []; next.fx = []; next.manual = []; next.programmer = []; }
    else {
      if (S.manualOnTake !== 'keep') next.manual = [];
      next.fx = next.fx.filter(i => !this.show.fx[i.fx]?.stopOnTake);
    }
    return resolveSpace(this.show, S, next, now, { preview: true });
  }

  // Resolved parameters for one space (tests and the SOURCE view).
  space(id, now = this.now(), opts) { return resolveSpace(this.show, this.show.spaces[id], this.rt(id), now, opts); }
}
