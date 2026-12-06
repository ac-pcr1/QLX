// Demo shows: the show files in examples/, offered by OPEN DEMO… (SETUP > SHOW), on a first start with no show, and
// by --show=demo:<name>. Opening one always works on a copy; the file in examples/ is never written.
//
// The list is read at run time: examples/demos.json if present ([{ file, name?, description? }], in that order),
// otherwise every examples/*.qlx.json, named from the show's name and described from its _about line.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../version.js';
import { writeJsonAtomic } from './showfile.js';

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
    out.push({
      id: idOf(e.file), file: e.file,
      name: String(e.name || doc.name || idOf(e.file)).replace(/^demo:\s*/i, ''),
      description: String(e.description || describe(doc)),
      spaces: count(doc.spaces), fixtures: count(doc.fixtures), looks: count(doc.looks),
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

// A new empty show with one space of that name on universe 1. firstStart: the placeholder QLX starts on when it was
// given no show (a show needs a space); the web UI offers the demos or a named empty show in its place.
export function emptyShow({ showName = 'New show', spaceName = '', firstStart = false } = {}) {
  const doc = { qlx: 1, name: String(showName || 'New show').trim() || 'New show', output: { rateHz: 40, sourceName: 'QLX', priority: 100 },
    spaces: {}, profiles: {}, fixtures: {}, groups: {}, presets: {}, looks: {}, overlays: {}, fx: {}, triggers: { gpi: {}, rosstalk: {}, closures: {} } };
  if (firstStart) { doc._firstStart = true; doc._about = 'Made on first start. Open a demo, or start a new show, from SETUP > SHOW.'; }
  const name = String(spaceName || '').trim() || (firstStart ? 'Space 1' : '');
  if (name) {
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'space';
    doc.spaces[id] = { name, universes: { 1: { priority: 100 } } };
  }
  return doc;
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
