#!/usr/bin/env node
// Compare two QLX shows for one space: patch (who sits on which DMX slot) and the DMX each operator trigger or
// named look ends up at once its fades are done. Used to check an Eos import against the earlier station show.
//   node tools/compare-shows.js --a=old.qlx.json --b=new.qlx.json [--space=main] [--map=a_id=b_id,...] [--json]
// Ids in a that start with "<space>." are matched to b's ids without the prefix.
import { loadShowFile } from '../src/look/showfile.js';
import { LookEngine } from '../src/look/engine.js';
import { allFrames } from '../src/look/output.js';

const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [a, true]; }));
if (!args.a || !args.b) { console.error('Usage: node tools/compare-shows.js --a=<show> --b=<show> [--space=main]'); process.exit(2); }
const space = args.space || 'main';
const A = loadShowFile(args.a).show, B = loadShowFile(args.b).show;
const strip = id => id.startsWith(`${space}.`) ? id.slice(space.length + 1) : id;

// ---- patch
function slots(show) {
  const m = new Map();
  for (const F of Object.values(show.fixtures)) if (F.space === space)
    for (const P of [{ universe: F.universe, address: F.address }, ...(F.also || [])])
      for (let i = 0; i < F.mode.footprint; i++) m.set(`${P.universe}/${P.address + i}`, { id: F.id, label: F.label, off: i + 1, start: `${P.universe}/${P.address}`, fp: F.mode.footprint, profile: F.profile });
  return m;
}
const sa = slots(A), sb = slots(B);
const starts = s => { const m = new Map(); for (const v of s.values()) m.set(v.start, v); return m; };
const fa = starts(sa), fb = starts(sb);
const onlyA = [...fa.values()].filter(v => !sb.has(v.start));
const onlyB = [...fb.values()].filter(v => !sa.has(v.start));
const fpDiff = [...fa.values()].filter(v => fb.has(v.start) && fb.get(v.start).fp !== v.fp).map(v => ({ at: v.start, a: `${v.label} (${v.fp} ch)`, b: `${fb.get(v.start).label} (${fb.get(v.start).fp} ch)` }));
const shifted = [...fa.values()].filter(v => !fb.has(v.start) && sb.has(v.start)).map(v => ({ at: v.start, a: v.label, b: `${sb.get(v.start).label} (starts ${sb.get(v.start).start})` }));

// ---- DMX per trigger / named look
function endFrames(show, cmds) {
  let t = 1e12;
  const E = new LookEngine(show, { now: () => t });
  for (const c of cmds) { const r = E.exec(c, { by: 'compare' }); if (!r.ok) return { error: r.message || r.error }; t += 10; }
  t += 120000; E.tick(t);
  const res = E.resolved(t);
  const f = allFrames(E.show, res)[space];
  f.lit = new Set(Object.entries(res[space] || {}).filter(([, v]) => (v.intensity ?? 0) > 0).map(([id]) => id));
  return f;
}
const asList = x => (Array.isArray(x) ? x : [x]);
const cases = [];
for (const sect of ['rosstalk', 'gpi']) for (const [k, a] of Object.entries(A.triggers[sect] || {})) {
  const b = B.triggers[sect]?.[k];
  cases.push({ name: `${sect} ${k}`, a: asList(a), b: b ? asList(b) : null });
}
const named = new Set(Object.values(B.looks).concat(Object.values(B.overlays)).filter(x => (x.tags || []).includes?.('operator')).map(x => x.id));
for (const id of [...Object.keys(A.looks), ...Object.keys(A.overlays)]) {
  const bid = strip(id);
  const cmd = (show, i) => show.looks[i] ? { op: 'fire', space, look: i } : { op: 'overlay', space, overlay: i, on: true };
  cases.push({ name: `look ${bid}${A.overlays[id] ? ' (overlay in, nothing else up)' : ''}`, a: [cmd(A, id)], b: (B.looks[bid] || B.overlays[bid]) ? [cmd(B, bid)] : null });
}
const rows = [];
for (const c of cases) {
  if (!c.b) { rows.push({ name: c.name, missing: true }); continue; }
  const fa2 = endFrames(A, c.a), fb2 = endFrames(B, c.b);
  if (fa2.error || fb2.error) { rows.push({ name: c.name, error: fa2.error || fb2.error }); continue; }
  let same = 0, diff = 0, big = 0; const byFix = new Map();
  const us = new Set([...Object.keys(fa2), ...Object.keys(fb2)].filter(u => u !== 'lit'));
  for (const u of us) for (let i = 0; i < 512; i++) {
    const x = fa2[u]?.[i] ?? 0, y = fb2[u]?.[i] ?? 0;
    if (!x && !y) continue;
    if (x === y) { same++; continue; }
    diff++; if (Math.abs(x - y) > 13) big++;
    const k = `${u}/${i + 1}`, who = sb.get(k) || sa.get(k);
    const key = who ? `${who.id}` : k;
    const e = byFix.get(key) || { fixture: key, label: who?.label, lit: [fa2.lit.has(sa.get(k)?.id) ? 'a' : '', fb2.lit.has(sb.get(k)?.id) ? 'b' : ''].join(''), slots: [] };
    e.slots.push(`${k}${who ? ` ch${who.off}` : ''}: ${x}->${y}`); byFix.set(key, e);
  }
  const fx = [...byFix.values()];
  rows.push({ name: c.name, same, diff, big, litA: fa2.lit.size, litB: fb2.lit.size, fixtures: fx, visible: fx.filter(f => f.lit).length });
}
const out = { patch: { a: fa.size, b: fb.size, slotsA: sa.size, slotsB: sb.size, onlyA, onlyB, fpDiff, shifted }, dmx: rows };
if (args.json) { console.log(JSON.stringify(out, null, 1)); process.exit(0); }
console.log(`Patch: a ${fa.size} fixtures on ${sa.size} slots, b ${fb.size} fixtures on ${sb.size} slots`);
console.log(`  only in a (${onlyA.length}): ${onlyA.map(v => `${v.start} ${v.label}`).join('; ')}`);
console.log(`  only in b (${onlyB.length}): ${onlyB.map(v => `${v.start} ${v.label}`).join('; ')}`);
console.log(`  footprint differs (${fpDiff.length}): ${fpDiff.map(v => `${v.at} ${v.a} vs ${v.b}`).join('; ')}`);
console.log(`  start moved (${shifted.length}): ${shifted.map(v => `${v.at} ${v.a} vs ${v.b}`).join('; ')}`);
for (const r of rows) console.log(r.missing ? `${r.name}: not in b` : r.error ? `${r.name}: ${r.error}` : `${r.name}: lit ${r.litA} vs ${r.litB}; ${r.same} slots same, ${r.diff} differ (${r.big} by more than 5 %) on ${r.fixtures.length} fixtures, ${r.visible} of them lit in either`);
