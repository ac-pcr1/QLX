// Read-only bridge from the Look server to the native qlx-profile CLI (fixture-mode inspection).
// Spawns the binary; never writes a show, never touches sACN, never applies Patch.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LOOK_ROOT = path.resolve(HERE, '../..');

const DEFAULT_BIN = '/usr/local/bin/qlx-profile';
const TIMEOUT_MS = 5000;
const MAX_BUFFER = 2 * 1024 * 1024;

/** Prefer an explicit path, then QLX_PROFILE_BIN, then the Docker path, then PATH. */
export function resolveQlxProfileBin({ bin, env = process.env, pathEnv = env.PATH } = {}) {
  const candidates = [bin, env.QLX_PROFILE_BIN, DEFAULT_BIN].filter(v => typeof v === 'string' && v.trim());
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    try { if (fs.statSync(resolved).isFile()) return resolved; } catch { /* keep looking */ }
  }
  const names = process.platform === 'win32' ? ['qlx-profile.exe', 'qlx-profile'] : ['qlx-profile'];
  for (const dir of String(pathEnv || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const found = path.join(dir, name);
      try { if (fs.statSync(found).isFile()) return found; } catch { /* keep looking */ }
    }
  }
  return null;
}

export function profileCatalog(doc) {
  const profiles = doc?.profiles && typeof doc.profiles === 'object' ? doc.profiles : {};
  return Object.entries(profiles)
    .filter(([id]) => id && !String(id).startsWith('_'))
    .map(([id, profile]) => ({
      id,
      name: profile?.name || id,
      modes: Object.keys(profile?.modes && typeof profile.modes === 'object' ? profile.modes : {})
        .filter(mode => mode && !String(mode).startsWith('_'))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    }))
    .filter(p => p.modes.length)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/**
 * Run qlx-profile against a show file and selected mode. Read-only.
 * Exit 0 = clean report, 1 = report with issues, 2 = usage/input error.
 */
export async function inspectShowMode({ showPath, profileId, modeId, bin, timeout = TIMEOUT_MS } = {}) {
  const resolved = resolveQlxProfileBin({ bin });
  if (!resolved) {
    return { ok: false, available: false, message: 'QLX-PROFILE NOT INSTALLED', bin: null };
  }
  if (typeof showPath !== 'string' || !showPath) {
    return { ok: false, available: true, bin: resolved, message: 'NO SHOW FILE' };
  }
  const profile = String(profileId || '').trim();
  const mode = String(modeId || '').trim();
  if (!profile || !mode) {
    return { ok: false, available: true, bin: resolved, message: 'PROFILE AND MODE REQUIRED' };
  }
  try {
    const { stdout, stderr } = await execFileAsync(resolved, [showPath, profile, mode], {
      timeout,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
    });
    return parseReport({ stdout, stderr, exitCode: 0, bin: resolved, profile, mode, showPath });
  } catch (error) {
    const exitCode = Number.isInteger(error?.code) ? error.code : null;
    if (exitCode === 1) {
      return parseReport({
        stdout: error.stdout, stderr: error.stderr, exitCode: 1, bin: resolved, profile, mode, showPath,
      });
    }
    const detail = String(error?.stderr || error?.message || 'qlx-profile failed').trim().split('\n').pop();
    return {
      ok: false,
      available: true,
      bin: resolved,
      profile,
      mode,
      showPath,
      exitCode,
      message: (detail || 'QLX-PROFILE FAILED').slice(0, 240),
      stderr: error?.stderr ? String(error.stderr).trim().slice(0, 2000) : undefined,
    };
  }
}

function parseReport({ stdout, stderr, exitCode, bin, profile, mode, showPath }) {
  const text = String(stdout || '').trim();
  let report;
  try { report = JSON.parse(text); }
  catch {
    return {
      ok: false, available: true, bin, profile, mode, showPath, exitCode,
      message: 'QLX-PROFILE RETURNED INVALID JSON',
      stderr: stderr ? String(stderr).trim().slice(0, 2000) : undefined,
    };
  }
  return {
    ok: true,
    available: true,
    bin,
    profile,
    mode,
    showPath,
    exitCode,
    report,
    issues: Array.isArray(report?.issues) ? report.issues.length : 0,
    ...(stderr ? { stderr: String(stderr).trim().slice(0, 2000) } : {}),
  };
}
