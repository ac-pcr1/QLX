#!/usr/bin/env node
// Build the QLX single-file look server for the computer this runs on (Windows, Mac or Linux; x64 or arm64):
//   node tools/sea/build.mjs            -> dist/qlx-<version>-<os>-<arch>[.exe]
//   node tools/sea/build.mjs --no-viewer -> dist/qlx-<version>-<os>-<arch>-core[.exe], without the studio viewer
// Uses Node's single executable applications (Node 22): a copy of this node binary with tools/sea/entry.cjs and the
// app's files injected. The files are the ones git tracks under src, public, examples, config and stations, plus
// package.json (so nothing untracked, such as a station's live show, gets in). Needs git, and postject: set POSTJECT
// to its path, or it is fetched with npx (postject@1.0.0-alpha.6). On a Mac the result is ad-hoc signed (unsigned
// arm64 binaries don't run); on Windows it is not signed, so SmartScreen asks once.
// The release workflow (.github/workflows/release.yml) runs this on each platform and attaches the results to the tag.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT, shell: process.platform === 'win32' && !/\.exe$/i.test(cmd), ...opts });
const git = args => execFileSync('git', args, { cwd: ROOT }).toString().trim();

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const osName = { win32: 'windows', darwin: 'mac', linux: 'linux' }[process.platform] || process.platform;
const exe = process.platform === 'win32' ? '.exe' : '';
const out = path.join(ROOT, 'dist');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-sea-'));
fs.mkdirSync(out, { recursive: true });
const noViewer = process.argv.includes('--no-viewer');   // the studio viewer is an add-on: public/viewer and its room builder (tools/room)
const target = path.join(out, `qlx-${pkg.version}-${osName}-${process.arch}${noViewer ? '-core' : ''}${exe}`);

// 1. The app's files, as one asset.
const DIRS = ['src', 'public', 'examples', 'config', 'stations', 'tools/room', 'package.json'];
const tracked = git(['ls-files', '-z', '--', ...DIRS]).split('\0').filter(Boolean).filter(rel => !(noViewer && (rel.startsWith('public/viewer/') || rel.startsWith('tools/room/'))));
const files = {};
let bytes = 0;
for (const rel of tracked) {
  const abs = path.join(ROOT, rel);
  if (!fs.statSync(abs, { throwIfNoEntry: false })?.isFile()) continue;
  const buf = fs.readFileSync(abs); bytes += buf.length;
  files[rel.split(path.sep).join('/')] = buf.toString('base64');
}
if (!files['src/look/server.js']) throw new Error('src/look/server.js is not tracked by git');
fs.writeFileSync(path.join(work, 'app.json'), JSON.stringify(files));
const build = { version: pkg.version, commit: git(['rev-parse', '--short', 'HEAD']), date: new Date().toISOString() };
fs.writeFileSync(path.join(work, 'build.json'), JSON.stringify(build));
console.log(`${Object.keys(files).length} files, ${(bytes / 1e6).toFixed(1)} MB, ${build.version} ${build.commit}`);

// 2. The preparation blob.
const blob = path.join(work, 'qlx.blob');
fs.writeFileSync(path.join(work, 'sea.json'), JSON.stringify({
  main: path.join(ROOT, 'tools', 'sea', 'entry.cjs'), output: blob, disableExperimentalSEAWarning: true, useCodeCache: false,
  assets: { 'app.json': path.join(work, 'app.json'), 'build.json': path.join(work, 'build.json') },
}));
run(process.execPath, ['--experimental-sea-config', path.join(work, 'sea.json')]);

// 3. A copy of node with the blob injected.
fs.copyFileSync(process.execPath, target);
fs.chmodSync(target, 0o755);
if (process.platform === 'darwin') run('codesign', ['--remove-signature', target]);
const postject = process.env.POSTJECT ? [process.env.POSTJECT] : ['npx', '--yes', 'postject@1.0.0-alpha.6'];
run(postject[0], [...postject.slice(1), target, 'NODE_SEA_BLOB', blob, '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ...(process.platform === 'darwin' ? ['--macho-segment-name', 'NODE_SEA'] : [])]);
if (process.platform === 'darwin') run('codesign', ['--sign', '-', target]);
fs.rmSync(work, { recursive: true, force: true });
console.log(`built ${path.relative(ROOT, target)} (${(fs.statSync(target).size / 1e6).toFixed(0)} MB)`);
