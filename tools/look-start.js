#!/usr/bin/env node
// Cross-platform Look launcher: set QLX_PROFILE_BIN / QLX_PATCH_BIN when unset, then start the server.
// Prefers %USERPROFILE%\QLX\bin (or $HOME/QLX/bin), then native/target/release from a local cargo build.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXE = process.platform === 'win32' ? '.exe' : '';

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (candidate && isFile(candidate)) return candidate;
  }
  return null;
}

/** Resolve a native CLI and export it via envKey when the env var is unset or empty. */
function ensureBinEnv(envKey, name) {
  const current = process.env[envKey];
  if (typeof current === 'string' && current.trim() && isFile(path.resolve(current.trim()))) return;
  const found = firstExisting([
    path.join(os.homedir(), 'QLX', 'bin', `${name}${EXE}`),
    path.join(ROOT, 'native', 'target', 'release', `${name}${EXE}`),
    // Unix-style name without suffix (covers WSL/copied bins on Windows PATH dirs).
    path.join(os.homedir(), 'QLX', 'bin', name),
    path.join(ROOT, 'native', 'target', 'release', name),
  ]);
  if (found) process.env[envKey] = found;
}

ensureBinEnv('QLX_PROFILE_BIN', 'qlx-profile');
ensureBinEnv('QLX_PATCH_BIN', 'qlx-patch');

const server = path.join(ROOT, 'src', 'look', 'server.js');
const child = spawn(process.execPath, [server, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: process.env,
  windowsHide: true,
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
