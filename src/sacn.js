// sACN (ANSI E1.31) sender and receiver, no dependencies.
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import os from 'node:os';

export const SACN_PORT = 5568;
const ACN_ID = Buffer.from([0x41, 0x53, 0x43, 0x2d, 0x45, 0x31, 0x2e, 0x31, 0x37, 0x00, 0x00, 0x00]);

export function multicastAddress(universe) {
  return `239.255.${(universe >> 8) & 0xff}.${universe & 0xff}`;
}

export function buildPacket({ cid, sourceName, priority = 100, sequence = 0, universe, data, terminated = false, syncAddress = 0 }) {
  const buf = Buffer.alloc(638);
  buf.writeUInt16BE(0x0010, 0);               // preamble size
  buf.writeUInt16BE(0x0000, 2);               // postamble size
  ACN_ID.copy(buf, 4);
  buf.writeUInt16BE(0x7000 | (638 - 16), 16); // root flags + length
  buf.writeUInt32BE(0x00000004, 18);          // VECTOR_ROOT_E131_DATA
  cid.copy(buf, 22);
  buf.writeUInt16BE(0x7000 | (638 - 38), 38); // framing flags + length
  buf.writeUInt32BE(0x00000002, 40);          // VECTOR_E131_DATA_PACKET
  buf.write(String(sourceName).slice(0, 63), 44, 'utf8');
  buf.writeUInt8(Math.max(0, Math.min(200, priority)), 108);
  buf.writeUInt16BE(syncAddress & 0xffff, 109); // sync address (0 = no sync)
  buf.writeUInt8(sequence & 0xff, 111);
  buf.writeUInt8(terminated ? 0x40 : 0x00, 112); // options: bit 6 = stream terminated
  buf.writeUInt16BE(universe, 113);
  buf.writeUInt16BE(0x7000 | (638 - 115), 115); // DMP flags + length
  buf.writeUInt8(0x02, 117);                  // VECTOR_DMP_SET_PROPERTY
  buf.writeUInt8(0xa1, 118);                  // address + data type
  buf.writeUInt16BE(0x0000, 119);             // first property address
  buf.writeUInt16BE(0x0001, 121);             // address increment
  buf.writeUInt16BE(513, 123);                // property count (start code + 512)
  buf.writeUInt8(0x00, 125);                  // DMX start code
  Buffer.from(data.buffer, data.byteOffset, Math.min(512, data.length)).copy(buf, 126);
  return buf;
}

// E1.31 universe synchronization packet: receivers holding frames tagged with this sync address show them now.
export function buildSyncPacket({ cid, sequence = 0, syncAddress }) {
  const buf = Buffer.alloc(49);
  buf.writeUInt16BE(0x0010, 0);
  buf.writeUInt16BE(0x0000, 2);
  ACN_ID.copy(buf, 4);
  buf.writeUInt16BE(0x7000 | (49 - 16), 16);
  buf.writeUInt32BE(0x00000008, 18);          // VECTOR_ROOT_E131_EXTENDED
  cid.copy(buf, 22);
  buf.writeUInt16BE(0x7000 | (49 - 38), 38);
  buf.writeUInt32BE(0x00000001, 40);          // VECTOR_E131_EXTENDED_SYNCHRONIZATION
  buf.writeUInt8(sequence & 0xff, 44);
  buf.writeUInt16BE(syncAddress, 45);
  buf.writeUInt16BE(0, 47);                   // reserved
  return buf;
}

export function parsePacket(buf) {
  if (buf.length < 126 || !buf.subarray(4, 16).equals(ACN_ID)) return null;
  if (buf.readUInt32BE(18) !== 4 || buf.readUInt32BE(40) !== 2) return null;
  if (buf.readUInt8(117) !== 0x02 || buf.readUInt8(125) !== 0x00) return null; // only DMX start code 0
  const count = buf.readUInt16BE(123) - 1;
  const options = buf.readUInt8(112);
  return {
    cid: buf.subarray(22, 38).toString('hex'),
    sourceName: buf.toString('utf8', 44, 108).replace(/\0.*$/s, ''),
    priority: buf.readUInt8(108),
    sequence: buf.readUInt8(111),
    preview: !!(options & 0x80),
    syncAddress: buf.readUInt16BE(109),
    terminated: !!(options & 0x40),
    universe: buf.readUInt16BE(113),
    data: new Uint8Array(buf.subarray(126, 126 + Math.max(0, Math.min(512, count)))),
  };
}

// ---------- output NICs ----------
// The server PC can sit on several networks (lighting 10.x, LAN 172.x, a control-room VLAN). Multicast leaves by one
// NIC unless the socket names it, so the sender keeps one socket per chosen NIC, bound to its IP with
// IP_MULTICAST_IF set, and sends each packet once on each. Kept per machine in the data folder (sacn-out.json):
//   {mode: 'on'|'backup'|'off', nics: [ip, ...] | null}
// nics null: one socket on the OS route (as before). mode backup: send at the backup priority even when leading
// (a standby PC that must never win). mode off: send nothing (stream terminated once, so receivers drop it at once).
export const OUT_MODES = ['on', 'backup', 'off'];
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
export const isIPv4 = s => typeof s === 'string' && IPV4.test(s);
const ipNum = ip => ip.split('.').reduce((a, b) => a * 256 + +b, 0);
export const ipCmp = (a, b) => ipNum(a) - ipNum(b);

// IPv4 NICs on this machine, loopback left out, in IP order: [{name, ip}].
export function listNics(ifs = os.networkInterfaces()) {
  const out = [];
  for (const [name, addrs] of Object.entries(ifs || {})) for (const a of addrs || []) {
    if ((a.family === 'IPv4' || a.family === 4) && !a.internal && !a.address.startsWith('127.')) out.push({ name, ip: a.address });
  }
  return out.sort((a, b) => ipCmp(a.ip, b.ip) || a.name.localeCompare(b.name));
}

export function normalizeOutCfg(c) {
  const mode = OUT_MODES.includes(c?.mode) ? c.mode : 'on';
  const nics = Array.isArray(c?.nics) ? [...new Set(c.nics.filter(isIPv4))].sort(ipCmp) : null;
  return { mode, nics };
}

// What the sender binds: [null] for the OS route, else each chosen NIC that is up now. missing: chosen, not up.
export function outTargets(cfg, nics) {
  if (cfg.nics == null) return { targets: [null], missing: [] };
  const up = new Set(nics.map(n => n.ip));
  return { targets: cfg.nics.filter(ip => up.has(ip)), missing: cfg.nics.filter(ip => !up.has(ip)) };
}

// The page's view: every NIC with on/off, plus chosen NICs that are not up.
export function outView(cfg, nics, stats = {}) {
  const on = new Set(cfg.nics || []);
  const { targets, missing } = outTargets(cfg, nics);
  const st = ip => stats[ip ?? ''] || { packets: 0, errors: 0, lastError: null };
  return {
    mode: cfg.mode, osRoute: cfg.nics == null,
    nics: [...nics.map(n => ({ name: n.name, ip: n.ip, on: on.has(n.ip), up: true, ...st(n.ip) })),
      ...missing.map(ip => ({ name: null, ip, on: true, up: false, ...st(ip) }))].sort((a, b) => ipCmp(a.ip, b.ip)),
    sending: cfg.mode === 'off' ? [] : targets.map(t => t ?? 'OS ROUTE'),
  };
}

// Applies one change from the page or the command line: {mode}, {nics: [ip]|null}, or {nic: ip, on: bool}.
export function editOutCfg(cfg, b, nics) {
  const next = { mode: cfg.mode, nics: cfg.nics ? [...cfg.nics] : null };
  if (b.mode != null) {
    const m = String(b.mode).toLowerCase();
    if (!OUT_MODES.includes(m)) throw new Error('Mode is ON, BACKUP or OFF');
    next.mode = m;
  }
  if ('nics' in b) {
    if (b.nics === null) next.nics = null;
    else if (!Array.isArray(b.nics) || !b.nics.every(isIPv4)) throw new Error('nics is a list of IPv4 addresses, or null for the OS route');
    else next.nics = [...new Set(b.nics)];
  }
  if (b.nic != null) {
    const ip = String(b.nic);
    if (!isIPv4(ip)) throw new Error(`Bad IP ${ip}`);
    const known = nics.some(n => n.ip === ip) || (next.nics || []).includes(ip);
    if (!known) throw new Error(`No NIC ${ip}`);
    const set = new Set(next.nics || []);
    if (b.on) set.add(ip); else set.delete(ip);
    next.nics = [...set];
  }
  return normalizeOutCfg(next);
}

// Sends every universe at least once a second, and up to ~30 times a second while levels change.
// One socket per output NIC (ifaces: [ip, ...]; null in the list is the OS route).
export class SacnSender {
  constructor({ sourceName = 'Lighting Controller', unicast = null, iface = undefined, ifaces = null, onError = () => {} } = {}) {
    this.cid = crypto.randomBytes(16);
    this.sourceName = sourceName;
    this.unicast = unicast;
    this.seq = {};
    this.last = {};
    this.sentAt = {};
    this.onError = onError;
    this.stats = { packets: 0, errors: 0, lastError: null };
    this.outs = new Map(); // ip ('' = OS route) -> {ip, sock, ready, packets, errors, lastError}
    this.setInterfaces(ifaces || [iface || null]);
  }
  _err(e, o) { this.stats.errors++; this.stats.lastError = e.message; if (o) { o.errors++; o.lastError = e.message; } this.onError(e); }
  _open(ip) {
    const o = { ip, sock: dgram.createSocket({ type: 'udp4', reuseAddr: true }), ready: false, packets: 0, errors: 0, lastError: null };
    o.sock.on('error', e => this._err(e, o));
    o.sock.bind({ port: 0, ...(ip ? { address: ip } : {}) }, () => {
      try { o.sock.setMulticastTTL(8); if (ip) o.sock.setMulticastInterface(ip); o.ready = true; } catch (e) { this._err(e, o); }
    });
    return o;
  }
  // Rebinds to these NICs; sockets for NICs still in the list stay open.
  setInterfaces(list) {
    const want = new Set((this.unicast ? [null] : list).map(x => x || ''));
    for (const [k, o] of this.outs) if (!want.has(k)) {
      // a NIC taken off: tell its network we are leaving before the socket closes
      if (o.ready) for (const u of Object.keys(this.seq)) {
        const pkt = buildPacket({ cid: this.cid, sourceName: this.sourceName, priority: 100, sequence: (this.seq[u] + 1) & 0xff, universe: +u, data: new Uint8Array(512), terminated: true });
        for (let i = 0; i < 3; i++) o.sock.send(pkt, SACN_PORT, this.unicast || multicastAddress(+u), () => {});
      }
      setTimeout(() => { try { o.sock.close(); } catch {} }, 100);
      this.outs.delete(k);
    }
    for (const k of want) if (!this.outs.has(k)) this.outs.set(k, this._open(k || null));
  }
  get interfaces() { return [...this.outs.keys()].map(k => k || null); }
  nicStats() { return Object.fromEntries([...this.outs].map(([k, o]) => [k, { packets: o.packets, errors: o.errors, lastError: o.lastError }])); }
  _emit(pkt, u) {
    for (const o of this.outs.values()) {
      if (!o.ready) continue;
      o.sock.send(pkt, SACN_PORT, this.unicast || multicastAddress(+u), err => { if (err) this._err(err, o); else { o.packets++; this.stats.packets++; } });
    }
  }
  send(outputs, { force = false } = {}) {
    const now = Date.now();
    for (const [u, { data, priority }] of Object.entries(outputs)) {
      const key = `${u}:${priority}:${Buffer.from(data).toString('base64')}`;
      if (!force && this.last[u] === key && now - (this.sentAt[u] || 0) < 1000) continue;
      this.last[u] = key; this.sentAt[u] = now;
      this.seq[u] = ((this.seq[u] ?? -1) + 1) & 0xff;
      this._emit(buildPacket({ cid: this.cid, sourceName: this.sourceName, priority, sequence: this.seq[u], universe: +u, data }), u);
    }
  }
  // Stream terminated, three times, on every NIC: receivers drop this source at once. The sockets stay open.
  terminate(universes) {
    for (const u of universes) {
      this.seq[u] = ((this.seq[u] ?? 0) + 1) & 0xff;
      const pkt = buildPacket({ cid: this.cid, sourceName: this.sourceName, priority: 100, sequence: this.seq[u], universe: +u, data: new Uint8Array(512), terminated: true });
      for (let i = 0; i < 3; i++) this._emit(pkt, u);
      delete this.last[u];
    }
  }
  close(outputs = {}) {
    // Tell receivers we are leaving (stream terminated), so a backup takes over at once
    this.terminate(Object.keys(outputs));
    setTimeout(() => { for (const o of this.outs.values()) try { o.sock.close(); } catch {} }, 100);
  }
}

// Listens for other consoles (e.g. Eos) so a look can be captured, and for health monitoring.
export class SacnReceiver {
  constructor({ universes = [], ignoreCid = null, onError = () => {} } = {}) {
    this.frames = {};   // universe -> {cid, sourceName, priority, data, at}
    this.sources = {};  // cid -> {sourceName, universes:Set, at, priority}
    this.ignoreCid = ignoreCid ? ignoreCid.toString('hex') : null;
    this.sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.sock.on('error', e => onError(e));
    this.sock.on('message', msg => this.handle(msg));
    this.sock.bind(SACN_PORT, () => {
      // join on every NIC, so sources on the lighting network and the LAN both show
      const nics = listNics().map(n => n.ip);
      for (const u of universes) {
        if (!nics.length) { try { this.sock.addMembership(multicastAddress(u)); } catch (e) { onError(e); } continue; }
        for (const ip of nics) { try { this.sock.addMembership(multicastAddress(u), ip); } catch (e) { onError(e); } }
      }
    });
  }
  handle(msg) {
    const p = parsePacket(msg);
    if (!p || p.preview || p.cid === this.ignoreCid) return;
    const now = Date.now();
    const s = this.sources[p.cid] ||= { sourceName: p.sourceName, universes: new Set(), at: 0, priority: p.priority };
    s.at = now; s.priority = p.priority; s.universes.add(p.universe);
    if (p.terminated) { delete this.frames[p.universe]; return; }
    const cur = this.frames[p.universe];
    // keep the highest-priority foreign source for each universe
    if (!cur || cur.cid === p.cid || p.priority >= cur.priority || now - cur.at > 2500) {
      this.frames[p.universe] = { cid: p.cid, sourceName: p.sourceName, priority: p.priority, data: p.data, at: now };
    }
  }
  snapshot(universes) {
    const out = {};
    const now = Date.now();
    for (const u of universes) { const f = this.frames[u]; if (f && now - f.at < 2500) out[u] = f.data; }
    return out;
  }
  seen() {
    const now = Date.now();
    return Object.values(this.sources).filter(s => now - s.at < 5000).map(s => ({ sourceName: s.sourceName, priority: s.priority, universes: [...s.universes].sort((a, b) => a - b) }));
  }
  close() { this.sock.close(); }
}
