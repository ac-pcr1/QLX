// QLX look engine: programming. Pure edits of the show document (the JSON kept in git), worked out from the
// compiled show and a space's programmer. Pure JavaScript, no Node imports. LookEngine.exec runs these, reloads the
// edited document through loadShow (so a bad edit is refused like a bad file) and keeps what is up on stage.
//
// What record stores (reference design: "record stores only touched parameters"):
//   RECORD LOOK x            the programmer (and the open look/overlay it was typed over, given as `base`)
//   RECORD LOOK x STAGE      everything the space shows now that differs from home (manual included, masters not)
//   UPDATE LOOK x            the look plus the programmer. Where the programmer changed a parameter the look takes
//                            from a palette, it asks once: update the palette, or this look only (`presets`).
//   RECORD CP 5 / IP 5 / PR 5 / PALETTE x   the selection's programmer values (colour, intensity, all), as numbers;
//                            afterwards those programmer values point at the new palette, as on Eos
//   RECORD GROUP 7           the selection, in order (CH 101 THRU 110 RECORD GROUP 7)
//   RECORD FX x [CHASE]      a new FX on the selection, with that type's defaults (fx.js); UPDATE FX x with a selection
//                            moves it onto that selection and keeps its settings
// Named RECORD rule (AC, 12-06): a new name creates; one in use asks REPLACE once; an empty programmer or selection
// is NOTHING SELECTED. Typing the group's own number in the selection (GROUP 7 + CH 106 RECORD GROUP 7) is an edit of
// that group, so it does not ask.
import { SECTION } from './commands.js';
import { expandTargets } from './targets.js';
import { entryValue, homeState, resolveSpace } from './resolve.js';
import { classOf, rangeOf } from './params.js';
import { parseTarget } from './targets.js';
import { fxDefaults, TYPE_FIELDS } from './fx.js';
import { LIBRARY_SECTIONS, nextLibraryNumber } from './library-numbers.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const key = (f, p) => `${f}\u0000${p}`;
const unkey = k => k.split('\u0000');
const up = s => String(s).toUpperCase();
const round = v => (Math.abs(v) < 1 ? Math.round(v * 1e5) / 1e5 : Math.round(v * 1000) / 1000);   // xy keeps 5 places
const fail = message => ({ ok: false, message });

// Turn per-fixture values back into a readable "set" block: where every member of a group (two or more fixtures,
// all in this space) has the same value for a parameter, write it once against the group. Bigger groups first.
// With no space (a palette's values), any group whose fixtures all exist will do. A block whose values all point at one
// palette, and cover every parameter that palette has for it, is written as { preset } (as a person would write it).
export function compactSet(show, space, map, excluded = new Set()) {
  const left = new Map(map);
  const groups = Object.values(show.groups)
    .filter(G => G.members.length >= 2 && G.members.every(f => !excluded.has(f) && show.fixtures[f] && (space == null || show.fixtures[f].space === space)))
    .sort((a, b) => b.members.length - a.members.length || a.id.localeCompare(b.id));
  const set = {};
  for (const G of groups) {
    const params = new Set([...left.keys()].map(unkey).filter(([f]) => G.members.includes(f)).map(([, p]) => p));
    for (const p of params) {
      const vals = G.members.map(f => left.get(key(f, p)));
      if (vals.some(v => v === undefined) || !vals.every(v => same(v, vals[0]))) continue;
      (set[G.id] ||= {})[p] = vals[0];
      for (const f of G.members) left.delete(key(f, p));
    }
  }
  for (const [k, v] of left) { const [f, p] = unkey(k); (set[f] ||= {})[p] = v; }
  for (const [t, block] of Object.entries(set)) {
    const vals = Object.values(block), ref = vals[0]?.preset;
    if (!ref || !vals.every(v => v?.preset === ref) || !show.presets[ref]) continue;
    const fx = show.groups[t]?.members ?? [t];
    const params = Object.keys(block).sort().join();
    if (fx.every(f => Object.keys(show.presets[ref].values[f] || {}).sort().join() === params)) set[t] = { preset: ref };
  }
  return set;
}

// A palette's own "values" (not its by-type "profiles") as one value per fixture and parameter: a fixture's own block
// wins over a group's, and the first group to name a fixture wins (as the show loader reads it).
export function rawValues(show, values) {
  const map = new Map();
  for (const [t, ps] of Object.entries(values || {})) {
    const own = !!show.fixtures[t];
    for (const f of show.groups[t]?.members ?? [t]) for (const [p, v] of Object.entries(ps || {})) {
      const k = key(f, p);
      if (own || !map.has(k)) map.set(k, v);
    }
  }
  return map;
}

// The programmer entries for a selection (or all of them), latest per fixture and parameter. Entries fading out
// (GROUP keys AT TIME 3) are already on their way out and are never recorded.
function programmerFor(show, space, rt, targets) {
  let list = (rt.programmer || []).filter(e => !e.out);
  if (targets?.length) {
    const { fixtures, errors } = expandTargets(show, space, targets);
    if (errors.length) return { errors };
    list = list.filter(e => fixtures.includes(e.f));
  }
  return { entries: list };
}

const label = (kind, id, show) => {
  const o = show[SECTION[kind]]?.[id];
  if (kind === 'group' && o?.number != null) return `GROUP ${o.number}`;
  if (kind === 'preset' && o?.number != null) return `${{ color: 'CP', intensity: 'IP' }[o.palette] ?? 'PR'} ${o.number}`;
  return `${{ preset: 'PALETTE' }[kind] ?? up(kind)} ${up(id)}`;
};
export const objectLabel = label;

// RECORD / UPDATE. Returns { ok, doc, message, programmer? } or { ok: false, ask } or { ok: false, message }.
// cmd.name (RECORD GROUP 999 LABEL Test groups, as on Eos) names what was recorded; a REPLACE question keeps it.
export function record(show, doc, rt, cmd, now) {
  if (cmd.kind === 'safe') return recordSafe(show, doc, rt, cmd);
  const r = recordObject(show, doc, rt, cmd, now);
  const o = r.ok && cmd.name ? r.doc?.[SECTION[cmd.kind]]?.[cmd.id] : null;
  if (o) { o.name = cmd.name; r.message = `${r.message} · ${up(cmd.name)}`; }
  return r;
}
// RECORD SAFE replaces the space's work-light values with the programmer (asks REPLACE once if it has some);
// UPDATE SAFE adds the programmer to them. Stored as numbers, never palette references: editing a palette must not
// change what SAFE brings up.
function recordSafe(show, doc, rt, cmd) {
  const S = show.spaces[cmd.space];
  const name = `SAFE ${up(S.name || cmd.space)}`;
  const r = programmerFor(show, cmd.space, rt, cmd.targets);
  if (r.errors) return fail(r.errors[0]);
  const vals = new Map();
  for (const e of r.entries) {
    const v = entryValue(show, e);
    if (v != null) vals.set(key(e.f, e.p), round(v));
  }
  if (!vals.size) return fail('NOTHING SELECTED');
  const had = S.safe.length > 0;
  if (cmd.mode === 'update' && !had) return fail(`NO ${name} YET: RECORD SAFE`);
  if (had && cmd.mode === 'record' && !cmd.replace) {
    return { ok: false, message: `REPLACE ${name}?`, ask: { question: `REPLACE ${name}?`, options: [{ label: 'REPLACE', cmd: { ...cmd, replace: true } }] } };
  }
  const map = new Map();
  if (cmd.mode === 'update') for (const e of S.safe) { const v = entryValue(show, e); if (v != null) map.set(key(e.f, e.p), round(v)); }
  for (const [k, v] of vals) map.set(k, v);
  const next = structuredClone(doc);
  next.spaces[cmd.space] = { ...next.spaces[cmd.space], safe: compactSet(show, cmd.space, map) };
  const count = new Set([...map.keys()].map(k => unkey(k)[0])).size;
  return { ok: true, doc: next, message: `${cmd.mode === 'update' ? 'UPDATED' : 'RECORDED'} ${name} (${count} FIXTURE${count === 1 ? '' : 'S'})` };
}

function recordObject(show, doc, rt, cmd, now) {
  const S = show.spaces[cmd.space];
  const sect = SECTION[cmd.kind];
  const existing = show[sect][cmd.id];
  const rawExisting = doc[sect]?.[cmd.id];
  const name = existing ? label(cmd.kind, cmd.id, show) : (cmd.kind === 'group' && cmd.number != null ? `GROUP ${cmd.number}`
    : cmd.kind === 'preset' && cmd.number != null ? `${{ color: 'CP', intensity: 'IP' }[cmd.palette] ?? 'PR'} ${cmd.number}` : `${{ preset: 'PALETTE' }[cmd.kind] ?? up(cmd.kind)} ${up(cmd.id)}`);
  const askReplace = () => ({ ok: false, message: `REPLACE ${name}?`, ask: { question: `REPLACE ${name}?`, options: [{ label: 'REPLACE', cmd: { ...cmd, replace: true } }] } });
  if (['look', 'overlay', 'fx'].includes(cmd.kind) && existing && existing.space !== cmd.space) return fail(`${name} IS IN ${up(existing.space)}`);
  const next = structuredClone(doc);
  next[sect] ||= {};

  if (cmd.kind === 'group') {
    const { fixtures, errors } = expandTargets(show, cmd.space, cmd.targets);
    if (errors.length) return fail(errors[0]);
    if (!fixtures.length) return fail('NOTHING SELECTED');
    const editingItself = (cmd.targets || []).includes(`group:${cmd.id}`);
    if (existing && cmd.mode === 'record' && !cmd.replace && !editingItself) return askReplace();
    const members = cmd.mode === 'update' ? [...new Set([...(existing?.members || []), ...fixtures])] : fixtures;
    next.groups[cmd.id] = { ...(rawExisting || {}), name: rawExisting?.name ?? (cmd.number != null ? `Group ${cmd.number}` : cmd.id),
      ...(cmd.number != null ? { number: cmd.number } : {}), members };
    return { ok: true, doc: next, message: `${cmd.mode === 'update' ? 'UPDATED' : 'RECORDED'} ${name} (${members.length})` };
  }

  if (cmd.kind === 'preset') {
    const r = programmerFor(show, cmd.space, rt, cmd.targets);
    if (r.errors) return fail(r.errors[0]);
    const kind = cmd.palette ?? existing?.palette ?? 'all';
    const want = p => (kind === 'intensity' ? p === 'intensity' : kind === 'color' ? classOf(p) === 'color' : true);
    const vals = new Map();
    for (const e of r.entries) {
      if (!want(e.p)) continue;
      const v = entryValue(show, e);
      if (v != null) vals.set(key(e.f, e.p), round(v));
    }
    if (!vals.size) return fail('NOTHING SELECTED');
    if (existing && cmd.mode === 'record' && !cmd.replace) return askReplace();
    const base = { ...(rawExisting || {}), name: rawExisting?.name ?? (cmd.number != null ? name : cmd.id),
      ...(cmd.number != null ? { number: cmd.number } : {}), ...(kind !== 'all' || rawExisting?.palette ? { palette: kind } : {}) };
    if (cmd.mode === 'update') {
      const all = rawValues(show, rawExisting.values);
      for (const [k, v] of vals) all.set(k, v);
      base.values = compactSet(show, null, all);
    } else { base.values = compactSet(show, cmd.space, vals); delete base.profiles; }
    next.presets[cmd.id] = base;
    // As on Eos: what was just recorded now points at the palette.
    const programmer = (rt.programmer || []).map(e => (vals.has(key(e.f, e.p)) ? { f: e.f, p: e.p, v: { preset: cmd.id } } : e));
    return { ok: true, doc: next, programmer, message: `${cmd.mode === 'update' ? 'UPDATED' : 'RECORDED'} ${name}` };
  }

  if (cmd.kind === 'fx') {
    let targets = null;
    if (cmd.targets?.length) {
      const r = fxTargets(show, cmd.space, cmd.targets);
      if (r.error) return fail(r.error);
      targets = r.targets;
    }
    if (!targets && (!existing || cmd.mode === 'record')) return fail('NOTHING SELECTED');
    if (existing && cmd.mode === 'record' && !cmd.replace) return askReplace();
    let def;
    if (cmd.mode === 'record') def = { name: rawExisting?.name ?? cmd.id, space: cmd.space, ...fxDefaults(cmd.type ?? 'wave', cmd.param ?? 'intensity') };
    else {
      def = retype({ ...rawExisting }, cmd.type, cmd.param);
      if (cmd.param && def.type !== 'chase') def.param = cmd.param;
    }
    def.number = cmd.number ?? existing?.number ?? nextLibraryNumber(show.fx, cmd.space);
    if (targets) def.targets = targets;
    next.fx[cmd.id] = def;
    return { ok: true, doc: next, message: `${cmd.mode === 'update' ? 'UPDATED' : 'RECORDED'} ${name}` };
  }

  // Looks and overlays.
  const map = new Map();
  if (cmd.stage) {
    const st = resolveSpace(show, S, rt, now, { masters: false, fx: false });
    const home = homeState(show, S);
    for (const f of S.fixtures) for (const p of show.fixtures[f].params) {
      const v = st[f]?.[p], h = home[f]?.[p];
      if (v != null && (h == null || Math.abs(v - h) > 1e-6)) map.set(key(f, p), round(v));
    }
    if (!map.size) return fail('STAGE IS AT HOME');
  } else {
    const fromId = cmd.mode === 'update' ? cmd.id : cmd.base;
    const from = fromId ? show.looks[fromId] ?? show.overlays[fromId] : null;
    if (fromId && from.space !== cmd.space) return fail(`${up(fromId)} IS IN ${up(from.space)}`);
    for (const e of from?.entries || []) map.set(key(e.f, e.p), e.v);
    const r = programmerFor(show, cmd.space, rt, cmd.targets);
    if (r.errors) return fail(r.errors[0]);
    if (!r.entries.length && (cmd.mode === 'update' || !from)) return fail('NOTHING SELECTED');
    // Programmer values over palette references: ask once which one changes.
    const clash = r.entries.filter(e => typeof e.v === 'number' && map.get(key(e.f, e.p))?.preset);
    const pals = [...new Set(clash.map(e => map.get(key(e.f, e.p)).preset))];
    if (pals.length && cmd.mode === 'update' && !cmd.presets) {
      const q = `UPDATE ${pals.map(id => label('preset', id, show)).join(' + ')} / THIS ${up(cmd.kind)} ONLY?`;
      return { ok: false, message: q, ask: { question: q, options: [
        { label: pals.length > 1 ? 'PALETTES' : 'PALETTE', cmd: { ...cmd, presets: 'preset' } },
        { label: `THIS ${up(cmd.kind)} ONLY`, cmd: { ...cmd, presets: 'look' } }] } };
    }
    const palEdits = new Map(); // palette id -> its values, per fixture, being changed
    for (const e of r.entries) {
      const k = key(e.f, e.p), ref = map.get(k)?.preset;
      if (ref && typeof e.v === 'number' && cmd.mode === 'update' && cmd.presets === 'preset') {
        if (!palEdits.has(ref)) palEdits.set(ref, rawValues(show, next.presets[ref].values));
        palEdits.get(ref).set(k, round(e.v));
      } else map.set(k, typeof e.v === 'number' ? round(e.v) : e.v);
    }
    for (const [ref, vals] of palEdits) next.presets[ref].values = compactSet(show, null, vals);
  }
  if (existing && cmd.mode === 'record' && !cmd.replace) return askReplace();
  next[sect][cmd.id] = { ...(rawExisting || {}), name: rawExisting?.name ?? cmd.id, space: cmd.space,
    number: cmd.number ?? existing?.number ?? nextLibraryNumber(show[sect], cmd.space),
    set: compactSet(show, cmd.space, map, new Set(rawExisting?.excludedChannels)) };
  return { ok: true, doc: next, message: `${cmd.mode === 'update' ? 'UPDATED' : 'RECORDED'} ${name}` };
}

// Edit the stored channel, not the programmer. Keep the rest of the set, including group and palette references.
function setChannelIntensity(show, set, fixture, level) {
  const raw = Object.hasOwn(set, fixture) ? set[fixture] : {};
  // Expand a whole-palette shorthand only for this fixture; keep the individual palette references.
  const block = raw.preset ? Object.fromEntries(Object.keys(show.presets[raw.preset].values[fixture] || {}).map(p => [p, { preset: raw.preset }])) : raw;
  set[fixture] = { ...block, intensity: level };
}

export function lookChannel(show, doc, cmd) {
  const sect = SECTION[cmd.kind];
  const next = structuredClone(doc);
  const object = next[sect][cmd.id];
  const name = label(cmd.kind, cmd.id, show);
  const set = object.set ||= {};
  if (cmd.op === 'lookchannels') {
    const { fixtures, level } = cmd;
    for (const id of fixtures) setChannelIntensity(show, set, id, level);
    if (show[sect][cmd.id].merge === 'htp') object.intensityOverrides = [...new Set([...(object.intensityOverrides || []), ...fixtures])];
    return { ok: true, doc: next, message: `${name} · ${fixtures.length} CH AT ${level}%` };
  }
  const changes = cmd.changes ?? [cmd];
  const programmed = changes.some(c => c.level === null) ? new Set(show[sect][cmd.id].entries.map(e => e.f)) : null;
  const excluded = new Set(object.excludedChannels || []);
  for (const { fixture, level } of changes) {
    if (level === null) {
      if (!programmed.has(fixture)) return fail(`${name}: CHANNEL ${up(fixture)} IS NOT PROGRAMMED`);
      delete set[fixture];
      if (object.intensityOverrides) object.intensityOverrides = object.intensityOverrides.filter(id => id !== fixture);
      if (Object.keys(set).some(target => show.groups[target]?.members.includes(fixture))) {
        excluded.add(fixture);
        object.excludedChannels = [...excluded];
      }
    } else setChannelIntensity(show, set, fixture, level);
  }
  if (cmd.changes) return { ok: true, doc: next, message: `RE-RECORDED ${name} · ${changes.length} CH` };
  const { fixture, level } = cmd;
  return { ok: true, doc: next, message: `${name} · CH ${up(fixture)} ${level === null ? 'REMOVED' : `AT ${level}%`}` };
}

// An FX's targets in the show file: groups and fixtures by id, as selected (so a group edit moves the FX with it).
// A selection with ranges, addresses or removals is written out as its fixtures.
function fxTargets(show, space, targets) {
  const { fixtures, errors } = expandTargets(show, space, targets);
  if (errors.length) return { error: errors[0] };
  if (!fixtures.length) return { error: 'NOTHING SELECTED' };
  const ts = targets.map(parseTarget);
  if (ts.every(t => t && !t.neg && (t.type === 'group' || t.type === 'fix'))) return { targets: [...new Set(ts.map(t => t.ref))] };
  return { targets: fixtures };
}

// Change an FX's type: what belongs to the old type goes, the new type's defaults fill in what isn't there.
function retype(o, type, param) {
  const from = o.type ?? 'wave';
  if (!type || type === from) return o;
  for (const k of TYPE_FIELDS[from]) if (!TYPE_FIELDS[type].includes(k)) delete o[k];
  const d = fxDefaults(type, param ?? o.param ?? 'intensity');
  o.type = type;
  for (const k of TYPE_FIELDS[type]) {
    if (o[k] !== undefined || d[k] === undefined) continue;
    if ((k === 'low' || k === 'high') && o.size != null) continue;
    o[k] = d[k];
  }
  return o;
}

// A palette's stored values edited in place, fixture by fixture (PALETTES > preset detail, AC Dec 6): no programmer
// round trip. { op: 'palvalue', id, fixtures, param, value }: value sets that parameter on those fixtures, null takes it
// out; param '*' with null takes the fixtures out of the palette. By-type values (profiles) are left as they are.
export function paletteValue(show, doc, cmd) {
  const next = structuredClone(doc);
  const P = next.presets[cmd.id];
  const name = label('preset', cmd.id, show);
  const all = rawValues(show, P.values);
  let n = 0;
  if (cmd.gel !== undefined) { if (cmd.gel) P.gel = cmd.gel; else delete P.gel; n++; }
  if (cmd.set) {
    for (const [f, vals] of Object.entries(cmd.set)) for (const [p, v] of Object.entries(vals || {})) {
      if (!show.fixtures[f]?.params.has(p)) continue;
      const k = key(f, p);
      if (v === null) { if (all.delete(k)) n++; } else { all.set(k, round(v)); n++; }
    }
    if (!n) return fail(`${name}: NOTHING TO CHANGE`);
    P.values = compactSet(show, null, all);
    const c = Object.keys(cmd.set).length;
    return { ok: true, doc: next, message: `${name} ${c === 1 ? `FIX ${up(show.fixtures[Object.keys(cmd.set)[0]]?.label ?? '')}` : `${c} FIXTURES`} ${cmd.gel ? `GEL ${up(cmd.gel)}` : 'COLOUR'}` };
  }
  for (const f of cmd.fixtures) {
    if (cmd.param === '*') { for (const k of [...all.keys()]) if (unkey(k)[0] === f) { all.delete(k); n++; } continue; }
    if (!show.fixtures[f]?.params.has(cmd.param)) continue;
    const k = key(f, cmd.param);
    if (cmd.value === null) { if (all.delete(k)) n++; } else { all.set(k, round(cmd.value)); n++; }
  }
  if (!n) return fail(`${name}: NOTHING TO CHANGE`);
  P.values = compactSet(show, null, all);
  const who = cmd.fixtures.length === 1 ? `FIX ${up(show.fixtures[cmd.fixtures[0]]?.label ?? cmd.fixtures[0])}` : `${cmd.fixtures.length} FIXTURES`;
  return { ok: true, doc: next, message: cmd.param === '*' ? `${name}: ${who} REMOVED` : `${name} ${who} ${up(cmd.param)} ${cmd.value === null ? 'TAKEN OUT' : cmd.value}` };
}

// DELETE, COPY ... TO, LABEL. A delete that would leave a dangling reference (a trigger, a look using a palette)
// fails when the edited show reloads, and is refused with that error.
export function housekeeping(show, doc, cmd) {
  const sect = SECTION[cmd.kind];
  const name = label(cmd.kind, cmd.id, show);
  const next = structuredClone(doc);
  if (cmd.op === 'delete') {
    delete next[sect][cmd.id];
    if (cmd.kind === 'preset') for (const S of Object.values(next.spaces || {})) if (S.homePalette === cmd.id) return fail(`${name} IS THE HOME PALETTE`);
    if (cmd.kind === 'preset' && next.homePalette === cmd.id) return fail(`${name} IS THE HOME PALETTE`);
    return { ok: true, doc: next, message: `DELETED ${name}` };
  }
  // COPY ... TO n / MOVE ... TO n: the new number, for the same kind (a CP stays a CP). A number already taken needs
  // REPLACE: COPY then overwrites that one in place (what points at it keeps working); MOVE deletes it first.
  const holder = n => Object.entries(doc[sect] || {}).find(([id, o]) => id !== cmd.id && o?.number === n
    && (cmd.kind !== 'preset' || (o.palette ?? 'all') === (doc[sect][cmd.id].palette ?? 'all'))
    && (!LIBRARY_SECTIONS.includes(sect) || o.space === doc[sect][cmd.id].space))?.[0] ?? null;
  const numText = n => (cmd.kind === 'preset' ? `${{ color: 'CP', intensity: 'IP' }[doc[sect][cmd.id].palette] ?? 'PR'} ${n}` : `${up(cmd.kind)} ${n}`);
  if (cmd.op === 'copy' && cmd.number != null) {
    const h = holder(cmd.number);
    if (h && !cmd.replace) return fail(`${numText(cmd.number)} EXISTS: ADD REPLACE`);
    const c = structuredClone(doc[sect][cmd.id]);
    c.number = cmd.number;
    let id = cmd.to, suffix = 2;
    while (Object.hasOwn(doc[sect], id)) id = `${cmd.to}-${suffix++}`;
    id = h || id;
    next[sect][id] = c;
    return { ok: true, doc: next, message: `COPIED ${name} TO ${numText(cmd.number)}${h ? ' (REPLACED)' : ''}` };
  }
  if (cmd.op === 'copy') {
    if (doc[sect]?.[cmd.to]) return fail(`${up(cmd.kind)} ${up(cmd.to)} EXISTS`);
    const c = structuredClone(doc[sect][cmd.id]);
    if (LIBRARY_SECTIONS.includes(sect)) c.number = nextLibraryNumber(show[sect], c.space);
    else delete c.number;
    c.name = cmd.to;
    next[sect][cmd.to] = c;
    return { ok: true, doc: next, message: `COPIED ${name} TO ${up(cmd.to)}` };
  }
  if (cmd.op === 'move') {
    if (doc[sect][cmd.id].number === cmd.number) return fail(`${name} IS ALREADY ${numText(cmd.number)}`);
    const h = holder(cmd.number);
    if (h && !cmd.replace) return fail(`${numText(cmd.number)} EXISTS: ADD REPLACE`);
    if (h) delete next[sect][h];
    next[sect][cmd.id].number = cmd.number;
    return { ok: true, doc: next, message: `MOVED ${name} TO ${numText(cmd.number)}${h ? ' (REPLACED)' : ''}` };
  }
  if (cmd.op === 'label') {
    next[sect][cmd.id].name = cmd.name.trim();
    return { ok: true, doc: next, message: `LABELLED ${name}` };
  }
  return fields(show, doc, cmd);
}

// Object fields (CLI plan §2.7). set: { name, timing (null clears), tags, priority, merge, in, out, exclusive,
// hit (null = not a hit), retrigger }.
export function fields(show, doc, cmd) {
  const sect = SECTION[cmd.kind];
  const next = structuredClone(doc);
  const o = next[sect][cmd.id];
  const s = cmd.set;
  if (s.name != null) o.name = String(s.name).trim();
  if (cmd.kind === 'fx') return fxFields(show, next, cmd);
  if (cmd.kind === 'look') {
    if (s.timing === null) delete o.timing;
    else if (s.timing) o.timing = { ...(o.timing || {}), ...s.timing };
    if (s.tags) o.tags = s.tags.map(String);
  } else {
    for (const k of ['priority', 'merge', 'in', 'out']) if (s[k] != null) o[k] = s[k];
    if (s.exclusive !== undefined) { if (s.exclusive === null) delete o.exclusive; else o.exclusive = s.exclusive; }
    if (s.hit === null) delete o.hit;
    else if (s.hit) o.hit = { ...(o.hit || {}), ...s.hit };
    if (s.retrigger) { if (!o.hit) return fail(`${label(cmd.kind, cmd.id, show)} IS NOT A HIT`); o.hit.retrigger = s.retrigger; }
  }
  return { ok: true, doc: next, message: `${label(cmd.kind, cmd.id, show)} SET` };
}

// FX fields. set: { name, type, param, shape, low, high, size, rate: { hz | bpm | period }, spread, order, direction,
// fade, smooth, seed, in, out, priority, duration (null = loop), stopOnTake, exclusive (null = none), steps }.
// The show file is reloaded after this, so a value out of range is refused there with the file's own error.
function fxFields(show, next, cmd) {
  const s = cmd.set;
  let o = next.fx[cmd.id];
  if (s.type) o = next.fx[cmd.id] = retype(o, s.type, s.param);
  const type = o.type ?? 'wave';
  const only = { param: ['wave', 'random'], low: ['wave', 'random'], high: ['wave', 'random'], size: ['wave', 'random'], shape: ['wave'],
    smooth: ['random'], steps: ['chase'], fade: ['chase'], direction: ['chase'] };
  const bad = Object.keys(only).find(k => s[k] !== undefined && !only[k].includes(type));
  if (bad) return fail(`${label(cmd.kind, cmd.id, show)} IS A ${up(type)}: NO ${up(bad)}`);
  if (s.name != null) o.name = String(s.name).trim();
  for (const k of ['param', 'shape', 'spread', 'order', 'direction', 'fade', 'smooth', 'seed', 'in', 'out', 'priority', 'stopOnTake', 'steps']) if (s[k] !== undefined) o[k] = s[k];
  if (s.param && o.size == null && s.low === undefined && s.high === undefined) { const [lo, hi] = rangeOf(s.param); o.low = lo; o.high = hi; }
  if (s.size !== undefined) { o.size = s.size; delete o.low; delete o.high; }
  for (const k of ['low', 'high']) if (s[k] !== undefined) {
    o[k] = s[k];
    if (o.size != null) { delete o.size; const [lo, hi] = rangeOf(o.param ?? 'intensity'); o.low ??= lo; o.high ??= hi; }
  }
  if (s.rate) { delete o.rate; delete o.bpm; delete o.period; const [[k, v]] = Object.entries(s.rate); o[k === 'hz' ? 'rate' : k] = v; }
  if (s.duration !== undefined) { if (s.duration === null) delete o.duration; else o.duration = s.duration; }
  if (s.exclusive !== undefined) { if (s.exclusive === null) delete o.exclusive; else o.exclusive = s.exclusive; }
  if (o.stopOnTake === false) delete o.stopOnTake;
  return { ok: true, doc: next, message: `${label(cmd.kind, cmd.id, show)} SET` };
}
