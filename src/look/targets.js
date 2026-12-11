// QLX look engine: selection targets. Pure JavaScript, no Node imports.
//
// A command never depends on someone's selection: it carries its targets explicitly, as an ordered list of
// strings, so OSC, macros, the log and the peer copy all see the same thing (CLI plan §2.1).
//   "group:<id>"     every fixture in the group (in that space)
//   "fix:<id>"       one fixture (a channel is a fixture; imported shows use the Eos channel number as the id)
//   "range:<a>-<b>"  fixtures whose id is a whole number from a to b (CH 101 THRU 110); missing numbers are skipped
//   "addr:<u>/<a>"   the fixture patched at universe u, address a
// A leading "-" removes instead of adds. Items apply left to right: "group:keys", "-fix:key-r", "fix:fill".

const TYPES = new Set(['group', 'fix', 'range', 'addr']);

export function parseTarget(s) {
  const m = String(s).match(/^(-?)([a-z]+):(.+)$/);
  if (!m || !TYPES.has(m[2])) return null;
  const t = { neg: m[1] === '-', type: m[2], ref: m[3] };
  if (t.type === 'range') {
    const r = t.ref.match(/^(\d+)-(\d+)$/);
    if (!r) return null;
    t.a = Math.min(+r[1], +r[2]); t.b = Math.max(+r[1], +r[2]);
  }
  if (t.type === 'addr') {
    const r = t.ref.match(/^(\d+)\/(\d+)$/);
    if (!r) return null;
    t.u = +r[1]; t.addr = +r[2];
  }
  return t;
}

export const channelIdNumber = id => /^(?:0|[1-9]\d*)$/.test(id) && Number.isSafeInteger(+id) ? +id : null;
const fixWord = id => channelIdNumber(id) == null ? `FIX ${id}` : `CH ${id}`;

// Compact only ascending, truly contiguous IDs in a single space. Legacy ranges also match padded numeric
// aliases; don't generate a range that could add one of those to an otherwise exact fixture selection.
export function compactFixtureTargets(show, ids) {
  const aliases = new Set(Object.keys(show.fixtures)
    .filter(id => /^\d+$/.test(id) && channelIdNumber(id) == null).map(Number));
  const targets = [];
  for (let start = 0; start < ids.length;) {
    const id = ids[start], first = channelIdNumber(id), space = show.fixtures[id]?.space;
    let end = start + 1;
    if (first != null && !aliases.has(first) && space != null) {
      while (end < ids.length) {
        const next = channelIdNumber(ids[end]);
        if (next !== first + (end - start) || aliases.has(next) || show.fixtures[ids[end]]?.space !== space) break;
        end++;
      }
    }
    targets.push(end > start + 1 ? `range:${id}-${ids[end - 1]}` : `fix:${id}`);
    start = end;
  }
  return targets;
}
// How a target reads on the command line (errors and the echo use the same words).
export function targetText(show, s) {
  const t = parseTarget(s);
  if (!t) return String(s);
  if (t.type === 'group') { const n = show?.groups?.[t.ref]?.number; return `GROUP ${n ?? t.ref}`; }
  if (t.type === 'fix') return fixWord(t.ref);
  if (t.type === 'range') return `CH ${t.a} THRU ${t.b}`;
  return `${t.u}/${t.addr}`;
}

// The fixtures a list of targets means, in order. A channel number is the fixture, in whatever space it is patched:
// pass space only to keep a group or a range inside one space (recording a look). Errors: NO CH 999, CH 5 NOT IN MAIN.
export function expandTargets(show, space, targets) {
  const errors = [];
  let out = [];
  const inSpace = f => space == null || space === 'all' || show.fixtures[f]?.space === space;
  const spaceName = String(space ?? '').toUpperCase();
  for (const s of targets || []) {
    const t = parseTarget(s);
    if (!t) { errors.push(`BAD TARGET ${s}`); continue; }
    let fx = [];
    const word = targetText(show, s.replace(/^-/, ''));
    if (t.type === 'group') {
      const G = show.groups[t.ref];
      if (!G) { errors.push(`NO ${word}`); continue; }
      fx = G.members.filter(inSpace);
      if (!fx.length) { errors.push(`${word} NOT IN ${spaceName}`); continue; }
    } else if (t.type === 'fix') {
      if (!show.fixtures[t.ref]) { errors.push(`NO ${word}`); continue; }
      if (!inSpace(t.ref)) { errors.push(`${word} NOT IN ${spaceName}`); continue; }
      fx = [t.ref];
    } else if (t.type === 'range') {
      fx = Object.keys(show.fixtures).filter(id => /^\d+$/.test(id) && +id >= t.a && +id <= t.b && inSpace(id)).sort((x, y) => x - y);
      if (!fx.length) { errors.push(`NO ${word}`); continue; }
    } else {
      const at = (u, a, F) => u === t.u && t.addr >= a && t.addr < a + F.mode.footprint;
      const F = Object.values(show.fixtures).find(F => at(F.universe, F.address, F) || (F.also || []).some(A => at(A.universe, A.address, F)));
      if (!F) { errors.push(`NO FIXTURE AT ${t.u}/${t.addr}`); continue; }
      if (!inSpace(F.id)) { errors.push(`${t.u}/${t.addr} NOT IN ${spaceName}`); continue; }
      fx = [F.id];
    }
    if (t.neg) out = out.filter(f => !fx.includes(f));
    else for (const f of fx) if (!out.includes(f)) out.push(f);
  }
  return { fixtures: out, errors };
}

// Recipe / FX editor: turn a parsed command-line selection into show-file target ids (spread order).
export function recipeTargetsFromSelection(show, space, selection) {
  const list = (selection || []).filter(s => !String(s).startsWith('-'));
  const { fixtures, errors } = expandTargets(show, space ?? null, list);
  return errors.length ? [] : fixtures;
}
