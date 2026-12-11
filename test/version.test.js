// One version for the project, release tags and the read-only update check (src/version.js, docs/RELEASES.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { VERSION, compareVersions, latestTag, checkForUpdate, buildInfo } from '../src/version.js';

test('one version: package.json, rust/Cargo.toml and Cargo.lock agree', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
  assert.match(fs.readFileSync('rust/Cargo.toml', 'utf8'), new RegExp(`^version = "${VERSION}"`, 'm'));
  assert.match(fs.readFileSync('rust/Cargo.lock', 'utf8'), new RegExp(`name = "studio-lx"\\r?\\nversion = "${VERSION}"`));
  assert.match(fs.readFileSync('rust/src/server.rs', 'utf8'), /VERSION: &str = env!\("CARGO_PKG_VERSION"\)/);
  assert.match(fs.readFileSync('desktop/src-tauri/Cargo.toml', 'utf8'), new RegExp(`^version = "${VERSION}"`, 'm'), 'Tauri shell matches engine');
  assert.match(fs.readFileSync('desktop/src-tauri/tauri.conf.json', 'utf8'), new RegExp(`"version": "${VERSION}"`), 'tauri.conf matches engine');
  assert.match(fs.readFileSync('CHANGELOG.md', 'utf8'), new RegExp(`## ${VERSION.replace(/\./g, '\\.')} `), 'CHANGELOG has this version');
});

test('version order and the newest release tag', () => {
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(compareVersions('v0.4.0', '0.4.0'), 0);
  assert.equal(compareVersions('0.4.0', '1.0.0'), -1);
  assert.equal(compareVersions('junk', '0.0.1'), -1);
  assert.equal(latestTag('a\trefs/tags/v0.3.0\nb\trefs/tags/v0.10.1\nc\trefs/tags/v0.9.0\nd\trefs/tags/vnext'), 'v0.10.1');
  assert.equal(latestTag(''), null);
});

const hasGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
test('update check reads release tags from the remote and installs nothing', { skip: !hasGit || !buildInfo().git }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-rel-'));
  const g = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
  g('init', '-q'); fs.writeFileSync(path.join(dir, 'f'), 'x'); g('add', 'f'); g('commit', '-qm', 'x');
  g('tag', 'v0.1.0'); g('tag', 'v99.0.0'); g('tag', 'not-a-release');
  const before = execFileSync('git', ['rev-parse', 'HEAD']).toString();
  const r = await checkForUpdate({ remote: dir });
  assert.equal(r.ok, true);
  assert.equal(r.latest, 'v99.0.0');
  assert.equal(r.newer, true);
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD']).toString(), before, 'nothing pulled');
  const bad = await checkForUpdate({ remote: path.join(dir, 'missing') });
  assert.equal(bad.ok, false);
  assert.match(bad.message, /^CHECK FAILED/);
});
