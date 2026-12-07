// QLX look engine: turn a station file's spaces (the existing engine's format) into a show file, so a space
// can run headless on the look engine today. Pure JavaScript, no Node imports.
//
// How things map (AC 2026-12-06: base looks are absolute against home; Layer looks become overlays):
//   fixtureTypes (Eos-style)            -> profiles (one mode, "std")
//   fixtures [ch, type, u, addr, label] -> fixtures, id = the Eos channel number
//   addresses no fixture covers         -> a one-channel dimmer each ("d<u>.<addr>"), so nothing is lost
//   groups { u, ch: "1-3,6" }           -> groups of the fixtures those addresses belong to
//   looks with base: true (or no layer) -> base looks; "then" becomes a trigger list (look, then its overlays).
//                                         A base look on a named layer (e.g. talent) releases that exclusive
//                                         overlay group on TAKE — the old talent layer.
//   looks with a layer and no base      -> overlays, exclusive per layer (talent: couch / weekend; scenic: set /
//                                         ATG), so one of that layer sits over the base at a time
//   workLights group                    -> the space's safe values (intensity 100)
//   CCT fixture types, a CCT master     -> a home palette per space ("<space>.home"), by type, to tune
//   levels are DMX percent per address  -> parameters in physical units through each slot's range
//   chases                              -> chase FX, one at a time per space, run time and return fade kept
// Not carried yet: on-air triggers, Companion CC triggers, sensors, subs.
import { normMode, eosParam } from './profile.js';
import { EMITTERS as EMIT } from './params.js';
import { parseChannels } from '../engine.js';

const fadeTiming = f => {
  if (f == null) return null;
  if (typeof f === 'number') return { intensity: f, color: f, other: f };
  const m = String(f).match(/^\s*(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?/);
  if (!m) return null;
  const up = +m[1], down = m[2] != null ? +m[2] : up;
  return { intensity: up === down ? up : { up, down }, color: Math.max(up, down), other: Math.max(up, down) };
};

// Physical value for a slot from a DMX percentage (what the station files store).
function fromPercent(slot, pct) {
  return slot.min + (Math.max(0, Math.min(100, pct)) / 100) * (slot.max - slot.min);
}

export function showFromStation(config, { spaces: want = null, name = null } = {}) {
  const report = [];
  const show = { qlx: 1, name: name || `${config.station?.name || config.station?.id || 'Station'} (imported)`,
    output: { rateHz: 40, sourceName: config.controller?.sacn?.sourceName || 'QLX', priority: 150 },
    spaces: {}, profiles: { dimmer: { name: 'Dimmer', modes: { std: { footprint: 1, slots: [{ param: 'intensity', ch: 1 }] } } } },
    fixtures: {}, groups: {}, presets: {}, looks: {}, overlays: {}, fx: {}, triggers: { gpi: {}, rosstalk: {}, closures: {} } };
  const kind = {}; // look id -> 'look' | 'overlay' | 'safe'
  const thenOf = {};
  const lid = (sid, n) => `${sid}.${n}`;

  for (const s of config.spaces || []) {
    if (want && !want.includes(s.id)) continue;
    const universes = s.universes ? Object.keys(s.universes).map(Number) : [];
    if (s.universe != null && !universes.includes(+s.universe)) universes.push(+s.universe);
    for (const g of Object.values(s.groups || {})) if (g.u != null && !universes.includes(+g.u)) universes.push(+g.u);
    universes.sort((a, b) => a - b);
    const S = show.spaces[s.id] = { name: s.name || s.id, universes: Object.fromEntries(universes.map(u => [u, { priority: s.priority ?? 150 }])),
      ...(universes.length > 1 ? { sync: universes[0] } : {}), fade: { intensity: 3, color: 3, other: 3 } };

    // Profiles and fixtures
    const byAddr = new Map(); // "u/a" -> { id, slot, coarse: bool }
    for (const [tid, t] of Object.entries(s.fixtureTypes || {})) {
      const pid = `${s.id}.${tid}`;
      const r = normMode(t, `type ${tid}`);
      if (r.errors.length) { report.push(`Space ${s.id}: type ${tid} (${t.model}) left out: ${r.errors[0]}`); continue; }
      show.profiles[pid] = { name: t.model || tid, modes: { std: { footprint: t.footprint, params: t.params, ...(t.cct ? { cct: t.cct } : {}), ...(t.ranges ? { ranges: t.ranges } : {}) } } };
    }
    const addFixture = (id, profile, u, a, label) => {
      const mode = profile === 'dimmer' ? normMode(show.profiles.dimmer.modes.std).mode : normMode(show.profiles[profile].modes.std).mode;
      for (let i = 0; i < mode.footprint; i++) if (byAddr.has(`${u}/${a + i}`)) { report.push(`Space ${s.id}: fixture ${id} at ${u}/${a} overlaps ${byAddr.get(`${u}/${a + i}`).id}; left out`); return false; }
      show.fixtures[id] = { label: label || id, profile, mode: 'std', space: s.id, universe: u, address: a };
      for (const sl of mode.slots) {
        byAddr.set(`${u}/${a + sl.ch - 1}`, { id, slot: sl, coarse: true });
        if (sl.bits === 16) byAddr.set(`${u}/${a + sl.fine - 1}`, { id, slot: sl, coarse: false });
      }
      for (let i = 0; i < mode.footprint; i++) if (!byAddr.has(`${u}/${a + i}`)) byAddr.set(`${u}/${a + i}`, { id, slot: null });
      return true;
    };
    for (const [ch, type, u, a, label] of s.fixtures || []) {
      const pid = `${s.id}.${type}`;
      if (!show.profiles[pid]) { report.push(`Space ${s.id}: fixture ${ch} has no usable type ${type}; left out`); continue; }
      if (!S.universes[u]) S.universes[u] = { priority: s.priority ?? 150 };
      addFixture(String(ch), pid, +u, +a, label);
    }
    // Any address a group or look names that no fixture covers becomes a dimmer.
    let dimmers = 0;
    const ensure = key => {
      if (byAddr.has(key)) return byAddr.get(key);
      const [u, a] = key.split('/').map(Number);
      if (!S.universes[u]) S.universes[u] = { priority: s.priority ?? 150 };
      addFixture(`d${u}.${a}`, 'dimmer', u, a); dimmers++;
      return byAddr.get(key);
    };
    const groupAddrs = g => parseChannels(g.ch).map(c => `${g.u ?? s.universe ?? universes[0]}/${c}`);
    // Groups keep their Eos number (decimals too: 60.1). Station groups that share one Eos number are one Eos group
    // the station file split per universe ("400s_u2", "400s_u3"); they come back together as one group of those
    // channels, whatever universe each is on (AC, 12-06). gref maps every station group name to its show group id.
    const gref = {};
    const gidOf = g => gref[g] ?? `${s.id}.${g}`;
    const byEos = new Map();
    for (const [gid, g] of Object.entries(s.groups || {})) {
      const n = typeof g.eos === 'number' && g.eos > 0 ? g.eos : null;
      if (n == null) byEos.set(`name:${gid}`, [gid]); else byEos.set(n, [...(byEos.get(n) || []), gid]);
    }
    const stem = s => String(s).replace(/_u\d+$/i, '').replace(/\s*\((universe|u)\s*\d+\)\s*$/i, '').trim();
    for (const [n, gids] of byEos) {
      const eos = typeof n === 'number' ? n : null;
      const first = s.groups[gids[0]];
      let gid = gids[0], name = first.label || gids[0];
      if (gids.length > 1) {
        const st = stem(gids[0]);
        gid = st && !s.groups[st] && !show.groups[`${s.id}.${st}`] && gids.every(x => stem(x) === st) ? st : gids[0];
        name = stem(first.label || gids[0]) || name;
        report.push(`Space ${s.id}: groups ${gids.join(', ')} share Eos group ${eos}; merged as ${s.id}.${gid}`);
      }
      const members = [...new Set(gids.flatMap(x => groupAddrs(s.groups[x])).map(k => ensure(k)?.id).filter(Boolean))];
      show.groups[`${s.id}.${gid}`] = { name, ...(eos != null ? { number: eos } : {}), members };
      for (const x of gids) gref[x] = `${s.id}.${gid}`;
    }
    for (const L of Object.values(s.looks || {})) for (const k of Object.keys(L.channels || {})) ensure(k);
    for (const c of Object.values(s.chases || {})) for (const st of c?.steps || []) for (const k of Object.keys(st.channels || {})) ensure(k);
    if (dimmers) report.push(`Space ${s.id}: ${dimmers} address${dimmers > 1 ? 'es' : ''} with no fixture became one-channel dimmers`);

    // Home palette, as in Eos: each variable-CCT fixture type rests at a white setpoint. The station files hold
    // no measured setpoints, so every type starts at the space's CCT default (5600 K) for someone to tune in the
    // palette, by type and then per fixture. A space-wide CCT master drives plain CCT channels: they rest at its
    // default level the same way, lit or not.
    {
      const white = s.cct?.default ?? 5600, profiles = {}, values = {};
      for (const pid of new Set(Object.values(show.fixtures).filter(F => F.space === s.id).map(F => F.profile))) {
        const m = normMode(show.profiles[pid].modes.std).mode;
        if (m && (m.bicolour || m.slots.some(x => x.param === 'cct'))) profiles[pid] = { cct: white };
      }
      if (s.cct && show.groups[gidOf(s.cct.group)]) {
        const c = s.cct, pct = (white - (c.min ?? 2700)) / ((c.max ?? 6500) - (c.min ?? 2700)) * 100;
        values[gidOf(c.group)] = { intensity: Math.round(pct * 100) / 100 };
        report.push(`Space ${s.id}: CCT master channels rest at ${white} K through the home palette (no CCT master command yet)`);
      }
      if (Object.keys(profiles).length || Object.keys(values).length) {
        show.presets[`${s.id}.home`] = { name: `${S.name} home`, ...(Object.keys(profiles).length ? { profiles } : {}), ...(Object.keys(values).length ? { values } : {}) };
        S.homePalette = `${s.id}.home`;
        if (Object.keys(profiles).length) report.push(`Space ${s.id}: home palette ${s.id}.home rests ${Object.keys(profiles).length} CCT fixture type(s) at ${white} K; put measured setpoints there`);
      }
    }

    // Eos palettes (CP colour, IP intensity, PR preset) as numbered palettes, as on the console: values per fixture
    // (or per fixture type for by-type palettes), each Eos parameter turned from DMX percent into the slot's units.
    {
      const KIND = { cp: 'color', ip: 'intensity', pr: 'all' };
      let n = 0;
      const valuesFor = (pid, o) => {
        const slots = normMode(show.profiles[pid]?.modes.std || {}).mode?.slots || [];
        const out = {};
        for (const [name, pct] of Object.entries(o || {})) {
          if (typeof pct !== 'number') continue;
          if (name === '_level') { out.intensity = Math.round(pct * 10) / 10; continue; }
          const p = eosParam(name), slot = slots.find(x => x.param === p);
          if (slot && slot.min != null && slot.max != null) out[p] = Math.round(fromPercent(slot, pct) * 1000) / 1000;
          else if (p === 'intensity') out.intensity = Math.round(pct * 10) / 10;
        }
        return out;
      };
      for (const [kind, list] of Object.entries(s.palettes || {})) {
        if (!KIND[kind]) continue;
        for (const [num, P] of Object.entries(list || {})) {
          const values = {}, profiles = {};
          for (const [chan, o] of Object.entries(P.byFixture || {})) {
            const F = show.fixtures[String(chan)]; if (!F) continue;
            const v = valuesFor(F.profile, o); if (Object.keys(v).length) values[String(chan)] = v;
          }
          for (const [tid, o] of Object.entries(P.byType || {})) {
            const pid = `${s.id}.${tid}`; if (!show.profiles[pid]) continue;
            const v = valuesFor(pid, o); if (Object.keys(v).length) profiles[pid] = v;
          }
          if (!Object.keys(values).length && !Object.keys(profiles).length) continue;
          const whole = Number.isInteger(Number(num)) && Number(num) > 0;
          show.presets[`${s.id}.${kind}${String(num).replace('.', '_')}`] = { name: P.label || `${kind.toUpperCase()} ${num}`, palette: KIND[kind],
            ...(whole ? { number: Number(num) } : {}), ...(Object.keys(values).length ? { values } : {}), ...(Object.keys(profiles).length ? { profiles } : {}) };
          n++;
        }
      }
      if (n) report.push(`Space ${s.id}: ${n} Eos palette${n > 1 ? 's' : ''} carried over (CP colour, IP intensity, PR all)`);
    }

    // Safe: the work lights group at full.
    const wl = s.workLights?.group;
    if (wl && show.groups[gidOf(wl)]) S.safe = { [gidOf(wl)]: { intensity: 100 } };

    // Looks: base:true (or no layer) = base looks; a named layer without base = overlay on that exclusive group
    // (the old talent layer: couch / weekend sit over Morning etc. without blacking out the rest).
    const looks = Object.entries(s.looks || {});
    // Station levels (DMX percent per address, and group levels) as a show-file set block.
    const toSet = (channels, groups, where) => {
      const set = {};
      for (const [k, pct] of Object.entries(channels || {})) {
        const at = byAddr.get(k);
        if (!at?.slot || !at.coarse) continue;
        let p = pct;
        if (at.slot.bits === 16) { // coarse and fine together, as stored
          const [u] = k.split('/'), fineKey = `${u}/${show.fixtures[at.id].address + at.slot.fine - 1}`;
          const c = Math.round(pct * 2.55), f = Math.round((channels[fineKey] ?? 0) * 2.55);
          p = ((c << 8) + f) / 655.35;
        }
        (set[at.id] ||= {})[at.slot.param] = Math.round(fromPercent(at.slot, p) * 1000) / 1000;
      }
      // Station levels are raw DMX: a unit with no dimmer channel shows its emitters as stored, so it sits at
      // full virtual intensity in the show file.
      for (const [id, ps] of Object.entries(set)) {
        const slots = normMode(show.profiles[show.fixtures[id].profile].modes.std).mode.slots;
        if (!slots.some(x => x.param === 'intensity') && EMIT.some(p => ps[p] != null) && ps.intensity == null) ps.intensity = 100;
      }
      for (const [g, pct] of Object.entries(groups || {})) {
        if (!show.groups[gidOf(g)]) { report.push(`Space ${s.id}, ${where}: group ${g} unknown; left out`); continue; }
        if (g === wl) continue;
        const k = gidOf(g);
        if (set[k] && set[k].intensity !== pct) report.push(`Space ${s.id}, ${where}: merged group ${k} was at ${set[k].intensity} and ${pct} per universe; kept ${pct}`);
        set[k] = { intensity: pct };
      }
      return set;
    };
    for (const [n, L] of looks) {
      const set = toSet(L.channels, L.groups, `look ${n}`);
      // Work lights held at 0 in every look (inLooks "off"): they come up only with SAFE.
      if (s.workLights?.inLooks === 'off' && show.groups[gidOf(wl)]) {
        for (const f of show.groups[gidOf(wl)].members) if (set[f]) { delete set[f].intensity; if (!Object.keys(set[f]).length) delete set[f]; }
        set[gidOf(wl)] = { intensity: 0 };
      }
      const isWork = L.layer === 'work' || n === 'work';
      const timing = fadeTiming(L.fade);
      if (isWork) {
        // The work light is SAFE. With no work-lights group, the work look's levels become the space's safe
        // values; SAFE puts them on top of whatever look is up (the existing engine showed the work look alone).
        if (!S.safe && Object.keys(set).length) {
          S.safe = set;
          report.push(`Space ${s.id}: look ${n} became the SAFE (work light) values; SAFE now lifts them over the look that is up instead of replacing it`);
        }
        kind[lid(s.id, n)] = 'safe';
        continue;
      }
      // Talent / scenic layer without base: overlay on the base look (exclusive per layer), as the Eos macros did.
      if (L.layer && !L.base) {
        show.overlays[lid(s.id, n)] = { name: L.label || n, space: s.id, priority: 1, merge: 'ltp',
          in: timing?.intensity?.up ?? timing?.intensity ?? 0,
          out: timing?.intensity?.down ?? timing?.intensity ?? 0, exclusive: `${s.id}.${L.layer}`, set };
        kind[lid(s.id, n)] = 'overlay';
      } else {
        const excl = L.layer ? [`${s.id}.${L.layer}`] : null;
        show.looks[lid(s.id, n)] = { name: L.label || n, space: s.id, ...(timing ? { timing } : {}), set,
          ...(excl ? { releaseExclusive: excl } : {}) };
        kind[lid(s.id, n)] = 'look';
      }
      if (Array.isArray(L.then)) thenOf[lid(s.id, n)] = L.then.map(t => lid(s.id, t));
    }
    // Chases (the "hits" bank) become chase FX: each step a set block, its length fade + hold, crossfading for its
    // fade; spread 0, so the whole rig moves together as before. One at a time per space (exclusive), run time and
    // return fade kept. A look taken while one runs no longer stops it: FX are a layer (control model, 12-05).
    for (const [n, c] of Object.entries(s.chases || {})) {
      if (n.startsWith('_') || !c?.steps?.length) continue;
      const steps = c.steps.map((st, i) => {
        const len = (st.fade ?? 0) + (st.hold ?? 0) || 0.1;
        return { set: toSet(st.channels, st.groups, `chase ${n} step ${i + 1}`), weight: Math.round(len * 1000) / 1000,
          ...(st.fade ? { fade: Math.round(st.fade / len * 1000) / 10 } : {}) };
      }).filter(st => Object.keys(st.set).length);
      if (!steps.length) { report.push(`Space ${s.id}: chase ${n} has no levels; left out`); continue; }
      show.fx[lid(s.id, n)] = { name: c.label || n, space: s.id, type: 'chase', exclusive: `${s.id}.chases`, steps,
        period: Math.round(steps.reduce((a, st) => a + st.weight, 0) * 1000) / 1000,
        ...(c.loop ? {} : { duration: c.runSec ?? 20 }), out: c.returnFadeSec ?? 0 };
    }
    if (Object.keys(s.chases || {}).filter(k => !k.startsWith('_')).length) report.push(`Space ${s.id}: chases became chase FX; a look taken while one runs now leaves it running`);
  }

  // Triggers
  const cmdFor = (a, where) => {
    if (!a || typeof a !== 'object') return null;
    if (a.panic) return want && a.panic !== 'all' && !want.includes(a.panic) ? null : { op: 'panic', space: a.panic };
    if (a.release) return want && a.release !== 'all' && !want.includes(a.release) ? null : { op: 'release', space: a.release };
    if (a.space && want && !want.includes(a.space)) return null;
    if (a.space && a.look) {
      const id = lid(a.space, a.look);
      const k = kind[id];
      if (k === 'overlay') return { op: 'overlay', space: a.space, overlay: id, on: true };
      if (k === 'safe') return { op: 'panic', space: a.space };
      if (k !== 'look') { report.push(`${where}: look ${a.look} not imported`); return null; }
      // A talent base look takes out talent overlays first (as the old talent layer / Eos macros did).
      const clears = [];
      for (const g of show.looks[id].releaseExclusive || []) {
        for (const [oid, O] of Object.entries(show.overlays)) {
          if (O.space === a.space && O.exclusive === g) clears.push({ op: 'overlay', space: a.space, overlay: oid, on: false });
        }
      }
      const then = (thenOf[id] || []).filter(t => kind[t] === 'overlay').map(t => ({ op: 'overlay', space: a.space, overlay: t, on: true }));
      const cmds = [...clears, { op: 'fire', space: a.space, look: id }, ...then];
      return cmds.length === 1 ? cmds[0] : cmds;
    }
    if (a.space && a.chase) {
      if (!show.fx[lid(a.space, a.chase)]) { report.push(`${where}: chase ${a.chase} not imported`); return null; }
      return { op: 'fx', space: a.space, fx: lid(a.space, a.chase), on: true };
    }
    if (a.space && a.stopChase) return { op: 'fx', space: a.space, fx: 'all', on: false };
    report.push(`${where}: ${'onair' in a ? 'on-air flag' : 'action'} not carried yet`);
    return null;
  };
  const t = config.triggers || {};
  for (const sect of ['gpi', 'rosstalk', 'closures']) {
    for (const [k, a] of Object.entries(t[sect] || {})) {
      if (k.startsWith('_')) continue;
      const c = cmdFor(a, `Trigger ${sect} "${k}"`);
      if (!c) continue;
      if (sect === 'closures' && a.onOpen) { const o = cmdFor(a.onOpen, `Trigger closures "${k}" (open)`); if (o) { show.triggers.closures[k] = Array.isArray(c) ? c : { ...c, onOpen: o }; continue; } }
      show.triggers[sect][k] = c;
    }
  }
  if (Object.keys(t.cc || {}).length) report.push(`${Object.keys(t.cc).length} Companion CC trigger(s) not carried (use RossTalk or GPI for now)`);
  return { show, report };
}
