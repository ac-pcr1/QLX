// QLX version, build and update check (AC, Dec 6).
// One version for the whole project: package.json "version", also in rust/Cargo.toml (a test keeps them equal).
// Numbering before 1.0: 0.<milestone>.<patch> (0.4.0 = milestone 4, the web UI). 1.0.0 = first on-air use.
// A release is a git tag vX.Y.Z on dev; see docs/RELEASES.md.
// The update check only reads: it lists the release tags on the git remote this copy was cloned from and compares.
// It never downloads or installs anything.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

// No prompts: a check on an always-on box must fail quietly rather than wait for a password.
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '' };
const gitSync = args => { try { return execFileSync('git', args, { cwd: ROOT, env: GIT_ENV, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return null; } };
const git = (args, timeout = 15000) => new Promise(ok => execFile('git', args, { cwd: ROOT, env: GIT_ENV, timeout }, (e, out, err) =>
  ok(e ? { error: (String(err || e.message).trim().split('\n').pop() || 'git failed').slice(0, 160) } : { out: String(out).trim() })));

// Which code is running: from git when this is a checkout, else from QLX_COMMIT / QLX_BUILD_DATE (Docker build args).
export function buildInfo() {
  const isGit = gitSync(['rev-parse', '--is-inside-work-tree']) === 'true';
  if (!isGit) return { version: VERSION, git: false, commit: process.env.QLX_COMMIT || null, date: process.env.QLX_BUILD_DATE || null, branch: null, tag: null, dirty: false, singleFile: !!process.env.QLX_SINGLE_FILE };
  return {
    version: VERSION, git: true,
    commit: gitSync(['rev-parse', '--short', 'HEAD']),
    date: gitSync(['log', '-1', '--format=%cI']),
    branch: gitSync(['rev-parse', '--abbrev-ref', 'HEAD']),
    tag: gitSync(['describe', '--tags', '--exact-match', '--match', 'v*']),
    dirty: !!gitSync(['status', '--porcelain', '--untracked-files=no']),
  };
}

// '0.10.2' > '0.9.9'. Anything that is not X.Y.Z sorts below every release.
export function compareVersions(a, b) {
  const p = v => (String(v).replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)$/) || [0, -1, -1, -1]).slice(1).map(Number);
  const A = p(a), B = p(b);
  for (let i = 0; i < 3; i++) if (A[i] !== B[i]) return A[i] < B[i] ? -1 : 1;
  return 0;
}

export function latestTag(lsRemote) {
  const tags = [...lsRemote.matchAll(/refs\/tags\/(v\d+\.\d+\.\d+)$/gm)].map(m => m[1]);
  return tags.sort(compareVersions).pop() || null;
}

// Newest release on the remote, and whether the branch this copy is on has commits on the remote that it lacks.
export async function checkForUpdate({ remote = 'origin' } = {}) {
  const at = new Date().toISOString(), b = buildInfo();
  if (!b.git) return { at, ok: false, message: 'NOT A GIT CHECKOUT' };
  const tags = await git(['ls-remote', '--tags', '--refs', remote, 'v*']);
  if (tags.error) return { at, ok: false, message: `CHECK FAILED: ${tags.error}` };
  const latest = latestTag(tags.out);
  const out = { at, ok: true, current: VERSION, latest, newer: !!latest && compareVersions(latest, VERSION) > 0, branch: b.branch, branchBehind: null };
  if (b.branch && b.branch !== 'HEAD') {
    const head = await git(['ls-remote', '--heads', remote, b.branch]);
    const sha = head.out?.split(/\s+/)[0];
    if (sha) {
      // Remote commit already here and in HEAD's history: up to date (or ahead). Otherwise the remote has newer work.
      const have = await git(['merge-base', '--is-ancestor', sha, 'HEAD'], 3000);
      out.branchBehind = !!have.error;
    }
  }
  return out;
}

// Check at start (after a minute) and once a day. Off with --no-update-check.
export function updateWatcher({ enabled = true, every = 24 * 3600e3, first = 60e3, log = () => {} } = {}) {
  let last = enabled ? null : { at: null, ok: false, message: 'UPDATE CHECK OFF' }, running = null;
  const run = async () => {
    if (!enabled) return last;
    running ??= checkForUpdate().then(r => { last = r; running = null; if (r.newer) log(`update available: ${r.latest} (running ${VERSION})`); return r; });
    return running;
  };
  const timers = enabled ? [setTimeout(run, first), setInterval(run, every)] : [];
  timers.forEach(t => t.unref?.());
  return { status: () => last, check: run, stop: () => { clearTimeout(timers[0]); clearInterval(timers[1]); } };
}
