// Which fixtures carry real levels in a show. Big conventional rigs write a preheat into every look (500-odd
// dimmers at 20% everywhere), so "used in a look" says nothing. A fixture is live when some look, overlay or
// space home takes its intensity above the show's floor: the most common intensity above 0 across all of them.
// A preset reference counts as the preset's level for that fixture; one that can't be resolved counts as live.
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

export function showFloor(levels) {
  const count = new Map();
  for (const v of levels) if (typeof v === 'number' && v > 0) count.set(v, (count.get(v) || 0) + 1);
  let floor = 0, best = 0;
  for (const [v, n] of count) if (n > best || (n === best && v < floor)) { floor = v; best = n; }
  return floor;
}

export function liveFixtures(doc) {
  const entries = [];
  const collect = set => { if (isObj(set)) for (const [id, v] of Object.entries(set)) if (isObj(v) && 'intensity' in v) entries.push([id, v.intensity]); };
  for (const L of Object.values(doc?.looks || {})) collect(L?.set);
  for (const O of Object.values(doc?.overlays || {})) collect(O?.set);
  for (const S of Object.values(doc?.spaces || {})) collect(S?.home);
  const level = (id, v) => {
    if (typeof v === 'number') return v;
    const p = isObj(v) && typeof v.preset === 'string' ? doc?.presets?.[v.preset]?.values?.[id]?.intensity : undefined;
    return typeof p === 'number' ? p : null;
  };
  const resolved = entries.map(([id, v]) => [id, level(id, v)]);
  const floor = showFloor(resolved.map(([, v]) => v));
  const live = new Set();
  for (const [id, v] of resolved) if (v === null || v > floor) live.add(id);
  return live;
}
