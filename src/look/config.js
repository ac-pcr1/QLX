// QLX look engine: Setup edits ({ op: 'config' }), for the web UI's CONFIG, TRIGGERS, TSL, UNIVERSES and PATCH
// pages. Each one changes one entry of one show-file section (or replaces the section); the engine then reloads and
// checks the whole file as if it came from disk, so a patch overlap or a trigger pointing nowhere is refused with the
// first error and nothing changes. Always behind the Setup PIN. Pure JavaScript, no Node imports.
const up = s => String(s).toUpperCase();
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

export function configEdit(doc, cmd) {
  const next = structuredClone(doc);
  const key = cmd.key == null ? [] : Array.isArray(cmd.key) ? cmd.key : [cmd.key];
  const what = [cmd.section, ...key].join(' ');
  if (!key.length) {
    next[cmd.section] = structuredClone(cmd.value);
    return { ok: true, doc: next, message: `SET ${up(what)}` };
  }
  let o = next[cmd.section];
  if (!isObj(o)) o = next[cmd.section] = {};
  for (const k of key.slice(0, -1)) { if (!isObj(o[k])) o[k] = {}; o = o[k]; }
  const last = key[key.length - 1];
  if (cmd.value === null) {
    if (!(last in o)) return { ok: false, message: `NO ${up(what)}` };
    delete o[last];
    return { ok: true, doc: next, message: `DELETED ${up(what)}` };
  }
  o[last] = structuredClone(cmd.value);
  return { ok: true, doc: next, message: `SET ${up(what)}` };
}

// The home palette edit ({ op: 'home' }). The space's home palette is the preset its homePalette names (or the
// show's homePalette); with none, one is made for the space ("<space>.home") and named on it. A profile value is
// the measured setpoint for that fixture type; a fixture value is a tweak that wins over it. null clears either.
// A shared home palette is shared on purpose: a fixture type's measured setpoint is the same in every space.
export function homeEdit(doc, cmd) {
  const next = structuredClone(doc);
  const S = next.spaces?.[cmd.space];
  if (!isObj(S)) return { ok: false, message: `NO SPACE ${up(cmd.space)}` };
  let id = S.homePalette ?? next.homePalette ?? null;
  next.presets ||= {};
  if (!id || !isObj(next.presets[id])) {
    if (cmd.value === null) return { ok: false, message: 'NO HOME PALETTE' };
    id = `${cmd.space}.home`;
    next.presets[id] = { name: `Home: ${S.name || cmd.space}`, profiles: {} };
    S.homePalette = id;
  }
  const P = next.presets[id];
  const [sect, key] = cmd.fixture != null ? ['values', cmd.fixture] : ['profiles', cmd.profile];
  const what = `HOME ${cmd.fixture != null ? 'FIX' : 'PROFILE'} ${up(key)} ${up(cmd.param)}`;
  if (cmd.value === null) {
    if (P[sect]?.[key]?.[cmd.param] == null) return { ok: false, message: `${what} IS NOT SET` };
    delete P[sect][key][cmd.param];
    if (!Object.keys(P[sect][key]).length) delete P[sect][key];
    if (!P.profiles && !P.values) P.profiles = {};
    return { ok: true, doc: next, message: `${what} CLEARED` };
  }
  P[sect] ||= {};
  P[sect][key] = { ...(P[sect][key] || {}), [cmd.param]: cmd.value };
  return { ok: true, doc: next, message: `${what} ${cmd.value}` };
}
