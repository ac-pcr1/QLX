// Demo shows: the show files in examples/, offered by OPEN DEMO… (SETUP > SHOW), on a first start with no show, and
// by --show=demo:<name>. Opening one always works on a copy; the file in examples/ is never written.
//
// The list is read at run time: examples/demos.json if present ([{ file, name?, description? }], in that order),
// otherwise every examples/*.qlx.json, named from the show's name and described from its _about line.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../version.js';
import { writeJsonAtomic } from './showfile.js';
import { attachStarterBusRecipes, starterBusRecipes } from './bus-starters.js';
export { attachStarterBusRecipes, starterBusRecipes } from './bus-starters.js';

export const EXAMPLES = path.join(ROOT, 'examples');

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const idOf = file => path.basename(file).replace(/(\.qlx)?\.json$/i, '');
const count = o => (o && typeof o === 'object' ? Object.keys(o).filter(k => !k.startsWith('_')).length : 0);

// "Demo show: film set. Made-up rig, one space, ... dimmer. Profiles ..." -> "Made-up rig, one space, ... dimmer."
export function describe(doc) {
  const about = String(doc?._about || doc?.description || '').replace(/^\s*demo show:[^.]*\.\s*/i, '');
  const m = about.match(/^.*?\.(?=\s|$)/);
  return (m ? m[0] : about).trim();
}

export function listDemos(dir = EXAMPLES) {
  let files;
  const manifest = readJson(path.join(dir, 'demos.json'));
  const entries = Array.isArray(manifest) ? manifest : Array.isArray(manifest?.demos) ? manifest.demos : null;
  if (entries) files = entries.filter(e => e && typeof e.file === 'string').map(e => ({ ...e, file: path.join(dir, path.basename(e.file)) }));
  else {
    try { files = fs.readdirSync(dir).filter(f => /\.qlx\.json$/i.test(f)).sort().map(f => ({ file: path.join(dir, f) })); }
    catch { files = []; }
  }
  const out = [];
  for (const e of files) {
    const doc = readJson(e.file);
    if (!doc || typeof doc !== 'object') continue;
    const spaceList = Object.entries(doc.spaces || {}).filter(([id]) => !id.startsWith('_')).map(([id, s]) => {
      const unis = Array.isArray(s.universes) ? s.universes.map(Number) : Object.keys(s.universes || {}).map(Number);
      return { id, name: s.name || id, universes: unis.filter(n => Number.isInteger(n)).sort((a, b) => a - b) };
    });
    const presetList = Object.entries(doc.presets || {}).filter(([id]) => !id.startsWith('_')).slice(0, 16).map(([id, p]) => ({
      id, name: p.name || id, palette: p.palette || 'all', number: p.number ?? null,
    }));
    const manifestId = e.id != null && String(e.id).trim() ? String(e.id).trim() : null;
    out.push({
      id: (manifestId || idOf(e.file)).replace(/(\.qlx)?\.json$/i, ''),
      file: e.file,
      name: String(e.name || doc.name || idOf(e.file)).replace(/^demo:\s*/i, ''),
      description: String(e.description || describe(doc)),
      showKind: String(e.showKind || doc.showKind || ''),
      spaces: count(doc.spaces), fixtures: count(doc.fixtures), looks: count(doc.looks),
      presets: count(doc.presets),
      spaceList, presetList,
    });
  }
  return out;
}

export const findDemo = (id, dir = EXAMPLES) => listDemos(dir).find(d => d.id === String(id || '').toLowerCase().replace(/(\.qlx)?\.json$/i, '')) || null;

// A fresh copy of the demo's show, to load in place of the current one.
export function readDemo(id, dir = EXAMPLES) {
  const d = findDemo(id, dir);
  const doc = d && readJson(d.file);
  return doc ? { demo: d, doc } : null;
}

// What a show without fixtures and looks is: nothing in it to lose.
export const isEmptyShow = doc => !count(doc?.fixtures) && !count(doc?.looks);

// Show kinds offered on SETUP > SHOW and the show wizard (ids match demos where possible).
export const SHOW_KINDS = [
  { id: 'tv-studio', label: 'TV studio', blurb: 'Broadcast studio: dayparts, hits, talent looks.', demoId: 'studio',
    spaces: [{ name: 'Studio 1', from: 1, to: 3 }, { name: 'Flash 1', from: 8, to: 8 }] },
  { id: 'film', label: 'Film set', blurb: 'One stage, day / golden hour / night looks and FX.', demoId: 'film',
    spaces: [{ name: 'Stage', from: 1, to: 1 }] },
  { id: 'remote', label: 'Small remote', blurb: 'Kit show: panels, fresnels, tubes on one universe.', demoId: 'remote',
    spaces: [{ name: 'Remote', from: 1, to: 1 }] },
  { id: 'corporate', label: 'Corporate install', blurb: 'Lobby / boardroom: downlights, table, brand wall.', demoId: 'corporate',
    spaces: [{ name: 'Floor', from: 1, to: 1 }] },
  { id: 'other', label: 'Other', blurb: 'Blank shape: name the format yourself in ABOUT.', demoId: null,
    spaces: [{ name: 'Space 1', from: 1, to: 1 }] },
];

export const spaceIdFromName = name => String(name || 'space').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'space';

// Build universes { "1": { priority }, ... } for a contiguous range (inclusive). One universe → one space.
export function universesFromRange(from, to, priority = 100) {
  const a = Number(from), b = Number(to);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < 1 || a > 63999 || b > 63999 || b < a) return null;
  if (b - a > 64) return null; // wizard cap: a space shouldn't silently take dozens of universes
  const unis = {};
  for (let u = a; u <= b; u++) unis[u] = { priority };
  return unis;
}

// Validate wizard space rows: each needs a name and a universe range; no overlapping universes.
export function wizardSpacesProblem(rows) {
  if (!Array.isArray(rows) || !rows.length) return 'NAME AT LEAST ONE SPACE AND ITS UNIVERSES';
  const owner = new Map();
  for (const row of rows) {
    const name = String(row?.name || '').trim();
    if (!name) return 'EVERY SPACE NEEDS A NAME';
    const unis = universesFromRange(row.from, row.to);
    if (!unis) return `BAD UNIVERSE RANGE FOR ${name.toUpperCase()} (USE 1..63999, TO ≥ FROM, ≤ 64 UNIVERSES)`;
    for (const u of Object.keys(unis)) {
      if (owner.has(u)) return `UNIVERSE ${u} IS ON BOTH ${owner.get(u)} AND ${name.toUpperCase()}`;
      owner.set(u, name.toUpperCase());
    }
  }
  return null;
}

// A new empty show with one space of that name on universe 1. firstStart: the placeholder QLX starts on when it was
// given no show (a show needs a space); the web UI offers the demos or a named empty show in its place.
// spaces: optional [{ name, from, to }] for the show wizard's universe allocation.
export function emptyShow({ showName = 'New show', spaceName = '', firstStart = false, showKind = '', location = null, spaces = null } = {}) {
  const doc = { qlx: 1, name: String(showName || 'New show').trim() || 'New show', output: { rateHz: 40, sourceName: 'QLX', priority: 100 },
    spaces: {}, profiles: {}, fixtures: {}, groups: {}, presets: {}, looks: {}, overlays: {}, fx: {}, triggers: { gpi: {}, rosstalk: {}, closures: {} } };
  const kind = String(showKind || '').trim();
  if (kind) doc.showKind = kind;
  if (location != null && location !== '') doc.location = typeof location === 'string' ? location : { ...location };
  if (firstStart) { doc._firstStart = true; doc._about = 'Made on first start. Open a demo, or start a new show, from SETUP > SHOW.'; }
  if (Array.isArray(spaces) && spaces.length) {
    for (const row of spaces) {
      const name = String(row.name || '').trim();
      const unis = universesFromRange(row.from, row.to);
      if (!name || !unis) continue;
      const id = spaceIdFromName(name);
      let sid = id, n = 2;
      while (doc.spaces[sid]) sid = `${id}-${n++}`;
      doc.spaces[sid] = { name, universes: unis };
    }
  } else {
    const name = String(spaceName || '').trim() || (firstStart ? 'Space 1' : '');
    if (name) doc.spaces[spaceIdFromName(name)] = { name, universes: { 1: { priority: 100 } } };
  }
  return doc;
}

// Show wizard: build a show document from guided choices (demo template or empty skeleton + universe rows).
export function wizardShow({ name, showKind = '', location = null, fromDemo = null, spaces = null, dir = EXAMPLES } = {}) {
  const showName = String(name || '').trim() || 'New show';
  const kind = String(showKind || '').trim();
  const loc = location && typeof location === 'object'
    ? Object.fromEntries(['venue', 'site', 'note'].filter(k => location[k]).map(k => [k, String(location[k]).trim().slice(0, k === 'note' ? 200 : 80)]))
    : (typeof location === 'string' && location.trim() ? location.trim().slice(0, 120) : null);
  if (fromDemo) {
    const r = readDemo(fromDemo, dir);
    if (!r) return { ok: false, message: 'NO SUCH DEMO' };
    const doc = structuredClone(r.doc);
    delete doc._firstStart;
    doc.name = showName;
    if (kind) doc.showKind = kind;
    else if (!doc.showKind && r.demo.showKind) doc.showKind = r.demo.showKind;
    if (loc && Object.keys(loc).length) doc.location = loc;
    doc._about = doc._about || `Opened from demo ${r.demo.name} via the show wizard.`;
    return { ok: true, doc, fromDemo: r.demo };
  }
  const problem = wizardSpacesProblem(spaces);
  if (problem) return { ok: false, message: problem };
  const doc = emptyShow({ showName, showKind: kind, location: loc && Object.keys(loc).length ? loc : null, spaces });
  doc._about = `Made with the show wizard${kind ? ` (${kind})` : ''}. Patch fixtures, then record presets and looks.`;
  attachStarterBusRecipes(doc);
  return { ok: true, doc, fromDemo: null };
}

// --show=demo:<name>: copy the demo to <into>/demo-<name>.qlx.json and run that. A copy left from an earlier start
// goes to its HISTORY first, so changes made to it are not lost.
export function prepareDemoShow(id, { into, dir = EXAMPLES, log = () => {} } = {}) {
  const r = readDemo(id, dir);
  if (!r) {
    const names = listDemos(dir).map(d => d.id).join(', ') || 'none found';
    throw new Error(`No demo "${id}". Demos: ${names}`);
  }
  fs.mkdirSync(into, { recursive: true });
  const file = path.join(into, `demo-${r.demo.id}.qlx.json`);
  if (fs.existsSync(file)) {
    const hist = file.replace(/(\.qlx)?\.json$/i, '') + '.history';
    fs.mkdirSync(hist, { recursive: true });
    fs.copyFileSync(file, path.join(hist, `${new Date().toISOString().replace(/[:.]/g, '-')}__before-fresh-demo.qlx.json`));
  }
  writeJsonAtomic(file, r.doc);
  log(`Demo ${r.demo.name}: a fresh copy at ${file}`);
  return file;
}
