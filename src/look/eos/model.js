// QLX Eos import: turn the sections of an Eos CSV export into a plain model of the show (patch, fixture types,
// groups, palettes, presets, subs, cue lists with their cues, effects, macros, show control events).
// Pure JavaScript, no Node imports. Nothing here is QLX-specific, so this is the reusable half of an Eos
// importer; convert.js does the mapping to a .qlx show.
import { readSections } from './csv.js';

const n = s => (s === '' || s == null ? null : Number(s));
// Eos target numbers can be decimal ("1.5"), kept as strings so "1.10" and "1.1" stay different.
export const cueSort = (a, b) => {
  const [ai, af = ''] = String(a).split('.'), [bi, bf = ''] = String(b).split('.');
  return Number(ai) - Number(bi) || Number(`0.${af || 0}`) - Number(`0.${bf || 0}`) || af.length - bf.length;
};

// "3/191<207" -> { universe: 3, address: 191, footprint: 17 }; "339" -> universe 1, 339; "883<888" -> 2/371..376;
// "2/100<103,106": the second piece stays in universe 2 (the used slots of one footprint).
// A channel can hold several, comma separated ("883<888,890<891").
export function parseAddresses(s) {
  const out = [];
  let lastU = null; // "2/100<103,106": a piece without a universe stays in the universe before it
  for (const part of String(s || '').split(',').map(x => x.trim()).filter(Boolean)) {
    const m = /^(?:(\d+)\/)?(\d+)(?:<(\d+))?$/.exec(part);
    if (!m) { out.push({ bad: part }); continue; }
    let [, u, a, b] = m;
    a = Number(a); b = b != null ? Number(b) : a;
    if (u == null && lastU != null) u = lastU;
    if (u == null) { u = Math.floor((a - 1) / 512) + 1; b -= (u - 1) * 512; a = ((a - 1) % 512) + 1; } else u = Number(u);
    out.push({ universe: Number(u), address: a, footprint: b - a + 1 });
    if (m[1] != null) lastU = Number(u);
  }
  return out;
}

// Eos channel lists in groups: "101>105 141" and effect-ordered "(923>924) (922 925)". Order kept.
export function parseChanList(s) {
  const out = [];
  for (const tok of String(s || '').replace(/[()]/g, ' ').split(/\s+/).filter(Boolean)) {
    const m = /^(\d+(?:\.\d+)?)(?:>(\d+(?:\.\d+)?))?$/.exec(tok);
    if (!m) continue;
    const a = Number(m[1]), b = m[2] != null ? Number(m[2]) : a;
    if (b >= a) for (let c = a; c <= b; c++) out.push(c); else for (let c = a; c >= b; c--) out.push(c);
  }
  return [...new Set(out)];
}

const KIND = { Color_Palette: 'CP', Intensity_Palette: 'IP', Focus_Palette: 'FP', Beam_Palette: 'BP', Preset: 'PR' };

export function readEosCsv(text) {
  const sec = readSections(text);
  const m = {
    types: {}, channels: {}, groups: {}, palettes: { CP: {}, IP: {}, FP: {}, BP: {} }, presets: {}, subs: {},
    lists: {}, effects: {}, macros: {}, curves: {}, events: [], other: {}, hasLevels: !!sec.LEVELS?.length, problems: [],
  };

  for (const r of sec.FIXTURES || []) {
    const t = m.types[r.FIXTURE_TYPE_NAME] ||= { name: r.FIXTURE_TYPE_NAME, manuf: r.FIXTURE_TYPE_MANUFACTURER, params: [] };
    t.params.push({ type: n(r.PARAMETER_TYPE), name: r.PARAMETER_TYPE_TEXT_SHORT, category: r.PARAMETER_CATEGORY_AS_TEXT, offset: n(r.PARAMETER_ADDRESS_OFFSET) });
  }

  for (const r of sec.CHANNELS || []) {
    const ch = n(r.CHANNEL);
    const addrs = parseAddresses(r.ADDRESS);
    for (const a of addrs) if (a.bad) m.problems.push(`Channel ${ch}: address "${a.bad}" not understood`);
    m.channels[ch] = {
      ch, type: r.FIXTURE_TYPE, manuf: r.MANUFACTURER, label: r.LABEL, addresses: addrs.filter(a => !a.bad),
      proportion: r.PROPORTION === '' ? null : Number(r.PROPORTION), curve: r.CURVE || null, gel: r.GEL || null, notes: r.NOTES || null,
    };
  }

  for (const r of sec.TARGETS || []) {
    const kind = r.TARGET_TYPE_AS_TEXT, id = r.TARGET_ID, label = r.LABEL;
    if (kind === 'Cue_List') (m.lists[id] ||= { id, cues: [] }).label = label;
    else if (kind === 'Cue') {
      const L = m.lists[r.TARGET_LIST_NUMBER] ||= { id: r.TARGET_LIST_NUMBER, label: '', cues: [] };
      L.cues.push({
        list: L.id, num: id, label, part: r.PART_NUMBER || null, time: n(r.TIME_DATA), upDelay: n(r.UP_DELAY),
        downTime: n(r.DOWN_TIME), downDelay: n(r.DOWN_DELAY), focusTime: n(r.FOCUS_TIME), colorTime: n(r.COLOR_TIME),
        beamTime: n(r.BEAM_TIME), follow: r.FOLLOW || null, link: r.LINK || null, loop: r.LOOP || null, block: r.BLOCK || null,
        mark: r.MARK || null, assert: r.ASSERT || null, allFade: r.ALL_FADE || null, mode: r.MODE || null, notes: r.CUE_NOTES || null,
        effects: r.EFFECTS || null, levels: new Map(),
      });
    } else if (kind === 'Group') m.groups[id] = { id, label, chans: parseChanList(r.TIME_DATA || r.EXTERNAL_LINKS) };
    else if (KIND[kind] && KIND[kind] !== 'PR') m.palettes[KIND[kind]][id] = { id, label, levels: new Map() };
    else if (kind === 'Preset') m.presets[id] = { id, label, levels: new Map() };
    else if (kind === 'Sub') m.subs[id] = { id, label, mode: r.MODE || null, levels: new Map() };
    else if (kind === 'Effect') m.effects[id] = { id, label };
    else if (kind === 'Macro') m.macros[id] = { id, label };
    else if (kind === 'Curve') m.curves[id] = { id, label };
    else (m.other[kind] ||= []).push({ id, label });
  }
  for (const L of Object.values(m.lists)) L.cues.sort((a, b) => cueSort(a.num, b.num));

  const cueIndex = new Map();
  for (const L of Object.values(m.lists)) for (const c of L.cues) cueIndex.set(`${L.id}/${c.num}`, c);
  for (const r of sec.LEVELS || []) {
    const kind = r.TARGET_TYPE_AS_TEXT, id = r.TARGET_ID;
    let tgt = null;
    if (kind === 'Cue') tgt = cueIndex.get(`${r.TARGET_LIST_NUMBER}/${id}`);
    else if (kind === 'Preset') tgt = m.presets[id];
    else if (kind === 'Sub') tgt = m.subs[id];
    else if (KIND[kind]) tgt = m.palettes[KIND[kind]][id];
    if (!tgt) { m.problems.push(`Levels for ${kind} ${r.TARGET_LIST_NUMBER ? r.TARGET_LIST_NUMBER + '/' : ''}${id} with no such target`); continue; }
    const ch = n(r.CHANNEL);
    const v = { level: n(r.LEVEL) };
    if (r.LEVEL_REFERENCE_TYPE_AS_TEXT) v.ref = { kind: KIND[r.LEVEL_REFERENCE_TYPE_AS_TEXT] || r.LEVEL_REFERENCE_TYPE_AS_TEXT, id: r.LEVEL_REFERENCE_ID };
    if (r.TRACK_TYPE === 'B') v.block = true;
    if (r.EFFECT !== '' && Number(r.EFFECT) > 0) v.effect = String(Number(r.EFFECT));
    if (r.FADE_TIME !== '' && r.FADE_TIME != null) v.fade = n(r.FADE_TIME);
    const per = tgt.levels.get(ch) || tgt.levels.set(ch, {}).get(ch);
    per[r.PARAMETER_TYPE_AS_TEXT] = v;
  }

  for (const r of sec.SHOWCONTROL || []) {
    m.events.push({ list: r.TARGET_LIST_NUMBER, id: r.TARGET_ID, label: r.LABEL, time: r.TIME_ADDRESS, date: r.DATE.trim(), trigger: r.TRIGGER, action: r.ACTION.trim() });
  }
  return m;
}

// The state of every channel after each cue of a list: Eos records only what a cue moves, and everything else
// tracks from the cues before it. Returns Map(cueNum -> Map(ch -> { param: value })).
export function trackList(list) {
  const out = new Map();
  const state = new Map();
  for (const c of list.cues) {
    for (const [ch, ps] of c.levels) {
      const s = state.get(ch) || state.set(ch, {}).get(ch);
      for (const [p, v] of Object.entries(ps)) s[p] = v;
    }
    out.set(c.num, new Map([...state].map(([ch, ps]) => [ch, { ...ps }])));
  }
  return out;
}
