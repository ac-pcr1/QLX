// QLX look engine: show files and runtime state on disk.
import fs from 'node:fs';
import path from 'node:path';
import { loadShow } from './show.js';

// Read, migrate and check a show file. Throws with every error listed when the file cannot be run.
export function loadShowFile(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw new Error(`${file}: ${e.message}`); }
  const r = loadShow(raw);
  if (r.errors.length) {
    const e = new Error(`${file}: ${r.errors.length} error${r.errors.length > 1 ? 's' : ''}\n  ${r.errors.join('\n  ')}`);
    e.errors = r.errors; e.warnings = r.warnings;
    throw e;
  }
  return r;
}

// Write JSON so a crash mid-write never leaves half a file: temp file, then rename.
export function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// Save a show (the migrated document, not the compiled form), after checking it still loads.
export function saveShowFile(file, doc) {
  const r = loadShow(doc);
  if (r.errors.length) throw new Error(`Not saved, show has errors:\n  ${r.errors.join('\n  ')}`);
  writeJsonAtomic(file, r.doc);
  return r;
}

export function readJson(file, dflt = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return dflt; }
}
