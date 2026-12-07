// Core engine: looks, fades, on-air lockout, work light (panic), timed shutoff, rooftop sensor,
// green screen trims, color temperature, versioned looks with rollback, and chases (the main studio's "hits").
// Pure JavaScript with no Node imports, so the same file runs in the browser demo.

import { checkStation, resolvePanel, productOf } from './station.js';
import { editRig, groupFixtures, applyPalettes, keyFixtures, fixtureUsage, expand, PALETTE_KINDS, intensityAddrs, footprintAddrs, isEmitter } from './rig.js';

export const SOURCES_ALLOWED_ON_AIR = new Set(['rosstalk', 'gpi', 'cc', 'closure', 'rundown', 'shutoff', 'system']);

export function parseChannels(spec) {
  if (Array.isArray(spec)) return spec.flatMap(parseChannels);
  if (typeof spec === 'number') return [spec];
  const out = [];
  for (const part of String(spec).split(',')) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?(?:\/(\d+))?$/);
    if (!m) throw new Error(`Bad channel list: ${part}`);
    const a = +m[1], b = m[2] ? +m[2] : a, step = m[3] ? +m[3] : 1;
    for (let c = a; c <= b; c += step) {
      if (c < 1 || c > 512) throw new Error(`Channel out of range: ${c}`);
      out.push(c);
    }
  }
  return out;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// A fade time: 3, "5/3" (up/down), "5/3 0/1" (with delay up/down), or {up, down, delayUp, delayDown}. Seconds.
// Dimmer curves, 0..1 in and out.
export function shapeCurve(curve, x) {
  switch (curve) {
    case 'square': return x * x;
    case 'invsquare': return Math.sqrt(x);
    case 's': return x * x * (3 - 2 * x);
    default: if (Array.isArray(curve) && curve.length > 1) { // [[in, out], ...] 0..100, sorted by in
      const pts = curve.map(([a, b]) => [a / 100, b / 100]);
      if (x <= pts[0][0]) return pts[0][1];
      for (let k = 1; k < pts.length; k++) if (x <= pts[k][0]) { const [a0, b0] = pts[k - 1], [a1, b1] = pts[k]; return b0 + (b1 - b0) * (x - a0) / ((a1 - a0) || 1); }
      return pts[pts.length - 1][1];
    }
    return x;
  }
}
export function parseFade(f, dflt = 3) {
  if (f && typeof f === 'object') { const up = Number(f.up ?? f.down ?? dflt) || 0; return { up, down: Number(f.down ?? up) || 0, delayUp: Number(f.delayUp) || 0, delayDown: Number(f.delayDown) || 0 }; }
  if (typeof f === 'string' && /\//.test(f)) {
    const [t, d] = f.trim().split(/\s+/), [up, down] = t.split('/').map(Number), [du, dd] = (d || '0/0').split('/').map(Number);
    return { up: up || 0, down: Number.isFinite(down) ? down : up || 0, delayUp: du || 0, delayDown: Number.isFinite(dd) ? dd : du || 0 };
  }
  const n = Math.max(0, Number(f ?? dflt) || 0);
  return { up: n, down: n, delayUp: 0, delayDown: 0 };
}
const round1 = v => Math.round(v * 10) / 10;
// Playback priority per look, 1 to 10 as on Eos; 5 unless set. Intensity merges latest-takes-precedence
// unless the look says htp. A submaster defaults to priority 8 and HTP, so it wins over a normal cue.
// Manual values are applied last and win over cues and submasters.
export const LOOK_PRIORITY_DEFAULT = 5;
export const SUB_PRIORITY_DEFAULT = 8;
export const lookPriority = d => (Number.isInteger(d?.priority) ? d.priority : LOOK_PRIORITY_DEFAULT);
// "1/1-24, 2/5@40" or {"1/1": 100} -> { "u/ch": percent at full }. A bare address is 100%.
export function parseAddressList(spec) {
  if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
    const out = {};
    for (const [k, v] of Object.entries(spec)) {
      const [u, c] = String(k).split('/').map(Number);
      if (!Number.isInteger(u) || u < 1 || !Number.isInteger(c) || c < 1 || c > 512) throw new Error(`Bad address ${k}`);
      const pct = Number(v);
      if (!(pct >= 0 && pct <= 100)) throw new Error(`Level for ${k} is 0 to 100`);
      out[`${u}/${c}`] = Math.round(pct * 10) / 10;
    }
    if (!Object.keys(out).length) throw new Error('Name at least one address');
    return out;
  }
  const out = {};
  for (const part of String(spec ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
    const m = part.match(/^(\d+)\/(\d+)(?:-(\d+))?(?:@(\d+(?:\.\d+)?))?$/);
    if (!m) throw new Error(`Bad address ${part}. Use 1/1, 1/1-24 or 2/5@40`);
    const u = +m[1], a = +m[2], b = m[3] ? +m[3] : a, pct = m[4] != null ? +m[4] : 100;
    if (u < 1 || a < 1 || b > 512 || b < a || pct < 0 || pct > 100) throw new Error(`Bad address ${part}`);
    for (let c = a; c <= b; c++) out[`${u}/${c}`] = Math.round(pct * 10) / 10;
  }
  if (!Object.keys(out).length) throw new Error('Name at least one address');
  return out;
}
// Fixture channels, as on the console: "101-110, 205@40" or {"101": 100}. A bare channel is 100% at full.
export function parseFixtureChannels(spec) {
  const out = {};
  const put = (c, pct) => {
    if (!Number.isInteger(c) || c < 1 || c > 99999) throw new Error(`Bad channel ${c}`);
    if (!(pct >= 0 && pct <= 100)) throw new Error(`Level for channel ${c} is 0 to 100`);
    out[String(c)] = Math.round(pct * 10) / 10;
  };
  if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
    for (const [k, v] of Object.entries(spec)) put(Number(k), Number(v));
  } else {
    for (const part of String(spec ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
      const m = part.match(/^(\d+)(?:-(\d+))?(?:@(\d+(?:\.\d+)?))?$/);
      if (!m) throw new Error(`Bad channel ${part}. Use 101, 101-110 or 205@40`);
      const a = +m[1], b = m[2] ? +m[2] : a, pct = m[3] != null ? +m[3] : 100;
      if (b < a || b - a > 5000) throw new Error(`Bad channel ${part}`);
      for (let c = a; c <= b; c++) put(c, pct);
    }
  }
  if (!Object.keys(out).length) throw new Error('Name at least one channel');
  return out;
}
// A TSL UMD destination, tidied: UDP by default, TSL 3.1 unless "5".
export function normTsl(c = {}) {
  const protocol = ['udp', 'tcp', 'off'].includes(String(c.protocol).toLowerCase()) ? String(c.protocol).toLowerCase() : 'udp';
  const version = String(c.version) === '5' || String(c.version) === '5.0' ? '5' : '3.1';
  return { protocol, host: String(c.host || '').trim(), port: Number(c.port) || (version === '5' ? 8900 : 4003), version,
    index: Number.isInteger(Number(c.index)) ? Number(c.index) : 0, screen: Number(c.screen) || 0, label: c.label == null ? null : String(c.label).slice(0, 40) };
}
export const lookMerge = d => (d?.intensity === 'htp' ? 'htp' : 'ltp');

// Cue lists. Cue numbers are strings compared as numbers: "1", "2.5", up to 3 decimal places.
export const LIST_MODES = ['cue-only', 'track', 'clock'];
export function normQ(q) {
  const s = String(q ?? '').trim();
  if (!/^\d+(\.\d{1,3})?$/.test(s)) throw new Error(`Bad cue number ${q}. Use 1, 2.5 or 14.125`);
  return String(Number(s));
}
const byQ = (a, b) => Number(a.q) - Number(b.q);
const akey = s => { const [u, c] = String(s).split('/').map(Number); return u * 512 + c - 1; };
const astr = k => `${(k / 512) | 0}/${(k % 512) + 1}`;
const pctOf = v => Math.round((v / 2.55) * 1000) / 1000;
// A cue's moves: {"u/ch": percent}.
function parseMoves(m, q) {
  const out = {};
  for (const [k, v] of Object.entries(m || {})) {
    const [u, c] = String(k).split('/').map(Number);
    if (!(Number.isInteger(u) && u >= 1 && Number.isInteger(c) && c >= 1 && c <= 512)) throw new Error(`Cue ${q}: bad address ${k}`);
    const p = Number(v);
    if (!(p >= 0 && p <= 100)) throw new Error(`Cue ${q}: level for ${k} is 0 to 100`);
    out[`${u}/${c}`] = Math.round(p * 1000) / 1000;
  }
  return out;
}

// Piecewise-linear on log10(lux + 1), so dusk and night get most of the resolution.
export function luxToLevel(curve, lux) {
  const x = Math.log10(Math.max(0, lux) + 1);
  const pts = curve.map(([l, v]) => [Math.log10(l + 1), v]);
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
    }
  }
  return pts[pts.length - 1][1];
}

export class Engine {
  constructor(config, opts = {}) {
    this.config = config;
    this.ctl = config.controller || {};
    // Station profile: which station this file is for, checked before anything runs.
    const chk = checkStation(config);
    if (chk.errors.length) throw new Error(`Station file has ${chk.errors.length} problem${chk.errors.length > 1 ? 's' : ''}:\n  ${chk.errors.join('\n  ')}`);
    this.warnings = chk.warnings;
    // Product name, colour and logo come from the station profile; logoUrl is where this copy serves the logo.
    this.product = { ...productOf(config), logo: opts.logoUrl || null };
    this.station = { id: config.station?.id || 'default', name: config.station?.name || this.product.name };
    this.panel = resolvePanel(config);
    this.now = opts.now || (() => Date.now());
    this.onLog = opts.onLog || (() => {});
    this.triggerLog = [];    // the last 300 triggers (RossTalk, closures, Companion, panel) and what each one fired
    this.onChange = opts.onChange || (() => {});
    this.persist = opts.persist || (() => {});
    // Rig edits (patch, groups, palettes) made on the Setup screens, kept per space beside the looks.
    this.persistRig = opts.persistRig || (() => {});
    this.onRig = opts.onRig || (() => {});
    this.library = opts.library || {}; // extra fixture profiles (config/fixtures), shown as UNCONFIRMED
    this.rig = structuredClone(opts.rigState || {});
    // Redundancy: 'leader' sends at each universe's priority, 'follower' 10 lower (see universePriority), 'syncing' nothing.
    this.outputRole = opts.outputRole || 'leader';
    // sACN out mode BACKUP (Config, per machine): a standby PC sends at the backup priority even when it leads.
    this.sacnBackup = false;
    this.passive = false; // a follower mirrors the leader: no sensor or shutoff decisions of its own
    this.looksTag = '';      // fingerprint of the saved looks, so a peer knows when to resend them
    this.spaces = new Map();
    this.looks = {};          // looks[space][name] = {versions:[{v, at, by, note, def}], current}
    this.health = {};
    this.cueOwn = new Map(); // space id -> { universe: Uint8Array(512) } priority that last owned each address
    this.rundown = { rows: null, next: 0 }; // shared rundown: null rows = the Studio's dayparts
    this.cueLists = structuredClone(opts.listsState || {}); // cueLists[space][list] = {label, mode, priority, role, releaseOnBase, cues}
    this.persistLists = opts.persistLists || (() => {});
    this._seq = 0; // take order: looks pushed on the stack and cue lists, merged by it at equal priority
    const saved = opts.looksState || {};
    for (const cfg of config.spaces) this._addSpace(cfg, saved[cfg.id] || {});
    this._updateLooksTag();
    this._lastTick = this.now();
  }

  // A space's settings with its edited rig (if any) in place of the station file's patch, groups and palettes.
  _effectiveCfg(cfg) {
    const r = this.rig[cfg.id];
    if (!r) return cfg;
    return { ...cfg, fixtures: r.fixtures, fixtureTypes: r.fixtureTypes, groups: r.groups, palettes: r.palettes };
  }
  _rigOf(S) {
    return { fixtures: S.cfg.fixtures || [], fixtureTypes: S.cfg.fixtureTypes || {}, groups: S.cfg.groups || {}, palettes: S.cfg.palettes || {} };
  }
  // Groups as addresses, plus the fixtures each holds (for palettes). Universes only ever grow while running.
  _buildGroups(S, cfg) {
    const groups = {};
    const universes = new Set(S.universes || []);
    const rig = { fixtures: cfg.fixtures || [], fixtureTypes: cfg.fixtureTypes || {} };
    for (const [g, def] of Object.entries(cfg.groups || {})) {
      // A group may name its own universe; otherwise it uses the space's "universe".
      const empty = def.ch === '' || def.ch == null || (Array.isArray(def.ch) && !def.ch.length);
      const u = Number(def.u ?? cfg.universe);
      if (empty && !(Number.isInteger(u) && u >= 1)) { groups[g] = { u: null, ch: [], fixtures: [] }; continue; }
      if (!Number.isInteger(u) || u < 1 || u > 63999) throw new Error(`Space ${cfg.id}, group ${g}: no valid universe (set "u" on the group or "universe" on the space)`);
      const ch = empty ? [] : parseChannels(def.ch);
      groups[g] = { u, ch, fixtures: groupFixtures(rig, { u, chList: ch }) };
      universes.add(u);
    }
    for (const f of rig.fixtures) universes.add(Number(f[2]));
    S.groups = groups;
    S.universes = [...universes];
    for (const k of ['cur', 'from', 'target']) { S[k] ||= {}; for (const u of S.universes) S[k][u] ||= new Float32Array(512); }
    // Per-address fades: start (ms), up and down times, up and down delays (ms), and the cue list that started it (tag).
    for (const k of ['fs', 'fu', 'fd', 'fdu', 'fdd', 'ft']) { S[k] ||= {}; for (const u of S.universes) S[k][u] ||= k === 'fs' ? new Float64Array(512) : k === 'ft' ? new Uint16Array(512) : new Float32Array(512); }
  }

  _addSpace(baseCfg, savedLooks) {
    const cfg = this._effectiveCfg(baseCfg);
    const S = {
      cfg, baseCfg, id: cfg.id, groups: {}, universes: [],
      look: null, onAir: false, panic: false, linkedTo: null,
      cur: {}, from: {}, target: {}, fadeStart: 0, fadeMs: 0, fading: false,
      trims: Object.fromEntries(Object.keys(cfg.trims || {}).map(k => [k, 0])),
      cct: cfg.cct ? cfg.cct.default : null,
      sensor: cfg.sensor ? { auto: false, lux: null, smooth: null, hold: false, trim: 0, floor: cfg.sensor.floor ?? 0, ceiling: cfg.sensor.ceiling ?? 100, level: null, applied: null } : null,
      lastActivity: this.now(), shutoffWarned: false,
      chase: null, // {name, step, stepAt, startedAt, endsAt, loop, prevLook, source, by}
      preview: null, // a look being edited, shown live in place of the look
      subLevel: {},  // submaster id -> fader 0-100. The recorded channels live in rig._subs.
      manual: {},    // "u/ch" -> percent. Applied after cues and submasters, so a manual value wins.
      park: {},      // "u/ch" -> percent. Above manual, below the work-light hold; survives TAKE and CLEAR MANUAL.
      held: {},      // on-air edit lock: look name -> version still on output until the look is fired again
      stack: [],     // "ltp" spaces: looks in the order fired; each holds only the addresses it names
      takenAt: {},   // stack look -> take order (engine _seq), merged against cue lists
      lists: {},     // cue list id -> playback {q, takenAt, completeAt, followAt, hangAt, held, rushed, loops}
      tags: [null],  // fade tag n -> cue list id (0 = not a list)
      frozen: new Set(), // fade tags a HOLD froze
    };
    this._buildGroups(S, cfg);
    this.spaces.set(cfg.id, S);
    this.looks[cfg.id] = {};
    for (const [name, def] of Object.entries(cfg.looks || {})) {
      this.looks[cfg.id][name] = savedLooks[name] || { current: 1, versions: [{ v: 1, at: new Date(this.now()).toISOString(), by: 'config', note: 'From config', def }] };
    }
    // looks saved at runtime that are not in config
    for (const [name, rec] of Object.entries(savedLooks)) if (!this.looks[cfg.id][name]) this.looks[cfg.id][name] = rec;
  }

  // ---------- helpers ----------
  space(id) {
    const S = this.spaces.get(id);
    if (!S) throw new Error(`Unknown space: ${id}`);
    return S;
  }
  // The version a space is putting out: the saved one, unless an edit was saved while the space was on air.
  _liveDef(S, name) {
    const v = S.held?.[name];
    return v ? this.looks[S.id]?.[name]?.versions.find(x => x.v === v)?.def || this.lookDef(S.id, name) : this.lookDef(S.id, name);
  }
  lookDef(spaceId, name) {
    const rec = this.looks[spaceId]?.[name];
    if (!rec) return null;
    return rec.versions.find(v => v.v === rec.current).def;
  }
  _updateLooksTag() {
    // FNV-1a over the looks as JSON: cheap, and only compared for equality.
    const str = JSON.stringify(this.looks) + (Object.keys(this.rig).length ? JSON.stringify(this.rig) : '') + (Object.keys(this.cueLists || {}).length ? JSON.stringify(this.cueLists) : '');
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    this.looksTag = h.toString(16).padStart(8, '0') + ':' + str.length;
  }
  log(type, data) {
    const entry = { t: new Date(this.now()).toISOString(), type, ...data };
    if (this._cap && type !== 'trigger') this._cap.push(entry);
    this.onLog(entry);
    return entry;
  }
  // Trigger-to-look log: execCommand wraps each trigger so the log lines it causes are tied to the input that caused
  // them, e.g. RossTalk "GPI 3" from 10.1.2.3 fired Studio Night, or was refused by the on-air lockout.
  beginTrigger() { const prev = this._cap; this._cap = []; return prev; }
  endTrigger(prev, input, result, err) {
    const caused = this._cap || [];
    this._cap = prev;
    const name = id => this.spaces.get(id)?.cfg.name || id;
    const look = (sp, n) => (n && this.spaces.has(sp) ? this.lookDef(sp, n)?.label || n : n);
    const did = caused.map(e => {
      const where = e.space === 'all' ? 'All spaces' : e.space ? name(e.space) : '';
      switch (e.type) {
        case 'fire': return { kind: 'fire', space: e.space, look: e.look, text: `${where}: ${look(e.space, e.look)}` };
        case 'chase': return { kind: 'fx', space: e.space, chase: e.chase, text: `${where}: FX ${e.chase}` };
        case 'onair': return { kind: 'onair', space: e.space, text: `${where}: ${e.on ? 'on air' : 'off air'}` };
        case 'panic': return { kind: 'panic', space: e.space, text: `${where}: work light on` };
        case 'release': return { kind: 'release', space: e.space, text: `${where}: work light off` };
        case 'cue': return { kind: 'cue', space: e.space, list: e.list, q: e.q, text: `${where}: LIST ${e.list} cue ${e.q}${e.label ? ` ${e.label}` : ''}` };
        case 'cuelist': return ['hold', 'resume', 'release', 'released', 'delay started', 'cut to end'].includes(e.what) ? { kind: 'cuelist', space: e.space, list: e.list, text: `${where}: LIST ${e.list} ${e.what}` } : null;
        case 'rundown': return { kind: 'rundown', text: 'Rundown changed' };
        case 'refused': return { kind: 'refused', space: e.space, text: `${where ? where + ': ' : ''}refused (${e.reason})` };
        case 'unmapped': return { kind: 'unmapped', text: 'Not mapped to anything' };
        default: return null;
      }
    }).filter(Boolean);
    const ok = !err && result?.ok !== false && !result?.refused && !did.some(d => d.kind === 'refused' || d.kind === 'unmapped');
    const entry = { t: new Date(this.now()).toISOString(), ...input, ok, did,
      ...(err || (!did.length && result?.message) ? { message: String(err?.message || result.message).slice(0, 160) } : {}) };
    this.triggerLog.push(entry);
    if (this.triggerLog.length > 300) this.triggerLog.splice(0, this.triggerLog.length - 300);
    this.log('trigger', { source: input.source, input: input.input, by: input.by, ok, did: did.map(d => d.text).join('; ') || entry.message || 'nothing' });
    return entry;
  }
  triggers(n = 100, { source = null } = {}) {
    const l = source ? this.triggerLog.filter(e => e.source === source) : this.triggerLog;
    return l.slice(-Math.max(1, Math.min(300, n))).reverse();
  }
  _touch(S) { S.lastActivity = this.now(); S.shutoffWarned = false; }

  // ---------- rendering a look to channel levels (0-255) ----------
  _render(S, def, { mods = true } = {}) {
    const out = Object.fromEntries(S.universes.map(u => [u, new Float32Array(512)]));
    if (!def) return out;
    this._applyDef(S, def, out, { mods });
    return out;
  }
  // Write a look (or one chase step) into out. Only the groups and channels it names are touched.
  _applyDef(S, def, out, { mods = true, cct = true } = {}) {
    const trimMult = g => (mods && g in S.trims ? (100 + S.trims[g]) / 100 : 1);
    let any = false;
    for (const [g, pct] of Object.entries(def.groups || {})) {
      const grp = S.groups[g];
      if (!grp) continue;
      const v = clamp(pct * trimMult(g), 0, 100) * 2.55;
      for (const c of grp.ch) out[grp.u][c - 1] = v;
      if (pct > 0) any = true;
    }
    for (const [key, pct] of Object.entries(def.channels || {})) {
      const [u, c] = key.split('/').map(Number);
      if (!out[u]) out[u] = new Float32Array(512);
      out[u][c - 1] = clamp(pct, 0, 100) * 2.55;
      if (pct > 0) any = true;
    }
    if (def.palettes && this._applyPaletteRefs(S, def.palettes, out)) any = true;
    // a cue list's state: address key (u*512 + i) -> DMX level, already rendered
    if (def.raw) for (const [k, v] of def.raw) (out[(k / 512) | 0] ||= new Float32Array(512))[k % 512] = v;
    if (mods && cct && any && S.cfg.cct && S.cct != null) {
      const { group, min, max } = S.cfg.cct;
      const grp = S.groups[group];
      const f = clamp((S.cct - min) / (max - min), 0, 1);
      if (grp) for (const c of grp.ch) out[grp.u][c - 1] = f * 255;
    }
    return any;
  }

  // A look's palette references: {group or "fx:101-110": {ip, cp, pr, ...: palette number}}. Palettes are
  // looked up when the look plays, so changing a palette changes every look that uses it (as on Eos).
  _fixtureInPalette(S, key, pal, f) {
    if (!pal?.groups?.length) return true;
    if (pal.groups.includes(key)) return true;
    if (pal.byFixture?.[f[0]]) return true;
    return pal.groups.some(g => (S.groups[g]?.fixtures || []).some(x => x[0] === f[0]));
  }
  _applyPaletteRefs(S, refs, out) {
    const pals = S.cfg.palettes || {}, types = S.cfg.fixtureTypes || {}, rig = this._rigOf(S);
    let any = false;
    for (const [key, ref] of Object.entries(refs || {})) {
      const named = ['pr', 'ip', 'cp', 'fp', 'bp'].filter(k => ref?.[k] != null).map(k => pals[k]?.[String(ref[k])]).filter(Boolean);
      if (!named.length) continue;
      for (const f of keyFixtures(rig, key, S.groups)) {
        const list = named.filter(p => this._fixtureInPalette(S, key, p, f));
        if (!list.length) continue;
        applyPalettes(out, f, types[f[1]], list); any = true;
      }
    }
    return any;
  }

  _presetsByLevel(S) {
    return (S.cfg.presets || []).map(n => ({ n, def: this.lookDef(S.id, n) })).filter(p => p.def && p.def.level != null).sort((a, b) => b.def.level - a.def.level);
  }

  // Rooftop: blend between the two presets that bracket the wanted level.
  _renderLevel(S, level) {
    const ps = this._presetsByLevel(S);
    if (!ps.length) return this._render(S, null);
    let hi = ps[0], lo = ps[ps.length - 1];
    for (let i = 0; i < ps.length - 1; i++) {
      if (level <= ps[i].def.level && level >= ps[i + 1].def.level) { hi = ps[i]; lo = ps[i + 1]; break; }
    }
    const A = this._render(S, hi.def), B = this._render(S, lo.def);
    if (level >= ps[0].def.level) { // above the top preset: scale it up
      const k = level / ps[0].def.level;
      for (const u of Object.keys(A)) for (let i = 0; i < 512; i++) A[u][i] = Math.min(255, A[u][i] * (this._isIntensity(S, u, i) ? k : 1));
      return A;
    }
    if (level <= ps[ps.length - 1].def.level) { // below the lowest preset: scale it down
      const k = level / ps[ps.length - 1].def.level;
      for (const u of Object.keys(B)) for (let i = 0; i < 512; i++) B[u][i] = B[u][i] * (this._isIntensity(S, u, i) ? k : 1);
      return B;
    }
    const t = hi.def.level === lo.def.level ? 1 : (level - lo.def.level) / (hi.def.level - lo.def.level);
    const out = {};
    for (const u of Object.keys(A)) {
      out[u] = new Float32Array(512);
      for (let i = 0; i < 512; i++) out[u][i] = B[u][i] + (A[u][i] - B[u][i]) * t;
    }
    return out;
  }
  _isIntensity(S, u, i) {
    const cctGrp = S.cfg.cct && S.groups[S.cfg.cct.group];
    return !(cctGrp && cctGrp.u == u && cctGrp.ch.includes(i + 1));
  }

  // Priority stack, bottom to top: looks, FX, subs, manual, park, work-light hold, then the work light (panic).
  // Panic is the last word: nothing below it (an inhibitive sub pulled down, a manual or parked 0) may dim it.
  _computeTarget(S) {
    const out = this._computeTargetRaw(S);
    if (S.panic) return out;
    this._applySubs(S, out, this.cueOwn.get(S.id));
    this._applyManual(S, out);
    this._applyValues(out, S.park);
    const grp = this._workLightsHeld(S);
    if (grp) for (const c of grp.ch) if (out[grp.u]) out[grp.u][c - 1] = 0;
    return out;
  }
  // Work lights default to off in every look (they normally come up only once the broadcast day is over).
  // A space with workLights: {group, inLooks: 'off'} holds that group at zero unless the work light (panic)
  // is on, or the look up (or being previewed) is the work look or is marked workLights: true. The looks'
  // recorded levels are left as they are; the importer report flags the Eos cues that had them up.
  _workLightsHeld(S) {
    const w = S.cfg.workLights;
    if (!w || w.inLooks !== 'off' || S.panic) return null;
    const grp = S.groups[w.group];
    if (!grp) return null;
    const wants = n => n === 'work' || !!this._liveDef(S, n)?.workLights;
    if (S.preview) return S.preview.workLights ? null : grp;
    const names = S.cfg.ltp ? S.stack : [S.look];
    return names.some(n => n && wants(n)) ? null : grp;
  }
  // A look's levels as DMX, rendered on its own without touching output: the 3D model previews looks this way.
  // A layered (ltp) look brings the looks it names in "then" with it, as firing it would; work lights follow the hold.
  renderLook(spaceId, name) {
    const S = this.space(spaceId), def = this.lookDef(S.id, name);
    if (!def) throw new Error(`Unknown look: ${name}`);
    const out = this._render(S, null);
    const names = [name, ...(S.cfg.ltp ? def.then || [] : [])];
    this._mergeLooks(S, names.map(n => this.lookDef(S.id, n)), out);
    const w = S.cfg.workLights, grp = w && w.inLooks === 'off' ? S.groups[w.group] : null;
    if (grp && !names.some(n => n === 'work' || this.lookDef(S.id, n)?.workLights)) for (const c of grp.ch) out[grp.u][c - 1] = 0;
    return Object.fromEntries(Object.entries(out).map(([u, a]) => [u, Uint8Array.from(a, Math.round)]));
  }
  _computeTargetRaw(S) {
    if (S.panic) {
      const def = this.lookDef(S.id, 'work') || { groups: {} };
      this._ownDef(S, def);
      return this._render(S, def, { mods: false });
    }
    const out = this._computeLooks(S);
    // FX is a layer (level 3) over the looks: a step replaces only the groups it names, and whatever the looks
    // underneath do (including a look fired while the FX runs) carries on beneath it.
    if (S.chase) {
      const step = this.chaseDef(S.id, S.chase.name)?.steps[S.chase.step];
      if (step) { this._applyDef(S, step, out, { cct: false }); this._stamp(S, step, this.cueOwn.get(S.id)); }
    }
    return out;
  }
  _computeLooks(S) {
    if (S.preview) { this._ownDef(S, S.preview); return this._render(S, S.preview); }
    if (S.cfg.ltp) return this._renderStack(S);
    const lists = this._activeLists(S).sort((a, b) => a.order - b.order).map(x => x.def);
    const over = out => { if (lists.length) this._mergeLooks(S, lists, out, this.cueOwn.get(S.id)); return out; };
    if (S.sensor && S.sensor.auto && S.sensor.level != null) { this._ownDef(S, null); return over(this._renderLevel(S, S.sensor.level)); }
    const def = S.look ? this._liveDef(S, S.look) : null;
    if (S.sensor && def && def.level != null && S.sensor.trim) { this._ownDef(S, def); return over(this._renderLevel(S, clamp(def.level + S.sensor.trim, 0, 100))); }
    if (lists.length) { const out = this._render(S, null); this._mergeLooks(S, [def, ...lists], out, this._blankOwn(S)); return out; }
    this._ownDef(S, def);
    return this._render(S, def);
  }
  _blankOwn(S) {
    const own = {};
    for (const u of S.universes) own[u] = new Uint8Array(512);
    this.cueOwn.set(S.id, own);
    return own;
  }
  // Remember which playback priority asserted each address, so a submaster can win or lose against it.
  _ownDef(S, def) { const own = this._blankOwn(S); this._stamp(S, def, own); return own; }
  _stamp(S, def, own) {
    if (!def || !own) return;
    const mark = {};
    for (const u of S.universes) { own[u] ||= new Uint8Array(512); mark[u] = new Float32Array(512).fill(-1); }
    this._applyDef(S, def, mark);
    const p = lookPriority(def);
    for (const u of Object.keys(mark)) for (let i = 0; i < 512; i++) if (mark[u][i] !== -1 && p >= own[u][i]) own[u][i] = p;
  }

  // The addresses some looks (or cue states) name: {u: Float32Array}, -1 where none of them writes.
  _marks(S, defs) {
    const m = {};
    for (const u of S.universes) m[u] = new Float32Array(512).fill(-1);
    for (const d of defs) if (d) {
      for (const key of Object.keys(d.channels || {})) { const u = Number(key.split('/')[0]); m[u] ||= new Float32Array(512).fill(-1); }
      if (d.raw) for (const k of d.raw.keys()) m[(k / 512) | 0] ||= new Float32Array(512).fill(-1);
      this._applyDef(S, d, m);
    }
    return m;
  }

  // Latest takes precedence, as an Eos fader stack: each look writes only the addresses it names,
  // so a scenic look fired after a talent look changes the set and leaves the talent light alone.
  // Playback priority comes first, as on Eos: a look at a higher priority keeps the addresses it names
  // until a base look clears the stack, whatever fires after it at a lower priority.
  _renderStack(S) {
    const out = this._render(S, null);
    const own = this._blankOwn(S);
    this._mergeLooks(S, this._levelTwo(S).map(x => x.def), out, own);
    return out;
  }
  // Merge looks, oldest first, into out. Per address the highest priority wins; at equal priority the
  // later look wins (LTP), except that a look marked intensity: 'htp' takes the higher of its intensity
  // and what is already there. Looks all at the defaults take the plain path, so output is as before.
  _mergeLooks(S, defs, out, own) {
    defs = defs.filter(Boolean);
    if (defs.every(d => lookPriority(d) === LOOK_PRIORITY_DEFAULT && lookMerge(d) === 'ltp')) {
      for (const d of defs) { this._applyDef(S, d, out); this._stamp(S, d, own); }
      return out;
    }
    const owner = {}, ni = this._nonIntensity(S);
    const slot = u => owner[u] ||= new Uint8Array(512);
    for (const d of defs) {
      const p = lookPriority(d), htp = lookMerge(d) === 'htp';
      // Render the look over a copy of what is there (so palettes that scale levels see them), and over -1
      // everywhere to find which addresses it actually names.
      for (const key of Object.keys(d.channels || {})) { const u = Number(key.split('/')[0]); if (!out[u]) out[u] = new Float32Array(512); }
      if (d.raw) for (const k of d.raw.keys()) out[(k / 512) | 0] ||= new Float32Array(512);
      const val = {}, mark = {};
      for (const u of Object.keys(out)) { val[u] = Float32Array.from(out[u]); mark[u] = new Float32Array(512).fill(-1); }
      this._applyDef(S, d, val);
      this._applyDef(S, d, mark);
      for (const u of Object.keys(mark)) {
        const m = mark[u], v = val[u], o = out[u], w = slot(u);
        for (let i = 0; i < 512; i++) {
          if (m[i] === -1) continue;
          const x = v[i];
          if (p > w[i]) { o[i] = x; w[i] = p; if (own?.[u]) own[u][i] = p; }
          else if (p === w[i]) { o[i] = htp && !ni.has(`${u}/${i}`) ? Math.max(o[i], x) : x; if (own?.[u]) own[u][i] = p; }
        }
      }
    }
    return out;
  }
  // Addresses that are not intensity: a patched fixture's colour, focus and other parameters, plus the
  // colour-temperature group. HTP looks merge intensity only; everything else stays latest takes precedence.
  _nonIntensity(S) {
    const c = S._ni, cct = S.cfg.cct && S.groups[S.cfg.cct.group];
    if (c && c.fixtures === S.cfg.fixtures && c.types === S.cfg.fixtureTypes && c.cct === cct) return c.set;
    const set = new Set(), types = S.cfg.fixtureTypes || {};
    for (const f of S.cfg.fixtures || []) {
      const t = types[f[1]];
      if (!t) continue;
      const mine = new Set(intensityAddrs(f, t));
      for (const a of footprintAddrs(f, t)) if (!mine.has(a)) set.add(`${f[2]}/${a - 1}`);
    }
    if (cct) for (const ch of cct.ch) set.add(`${cct.u}/${ch - 1}`);
    S._ni = { fixtures: S.cfg.fixtures, types: S.cfg.fixtureTypes, cct, set };
    return set;
  }
  _push(S, name) {
    const def = this.lookDef(S.id, name);
    if (!def) return;
    if (def.base || name === 'off') S.stack = [];
    S.stack = S.stack.filter(n => n !== name);
    S.stack.push(name);
    S.takenAt[name] = ++this._seq;
    if (S.stack.length > 8) S.stack.shift();
  }
  _stackLabel(S) {
    return S.stack.map(n => this.lookDef(S.id, n)?.label || n).join(' + ') || null;
  }

  // Fades are per address: only the addresses whose target changes start a new fade, from where they are now.
  // An address the change does not touch finishes the fade it was in (a GO mid-fade, a manual tweak during a TAKE).
  // tag: the cue list that started the fade (HOLD freezes it, GO in a delay starts it). discrete: Map of
  // address key (u*512+i) -> fade for that address. start: when the fade began (ms). touch: 'all', or marks
  // ({u: Float32Array, -1 = not named}) of addresses a TAKE or GO names: those take the new time even when their
  // level does not change.
  _retarget(S, fade, { tag = 0, discrete = null, start = null, touch = null } = {}) {
    const tgt = this._computeTarget(S);
    const f = parseFade(fade, this.ctl.defaultFadeSec ?? 3);
    const now = this.now(), t0 = start ?? now;
    const ms = x => ({ up: x.up * 1000, down: x.down * 1000, du: x.delayUp * 1000, dd: x.delayDown * 1000 });
    const base = ms(f);
    let end = S.fading ? S.fadeEnd || 0 : 0;
    for (const u of S.universes) {
      const T = tgt[u], from = S.from[u], to = S.target[u], cur = S.cur[u], tm = touch === 'all' ? null : touch?.[u];
      const fs = S.fs[u], fu = S.fu[u], fd = S.fd[u], fdu = S.fdu[u], fdd = S.fdd[u], ft = S.ft[u];
      for (let i = 0; i < 512; i++) {
        const nt = T ? T[i] : 0;
        if (nt === to[i] && touch !== 'all' && !(tm && tm[i] !== -1)) continue;
        const d = discrete?.get(u * 512 + i);
        const x = d ? ms(parseFade(d, 0)) : base;
        from[i] = cur[i]; to[i] = nt; fs[i] = t0; fu[i] = x.up; fd[i] = x.down; fdu[i] = x.du; fdd[i] = x.dd; ft[i] = tag;
        const e = t0 + (nt >= cur[i] ? x.du + x.up : x.dd + x.down);
        if (e > end) end = e;
      }
    }
    S.fadeStart = t0;
    S.fadeUp = base.up; S.fadeDown = base.down; S.delayUp = base.du; S.delayDown = base.dd;
    S.fadeMs = Math.max(base.du + base.up, base.dd + base.down);
    S.fadeEnd = Math.max(end, t0);
    S.fading = true;
    this._step(S, now);
    this.onChange('space', S.id);
  }

  _step(S, now) {
    if (!S.fading) return false;
    const frozen = S.frozen?.size ? S.frozen : null;
    for (const u of S.universes) {
      const a = S.from[u], b = S.target[u], c = S.cur[u];
      const fs = S.fs[u], fu = S.fu[u], fd = S.fd[u], fdu = S.fdu[u], fdd = S.fdd[u], ft = S.ft[u];
      for (let i = 0; i < 512; i++) {
        if (c[i] === b[i]) continue;
        if (frozen && ft[i] && frozen.has(ft[i])) continue;
        const up = b[i] >= a[i], d = up ? fdu[i] : fdd[i], len = up ? fu[i] : fd[i], el = now - fs[i];
        const t = len <= 0 ? (el >= d ? 1 : 0) : clamp((el - d) / len, 0, 1);
        c[i] = t >= 1 ? b[i] : a[i] + (b[i] - a[i]) * t;
      }
    }
    if (now >= S.fadeEnd && !frozen) S.fading = false;
    return true;
  }

  // ---------- actions ----------
  fire(spaceId, look, { source = 'api', by = source, fade, override = false, _linked = false } = {}) {
    const S = this.space(spaceId);
    const def = this.lookDef(spaceId, look);
    if (!def) throw new Error(`Unknown look "${look}" for ${S.cfg.name}`);
    if (S.onAir && !SOURCES_ALLOWED_ON_AIR.has(source) && !override) {
      this.log('refused', { space: spaceId, look, source, by, reason: 'on-air lockout' });
      return { ok: false, refused: 'on-air lockout', message: `${S.cfg.name} ON AIR. Locked.` };
    }
    S.preview = null;
    S.look = look;
    // An explicit fire sends the saved version, ending any on-air hold on this look and the looks it brings.
    for (const n of [look, ...(def.then || [])]) delete S.held[n];
    if (!S.cfg.ltp || def.base || look === 'off') this._releaseOnBase(S);
    if (S.cfg.ltp) { this._push(S, look); for (const n of def.then || []) this._push(S, n); }
    if (S.sensor) S.sensor.auto = false;
    this._touch(S);
    this._retarget(S, fade ?? def.fade, { touch: this._marks(S, [def, ...(S.cfg.ltp ? (def.then || []).map(n => this.lookDef(S.id, n)) : [])]) });
    this.log('fire', { space: spaceId, look, source, by, version: this.looks[spaceId][look].current, ...(override ? { override: true } : {}), ...(S.panic ? { note: 'work light still on: look will show on release' } : {}) });
    if (S.linkedTo && !_linked) {
      const L = this.spaces.get(S.linkedTo);
      if (L && this.lookDef(L.id, look)) this.fire(L.id, look, { source, by, fade, override, _linked: true });
    }
    const pf = parseFade(fade ?? def.fade, this.ctl.defaultFadeSec ?? 3), fadeSec = pf.up === pf.down && !pf.delayUp && !pf.delayDown ? pf.up : pf;
    return { ok: true, space: spaceId, look, version: this.looks[spaceId][look].current, fade: fadeSec, onAir: S.onAir, ...(override ? { override: true } : {}) };
  }

  panic(target = 'all', { by = 'api', source = 'api' } = {}) {
    const list = target === 'all' ? [...this.spaces.values()] : [this.space(target)];
    const stopped = [];
    for (const S of list) {
      if (S.chase) { stopped.push(`${S.id}:${S.chase.name}`); S.look = S.chase.prevLook; S.chase = null; }
      S.panic = true; this._touch(S); this._retarget(S, 0, { touch: 'all' });
    }
    this.log('panic', { space: target, by, source, ...(stopped.length ? { chasesStopped: stopped } : {}) });
    return { ok: true };
  }
  release(target = 'all', { by = 'api', source = 'api' } = {}) {
    const list = target === 'all' ? [...this.spaces.values()] : [this.space(target)];
    for (const S of list) { if (!S.panic) continue; S.panic = false; this._touch(S); this._retarget(S, this.ctl.defaultFadeSec ?? 3, { touch: 'all' }); }
    this.log('release', { space: target, by, source });
    return { ok: true };
  }
  setOnAir(spaceId, on, { by = 'api', source = 'api' } = {}) {
    const S = this.space(spaceId);
    S.onAir = !!on; this._touch(S);
    // Going on air ends an Edit preview, so output goes back to the look that was fired.
    if (S.onAir && S.preview) { S.preview = null; this._retarget(S, 0.5); this.log('preview', { space: spaceId, on: false, by, note: 'ended: on air' }); }
    this.log('onair', { space: spaceId, on: S.onAir, by, source });
    this.onChange('space', spaceId);
    return { ok: true, onAir: S.onAir };
  }
  setLink(spaceId, otherId, { by = 'api' } = {}) {
    const S = this.space(spaceId);
    if (otherId) this.space(otherId);
    S.linkedTo = otherId || null;
    this.log('link', { space: spaceId, linkedTo: S.linkedTo, by });
    this.onChange('space', spaceId);
    return { ok: true };
  }
  setTrim(spaceId, group, value, { by = 'api' } = {}) {
    const S = this.space(spaceId);
    if (!(group in S.trims)) throw new Error(`${S.cfg.name} has no trim "${group}"`);
    S.trims[group] = clamp(Number(value), -50, 50);
    this._touch(S); this._retarget(S, 0.3);
    this.log('trim', { space: spaceId, group, value: S.trims[group], by });
    return { ok: true, value: S.trims[group] };
  }
  setCct(spaceId, kelvin, { by = 'api' } = {}) {
    const S = this.space(spaceId);
    if (!S.cfg.cct) throw new Error(`${S.cfg.name} has no color temperature control`);
    S.cct = Math.round(clamp(Number(kelvin), S.cfg.cct.min, S.cfg.cct.max));
    this._touch(S); this._retarget(S, 1);
    this.log('cct', { space: spaceId, kelvin: S.cct, by });
    return { ok: true, kelvin: S.cct };
  }
  // match every space that has CCT control to one target
  setCctAll(kelvin, opts = {}) {
    for (const S of this.spaces.values()) if (S.cfg.cct) this.setCct(S.id, kelvin, opts);
    return { ok: true };
  }
  touch(spaceId, { by = 'api' } = {}) {
    const S = this.space(spaceId); this._touch(S);
    this.log('keep-on', { space: spaceId, by });
    this.onChange('space', spaceId);
    return { ok: true };
  }

  // Show a look being edited live, in place of the look. def null ends the preview.
  setPreview(spaceId, def, { source = 'api', by = source, override = false, fade = 0.3 } = {}) {
    const S = this.space(spaceId);
    // On-air edit lock: Edit never reaches output while the space is on air, override or not.
    if (def && S.onAir) {
      this.log('refused', { space: spaceId, preview: true, source, by, reason: 'on-air edit lock' });
      return { ok: false, refused: 'on-air edit lock', message: `${S.cfg.name} ON AIR. Preview is locked until it is off air.` };
    }
    const was = !!S.preview;
    S.preview = def ? { groups: def.groups || {}, ...(def.channels ? { channels: def.channels } : {}), ...(def.palettes ? { palettes: def.palettes } : {}), ...(def.workLights ? { workLights: true } : {}) } : null;
    if (def && S.chase) { S.look = S.chase.prevLook; S.chase = null; }
    this._touch(S);
    this._retarget(S, fade);
    if (was !== !!def) this.log('preview', { space: spaceId, on: !!def, by });
    return { ok: true, preview: !!def };
  }
  // Delete a recorded look. Looks from the station file stay; edit them instead.
  deleteLook(spaceId, name, { by = 'api' } = {}) {
    const S = this.space(spaceId);
    const rec = this.looks[spaceId]?.[name];
    if (!rec) throw new Error(`Unknown look ${name}`);
    if (S.cfg.looks && name in S.cfg.looks) throw new Error(`${name}: station file look. Cannot delete.`);
    if (S.look === name || S.chase?.prevLook === name || S.stack.includes(name)) throw new Error(`${name}: live. Fire another look first.`);
    if ([...(S.cfg.dayparts || []), ...(S.cfg.specials || []), ...(S.cfg.presets || [])].includes(name)) throw new Error(`${name}: on panel. Cannot delete.`);
    delete this.looks[spaceId][name];
    this._updateLooksTag();
    this.persist(this.looks);
    this.log('delete', { space: spaceId, look: name, versions: rec.versions.length, by });
    this.onChange('space', spaceId);
    return { ok: true, deleted: name };
  }
  // ---------- rig: patch, groups, palettes (Setup screens, programmer only) ----------
  // Current version of every look in a space, for "what uses this" answers.
  _looksNow(spaceId) { return Object.fromEntries(Object.keys(this.looks[spaceId] || {}).map(n => [n, this.lookDef(spaceId, n)])); }
  // Groups the space's own settings depend on: those can't be deleted from Setup.
  _lockedGroups(S) {
    const b = S.baseCfg, out = {};
    if (b.cct?.group) out[b.cct.group] = 'It sets colour temperature for this space. Change that in the station file first.';
    if (b.workLights?.group) out[b.workLights.group] = 'It is the work light group. Change that in the station file first.';
    for (const g of Object.keys(b.trims || {})) out[g] = 'It has a trim on the panel. Change that in the station file first.';
    for (const [n, c] of Object.entries(b.chases || {})) for (const st of c.steps || []) for (const g of Object.keys(st.groups || {})) out[g] ||= `Hit "${c.label || n}" uses it. Change that in the station file first.`;
    return out;
  }
  // The shared programmer PIN, kept hashed with the rig (rig._access) so it is saved in rig.json and goes to
  // the peer copy with the patch. The server hashes it; the engine only stores what it is given.
  programmerAccess() { return this.rig._access || null; }
  setProgrammerPin(access, { by = 'Programmer' } = {}) {
    if (access && !(/^[0-9a-f]{32}$/.test(String(access.salt)) && /^[0-9a-f]{40}$/.test(String(access.hash)) && Number(access.iter) >= 1000 && Number(access.iter) <= 1e6)) throw new Error('Bad PIN record');
    const had = !!this.rig._access;
    if (access) this.rig._access = { salt: access.salt, hash: access.hash, iter: Number(access.iter), at: new Date(this.now()).toISOString() };
    else delete this.rig._access;
    this._updateLooksTag();
    this.persistRig(this.rig);
    this.log('setup', { by, message: access ? (had ? 'Programmer PIN changed' : 'Programmer PIN set') : 'Programmer PIN cleared' });
    this.onRig(null);
    return { ok: true, message: access ? (had ? 'PIN changed' : 'PIN set') : 'PIN cleared' };
  }
  rigState(spaceId) {
    const S = this.space(spaceId);
    const rig = this._rigOf(S), looks = this._looksNow(S.id), locked = this._lockedGroups(S);
    const usedBy = {};
    for (const [g, d] of Object.entries(S.groups)) usedBy[g] = { fixtures: d.fixtures.map(f => f[0]), looks: Object.entries(looks).filter(([, def]) => def?.groups?.[g] != null || def?.palettes?.[g]).map(([n]) => n), locked: locked[g] || null };
    return {
      space: S.id, name: S.cfg.name, edited: !!this.rig[S.id], editedAt: this.rig[S.id]?.at || null, editedBy: this.rig[S.id]?.by || null,
      fixtures: rig.fixtures, fixtureTypes: rig.fixtureTypes, groups: Object.fromEntries(Object.entries(rig.groups).map(([g, d]) => [g, { ...d, ...usedBy[g] }])),
      palettes: rig.palettes, paletteKinds: PALETTE_KINDS,
      profiles: { ...Object.fromEntries(Object.entries(this.library).map(([id, t]) => [id, { ...t, library: true }])), ...rig.fixtureTypes },
      looks: Object.entries(looks).map(([n, d]) => ({ name: n, label: d?.label || n, layer: d?.layer || null, base: !!d?.base, priority: lookPriority(d), intensity: lookMerge(d) })),
      lookPriorityDefault: LOOK_PRIORITY_DEFAULT, subPriorityDefault: SUB_PRIORITY_DEFAULT,
      subs: this.subState(spaceId), manual: { ...S.manual },
      // other spaces' fixtures, so the patch grid shows what is already taken on a shared universe
      priorities: this.universePriorities(),
      others: [...this.spaces.values()].filter(o => o !== S).flatMap(o => (o.cfg.fixtures || []).map(f => ({ space: o.cfg.name, ch: f[0], u: f[2], addr: f[3], n: Math.max(1, Number(o.cfg.fixtureTypes?.[f[1]]?.footprint) || 1), label: f[4] || '' }))),
    };
  }
  fixtureUsage(spaceId, ch) { const S = this.space(spaceId); return fixtureUsage(this._rigOf(S), ch, this._looksNow(S.id)); }
  // One edit from the Setup screens. Checks (args.check) only answer what would be affected.
  editRig(spaceId, action, args = {}, { by = 'api', override = false } = {}) {
    const S = this.space(spaceId);
    if (action === 'reset') {
      if (!this.rig[S.id]) return { ok: true, message: 'Already as the station file has it' };
      if (S.onAir && !override) return { ok: false, refused: 'on-air lockout', message: `${S.cfg.name} ON AIR. Resetting the patch changes the output now. Override?` };
      delete this.rig[S.id];
      return this._rigChanged(S, 'reset', { by, note: 'Patch reset to the station file' }, { ok: true, message: `${S.cfg.name}: patch, groups and palettes back to the station file` });
    }
    const work = structuredClone(this._rigOf(S));
    const others = [...this.spaces.values()].filter(o => o !== S).map(o => ({ space: o.cfg.name, fixtures: o.cfg.fixtures || [], fixtureTypes: o.cfg.fixtureTypes || {} }));
    const looks = this._looksNow(S.id);
    const r = editRig(work, action, args, { library: this.library, others, looks, locked: this._lockedGroups(S) });
    if (args.check) return r;
    // Most edits change what this space is putting out right now, so they follow the on-air lockout.
    if (S.onAir && !override && action !== 'editGroup') return { ok: false, refused: 'on-air lockout', message: `${S.cfg.name} ON AIR. This ${action.replace(/[A-Z]/g, m => ' ' + m.toLowerCase())} can change the output now. Override?` };
    this.rig[S.id] = { ...work, at: new Date(this.now()).toISOString(), by };
    const res = this._rigChanged(S, action, { by, note: r.message }, r);
    // A deleted fixture's recorded levels come out of the looks (new versions, so it can be rolled back).
    if (action === 'deleteFixture') {
      const f = r.deleted;
      const dead = new Set((res.deadKeys || []));
      delete res.deadKeys;
      for (const { look } of r.looks || []) {
        const def = this.lookDef(S.id, look);
        const ch = Object.fromEntries(Object.entries(def.channels || {}).filter(([k]) => !dead.has(k)));
        if (Object.keys(ch).length !== Object.keys(def.channels || {}).length) this.saveLook(S.id, look, { ...structuredClone(def), channels: ch }, { by, note: `Channel ${f} deleted from the patch` });
      }
    }
    return res;
  }
  _rigChanged(S, action, { by, note }, r) {
    const old = S.cfg;
    S.cfg = this._effectiveCfg(S.baseCfg);
    this._buildGroups(S, S.cfg);
    if (action === 'deleteFixture') {
      const f = old.fixtures.find(x => x[0] === r.deleted), t = old.fixtureTypes?.[f?.[1]];
      r = { ...r, deadKeys: f ? Array.from({ length: Math.max(1, t?.footprint || 1) }, (_, i) => `${f[2]}/${f[3] + i}`) : [] };
    }
    this._updateLooksTag();
    this.persistRig(this.rig);
    this.log('rig', { space: S.id, action, by, message: note });
    this._retarget(S, 0);
    this.onChange('space', S.id);
    this.onRig(S.id);
    return r;
  }

  // ---------- chases (the "hits" bank) ----------
  chaseDef(spaceId, name) { return this.space(spaceId).cfg.chases?.[name] || null; }
  _stepMs(step) { return Math.max(50, ((step.fade ?? 0) + (step.hold ?? 0.5)) * 1000); }

  fireChase(spaceId, name, { source = 'api', by = source, override = false, loop } = {}) {
    const S = this.space(spaceId);
    const def = this.chaseDef(spaceId, name);
    if (!def || !def.steps?.length) throw new Error(`Unknown chase "${name}" for ${S.cfg.name}`);
    if (S.onAir && !SOURCES_ALLOWED_ON_AIR.has(source) && !override) {
      this.log('refused', { space: spaceId, chase: name, source, by, reason: 'on-air lockout' });
      return { ok: false, refused: 'on-air lockout', message: `${S.cfg.name} ON AIR. Locked.` };
    }
    if (S.panic) {
      this.log('refused', { space: spaceId, chase: name, source, by, reason: 'work light on' });
      return { ok: false, refused: 'work light', message: `${S.cfg.name} PANIC active. Release first.` };
    }
    const now = this.now();
    const doLoop = loop ?? !!def.loop;
    const prevLook = S.chase ? S.chase.prevLook : S.look; // a hit fired over a hit still returns to the look underneath
    S.preview = null;
    S.chase = { name, step: 0, stepAt: now, startedAt: now, endsAt: doLoop ? null : now + (def.runSec ?? 20) * 1000, loop: doLoop, prevLook, source, by };
    if (S.sensor) S.sensor.auto = false;
    this._touch(S);
    this._retarget(S, def.steps[0].fade ?? 0);
    this.log('chase', { space: spaceId, chase: name, loop: doLoop, runSec: doLoop ? null : def.runSec ?? 20, returnTo: prevLook, source, by, ...(override ? { override: true } : {}) });
    return { ok: true, space: spaceId, chase: name, loop: doLoop };
  }

  stopChase(spaceId, { source = 'api', by = source, override = false, reason = 'stopped' } = {}) {
    const S = this.space(spaceId);
    if (!S.chase) return { ok: true, running: false };
    if (S.onAir && !SOURCES_ALLOWED_ON_AIR.has(source) && !override) {
      this.log('refused', { space: spaceId, chase: S.chase.name, action: 'stop', source, by, reason: 'on-air lockout' });
      return { ok: false, refused: 'on-air lockout', message: `${S.cfg.name} ON AIR. Locked.` };
    }
    const { name } = S.chase, prevLook = S.look;
    const def = this.chaseDef(spaceId, name);
    S.chase = null;
    this._touch(S);
    this._retarget(S, def?.returnFadeSec ?? 2);
    this.log('chase-stop', { space: spaceId, chase: name, reason, returnTo: prevLook, source, by });
    return { ok: true, running: false, returnTo: prevLook };
  }

  // Advance a running chase. The timeline is fixed by the start time, so two copies stay in step.
  _advanceChase(S, now) {
    const c = S.chase;
    if (!c) return;
    const def = this.chaseDef(S.id, c.name);
    if (!def) { S.chase = null; return; }
    if (!this.passive && c.endsAt != null && now >= c.endsAt) {
      this.stopChase(S.id, { source: 'system', by: 'chase timer', reason: 'run time over' });
      return;
    }
    let moved = false, guard = 0;
    while (now >= c.stepAt + this._stepMs(def.steps[c.step]) && guard++ < 1000) {
      c.stepAt += this._stepMs(def.steps[c.step]);
      c.step = (c.step + 1) % def.steps.length;
      moved = true;
    }
    if (moved) {
      // the step's fade starts at its place on the timeline, not at whichever tick noticed it
      this._retarget(S, def.steps[c.step].fade ?? 0, { start: Math.min(now, c.stepAt) });
    }
  }

  // rooftop sensor
  sensorReading(spaceId, lux) {
    const S = this.space(spaceId);
    if (!S.sensor) throw new Error(`${S.cfg.name} has no light sensor`);
    S.sensor.lux = Math.max(0, Number(lux));
    if (S.sensor.smooth == null) S.sensor.smooth = S.sensor.lux;
    this.health.sensor = { at: this.now(), space: spaceId };
    return { ok: true };
  }
  setSensorMode(spaceId, { auto, hold, trim, floor, ceiling } = {}, { by = 'api', source = 'api', override = false } = {}) {
    const S = this.space(spaceId);
    if (!S.sensor) throw new Error(`${S.cfg.name} has no light sensor`);
    if (auto !== undefined && S.onAir && !SOURCES_ALLOWED_ON_AIR.has(source) && !override) {
      return { ok: false, refused: 'on-air lockout', message: `${S.cfg.name} ON AIR. Locked.` };
    }
    if (auto !== undefined) { S.sensor.auto = !!auto; if (auto) S.look = 'auto'; }
    if (hold !== undefined) S.sensor.hold = !!hold;
    if (trim !== undefined) S.sensor.trim = clamp(Number(trim), -30, 30);
    if (floor !== undefined) S.sensor.floor = clamp(Number(floor), 0, 100);
    if (ceiling !== undefined) S.sensor.ceiling = clamp(Number(ceiling), 0, 100);
    this._touch(S);
    this._updateSensorLevel(S, true);
    S.sensor.applied = S.sensor.level;
    this._retarget(S, 1);
    this.log('sensor', { space: spaceId, auto: S.sensor.auto, hold: S.sensor.hold, trim: S.sensor.trim, floor: S.sensor.floor, ceiling: S.sensor.ceiling, by });
    return { ok: true };
  }
  _updateSensorLevel(S, force = false) {
    const s = S.sensor;
    if (!s || s.smooth == null) return false;
    if (s.hold && !force && s.level != null) return false;
    const base = luxToLevel(S.cfg.sensor.curve, s.smooth);
    s.level = clamp(clamp(base + s.trim, s.floor, s.ceiling), 0, 100);
    return true;
  }

  // ---------- versioned looks ----------
  saveLook(spaceId, name, def, { by = 'api', note = '' } = {}) {
    const S = this.space(spaceId);
    if (!/^[a-z0-9_-]{1,32}$/i.test(name)) throw new Error('Look names are letters, numbers, - and _ (32 max)');
    const rec = this.looks[spaceId][name] ||= { current: 0, versions: [] };
    const v = (rec.versions.at(-1)?.v || 0) + 1;
    const prev = rec.current ? this.lookDef(spaceId, name) : null;
    const was = rec.current;
    const clean = { label: def.label || prev?.label || name, fade: def.fade ?? prev?.fade ?? 3, ...(def.level != null || prev?.level != null ? { level: def.level ?? prev.level } : {}), groups: def.groups || {}, ...(def.channels ? { channels: def.channels } : {}) };
    for (const k of ['layer', 'base', 'then', 'workLights', 'priority', 'intensity']) { const x = def[k] ?? prev?.[k]; if (x != null) clean[k] = x; }
    if (clean.priority != null && !(Number.isInteger(clean.priority) && clean.priority >= 1 && clean.priority <= 10)) throw new Error('Look priority is a whole number from 1 to 10 (5 is normal)');
    if (clean.intensity != null && !['ltp', 'htp'].includes(clean.intensity)) throw new Error('Look intensity is ltp or htp');
    if (clean.priority === LOOK_PRIORITY_DEFAULT) delete clean.priority;
    if (clean.intensity === 'ltp') delete clean.intensity;
    if (def.palettes && Object.keys(def.palettes).length) clean.palettes = def.palettes;
    rec.versions.push({ v, at: new Date(this.now()).toISOString(), by, note, def: clean });
    rec.current = v;
    this._updateLooksTag();
    this.log('save', { space: spaceId, look: name, version: v, by, note });
    this.persist(this.looks);
    const live = S.look === name || S.stack.includes(name) || S.chase?.prevLook === name
      || Object.entries(S.lists).some(([id, rt]) => rt.q != null && this.listDef(S.id, id)?.cues.some(c => c.look === name));
    if (live && S.onAir) {
      // On-air edit lock: the new version is saved, but output keeps the version that was fired until it is fired again.
      if (was && !S.held[name]) S.held[name] = was;
      this.log('held', { space: spaceId, look: name, version: v, onOutput: S.held[name] || null, by });
      this.onChange('space', spaceId);
      return { ok: true, version: v, held: true, message: `Saved v${v}. ${S.cfg.name} is ON AIR: output keeps the old version until you fire it.` };
    }
    delete S.held[name];
    if (live) this._retarget(S, 1);
    return { ok: true, version: v };
  }
  // Cue edits from the KGO 3D cue editor: each cue's levels by channel number, saved as one look per cue.
  // Channels map to addresses through this space's patch (the intensity parameter); channels it lacks are reported, not guessed.
  // colors: { ch: { red: 0-100, green, blue, ... } } from the cue. A fixture with no intensity parameter (virtual
  // intensity, as Eos calls it) gets its colour emitters scaled by the level, as the console does; white when no colour came.
  // A fixture with an intensity parameter gets its level there and its colour emitters as sent.
  saveCueLooks(spaceId, cues, { by = 'api', note = '' } = {}) {
    const S = this.space(spaceId), types = S.cfg.fixtureTypes || {}, fx = S.cfg.fixtures || [];
    const r2 = v => Math.round(v * 100) / 100;
    const outOf = (ch, lv, col) => {   // null: not in the patch · []: nothing that carries light
      const f = fx.find(x => Number(x[0]) === Number(ch)); if (!f) return null;
      const t = types[f[1]] || {}, ps = t.params || [], at = p => `${f[2]}/${f[3] + p[1] - 1}`;
      const cv = p => { const v = col?.[String(p[0]).toLowerCase().replace(/[\s-]/g, '_')]; return v == null || !Number.isFinite(Number(v)) ? null : clamp(Number(v), 0, 100); };
      const ip = !t.virtualIntensity && ps.find(x => /^(intens|intensity|dimmer)$/i.test(x[0])), em = ps.filter(x => isEmitter(x[0]));
      if (ip) return [[at(ip), lv], ...em.filter(p => cv(p) != null).map(p => [at(p), cv(p)])];
      return em.map(p => [at(p), r2((cv(p) ?? 100) * lv / 100)]);
    };
    if (!Array.isArray(cues) || !cues.length) throw new Error('No cues to save');
    const saved = [], deleted = [], missing = new Set(), noIntens = new Set(), virt = new Set();
    for (const c of cues) {
      const name = String(c?.look || '');
      if (c.delete) { if (this.looks[spaceId]?.[name]?.current) { this.deleteLook(spaceId, name, { by }); deleted.push(name); } continue; }
      const channels = {};
      for (const [ch, lv] of Object.entries(c.levels || {})) {
        const out = outOf(ch, clamp(Number(lv) || 0, 0, 100), c.colors?.[ch]);
        if (!out) { missing.add(Number(ch)); continue; }
        if (!out.length) { noIntens.add(Number(ch)); continue; }
        const f = fx.find(x => Number(x[0]) === Number(ch)), t = types[f[1]] || {};
        if (t.virtualIntensity || !(t.params || []).some(x => /^(intens|intensity|dimmer)$/i.test(x[0]))) virt.add(Number(ch));
        for (const [a, v] of out) channels[a] = v;
      }
      const r = this.saveLook(spaceId, name, { label: String(c.label || name).slice(0, 60), channels, groups: {} }, { by, note: note || 'From the KGO 3D cue editor' });
      saved.push({ look: name, version: r.version });
    }
    const miss = [...missing].sort((a, b) => a - b), noi = [...noIntens].sort((a, b) => a - b);
    return { ok: true, saved, deleted, missing: miss, noIntensity: noi, virtualIntensity: [...virt].sort((a, b) => a - b),
      message: `${saved.length} cue${saved.length === 1 ? '' : 's'} saved as looks${deleted.length ? `, ${deleted.length} deleted` : ''}${miss.length ? ` · not in the patch, left out: CH ${miss.join(', ')}` : ''}${virt.size ? ` · ${virt.size} CH by virtual intensity (colour scaled)` : ''}${noi.length ? ` · nothing that carries light, left out: CH ${noi.join(', ')}` : ''}` };
  }
  // A look's playback priority (1-10, 5 normal) and intensity merge (ltp or htp), from Setup. Saved as a new
  // version of the look, so it rolls back with the look and follows the on-air edit lock like any other save.
  setLookPlayback(spaceId, name, { priority, intensity } = {}, { by = 'Programmer' } = {}) {
    const def = this.lookDef(spaceId, name);
    if (!def) throw new Error(`Unknown look: ${name}`);
    const next = { ...structuredClone(def) };
    if (priority !== undefined) next.priority = priority == null ? LOOK_PRIORITY_DEFAULT : Number(priority);
    if (intensity !== undefined) next.intensity = intensity == null ? 'ltp' : String(intensity).toLowerCase();
    if (next.priority != null && !(Number.isInteger(next.priority) && next.priority >= 1 && next.priority <= 10)) throw new Error('Look priority is a whole number from 1 to 10 (5 is normal)');
    if (next.intensity != null && !['ltp', 'htp'].includes(next.intensity)) throw new Error('Look intensity is ltp or htp');
    if (lookPriority(next) === lookPriority(def) && lookMerge(next) === lookMerge(def)) return { ok: true, unchanged: true, priority: lookPriority(def), intensity: lookMerge(def) };
    const note = `Playback priority ${lookPriority(next)}, intensity ${lookMerge(next).toUpperCase()}`;
    const r = this.saveLook(spaceId, name, next, { by, note });
    return { ...r, priority: lookPriority(next), intensity: lookMerge(next), message: r.message || `${def.label || name}: ${note.toLowerCase().replace(/^p/, 'P')}` };
  }
  // ---------- submasters and manual ----------
  // A submaster is a fader over a recorded set of addresses. Its priority (8 unless set) is compared with the
  // cue that owns each address: higher wins, and at the same priority an HTP sub takes the brighter intensity.
  // A fader at 0 contributes nothing, so it does not black out the cue. Manual addresses are written after
  // every cue, submaster and the work-light hold.
  _subs(spaceId) { return this.rig._subs?.[spaceId] || {}; }
  subState(spaceId) {
    const S = this.space(spaceId);
    return Object.entries(this._subs(spaceId)).map(([id, d]) => ({
      id, label: d.label || id, priority: d.priority ?? SUB_PRIORITY_DEFAULT, intensity: d.intensity === 'ltp' ? 'ltp' : 'htp',
      channels: d.channels || null, fixtures: d.fixtures || null, groups: d.groups || [], inhibit: !!d.inhibit, level: S.subLevel?.[id] ?? 0,
    })).sort((a, b) => a.label.localeCompare(b.label));
  }
  _subContent(spec, had) {
    const raw = spec.fixtures ?? spec.channels ?? had?.fixtures ?? had?.channels;
    const text = typeof raw === 'string' ? raw : null;
    const dmx = text ? text.includes('/') : !!raw && Object.keys(raw).some(k => String(k).includes('/'));
    if (dmx) return { channels: parseAddressList(raw) };
    return { fixtures: parseFixtureChannels(raw) };
  }
  _subId(spaceId, spec) {
    const raw = String(spec.id || spec.label || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (raw && this._subs(spaceId)[raw]) return raw;
    if (raw && !spec.id) return raw;
    if (spec.id) return raw;
    let n = Object.keys(this._subs(spaceId)).length + 1;
    while (this._subs(spaceId)[`sub${n}`]) n++;
    return `sub${n}`;
  }
  saveSub(spaceId, spec = {}, { by = 'Programmer', override = false } = {}) {
    const S = this.space(spaceId);
    const id = this._subId(spaceId, spec);
    const had = this._subs(spaceId)[id];
    const content = this._subContent(spec, had);
    const groups = spec.groups != null ? [...new Set([].concat(spec.groups).map(String))].filter(n => S.groups[n]) : (had?.groups || []);
    const priority = spec.priority == null ? (had?.priority ?? SUB_PRIORITY_DEFAULT) : Number(spec.priority);
    if (!(Number.isInteger(priority) && priority >= 1 && priority <= 10)) throw new Error('Submaster priority is a whole number from 1 to 10 (8 wins over a normal cue)');
    let intensity = spec.intensity == null ? (had?.intensity || 'htp') : String(spec.intensity).toLowerCase();
    let inhibit = spec.inhibit == null ? !!had?.inhibit : !!spec.inhibit;
    if (intensity === 'inhibit') { inhibit = true; intensity = had?.intensity === 'ltp' ? 'ltp' : 'htp'; }
    if (!['ltp', 'htp'].includes(intensity)) throw new Error('Submaster intensity is ltp or htp');
    const affecting = inhibit ? (S.subLevel?.[id] ?? 100) < 100 : (S.subLevel?.[id] ?? 0) > 0;
    if (S.onAir && !override && had && affecting) return { ok: false, refused: 'on-air lockout', message: `${S.cfg.name} ON AIR. This submaster is affecting output. Override?` };
    const label = String(spec.label || had?.label || id).slice(0, 40);
    this.rig._subs ||= {};
    this.rig._subs[spaceId] ||= {};
    this.rig._subs[spaceId][id] = { label, priority, intensity, ...(inhibit ? { inhibit: true } : {}), ...content, ...(groups.length ? { groups } : {}) };
    if (S.subLevel[id] == null) S.subLevel[id] = inhibit ? 100 : 0;
    else if (inhibit && !had?.inhibit && S.subLevel[id] === 0) S.subLevel[id] = 100;
    this.persistRig(this.rig);
    this._retarget(S, 0);
    this.log('setup', { space: spaceId, by, message: `Submaster ${label} · ${inhibit ? 'INHIBIT' : `P${priority} ${intensity.toUpperCase()}`}` });
    this.onRig(spaceId);
    this.onChange('space', spaceId);
    return { ok: true, id, label, priority, intensity, level: S.subLevel[id], message: `Submaster ${label}` };
  }
  deleteSub(spaceId, id, { by = 'Programmer', override = false } = {}) {
    const S = this.space(spaceId);
    const d = this._subs(spaceId)[id];
    if (!d) return { ok: false, message: `No submaster ${id}` };
    const affecting = d.inhibit ? (S.subLevel?.[id] ?? 100) < 100 : (S.subLevel?.[id] ?? 0) > 0;
    if (S.onAir && !override && affecting) return { ok: false, refused: 'on-air lockout', message: `${S.cfg.name} ON AIR. This submaster is affecting output. Override?` };
    delete this.rig._subs[spaceId][id];
    if (!Object.keys(this.rig._subs[spaceId]).length) delete this.rig._subs[spaceId];
    if (this.rig._subs && !Object.keys(this.rig._subs).length) delete this.rig._subs;
    delete S.subLevel[id];
    this.persistRig(this.rig);
    this._retarget(S, 0);
    this.log('setup', { space: spaceId, by, message: `Submaster ${d.label || id} deleted` });
    this.onRig(spaceId);
    this.onChange('space', spaceId);
    return { ok: true, id, message: `Submaster ${d.label || id} deleted` };
  }
  // time: seconds, "10", "10/3" (up/down) or { up, down }. A hand fader move passes no time and is instant.
  setSubLevel(spaceId, id, level, { by = 'panel', time = null } = {}) {
    const S = this.space(spaceId);
    if (!this._subs(spaceId)[id]) throw new Error(`Unknown submaster: ${id}`);
    const n = round1(clamp(Number(level), 0, 100));
    if (!Number.isFinite(n)) throw new Error('Submaster level is 0 to 100');
    S.subFade ||= {};
    const from = S.subLevel[id] ?? (this._subs(spaceId)[id].inhibit ? 100 : 0);
    const t = time == null ? null : parseFade(time, 0);
    const secs = t == null ? 0 : n >= from ? t.up : t.down;
    delete S.subFade[id];
    if (secs > 0 && n !== from) S.subFade[id] = { from, to: n, t0: this.now(), ms: secs * 1000 };
    else S.subLevel[id] = n;
    this._touch(S);
    this._retarget(S, 0);
    this.onChange('space', spaceId);
    return { ok: true, id, level: n, time: secs || 0, by, message: secs ? `Sub ${id} to ${n} in ${secs}s` : `Sub ${id} at ${n}` };
  }
  _advanceSubFades(S, now) {
    if (!S.subFade) return false;
    let moved = false;
    for (const [id, f] of Object.entries(S.subFade)) {
      const p = Math.min(1, (now - f.t0) / f.ms);
      S.subLevel[id] = round1(f.from + (f.to - f.from) * p);
      if (p >= 1) delete S.subFade[id];
      moved = true;
    }
    if (moved) this._retarget(S, 0);
    return moved;
  }
  // channels sets or replaces those addresses, release drops keys, clear drops every manual address.
  setManual(spaceId, { channels, release, clear } = {}, { by = 'Programmer', override = false } = {}) {
    const S = this.space(spaceId);
    if (S.onAir && !override) return { ok: false, refused: 'on-air lockout', message: `${S.cfg.name} ON AIR. Manual values are locked until it is off air.` };
    if (clear) S.manual = {};
    for (const k of [].concat(release || [])) delete S.manual[k];
    if (channels != null && String(channels).trim() !== '' && !(typeof channels === 'object' && !Object.keys(channels).length)) Object.assign(S.manual, parseAddressList(channels));
    this._retarget(S, 0);
    this.log('setup', { space: spaceId, by, message: clear ? 'Manual cleared' : 'Manual values' });
    this.onChange('space', spaceId);
    return { ok: true, manual: { ...S.manual }, message: clear ? 'Manual cleared' : 'Manual values set' };
  }
  // PARK: forced values per address, above manual. Same shape as setManual: channels sets, release (UNPARK) drops
  // keys, clear drops every parked address. TAKE and CLEAR MANUAL leave it alone.
  setPark(spaceId, { channels, release, clear } = {}, { by = 'Programmer', override = false } = {}) {
    const S = this.space(spaceId);
    if (S.onAir && !override) return { ok: false, refused: 'on-air lockout', message: `${S.cfg.name} ON AIR. Park is locked until it is off air.` };
    S.park ||= {};
    if (clear) S.park = {};
    for (const k of [].concat(release || [])) delete S.park[k];
    if (channels != null && String(channels).trim() !== '' && !(typeof channels === 'object' && !Object.keys(channels).length)) Object.assign(S.park, parseAddressList(channels));
    this._retarget(S, 0);
    this.log('setup', { space: spaceId, by, message: clear ? 'Unpark all' : release && !channels ? 'Unpark' : 'Park' });
    this.onChange('space', spaceId);
    return { ok: true, park: { ...S.park }, message: clear ? 'Unparked all' : release && !channels ? 'Unparked' : 'Parked' };
  }
  _subAddrs(S, d) {
    const rows = [];
    if (d.fixtures) {
      for (const [ch, full] of Object.entries(d.fixtures)) {
        const f = (S.cfg.fixtures || []).find(x => x[0] === Number(ch));
        if (!f) continue;
        const t = S.cfg.fixtureTypes?.[f[1]];
        const addrs = t ? intensityAddrs(f, t) : [Number(f[3])];
        for (const a of addrs) rows.push([Number(f[2]), a - 1, clamp(full, 0, 100)]);
      }
    }
    for (const [key, full] of Object.entries(d.channels || {})) {
      const [u, c] = key.split('/').map(Number);
      rows.push([u, c - 1, clamp(full, 0, 100)]);
    }
    return rows;
  }
  _applySubs(S, out, own) {
    const list = Object.entries(this._subs(S.id)).sort((a, b) => (a[1].priority ?? SUB_PRIORITY_DEFAULT) - (b[1].priority ?? SUB_PRIORITY_DEFAULT) || a[0].localeCompare(b[0]));
    const scale = new Map();
    for (const [id, d] of list) {
      const level = (S.subLevel?.[id] ?? (d.inhibit ? 100 : 0)) / 100;
      if (d.inhibit) {
        if (level >= 1) continue;
        for (const [u, i, full] of this._subAddrs(S, d)) {
          const factor = 1 - (full / 100) * (1 - level);
          const k = `${u}/${i}`;
          scale.set(k, Math.min(scale.get(k) ?? 1, factor));
        }
        continue;
      }
      if (level <= 0) continue;
      const p = d.priority ?? SUB_PRIORITY_DEFAULT;
      const htp = d.intensity !== 'ltp';
      const write = (u, i, x) => {
        if (!out[u] || i < 0 || i > 511) return;
        const w = own?.[u]?.[i] || 0;
        if (p > w) { out[u][i] = x; if (own?.[u]) own[u][i] = p; }
        else if (p === w) out[u][i] = htp ? Math.max(out[u][i], x) : x;
      };
      for (const [u, i, full] of this._subAddrs(S, d)) write(u, i, full * 2.55 * level);
    }
    for (const [k, factor] of scale) {
      const [u, i] = k.split('/').map(Number);
      if (out[u] && i >= 0 && i < 512) out[u][i] *= factor;
    }
  }
  // SOURCE: which layer of the priority stack gives an address its value right now, top layer first.
  // key is "u/ch". Returns {key, value (percent), layer, name, under}: under is the looks layer beneath, for context.
  sourceOf(spaceId, key) {
    const S = this.space(spaceId);
    const [u, c] = String(key).split('/').map(Number), i = c - 1;
    const value = round1((S.target[u]?.[i] ?? 0) / 2.55);
    const names = d => { if (!d) return false; const m = {}; for (const x of S.universes) m[x] = new Float32Array(512).fill(-1); m[u] ||= new Float32Array(512).fill(-1); this._applyDef(S, d, m); return m[u][i] !== -1; };
    let looks = null;
    const items = S.preview ? [{ kind: 'look', name: 'preview', def: S.preview }] : this._levelTwo(S);
    let best = -1;
    for (const it of items) {
      const d = it.def;
      if (!d || !names(d) || lookPriority(d) < best) continue;
      best = lookPriority(d);
      if (it.kind === 'list') {
        // "LIST 2 cue 4 · T from cue 3 (look DESK)"
        const L = this.listDef(S.id, it.id), from = this._listOrigin(S, L, it.q, u * 512 + i);
        const lk = from?.look && from.moves?.[key] == null && from.blocked?.[key] == null ? ` (look ${this.lookDef(S.id, from.look)?.label || from.look})` : '';
        looks = { layer: 'list', name: `LIST ${it.id} cue ${it.q}${from && from.q !== it.q ? ` · T from cue ${from.q}` : ''}${lk}`, list: it.id, q: it.q, from: from?.q ?? null, tracked: !!from && from.q !== it.q };
      } else looks = { layer: S.preview ? 'preview' : 'look', name: this.lookDef(S.id, it.name)?.label || it.name };
    }
    const at = (layer, name) => ({ key, value, layer, name, under: looks });
    if (S.panic) return at('work light', 'WORK LIGHT');
    const grp = this._workLightsHeld(S);
    if (grp && grp.u === u && grp.ch.includes(c)) return at('work-light hold', grp.label || 'work lights');
    if (S.park?.[key] != null) return at('park', `PARK ${S.park[key]}%`);
    if (S.manual?.[key] != null) return at('manual', `MANUAL ${S.manual[key]}%`);
    for (const [id, d] of Object.entries(this._subs(S.id))) {
      const level = S.subLevel?.[id] ?? (d.inhibit ? 100 : 0);
      if ((d.inhibit ? level < 100 : level > 0) && this._subAddrs(S, d).some(([su, si]) => su === u && si === i)) return at('sub', `SUB ${d.label || id} at ${level}%`);
    }
    const step = S.chase && this.chaseDef(S.id, S.chase.name)?.steps[S.chase.step];
    if (step && names(step)) return at('fx', `FX ${S.cfg.chases?.[S.chase.name]?.label || S.chase.name}`);
    return looks ? { key, value, ...looks, under: null } : { key, value, layer: 'none', name: 'nothing', under: null };
  }
  _applyManual(S, out) { this._applyValues(out, S.manual); }
  _applyValues(out, values) {
    for (const [key, pct] of Object.entries(values || {})) {
      const [u, c] = key.split('/').map(Number);
      if (out[u]) out[u][c - 1] = clamp(Number(pct), 0, 100) * 2.55;
    }
  }
  // Save what the space is putting out right now as a look (channel levels)
  saveCurrentAsLook(spaceId, name, opts = {}) {
    const S = this.space(spaceId);
    const channels = {};
    for (const u of S.universes) S.cur[u].forEach((v, i) => { if (v > 0.5) channels[`${u}/${i + 1}`] = round1(v / 2.55); });
    return this.saveLook(spaceId, name, { label: opts.label || name, channels, groups: {} }, opts);
  }
  // Capture from another console (e.g. Eos) via sACN frames {universe: Uint8Array(512)}
  captureLook(spaceId, name, frames, opts = {}) {
    const S = this.space(spaceId);
    const channels = {};
    let n = 0;
    for (const u of S.universes) {
      const f = frames[u];
      if (!f) continue;
      n++;
      f.forEach((v, i) => { if (v > 0) channels[`${u}/${i + 1}`] = round1(v / 2.55); });
    }
    if (!n) throw new Error(`No sACN seen yet on universe ${S.universes.join(', ')}`);
    return this.saveLook(spaceId, name, { label: opts.label || name, channels, groups: {} }, { ...opts, note: opts.note || 'Captured from sACN' });
  }
  rollback(spaceId, name, version, { by = 'api' } = {}) {
    const rec = this.looks[spaceId]?.[name];
    if (!rec) throw new Error(`Unknown look ${name}`);
    const old = rec.versions.find(v => v.v === Number(version));
    if (!old) throw new Error(`No version ${version} of ${name}`);
    return this.saveLook(spaceId, name, structuredClone(old.def), { by, note: `Rollback to v${old.v}` });
  }
  history(spaceId, name) {
    const rec = this.looks[spaceId]?.[name];
    return rec ? { current: rec.current, versions: rec.versions.map(({ v, at, by, note }) => ({ v, version: v, at, by: by || 'unknown', note: note || '' })) } : null;
  }

  // ---------- cue lists (docs/design/tracking-spec.md) ----------
  // A list is one more layer in the looks level: its state at the current cue is merged with the look stack by
  // priority, then by when it last took (base looks sit underneath). The state is computed from the list's data
  // alone, never by replaying cues, so GO, BACK, GOTO and a restart all land on the same output.
  listDef(spaceId, listId) { return this.cueLists[spaceId]?.[String(listId)] || null; }
  _list(S, listId) {
    const L = this.listDef(S.id, listId);
    if (!L) throw new Error(`No cue list ${listId} in ${S.cfg.name}`);
    return L;
  }
  _rt(S, listId) {
    return (S.lists[String(listId)] ||= { q: null, takenAt: 0, startedAt: 0, completeAt: 0, followAt: null, hangAt: null, held: null, rushed: false, loops: {} });
  }
  // Fades started by a list carry its tag, so HOLD can freeze them and GO can start a delay or cut to the end.
  _tagOf(S, listId) {
    let n = S.tags.indexOf(String(listId));
    if (n < 0) { S.tags.push(String(listId)); n = S.tags.length - 1; }
    return n;
  }

  saveList(spaceId, listId, data = {}, { by = 'api' } = {}) {
    const S = this.space(spaceId), id = String(listId ?? '').trim();
    if (!/^[A-Za-z0-9_.-]{1,20}$/.test(id)) throw new Error('A list number is up to 20 letters, digits, dots, dashes or underscores');
    const L = this._normList(S, data);
    (this.cueLists[S.id] ||= {})[id] = L;
    this._materializeBlocks(S, L);
    this._listsChanged(S, id, { by, what: 'save' });
    return { ok: true, space: S.id, list: id, cues: L.cues.length };
  }
  deleteList(spaceId, listId, { by = 'api' } = {}) {
    const S = this.space(spaceId), id = String(listId);
    this._list(S, id);
    const rt = S.lists[id];
    delete this.cueLists[S.id][id];
    if (rt?.q != null) { this._resetRt(S, id, rt); this._retarget(S, this.ctl.defaultFadeSec ?? 3, { tag: this._tagOf(S, id) }); }
    delete S.lists[id];
    this._listsChanged(S, null, { by, what: 'delete', list: id });
    return { ok: true, space: S.id, list: id, deleted: true };
  }
  _normList(S, d) {
    const mode = d.mode ?? 'cue-only';
    if (!LIST_MODES.includes(mode)) throw new Error(`List mode is ${LIST_MODES.join(', ')}`);
    const role = d.role === 'hold' ? 'hold' : 'layer';
    const priority = d.priority == null ? (role === 'hold' ? 8 : LOOK_PRIORITY_DEFAULT) : Number(d.priority);
    if (!(Number.isInteger(priority) && priority >= 1 && priority <= 10)) throw new Error('List priority is a whole number from 1 to 10 (5 is normal)');
    if (role === 'hold' && priority < 8) throw new Error('A Hold list plays at priority 8 or above');
    const cues = (d.cues || []).map(c => this._normCue(S, c)).sort(byQ);
    for (let i = 1; i < cues.length; i++) if (cues[i].q === cues[i - 1].q) throw new Error(`Cue ${cues[i].q} is in the list twice`);
    return { label: String(d.label ?? ''), mode, priority, role, releaseOnBase: !!d.releaseOnBase, ...(d.intensity === 'htp' ? { intensity: 'htp' } : {}), cues };
  }
  _normCue(S, c) {
    const q = normQ(c.q), out = { q };
    if (c.label) out.label = String(c.label);
    if (c.look != null && c.look !== '') {
      if (!this.lookDef(S.id, c.look)) throw new Error(`Cue ${q}: no look ${c.look}`);
      out.look = String(c.look);
      if (Array.isArray(c.only) && c.only.length) out.only = c.only.map(String);
    }
    if (c.moves && Object.keys(c.moves).length) out.moves = parseMoves(c.moves, q);
    if (c.blocked && Object.keys(c.blocked).length) out.blocked = parseMoves(c.blocked, q);
    if (c.time != null && c.time !== '') out.time = parseFade(c.time, this.ctl.defaultFadeSec ?? 3);
    if (Array.isArray(c.discrete) && c.discrete.length) out.discrete = c.discrete.map(x => {
      if (!x?.target) throw new Error(`Cue ${q}: a discrete time names a target (group:NAME, a channel or u/ch)`);
      const attr = x.attr ?? 'all';
      if (!['all', 'intensity', 'colour', 'beam', 'focus'].includes(attr)) throw new Error(`Cue ${q}: discrete attr is all, intensity, colour, beam or focus`);
      return { target: String(x.target), attr, ...parseFade(x, 0) };
    });
    for (const k of ['follow', 'hang']) if (c[k] != null && c[k] !== '') {
      const n = Number(c[k]);
      if (!(n >= 0)) throw new Error(`Cue ${q}: ${k.toUpperCase()} is seconds, 0 or more`);
      out[k] = n;
    }
    if (c.link != null && c.link !== '') out.link = normQ(c.link);
    if (c.loop != null && c.loop !== '') {
      const inf = c.loop === 'inf' || c.loop === '∞' || c.loop === Infinity;
      if (!inf && !(Number.isInteger(Number(c.loop)) && Number(c.loop) >= 1)) throw new Error(`Cue ${q}: LOOP is a count of 1 or more, or inf`);
      out.loop = inf ? 'inf' : Number(c.loop);
    }
    if (c.block) out.block = true;
    if (c.allfade) out.allfade = true;
    return out;
  }
  // A BLOCK cue stores every value the list asserts at that point, so a later TRACK edit to an earlier cue
  // stops at it. Done when the cue is marked, so the cue keeps the values it had then.
  _materializeBlocks(S, L) {
    if (L.mode !== 'track') return;
    L.cues.forEach((c, i) => {
      if (!c.block || c.blocked || i === 0) return;
      const prev = this._listState(S, L, L.cues[i - 1].q) || new Map(), own = this._cueContrib(S, c), b = {};
      for (const [k, v] of prev) if (!own.has(k)) b[astr(k)] = pctOf(v);
      if (Object.keys(b).length) c.blocked = b;
    });
  }
  _listsChanged(S, listId, { by = 'api', what = 'edit', list = listId } = {}) {
    this.persistLists(this.cueLists);
    this._updateLooksTag();
    this.log('cuelist', { space: S.id, list, what, by });
    // A list on output shows its edit straight away, as a live look does.
    if (listId != null && S.lists[listId]?.q != null) {
      const L = this.listDef(S.id, listId);
      if (!L.cues.some(c => c.q === S.lists[listId].q)) S.lists[listId].q = [...L.cues].reverse().find(c => Number(c.q) < Number(S.lists[listId].q))?.q ?? null;
      this._retarget(S, 1, { tag: this._tagOf(S, listId) });
    }
    this.onChange('lists', S.id);
  }

  // What one cue asserts by itself: its look (or part of it), then its blocked values, then its own moves.
  // Map of address key (u*512 + i) -> DMX level.
  _cueContrib(S, cue) {
    const m = new Map();
    if (cue.look) {
      const d = this._liveDef(S, cue.look);
      if (d) {
        const mk = this._marks(S, [d]), allow = cue.only ? this._targetKeys(S, cue.only) : null;
        for (const [u, a] of Object.entries(mk)) for (let i = 0; i < 512; i++) {
          if (a[i] === -1) continue;
          const k = Number(u) * 512 + i;
          if (!allow || allow.has(k)) m.set(k, a[i]);
        }
      }
    }
    for (const src of [cue.blocked, cue.moves]) for (const [key, pct] of Object.entries(src || {})) m.set(akey(key), clamp(pct, 0, 100) * 2.55);
    return m;
  }
  // Addresses for "group:NAME", "u/ch" or a fixture channel ("143" or "ch:143").
  _targetKeys(S, targets) {
    const set = new Set(), types = S.cfg.fixtureTypes || {};
    const fx = f => { const t = types[f[1]]; if (t) for (const a of footprintAddrs(f, t)) set.add(Number(f[2]) * 512 + a - 1); };
    for (const o of targets) {
      let m;
      if ((m = /^group:(.+)$/.exec(o))) {
        const g = S.groups[m[1]];
        if (g?.u) { for (const c of g.ch) set.add(g.u * 512 + c - 1); for (const f of g.fixtures || []) fx(f); }
      } else if ((m = /^(\d+)\/(\d+)$/.exec(o))) set.add(Number(m[1]) * 512 + Number(m[2]) - 1);
      else if ((m = /^(?:ch:)?(\d+)$/.exec(o))) for (const f of S.cfg.fixtures || []) if (String(f[0]) === m[1]) fx(f);
    }
    return set;
  }
  // The list's state once cue q has completed (§2). CUE ONLY: that cue's contents. TRACK: every address moved in
  // cues up to q at its latest value, restarting at an ALLFADE cue. BLOCK values are stored moves (see above).
  _listState(S, L, q) {
    if (q == null) return null;
    const idx = L.cues.findIndex(c => c.q === q);
    if (idx < 0) return null;
    if (L.mode !== 'track') return this._cueContrib(S, L.cues[idx]);
    let st = new Map();
    for (let j = 0; j <= idx; j++) {
      const c = this._cueContrib(S, L.cues[j]);
      if (L.cues[j].allfade) st = c; else for (const [k, v] of c) st.set(k, v);
    }
    return st;
  }
  // The cue that gave an address its value at cue q (itself, or the earlier cue it tracks from).
  _listOrigin(S, L, q, k) {
    const idx = L.cues.findIndex(c => c.q === q);
    for (let j = idx; j >= 0; j--) {
      if (this._cueContrib(S, L.cues[j]).has(k)) return L.cues[j];
      if (L.mode !== 'track' || L.cues[j].allfade) break;
    }
    return null;
  }
  _activeLists(S) {
    const out = [];
    for (const [id, rt] of Object.entries(S.lists)) {
      if (rt.q == null) continue;
      const L = this.listDef(S.id, id), raw = L && this._listState(S, L, rt.q);
      if (raw) out.push({ kind: 'list', id, q: rt.q, order: rt.takenAt, def: { raw, priority: L.priority, ...(L.intensity === 'htp' ? { intensity: 'htp' } : {}) } });
    }
    return out;
  }
  // The looks level in merge order: base looks at the bottom, then the looks and lists by when each took.
  _levelTwo(S) {
    const items = [];
    if (S.cfg.ltp) {
      let last = -Infinity;
      for (const name of S.stack) {
        const def = this._liveDef(S, name), base = !!def?.base || name === 'off';
        const order = base ? -Infinity : Math.max(last, S.takenAt[name] ?? last);
        if (!base) last = order;
        items.push({ kind: 'look', name, def, order });
      }
    } else if (S.look) items.push({ kind: 'look', name: S.look, def: this._liveDef(S, S.look), order: -Infinity });
    items.push(...this._activeLists(S));
    return items.sort((a, b) => (a.order === b.order ? 0 : a.order < b.order ? -1 : 1));
  }
  _releaseOnBase(S) {
    for (const [id, rt] of Object.entries(S.lists)) {
      if (rt.q == null || !this.listDef(S.id, id)?.releaseOnBase) continue;
      this._resetRt(S, id, rt);
      this.log('cuelist', { space: S.id, list: id, what: 'released', note: 'base look taken' });
    }
  }
  _resetRt(S, id, rt) {
    if (rt.held) S.frozen.delete(this._tagOf(S, id));
    Object.assign(rt, { q: null, completeAt: 0, followAt: null, hangAt: null, held: null, rushed: false, loops: {} });
  }

  // The space a list lives in: the one named, else the first space that has a list with that number.
  findList(listId, spaceId = null) {
    if (spaceId) { this.space(spaceId); return spaceId; }
    for (const S of this.spaces.values()) if (this.listDef(S.id, listId)) return S.id;
    throw new Error(`No cue list ${listId}`);
  }
  // One entry point for panels, RossTalk, Companion and the command line: verb go | back | goto | hold | release.
  listCommand(spaceId, listId, verb, { q = null, time = null, ...o } = {}) {
    const sp = this.findList(String(listId), spaceId || null);
    switch (String(verb || 'go').toLowerCase()) {
      case 'go': return this.goList(sp, listId, o);
      case 'back': return this.backList(sp, listId, o);
      case 'goto': return this.gotoCue(sp, listId, q, { ...o, time: time === '' ? null : time });
      case 'hold': return this.holdList(sp, listId, o);
      case 'release': return this.releaseList(sp, listId, { ...o, time: time === '' ? null : time });
      default: throw new Error('A list command is go, back, goto, hold or release');
    }
  }

  // ---------- cue list playback ----------
  // On air: automation (RossTalk, closures, rundown, FOLLOW/HANG) never asks. A manual command follows the
  // controller's manualGoOnAir setting: ask (default: refused with ask: true until sent again with override),
  // allow, or block.
  _listGate(S, id, verb, { source, by, override, auto }) {
    if (!S.onAir || auto || SOURCES_ALLOWED_ON_AIR.has(source)) return null;
    const mode = this.ctl.manualGoOnAir ?? 'ask';
    if (mode === 'allow' || (mode === 'ask' && override)) return null;
    this.log('refused', { space: S.id, list: id, verb, source, by, reason: 'on-air lockout' });
    return mode === 'block'
      ? { ok: false, refused: 'on-air lockout', message: `${S.cfg.name} ON AIR. ${verb} on list ${id} is blocked.` }
      : { ok: false, refused: 'on-air lockout', ask: true, message: `${S.cfg.name} is ON AIR. ${verb} list ${id} anyway?` };
  }
  _nextQ(L, rt, consume) {
    const cues = L.cues;
    if (!cues.length) return null;
    if (rt.q == null) return cues[0].q;
    const cur = cues.find(c => c.q === rt.q);
    if (cur?.link != null && cues.some(c => c.q === cur.link)) {
      if (cur.loop == null || cur.loop === 'inf') return cur.link;
      const done = rt.loops[cur.q] || 0;
      if (done < cur.loop) { if (consume) rt.loops[cur.q] = done + 1; return cur.link; }
      if (consume) delete rt.loops[cur.q];
    }
    return cues.find(c => Number(c.q) > Number(rt.q))?.q ?? null;
  }
  _listResult(S, id, extra = {}) {
    const L = this.listDef(S.id, id), rt = this._rt(S, id), cue = L?.cues.find(c => c.q === rt.q);
    return { ok: true, space: S.id, list: id, q: rt.q, label: cue?.label || null, next: L ? this._nextQ(L, rt, false) : null, held: !!rt.held, ...extra };
  }
  goList(spaceId, listId, { source = 'api', by = source, override = false, auto = false, _advance = false } = {}) {
    const S = this.space(spaceId), id = String(listId), L = this._list(S, id), rt = this._rt(S, id);
    if (!L.cues.length) return { ok: false, message: `List ${id} has no cues` };
    const gate = this._listGate(S, id, 'GO', { source, by, override, auto });
    if (gate) return gate;
    const now = this.now(), tag = this._tagOf(S, id);
    if (rt.held && !_advance) {
      this._resume(S, id, rt);
      this.log('cuelist', { space: S.id, list: id, what: 'resume', q: rt.q, source, by });
      return this._listResult(S, id, { resumed: true });
    }
    if (!_advance && rt.q != null && now < rt.completeAt) {
      // GO during a delay starts the delayed part now; GO again during that fade cuts to the end.
      if (!rt.rushed && this._startDelayed(S, tag, now)) {
        rt.rushed = true; this._recomplete(S, id, rt, now);
        this.log('cuelist', { space: S.id, list: id, what: 'delay started', q: rt.q, source, by });
        return this._listResult(S, id, { delayStarted: true });
      }
      if (rt.rushed) {
        this._cutFades(S, tag); rt.rushed = false; this._recomplete(S, id, rt, now);
        this.log('cuelist', { space: S.id, list: id, what: 'cut to end', q: rt.q, source, by });
        return this._listResult(S, id, { cut: true });
      }
    }
    const q = this._nextQ(L, rt, true);
    if (q == null) return { ok: false, end: true, space: S.id, list: id, q: rt.q, message: `List ${id} is on its last cue` };
    return this._take(S, id, L, q, { source, by, verb: 'go' });
  }
  backList(spaceId, listId, { source = 'api', by = source, override = false, auto = false } = {}) {
    const S = this.space(spaceId), id = String(listId), L = this._list(S, id), rt = this._rt(S, id);
    if (rt.q == null) return { ok: false, space: S.id, list: id, message: `List ${id} is not running` };
    const prev = [...L.cues].reverse().find(c => Number(c.q) < Number(rt.q));
    if (!prev) return { ok: false, space: S.id, list: id, q: rt.q, message: `List ${id} is on its first cue` };
    const gate = this._listGate(S, id, 'BACK', { source, by, override, auto });
    if (gate) return gate;
    return this._take(S, id, L, prev.q, { fade: this.ctl.backTimeSec ?? 1, source, by, verb: 'back' });
  }
  gotoCue(spaceId, listId, q, { time = null, source = 'api', by = source, override = false, auto = false } = {}) {
    const S = this.space(spaceId), id = String(listId), L = this._list(S, id);
    q = normQ(q);
    if (!L.cues.some(c => c.q === q)) throw new Error(`List ${id} has no cue ${q}`);
    const gate = this._listGate(S, id, 'GOTO', { source, by, override, auto });
    if (gate) return gate;
    return this._take(S, id, L, q, { fade: time, source, by, verb: 'goto' });
  }
  holdList(spaceId, listId, { source = 'api', by = source } = {}) {
    const S = this.space(spaceId), id = String(listId);
    this._list(S, id);
    const rt = this._rt(S, id);
    if (rt.q == null) return { ok: false, space: S.id, list: id, message: `List ${id} is not running` };
    if (!rt.held) {
      rt.held = { at: this.now() };
      S.frozen.add(this._tagOf(S, id));
      S.fading = true;
      this.log('cuelist', { space: S.id, list: id, what: 'hold', q: rt.q, source, by });
      this.onChange('space', S.id);
    }
    return this._listResult(S, id);
  }
  releaseList(spaceId, listId, { time = null, source = 'api', by = source, override = false, auto = false } = {}) {
    const S = this.space(spaceId), id = String(listId);
    this._list(S, id);
    const rt = this._rt(S, id);
    if (rt.q == null) return { ok: true, space: S.id, list: id, q: null, unchanged: true };
    const gate = this._listGate(S, id, 'RELEASE', { source, by, override, auto });
    if (gate) return gate;
    this._resetRt(S, id, rt);
    this._touch(S);
    this._retarget(S, time ?? this.ctl.defaultFadeSec ?? 3, { tag: this._tagOf(S, id) });
    this.log('cuelist', { space: S.id, list: id, what: 'release', source, by });
    return { ok: true, space: S.id, list: id, q: null, released: true };
  }
  _take(S, id, L, q, { fade = null, source, by, verb }) {
    const rt = this._rt(S, id), now = this.now(), tag = this._tagOf(S, id);
    if (rt.held) this._resume(S, id, rt);
    const cue = L.cues.find(c => c.q === q);
    rt.q = q; rt.takenAt = ++this._seq; rt.startedAt = now; rt.rushed = false;
    const ownTimes = fade == null;
    const pf = parseFade(ownTimes ? cue.time : fade, this.ctl.defaultFadeSec ?? 3);
    const discrete = ownTimes ? this._discreteMap(S, cue) : null;
    this._touch(S);
    // The cue's own contents take its times even where the level does not change; tracked values sit still.
    this._retarget(S, pf, { tag, discrete, touch: this._marks(S, [{ raw: this._cueContrib(S, cue) }]) });
    const span = x => Math.max(x.delayUp + x.up, x.delayDown + x.down);
    const longest = Math.max(span(pf), ...(ownTimes ? (cue.discrete || []).map(span) : []));
    rt.completeAt = now + longest * 1000;
    rt.followAt = cue.follow != null ? rt.completeAt + cue.follow * 1000 : null;
    rt.hangAt = cue.hang != null ? now + cue.hang * 1000 : null;
    this.log('cue', { space: S.id, list: id, q, verb, source, by, ...(cue.label ? { label: cue.label } : {}) });
    return this._listResult(S, id);
  }
  _discreteMap(S, cue) {
    if (!cue.discrete?.length) return null;
    const m = new Map(), ni = this._nonIntensity(S);
    for (const d of cue.discrete) for (const k of this._targetKeys(S, [d.target])) {
      const intensity = !ni.has(`${(k / 512) | 0}/${k % 512}`);
      if (d.attr !== 'all' && (d.attr === 'intensity') !== intensity) continue;
      m.set(k, d);
    }
    return m;
  }
  _eachTagged(S, tag, fn) {
    for (const u of S.universes) {
      const ft = S.ft[u], cur = S.cur[u], to = S.target[u];
      for (let i = 0; i < 512; i++) if (ft[i] === tag && cur[i] !== to[i]) fn(u, i);
    }
  }
  _startDelayed(S, tag, now) {
    let n = 0;
    this._eachTagged(S, tag, (u, i) => {
      const up = S.target[u][i] >= S.from[u][i], d = up ? S.fdu[u][i] : S.fdd[u][i];
      if (now - S.fs[u][i] >= d) return;
      S.from[u][i] = S.cur[u][i]; S.fs[u][i] = now; S.fdu[u][i] = 0; S.fdd[u][i] = 0;
      S.fadeEnd = Math.max(S.fadeEnd, now + (up ? S.fu[u][i] : S.fd[u][i]));
      n++;
    });
    return n > 0;
  }
  _cutFades(S, tag) { this._eachTagged(S, tag, (u, i) => { S.cur[u][i] = S.target[u][i]; }); this.onChange('space', S.id); }
  // When the list's fades now end (after GO started a delay or cut), and FOLLOW from there.
  _recomplete(S, id, rt, now) {
    let end = now;
    this._eachTagged(S, this._tagOf(S, id), (u, i) => {
      const up = S.target[u][i] >= S.from[u][i];
      end = Math.max(end, S.fs[u][i] + (up ? S.fdu[u][i] + S.fu[u][i] : S.fdd[u][i] + S.fd[u][i]));
    });
    rt.completeAt = end;
    const cue = this.listDef(S.id, id)?.cues.find(c => c.q === rt.q);
    rt.followAt = cue?.follow != null ? end + cue.follow * 1000 : null;
  }
  _resume(S, id, rt) {
    const now = this.now(), tag = this._tagOf(S, id), dt = now - rt.held.at;
    for (const u of S.universes) { const ft = S.ft[u], fs = S.fs[u]; for (let i = 0; i < 512; i++) if (ft[i] === tag) fs[i] += dt; }
    S.fadeEnd = (S.fadeEnd || now) + dt;
    rt.completeAt += dt; rt.startedAt += dt;
    if (rt.followAt != null) rt.followAt += dt;
    if (rt.hangAt != null) rt.hangAt += dt;
    rt.held = null;
    S.frozen.delete(tag);
    S.fading = true;
    this.onChange('space', S.id);
  }
  // FOLLOW and HANG, from tick. A follower copy mirrors the leader instead.
  _advanceLists(S, now) {
    for (const [id, rt] of Object.entries(S.lists)) {
      if (rt.q == null || rt.held) continue;
      let why = null;
      if (rt.hangAt != null && now >= rt.hangAt) why = 'hang';
      else if (rt.followAt != null && now >= rt.followAt) why = 'follow';
      if (!why) continue;
      rt.hangAt = null; rt.followAt = null;
      if (this.listDef(S.id, id)) this.goList(S.id, id, { source: 'system', by: why, auto: true, _advance: true });
    }
  }

  // ---------- recording into cue lists ----------
  // values: {"u/ch": percent}; the programmer's MANUAL values unless given. mode: 'track' or 'cue-only' for this
  // one command; the list's own mode otherwise.
  recordCue(spaceId, listId, q, { values, mode, label, time, by = 'Programmer' } = {}) {
    const S = this.space(spaceId), id = String(listId);
    if (!this.listDef(S.id, id)) this.saveList(S.id, id, {}, { by });
    const L = this._list(S, id);
    q = q == null || q === '' ? String(Math.floor(Number(L.cues.at(-1)?.q ?? 0)) + 1) : normQ(q);
    const vals = parseMoves(values ?? S.manual, q);
    let cue = L.cues.find(c => c.q === q);
    const created = !cue;
    const prevQ = created ? [...L.cues].reverse().find(c => Number(c.q) < Number(q))?.q ?? null : q;
    const before = this._listState(S, L, prevQ) || new Map();
    const changed = {};
    for (const [k, pct] of Object.entries(vals)) { const old = before.get(akey(k)); if (old == null || Math.abs(old - pct * 2.55) > 0.01) changed[k] = pct; }
    if (created) { cue = { q }; L.cues.push(cue); L.cues.sort(byQ); }
    if (label != null) cue.label = String(label);
    if (time != null && time !== '') cue.time = parseFade(time, this.ctl.defaultFadeSec ?? 3);
    if (L.mode !== 'track' && created) {
      // a cue-only cue holds its whole state: what the list showed at the cue before, plus the changes
      const all = {};
      for (const [k, v] of before) all[astr(k)] = pctOf(v);
      cue.moves = { ...all, ...changed };
    } else cue.moves = { ...(cue.moves || {}), ...changed };
    if (!Object.keys(cue.moves).length) delete cue.moves;
    if (L.mode === 'track' && (mode ?? L.mode) === 'cue-only') this._restoreAfter(S, L, q, changed, before);
    this._listsChanged(S, id, { by, what: created ? 'record' : 're-record' });
    return { ok: true, space: S.id, list: id, q, created, moves: Object.keys(changed).length };
  }
  // UPDATE: TRACK writes each value into the cue that gives the address its value (it then tracks on);
  // CUE ONLY writes into this cue and restores the old value in the next one, so later cues look as before.
  updateCue(spaceId, listId, { q, values, mode, by = 'Programmer' } = {}) {
    const S = this.space(spaceId), id = String(listId), L = this._list(S, id);
    q = q == null || q === '' ? S.lists[id]?.q : normQ(q);
    if (q == null || !L.cues.some(c => c.q === q)) throw new Error(`List ${id}: no cue ${q ?? 'selected'} to update`);
    const vals = parseMoves(values ?? S.manual, q);
    const before = this._listState(S, L, q) || new Map();
    const m = L.mode === 'track' ? mode ?? 'track' : 'cue-only';
    for (const [k, pct] of Object.entries(vals)) {
      const owner = m === 'track' ? this._listOrigin(S, L, q, akey(k)) || L.cues.find(c => c.q === q) : L.cues.find(c => c.q === q);
      (owner.moves ||= {})[k] = pct;
    }
    if (L.mode === 'track' && m === 'cue-only') this._restoreAfter(S, L, q, vals, before);
    this._listsChanged(S, id, { by, what: `update ${m}` });
    return { ok: true, space: S.id, list: id, q, mode: m, moves: Object.keys(vals).length };
  }
  _restoreAfter(S, L, q, changed, before) {
    const next = L.cues[L.cues.findIndex(c => c.q === q) + 1];
    if (!next || next.allfade) return;
    const own = this._cueContrib(S, next);
    for (const k of Object.keys(changed)) {
      const key = akey(k);
      if (own.has(key) || !before.has(key)) continue;
      (next.moves ||= {})[k] = pctOf(before.get(key));
    }
  }
  // DELETE in a TRACK list: cue-only (default) pushes the cue's values into the next cue where it does not move
  // the address, so later cues keep their look; track lets them vanish.
  deleteCue(spaceId, listId, q, { mode = 'cue-only', by = 'Programmer' } = {}) {
    const S = this.space(spaceId), id = String(listId), L = this._list(S, id);
    q = normQ(q);
    const idx = L.cues.findIndex(c => c.q === q);
    if (idx < 0) throw new Error(`List ${id} has no cue ${q}`);
    const cue = L.cues[idx], next = L.cues[idx + 1];
    if (L.mode === 'track' && mode !== 'track' && next && !next.allfade) {
      const own = this._cueContrib(S, cue), nOwn = this._cueContrib(S, next);
      for (const [k, v] of own) if (!nOwn.has(k)) (next.moves ||= {})[astr(k)] = pctOf(v);
    }
    L.cues.splice(idx, 1);
    this._listsChanged(S, id, { by, what: `delete cue ${q}${L.mode === 'track' ? ` ${mode}` : ''}` });
    return { ok: true, space: S.id, list: id, deleted: q };
  }
  // Change a cue's label, look, times or flags (or add a blank point cue: no moves, so in TRACK it shows the
  // cue before it).
  editCue(spaceId, listId, q, patch = {}, { by = 'Programmer' } = {}) {
    const S = this.space(spaceId), id = String(listId), L = this._list(S, id);
    q = normQ(q);
    const idx = L.cues.findIndex(c => c.q === q);
    const old = idx < 0 ? { q } : L.cues[idx];
    const next = this._normCue(S, { ...old, ...patch, q });
    // a cue newly marked BLOCK takes the values it shows now; unmarked, it lets earlier cues track through again
    if (!next.block || (!old.block && !patch.blocked)) delete next.blocked;
    if (idx < 0) L.cues.push(next); else L.cues[idx] = next;
    L.cues.sort(byQ);
    this._materializeBlocks(S, L);
    this._listsChanged(S, id, { by, what: idx < 0 ? `add cue ${q}` : `edit cue ${q}` });
    return { ok: true, space: S.id, list: id, q, created: idx < 0 };
  }
  setListOptions(spaceId, listId, opts = {}, { by = 'Programmer' } = {}) {
    const S = this.space(spaceId), id = String(listId), L = this._list(S, id);
    const n = this._normList(S, { ...L, ...opts, cues: [] });
    Object.assign(L, { ...n, cues: L.cues });
    if (!n.intensity) delete L.intensity;
    this._listsChanged(S, id, { by, what: 'options' });
    return { ok: true, space: S.id, list: id, mode: L.mode, priority: L.priority, role: L.role, releaseOnBase: L.releaseOnBase };
  }

  // ---------- cue list views ----------
  listsState(spaceId) {
    const S = this.space(spaceId), now = this.now();
    return Object.entries(this.cueLists[S.id] || {}).map(([id, L]) => {
      const rt = S.lists[id], on = rt?.q != null, cue = on ? L.cues.find(c => c.q === rt.q) : null;
      return { id, label: L.label, mode: L.mode, priority: L.priority, role: L.role, releaseOnBase: L.releaseOnBase, cues: L.cues.length,
        q: on ? rt.q : null, cueLabel: cue?.label || null, next: this._nextQ(L, rt || { q: null, loops: {} }, false),
        held: !!rt?.held, running: on && !rt.held && now < rt.completeAt };
    });
  }
  // Every cue with the list's state at it: {"u/ch": {v: percent, t: true if tracked from an earlier cue}}.
  cueSheet(spaceId, listId) {
    const S = this.space(spaceId), id = String(listId), L = this._list(S, id);
    let st = new Map();
    const cues = L.cues.map(c => {
      const own = this._cueContrib(S, c);
      if (L.mode !== 'track' || c.allfade) st = new Map(own); else for (const [k, v] of own) st.set(k, v);
      const values = {};
      for (const [k, v] of st) values[astr(k)] = own.has(k) ? { v: round1(v / 2.55) } : { v: round1(v / 2.55), t: true };
      return { ...structuredClone(c), values };
    });
    const { cues: _, ...opts } = L;
    return { space: S.id, list: id, ...structuredClone(opts), q: S.lists[id]?.q ?? null, cues };
  }

  // ---------- time ----------
  tick() {
    const now = this.now();
    const dt = Math.max(0, (now - this._lastTick) / 1000);
    this._lastTick = now;
    let changed = false;
    const warnMs = (this.ctl.shutoffWarnMin ?? 5) * 60000;
    for (const S of this.spaces.values()) {
      this._advanceChase(S, now);
      if (!this.passive) this._advanceLists(S, now);
      if (!this.passive && this._advanceSubFades(S, now)) changed = true;
      if (this.passive) { if (this._step(S, now)) changed = true; continue; }
      // sensor smoothing (exponential, ~smoothingSec time constant)
      if (S.sensor && S.sensor.lux != null) {
        const tc = S.cfg.sensor.smoothingSec || 60;
        S.sensor.smooth += (S.sensor.lux - S.sensor.smooth) * (1 - Math.exp(-dt / tc));
        if (S.sensor.auto && !S.panic && this._updateSensorLevel(S)) {
          if (S.sensor.applied == null || Math.abs(S.sensor.level - S.sensor.applied) >= 0.5) {
            S.sensor.applied = S.sensor.level;
            this._retarget(S, S.cfg.sensor.fadeSec ?? 3);
          }
        }
      }
      // timed shutoff
      const min = S.cfg.idleShutoffMin || 0;
      if (min > 0 && S.look && S.look !== 'off' && !S.onAir && !S.panic && !S.chase) {
        const idle = now - S.lastActivity;
        if (!S.shutoffWarned && idle >= min * 60000 - warnMs) {
          S.shutoffWarned = true;
          this.log('shutoff-warning', { space: S.id, inMin: Math.max(0, Math.round((min * 60000 - idle) / 60000)) });
          this.onChange('space', S.id);
        }
        if (idle >= min * 60000) {
          this.fire(S.id, 'off', { source: 'shutoff', by: 'timer' });
          this.log('shutoff', { space: S.id, afterMin: min });
        }
      }
      if (this._step(S, now)) changed = true;
    }
    return changed;
  }

  // ---------- redundancy: whole-state snapshot for the peer ----------
  // Levels are sent sparse (non-zero channels only) with the fade's remaining time, so a follower
  // that imports it tracks the leader's output exactly, mid-fade included.
  exportState({ withLooks = false } = {}) {
    const now = this.now();
    const sparse = arrs => { const o = {}; for (const [u, a] of Object.entries(arrs)) { const m = {}; a.forEach((v, i) => { if (v > 0.001) m[i] = Math.round(v * 100) / 100; }); o[u] = m; } return o; };
    const spaces = {};
    for (const S of this.spaces.values()) {
      const remain = S.fading ? Math.max(0, (S.fadeEnd || 0) - now) : 0;
      spaces[S.id] = {
        look: S.look, onAir: S.onAir, panic: S.panic, linkedTo: S.linkedTo, trims: { ...S.trims }, cct: S.cct,
        preview: S.preview, stack: [...S.stack], held: { ...S.held }, takenAt: { ...S.takenAt },
        lists: Object.fromEntries(Object.entries(S.lists).filter(([, r]) => r.q != null).map(([id, r]) => [id, { q: r.q, takenAt: r.takenAt, held: !!r.held,
          completeInMs: Math.max(0, r.completeAt - now), followInMs: r.followAt == null ? null : r.followAt - now, hangInMs: r.hangAt == null ? null : r.hangAt - now, loops: { ...r.loops } }])),
        subLevel: { ...(S.subLevel || {}) }, manual: { ...(S.manual || {}) }, park: { ...(S.park || {}) },
        sensor: S.sensor ? { ...S.sensor } : null, idleMs: now - S.lastActivity, shutoffWarned: S.shutoffWarned,
        fadeRemainingMs: remain, cur: sparse(S.cur), target: sparse(S.target),
        chase: S.chase ? { name: S.chase.name, step: S.chase.step, stepElapsedMs: now - S.chase.stepAt, runElapsedMs: now - S.chase.startedAt,
          remainingMs: S.chase.endsAt == null ? null : Math.max(0, S.chase.endsAt - now), loop: S.chase.loop, prevLook: S.chase.prevLook, source: S.chase.source, by: S.chase.by } : null,
      };
    }
    return { looksTag: this.looksTag, seq: this._seq, spaces, rundown: structuredClone(this.rundown), ...(withLooks ? { looks: this.looks, rig: this.rig, cueLists: this.cueLists } : {}) };
  }
  importState(snap, { resumeFades = true } = {}) {
    const now = this.now();
    if (snap.rig) {
      // the leader's rig edits come with its looks: rebuild every space whose rig changed
      const before = JSON.stringify(this.rig);
      this.rig = structuredClone(snap.rig);
      if (JSON.stringify(this.rig) !== before) {
        for (const S of this.spaces.values()) { S.cfg = this._effectiveCfg(S.baseCfg); this._buildGroups(S, S.cfg); }
        this.persistRig(this.rig);
        this.onRig(null);
      }
    }
    if (snap.cueLists) { this.cueLists = structuredClone(snap.cueLists); this.persistLists(this.cueLists); }
    if (snap.looks || snap.cueLists) { if (snap.looks) this.looks = structuredClone(snap.looks); this._updateLooksTag(); }
    if (Number.isFinite(snap.seq)) this._seq = Math.max(this._seq, snap.seq);
    if (snap.rundown) this.rundown = { rows: Array.isArray(snap.rundown.rows) ? snap.rundown.rows : null, next: Number(snap.rundown.next) || 0 };

    for (const [id, x] of Object.entries(snap.spaces || {})) {
      const S = this.spaces.get(id);
      if (!S) continue;
      S.look = x.look; S.onAir = !!x.onAir; S.panic = !!x.panic; S.linkedTo = x.linkedTo || null;
      S.preview = x.preview || null;
      S.subLevel = { ...(x.subLevel || {}) };
      S.manual = { ...(x.manual || {}) };
      S.park = { ...(x.park || {}) };
      S.held = { ...(x.held || {}) };
      S.stack = (x.stack || []).filter(n => this.looks[id]?.[n]);
      S.takenAt = { ...(x.takenAt || {}) };
      // Cue lists come back on the cue they were on; their state is worked out from the list data, not replayed.
      S.frozen.clear(); S.lists = {};
      for (const [lid, r] of Object.entries(x.lists || {})) {
        const L = this.listDef(id, lid);
        if (!L || !L.cues.some(c => c.q === r.q)) continue;
        const rt = this._rt(S, lid);
        Object.assign(rt, { q: r.q, takenAt: r.takenAt || 0, startedAt: now, completeAt: now + (r.completeInMs || 0), loops: { ...(r.loops || {}) },
          followAt: r.followInMs == null ? null : now + r.followInMs, hangAt: r.hangInMs == null ? null : now + r.hangInMs, held: r.held ? { at: now } : null });
        if (rt.held) S.frozen.add(this._tagOf(S, lid));
        this._seq = Math.max(this._seq, rt.takenAt);
      }
      for (const g of Object.keys(S.trims)) if (x.trims && g in x.trims) S.trims[g] = x.trims[g];
      if (S.cfg.cct && x.cct != null) S.cct = x.cct;
      if (S.sensor && x.sensor) Object.assign(S.sensor, x.sensor);
      S.lastActivity = now - (x.idleMs || 0); S.shutoffWarned = !!x.shutoffWarned;
      S.chase = x.chase && this.chaseDef(id, x.chase.name) ? {
        name: x.chase.name, step: x.chase.step | 0, stepAt: now - (x.chase.stepElapsedMs || 0), startedAt: now - (x.chase.runElapsedMs || 0),
        endsAt: x.chase.remainingMs == null ? null : now + x.chase.remainingMs, loop: !!x.chase.loop, prevLook: x.chase.prevLook ?? null,
        source: x.chase.source, by: x.chase.by } : null;
      const fill = (dst, src) => { for (const u of S.universes) { dst[u].fill(0); for (const [i, v] of Object.entries((src || {})[u] || {})) dst[u][+i] = v; } };
      fill(S.cur, x.cur); fill(S.target, x.target);
      const remain = resumeFades ? x.fadeRemainingMs || 0 : 0;
      for (const u of S.universes) { S.from[u].set(S.cur[u]); S.fs[u].fill(now); S.fu[u].fill(remain); S.fd[u].fill(remain); S.fdu[u].fill(0); S.fdd[u].fill(0); S.ft[u].fill(0); }
      S.fadeStart = now; S.fadeMs = S.fadeUp = S.fadeDown = remain; S.delayUp = S.delayDown = 0; S.fadeEnd = now + remain; S.fading = remain > 0;
      if (!S.fading) for (const u of S.universes) S.cur[u].set(S.target[u]);
    }
    this.onChange('import');
  }

  // ---------- trigger map (RossTalk strings, GPI, CC, closures) ----------
  // The station file's "triggers" is the default; a programmer's Setup edit (rig._triggers) replaces the whole map
  // and goes to the peer copy, like TSL.
  triggerMap(station) { return this.rig._triggers || station || {}; }
  setTriggers(map, { by = 'Programmer' } = {}) {
    let msg;
    if (map == null) { delete this.rig._triggers; msg = 'Triggers back to the station file'; }
    else { const t = normTriggers(map); this.rig._triggers = t; msg = `Triggers edited (${Object.values(t).reduce((n, m) => n + Object.keys(m).length, 0)} mapped)`; }
    this._updateLooksTag();
    this.persistRig(this.rig);
    this.log('setup', { by, message: msg });
    this.onRig(null);
    this.onChange('triggers');
    return { ok: true, triggers: this.rig._triggers || null, message: msg };
  }

  // ---------- output ----------
  // ---------- sACN priority, per universe ----------
  // Each universe goes out at one priority, set by the programmer in Setup (rig._universes, saved in rig.json and
  // copied to the peer) or else the station file's (the highest space priority on it, normally 150). Panic and the
  // backup copy move with it, keeping the station file's spacing: at 150 the leader sends 150, a panic 200, the
  // backup copy 140 (190 in panic); set a universe to 120 and they become 120, 170, 110 and 160. So the main
  // controller always wins over the backup, and a panic over both, on every universe.
  _basePriority(u) {
    let best = 0;
    for (const S of this.spaces.values()) if (S.universes.includes(Number(u))) best = Math.max(best, S.cfg.priority ?? 150);
    return best || 150;
  }
  universePriority(u) {
    const set = this.rig._universes?.[String(u)]?.priority;
    const base = Number.isInteger(set) ? set : this._basePriority(u);
    const sacn = this.ctl.sacn || {};
    const lift = (sacn.panicPriority ?? 200) - 150, drop = 150 - (sacn.backupPriority ?? 140);
    const clamp = v => Math.max(1, Math.min(200, v));
    return { priority: base, set: Number.isInteger(set), stationDefault: this._basePriority(u), panic: clamp(base + lift), backup: clamp(base - drop), backupPanic: clamp(base + lift - drop) };
  }
  universePriorities() {
    const us = new Set([...this.spaces.values()].flatMap(S => S.universes));
    for (const u of Object.keys(this.rig._universes || {})) us.add(Number(u));
    return Object.fromEntries([...us].sort((a, b) => a - b).map(u => [u, this.universePriority(u)]));
  }
  // Programmer only (Setup). priority null puts the universe back to the station file's.
  setUniversePriority(u, priority, { by = 'Programmer' } = {}) {
    u = Number(u);
    if (!Number.isInteger(u) || u < 1 || u > 63999) throw new Error('Universe is 1 to 63999');
    const before = this.universePriority(u).priority;
    const all = { ...(this.rig._universes || {}) };
    if (priority == null || priority === '') delete all[u];
    else {
      const p = Number(priority);
      if (!Number.isInteger(p) || p < 11 || p > 190) throw new Error('Priority is 11 to 190, so the backup copy (10 lower) and a panic (50 higher, up to 200) still fit');
      all[u] = { priority: p };
    }
    if (Object.keys(all).length) this.rig._universes = all; else delete this.rig._universes;
    const now = this.universePriority(u);
    this._updateLooksTag();
    this.persistRig(this.rig);
    this.log('setup', { by, message: `Universe ${u} sACN priority ${before} to ${now.priority}${now.set ? '' : ' (station file)'}` });
    this.onRig(null);
    this.onChange('priority');
    return { ok: true, universe: u, ...now, message: `Universe ${u} now sends at ${now.priority} (panic ${now.panic}, backup ${now.backup})` };
  }

  // ---------- TSL UMD (tally text to the multiviewer) ----------
  // Per space: {protocol: 'udp'|'tcp'|'off', host, port, version: '3.1'|'5', index, screen, label}. The station file's
  // space "tsl" is the default; a programmer's Setup edit (rig._tsl) replaces it and goes to the peer copy.
  tslConfig(spaceId) {
    const S = this.space(spaceId);
    const set = this.rig._tsl?.[S.id];
    const c = set || S.cfg.tsl || null;
    return c ? { ...normTsl(c), from: set ? 'setup' : 'station' } : null;
  }
  tslConfigs() { return Object.fromEntries([...this.spaces.keys()].map(id => [id, this.tslConfig(id)])); }
  setTsl(spaceId, cfg, { by = 'Programmer' } = {}) {
    const S = this.space(spaceId);
    const all = { ...(this.rig._tsl || {}) };
    let msg;
    if (cfg == null) { delete all[S.id]; msg = `${S.cfg.name} tally back to the station file`; }
    else {
      const c = normTsl(cfg);
      if (c.protocol !== 'off') {
        if (!/^[A-Za-z0-9.-]{1,253}$/.test(c.host)) throw new Error('TSL host is an IP address or host name');
        if (!(c.port >= 1 && c.port <= 65535)) throw new Error('TSL port is 1 to 65535');
        if (!(c.index >= 0 && c.index <= (c.version === '5' ? 65534 : 126))) throw new Error(c.version === '5' ? 'TSL 5 index is 0 to 65534' : 'TSL 3.1 address is 0 to 126');
      }
      all[S.id] = c;
      msg = c.protocol === 'off' ? `${S.cfg.name} tally off` : `${S.cfg.name} tally to ${c.host}:${c.port} (${c.protocol.toUpperCase()}, TSL ${c.version}, index ${c.index})`;
    }
    if (Object.keys(all).length) this.rig._tsl = all; else delete this.rig._tsl;
    this._updateLooksTag();
    this.persistRig(this.rig);
    this.log('setup', { by, message: msg });
    this.onRig(null);
    this.onChange('tsl');
    return { ok: true, space: S.id, tsl: this.tslConfig(S.id), message: msg };
  }

  // ---------- output ----------
  // Universe -> {data: Uint8Array(512), priority}. Spaces sharing a universe merge highest-takes-precedence; the
  // universe's priority, or its panic priority if any space on it is in panic.
  outputs() {
    const out = {};
    if (this.outputRole === 'syncing') return out;
    const follower = this.outputRole === 'follower' || this.sacnBackup;
    const pri = {};
    for (const S of this.spaces.values()) {
      for (const u of S.universes) {
        const o = out[u] ||= { data: new Uint8Array(512), priority: 0 };
        const c = this._shaped(S, u);
        for (let i = 0; i < 512; i++) { const v = Math.round(c[i]); if (v > o.data[i]) o.data[i] = v; }
        if (S.panic) (pri[u] ||= {}).panic = true;
      }
    }
    for (const u of Object.keys(out)) {
      const p = this.universePriority(u), panic = pri[u]?.panic;
      out[u].priority = follower ? (panic ? p.backupPanic : p.backup) : (panic ? p.panic : p.priority);
    }
    return out;
  }

  // Output shaping, the last step before DMX (after the whole priority stack): per intensity address a dimmer
  // curve, a range (min = preheat, max = cap) and a ramp limit (seconds for 0 to full, up and down). Set on the
  // fixture type as output: {curve, min, max, rampUp, rampDown}; a space's outputs: {"u/ch": {...}} overrides one
  // address. Addresses with no profile pass straight through.
  _outProfiles(S) {
    const c = S._outP;
    if (c && c.fixtures === S.cfg.fixtures && c.types === S.cfg.fixtureTypes && c.over === S.cfg.outputs) return c.map;
    const map = new Map(), types = S.cfg.fixtureTypes || {};
    for (const f of S.cfg.fixtures || []) {
      const t = types[f[1]];
      if (t?.output) for (const a of intensityAddrs(f, t)) map.set(`${f[2]}/${a - 1}`, t.output);
    }
    for (const [k, o] of Object.entries(S.cfg.outputs || {})) { const [u, ch] = k.split('/').map(Number); map.set(`${u}/${ch - 1}`, { ...(map.get(`${u}/${ch - 1}`) || {}), ...o }); }
    S._outP = { fixtures: S.cfg.fixtures, types: S.cfg.fixtureTypes, over: S.cfg.outputs, map };
    return map;
  }
  _shaped(S, u) {
    const map = this._outProfiles(S);
    if (!map.size) return S.cur[u];
    const now = this.now(), out = Float32Array.from(S.cur[u]);
    S._ramp ||= {}; S._rampAt ||= {}; S._rampAt[u] ||= now; // per universe, so a space with two universes ramps on both
    const dt = (now - S._rampAt[u]) / 1000;
    for (const [k, p] of map) {
      const [pu, i] = k.split('/').map(Number);
      if (pu !== Number(u)) continue;
      let x = clamp(out[i] / 255, 0, 1);
      x = shapeCurve(p.curve, x);
      const lo = clamp(Number(p.min ?? 0), 0, 100) / 100, hi = clamp(Number(p.max ?? 100), 0, 100) / 100;
      x = lo + (hi - lo) * x;
      if (p.rampUp || p.rampDown) {
        const r = S._ramp[k] ?? x, d = x - r, lim = d > 0 ? (p.rampUp ? dt / p.rampUp : 1) : (p.rampDown ? dt / p.rampDown : 1);
        x = Math.abs(d) <= lim ? x : r + Math.sign(d) * lim;
        S._ramp[k] = x;
      }
      out[i] = x * 255;
    }
    S._rampAt[u] = now;
    return out;
  }

  // Group levels in percent for each space: what a visualizer needs.
  groupLevels() {
    const out = {};
    for (const S of this.spaces.values()) {
      const groups = {};
      let sum = 0, n = 0;
      for (const [g, grp] of Object.entries(S.groups)) {
        let s = 0;
        for (const c of grp.ch) s += S.cur[grp.u][c - 1];
        const pct = grp.ch.length ? round1(s / grp.ch.length / 2.55) : 0;
        groups[g] = pct;
        if (g !== (S.cfg.cct?.group) && g !== 'work' && g !== S.cfg.workLights?.group) { sum += pct; n++; }
      }
      out[S.id] = { master: n ? round1(sum / n) : 0, groups, cct: S.cct, work: S.panic };
    }
    return out;
  }

  // ---------- shared rundown: one cue list for every panel, the Stream Deck and PCR triggers ----------
  _studio() { return this.spaces.get(this.panel.studio) || this.spaces.values().next().value; }
  _rundownRows() {
    const S = this._studio();
    const rows = this.rundown.rows ?? (S?.cfg.dayparts || []).map(look => ({ space: S.id, look }));
    return rows.filter(r => this.spaces.has(r.space) && this.looks[r.space]?.[r.look]);
  }
  rundownState() {
    const rows = this._rundownRows();
    return { rows, next: rows.length ? Math.min(this.rundown.next, rows.length - 1) : 0, custom: this.rundown.rows != null };
  }
  setRundown(rows, { by = 'api' } = {}) {
    if (rows == null) this.rundown.rows = null;
    else {
      if (!Array.isArray(rows)) throw new Error('rows must be a list of {space, look}');
      const clean = rows.slice(0, 200).map(r => ({ space: String(r?.space || ''), look: String(r?.look || '') }));
      const bad = clean.find(r => !this.spaces.has(r.space) || !this.looks[r.space]?.[r.look]);
      if (bad) throw new Error(`Unknown cue ${bad.space} ${bad.look}`);
      this.rundown.rows = clean;
    }
    const n = this._rundownRows().length;
    if (this.rundown.next >= n) this.rundown.next = 0;
    this.log('rundown', { rows: n, custom: this.rundown.rows != null, by });
    this.onChange('rundown');
    return { ok: true, ...this.rundownState() };
  }
  // Move the NEXT pointer: to a row (1-based) or by a step.
  rundownCue({ row, step, by = 'api' } = {}) {
    const n = this._rundownRows().length;
    if (!n) return { ok: false, message: 'Rundown is empty' };
    const cur = Math.min(this.rundown.next, n - 1);
    const i = row != null ? Number(row) - 1 : cur + Number(step || 0);
    if (row != null && !(i >= 0 && i < n)) return { ok: false, message: `No rundown row ${row}` };
    this.rundown.next = ((i % n) + n) % n;
    this.onChange('rundown');
    return { ok: true, next: this.rundown.next + 1 };
  }
  // GO: fire the NEXT row (or a given row) and move NEXT on. On-air lockout applies as for any fire.
  rundownGo({ row, source = 'api', by = source, override = false } = {}) {
    const rows = this._rundownRows();
    if (!rows.length) return { ok: false, message: 'Rundown is empty' };
    const i = row != null ? Number(row) - 1 : Math.min(this.rundown.next, rows.length - 1);
    if (!(i >= 0 && i < rows.length)) return { ok: false, message: `No rundown row ${row}` };
    const r = this.fire(rows[i].space, rows[i].look, { source, by, override });
    if (r.ok) { this.rundown.next = (i + 1) % rows.length; this.onChange('rundown'); }
    return { ...r, row: i + 1, next: this.rundown.next + 1 };
  }

  state() {
    const now = this.now();
    return {
      controller: this.product.name, product: this.product, station: this.station, panel: this.panel, role: this.outputRole, time: new Date(now).toISOString(),
      rundown: this.rundownState(),
      spaces: [...this.spaces.values()].map(S => {
        const min = S.cfg.idleShutoffMin || 0;
        const remain = min > 0 && S.look && S.look !== 'off' && !S.onAir && !S.panic ? Math.max(0, Math.round((min * 60000 - (now - S.lastActivity)) / 1000)) : null;
        const def = S.look && S.look !== 'auto' ? this.lookDef(S.id, S.look) : null;
        return {
          id: S.id, name: S.cfg.name, kind: S.cfg.kind, look: S.look, groups: Object.keys(S.groups),
          lookLabel: S.chase ? `FX: ${S.cfg.chases?.[S.chase.name]?.label || S.chase.name}` : S.look === 'auto' ? 'Auto (sensor)' : S.cfg.ltp ? this._stackLabel(S) : def?.label || null,
          stack: S.cfg.ltp ? [...S.stack] : null, sections: S.cfg.sections || null,
          onAir: S.onAir, panic: S.panic, linkedTo: S.linkedTo, preview: !!S.preview,
          held: Object.entries(S.held).map(([look, v]) => ({ look, onOutput: v, saved: this.looks[S.id]?.[look]?.current })),
          groupLabels: Object.fromEntries(Object.entries(S.cfg.groups || {}).filter(([, d]) => d.label).map(([g, d]) => [g, d.label])),
          fading: S.fading, fadeProgress: S.fading && S.fadeMs ? round1(Math.min(1, (now - S.fadeStart) / S.fadeMs)) : 1,
          trims: S.cfg.trims ? Object.fromEntries(Object.entries(S.cfg.trims).map(([g, label]) => [g, { label, value: S.trims[g] }])) : null,
          cct: S.cfg.cct ? { kelvin: S.cct, min: S.cfg.cct.min, max: S.cfg.cct.max } : null,
          sensor: S.sensor ? { auto: S.sensor.auto, lux: S.sensor.lux, smooth: S.sensor.smooth == null ? null : round1(S.sensor.smooth), level: S.sensor.level == null ? null : round1(S.sensor.level), hold: S.sensor.hold, trim: S.sensor.trim, floor: S.sensor.floor, ceiling: S.sensor.ceiling } : null,
          shutoff: min > 0 ? { afterMin: min, remainingSec: remain, warning: S.shutoffWarned } : null,
          dayparts: S.cfg.dayparts || null, specials: S.cfg.specials || null, presets: S.cfg.presets || null,
          hits: S.cfg.hits ? S.cfg.hits.filter(n => S.cfg.chases?.[n]).map(n => ({ name: n, label: S.cfg.chases[n].label || n, loop: !!S.cfg.chases[n].loop, runSec: S.cfg.chases[n].loop ? null : S.cfg.chases[n].runSec ?? 20, steps: S.cfg.chases[n].steps.length })) : null,
          chase: S.chase ? { name: S.chase.name, label: S.cfg.chases?.[S.chase.name]?.label || S.chase.name, step: S.chase.step + 1, steps: S.cfg.chases?.[S.chase.name]?.steps.length || 0,
            loop: S.chase.loop, remainingSec: S.chase.endsAt == null ? null : Math.max(0, Math.round((S.chase.endsAt - now) / 1000)), returnTo: S.chase.prevLook } : null,
          looks: Object.entries(this.looks[S.id]).map(([name, rec]) => { const d = this.lookDef(S.id, name); return { name, label: d.label || name, layer: d.layer || null, priority: lookPriority(d), intensity: lookMerge(d), version: rec.current, versions: rec.versions.length, recorded: !(S.cfg.looks && name in S.cfg.looks) }; }),
          subs: this.subState(S.id), manual: { ...S.manual }, park: { ...(S.park || {}) },
          lists: this.listsState(S.id),
        };
      }),
    };
  }
}

// Trigger map from the Setup editor: only the four kinds, keys checked, each action a plain object.
export function normTriggers(map) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('Triggers are an object');
  const keyOk = { rosstalk: k => k.trim().length > 0 && k.length <= 120 && !/[\r\n]/.test(k), gpi: k => /^\d{1,4}$/.test(k), cc: k => /^\d+\/\d+\/\d+$/.test(k), closures: k => /^\d{1,4}$/.test(k) };
  const name = { rosstalk: 'RossTalk string', gpi: 'GPI number', cc: 'CC bank/page/button', closures: 'Closure number' };
  const out = {};
  for (const kind of Object.keys(keyOk)) {
    const m = map[kind]; if (m == null) continue;
    if (typeof m !== 'object' || Array.isArray(m)) throw new Error(`${kind} is an object`);
    const o = {};
    for (const [k, a] of Object.entries(m)) {
      if (!keyOk[kind](k)) throw new Error(`Bad ${name[kind]}: ${k}`);
      if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error(`${name[kind]} ${k} needs an action`);
      o[k] = a;
    }
    if (Object.keys(o).length) out[kind] = o;
  }
  return out;
}
