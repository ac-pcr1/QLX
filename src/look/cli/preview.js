// QLX command line: what a parsed line will do, as one short line for the bar's DOES panel (4 FIXTURES · INTENSITY
// 50% · PROGRAMMER). It reads parse()'s result and the compiled show and changes nothing. Pure JavaScript, no Node or
// DOM imports: the panel imports this same file (check.js), next to parse.js.
import { expandTargets } from '../targets.js';

const up = s => String(s ?? '').toUpperCase();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 'S'}`;
const named = (show, section, id) => up(show[section]?.[id]?.name ?? id);
const where = (show, space) => (space === 'all' ? 'ALL SPACES' : named(show, 'spaces', space));
const seconds = t => (Number.isFinite(t) ? ` · ${t}s` : '');
const onOff = on => (on === false ? 'OFF' : 'ON');

export function fixtureCount(show, targets) {
  if (!targets?.length) return 0;
  return expandTargets(show, null, targets).fixtures.length;
}

function valueText(show, param, v) {
  const name = up(param);
  if (v && typeof v === 'object') {
    if (v.preset != null) return `${name} ${named(show, 'presets', v.preset)}`;
    if (Number.isFinite(v.relPercent)) {
      return v.scaleOf ? `${name} / ${v.relPercent + 100}` : `${name} ${v.relPercent >= 0 ? '+' : ''}${v.relPercent}%`;
    }
    if (Number.isFinite(v.rel)) return `${name} ${v.rel >= 0 ? '+' : ''}${v.rel}`;
    return name;
  }
  return param === 'intensity' ? `${name} ${v}%` : `${name} ${v}`;
}

function describeCommand(show, cmd) {
  switch (cmd.op) {
    case 'set': {
      const what = [...Object.entries(cmd.values || {}).map(([p, v]) => valueText(show, p, v)),
        ...(cmd.presets || []).map(id => named(show, 'presets', id))];
      return `${plural(fixtureCount(show, cmd.targets), 'FIXTURE')} · ${what.join(' · ') || 'NO VALUES'} · ${up(cmd.layer)}${seconds(cmd.time)}`;
    }
    case 'clear': return cmd.targets?.length ? `TAKE ${plural(fixtureCount(show, cmd.targets), 'FIXTURE')} OUT OF ${up(cmd.layer)}${seconds(cmd.time)}` : `EMPTY ${up(cmd.layer)} · ${where(show, cmd.space)}`;
    case 'fire': return `${where(show, cmd.space)} → ${named(show, 'looks', cmd.look)}${seconds(cmd.fade)}`;
    case 'overlay': return `OVERLAY ${named(show, 'overlays', cmd.overlay)} ${cmd.on ? 'IN' : 'OUT'} · ${where(show, cmd.space)}`;
    case 'release': return `${where(show, cmd.space)} → HOME (LOOK, OVERLAYS, MANUAL, PROGRAMMER)`;
    case 'back': return `${where(show, cmd.space)} → THE LOOK BEFORE${seconds(cmd.fade)}`;
    case 'fx': return cmd.fx === 'all' ? `STOP EVERY FX · ${where(show, cmd.space)}${cmd.cut ? ' · CUT' : ''}` : `FX ${named(show, 'fx', cmd.fx)} ${cmd.on ? 'START' : 'STOP'}${cmd.cut ? ' · CUT' : ''}`;
    case 'fxrate': return `FX ${named(show, 'fx', cmd.fx)} RATE ${cmd.rate == null ? 'RESET' : Object.entries(cmd.rate).map(([k, v]) => `${v} ${up(k)}`).join(' ')}`;
    case 'panic': return `SAFE ${onOff(cmd.on)} · ${where(show, cmd.space)}`;
    case 'blackout': return `BLACKOUT ${onOff(cmd.on)} · ${where(show, cmd.space)}`;
    case 'onair': return `ON AIR ${onOff(cmd.on)} · ${where(show, cmd.space)} (PROGRAMMER ${cmd.on ? 'HELD OFF STAGE' : 'BACK ON STAGE'})`;
    case 'gm': return `GRAND MASTER ${cmd.level}% · ${where(show, cmd.space)}${seconds(cmd.time)}`;
    case 'talent': {
      const pos = up(show.spaces?.[cmd.space]?.talentPositions?.[cmd.position]?.name ?? cmd.position);
      return up(cmd.person) === 'NONE' ? `CLEAR TALENT ON ${pos} · ${where(show, cmd.space)}` : `${pos} → ${named(show, 'talent', cmd.person)} · TRIMS ON ITS LIGHTS`;
    }
    case 'record':
      if (cmd.kind === 'safe') return `${cmd.mode === 'update' ? 'ADD THE PROGRAMMER TO' : 'PROGRAMMER BECOMES'} WORK LIGHTS (SAFE) · ${where(show, cmd.space)}`;
      return `${cmd.mode === 'update' ? 'UPDATE' : 'RECORD'} ${up(cmd.kind)} ${up(show[{ look: 'looks', overlay: 'overlays', fx: 'fx', group: 'groups' }[cmd.kind]]?.[cmd.id]?.name ?? cmd.id)}`;
    case 'delete': return `DELETE ${up(cmd.kind)} ${up(cmd.id)}`;
    case 'undo': return 'UNDO THE LAST SHOW EDIT';
    case 'redo': return 'REDO THE LAST SHOW EDIT';
    default: return null;
  }
}

// The panel sends these only on a second Enter: AT with no level (Eos AT ENTER) takes fixtures out of a layer, and
// an Enter pressed before the level would otherwise do it. CLEAR on its own names no targets and sends at once.
export function needsSecondEnter(parsed) {
  return !!parsed?.ok && (parsed.commands || []).some(cmd => cmd.op === 'clear' && cmd.targets?.length > 0);
}

// parsed: parse(line, ctx, show). Returns '' when there is nothing to say (an empty line, help, or not ok).
export function previewLine(show, parsed) {
  if (!parsed?.ok || parsed.help != null) return '';
  const parts = (parsed.commands || []).map(cmd => describeCommand(show, cmd) ?? null);
  if (!parts.length && parsed.selection) return `SELECT ${plural(fixtureCount(show, parsed.selection), 'FIXTURE')}`;
  if (parts.some(p => p == null)) return parsed.echo || '';
  return parts.join(' ; ');
}
