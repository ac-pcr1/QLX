// QLX look engine: the one command shape. Triggers, the command line, OSC and (later) the web UI all produce these
// values, and LookEngine.exec runs them. Pure JavaScript, no Node imports.
//
// Playback (may sit in a show file's triggers):
//   { op: 'fire',     space?, look, fade? }               base look up (absolute against home)
//   { op: 'overlay',  space?, overlay, on }               overlay in / out; a hit releases itself
//   { op: 'release',  space | 'all' }                     back to home: base, overlays, manual, programmer
//   { op: 'back',     space | 'all', fade? }              un-take: the base look that was up before the last TAKE or
//                                                         RELEASE (home if none); overlays, manual, programmer stay
//   { op: 'panic',    space | 'all', on? }                safe (work light) on, or off with on: false
//   { op: 'gm',       space | 'all', level, time? }       grand master 0..100, intensity only, under safe
//   { op: 'blackout', space | 'all', on? }
//   { op: 'onair',    space | 'all', on }                 tally: on air keeps the programmer off stage
// Programming (milestone 2):
//   { op: 'set',   space, layer: 'programmer'|'manual', targets, values?, presets?, time? }
//        values: { <param>: number | { rel: n } | { preset: id } }; presets: [id, ...] = every parameter the
//        preset holds for each fixture, as a reference (CP 5, PALETTE warm-key)
//   { op: 'clear', space, layer, targets? }              empty the layer, or take those fixtures out of it
//   { op: 'record', space, kind, id, mode: 'record'|'update', ... }   see program.js
//   { op: 'delete', kind, id }   { op: 'copy', kind, id, to }   { op: 'label', kind, id, name }
//   { op: 'fields', kind: 'look'|'overlay', id, set: { ... } }
// Every op that changes the show file needs the shared Setup PIN (exec option setup: true).
import { parseTarget } from './targets.js';
import { PARAMS, rangeOf } from './params.js';

export const PLAYBACK_OPS = new Set(['fire', 'overlay', 'release', 'back', 'panic', 'gm', 'blackout', 'onair']);
export const LAYER_OPS = new Set(['set', 'clear']);
export const EDIT_OPS = new Set(['record', 'delete', 'copy', 'label', 'fields']);
export const ALL_OPS = new Set([...PLAYBACK_OPS, ...LAYER_OPS, ...EDIT_OPS]);
export const LAYERS = ['programmer', 'manual'];
export const KINDS = ['look', 'overlay', 'preset', 'group'];
// The show-file section each kind lives in.
export const SECTION = { look: 'looks', overlay: 'overlays', preset: 'presets', group: 'groups' };
// Palette kinds: which parameters a palette records (AC: intensity, colour and presets; no beam/focus yet).
export const PALETTE_KINDS = ['intensity', 'color', 'all'];

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const num = v => typeof v === 'number' && Number.isFinite(v);
const timeOk = t => (num(t) && t >= 0) || (isObj(t) && (t.up == null || (num(t.up) && t.up >= 0)) && (t.down == null || (num(t.down) && t.down >= 0)));

function checkSpace(show, sp, allowAll = true) {
  if (allowAll && sp === 'all') return null;
  return show.spaces[sp] ? null : `no space "${sp}"`;
}

function checkTargets(targets, required) {
  if (targets == null) return required ? 'targets required' : null;
  if (!Array.isArray(targets)) return 'targets must be a list';
  if (required && !targets.length) return 'nothing selected';
  for (const t of targets) if (!parseTarget(t)) return `bad target "${t}"`;
  return null;
}

// Check a command against a compiled show. Returns an error string or null. Deeper checks (does the selection
// hold anything in that space, is the programmer empty) happen when it runs.
export function checkCommand(show, cmd) {
  if (!isObj(cmd)) return 'command is not an object';
  if (!ALL_OPS.has(cmd.op)) return `unknown op "${cmd.op}"`;
  const sp = cmd.space;
  switch (cmd.op) {
    case 'fire': {
      const L = show.looks[cmd.look];
      if (!L) return `no look "${cmd.look}"`;
      if (sp && sp !== L.space) return `look "${cmd.look}" is in space ${L.space}, not ${sp}`;
      if (cmd.fade != null && !(num(cmd.fade) && cmd.fade >= 0)) return 'fade must be seconds, 0 or more';
      return null;
    }
    case 'overlay': {
      const O = show.overlays[cmd.overlay];
      if (!O) return `no overlay "${cmd.overlay}"`;
      if (sp && sp !== O.space) return `overlay "${cmd.overlay}" is in space ${O.space}, not ${sp}`;
      return null;
    }
    case 'release': case 'panic': case 'blackout': return checkSpace(show, sp);
    case 'back': return checkSpace(show, sp) || (cmd.fade == null || (num(cmd.fade) && cmd.fade >= 0) ? null : 'fade must be seconds, 0 or more');
    case 'onair': return checkSpace(show, sp) || (typeof cmd.on === 'boolean' ? null : 'onair needs on: true or false');
    case 'gm':
      return checkSpace(show, sp) || (num(cmd.level) && cmd.level >= 0 && cmd.level <= 100 ? null : 'gm level must be 0..100')
        || (cmd.time == null || (num(cmd.time) && cmd.time >= 0) ? null : 'time must be seconds');
    case 'set': {
      const e = checkSpace(show, sp, false) || (LAYERS.includes(cmd.layer) ? null : 'layer must be programmer or manual') || checkTargets(cmd.targets, true);
      if (e) return e;
      if (cmd.values != null && !isObj(cmd.values)) return 'values must be { param: value }';
      if (cmd.presets != null && !(Array.isArray(cmd.presets))) return 'presets must be a list';
      if (!Object.keys(cmd.values || {}).length && !(cmd.presets || []).length) return 'nothing to set';
      for (const [p, v] of Object.entries(cmd.values || {})) {
        if (!PARAMS.includes(p)) return `no parameter "${p}"`;
        if (num(v)) { const [lo, hi] = rangeOf(p); if (v < lo || v > hi) return `${p} ${v} is outside ${lo}..${hi}`; }
        else if (isObj(v) && num(v.rel)) { /* relative */ }
        else if (isObj(v) && typeof v.preset === 'string') { if (!show.presets[v.preset]) return `no preset "${v.preset}"`; }
        else return `${p}: value must be a number, { rel } or { preset }`;
      }
      for (const id of cmd.presets || []) if (!show.presets[id]) return `no preset "${id}"`;
      if (cmd.time != null && !timeOk(cmd.time)) return 'time must be seconds, or { up, down }';
      return null;
    }
    case 'clear':
      return checkSpace(show, sp, false) || (LAYERS.includes(cmd.layer) ? null : 'layer must be programmer or manual') || checkTargets(cmd.targets, false);
    case 'record': {
      const e = checkSpace(show, sp, false);
      if (e) return e;
      if (!KINDS.includes(cmd.kind)) return `can't record a "${cmd.kind}"`;
      if (!['record', 'update'].includes(cmd.mode)) return 'mode must be record or update';
      if (typeof cmd.id !== 'string' || !ID.test(cmd.id)) return `bad ${cmd.kind} id "${cmd.id}"`;
      if (cmd.mode === 'update' && !show[SECTION[cmd.kind]][cmd.id]) return `no ${cmd.kind} "${cmd.id}"`;
      if (cmd.kind === 'preset' && cmd.palette != null && !PALETTE_KINDS.includes(cmd.palette)) return 'palette must be intensity, color or all';
      if (cmd.number != null && !(Number.isInteger(cmd.number) && cmd.number > 0)) return 'number must be a whole number above 0';
      if (cmd.base != null && !show.looks[cmd.base] && !show.overlays[cmd.base]) return `no look or overlay "${cmd.base}"`;
      if (cmd.presets != null && !['preset', 'look'].includes(cmd.presets)) return 'presets must be "preset" or "look"';
      return checkTargets(cmd.targets, cmd.kind === 'group');
    }
    case 'delete': case 'copy': case 'label': case 'fields': {
      if (!KINDS.includes(cmd.kind) || (cmd.op === 'fields' && !['look', 'overlay'].includes(cmd.kind))) return `can't ${cmd.op} a "${cmd.kind}"`;
      if (!show[SECTION[cmd.kind]][cmd.id]) return `no ${cmd.kind} "${cmd.id}"`;
      if (cmd.op === 'copy' && !(typeof cmd.to === 'string' && ID.test(cmd.to))) return `bad ${cmd.kind} id "${cmd.to}"`;
      if (cmd.op === 'label' && !(typeof cmd.name === 'string' && cmd.name.trim())) return 'label needs a name';
      if (cmd.op === 'fields' && !isObj(cmd.set)) return 'fields needs set: { ... }';
      return null;
    }
  }
  return null;
}

// Does this command change the show file?
export const editsShow = cmd => EDIT_OPS.has(cmd?.op);
// Setup (the shared PIN) guards the config pages only: groups and palettes here, with Patch on the server (AC, Dec 6).
// Recording and editing looks and overlays, playback and typing levels don't need it.
export const SETUP_KINDS = new Set(['group', 'preset']);
export const needsSetup = cmd => editsShow(cmd) && SETUP_KINDS.has(cmd.kind);
