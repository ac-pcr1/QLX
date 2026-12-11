// Bridge from the Look server to the native qlx-patch CLI (review → confirm → apply).
// Spawns the binary; never drives sACN. Apply mutates the show file only after an explicit confirm.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LOOK_ROOT = path.resolve(HERE, '../..');

const DEFAULT_BIN = '/usr/local/bin/qlx-patch';
const TIMEOUT_MS = 15000;
const MAX_BUFFER = 8 * 1024 * 1024;

/** Prefer an explicit path, then QLX_PATCH_BIN, then the Docker path, then PATH. */
export function resolveQlxPatchBin({ bin, env = process.env, pathEnv = env.PATH } = {}) {
  const candidates = [bin, env.QLX_PATCH_BIN, DEFAULT_BIN].filter(v => typeof v === 'string' && v.trim());
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    try { if (fs.statSync(resolved).isFile()) return resolved; } catch { /* keep looking */ }
  }
  const names = process.platform === 'win32' ? ['qlx-patch.exe', 'qlx-patch'] : ['qlx-patch'];
  for (const dir of String(pathEnv || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const found = path.join(dir, name);
      try { if (fs.statSync(found).isFile()) return found; } catch { /* keep looking */ }
    }
  }
  return null;
}

function parseJsonStdout(stdout, label) {
  const text = String(stdout || '').trim();
  try { return { ok: true, value: JSON.parse(text) }; }
  catch {
    return { ok: false, message: `${label} RETURNED INVALID JSON`, raw: text.slice(0, 500) };
  }
}

function cliFailure(error, bin, label) {
  const exitCode = Number.isInteger(error?.code) ? error.code : null;
  const detail = String(error?.stderr || error?.message || `${label} failed`).trim().split('\n').pop();
  return {
    ok: false,
    available: true,
    bin,
    exitCode,
    message: (detail || `${label} FAILED`).slice(0, 240),
    stderr: error?.stderr ? String(error.stderr).trim().slice(0, 2000) : undefined,
  };
}

/**
 * Run `qlx-patch review` against a show file and a PatchRequest object.
 * Writes a temporary request.json beside the OS temp dir; never shells out.
 */
export async function reviewPatch({ showPath, request, session = 'setup', bin, timeout = TIMEOUT_MS } = {}) {
  const resolved = resolveQlxPatchBin({ bin });
  if (!resolved) {
    return { ok: false, available: false, message: 'QLX-PATCH NOT INSTALLED', bin: null };
  }
  if (typeof showPath !== 'string' || !showPath) {
    return { ok: false, available: true, bin: resolved, message: 'NO SHOW FILE' };
  }
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return { ok: false, available: true, bin: resolved, message: 'REQUEST REQUIRED' };
  }
  if (!String(request.profile || '').trim() || !String(request.mode || '').trim()) {
    return { ok: false, available: true, bin: resolved, message: 'PROFILE AND MODE REQUIRED' };
  }
  if (request.draft_mode == null || typeof request.draft_mode !== 'object') {
    return { ok: false, available: true, bin: resolved, message: 'DRAFT_MODE REQUIRED' };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-patch-'));
  const requestPath = path.join(tmpDir, 'request.json');
  try {
    fs.writeFileSync(requestPath, `${JSON.stringify(request)}\n`);
    const args = ['review', showPath, requestPath, `--session=${session || 'setup'}`];
    try {
      const { stdout, stderr } = await execFileAsync(resolved, args, {
        timeout, maxBuffer: MAX_BUFFER, windowsHide: true,
      });
      return finishReview({ stdout, stderr, exitCode: 0, bin: resolved, showPath });
    } catch (error) {
      const exitCode = Number.isInteger(error?.code) ? error.code : null;
      if (exitCode === 1) {
        return finishReview({
          stdout: error.stdout, stderr: error.stderr, exitCode: 1, bin: resolved, showPath,
        });
      }
      return cliFailure(error, resolved, 'QLX-PATCH REVIEW');
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function finishReview({ stdout, stderr, exitCode, bin, showPath }) {
  const parsed = parseJsonStdout(stdout, 'QLX-PATCH REVIEW');
  if (!parsed.ok) {
    return {
      ok: false, available: true, bin, showPath, exitCode,
      message: parsed.message,
      stderr: stderr ? String(stderr).trim().slice(0, 2000) : undefined,
    };
  }
  const review = parsed.value;
  return {
    ok: !!review?.ok,
    available: true,
    bin,
    showPath,
    exitCode,
    review,
    token: review?.token || null,
    problems: Array.isArray(review?.problems) ? review.problems : [],
    affected: Array.isArray(review?.affected) ? review.affected : [],
    footprint: review?.footprint ?? null,
    attributes: Array.isArray(review?.attributes) ? review.attributes : [],
    unchanged_modes: Array.isArray(review?.unchanged_modes) ? review.unchanged_modes : [],
    changed: !!review?.changed,
    grid: review?.grid ?? null,
    expires_at_ms: review?.expires_at_ms ?? null,
    ...(stderr ? { stderr: String(stderr).trim().slice(0, 2000) } : {}),
  };
}

/**
 * Run `qlx-patch apply <token> --confirm`. Without confirm=true the CLI refuses.
 */
export async function applyPatch({
  showPath, token, confirm = false, session = 'setup', bin, timeout = TIMEOUT_MS,
} = {}) {
  const resolved = resolveQlxPatchBin({ bin });
  if (!resolved) {
    return { ok: false, available: false, message: 'QLX-PATCH NOT INSTALLED', bin: null };
  }
  if (typeof showPath !== 'string' || !showPath) {
    return { ok: false, available: true, bin: resolved, message: 'NO SHOW FILE' };
  }
  const tok = String(token || '').trim();
  if (!tok) {
    return { ok: false, available: true, bin: resolved, message: 'TOKEN REQUIRED' };
  }
  if (!confirm) {
    return {
      ok: false,
      available: true,
      bin: resolved,
      showPath,
      message: 'CONFIRMATION REQUIRED',
      problems: [{ code: 'confirmation-required', message: 'Apply needs an explicit confirm' }],
    };
  }

  const args = ['apply', showPath, tok, '--confirm', `--session=${session || 'setup'}`];
  try {
    const { stdout, stderr } = await execFileAsync(resolved, args, {
      timeout, maxBuffer: MAX_BUFFER, windowsHide: true,
    });
    return finishApply({ stdout, stderr, exitCode: 0, bin: resolved, showPath });
  } catch (error) {
    const exitCode = Number.isInteger(error?.code) ? error.code : null;
    if (exitCode === 1) {
      return finishApply({
        stdout: error.stdout, stderr: error.stderr, exitCode: 1, bin: resolved, showPath,
      });
    }
    return cliFailure(error, resolved, 'QLX-PATCH APPLY');
  }
}

function finishApply({ stdout, stderr, exitCode, bin, showPath }) {
  const parsed = parseJsonStdout(stdout, 'QLX-PATCH APPLY');
  if (!parsed.ok) {
    return {
      ok: false, available: true, bin, showPath, exitCode,
      message: parsed.message,
      stderr: stderr ? String(stderr).trim().slice(0, 2000) : undefined,
    };
  }
  const summary = parsed.value;
  return {
    ok: !!summary?.ok,
    available: true,
    bin,
    showPath,
    exitCode,
    problems: Array.isArray(summary?.problems) ? summary.problems : [],
    fingerprint: summary?.fingerprint || null,
    ...(stderr ? { stderr: String(stderr).trim().slice(0, 2000) } : {}),
  };
}
