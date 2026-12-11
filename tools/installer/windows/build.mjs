#!/usr/bin/env node
// Build the Windows Setup.exe that wraps a QLX SEA binary (+ optional Tauri shell).
//   node tools/installer/windows/build.mjs
//   node tools/installer/windows/build.mjs --exe=dist/qlx-0.5.2-windows-x64.exe
//   node tools/installer/windows/build.mjs --shell=desktop/src-tauri/target/release/QLX.exe
// Needs Inno Setup 6 (ISCC). On CI, install with choco install innosetup -y.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const HERE = path.join(ROOT, 'tools', 'installer', 'windows');
const dist = path.join(ROOT, 'dist');

const arg = (name, fallback) => {
  const hit = process.argv.find(a => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  if (hit.includes('=')) return hit.slice(name.length + 3);
  const i = process.argv.indexOf(hit);
  return process.argv[i + 1] ?? fallback;
};

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = arg('version', pkg.version);
const exe = path.resolve(ROOT, arg('exe', path.join(dist, `qlx-${version}-windows-x64.exe`)));
if (!fs.existsSync(exe)) {
  console.error(`SEA binary not found: ${exe}\nBuild it first: node tools/sea/build.mjs`);
  process.exit(2);
}

const shellArg = arg('shell', '');
const shellCandidates = [
  shellArg && path.resolve(ROOT, shellArg),
  path.join(ROOT, 'desktop', 'src-tauri', 'target', 'release', 'QLX.exe'),
  path.join(ROOT, 'desktop', 'src-tauri', 'target', 'release', 'qlx-desktop.exe'),
].filter(Boolean);
const shell = shellCandidates.find(p => fs.existsSync(p)) || null;

const isccCandidates = [
  process.env.ISCC,
  path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Inno Setup 6', 'ISCC.exe'),
  path.join(process.env['ProgramFiles(x86)'] || '', 'Inno Setup 6', 'ISCC.exe'),
  path.join(process.env.ProgramFiles || '', 'Inno Setup 6', 'ISCC.exe'),
  'ISCC',
].filter(Boolean);

let iscc = null;
for (const c of isccCandidates) {
  try {
    if (c === 'ISCC') { execFileSync('where', ['ISCC'], { stdio: 'ignore' }); iscc = 'ISCC'; break; }
    if (fs.existsSync(c)) { iscc = c; break; }
  } catch { /* try next */ }
}
if (!iscc) {
  console.error('ISCC.exe not found. Install Inno Setup 6, or set ISCC to its path.');
  process.exit(2);
}

fs.mkdirSync(dist, { recursive: true });
const iss = path.join(HERE, 'qlx.iss');
const defines = [
  `/DQlxVersion=${version}`,
  `/DQlxSourceExe=${exe}`,
  `/DQlxOutDir=${dist}`,
  `/DQlxHasShell=${shell ? '1' : '0'}`,
  `/DQlxShellExe=${shell || 'UNUSED'}`,
];
console.log(`Inno: ${iscc}`);
console.log(`Engine: ${exe}`);
console.log(`Shell: ${shell || '(none — SEA-only Setup)'}`);
execFileSync(iscc, [...defines, iss], { stdio: 'inherit', cwd: HERE });
const out = path.join(dist, `QLX-${version}-windows-x64-tauri-setup.exe`);
if (!fs.existsSync(out)) {
  console.error(`Expected installer missing: ${out}`);
  process.exit(2);
}
console.log(`built ${path.relative(ROOT, out)} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB) on ${os.platform()}`);
