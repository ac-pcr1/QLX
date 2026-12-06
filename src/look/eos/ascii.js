// What an Eos USITT ASCII export adds to a CSV import: each personality's DMX layout and CCT range, and effect
// steps, which the CSV leaves out. Takes the parsed show from tools/eos-import.js (parseShow); no Node imports.
//
//   asciiLayouts(show)            -> { "<Eos model>": { footprint, params: [[name, offset, size]], cct?: [K, K], source } }
//   hitsToFx(doc, report, show, hits, { space })   adds chase FX for the map's hits (Eos step effects)

const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

// A personality's CCT slot gives the kelvin span over a DMX span (e.g. 2725..6450 K on DMX 2..253). QLX maps a
// range over the full 0..255, so the span is stretched linearly to DMX 0 and 255: exact inside the Eos span.
function cctRange(ch) {
  const s = (ch.slots || []).find(x => x.max > 1000 && x.max > x.min && x.hi > x.lo);
  if (!s) return null;
  const full = ch.size === 2 ? 65535 : 255;
  const per = (s.max - s.min) / (s.hi - s.lo);
  return [Math.round(s.min - s.lo * per), Math.round(s.max + (full - s.hi) * per)];
}

export function asciiLayouts(show, source = 'USITT ASCII export') {
  const out = {};
  const used = new Set(Object.values(show.patch || {}).map(p => p.pers));
  for (const P of Object.values(show.personalities || {})) {
    if (!used.has(P.id) || !P.model || P.multiPart) continue;
    const params = P.chans.map(c => [show.params[c.param]?.name || `param_${c.param}`, c.off, c.size]);
    const L = { footprint: P.footprint, params, source };
    const ct = P.chans.find(c => show.params[c.param]?.name === 'Color_Temperature');
    const r = ct && cctRange(ct);
    if (r) L.cct = r;
    out[P.model] = L;
  }
  return out;
}

// Six hues standing in for an Eos rainbow effect on RGB fixtures.
const RAINBOW = [[100, 0, 0], [100, 100, 0], [0, 100, 0], [0, 100, 100], [0, 0, 100], [100, 0, 100]];

// hits: { "<id>": { name, effect, cue: "901/1" (whose effect channels to use; default: the first cue running it),
//                   effectFrom?: "91" (take the channels of another effect in that cue), stopOnTake? } }
// Eos step targets: "CP n" -> that colour palette, a number -> intensity %, "Bkgrd" -> what is under the FX.
// An Eos step's time is its crossfade and its dwell a hold after it, so weight = time + dwell, fade = time share.
export function hitsToFx(doc, report, show, hits, { space = 'main' } = {}) {
  const fx = doc.fx ||= {};
  const notes = report.notes, miss = s => report.unmapped.push(s);
  const cueChans = (ref, effect) => {
    const [l, q] = String(ref).split('/');
    const c = show.lists?.[l]?.cues.find(c => c.num === q);
    return c ? c.effects.filter(e => e.fx === String(effect)).map(e => String(e.chan)) : null;
  };
  const firstCue = effect => {
    for (const [l, L] of Object.entries(show.lists || {})) for (const c of L.cues) if (c.effects?.some(e => e.fx === String(effect))) return `${l}/${c.num}`;
    return null;
  };
  let made = 0;
  for (const [id, H] of Object.entries(hits || {})) {
    const E = show.effects?.[String(H.effect)];
    if (!E) { miss(`Hit ${id}: no effect ${H.effect} in the ASCII export`); continue; }
    const cue = H.cue || firstCue(H.effect);
    let chans = cue ? cueChans(cue, H.effectFrom ?? H.effect) : null;
    if (!chans?.length) { miss(`Hit ${id}: effect ${H.effect} runs in no cue${cue ? ` (looked in ${cue})` : ''}, so it has no channels`); continue; }
    const targets = chans.filter(c => doc.fixtures[c]?.space === space);
    if (targets.length < chans.length) notes.push(`Hit ${id}: ${chans.length - targets.length} of effect ${H.effect}'s channels are not patched in the show, left out`);
    if (!targets.length) { miss(`Hit ${id}: none of its channels are in the show`); continue; }
    const X = { name: H.name || E.label || `Effect ${H.effect}`, space, type: 'chase', targets, spread: 0, stopOnTake: H.stopOnTake ?? true,
      tags: ['hit'], source: `Eos effect ${H.effect}${E.label ? ` "${E.label}"` : ''} on cue ${cue}${H.effectFrom ? `'s effect ${H.effectFrom} channels` : ''}` };
    if (H.exclusive) X.exclusive = H.exclusive;
    const steps = [];
    let total = 0;
    if (E.steps?.length) {
      for (const s of E.steps) {
        const ms = E.stepTimes?.[s.n]?.ms ?? s.time * 1000, dwell = E.stepTimes?.[s.n]?.dwellMs ?? s.dwell * 1000;
        const w = Math.max(1, ms + dwell) / 1000;
        let st;
        const m = /^CP\s*(\d+(?:\.\d+)?)$/i.exec(s.target);
        if (m) { if (!doc.presets[`cp${m[1]}`]) { miss(`Hit ${id} step ${s.n}: colour palette ${m[1]} not in the show`); continue; } st = { preset: `cp${m[1]}` }; }
        else if (/^bkgrd$/i.test(s.target)) st = { under: true };
        else if (Number.isFinite(Number(s.target))) st = { intensity: Number(s.target) };
        else { miss(`Hit ${id} step ${s.n}: target "${s.target}" not carried`); continue; }
        st.weight = round(w, 3);
        const fade = w > 0 ? round((ms / 1000) / w * 100, 0) : 0;
        if (fade !== 100) st.fade = fade;
        steps.push(st); total += w;
      }
      X.fade = 100;
    } else if (/rainbow/i.test(E.label || '')) {
      const cycle = Object.values(E.stepTimes || {}).reduce((a, t) => a + (t.ms + t.dwellMs) / 1000, 0) || 3;
      for (const [red, green, blue] of RAINBOW) steps.push({ red, green, blue });
      X.fade = 100; total = cycle;
      notes.push(`Hit ${id}: effect ${H.effect} "${E.label}" is a rainbow; six hues crossfading over ${round(cycle)} s stand in for it`);
    } else { miss(`Hit ${id}: effect ${H.effect} "${E.label}" is not a step effect, not carried`); continue; }
    if (!steps.length) { miss(`Hit ${id}: no steps carried`); continue; }
    X.steps = steps;
    X.period = round(total, 3);
    fx[id] = X;
    made++;
  }
  report.counts.hits = made;
  return made;
}
