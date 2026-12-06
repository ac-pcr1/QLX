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
