// QLX look engine: runtime state and the commands that change it. Pure JavaScript, no Node imports.
//
// The runtime state is small and plain JSON (which look is up and since when, which overlays, GM, safe), so it
// can be saved, shown and copied to the standby. Fades are worked out from it by resolve.js at any time.
//
// Commands (one shape for triggers, the command line, OSC and the panel; see src/commands.js for the rest):
//   { op: 'fire',     space?, look, fade? }          base look up (absolute against home)
//   { op: 'overlay',  space?, overlay, on }          overlay in / out; a hit releases itself
//   { op: 'release',  space | 'all' }                back to home: base, overlays, programmer
//   { op: 'panic',    space | 'all', on? }           safe (work light) on, or off with on: false
//   { op: 'gm',       space | 'all', level, time? }  grand master 0..100, intensity only, under safe
//   { op: 'blackout', space | 'all', on? }
import { checkCommand } from './show.js';
import { baseState, resolve, resolveSpace, overlayLevel, overlayDone, overlayReleaseAt, gmLevel } from './resolve.js';

// Release an overlay instance now, or when it was already going to (a hit past its hold keeps fading out).
const releaseInst = (O, i, now) => { if (i.rel == null) i.rel = Math.min(now, (O && overlayReleaseAt(O, i)) ?? now); };

const blankSpace = () => ({ base: null, overlays: [], programmer: [], gm: null, blackout: false, safe: false });

export class LookEngine {
  constructor(show, { now = () => Date.now(), onLog = null, logSize = 500 } = {}) {
    this.show = show;
    this.now = now;
    this.onLog = onLog;
    this.logSize = logSize;
    this.log = [];
    this.runtime = { seq: 0, spaces: {} };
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
    for (const id of Object.keys(show.spaces)) this.runtime.spaces[id] ||= blankSpace();
    for (const id of Object.keys(this.runtime.spaces)) if (!show.spaces[id]) delete this.runtime.spaces[id];
    this._dropMissing();
    this.runtime.seq++;
  }
  _dropMissing() {
    for (const rt of Object.values(this.runtime.spaces)) {
      if (rt.base?.look && !this.show.looks[rt.base.look]) rt.base = { ...rt.base, look: null };
      rt.overlays = rt.overlays.filter(i => this.show.overlays[i.overlay]);
    }
  }

  // ---- output ----
  resolved(now = this.now()) { return resolve(this.show, this.runtime, now); }
  // Drop hits and released overlays that have finished. Output is the same either way; this keeps the state short.
  tick(now = this.now()) {
    let changed = false;
    for (const rt of Object.values(this.runtime.spaces)) {
      const keep = rt.overlays.filter(i => !overlayDone(this.show.overlays[i.overlay], i, now));
      if (keep.length !== rt.overlays.length) { rt.overlays = keep; changed = true; }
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
        overlays: rt.overlays.map(i => ({ overlay: i.overlay, level: Math.round(overlayLevel(this.show.overlays[i.overlay], i, now) * 100) })).filter(o => o.level > 0),
        gm: Math.round(gmLevel(rt, now)), blackout: rt.blackout, safe: rt.safe, programmer: rt.programmer.length,
      };
    }
    return out;
  }

  // ---- commands ----
  // Every change comes through here and lands in the trigger log with the input that sent it.
  exec(cmd, { input = null, by = null } = {}) {
    const at = this.now();
    let r;
    const problem = checkCommand(this.show, cmd);
    if (problem) r = { ok: false, message: problem.toUpperCase() };
    else {
      try { r = this._run(cmd, at); } catch (e) { r = { ok: false, message: String(e.message || e).toUpperCase() }; }
      if (r.ok && !r.ignored) this.runtime.seq++;
    }
    this._log({ at, input: input ?? `${cmd?.op ?? '?'}`, by: by ?? cmd?.by ?? cmd?.source ?? 'api', cmd, ok: r.ok, message: r.message });
    return r;
  }
  _log(e) {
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
      case 'panic': for (const s of this._spaces(cmd.space)) this.rt(s).safe = cmd.on !== false; return { ok: true, message: `SAFE ${cmd.on === false ? 'OFF' : 'ON'} ${String(cmd.space).toUpperCase()}` };
      case 'gm':
        for (const s of this._spaces(cmd.space)) { const rt = this.rt(s); rt.gm = { from: gmLevel({ gm: rt.gm }, now), level: cmd.level, at: now, time: cmd.time ?? 0 }; }
        return { ok: true, message: `GM ${cmd.level} ${String(cmd.space).toUpperCase()}` };
      case 'blackout': for (const s of this._spaces(cmd.space)) this.rt(s).blackout = cmd.on !== false; return { ok: true, message: `BLACKOUT ${cmd.on === false ? 'OFF' : 'ON'} ${String(cmd.space).toUpperCase()}` };
    }
    throw new Error(`unknown op ${cmd.op}`);
  }

  // The base layer as it is right now, frozen, so the next fade starts exactly there.
  _snapshot(space, now) { return baseState(this.show, this.show.spaces[space], this.rt(space).base, now); }

  _fire(lookId, now, fade) {
    const L = this.show.looks[lookId];
    const rt = this.rt(L.space);
    rt.base = { look: lookId, at: now, from: this._snapshot(L.space, now), ...(fade != null ? { fade } : {}) };
    return { ok: true, message: `TAKE ${L.name.toUpperCase()}` };
  }

  _release(space, now) {
    const rt = this.rt(space);
    rt.base = { look: null, at: now, from: this._snapshot(space, now) };
    for (const i of rt.overlays) releaseInst(this.show.overlays[i.overlay], i, now);
    rt.programmer = [];
  }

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

  _overlayOff(id, now) {
    const O = this.show.overlays[id];
    const rt = this.rt(O.space);
    const live = rt.overlays.filter(i => i.overlay === id && i.rel == null && !(overlayReleaseAt(O, i) != null && overlayReleaseAt(O, i) <= now));
    if (!live.length) return { ok: true, ignored: true, message: `${O.name.toUpperCase()} NOT IN` };
    // A hit still fading in releases from where it got to, not from full.
    for (const i of live) releaseInst(O, i, now);
    return { ok: true, message: `OVERLAY ${O.name.toUpperCase()} OUT` };
  }

  // Resolved parameters for one space (tests and the SOURCE view).
  space(id, now = this.now()) { return resolveSpace(this.show, this.show.spaces[id], this.rt(id), now); }
}
