// QLX look engine: from resolved parameters to DMX frames, and a fixed-rate sACN output loop.
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { renderFixture } from './profile.js';
import { buildPacket, buildSyncPacket, multicastAddress, SACN_PORT } from '../sacn.js';

// Trim: intensity is a scale in % (90 = this fixture runs at 90 % of what the look asks); any other parameter
// is an offset in its own units (cct: -200 = 200 K warmer).
export function applyTrim(values, trim) {
  if (!trim || !Object.keys(trim).length) return values;
  const v = { ...values };
  for (const [p, t] of Object.entries(trim)) {
    if (v[p] == null) continue;
    v[p] = p === 'intensity' ? v[p] * t / 100 : v[p] + t;
  }
  return v;
}

// Dimmer curve on intensity (0..100 in and out), the last thing before the profile writes DMX: after the
// grand master, safe and trim. linear | s | square | log, or custom [in, out] points (see curveProblem in show.js).
export function applyCurve(curve, x) {
  if (curve == null || curve === 'linear') return x;
  const v = Math.max(0, Math.min(100, x)) / 100;
  switch (curve) {
    case 's': return 100 * v * v * (3 - 2 * v);
    case 'square': return 100 * v * v;
    case 'log': return 100 * Math.log10(1 + 9 * v);
  }
  if (!Array.isArray(curve) || curve.length < 2) return x;
  const c = curve, xv = v * 100;
  if (xv >= c[c.length - 1][0]) return c[c.length - 1][1];  // at or past the last point (a step at 100 lands here)
  if (xv < c[0][0]) return c[0][1];
  for (let k = 1; k < c.length; k++) {
    const [a0, b0] = c[k - 1], [a1, b1] = c[k];
    if (xv < a1) return a1 === a0 ? b1 : b0 + (b1 - b0) * (xv - a0) / (a1 - a0);
  }
  return c[c.length - 1][1];
}

export function shapeFixture(values, F) {
  const v = applyTrim(values, F.trim);
  if (v.intensity != null && F.curve && F.curve !== 'linear') return { ...v, intensity: applyCurve(F.curve, v.intensity) };
  return v;
}

// { universe: Uint8Array(512) } for every universe a space owns (unpatched slots stay 0).
export function spaceFrames(show, S, resolved) {
  const out = {};
  for (const u of Object.keys(S.universes)) out[u] = new Uint8Array(512);
  for (const id of S.fixtures) {
    const F = show.fixtures[id];
    const v = shapeFixture(resolved[id] || {}, F);
    renderFixture(F.mode, v, out[F.universe], F.address);
    for (const A of F.also || []) renderFixture(F.mode, v, out[A.universe], A.address);
  }
  return out;
}

export function allFrames(show, resolvedAll) {
  const out = {};
  for (const S of Object.values(show.spaces)) out[S.id] = spaceFrames(show, S, resolvedAll[S.id] || {});
  return out;
}

// Unicast targets: "10.0.0.5" (every universe), or a list, each IP optionally followed by @universes:
//   10.0.0.5,10.0.0.6@3,10.0.0.7@4-6+9
// gives [{ ip, universes: Set | null }]. null means every universe. Throws on a bad entry, so a typo stops the start
// instead of quietly sending a universe nowhere.
export function parseUnicast(spec) {
  if (spec == null || spec === '' || spec === true) return null;
  const list = Array.isArray(spec) ? spec : String(spec).split(',');
  const targets = [];
  for (const raw of list) {
    const e = String(raw).trim();
    if (!e) continue;
    const [ip, us, extra] = e.split('@');
    const parts = ip.split('.');
    if (extra != null || parts.length !== 4 || !parts.every(p => /^\d{1,3}$/.test(p) && +p <= 255)) throw new Error(`--unicast: "${e}" is not an IPv4 address (optionally @universes, e.g. 10.0.0.7@4-6+9)`);
    let universes = null;
    if (us != null) {
      universes = new Set();
      for (const r of us.split('+')) {
        const m = /^(\d+)(?:-(\d+))?$/.exec(r.trim());
        if (!m || +m[1] < 1 || +(m[2] ?? m[1]) > 63999 || +(m[2] ?? m[1]) < +m[1]) throw new Error(`--unicast: bad universe "${r}" in "${e}"`);
        for (let u = +m[1]; u <= +(m[2] ?? m[1]); u++) universes.add(u);
      }
    }
    targets.push({ ip, universes });
  }
  return targets.length ? targets : null;
}

// Sends every owned universe at a fixed rate (sACN receivers expect a steady stream; a backup takes over on
// silence, not on a stale value). A space with "sync" tags its universes with that sync address and sends one
// sync packet after them, so the main studio's four universes change on the same frame.
export class SacnOutput {
  constructor({ show, frame, sourceName, unicast = null, iface, socket = null, onError = () => {}, onPacket = null }) {
    this.show = show;
    this.frame = frame;            // () => allFrames(...) for "now"
    this.sourceName = sourceName || show.output.sourceName;
    this.targets = parseUnicast(unicast);   // null = multicast
    this.unicast = this.targets ? this.targets.map(t => t.universes ? `${t.ip}@${[...t.universes].join('+')}` : t.ip).join(',') : null;
    this.cid = crypto.randomBytes(16);
    this.seq = {};
    this.syncSeq = {};
    this.stats = { frames: 0, packets: 0, errors: 0, lastError: null };
    this.onError = onError;
    this.onPacket = onPacket;   // (buf) => {}: every packet as sent (the sACN monitor's view of this box's own output)
    this.last = null;
    if (socket) this.sock = socket;
    else {
      this.sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.sock.on('error', e => this._err(e));
      this.sock.bind(() => { try { this.sock.setMulticastTTL(8); if (iface) this.sock.setMulticastInterface(iface); } catch (e) { this._err(e); } });
    }
  }
  _err(e) { this.stats.errors++; this.stats.lastError = e.message; this.onError(e); }
  // u: the universe (or sync address) for multicast; universes: which universes the packet is about, to pick unicast
  // targets (a sync packet goes to every target that gets one of its space's universes).
  _send(buf, u, universes = [u]) {
    if (this.onPacket) { try { this.onPacket(buf); } catch {} }
    // A universe no unicast target takes stays on multicast, so receivers can move to unicast one at a time.
    const to = this.targets ? this.targets.filter(t => !t.universes || universes.some(x => t.universes.has(x))).map(t => t.ip) : [];
    if (!this.targets || universes.some(x => this._mc.has(x))) to.push(multicastAddress(u));
    for (const ip of to) this.sock.send(buf, SACN_PORT, ip, e => { if (e) this._err(e); else this.stats.packets++; });
  }
  // Show universes no unicast target receives: they go out multicast (empty with no --unicast).
  _refreshMulticast() { this._mc = new Set(this.unsent()); }   // once a frame: the patch can change while running
  unsent() {
    if (!this.targets) return [];
    const all = [...new Set(Object.values(this.show.spaces).flatMap(S => Object.keys(S.universes).map(Number)))];
    return all.filter(u => !this.targets.some(t => !t.universes || t.universes.has(u))).sort((a, b) => a - b);
  }
  // One output frame: every universe of every space, then sync packets.
  tick() {
    const frames = this.frame();
    this.last = frames;
    this._refreshMulticast();
    this.stats.frames++;
    for (const S of Object.values(this.show.spaces)) {
      const sync = S.sync || 0;
      for (const [u, data] of Object.entries(frames[S.id] || {})) {
        this.seq[u] = ((this.seq[u] ?? -1) + 1) & 0xff;
        this._send(buildPacket({ cid: this.cid, sourceName: this.sourceName, priority: S.universes[u].priority, sequence: this.seq[u], universe: +u, data, syncAddress: sync }), +u);
      }
      if (sync) {
        this.syncSeq[sync] = ((this.syncSeq[sync] ?? -1) + 1) & 0xff;
        this._send(buildSyncPacket({ cid: this.cid, sequence: this.syncSeq[sync], syncAddress: sync }), sync, Object.keys(frames[S.id] || {}).map(Number));
      }
    }
    return frames;
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { try { this.tick(); } catch (e) { this._err(e); } }, Math.round(1000 / this.show.output.rateHz));
  }
  // Stream terminated, three times (E1.31 6.2.6), so a backup takes over at once.
  stop() {
    clearInterval(this.timer); this.timer = null;
    this._refreshMulticast();
    for (const S of Object.values(this.show.spaces)) for (const u of Object.keys(S.universes)) {
      const pkt = buildPacket({ cid: this.cid, sourceName: this.sourceName, priority: S.universes[u].priority, sequence: ((this.seq[u] ?? 0) + 1) & 0xff, universe: +u, data: new Uint8Array(512), terminated: true });
      for (let i = 0; i < 3; i++) this._send(pkt, +u);
    }
  }
  close() { this.stop(); setTimeout(() => { try { this.sock.close(); } catch {} }, 100); }
}
