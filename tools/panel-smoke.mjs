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

// Phone CONTROL: pick a look, then TAKE must fire it. The handlers are kept across repaints, so they once read a stale NEXT
// and answered "PICK A LOOK FIRST" with the look highlighted.
async function phoneTake(port) {
  const data = mkdtempSync(join(tmpdir(), 'qlx-smoke-'));
  const srv = spawn(bin, [`--data=${data}`, `--port=${port}`, `--show=${join(root, 'test/fixtures/sample-show.qlx.json')}`], { stdio: 'ignore' });
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36' });
    const page = await ctx.newPage();
    const url = `http://127.0.0.1:${port}/`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(r => setTimeout(r, 500)); }
    await page.addInitScript(() => sessionStorage.setItem('qlx.phone.tab', 'control'));
    await page.goto(url);
    await page.waitForSelector('.phlooks button[data-shot]:not(.home)', { timeout: 15000 });
    const btn = page.locator('.phlooks button[data-shot]:not(.home)').first();
    const id = await btn.getAttribute('data-shot');
    await btn.click();
    await page.waitForSelector('.phlooks button.nx');
    await page.locator('.phgo .take').click();
    const ok = await page.waitForFunction(i => document.querySelector(`.phlooks button[data-shot="${i}"]`)?.classList.contains('cur'), id, { timeout: 8000 }).then(() => true, () => false);
    if (!ok) throw new Error(`phone TAKE: look ${id} did not go live. toast=${JSON.stringify(await page.evaluate(() => document.body.innerText.slice(-200)))}`);
    console.log('ok  phone pick then TAKE');
  } finally { await browser.close(); srv.kill(); }
}
await phoneTake(18183);
