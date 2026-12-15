// The WebAssembly command line in a real browser must give what the Rust server gives (which the corpus pins to Node):
//   node tools/wasm-browser-test.mjs [http://host:port]     (no argument: starts target/debug/studio-lx on a sample show)
// Part 1: all of crates/qlx-cli/tests/corpus/lines.jsonl through /lib/cli/wasm.js with the show compiled by /lib/show.js.
// Part 2: the panel itself: typing in the command bar, page jump chips, an error, a record command.
// Needs Playwright (dev only; node can be any 20+).
import { spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = new URL('..', import.meta.url).pathname;
let base = process.argv[2], child;
if (!base) {
  const dir = mkdtempSync(path.join(tmpdir(), 'qlx-wasm-'));
  copyFileSync(path.join(root, 'test/fixtures/sample-show.qlx.json'), path.join(dir, 'show.qlx.json'));
  const port = 18199;
  child = spawn(path.join(root, 'target/debug/studio-lx'), [`--show=${dir}/show.qlx.json`, `--port=${port}`, '--no-sacn', '--rosstalk=0', '--closures=0', '--osc=0', '--no-log', `--state=${dir}/state.json`], { stdio: 'ignore' });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/about')).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
}
let failed = 0;
const check = (ok, what) => { console.log(ok ? 'ok  ' : 'FAIL', what); if (!ok) failed++; };
const lines = readFileSync(path.join(root, 'crates/qlx-cli/tests/corpus/lines.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const browser = await chromium.launch({ args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(base + '/');
  // ---- part 1 ----
  const diffs = await page.evaluate(async lines => {
    const { migrateShow, compileShow } = await import('/lib/show.js');
    const { cli } = await import('/lib/cli/wasm.js');
    const doc = await (await fetch('/api/show')).json();
    cli.setShow(compileShow(migrateShow(doc).doc).show);
    const bad = []; let n = 0;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    for (const c of lines) {
      n++;
      let got, exp;
      if (c.k === 'norm') { got = cli.normalizeTargetExpression(c.t); exp = c.r; }
      else if (c.k === 'choices') { got = cli.pageChoices(c.w, { ui: c.ui }); exp = c.r; }
      else {
        const r = cli.check(c.l, c.c);
        got = { p: r.p, pv: r.preview, se: r.confirm }; exp = { p: c.r, pv: c.pv, se: c.se };
      }
      // key order does not matter for meaning, but the panel reads fields by name only: compare canonically
      const canon = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
      if (canon(got) !== canon(exp)) bad.push({ c, got });
    }
    return { n, bad: bad.slice(0, 5), count: bad.length };
  }, lines);
  check(diffs.count === 0 && diffs.n >= 17000, `${diffs.n} corpus cases: ${diffs.count} differ`);
  if (diffs.count) console.log(JSON.stringify(diffs.bad, null, 1).slice(0, 3000));
  // ---- part 2 ----
  await page.waitForSelector('#cmdline', { timeout: 15000 });
  await page.waitForFunction(() => window.QLX?.check?.('CH 1 AT 50')?.state === 'ok', null, { timeout: 15000 });
  const st = line => page.evaluate(l => window.QLX.check(l), line);
  check((await st('CH 1 AT 150')).state === 'error', 'bar: CH 1 AT 150 is an error');
  check((await st('RECORD LOOK')).state === 'incomplete', 'bar: RECORD LOOK is incomplete');
  const okLine = await st('RECORD LOOK Night2');
  check(okLine.state === 'ok' && /RECORD/i.test(okLine.preview), `bar: record command previews (${okLine.preview})`);
  await page.fill('#cmdline', 'TAB ');
  await page.waitForTimeout(300);
  const chips = await page.evaluate(() => [...document.querySelectorAll('#cmdac button')].map(b => b.textContent));
  check(chips.length >= 3, `TAB chips (${chips.length}): ${chips.slice(0, 4).join(' | ')}`);
  await page.fill('#cmdline', 'TAB 4');
  await page.waitForTimeout(300);
  const chips4 = await page.evaluate(() => [...document.querySelectorAll('#cmdac button')].map(b => b.textContent));
  check(chips4.some(t => /SYSTEM/.test(t)), `TAB 4 chips mention SYSTEM (${chips4.slice(0, 3).join(' | ')})`);
  await page.fill('#cmdline', '');
  await page.keyboard.press('F1');
  await page.waitForTimeout(300);
  check(await page.evaluate(() => document.body.innerText.includes('SHORT FORMS')), 'F1 opens help with the short forms');
  const real = errors.filter(e => !/fetching the script/.test(e)); // /sw.js 404 is old: the panel registers /sw.js, the file is served at /look/sw.js
  check(real.length === 0, `no page errors${real.length ? ': ' + real.slice(0, 3).join('; ') : ''}`);
} finally {
  await browser.close();
  child?.kill();
}
process.exit(failed ? 1 : 0);
