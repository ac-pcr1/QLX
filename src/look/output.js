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

// { universe: Uint8Array(512) } for every universe a space owns (unpatched slots stay 0).
export function spaceFrames(show, S, resolved) {
  const out = {};
  for (const u of Object.keys(S.universes)) out[u] = new Uint8Array(512);
  for (const id of S.fixtures) {
    const F = show.fixtures[id];
    const v = applyTrim(resolved[id] || {}, F.trim);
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

// Sends every owned universe at a fixed rate (sACN receivers expect a steady stream; a backup takes over on
// silence, not on a stale value). A space with "sync" tags its universes with that sync address and sends one
// sync packet after them, so the main studio's four universes change on the same frame.
export class SacnOutput {
  constructor({ show, frame, sourceName, unicast = null, iface, socket = null, onError = () => {} }) {
    this.show = show;
    this.frame = frame;            // () => allFrames(...) for "now"
    this.sourceName = sourceName || show.output.sourceName;
    this.unicast = unicast;
    this.cid = crypto.randomBytes(16);
    this.seq = {};
    this.syncSeq = {};
    this.stats = { frames: 0, packets: 0, errors: 0, lastError: null };
    this.onError = onError;
    this.last = null;
    if (socket) this.sock = socket;
    else {
      this.sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.sock.on('error', e => this._err(e));
      this.sock.bind(() => { try { this.sock.setMulticastTTL(8); if (iface) this.sock.setMulticastInterface(iface); } catch (e) { this._err(e); } });
    }
  }
  _err(e) { this.stats.errors++; this.stats.lastError = e.message; this.onError(e); }
  _send(buf, u) {
    this.sock.send(buf, SACN_PORT, this.unicast || multicastAddress(u), e => { if (e) this._err(e); else this.stats.packets++; });
  }
  // One output frame: every universe of every space, then sync packets.
  tick() {
    const frames = this.frame();
    this.last = frames;
    this.stats.frames++;
    for (const S of Object.values(this.show.spaces)) {
      const sync = S.sync || 0;
      for (const [u, data] of Object.entries(frames[S.id] || {})) {
        this.seq[u] = ((this.seq[u] ?? -1) + 1) & 0xff;
        this._send(buildPacket({ cid: this.cid, sourceName: this.sourceName, priority: S.universes[u].priority, sequence: this.seq[u], universe: +u, data, syncAddress: sync }), +u);
      }
      if (sync) {
        this.syncSeq[sync] = ((this.syncSeq[sync] ?? -1) + 1) & 0xff;
        this._send(buildSyncPacket({ cid: this.cid, sequence: this.syncSeq[sync], syncAddress: sync }), sync);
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
    for (const S of Object.values(this.show.spaces)) for (const u of Object.keys(S.universes)) {
      const pkt = buildPacket({ cid: this.cid, sourceName: this.sourceName, priority: S.universes[u].priority, sequence: ((this.seq[u] ?? 0) + 1) & 0xff, universe: +u, data: new Uint8Array(512), terminated: true });
      for (let i = 0; i < 3; i++) this._send(pkt, +u);
    }
  }
  close() { this.stop(); setTimeout(() => { try { this.sock.close(); } catch {} }, 100); }
}
