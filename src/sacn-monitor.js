// sACN monitor: what is on the network, sACN View style. Every source (CID, name, IP), every universe it sends,
// priorities (per universe and per address, start code 0xDD), packet rates, sequence errors, sync and universe
// discovery (E1.31 section 8), and the merged result per universe (highest priority wins, HTP between equals,
// as a receiver following E1.31 6.2.3 sees it). Read only: it never sends.
//
// Fed by its own UDP socket (multicast groups for the watched universes plus the discovery group) and, for this
// box's own output, by a tap on SacnOutput, so the page shows our own stream even when it goes out unicast or the
// network doesn't loop multicast back. A tapped packet from our CID marks the source as THIS BOX; the same CID heard
// on the network sets onWire, and is not counted twice.
import dgram from 'node:dgram';
import { SACN_PORT, multicastAddress } from './sacn.js';

const ACN_ID = Buffer.from([0x41, 0x53, 0x43, 0x2d, 0x45, 0x31, 0x2e, 0x31, 0x37, 0x00, 0x00, 0x00]);
export const DISCOVERY_UNIVERSE = 64214;
export const DISCOVERY_ADDRESS = '239.255.250.214';
export const LOSS_MS = 2500;        // E1.31 6.7.1: network data loss
const DROP_MS = 30000;              // a silent source leaves the table after this
const RATE_WINDOW_MS = 2000;

// Any E1.31 packet: data (any start code), sync, or universe discovery. null if it isn't E1.31.
export function parseE131(buf) {
  if (!buf || buf.length < 38 || !buf.subarray(4, 16).equals(ACN_ID)) return null;
  const root = buf.readUInt32BE(18), cid = buf.subarray(22, 38).toString('hex');
  if (root === 0x00000004) {
    if (buf.length < 126 || buf.readUInt32BE(40) !== 0x00000002) return null;
    if (buf.readUInt8(117) !== 0x02 || buf.readUInt8(118) !== 0xa1) return null;
    const count = buf.readUInt16BE(123) - 1, options = buf.readUInt8(112);
    return {
      kind: 'data', cid,
      sourceName: buf.toString('utf8', 44, 108).replace(/\0.*$/s, ''),
      priority: buf.readUInt8(108), syncAddress: buf.readUInt16BE(109), sequence: buf.readUInt8(111),
      preview: !!(options & 0x80), terminated: !!(options & 0x40), forceSync: !!(options & 0x20),
      universe: buf.readUInt16BE(113), startCode: buf.readUInt8(125),
      data: new Uint8Array(buf.subarray(126, 126 + Math.max(0, Math.min(512, count)))),
    };
  }
  if (root === 0x00000008 && buf.length >= 45) {
    const fv = buf.readUInt32BE(40);
    if (fv === 0x00000001 && buf.length >= 47) return { kind: 'sync', cid, sequence: buf.readUInt8(44), syncAddress: buf.readUInt16BE(45) };
    if (fv === 0x00000002 && buf.length >= 120 && buf.readUInt32BE(114) === 0x00000001) {
      const n = Math.max(0, Math.floor((Math.min(buf.length, 120 + 1024) - 120) / 2)), universes = [];
      for (let k = 0; k < n; k++) universes.push(buf.readUInt16BE(120 + 2 * k));
      return { kind: 'discovery', cid, sourceName: buf.toString('utf8', 44, 108).replace(/\0.*$/s, ''), page: buf.readUInt8(118), lastPage: buf.readUInt8(119), universes };
    }
  }
  return null;
}

// Universe discovery packet (E1.31 6.4), one page. For tests and for a sender that announces itself.
export function buildDiscoveryPacket({ cid, sourceName, page = 0, lastPage = 0, universes }) {
  const list = [...universes].sort((a, b) => a - b).slice(0, 512);
  const len = 120 + 2 * list.length, buf = Buffer.alloc(len);
  buf.writeUInt16BE(0x0010, 0); ACN_ID.copy(buf, 4);
  buf.writeUInt16BE(0x7000 | (len - 16), 16); buf.writeUInt32BE(0x00000008, 18); cid.copy(buf, 22);
  buf.writeUInt16BE(0x7000 | (len - 38), 38); buf.writeUInt32BE(0x00000002, 40);
  buf.write(String(sourceName).slice(0, 63), 44, 'utf8');
  buf.writeUInt16BE(0x7000 | (len - 112), 112); buf.writeUInt32BE(0x00000001, 114);
  buf.writeUInt8(page, 118); buf.writeUInt8(lastPage, 119);
  list.forEach((u, k) => buf.writeUInt16BE(u, 120 + 2 * k));
  return buf;
}

// Packets per second over the last RATE_WINDOW_MS.
class Rate {
  constructor() { this.t = []; }
  hit(now) { this.t.push(now); if (this.t.length > 400) this.t.splice(0, this.t.length - 400); }
  get(now) { const from = now - RATE_WINDOW_MS; while (this.t.length && this.t[0] < from) this.t.shift(); return Math.round(this.t.length * 10000 / RATE_WINDOW_MS) / 10; }
}

// E1.31 6.7.2: a packet is out of order when its sequence is behind the last by 1..20 (mod 256).
export function outOfOrder(last, seq) {
  if (last == null) return false;
  const d = ((seq - last) << 24) >> 24;   // signed 8-bit difference
  return d <= 0 && d > -20;
}

export class SacnMonitor {
  constructor({ universes = [], ownCid = null, now = () => Date.now(), socket, bind = true, iface, onError = () => {} } = {}) {
    this.now = now;
    this.ownCid = ownCid ? Buffer.from(ownCid).toString('hex') : null;
    this.onError = onError;
    this.iface = iface;
    this.sources = new Map();      // cid -> source
    this.streams = new Map();      // `${cid}:${u}` -> stream
    this.syncs = new Map();        // sync address -> { cid set, packets, rate, last }
    this.watched = new Set();
    this.joined = new Set();
    this.stats = { packets: 0, bad: 0, ignoredOwn: 0, started: now() };
    this.closed = false;
    if (socket) this.sock = socket;
    else if (bind) {
      this.sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.sock.on('error', e => this._err(e));
      this.sock.on('message', (msg, rinfo) => this.ingest(msg, rinfo));
      this.sock.bind(SACN_PORT, () => { this.bound = true; this._join(DISCOVERY_UNIVERSE, DISCOVERY_ADDRESS); for (const u of this.watched) this._join(u); });
    }
    for (const u of universes) this.watch(u);
  }
  _err(e) { this.stats.lastError = e.message; this.onError(e); }
  _join(u, addr = multicastAddress(u)) {
    if (!this.sock?.addMembership || !this.bound || this.joined.has(u)) return;
    try { this.iface ? this.sock.addMembership(addr, this.iface) : this.sock.addMembership(addr); this.joined.add(u); } catch (e) { this._err(e); }
  }
  // Listen to a universe (1..63999). Returns false for one out of range.
  watch(u) {
    u = Number(u);
    if (!Number.isInteger(u) || u < 1 || u > 63999) return false;
    this.watched.add(u); this._join(u);
    return true;
  }
  unwatch(u) {
    u = Number(u);
    if (!this.watched.delete(u)) return;
    if (this.joined.delete(u)) { try { this.sock.dropMembership(multicastAddress(u)); } catch {} }
  }

  // One datagram. rinfo.address is the sender's IP; tap = this box's own output.
  ingest(msg, rinfo = {}, { tap = false } = {}) {
    if (this.closed) return null;
    const p = parseE131(msg);
    const now = this.now();
    if (!p) { this.stats.bad++; return null; }
    const own = this.ownCid && p.cid === this.ownCid;
    if (own && !tap) {
      // Our own stream, heard on the wire: proof it reaches the network. Counted once, from the tap.
      const s = this.sources.get(p.cid); if (s) s.wireAt = now;
      this.stats.ignoredOwn++;
      return p;
    }
    this.stats.packets++;
    const s = this._source(p, rinfo, now, own, tap);
    if (p.kind === 'discovery') {
      if (p.page === 0) s.discoveryNext = new Set();
      (s.discoveryNext ||= new Set()); for (const u of p.universes) s.discoveryNext.add(u);
      if (p.page >= p.lastPage) { s.discovered = [...s.discoveryNext].sort((a, b) => a - b); s.discoveryNext = null; s.discoveryAt = now; }
      return p;
    }
    if (p.kind === 'sync') {
      const y = this.syncs.get(p.syncAddress) || { address: p.syncAddress, cids: new Set(), packets: 0, rate: new Rate(), last: 0 };
      y.cids.add(p.cid); y.packets++; y.rate.hit(now); y.last = now; this.syncs.set(p.syncAddress, y);
      s.syncPackets++;
      return p;
    }
    const key = `${p.cid}:${p.universe}`;
    const t = this.streams.get(key) || { cid: p.cid, universe: p.universe, packets: 0, seqErrors: 0, rate: new Rate(), seq: null, first: now };
    if (outOfOrder(t.seq, p.sequence)) { t.seqErrors++; s.seqErrors++; }
    else t.seq = p.sequence;
    t.packets++; t.rate.hit(now); t.last = now;
    t.preview = p.preview; t.syncAddress = p.syncAddress; t.terminated = p.terminated;
    if (p.startCode === 0x00) { t.priority = p.priority; t.data = p.data; t.slots = p.data.length; t.dataAt = now; }
    else if (p.startCode === 0xdd) { t.pap = p.data; t.papAt = now; }
    else { t.other = (t.other || 0) + 1; t.otherCode = p.startCode; }
    this.streams.set(key, t);
    s.universes.add(p.universe);
    return p;
  }
  _source(p, rinfo, now, own, tap) {
    let s = this.sources.get(p.cid);
    if (!s) { s = { cid: p.cid, name: '', ip: '', first: now, last: 0, packets: 0, seqErrors: 0, syncPackets: 0, rate: new Rate(), universes: new Set(), own: !!own }; this.sources.set(p.cid, s); }
    if (p.sourceName != null) s.name = p.sourceName;
    s.ip = tap ? (s.ip && s.ip !== 'THIS BOX' ? s.ip : 'THIS BOX') : (rinfo.address || s.ip);
    s.last = now; s.packets++; s.rate.hit(now);
    return s;
  }

  // Forget sources and streams silent for DROP_MS.
  prune() {
    const now = this.now();
    for (const [k, t] of this.streams) if (now - t.last > DROP_MS) this.streams.delete(k);
    for (const [k, s] of this.sources) if (now - s.last > DROP_MS) this.sources.delete(k);
    for (const [k, y] of this.syncs) if (now - y.last > DROP_MS) this.syncs.delete(k);
  }

  // Live streams for one universe: data seen within LOSS_MS, not terminated, not preview.
  live(u) {
    const now = this.now(), out = [];
    for (const t of this.streams.values()) if (t.universe === u && t.data && !t.terminated && !t.preview && now - t.dataAt <= LOSS_MS) out.push(t);
    return out;
  }

  // What a receiver following E1.31 makes of a universe: per slot, the highest priority (per-address priority
  // where the source sends 0xDD, else its universe priority; 0 in a PAP = the source doesn't drive that slot),
  // then HTP between sources at that priority. winner[k] indexes into sources (-1: no one).
  merge(u) {
    const live = this.live(u), now = this.now();
    const levels = new Uint8Array(512), prio = new Uint8Array(512), winner = new Int16Array(512).fill(-1);
    live.forEach((t, i) => {
      const pap = t.pap && now - t.papAt <= LOSS_MS ? t.pap : null;
      for (let k = 0; k < t.data.length; k++) {
        const pr = pap ? pap[k] ?? 0 : t.priority;
        if (pap && pr === 0) continue;
        const v = t.data[k];
        if (winner[k] < 0 || pr > prio[k] || (pr === prio[k] && v > levels[k])) { prio[k] = pr; levels[k] = v; winner[k] = i; }
      }
    });
    return { sources: live.map(t => t.cid), levels, prio, winner };
  }

  // A snapshot for the page: every source, every universe, and the selected universe's slots.
  snapshot({ universe = null } = {}) {
    this.prune();
    const now = this.now();
    const sources = [...this.sources.values()].map(s => ({
      cid: s.cid, name: s.name, ip: s.ip, own: s.own, onWire: s.own ? (s.wireAt ? now - s.wireAt <= LOSS_MS : false) : null,
      pps: s.rate.get(now), packets: s.packets, seqErrors: s.seqErrors, syncPackets: s.syncPackets,
      universes: [...s.universes].sort((a, b) => a - b), discovered: s.discovered || null,
      first: s.first, ageMs: now - s.last, online: now - s.last <= LOSS_MS,
    })).sort((a, b) => (b.own - a.own) || a.name.localeCompare(b.name) || a.cid.localeCompare(b.cid));
    const byU = new Map();
    for (const t of this.streams.values()) { if (!byU.has(t.universe)) byU.set(t.universe, []); byU.get(t.universe).push(t); }
    const discoveredOnly = new Set();
    for (const s of this.sources.values()) for (const u of s.discovered || []) if (!byU.has(u)) discoveredOnly.add(u);
    const universes = [...new Set([...byU.keys(), ...this.watched, ...discoveredOnly])].sort((a, b) => a - b).map(u => {
      const ts = byU.get(u) || [], live = ts.filter(t => t.data && !t.terminated && !t.preview && now - t.dataAt <= LOSS_MS);
      const top = live.reduce((m, t) => Math.max(m, t.priority ?? 0), 0);
      return {
        universe: u, watched: this.watched.has(u), joined: this.joined.has(u),
        sources: ts.map(t => ({ cid: t.cid, name: this.sources.get(t.cid)?.name || '', priority: t.priority ?? null, pap: !!(t.pap && now - t.papAt <= LOSS_MS),
          pps: t.rate.get(now), packets: t.packets, seqErrors: t.seqErrors, sync: t.syncAddress || 0, preview: !!t.preview, terminated: !!t.terminated,
          slots: t.slots || 0, otherStartCode: t.otherCode ?? null, ageMs: now - t.last, live: live.includes(t) })),
        live: live.length, topPriority: live.length ? top : null,
        contention: live.filter(t => (t.priority ?? 0) === top).length > 1,
        pps: Math.round(ts.reduce((a, t) => a + t.rate.get(now), 0) * 10) / 10,
        discoveredBy: [...this.sources.values()].filter(s => s.discovered?.includes(u)).map(s => s.cid),
      };
    });
    const syncs = [...this.syncs.values()].map(y => ({ address: y.address, sources: [...y.cids], pps: y.rate.get(now), packets: y.packets, ageMs: now - y.last }));
    const out = { at: now, uptimeMs: now - this.stats.started, packets: this.stats.packets, bad: this.stats.bad, lastError: this.stats.lastError || null,
      listening: !!this.bound, sources, universes, syncs };
    if (universe != null) {
      const m = this.merge(Number(universe));
      out.slots = { universe: Number(universe), sources: m.sources, levels: Buffer.from(m.levels).toString('base64'), prio: Buffer.from(m.prio).toString('base64'),
        winner: Buffer.from(new Uint8Array(m.winner.map(w => (w < 0 ? 255 : w)))).toString('base64') };
    }
    return out;
  }
  close() {
    this.closed = true;
    try { this.sock?.close?.(); } catch {}
  }
}
