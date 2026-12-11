// Set the QLX version everywhere it lives and add a CHANGELOG heading: node tools/release.js 0.5.0
// Tagging stays manual, after the release PR merges (docs/RELEASES.md).
import fs from 'node:fs';
const v = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(v || '')) { console.error('usage: node tools/release.js X.Y.Z'); process.exit(2); }
const edit = (f, re, to) => {
  let s = fs.readFileSync(f, 'utf8');
  if (!re.test(s)) throw new Error(`${f}: version not found`);
  s = s.replace(re, to);
  // Keep lockfiles LF so CI (Linux) and the version test match.
  if (f.endsWith('Cargo.lock')) s = s.replace(/\r\n/g, '\n');
  fs.writeFileSync(f, s);
};
edit('package.json', /("version":\s*")[^"]+(")/, `$1${v}$2`);
edit('desktop/package.json', /("version":\s*")[^"]+(")/, `$1${v}$2`);
edit('desktop/src-tauri/Cargo.toml', /^(version = ")[^"]+(")/m, `$1${v}$2`);
edit('desktop/src-tauri/tauri.conf.json', /("version":\s*")[^"]+(")/, `$1${v}$2`);
edit('desktop/src-tauri/Cargo.lock', /(name = "qlx-desktop"\r?\nversion = ")[^"]+(")/, `$1${v}$2`);
edit('rust/Cargo.toml', /^(version = ")[^"]+(")/m, `$1${v}$2`);
edit('rust/Cargo.lock', /(name = "studio-lx"\r?\nversion = ")[^"]+(")/, `$1${v}$2`);
const log = fs.readFileSync('CHANGELOG.md', 'utf8');
if (!log.includes(`## ${v} `)) fs.writeFileSync('CHANGELOG.md', log.replace(/\n## /, `\n## ${v} (${new Date().toISOString().slice(0, 10)})\n- \n\n## `));
console.log(`version ${v}: package.json, desktop/, rust/Cargo.toml, rust/Cargo.lock, CHANGELOG.md. Fill in the notes, commit, PR into dev, then tag v${v} after merge.`);
