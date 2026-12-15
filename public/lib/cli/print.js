// QLX command line: print a command as the canonical line. The echo, the history and the log show this text, not
// what was typed (130A5 echoes CH 130 AT 5), and parse(print(cmd)) gives the same command back (tested).
// Pure JavaScript, no Node or DOM imports.
import { channelIdNumber, compactFixtureTargets, expandTargets, parseTarget, targetText } from '../targets.js';
import { libraryNumberText } from '../library-numbers.js';

const fmt = n => String(Math.abs(n) < 1 ? Math.round(n * 1e5) / 1e5 : Math.round(n * 1000) / 1000);
// Keep proportional values round-trippable even when Number.toString uses exponent notation.
const percentDigits = new Intl.NumberFormat('en-US', { useGrouping: false, maximumSignificantDigits: 21 });
export const timeText = t => (typeof t === 'object' && t ? `${t.up != null ? fmt(t.up) : ''}/${t.down != null ? fmt(t.down) : ''}` : fmt(t));
const PAL_WORD = { color: 'CP', intensity: 'IP', all: 'PR' };
const NUMERIC_ID = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

export function printTargets(show, targets) {
  return (targets || []).map((s, i) => {
    const t = parseTarget(s);
    const word = targetText(show, s.replace(/^-/, ''));
    if (t?.neg) return `- ${word}`;
    return i ? `+ ${word}` : word;
  }).join(' ');
}

// The bar can summarize an unordered fixture set, but the editable line must not silently reorder it.
export function selectionText(show, targets) {
  const original = printTargets(show, targets);
  if (!targets.length || !targets.every(raw => {
    const target = parseTarget(raw);
    return target && !target.neg && (target.type === 'fix' || target.type === 'range');
  })) return { selection: original, selectionInput: original };
  const { fixtures, errors } = expandTargets(show, null, targets);
  if (errors.length) return { selection: original, selectionInput: original };
  const oneSpace = fixtures.every(f => show.fixtures[f].space === show.fixtures[fixtures[0]].space);
  const canonical = oneSpace ? [...fixtures].sort((a, b) => (channelIdNumber(a) ?? Infinity) - (channelIdNumber(b) ?? Infinity)) : fixtures;
  const selection = printTargets(show, compactFixtureTargets(show, canonical));
  return { selection, selectionInput: canonical.every((id, i) => id === fixtures[i]) ? selection : null };
}

// LOOK 2shot, OVERLAY goal, GROUP 7, CP 5, PALETTE warm-key. A command recording something new carries its number
// and palette kind itself, since the show doesn't have it yet.
export function objectText(show, kind, id, { number, palette } = {}) {
  const section = { look: 'looks', overlay: 'overlays', fx: 'fx' }[kind];
  if (section) {
    const n = number ?? (NUMERIC_ID.test(id) ? show?.[section]?.[id]?.number : null);
    return `${kind.toUpperCase()} ${n == null ? id : libraryNumberText(n)}`;
  }
  if (kind === 'group') { const n = number ?? show?.groups?.[id]?.number; return `GROUP ${n ?? id}`; }
  const P = show?.presets?.[id];
  const n = number ?? P?.number, k = palette ?? P?.palette;
  if (n != null) return `${PAL_WORD[k ?? 'all']} ${n}`;
  return `PALETTE ${id}`;
}

const presetRef = (show, id) => objectText(show, 'preset', id);

function valueText(show, p, v) {
  const word = p === 'intensity' ? 'AT' : p.toUpperCase();
  if (typeof v === 'number') {
    if (p === 'intensity' && v === 100) return 'FULL';
    if (p === 'intensity' && v === 0) return 'OUT';
    return `${word} ${fmt(v)}`;
  }
  if (v.relPercent != null) {
    if (v.scaleOf) return `${word} / ${fmt(v.relPercent + 100)}`;
    return `${word} ${v.relPercent < 0 ? '-' : '+'}${percentDigits.format(Math.abs(v.relPercent))}%`;
  }
  if (v.rel != null) return `${word} ${v.rel < 0 ? '-' : '+'}${fmt(Math.abs(v.rel))}`;
  return `${word} ${presetRef(show, v.preset)}`;
}

export function printCommand(show, cmd, ctx = {}) {
  const sp = cmd.space;
  const pre = sp && sp !== 'all' && ctx.space && sp !== ctx.space ? `SPACE ${sp} ` : '';
  const all = sp === 'all' ? ' ALL' : '';
  switch (cmd.op) {
    case 'fire': return `${NUMERIC_ID.test(cmd.look) ? pre : ''}TAKE ${objectText(show, 'look', cmd.look)}${cmd.fade != null ? ` TIME ${fmt(cmd.fade)}` : ''}`;
    case 'overlay': return `${NUMERIC_ID.test(cmd.overlay) ? pre : ''}${cmd.on === false ? 'RELEASE' : 'TAKE'} ${objectText(show, 'overlay', cmd.overlay)}`;
    case 'release': return `${pre}RELEASE${all}`;
    case 'fx': {
      // ! = cut home; !! = cut every space.
      const bang = cmd.cut ? (cmd.space === 'all' ? '!!' : '!') : '';
      if (cmd.fx === 'all') {
        if (cmd.stopAll || cmd.space === 'all') return `STOP ALL FX${bang}`;
        return `${pre}RELEASE FX${bang}`;
      }
      return `${NUMERIC_ID.test(cmd.fx) ? pre : ''}${cmd.on === false ? 'RELEASE' : 'TAKE'} ${objectText(show, 'fx', cmd.fx)}${cmd.on === false ? bang : ''}`;
    }
    case 'fxrate': return `${NUMERIC_ID.test(cmd.fx) ? pre : ''}RATE ${objectText(show, 'fx', cmd.fx)} ${rateText(cmd.rate)}`;
    case 'bus': {
      if (cmd.recipe === 'all') return `${pre}BUS${cmd.space === 'all' ? ' ALL' : ''} OFF${cmd.cut ? '!' : ''}`;
      const R = show.effectsBus?.recipes?.[cmd.recipe];
      const name = R?.name || cmd.recipe;
      return `${pre}BUS ${String(name).toUpperCase()}${cmd.on === false ? ' OFF' : ''}${cmd.level != null ? ` LEVEL ${fmt(cmd.level)}` : ''}`;
    }
    case 'fxgm': return `${pre}FXGM${all} ${cmd.level === 100 ? 'FULL' : fmt(cmd.level)}${cmd.time != null ? ` TIME ${fmt(cmd.time)}` : ''}`;
    case 'buskill': return `${pre}KILL BUS ${cmd.id}`;
    case 'back': return `${pre}BACK${all}${cmd.fade != null ? ` TIME ${fmt(cmd.fade)}` : ''}`;
    case 'panic': return `${pre}SAFE${all}${cmd.on === false ? ' OFF' : ''}`;
    case 'blackout': return `${pre}BLACKOUT${all}${cmd.on === false ? ' OFF' : ''}`;
    case 'onair': return `${pre}ONAIR${all}${cmd.on ? '' : ' OFF'}`;
    case 'gm': return `${pre}GM${all} ${cmd.level === 100 ? 'FULL' : fmt(cmd.level)}${cmd.time != null ? ` TIME ${fmt(cmd.time)}` : ''}`;
    case 'talent': {
      const cli = s => String(s ?? '').replace(/[^a-zA-Z0-9]+/g, '').toUpperCase();
      const pos = show.spaces?.[sp]?.talentPositions?.[cmd.position];
      const who = cmd.person == null || String(cmd.person).toUpperCase() === 'NONE' ? 'NONE' : cli(show.talent?.[cmd.person]?.short || show.talent?.[cmd.person]?.name || cmd.person);
      return `${pre}TALENT ${cli(pos?.name || cmd.position)} ${who}`;
    }
    case 'set': {
      const parts = [printTargets(show, cmd.targets)];
      const vals = Object.entries(cmd.values || {}).sort(([a], [b]) => (a === 'intensity' ? -1 : b === 'intensity' ? 1 : 0));
      for (const [p, v] of vals) {
        if (p === 'y' && typeof v === 'number' && typeof cmd.values.x === 'number') continue;
        parts.push(p === 'x' && typeof v === 'number' && typeof cmd.values.y === 'number' ? `XY ${fmt(v)} ${fmt(cmd.values.y)}` : valueText(show, p, v));
      }
      for (const id of cmd.presets || []) parts.push(presetRef(show, id));
      if (cmd.time != null) parts.push(`TIME ${timeText(cmd.time)}`);
      return pre + layerWord(cmd.layer, ctx) + parts.join(' ');
    }
    case 'clear':
      if (cmd.targets?.length) return `${pre}${layerWord(cmd.layer, ctx)}${printTargets(show, cmd.targets)} AT${cmd.time != null ? ` TIME ${timeText(cmd.time)}` : ''}`;
      return `${pre}CLEAR${cmd.layer === layerOf(ctx) ? '' : ` ${cmd.layer.toUpperCase()}`}${all}`;
    case 'parked': return `${pre}${cmd.action === 'discard' ? 'DISCARD' : 'RESTORE'} PROGRAMMER${all}`;
    case 'reset': return 'RESET STATE';
    case 'pairtest': return `TEST FAILOVER${cmd.holdMs != null ? ` ${cmd.holdMs / 1000}` : ''}`;
    case 'record': {
      const sel = cmd.targets?.length ? `${printTargets(show, cmd.targets)} ` : '';
      if (cmd.kind === 'safe') return `${pre}${sel}${cmd.mode === 'update' ? 'UPDATE' : 'RECORD'} SAFE${cmd.replace ? ' REPLACE' : ''}`;
      const mods = [cmd.type ? cmd.type.toUpperCase() : '', cmd.param ? cmd.param.toUpperCase() : '', cmd.replace ? 'REPLACE' : '', cmd.stage ? 'STAGE' : '', cmd.presets === 'preset' ? 'PALETTE' : cmd.presets === 'look' ? 'ONLY' : ''].filter(Boolean);
      return `${pre}${sel}${cmd.mode === 'update' ? 'UPDATE' : 'RECORD'} ${objectText(show, cmd.kind, cmd.id, cmd)}${mods.length ? ` ${mods.join(' ')}` : ''}${cmd.name ? ` LABEL ${cmd.name}` : ''}`;
    }
    case 'home': return `${pre}HOME ${cmd.fixture != null ? `FIX ${cmd.fixture}` : `PROFILE ${cmd.profile}`} ${String(cmd.param).toUpperCase()} ${cmd.value == null ? 'DEFAULT' : fmt(cmd.value)}`;
    case 'lookchannel': {
      const target = `${pre}${objectText(show, cmd.kind, cmd.id)}`;
      if (cmd.changes) return `RE-RECORD ${target} · ${cmd.changes.length} CH`;
      return `${target} CHANNEL ${cmd.fixture} ${cmd.level === null ? 'REMOVE' : `AT ${libraryNumberText(cmd.level)}`}`;
    }
    case 'lookchannels': return `${pre}${objectText(show, cmd.kind, cmd.id)} · SET ${Array.isArray(cmd.fixtures) ? cmd.fixtures.length : 0} CHANNELS${Number.isFinite(cmd.level) ? ` AT ${libraryNumberText(cmd.level)}%` : ''}`;
    case 'palvalue': if (cmd.set) return `${objectText(show, 'preset', cmd.id)} ${Object.keys(cmd.set).length} FIXTURES ${cmd.gel ? `GEL ${cmd.gel}` : 'COLOUR'}`;
      return `${objectText(show, 'preset', cmd.id)} ${cmd.fixtures.length === 1 ? `FIX ${show.fixtures?.[cmd.fixtures[0]]?.label ?? cmd.fixtures[0]}` : `${cmd.fixtures.length} FIXTURES`} ${cmd.param === '*' ? 'REMOVED' : `${String(cmd.param).toUpperCase()} ${cmd.value == null ? 'TAKEN OUT' : fmt(cmd.value)}`}`;
    case 'delete': return `DELETE ${objectText(show, cmd.kind, cmd.id)}`;
    case 'copy': return `COPY ${objectText(show, cmd.kind, cmd.id)} TO ${cmd.number == null ? cmd.to : libraryNumberText(cmd.number)}${cmd.replace ? ' REPLACE' : ''}`;
    case 'move': return `MOVE ${objectText(show, cmd.kind, cmd.id)} TO ${libraryNumberText(cmd.number)}${cmd.replace ? ' REPLACE' : ''}`;
    case 'undo': return 'UNDO';
    case 'redo': return 'REDO';
    case 'label': return `LABEL ${objectText(show, cmd.kind, cmd.id)} ${cmd.name}`;
    case 'convert': return `${objectText(show, cmd.kind, cmd.id)} AS ${String(cmd.to).toUpperCase()}`;
    // Setup edits (CONFIG, TRIGGERS, PATCH, KIOSKS pages): what changed, not the command's JSON.
    // One fixture at x y, or fixtures off the plan, print as the line that types them; a whole rig (FROM VIEWER) as a count.
    case 'place': {
      const ids = Object.keys(cmd.positions || {}), vals = Object.values(cmd.positions || {});
      if (ids.length === 1 && vals[0]) return `${printTargets(show, [`fix:${ids[0]}`])} PLACE ${fmt(vals[0].x)} ${fmt(vals[0].y)}`;
      if (ids.length && ids.length <= 40 && vals.every(v => v === null)) return `${printTargets(show, ids.map(f => `fix:${f}`))} PLACE OFF`;
      return `PLACE ${ids.length} FIXTURE${ids.length === 1 ? '' : 'S'}`;
    }
    case 'recipe': return `${cmd.recipe === null ? 'DELETE' : 'SAVE'} RECIPE ${cmd.id}`;
    case 'config': return `SETUP ${String(cmd.section).toUpperCase()}${cmd.key != null ? ` ${[cmd.key].flat().join(' ').toUpperCase()}` : ''}${cmd.value === null ? ' DELETE' : ''}`;
    case 'fields': return `${objectText(show, cmd.kind, cmd.id)} ${cmd.kind === 'fx' ? fxFieldsText(show, cmd.set) : fieldsText(cmd.set)}`.trim();
  }
  return JSON.stringify(cmd);
}

// The bar types into the programmer on EDIT and into MANUAL on RUN (AC, 12-06). A line printed for the other one
// names it, so the text never hides where it went.
const layerOf = ctx => (ctx.mode === 'run' ? 'manual' : 'programmer');
const layerWord = (layer, ctx) => (layer === layerOf(ctx) ? '' : `${layer.toUpperCase()} `);

function fieldsText(s) {
  const out = [];
  if (s.timing === null) out.push('TIME');
  else if (s.timing) {
    const t = s.timing;
    if (t.intensity != null) out.push(`TIME ${timeText(t.intensity)}`);
    if (t.delay != null) out.push(`DELAY ${fmt(t.delay)}`);
  }
  if (s.tags) out.push(`TAG ${s.tags.join(' ')}`.trim());
  if (s.archived !== undefined) out.push(s.archived ? 'ARCHIVE' : 'UNARCHIVE');
  if (s.priority != null) out.push(`PRIORITY ${s.priority}`);
  if (s.merge) out.push(s.merge.toUpperCase());
  if (s.in != null) out.push(`IN ${fmt(s.in)}`);
  if (s.out != null) out.push(`OUT ${fmt(s.out)}`);
  if (s.exclusive !== undefined) out.push(s.exclusive === null ? 'EXCLUSIVE' : `EXCLUSIVE ${s.exclusive}`);
  if (s.hit === null) out.push('HIT');
  else if (s.hit?.hold != null) out.push(`HIT ${fmt(s.hit.hold)}`);
  if (s.retrigger) out.push(`RETRIGGER ${s.retrigger.toUpperCase()}`);
  if (s.name != null) out.push(`LABEL ${s.name}`);
  return out.join(' ');
}

const rateText = r => (r == null ? 'RESET' : r.bpm != null ? `BPM ${fmt(r.bpm)}` : r.period != null ? `PERIOD ${fmt(r.period)}` : fmt(r.hz));

function fxFieldsText(show, s) {
  const out = [];
  if (s.type) out.push(s.type.toUpperCase());
  if (s.param) out.push(`PARAM ${s.param.toUpperCase()}`);
  if (s.shape) out.push(`SHAPE ${s.shape.toUpperCase()}`);
  for (const k of ['low', 'high', 'size']) if (s[k] != null) out.push(`${k.toUpperCase()} ${fmt(s[k])}`);
  if (s.rate) out.push(s.rate.hz != null ? `RATE ${fmt(s.rate.hz)}` : rateText(s.rate));
  for (const k of ['spread']) if (s[k] != null) out.push(`${k.toUpperCase()} ${fmt(s[k])}`);
  if (s.order) out.push(`ORDER ${s.order.toUpperCase()}`);
  if (s.direction) out.push(`DIRECTION ${s.direction.toUpperCase()}`);
  for (const k of ['fade', 'smooth', 'seed']) if (s[k] != null) out.push(`${k.toUpperCase()} ${fmt(s[k])}`);
  if (s.in != null) out.push(`IN ${fmt(s.in)}`);
  if (s.out != null) out.push(`OUT ${fmt(s.out)}`);
  if (s.priority != null) out.push(`PRIORITY ${s.priority}`);
  if (s.duration === null) out.push('LOOP');
  else if (s.duration != null) out.push(`DURATION ${fmt(s.duration)}`);
  if (s.stopOnTake != null) out.push(`ONTAKE ${s.stopOnTake ? 'STOP' : 'KEEP'}`);
  if (s.exclusive !== undefined) out.push(s.exclusive === null ? 'EXCLUSIVE' : `EXCLUSIVE ${s.exclusive}`);
  if (s.steps) out.push(`STEPS ${s.steps.map(st => (st.preset ? presetRef(show, st.preset) : st.intensity === 100 ? 'FULL' : 'OUT')).join(' ')}`);
  if (s.name != null) out.push(`LABEL ${s.name}`);
  return out.join(' ');
}
