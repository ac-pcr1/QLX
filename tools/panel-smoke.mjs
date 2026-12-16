// Smoke test: the panel must render (not sit on CONNECTING…) on a fresh start with no show, and with the sample show.
// Needs a built engine (cargo build -p studio-lx) and playwright (NODE_PATH). Run: node tools/panel-smoke.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = resolve(import.meta.dirname, '..');
const bin = join(root, 'target', 'debug', process.platform === 'win32' ? 'studio-lx.exe' : 'studio-lx');

async function check(label, extra, port) {
  const data = mkdtempSync(join(tmpdir(), 'qlx-smoke-'));
  const srv = spawn(bin, [`--data=${data}`, `--port=${port}`, ...extra], { stdio: 'ignore' });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const url = `http://127.0.0.1:${port}/`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(r => setTimeout(r, 500)); }
    await page.goto(url);
    await page.waitForSelector('#cmdline', { timeout: 15000 }).catch(() => {});
    const text = await page.evaluate(() => document.body.innerText);
    if (errors.length || !/PLAYBACK/.test(text) || /CONNECTING…/.test(text)) {
      throw new Error(`${label}: panel did not render. errors=${JSON.stringify(errors)} text=${JSON.stringify(text.slice(0, 200))}`);
    }
    console.log(`ok  ${label}`);
  } finally { await browser.close(); srv.kill(); }
}
await check('fresh start, no show', [], 18181);
await check('sample show', [`--show=${join(root, 'test/fixtures/sample-show.qlx.json')}`], 18182);
