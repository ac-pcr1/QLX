// QLX Eos import: turn the Eos model (model.js) into a .qlx show file, with a report of what mapped and what did
// not. Pure JavaScript, no Node imports. tools/eos-to-qlx.js reads the files and writes the result.
//
// How things map (look engine design, AC's "Lighting console data model design" chat, Dec 6):
//   channels + patch        -> fixtures, id = the Eos channel number; unpatched channels are left out
//   fixture types           -> profiles (one mode, "eos"). The CSV export carries parameter names but no DMX
//                              offsets, so a layout comes from, in order: a known personality the caller passes
//                              (opts.layouts, e.g. from an earlier ASCII export), else the export's parameter
//                              order laid onto the DMX slots the patch says are used, else "unresolved": the
//                              footprint is reserved and nothing is sent
//   proportion              -> trim intensity
//   groups                  -> groups (number kept; decimal groups keep their id only)
//   colour/intensity palettes, presets -> presets (palette kind and number kept)
//   home                    -> a home palette per space: each CCT type at its white setpoint (a "5600"/"daylight"
//                              palette in the show if there is one, else 5600 K), then the show's "home" preset
//                              per fixture on top
//   cues                    -> one look per cue, from the cue's tracked state (Eos records moves only; the rest
//                              tracks through the list). A cue whose state covers most of the rig, or an Allfade
//                              cue, becomes a base
//                              look; a partial cue becomes an overlay, exclusive per cue list, so one cue of a list
//                              at a time sits over the base look, latest on top, as a list on its own fader does
//   cue list names          -> look tags ("list:201", "Talent Looks (10/27/25)")
//   additive subs           -> HTP overlays; inhibitive subs are not carried
// Units: Eos levels are physical (intensity %, CCT in kelvin, hue in degrees) like the show file's parameters.
// Eos special values (below zero, e.g. -1 for a snap "open") are left at home.
import { cueSort, trackList } from './model.js';
import { HOME_DEFAULT } from '../params.js';

const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

// Eos parameter names -> show file parameters.
const NAMES = {
  Intens: 'intensity', Red: 'red', Green: 'green', Blue: 'blue', White: 'white', Amber: 'amber', Lime: 'lime',
  Color_Temperature: 'cct', Tint: 'tint', Hue: 'hue', Saturation: 'sat', Shutter_Strobe: 'strobe',
  Warm_White: 'warm', Cool_White: 'cool',
};
export const paramName = n => NAMES[n] ?? slug(n);
// Eos's own colour controls that a fixture without them gets virtually; the emitter levels carry the result.
const VIRTUAL = new Set(['Intens', 'Hue', 'Saturation', 'Brightness', 'CIE_X', 'CIE_Y', '_Gel', 'Red_Shift']);
const IGNORE = new Set(['Brightness', 'CIE_X', 'CIE_Y', '_Gel', 'Red_Shift']);
const EMITTER_NAMES = new Set(['Red', 'Green', 'Blue', 'White', 'Amber', 'Lime', 'Warm_White', 'Cool_White', 'Cyan', 'Mint', 'Indigo', 'Deep_Red']);

// The parameters of an Eos type that sit on DMX, in export order: a fixture with emitters lists Eos's virtual
// controls (Hue, Saturation, Brightness, Intens...) after its real ones.
export function dmxParams(type) {
  const ps = type.params.map(p => p.name);
  if (!ps.some(p => EMITTER_NAMES.has(p))) return ps;
  let end = ps.length;
  while (end > 0 && VIRTUAL.has(ps[end - 1])) end--;
  return ps.slice(0, end);
}

// Defaults the CSV cannot tell us. A caller can override per type (opts.ranges).
const CCT_RANGE = [2700, 6500];
const BICOLOUR = { warm: 2700, cool: 6500 };

export function eosToQlx(m, opts = {}) {
  const space = opts.space || 'main';
  const notes = [], unmapped = [], questions = [];
  const note = s => notes.push(s), miss = s => unmapped.push(s);
  const universes = (opts.universes || [1, 2, 3, 4]).map(Number);
  const doc = {
    qlx: 1, name: opts.name || 'Eos import',
    output: { rateHz: 40, sourceName: opts.sourceName || 'QLX', priority: opts.priority ?? 150 },
    source: { from: 'Eos CSV export', file: opts.fileName || null, importer: 'tools/eos-to-qlx.js' },
    homePalette: `${space}.home`,
    spaces: { [space]: { name: opts.spaceName || space, universes: Object.fromEntries(universes.map(u => [u, { priority: opts.priority ?? 150 }])),
      ...(universes.length > 1 ? { sync: universes[0] } : {}), fade: { intensity: 2, color: 2, other: 2 } } },
    profiles: {}, fixtures: {}, groups: {}, presets: {}, looks: {}, overlays: {}, fx: {}, triggers: { gpi: {}, rosstalk: {}, closures: {} },
  };
  const counts = { channels: Object.keys(m.channels).length };

  // ---------------------------------------------------------------- profiles
  const info = {}; // type name -> { pid, source, params:Set, bicolour, tintCentered, raw:Set, footprint, offsets }
  const firstPatched = t => Object.values(m.channels).find(c => c.type === t && c.addresses.length);
  // Values seen per type and parameter, to spot parameters Eos keeps in raw DMX (0..255) rather than percent.
  const seenMax = {};
  const look = (ch, ps) => { const t = m.channels[ch]?.type; if (!t) return; for (const [p, v] of Object.entries(ps)) if (v.level != null) seenMax[`${t}|${p}`] = Math.max(seenMax[`${t}|${p}`] ?? -Infinity, v.level); };
  for (const L of Object.values(m.lists)) for (const c of L.cues) for (const [ch, ps] of c.levels) look(ch, ps);
  for (const P of [...Object.values(m.presets), ...Object.values(m.subs), ...Object.values(m.palettes).flatMap(k => Object.values(k))]) for (const [ch, ps] of P.levels) look(ch, ps);

  const usedTypes = [...new Set(Object.values(m.channels).filter(c => c.addresses.length).map(c => c.type))];
  for (const tname of usedTypes) {
    const t = m.types[tname] || { name: tname, params: [{ name: 'Intens' }] };
    const pid = `eos.${slug(tname)}`;
    const first = firstPatched(tname);
    // DMX offsets the patch says are used (1-based from the start address), from the first piece onward.
    const pieces = first.addresses;
    const used = [];
    for (const a of pieces) if (a.universe === pieces[0].universe && a.address >= pieces[0].address) for (let i = 0; i < a.footprint; i++) used.push(a.address - pieces[0].address + 1 + i);
    let slots = null, source, footprint;
    const known = opts.layouts?.[tname];
    if (known) {
      slots = known.params.map(([name, ch, size]) => ({ eos: name, param: paramName(name), ch: Number(ch), bits: Number(size) === 2 ? 16 : 8 }));
      footprint = known.footprint; source = known.source || 'known personality';
    } else {
      const dp = dmxParams(t);
      if (dp.length && dp.length === used.length) {
        slots = dp.map((name, i) => ({ eos: name, param: paramName(name), ch: used[i], bits: 8 }));
        footprint = Math.max(...used); source = 'inferred: export parameter order on the patched slots, 8-bit';
      } else if (dp.length === 1 && used.length >= 1 && pieces.every(a => a.footprint === 1)) {
        slots = [{ eos: dp[0], param: paramName(dp[0]), ch: 1, bits: 8 }]; footprint = 1; source = 'inferred: one parameter';
      } else {
        slots = []; footprint = Math.max(...used); source = 'unresolved';
      }
    }
    // Drop slots the look engine has no use for and that Eos treats as virtual or display-only.
    slots = slots.filter(s => !IGNORE.has(s.eos));
    let params = new Set(slots.map(s => s.param));
    const bicolour = params.has('warm') && params.has('cool') && !params.has('red');
    const raw = new Set(), alias = {};
    let cctPct = null;
    for (const s of slots) {
      if (s.param === 'cct') {
        const r = opts.ranges?.[tname]?.cct || known?.cct || CCT_RANGE; s.min = r[0]; s.max = r[1];
        // A personality with no kelvin calibration shows colour temperature as 0..100 %: map the percentage onto
        // the slot's kelvin range, so the DMX out matches Eos. Kelvin levels are never 100 or under.
        const hi = seenMax[`${tname}|Color_Temperature`];
        if (!known?.cct && hi != null && hi <= 100) cctPct = [s.min, s.max];
      }
      if (!['intensity', 'cct', 'tint', 'hue', 'sat', 'red', 'green', 'blue', 'white', 'amber', 'lime', 'strobe', 'warm', 'cool'].includes(s.param)
        && (seenMax[`${tname}|${s.eos}`] ?? 0) > 100) raw.add(s.param); // Eos shows it as raw DMX 0..255
      // Warm and cool emitters beside RGB (e.g. a CineLight in its RGBWC mode) are not a bicolour pair: plain slots.
      if (!bicolour && (s.param === 'warm' || s.param === 'cool')) { alias[s.param] = `${s.param}_white`; s.param = alias[s.param]; }
      delete s.eos;
    }
    params = new Set(slots.map(s => s.param));
    const mode = { footprint, slots, ...(bicolour ? { bicolour: { ...(opts.ranges?.[tname]?.bicolour || BICOLOUR) } } : {}) };
    // Cineo Quantum keeps tint as a DMX percentage with neutral at 50 %; the show file's tint is -100..100, 0 neutral.
    const tintCentered = !!opts.tintCentered?.includes(tname) || /cineo_quantum/i.test(tname);
    doc.profiles[pid] = { name: tname.replace(/_/g, ' ').trim(), eos: { type: tname, manufacturer: t.manuf || null, layout: source }, modes: { eos: mode } };
    info[tname] = { pid, source, params, bicolour, tintCentered, raw, footprint, used, alias, cctPct };
  }
  counts.fixtureTypes = usedTypes.length;
  counts.profilesBySource = {};
  for (const i of Object.values(info)) { const k = i.source.split(':')[0]; counts.profilesBySource[k] = (counts.profilesBySource[k] || 0) + 1; }

  // ---------------------------------------------------------------- fixtures
  const slotOwner = new Map();
  const claim = (id, u, a, fp) => {
    for (let i = a; i < a + fp; i++) { const o = slotOwner.get(`${u}/${i}`); if (o && o !== id) return o; }
    for (let i = a; i < a + fp; i++) slotOwner.set(`${u}/${i}`, id);
    return null;
  };
  const unpatched = [], outside = [];
  for (const c of Object.values(m.channels).sort((a, b) => a.ch - b.ch)) {
    if (!c.addresses.length) { unpatched.push(c.ch); continue; }
    const I = info[c.type];
    const [p0, ...rest] = c.addresses;
    // Pieces that belong to this footprint vs further addresses of the same channel (Eos "multiple addresses").
    const extra = [];
    for (const a of rest) {
      const inside = a.universe === p0.universe && a.address > p0.address && a.address + a.footprint - 1 <= p0.address + I.footprint - 1;
      if (!inside) extra.push(a);
    }
    if (!universes.includes(p0.universe)) { outside.push(`${c.ch} (${p0.universe}/${p0.address})`); continue; }
    const id = String(c.ch);
    const f = { label: c.label || `${c.type.replace(/_/g, ' ')} ${c.ch}`, profile: I.pid, mode: 'eos', space, universe: p0.universe, address: p0.address };
    if (c.proportion != null && c.proportion !== 100) f.trim = { intensity: c.proportion };
    const also = [];
    for (const a of [...extra.map(a => ({ universe: a.universe, address: a.address, from: 'export' })), ...(opts.extraAddresses?.[c.ch] || []).map(s => {
      const [u, ad] = String(s).split('/').map(Number); return { universe: u, address: ad, from: 'amendment' };
    })]) also.push(a);
    const o = claim(id, p0.universe, p0.address, I.footprint);
    if (o) { miss(`Channel ${c.ch} at ${p0.universe}/${p0.address} overlaps channel ${o}; left out`); continue; }
    doc.fixtures[id] = f;
    if (also.length) f.also = also.map(({ universe, address }) => ({ universe, address }));
    if (c.curve) miss(`Channel ${c.ch} (${f.label}) uses Eos curve ${c.curve}${m.curves[c.curve] ? ` "${m.curves[c.curve].label}"` : ''}; QLX has no dimmer curves yet, so it fades linearly`);
    if (c.proportion === 0) note(`Channel ${c.ch} (${f.label}) has proportion 0 % in Eos, so it never lights; kept as trim 0`);
    f._also = also;
  }
  // Second addresses go last, so they never push a fixture's own address out. Patch rule (as on Eos): a channel
  // can have several addresses (dimmers), but each address belongs to one channel. So an address an amendment
  // gives to a channel moves there, and the channel that had it loses it.
  for (const [id, f] of Object.entries(doc.fixtures)) {
    const also = f._also; delete f._also;
    if (!also.length) continue;
    const keep = [];
    for (const a of also) {
      const fp = info[m.channels[id].type].footprint;
      let o = null;
      for (let i = a.address; i < a.address + fp; i++) { const x = slotOwner.get(`${a.universe}/${i}`); if (x && x !== id) { o = x; break; } }
      if (o && a.from === 'amendment') {
        const F = doc.fixtures[o];
        if (F && F.address === a.address && F.universe === a.universe && !F.also) {
          delete doc.fixtures[o];
          for (const [k, v] of slotOwner) if (v === o) slotOwner.delete(k);
          note(`Channel ${id} also patched to ${a.universe}/${a.address} (amendment); that address was channel ${o}'s only address, so channel ${o} is now unpatched (a channel can have several addresses, but each address belongs to one channel)`);
          unpatched.push(Number(o));
        } else { miss(`Channel ${id}: second address ${a.universe}/${a.address} overlaps channel ${o}; left out`); continue; }
      } else if (o) { miss(`Channel ${id}: second address ${a.universe}/${a.address} overlaps channel ${o}; left out`); continue; }
      if (!universes.includes(a.universe)) { miss(`Channel ${id}: second address ${a.universe}/${a.address} is outside the space's universes; left out`); continue; }
      for (let i = a.address; i < a.address + fp; i++) slotOwner.set(`${a.universe}/${i}`, id);
      keep.push({ universe: a.universe, address: a.address });
    }
    if (keep.length) f.also = keep; else delete f.also;
  }
  counts.fixtures = Object.keys(doc.fixtures).length;
  counts.unpatched = unpatched.length;
  counts.addresses = slotOwner.size;
  counts.secondAddresses = Object.values(doc.fixtures).reduce((a, f) => a + (f.also?.length || 0), 0);
  if (unpatched.length) note(`${unpatched.length} channel(s) in the patch have no address and were left out: ${unpatched.sort((a, b) => a - b).join(', ')}`);
  if (outside.length) miss(`${outside.length} channel(s) patched outside universes ${universes.join(', ')}: ${outside.join(', ')}`);
  const byType = {};
  for (const [id, f] of Object.entries(doc.fixtures)) { const t = m.channels[id].type; (byType[t] ||= []).push(id); }
  for (const [t, I] of Object.entries(info)) {
    if (I.source === 'unresolved') {
      miss(`Fixture type ${t} (${(byType[t] || []).length} patched: ${(byType[t] || []).join(', ')}): the export has no DMX layout for it and its ${dmxParams(m.types[t]).length} parameters don't fit its ${I.footprint} patched slots, so its footprint is reserved and nothing is sent`);
    }
  }

  // ---------------------------------------------------------------- value conversion
  const fixtureOf = ch => doc.fixtures[String(ch)] ? info[m.channels[ch].type] : null;
  const specials = new Map(); // "type|param" -> count
  const dropped = new Map();  // "type|param" -> count
  // Eos values for one channel -> { param: number }.
  function convert(ch, ps) {
    const I = fixtureOf(ch);
    if (!I) return null;
    const t = m.channels[ch].type;
    const out = {};
    for (const [name, v] of Object.entries(ps)) {
      if (IGNORE.has(name) || v.level == null) continue;
      const q0 = paramName(name), q = I.alias[q0] ?? q0;
      if (I.bicolour && (q === 'warm' || q === 'cool')) continue;
      if (q !== 'intensity' && !I.params.has(q)) { const k = `${t}|${name}`; dropped.set(k, (dropped.get(k) || 0) + 1); continue; }
      let x = v.level;
      if (x < 0) { const k = `${t}|${name}`; specials.set(k, (specials.get(k) || 0) + 1); continue; }
      if (q === 'cct' && I.cctPct) x = I.cctPct[0] + (x / 100) * (I.cctPct[1] - I.cctPct[0]);
      else if (q === 'cct' && x <= 0) continue;
      if (q === 'tint' && I.tintCentered) x = (x - 50) * 2;
      if (I.raw.has(q)) x = x * 100 / 255;
      out[q] = round(x);
    }
    if (I.bicolour && (ps.Warm_White || ps.Cool_White)) {
      const W = Math.max(0, ps.Warm_White?.level ?? 0), C = Math.max(0, ps.Cool_White?.level ?? 0), mx = Math.max(W, C);
      const bi = doc.profiles[I.pid].modes.eos.bicolour;
      if (mx > 0) {
        const w = W / (W + C), mw = 1e6 / bi.warm, mc = 1e6 / bi.cool;
        out.cct = round(1e6 / (mc + w * (mw - mc)), 1);
        if (out.intensity != null) out.intensity = round(out.intensity * mx / 100);
      } else if (out.intensity != null) out.intensity = 0;
    }
    return out;
  }
  // The same, keeping references to imported palettes/presets where the preset holds that exact value.
  const presetId = ref => (ref.kind === 'CP' ? `cp${ref.id}` : ref.kind === 'IP' ? `ip${ref.id}` : ref.kind === 'PR' ? `pr${ref.id}` : null);
  let refsKept = 0, refsInlined = 0;
  function convertRefs(ch, ps) {
    const vals = convert(ch, ps);
    if (!vals) return null;
    const out = {};
    for (const [q, x] of Object.entries(vals)) {
      const al = fixtureOf(ch)?.alias || {};
      const src = Object.entries(ps).find(([n]) => (al[paramName(n)] ?? paramName(n)) === q)?.[1];
      const pid = src?.ref ? presetId(src.ref) : null;
      const pv = pid && doc.presets[pid]?.values?.[String(ch)]?.[q];
      if (pid && pv != null && Math.abs(pv - x) < 1e-6) { out[q] = { preset: pid }; refsKept++; }
      else { out[q] = x; if (src?.ref) refsInlined++; }
    }
    return out;
  }

  // ---------------------------------------------------------------- groups
  for (const g of Object.values(m.groups).sort((a, b) => cueSort(a.id, b.id))) {
    const members = g.chans.map(String).filter(c => doc.fixtures[c]);
    const id = `g${g.id}`;
    const isInt = /^\d+$/.test(g.id);
    if (!members.length) { miss(`Group ${g.id} "${g.label}": none of its channels is patched; left out`); continue; }
    doc.groups[id] = { name: g.label || `Group ${g.id}`, ...(isInt ? { number: Number(g.id) } : {}), members };
    const gone = g.chans.length - members.length;
    if (gone) note(`Group ${g.id} "${g.label}": ${gone} of its ${g.chans.length} channels are not patched and were left out`);
  }
  // opts.groups: groups the console doesn't have, by channel: { id: { name, chans: [...] } } (e.g. the aisle lights).
  for (const [id, G] of Object.entries(opts.groups || {})) {
    if (doc.groups[id]) { miss(`Group ${id}: id taken by an Eos group; left out`); continue; }
    const members = (G.chans || []).map(String).filter(c => doc.fixtures[c]);
    if (!members.length) { miss(`Group ${id}: none of its channels is patched; left out`); continue; }
    doc.groups[id] = { name: G.name || id, members };
    note(`Group ${id} "${G.name || id}" added from the map file: channels ${members.join(', ')}`);
  }
  counts.groups = Object.keys(doc.groups).length;

  // ---------------------------------------------------------------- palettes and presets
  const PALETTE = { CP: 'color', IP: 'intensity' };
  counts.palettes = { CP: 0, IP: 0, FP: 0, BP: 0 }; counts.presets = 0;
  const emptyPal = [];
  for (const kind of ['CP', 'IP', 'FP', 'BP']) {
    for (const P of Object.values(m.palettes[kind]).sort((a, b) => cueSort(a.id, b.id))) {
      const values = {};
      for (const [ch, ps] of P.levels) { const v = convert(ch, ps); if (v && Object.keys(v).length) values[String(ch)] = v; }
      if (!Object.keys(values).length) { emptyPal.push(`${kind} ${P.id}${P.label ? ` "${P.label}"` : ''}`); continue; }
      if (!PALETTE[kind]) { miss(`${kind} ${P.id} "${P.label}": focus and beam palettes are not carried yet`); continue; }
      doc.presets[`${kind.toLowerCase()}${P.id}`] = { name: P.label || `${kind} ${P.id}`, palette: PALETTE[kind], ...(/^\d+$/.test(P.id) ? { number: Number(P.id) } : {}), values };
      counts.palettes[kind]++;
    }
  }
  for (const P of Object.values(m.presets).sort((a, b) => cueSort(a.id, b.id))) {
    const values = {};
    for (const [ch, ps] of P.levels) { const v = convert(ch, ps); if (v && Object.keys(v).length) values[String(ch)] = v; }
    if (!Object.keys(values).length) { emptyPal.push(`Preset ${P.id}${P.label ? ` "${P.label}"` : ''}`); continue; }
    doc.presets[`pr${P.id}`] = { name: P.label || `Preset ${P.id}`, ...(/^\d+$/.test(P.id) ? { number: Number(P.id) } : {}), values };
    counts.presets++;
  }
  if (emptyPal.length) note(`${emptyPal.length} palette(s)/preset(s) hold nothing for a patched fixture and were left out: ${emptyPal.join(', ')}`);

  // ---------------------------------------------------------------- home palette
  {
    const profiles = {}, values = {}, sources = {};
    const whiteCp = Object.values(m.palettes.CP).filter(P => /5600|daylight|studio/i.test(P.label));
    for (const [t, I] of Object.entries(info)) {
      if (!(I.params.has('cct') || I.bicolour)) continue;
      const seen = new Map();
      const kOf = x => (I.cctPct ? round(I.cctPct[0] + (x / 100) * (I.cctPct[1] - I.cctPct[0])) : x);
      if (I.cctPct) note(`${t}: colour temperature is a percentage in Eos (no kelvin calibration); mapped onto ${I.cctPct[0]}-${I.cctPct[1]} K so the DMX matches. Set the real range in the profile.`);
      for (const P of whiteCp) for (const [ch, ps] of P.levels) if (m.channels[ch]?.type === t && (ps.Color_Temperature?.level > 0 || (I.cctPct && ps.Color_Temperature?.level === 0))) {
        const k = kOf(ps.Color_Temperature.level); seen.set(k, [...(seen.get(k) || []), `CP ${P.id} "${P.label}"`]);
      }
      const best = [...seen].sort((a, b) => b[1].length - a[1].length)[0];
      profiles[I.pid] = { cct: best ? best[0] : opts.white ?? 5600 };
      sources[t] = best ? `${best[0]} K from ${[...new Set(best[1])].join(', ')}` : `${opts.white ?? 5600} K placeholder`;
    }
    // The show's own "home" preset, per fixture, on top (non-intensity only: home intensity is always 0).
    const homePr = Object.values(m.presets).find(P => /^home$/i.test(P.label.trim()));
    let fromPreset = 0;
    if (homePr) for (const [ch, ps] of homePr.levels) {
      const v = convert(ch, ps); if (!v) continue;
      delete v.intensity;
      if (Object.keys(v).length) { values[String(ch)] = v; fromPreset++; }
    }
    doc.presets[`${space}.home`] = { name: `${doc.spaces[space].name} home`, profiles, ...(Object.keys(values).length ? { values } : {}) };
    counts.homePalette = { types: sources, fixturesFromHomePreset: fromPreset, homePreset: homePr ? `Preset ${homePr.id} "${homePr.label}"` : null };
  }

  // Home value of each fixture parameter (palette, then profile slot home, then the default), to leave out of base looks.
  const homeVal = (id, q) => {
    const pal = doc.presets[`${space}.home`];
    const t = m.channels[id].type;
    return pal.values?.[id]?.[q] ?? pal.profiles?.[info[t].pid]?.[q] ?? HOME_DEFAULT[q] ?? 0;
  };
  const presetNum = (v, id, q) => (isObj(v) ? doc.presets[v.preset].values[id][q] : v);

  // ---------------------------------------------------------------- cues -> looks and overlays
  const patchedCount = Object.keys(doc.fixtures).length;
  const threshold = opts.baseCoverage ?? 0.8;
  counts.cues = 0; counts.looks = 0; counts.overlays = 0; counts.cuesSkipped = 0;
  const cueMap = {}; // "list/cue" -> { kind, id }
  const fxCues = [];
  const timingOf = c => {
    const up = c.time ?? null; if (up == null && c.downTime == null && c.upDelay == null && c.colorTime == null) return null;
    const t = {};
    const down = c.downTime ?? up;
    if (up != null) t.intensity = down != null && down !== up ? { up, down } : up;
    const col = c.colorTime ?? up, oth = Math.max(c.focusTime ?? up ?? 0, c.beamTime ?? up ?? 0);
    if (col != null) t.color = col;
    if (up != null || c.focusTime != null || c.beamTime != null) t.other = oth;
    if (c.upDelay) t.delay = c.upDelay;
    return t;
  };
  // A tracked state (channel -> Eos params) as a show-file set block.
  function buildSet(st, base) {
    const set = {};
    for (const ch of [...st.keys()].filter(ch => doc.fixtures[String(ch)])) {
      const v = convertRefs(ch, st.get(ch));
      if (!v || !Object.keys(v).length) continue;
      const id = String(ch);
      const I = presetNum(v.intensity, id, 'intensity');
      // An unlit fixture rests its other parameters at home (AC, Dec 6), so a look only says it is off.
      if (I === 0 || (I == null && base)) { if (!base && I === 0) set[id] = { intensity: 0 }; continue; }
      if (base) for (const q of Object.keys(v)) if (q !== 'intensity' && !isObj(v[q]) && v[q] === homeVal(id, q)) delete v[q];
      set[id] = v;
    }
    return set;
  }
  const trackedCache = new Map();
  const tracked = id => { if (!trackedCache.has(id)) trackedCache.set(id, trackList(m.lists[id])); return trackedCache.get(id); };
  for (const L of Object.values(m.lists).sort((a, b) => cueSort(a.id, b.id))) {
    if (opts.lists?.[L.id] === 'skip') { counts.cuesSkipped += L.cues.length; continue; }
    const tags = [`list:${L.id}`, ...(L.label ? [L.label] : [])];
    for (const c of L.cues) {
      counts.cues++;
      const st = tracked(L.id).get(c.num);
      const own = c.levels.size > 0;
      const fixtures = [...st.keys()].filter(ch => doc.fixtures[String(ch)]);
      if (!fixtures.length || (!own && !c.label)) { counts.cuesSkipped++; continue; }
      const fx = new Set(); for (const ps of c.levels.values()) for (const v of Object.values(ps)) if (v.effect) fx.add(v.effect);
      if (fx.size) fxCues.push(`${L.id}/${c.num}${c.label ? ` "${c.label}"` : ''}: effect ${[...fx].map(e => `${e}${m.effects[e]?.label ? ` "${m.effects[e].label}"` : ''}`).join(', ')}`);
      const forced = opts.lists?.[L.id];
      // Allfade takes everything the cue does not hold to zero, so it is a base look whatever it covers.
      const base = forced ? forced === 'base' : !!c.allFade || fixtures.length / patchedCount >= threshold;
      const set = buildSet(st, base);
      const lid = `c${L.id}-${c.num}`;
      const name = c.label || `${L.label || `List ${L.id}`} ${c.num}`;
      const timing = timingOf(c);
      const src = `Eos cue ${L.id}/${c.num}`;
      if (base) {
        doc.looks[lid] = { name, space, ...(timing ? { timing } : {}), tags, source: src, set };
        counts.looks++; cueMap[`${L.id}/${c.num}`] = { kind: 'look', id: lid };
      } else {
        const up = c.time ?? 0;
        doc.overlays[lid] = { name, space, merge: 'ltp', exclusive: `list${L.id}`, in: up, out: c.downTime ?? up, tags, source: src, set };
        counts.overlays++; cueMap[`${L.id}/${c.num}`] = { kind: 'overlay', id: lid };
      }
    }
  }

  // ---------------------------------------------------------------- named looks (operator page)
  // opts.looks: { id: { name, cues: ["132/1", "6/1"], kind: "base"|"overlay", sub?, palettes?, group?, chans? } }.
  // Later cues take precedence per parameter, as the Eos faders do (latest takes precedence). palettes: ["CP 1",
  // "IP 2", "PR 3"] laid on in order, as a macro's "Group 1 Color_Palette 1 Intensity_Palette 2" does; group keeps
  // only that Eos group's channels. Triggers name these ids.
  counts.namedLooks = 0;
  for (const [id, N] of Object.entries(opts.looks || {})) {
    const st = new Map(); const srcs = [];
    let first = null;
    for (const ref of N.cues || []) {
      const [l, q] = String(ref).split('/');
      const L = m.lists[l]; const c = L?.cues.find(c => c.num === q);
      if (!c) { miss(`Named look ${id}: no Eos cue ${ref} in the export`); continue; }
      first ||= c;
      for (const [ch, ps] of tracked(l).get(q)) st.set(ch, { ...(st.get(ch) || {}), ...ps });
      srcs.push(`cue ${ref}`);
    }
    if (N.sub != null) {
      const S = m.subs[String(N.sub)];
      if (!S) miss(`Named look ${id}: no sub ${N.sub} in the export`);
      else { for (const [ch, ps] of S.levels) st.set(ch, { ...(st.get(ch) || {}), ...ps }); srcs.push(`sub ${N.sub}`); }
    }
    for (const ref of N.palettes || []) {
      const [, kind, pid] = /^\s*(CP|IP|FP|BP|PR)\s*(\S+)\s*$/i.exec(String(ref)) || [];
      const P = !kind ? null : kind.toUpperCase() === 'PR' ? m.presets[pid] : m.palettes[kind.toUpperCase()][pid];
      if (!P) { miss(`Named look ${id}: no ${ref} in the export`); continue; }
      for (const [ch, ps] of P.levels) st.set(ch, { ...(st.get(ch) || {}), ...ps });
      srcs.push(String(ref).trim());
    }
    if (N.group != null) {
      const g = m.groups[String(N.group)];
      if (!g) miss(`Named look ${id}: no group ${N.group} in the export`);
      else { const keep = new Set(g.chans.map(Number)); for (const ch of [...st.keys()]) if (!keep.has(Number(ch))) st.delete(ch); srcs.push(`group ${N.group}`); }
    }
    for (const [ch, lv] of Object.entries(N.chans || {})) { st.set(Number(ch), { ...(st.get(Number(ch)) || {}), Intens: { level: Number(lv) } }); srcs.push(`channel ${ch} at ${lv}`); }
    const base = (N.kind || 'base') === 'base';
    if (!st.size && !(base && N.blackout)) { miss(`Named look ${id}: nothing to build it from`); continue; }
    if (doc.looks[id] || doc.overlays[id]) { miss(`Named look ${id}: id taken by an imported cue`); continue; }
    const set = buildSet(st, base);
    const timing = N.fade != null ? { intensity: N.fade, color: N.fade, other: N.fade } : first ? timingOf(first) : null;
    const tags = ['operator', ...(N.tags || [])];
    const source = `Eos ${srcs.join(' + ') || 'blackout'}`;
    if (base) doc.looks[id] = { name: N.name || id, space, ...(timing ? { timing } : {}), tags, source, set };
    else {
      const up = timing?.color ?? first?.time ?? 0;
      doc.overlays[id] = { name: N.name || id, space, merge: 'ltp', ...(N.exclusive ? { exclusive: N.exclusive } : {}), in: up, out: up, tags, source, set };
    }
    counts.namedLooks++;
  }

  // ---------------------------------------------------------------- subs
  counts.subs = { carried: 0, inhibitive: 0, empty: 0 };
  for (const S of Object.values(m.subs).sort((a, b) => cueSort(a.id, b.id))) {
    if (/inh/i.test(S.mode || '')) { counts.subs.inhibitive++; miss(`Sub ${S.id} "${S.label}" is inhibitive; QLX has no inhibitive layer, so it is not carried`); continue; }
    const set = {};
    for (const [ch, ps] of S.levels) { const v = convertRefs(ch, ps); if (v && Object.keys(v).length) set[String(ch)] = v; }
    if (!Object.keys(set).length) { counts.subs.empty++; continue; }
    doc.overlays[`sub${S.id}`] = { name: `Sub ${S.id}${S.label ? `: ${S.label}` : ''}`, space, merge: 'htp', in: 0, out: 0, tags: ['sub'], source: `Eos sub ${S.id}`, set };
    counts.subs.carried++;
  }

  // ---------------------------------------------------------------- home levels and safe
  // opts.home: { target: { param: value } } on top of the home palette, e.g. lights that rest at a level whenever no
  // look sets them. opts.safe: the SAFE (work look) values; otherwise the work-light group at full.
  if (opts.home && Object.keys(opts.home).length) {
    doc.spaces[space].home = { ...(doc.spaces[space].home || {}), ...opts.home };
    note(`Space home (from the map file): ${Object.entries(opts.home).map(([t, v]) => `${t} ${Object.entries(v).map(([p, x]) => `${p} ${x}`).join(' ')}`).join('; ')}`);
  }
  if (opts.safe && Object.keys(opts.safe).length) {
    doc.spaces[space].safe = opts.safe;
    note(`SAFE (from the map file${opts.safeNote ? `, ${opts.safeNote}` : ''}): ${Object.entries(opts.safe).map(([t, v]) => `${doc.groups[t]?.name || t} ${Object.entries(v).map(([p, x]) => `${p} ${x}`).join(' ')}`).join('; ')}`);
  } else if (opts.workGroup && doc.groups[`g${opts.workGroup}`]) {
    doc.spaces[space].safe = { [`g${opts.workGroup}`]: { intensity: 100 } };
    note(`SAFE (work light) is group ${opts.workGroup} "${doc.groups[`g${opts.workGroup}`].name}" at full`);
  } else note('No work-light group named, so SAFE does nothing in this show');

  // Work lights stay out of every look and overlay, so only SAFE brings them up (AC, Dec 3: they come up once the
  // broadcast day is over). opts.workInLooks: "off" (default when a work group is named) or "keep".
  if (opts.workGroup && doc.groups[`g${opts.workGroup}`] && (opts.workInLooks ?? 'off') === 'off') {
    const work = new Set(doc.groups[`g${opts.workGroup}`].members);
    const had = [];
    for (const [kind, all] of [['look', doc.looks], ['overlay', doc.overlays]]) for (const [id, X] of Object.entries(all)) {
      const up = Object.keys(X.set).filter(f => work.has(f) && !(X.set[f].intensity === 0));
      for (const f of Object.keys(X.set)) if (work.has(f)) delete X.set[f];
      if (up.length) had.push(`${X.source || id} (${up.join(', ')})`);
    }
    counts.workLightCues = had.length;
    if (had.length) note(`Work lights (group ${opts.workGroup}) are held out of every look and overlay, so only SAFE brings them up. ${had.length} imported look(s) had them up in Eos: ${had.slice(0, 12).join('; ')}${had.length > 12 ? '; ...' : ''}`);
  }

  // ---------------------------------------------------------------- what does not carry
  counts.effects = Object.keys(m.effects).length;
  if (fxCues.length) miss(`Effects: the CSV export holds effect names but not their steps or settings, so ${fxCues.length} cue(s) that run an effect import without it: ${fxCues.join('; ')}`);
  counts.macros = Object.keys(m.macros).length;
  if (counts.macros) miss(`Macros: ${counts.macros} macros (labels only in the export, no contents), not carried`);
  for (const e of m.events) miss(`Show control event ${e.id} "${e.label}"${e.time ? ` at ${e.time} ${e.date}` : ''}${e.action ? ` runs ${e.action}` : ''}: QLX has no clock triggers yet`);
  for (const [k, n] of dropped) miss(`${n} value(s) of ${k.replace('|', ' ')} dropped: the profile has no such parameter`);
  for (const [k, n] of specials) note(`${n} value(s) of ${k.replace('|', ' ')} are Eos special values (below 0); left at home`);
  if (refsInlined) note(`${refsKept} palette references kept as references; ${refsInlined} written as plain values (the palette was not carried or holds another value there)`);
  for (const [k, v] of Object.entries(m.other)) note(`${k}: ${v.length} in the show (${v.slice(0, 8).map(x => x.label || x.id).join(', ')}${v.length > 8 ? ', ...' : ''}), not carried`);
  for (const p of m.problems) miss(p);

  return { doc, report: { counts, notes, unmapped, questions, profiles: info, cueMap } };
}
