// QLX look engine: Setup edits ({ op: 'config' }), for the web UI's CONFIG, TRIGGERS, TSL, UNIVERSES and PATCH
// pages. Each one changes one entry of one show-file section (or replaces the section); the engine then reloads and
// checks the whole file as if it came from disk, so a patch overlap or a trigger pointing nowhere is refused with the
// first error and nothing changes. Always behind the Setup PIN. Pure JavaScript, no Node imports.
const up = s => String(s).toUpperCase();
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

// Show-level meta on the document root (SETUP > SHOW). Keys map to doc fields; "about" is stored as _about.
const SHOW_FIELDS = { name: 'name', showKind: 'showKind', location: 'location', about: '_about', homePalette: 'homePalette' };

function showMetaEdit(doc, cmd) {
  const next = structuredClone(doc);
  const key = cmd.key == null ? [] : Array.isArray(cmd.key) ? cmd.key : [cmd.key];
  if (key.length !== 1 || !SHOW_FIELDS[key[0]]) return { ok: false, message: 'SHOW NEEDS name, showKind, location, about OR homePalette' };
  const field = key[0], dest = SHOW_FIELDS[field], what = `SHOW ${up(field)}`;
  if (cmd.value === null) {
    if (!(dest in next)) return { ok: false, message: `NO ${what}` };
    delete next[dest];
    return { ok: true, doc: next, message: `CLEARED ${what}` };
  }
  if (field === 'name' || field === 'showKind' || field === 'about') {
    if (typeof cmd.value !== 'string') return { ok: false, message: `${what} MUST BE TEXT` };
    const text = cmd.value.trim().slice(0, field === 'about' ? 500 : 80);
    if (field === 'name' && !text) return { ok: false, message: 'SHOW NAME REQUIRED' };
    if (field === 'showKind' && !text) { delete next.showKind; return { ok: true, doc: next, message: `CLEARED ${what}` }; }
    next[dest] = text;
    return { ok: true, doc: next, message: `SET ${what}` };
  }
  if (field === 'homePalette') {
    if (typeof cmd.value !== 'string' || !cmd.value.trim()) return { ok: false, message: 'HOME PALETTE MUST BE A PRESET ID' };
    next.homePalette = cmd.value.trim();
    return { ok: true, doc: next, message: `SET ${what}` };
  }
  // location: a short string, or { venue, site, note } (any field optional).
  if (typeof cmd.value === 'string') {
    const text = cmd.value.trim().slice(0, 120);
    if (!text) { delete next.location; return { ok: true, doc: next, message: `CLEARED ${what}` }; }
    next.location = text;
    return { ok: true, doc: next, message: `SET ${what}` };
  }
  if (!isObj(cmd.value)) return { ok: false, message: 'LOCATION MUST BE TEXT OR { VENUE, SITE, NOTE }' };
  const loc = {};
  for (const k of ['venue', 'site', 'note']) {
    if (cmd.value[k] == null || cmd.value[k] === '') continue;
    if (typeof cmd.value[k] !== 'string') return { ok: false, message: `LOCATION ${up(k)} MUST BE TEXT` };
    loc[k] = cmd.value[k].trim().slice(0, k === 'note' ? 200 : 80);
  }
  if (!Object.keys(loc).length) { delete next.location; return { ok: true, doc: next, message: `CLEARED ${what}` }; }
  next.location = loc;
  return { ok: true, doc: next, message: `SET ${what}` };
}

export function configEdit(doc, cmd) {
  if (cmd.section === 'show') return showMetaEdit(doc, cmd);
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

// Plan positions ({ op: 'place' }): fixtures.<id>.map, x and y in % of the STAGE plan, rounded to 0.1. null takes a
// fixture off the plan. Not a Setup edit: it moves dots on a picture and changes no output.
const PLAN_STEP = 10;
export function placeEdit(doc, cmd) {
  const next = structuredClone(doc);
  let placed = 0, cleared = 0;
  for (const [id, p] of Object.entries(cmd.positions)) {
    const F = next.fixtures?.[id];
    if (!isObj(F)) return { ok: false, message: `NO FIXTURE ${up(id)}` };
    if (p === null) { if ('map' in F) { delete F.map; cleared++; } continue; }
    F.map = { x: Math.round(p.x * PLAN_STEP) / PLAN_STEP, y: Math.round(p.y * PLAN_STEP) / PLAN_STEP };
    placed++;
  }
  if (!placed && !cleared) return { ok: false, message: 'NOTHING TO PLACE' };
  const parts = [placed ? `PLACED ${placed}` : '', cleared ? `TOOK ${cleared} OFF THE PLAN` : ''].filter(Boolean);
  return { ok: true, doc: next, message: parts.join(' · ') };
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
