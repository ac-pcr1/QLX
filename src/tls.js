// HTTPS for the engine box, with no dependencies and no outside tools.
//
// The first HTTPS start makes a small certificate authority for this box (qlx-ca.crt / qlx-ca.key) and an
// engine certificate signed by it. Each tablet trusts qlx-ca.crt once (docs/INSTALL.md); after that the panel
// opens over https:// with no warning, so it installs and caches as an app on iPad and Android.
//
// The CA can only vouch for local names: its name constraints permit private IPv4 ranges, localhost, *.local
// and this box's own host name, so its key can't be used to impersonate a public site to a tablet that trusts it.
// The key stays in the TLS folder (mode 0600). The engine certificate is remade when the box's names or
// addresses change, or 30 days before it runs out; tablets don't need to do anything for that.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ---- DER ----
const len = n => n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]);
const tlv = (tag, ...parts) => { const b = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(b.length), b]); };
const seq = (...p) => tlv(0x30, ...p);
const set = (...p) => tlv(0x31, ...p);
const int = buf => { let b = Buffer.from(buf); while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) b = b.subarray(1); if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]); return tlv(0x02, b); };
const oid = s => {
  const a = s.split('.').map(Number), out = [40 * a[0] + a[1]];
  for (const v of a.slice(2)) { const b = []; let x = v; do { b.unshift(x & 127); x = Math.floor(x / 128); } while (x); for (let i = 0; i < b.length - 1; i++) b[i] |= 128; out.push(...b); }
  return tlv(0x06, Buffer.from(out));
};
const utf8 = s => tlv(0x0c, Buffer.from(s, 'utf8'));
const bool = v => tlv(0x01, Buffer.from([v ? 0xff : 0]));
const octets = b => tlv(0x04, b);
const bits = (b, unused = 0) => tlv(0x03, Buffer.from([unused]), b);
const time = d => {
  const p = n => String(n).padStart(2, '0'), y = d.getUTCFullYear();
  const s = `${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return y < 2050 ? tlv(0x17, Buffer.from(p(y % 100) + s)) : tlv(0x18, Buffer.from(y + s));
};
const name = cn => seq(set(seq(oid('2.5.4.10'), utf8('QLX'))), set(seq(oid('2.5.4.3'), utf8(cn))));
const ext = (id, critical, value) => seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));
const ipBytes = ip => Buffer.from(ip.split('.').map(Number));
const dnsName = s => tlv(0x82, Buffer.from(s, 'ascii'));
const ipName = buf => tlv(0x87, buf);

const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));
const DAY = 86400e3;

function certificate({ subject, issuer, spki, signKey, serialDays, days, extensions }) {
  const now = Date.now();
  const tbs = seq(
    tlv(0xa0, int(Buffer.from([2]))),
    int(crypto.randomBytes(16)),
    ECDSA_SHA256,
    name(issuer),
    seq(time(new Date(now - DAY)), time(new Date(now + days * DAY))),
    name(subject),
    spki,
    tlv(0xa3, seq(...extensions)),
  );
  const sig = crypto.sign('sha256', tbs, { key: signKey, dsaEncoding: 'der' });
  return seq(tbs, ECDSA_SHA256, bits(sig));
}
const keyId = spki => crypto.createHash('sha1').update(spki).digest();
const pem = der => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;

// Private IPv4 ranges a box can sit on: RFC 1918, loopback, link-local and carrier-grade NAT.
const PRIVATE = [['10.0.0.0', '255.0.0.0'], ['172.16.0.0', '255.240.0.0'], ['192.168.0.0', '255.255.0.0'], ['127.0.0.0', '255.0.0.0'], ['169.254.0.0', '255.255.0.0'], ['100.64.0.0', '255.192.0.0']];
const inRange = (ip, [net, mask]) => { const a = ipBytes(ip), n = ipBytes(net), m = ipBytes(mask); return a.every((v, i) => (v & m[i]) === n[i]); };
export const isPrivate = ip => PRIVATE.some(r => inRange(ip, r));

// This box's names and IPv4 addresses, as tablets reach it.
export function boxNames() {
  const host = os.hostname().toLowerCase().replace(/\.local$/, '');
  const dns = [...new Set(['localhost', host, `${host}.local`].filter(n => /^[a-z0-9.-]+$/.test(n)))];
  const ips = ['127.0.0.1'];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal) ips.push(a.address);
  return { host, dns, ips: [...new Set(ips)] };
}

function makeCa(host, extraIps) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const permitted = [
    ...['localhost', 'local', host].filter(Boolean).map(n => seq(dnsName(n))),
    ...PRIVATE.map(([n, m]) => seq(ipName(Buffer.concat([ipBytes(n), ipBytes(m)])))),
    ...extraIps.map(ip => seq(ipName(Buffer.concat([ipBytes(ip), Buffer.from([255, 255, 255, 255])])))),
  ];
  const cn = `QLX local CA (${host || 'engine'})`;
  const der = certificate({
    subject: cn, issuer: cn, spki, signKey: privateKey, days: 3650,
    extensions: [
      ext('2.5.29.19', true, seq(bool(true), int(Buffer.from([0])))),             // CA, no CAs under it
      ext('2.5.29.15', true, bits(Buffer.from([0x86]), 1)),                       // digitalSignature, keyCertSign, cRLSign
      ext('2.5.29.14', false, octets(keyId(spki))),
      ext('2.5.29.30', true, seq(tlv(0xa0, ...permitted))),                       // name constraints: local names only
    ],
  });
  return { der, key: privateKey, cn };
}

function makeLeaf(ca, caSpki, names) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const der = certificate({
    subject: 'QLX engine', issuer: ca.cn, spki, signKey: ca.key, days: 397,         // Apple's limit for a server certificate is 398 days
    extensions: [
      ext('2.5.29.19', true, seq()),
      ext('2.5.29.15', true, bits(Buffer.from([0x80]), 7)),                       // digitalSignature
      ext('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))),                     // serverAuth
      ext('2.5.29.14', false, octets(keyId(spki))),
      ext('2.5.29.35', false, seq(tlv(0x80, keyId(caSpki)))),
      ext('2.5.29.17', false, seq(...names.dns.map(dnsName), ...names.ips.map(ip => ipName(ipBytes(ip))))),
    ],
  });
  return { der, key: privateKey };
}

const write = (file, data, mode) => { fs.writeFileSync(file + '.tmp', data, { mode }); fs.renameSync(file + '.tmp', file); };

// Load or make this box's CA and engine certificate in dir. Returns what https.createServer needs, plus what
// the ABOUT page shows. log gets one line when anything is made.
export function boxTls(dir, { log = () => {}, names = boxNames(), now = Date.now() } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const f = n => path.join(dir, n);
  let ca;
  if (fs.existsSync(f('qlx-ca.key')) && fs.existsSync(f('qlx-ca.crt'))) {
    const x = new crypto.X509Certificate(fs.readFileSync(f('qlx-ca.crt')));
    ca = { der: x.raw, key: crypto.createPrivateKey(fs.readFileSync(f('qlx-ca.key'))), cn: x.subject.match(/CN=(.*)/)?.[1] || 'QLX local CA', x };
  } else {
    const made = makeCa(names.host, names.ips.filter(ip => !isPrivate(ip)));
    write(f('qlx-ca.key'), made.key.export({ type: 'pkcs8', format: 'pem' }), 0o600);
    write(f('qlx-ca.crt'), pem(made.der), 0o644);
    ca = { ...made, x: new crypto.X509Certificate(made.der) };
    write(f('ca.json'), JSON.stringify({ host: names.host, ips: names.ips.filter(ip => !isPrivate(ip)) }), 0o644);
    log(`HTTPS: made a local CA in ${dir} (each tablet trusts qlx-ca.crt once)`);
  }
  const caSpki = ca.x.publicKey.export({ type: 'spki', format: 'der' });
  const want = JSON.stringify({ dns: names.dns, ips: names.ips, ca: ca.x.fingerprint256 });
  let meta = null; try { meta = JSON.parse(fs.readFileSync(f('engine.json'), 'utf8')); } catch {}
  let leafX = null; try { leafX = new crypto.X509Certificate(fs.readFileSync(f('engine.crt'))); } catch {}
  const fresh = leafX && meta?.names === want && Date.parse(leafX.validTo) - now > 30 * DAY && fs.existsSync(f('engine.key'));
  if (!fresh) {
    const leaf = makeLeaf(ca, caSpki, names);
    write(f('engine.key'), leaf.key.export({ type: 'pkcs8', format: 'pem' }), 0o600);
    write(f('engine.crt'), pem(leaf.der), 0o644);
    write(f('engine.json'), JSON.stringify({ names: want }), 0o644);
    leafX = new crypto.X509Certificate(leaf.der);
    log(`HTTPS: engine certificate for ${[...names.dns, ...names.ips].join(', ')}`);
  }
  // Addresses the CA can't vouch for: a public address the box got after the CA was made.
  // A renamed box: its new name isn't one the CA permits. Delete the TLS folder and trust the new CA.
  let caMeta = {}; try { caMeta = JSON.parse(fs.readFileSync(f('ca.json'), 'utf8')); } catch {}
  const under = (n, d) => n === d || n.endsWith('.' + d);
  const outside = [
    ...names.ips.filter(ip => !isPrivate(ip) && !(caMeta.ips || []).includes(ip)),
    ...names.dns.filter(n => !['localhost', 'local', caMeta.host].some(d => d && under(n, d))),
  ];
  return {
    key: fs.readFileSync(f('engine.key')), cert: fs.readFileSync(f('engine.crt')),
    caDer: ca.x.raw, caFingerprint: ca.x.fingerprint256, caName: ca.cn, expires: leafX.validTo, names, dir, outside,
  };
}

// Your own certificate and key (--cert, --key), e.g. from mkcert or the station's IT.
export function fileTls(certFile, keyFile) {
  const cert = fs.readFileSync(certFile), key = fs.readFileSync(keyFile), x = new crypto.X509Certificate(cert);
  return { key, cert, caDer: null, caFingerprint: null, caName: x.issuer.match(/CN=(.*)/)?.[1] || x.issuer, expires: x.validTo, names: boxNames(), dir: path.dirname(path.resolve(certFile)), outside: [] };
}
