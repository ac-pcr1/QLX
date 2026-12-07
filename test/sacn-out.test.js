// sACN out per NIC: the config helpers, and one packet per NIC from that NIC's address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { SacnSender, parsePacket, listNics, normalizeOutCfg, outTargets, outView, editOutCfg, SACN_PORT } from '../src/sacn.js';

const NICS = [{ name: 'LX', ip: '10.101.1.5' }, { name: 'LAN', ip: '172.16.4.166' }, { name: 'CR VLAN', ip: '192.168.50.20' }];
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('listNics: IPv4 only, no loopback, in IP order', () => {
  const l = listNics({
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    'Ethernet 2': [{ address: '172.16.4.166', family: 'IPv4', internal: false }, { address: 'fe80::1', family: 'IPv6', internal: false }],
    Ethernet: [{ address: '10.101.1.5', family: 4, internal: false }],
  });
  assert.deepEqual(l, [{ name: 'Ethernet', ip: '10.101.1.5' }, { name: 'Ethernet 2', ip: '172.16.4.166' }]);
});

test('config: defaults to ON on the OS route; bad values fall back', () => {
  assert.deepEqual(normalizeOutCfg(undefined), { mode: 'on', nics: null });
  assert.deepEqual(normalizeOutCfg({ mode: 'loud', nics: ['172.16.4.166', 'x', '10.101.1.5', '10.101.1.5'] }), { mode: 'on', nics: ['10.101.1.5', '172.16.4.166'] });
  assert.deepEqual(outTargets({ mode: 'on', nics: null }, NICS), { targets: [null], missing: [] });
  assert.deepEqual(outTargets({ mode: 'on', nics: ['10.101.1.5', '10.0.0.9'] }, NICS), { targets: ['10.101.1.5'], missing: ['10.0.0.9'] });
});

test('edits: tick NICs on and off, set the mode, refuse what is not there', () => {
  let c = normalizeOutCfg({});
  c = editOutCfg(c, { nic: '172.16.4.166', on: true }, NICS);
  c = editOutCfg(c, { nic: '10.101.1.5', on: true }, NICS);
  assert.deepEqual(c, { mode: 'on', nics: ['10.101.1.5', '172.16.4.166'] });
  c = editOutCfg(c, { mode: 'BACKUP' }, NICS);
  assert.equal(c.mode, 'backup');
  c = editOutCfg(c, { nic: '172.16.4.166', on: false }, NICS);
  assert.deepEqual(c.nics, ['10.101.1.5']);
  assert.throws(() => editOutCfg(c, { mode: 'loud' }, NICS), /ON, BACKUP or OFF/);
  assert.throws(() => editOutCfg(c, { nic: '10.9.9.9', on: true }, NICS), /No NIC 10.9.9.9/);
  assert.throws(() => editOutCfg(c, { nic: 'lx', on: true }, NICS), /Bad IP/);
  assert.throws(() => editOutCfg(c, { nics: ['x'] }, NICS), /list of IPv4/);
  assert.deepEqual(editOutCfg(c, { nics: null }, NICS).nics, null);
  // a chosen NIC that is down can still be ticked off
  assert.deepEqual(editOutCfg({ mode: 'on', nics: ['10.0.0.9'] }, { nic: '10.0.0.9', on: false }, NICS).nics, []);
});

test('view: every NIC with on/up, a chosen NIC that is down, and what sends', () => {
  const v = outView({ mode: 'on', nics: ['10.0.0.9', '172.16.4.166'] }, NICS, { '172.16.4.166': { packets: 5, errors: 0, lastError: null } });
  assert.deepEqual(v.nics.map(n => [n.ip, n.on, n.up, n.packets]), [['10.0.0.9', true, false, 0], ['10.101.1.5', false, true, 0], ['172.16.4.166', true, true, 5], ['192.168.50.20', false, true, 0]]);
  assert.deepEqual(v.sending, ['172.16.4.166']);
  assert.deepEqual(outView({ mode: 'off', nics: null }, NICS).sending, []);
  assert.deepEqual(outView({ mode: 'on', nics: null }, NICS).sending, ['OS ROUTE']);
});

// Real sockets: one packet per NIC, sent from that NIC's address. Loopback, plus the first real NIC if there is one.
test('sends each packet once on each NIC, from its address; a NIC taken off hears stream terminated', async () => {
  const ips = ['127.0.0.1', ...listNics().slice(0, 1).map(n => n.ip)];
  const rx = dgram.createSocket({ type: 'udp4', reuseAddr: true }), got = [];
  rx.on('message', (m, ri) => { const p = parsePacket(m); if (p?.universe === 4093) got.push({ from: ri.address, ...p }); });
  await new Promise(r => rx.bind(SACN_PORT, r));
  const joined = ips.filter(ip => { try { rx.addMembership('239.255.15.253', ip); return true; } catch { return false; } });
  if (!joined.includes('127.0.0.1')) { rx.close(); return; } // no multicast on loopback here
  const s = new SacnSender({ sourceName: 'T', ifaces: joined });
  await sleep(150);
  s.send({ 4093: { data: new Uint8Array(512).fill(9), priority: 150 } });
  await sleep(150);
  assert.deepEqual(got.map(g => g.from).sort(), [...joined].sort());
  assert.ok(got.every(g => g.priority === 150 && !g.terminated));
  assert.equal(s.stats.packets, joined.length);
  got.length = 0;
  s.setInterfaces(joined.slice(1));
  await sleep(150);
  assert.ok(got.length >= 1 && got.every(g => g.from === '127.0.0.1' && g.terminated), 'loopback heard stream terminated');
  got.length = 0;
  s.terminate([4093]);
  await sleep(150);
  assert.deepEqual([...new Set(got.map(g => g.from))].sort(), joined.slice(1).sort());
  s.close();
  rx.close();
});
