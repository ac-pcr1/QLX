// Ports (AC, Dec 6): HTTPS on the engine box with its own CA, trusted once per tablet, beside plain HTTP; the
// panel installable as an app (manifest, service worker); and the single-file build's --version.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import crypto from 'node:crypto';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';
import { startLookServer } from '../src/look/server.js';
import { boxTls, isPrivate } from '../src/tls.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-https-'));
const showFile = path.join(tmp, 'show.qlx.json');
fs.copyFileSync('examples/sample-show.qlx.json', showFile);
const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false, updateCheck: false,
  https: true, httpsPort: 0, tlsDir: path.join(tmp, 'tls') });
const base = `http://127.0.0.1:${s.port}`;
test.after(() => s.close());

const pemOf = der => `-----BEGIN CERTIFICATE-----\n${der.toString('base64')}\n-----END CERTIFICATE-----\n`;
const getTls = (p, ca, host = 'localhost') => new Promise((ok, bad) => https.get({ host: '127.0.0.1', port: s.httpsPort, path: p, ca, servername: 'localhost',
  checkServerIdentity: (h, c) => tls.checkServerIdentity(host, c) }, r => { let b = ''; r.on('data', d => (b += d)); r.on('end', () => ok({ status: r.statusCode, body: b })); }).on('error', bad));

test('the CA comes over plain HTTP, and HTTPS then verifies against it with no warning', async () => {
  const r = await fetch(base + '/qlx-ca.crt');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/x-x509-ca-cert');
  const der = Buffer.from(await r.arrayBuffer()), ca = new crypto.X509Certificate(der);
  assert.equal(ca.ca, true);
  const look = await getTls('/api/look', pemOf(der));
  assert.equal(look.status, 200);
  assert.ok(JSON.parse(look.body).show);
  assert.equal((await getTls('/api/look', pemOf(der), '127.0.0.1')).status, 200);
  await assert.rejects(getTls('/api/look', pemOf(der), 'example.com'));
  await assert.rejects(getTls('/api/look', undefined));             // untrusted without the CA
});

test('the private key is never served', async () => {
  for (const p of ['/qlx-ca.key', '/tls/qlx-ca.key', '/look/../../tls/qlx-ca.key']) assert.notEqual((await fetch(base + p)).status, 200);
  assert.equal((fs.statSync(path.join(tmp, 'tls', 'qlx-ca.key')).mode & 0o077), 0);
});

test('ABOUT shows the HTTPS port and the CA fingerprint', async () => {
  const a = await (await fetch(base + '/api/about')).json();
  assert.equal(a.ports.https, s.httpsPort);
  assert.match(a.https.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.equal(a.https.own, false);
});

test('the CA only vouches for local names, and the engine certificate is kept until something changes', () => {
  const dir = path.join(tmp, 'tls2'), names = { host: 'lx-engine', dns: ['localhost', 'lx-engine', 'lx-engine.local'], ips: ['127.0.0.1', '10.1.2.3'] };
  const a = boxTls(dir, { names });
  const text = execFileSync('openssl', ['x509', '-noout', '-text', '-in', path.join(dir, 'qlx-ca.crt')], { encoding: 'utf8' });
  assert.match(text, /Name Constraints: critical/);
  assert.match(text, /DNS:local\b/);
  assert.match(text, /IP:192\.168\.0\.0\/255\.255\.0\.0/);
  assert.equal(execFileSync('openssl', ['verify', '-CAfile', path.join(dir, 'qlx-ca.crt'), path.join(dir, 'engine.crt')], { encoding: 'utf8' }).trim(), `${path.join(dir, 'engine.crt')}: OK`);
  const b = boxTls(dir, { names });
  assert.equal(b.cert.toString(), a.cert.toString());
  assert.equal(b.caFingerprint, a.caFingerprint);
  const c = boxTls(dir, { names: { ...names, ips: [...names.ips, '192.168.5.9'] } });
  assert.notEqual(c.cert.toString(), a.cert.toString());
  assert.equal(c.caFingerprint, a.caFingerprint);                    // tablets keep trusting the same CA
  assert.deepEqual(c.outside, []);
  assert.deepEqual(boxTls(dir, { names: { ...names, dns: [...names.dns, 'renamed-box'] } }).outside, ['renamed-box']);
  assert.ok(isPrivate('172.20.1.1') && isPrivate('100.100.1.1') && !isPrivate('8.8.8.8') && !isPrivate('172.32.0.1'));
}, { skip: (() => { try { execFileSync('openssl', ['version']); return false; } catch { return 'no openssl'; } })() });

test('the panel is installable: manifest, icons and a service worker', async () => {
  const m = await (await fetch(base + '/manifest.webmanifest')).json();
  assert.equal(m.start_url, '/');
  assert.ok(m.icons.some(i => i.sizes === '512x512' && /maskable/.test(i.purpose)));
  for (const i of m.icons) assert.equal((await fetch(base + i.src)).headers.get('content-type'), 'image/png');
  const sw = await fetch(base + '/sw.js');
  assert.equal(sw.status, 200);
  const js = await sw.text();
  assert.doesNotMatch(js, /__QLX_VERSION__/);
  assert.match(js, /never cached/);
  const html = await (await fetch(base + '/')).text();
  assert.match(html, /rel="manifest"/);
  assert.match(html, /apple-touch-icon/);
});

test('a kiosk manifest opens that kiosk, with its key only when the key is right', async () => {
  const m = await (await fetch(base + '/manifest.webmanifest?kiosk=nope&key=x')).json();
  assert.equal(m.start_url, '/kiosk/nope');
  assert.doesNotMatch(JSON.stringify(m), /key=/);
  const bad = await (await fetch(base + '/manifest.webmanifest?kiosk=%22%3E%3Cx&key=x')).json();
  assert.equal(bad.start_url, '/');
});

test('--version prints the version and starts nothing', () => {
  const out = execFileSync(process.execPath, ['src/look/server.js', '--version'], { encoding: 'utf8' });
  assert.match(out, /^QLX \d+\.\d+\.\d+/);
});
