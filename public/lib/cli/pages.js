// Page jump (AC, Dec 15): TAB n, PAGE <name or path>, and a bare page name. One table for every page the panel can
// open. The browser's header tabs show these numbers and the parser reads this file, so they cannot drift apart.
//
// Numbers (stable; the first digit is the group, the second the tab):
//   1 RUN       11 PLAYBACK  12 STAGE
//   2 EDIT      21 PROGRAMMER  22 PLAYBACK  23 STAGE  24 TALENT  25 GROUPS  26 PALETTES  27 FX
//   3 SHOW      31 SHOW FILE  32 CONFIG  33 TRIGGERS  34 TSL  35 PATCH  36 KIOSKS  37 DECKS
//   4 SYSTEM    41 SETUP  42 OUTPUTS  43 FAILOVER  44 STORAGE  45 PATHS
//   5 USER      51 PREFERENCES
// TAB 4 opens the group (the last page used there); TAB 41 opens the page. Pages with no number (DIAGNOSTICS, ABOUT,
// LABS) open by name only. SETTINGS is the mode (SETUP is a tab name). BACK is the cue command, so going back to the
// last page is TAB or PAGE with nothing after it.
//
// Each entry: [number, mode, scope, id, label]. mode is the panel's: run | edit | setup. scope is SHOW | SYSTEM | USER
// in SETTINGS only. id is the page id the panel opens (Q.go).
export const PAGES = [
  [11, 'run', null, 'playback', 'PLAYBACK'], [12, 'run', null, 'stage', 'STAGE'],
  [21, 'edit', null, 'programmer', 'PROGRAMMER'], [22, 'edit', null, 'library', 'PLAYBACK'], [23, 'edit', null, 'stage', 'STAGE'],
  [24, 'edit', null, 'talent', 'TALENT'], [25, 'edit', null, 'groups', 'GROUPS'], [26, 'edit', null, 'palettes', 'PALETTES'], [27, 'edit', null, 'bus', 'FX'],
  [31, 'setup', 'SHOW', 'show', 'SHOW FILE'], [32, 'setup', 'SHOW', 'config', 'CONFIG'], [33, 'setup', 'SHOW', 'triggers', 'TRIGGERS'],
  [34, 'setup', 'SHOW', 'tsl', 'TSL'], [35, 'setup', 'SHOW', 'patch', 'PATCH'], [36, 'setup', 'SHOW', 'kiosks', 'KIOSKS'], [37, 'setup', 'SHOW', 'decks', 'DECKS'],
  [41, 'setup', 'SYSTEM', 'machine', 'SETUP'], [42, 'setup', 'SYSTEM', 'outputs', 'OUTPUTS'], [43, 'setup', 'SYSTEM', 'pair', 'FAILOVER'],
  [44, 'setup', 'SYSTEM', 'locations', 'STORAGE'], [45, 'setup', 'SYSTEM', 'paths', 'PATHS'],
  [51, 'setup', 'USER', 'settings', 'PREFERENCES'],
  [null, null, null, 'diagnostics', 'DIAGNOSTICS'], [null, null, null, 'about', 'ABOUT'], [null, null, null, 'labs', 'LABS'],
].map(([num, mode, scope, id, label]) => ({ num, mode, scope, id, label }));

// Groups: TAB 1..5 and the words RUN EDIT SETTINGS SHOW SYSTEM USER.
export const GROUPS = [
  { num: 1, mode: 'run', scope: null, name: 'RUN' }, { num: 2, mode: 'edit', scope: null, name: 'EDIT' },
  { num: 3, mode: 'setup', scope: 'SHOW', name: 'SHOW' }, { num: 4, mode: 'setup', scope: 'SYSTEM', name: 'SYSTEM' }, { num: 5, mode: 'setup', scope: 'USER', name: 'USER' },
];
// Older names people still type (the page ids and earlier labels).
const ALIAS = { pair: ['PAIR'], locations: ['LOCATIONS'], machine: ['MACHINE'], library: ['LIBRARY'], bus: ['BUS', 'EFFECTS'], settings: ['SETTINGS'] };
const MODE_WORD = { run: 'RUN', edit: 'EDIT', setup: 'SETTINGS' };

export const numberOf = (id, mode) => PAGES.find(p => p.id === id && p.num && (!mode || p.mode === mode))?.num ?? null;
export const pageText = p => [p.mode ? MODE_WORD[p.mode] : null, p.scope, p.label].filter(Boolean).join(' ');
const toGo = p => ({ id: p.id, mode: p.mode, scope: p.scope, num: p.num, text: pageText(p) });
const groupGo = g => ({ id: null, mode: g.mode, scope: g.scope, num: g.num, text: g.name });

// words: the typed words after TAB / PAGE, or the whole line for a bare name. ui: the panel's mode now (run|edit|setup).
// exactOnly: a bare line jumps only on a whole page name, never on a prefix (REC is RECORD, not a page).
// Returns { ok: true, go } | { ok: true, back: true } | { ok: false, message } | null (not a page).
export function resolvePage(words, { ui = null, exactOnly = false } = {}) {
  const w = words.map(x => String(x).toUpperCase());
  if (exactOnly && w.length === 1 && NOT_BARE.has(w[0])) return null;
  if (!w.length || (w.length === 1 && w[0] === 'BACK')) return exactOnly ? null : { ok: true, back: true };
  if (w.length === 1 && /^\d+$/.test(w[0])) {
    if (exactOnly) return null;
    const n = Number(w[0]);
    const page = PAGES.find(p => p.num === n);
    if (page) return { ok: true, go: toGo(page) };
    const group = GROUPS.find(g => g.num === n);
    if (group) return { ok: true, go: groupGo(group) };
    return { ok: false, message: `NO PAGE ${n}` };
  }
  // Names: every word must start the next level of the path, in order: [SETTINGS|RUN|EDIT] [SHOW|SYSTEM|USER] [TAB].
  const starts = (word, name) => (exactOnly ? name === word : name.startsWith(word));
  const cands = [];
  for (const p of PAGES) {
    const hit = [p.label, ...(ALIAS[p.id] || [])].find(name => matches(w, [p.mode ? MODE_WORD[p.mode] : null, p.scope, name], starts));
    if (hit) cands.push({ go: toGo(p), exact: w[w.length - 1] === hit });
  }
  // A group by name (SYSTEM, EDIT, SETTINGS SHOW) when no page matched.
  const groupHits = [];
  for (const g of GROUPS) {
    const levels = [g.mode ? MODE_WORD[g.mode] : null, g.scope];
    if (g.scope === null) { if (w.length === 1 && starts(w[0], g.name)) groupHits.push(groupGo(g)); }
    else if (matches(w, levels, starts)) groupHits.push(groupGo(g));
  }
  if (w.length === 1 && w[0] === 'SETTINGS') return { ok: true, go: { id: null, mode: 'setup', scope: null, num: null, text: 'SETTINGS' } };
  if (!cands.length && !groupHits.length) return exactOnly ? null : { ok: false, message: `NO PAGE ${w.join(' ')}` };
  let pick = cands;
  const exact = pick.filter(c => c.exact);
  if (exact.length) pick = exact;
  // SHOW and SYSTEM name a group; a longer page name that merely starts with them (SHOW FILE) loses to the group.
  else if (groupHits.length === 1 && groupHits[0].text === w[w.length - 1]) return { ok: true, go: groupHits[0] };
  if (pick.length > 1 && ui) { const here = pick.filter(c => c.go.mode === ui); if (here.length === 1) pick = here; }
  if (pick.length === 1) return { ok: true, go: pick[0].go };
  if (!pick.length) return groupHits.length === 1 ? { ok: true, go: groupHits[0] } : { ok: false, message: `NO PAGE ${w.join(' ')}` };
  const list = pick.map(c => `${c.go.num ?? c.go.id.toUpperCase()} ${c.go.text}`).join(' / ');
  return { ok: false, message: `WHICH ONE: ${list}`, ambiguous: pick.map(c => c.go) };
}

// w matches a run of levels in order (a level may be skipped; the last word must land on the last level).
function matches(w, levels, starts) {
  let li = 0;
  for (let i = 0; i < w.length; i++) {
    while (li < levels.length && (levels[li] == null || !starts(w[i], levels[li]))) li++;
    if (li >= levels.length) return false;
    if (i === w.length - 1 && li !== levels.length - 1) return false;
    li++;
  }
  return true;
}

// The words that open the page command; the parser checks the first word of a line against these.
// Page names that are also command words (TALENT position person, FX n): they jump only with TAB or PAGE.
const NOT_BARE = new Set(['TALENT', 'FX', 'LABS']);

export const PAGE_VERBS = new Set(['TAB', 'PAGE']);

// Every page a half-typed TAB / PAGE line could still mean, for the command bar's chips (arrow keys pick one).
// words: the words typed after TAB / PAGE. Returns [{ line: 'TAB 26', num, text }], the current mode's pages first.
export function pageChoices(words, { ui = null } = {}) {
  const w = words.map(x => String(x).toUpperCase());
  const items = [];
  const add = (num, text, key) => { if (num != null && !items.some(i => i.num === num)) items.push({ line: `TAB ${num}`, num, text, key }); };
  if (!w.length) { for (const g of GROUPS) add(g.num, g.name); return items; }
  if (w.length === 1 && /^\d+$/.test(w[0])) {
    for (const g of GROUPS) if (String(g.num).startsWith(w[0])) add(g.num, g.name);
    for (const p of PAGES) if (p.num != null && String(p.num).startsWith(w[0])) add(p.num, pageText(p));
    return items;
  }
  const starts = (word, name) => name.startsWith(word);
  for (const p of PAGES) {
    const hit = [p.label, ...(ALIAS[p.id] || [])].find(name => matches(w, [p.mode ? MODE_WORD[p.mode] : null, p.scope, name], starts));
    if (hit) add(p.num, pageText(p), p.mode === ui ? 0 : 1);
  }
  for (const g of GROUPS) {
    if (g.scope !== null && matches(w, [MODE_WORD[g.mode], g.scope], starts)) add(g.num, g.name, 1);
    else if (g.scope === null && w.length === 1 && g.name.startsWith(w[0])) add(g.num, g.name, 1);
  }
  return items.sort((a, b) => a.key - b.key || a.num - b.num);
}
