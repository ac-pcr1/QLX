// Talent people library + position assignments (KD-15). Trims are signed intensity points relative to the
// current look: KEY −15 turns look 85 into 70. Assignments live in runtime; people live in the show file.
const ROLES = ['key', 'fill', 'back', 'side'];
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const up = s => String(s ?? '').toUpperCase();

export const talentRoles = ROLES;

export function talentPersonList(show) {
  return Object.entries(show?.talent || {}).filter(([id]) => !String(id).startsWith('_'));
}

export function talentPositionsOf(space) {
  const raw = space?.talentPositions;
  if (!raw || typeof raw !== 'object') return [];
  return Object.entries(raw).filter(([id]) => !String(id).startsWith('_')).map(([id, p]) => ({
    id,
    name: p.name || id,
    roles: { key: p.key || p.roles?.key, fill: p.fill || p.roles?.fill, back: p.back || p.roles?.back, side: p.side || p.roles?.side },
  }));
}

export function findTalent(show, ref) {
  if (!ref) return null;
  const want = up(ref);
  for (const [id, p] of talentPersonList(show)) {
    if (up(id) === want || up(p.name) === want || up(p.short) === want) return { id, person: p };
  }
  return null;
}

export function findPosition(space, ref) {
  const want = up(ref).replace(/\s+/g, '_');
  for (const p of talentPositionsOf(space)) {
    if (up(p.id) === want || up(p.name).replace(/\s+/g, '_') === want) return p;
  }
  return null;
}

function membersOf(show, ref) {
  if (!ref) return [];
  if (show.fixtures[ref]) return [ref];
  const g = show.groups?.[ref];
  if (!g) return [];
  const out = [];
  for (const m of g.members || []) out.push(...membersOf(show, m));
  return [...new Set(out)];
}

export function trimOf(person, role, positionId) {
  const base = Number(person?.trims?.[role] ?? 0);
  const ov = person?.overrides?.[positionId]?.[role];
  return ov == null || ov === '' ? base : Number(ov);
}

function fixtureInSpace(show, space, f) {
  if (space.fixtures?.includes?.(f)) return true;
  return show.fixtures[f]?.space === space.id;
}

// Absolute intensities for an assignment, given the resolved look+overlay state under talent.
export function talentEntries(show, space, position, person, under) {
  const entries = [];
  for (const role of ROLES) {
    const group = position.roles[role];
    if (!group) continue;
    const trim = trimOf(person, role, position.id);
    for (const f of membersOf(show, group)) {
      if (!fixtureInSpace(show, space, f)) continue;
      const base = under?.[f]?.intensity;
      if (base == null) continue;
      entries.push({ f, p: 'intensity', v: clamp(base + trim, 0, 100) });
    }
  }
  const cctDelta = person?.cct;
  if (cctDelta != null && Number.isFinite(Number(cctDelta))) {
    for (const role of ROLES) {
      const group = position.roles[role];
      if (!group) continue;
      for (const f of membersOf(show, group)) {
        if (!fixtureInSpace(show, space, f)) continue;
        const base = under?.[f]?.cct;
        if (base == null) continue;
        entries.push({ f, p: 'cct', v: clamp(Number(base) + Number(cctDelta), 1000, 20000) });
      }
    }
  }
  return entries;
}

export function deltaReadout(show, space, position, person, under, lookLabel = '') {
  const rows = [];
  for (const role of ROLES) {
    const group = position.roles[role];
    const trim = trimOf(person, role, position.id);
    if (!group) { rows.push({ role: up(role), from: null, to: null, trim }); continue; }
    let from = null, to = null, n = 0;
    for (const f of membersOf(show, group)) {
      if (!fixtureInSpace(show, space, f)) continue;
      const base = under?.[f]?.intensity;
      if (base == null) continue;
      from = (from ?? 0) + base;
      to = (to ?? 0) + clamp(base + trim, 0, 100);
      n++;
    }
    rows.push({
      role: up(role),
      from: n ? Math.round(from / n) : null,
      to: n ? Math.round(to / n) : null,
      trim,
    });
  }
  const look = lookLabel ? ` · ${up(lookLabel)}` : '';
  return {
    title: `${up(position.name)}${look} + ${up(person.name || 'TALENT')}`,
    rows,
  };
}

export function applyTalentToState(show, S, st, rt) {
  const assign = rt?.talentAssign || {};
  const positions = talentPositionsOf(S);
  if (!positions.length) return;
  for (const pos of positions) {
    const pid = assign[pos.id];
    if (!pid) continue;
    const person = show.talent?.[pid];
    if (!person) continue;
    for (const e of talentEntries(show, S, pos, person, st)) {
      const o = st[e.f] ||= {};
      o[e.p] = e.v;
    }
  }
}

export function summarizeTriggers(person, position) {
  const pos = up(position.id).replace(/\s+/g, '_');
  const who = up(person.short || person.name || '').replace(/\s+/g, '_');
  return {
    rosstalk: `TALENT ${pos} ${who}`,
    clear: `TALENT ${pos} NONE`,
    companion: `/talent/${pos.toLowerCase()}/${(person.short || person.name || 'x').toLowerCase().replace(/\s+/g, '_')}`,
    rundown: person.rundown || '—',
  };
}

export function compileTalent(raw, err) {
  const talent = {};
  const sect = raw?.talent;
  if (sect == null) return talent;
  if (typeof sect !== 'object' || Array.isArray(sect)) { err('"talent" must be an object keyed by id'); return talent; }
  for (const [id, p] of Object.entries(sect)) {
    if (id.startsWith('_')) continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)) { err(`talent id "${id}" is invalid`); continue; }
    if (!p || typeof p !== 'object') { err(`talent "${id}" must be an object`); continue; }
    const trims = {};
    for (const role of ROLES) {
      const v = p.trims?.[role];
      if (v == null || v === '') continue;
      if (!Number.isFinite(Number(v))) { err(`talent "${id}" trim ${role} must be a number`); continue; }
      trims[role] = Number(v);
    }
    const overrides = {};
    for (const [pos, ov] of Object.entries(p.overrides || {})) {
      if (!ov || typeof ov !== 'object') continue;
      const row = {};
      for (const role of ROLES) {
        if (ov[role] == null || ov[role] === '') continue;
        if (!Number.isFinite(Number(ov[role]))) continue;
        row[role] = Number(ov[role]);
      }
      if (Object.keys(row).length) overrides[pos] = row;
    }
    talent[id] = {
      name: p.name || id,
      short: p.short || null,
      tags: Array.isArray(p.tags) ? p.tags.map(String) : [],
      archived: !!p.archived,
      rundown: p.rundown || null,
      cct: p.cct == null || p.cct === '' ? null : Number(p.cct),
      trims,
      overrides,
      more: p.more || null,
    };
  }
  return talent;
}

export function compileTalentPositions(rawSpace, err, spaceId) {
  const raw = rawSpace?.talentPositions;
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) { err(`Space ${spaceId}: talentPositions must be an object`); return null; }
  const out = {};
  for (const [id, p] of Object.entries(raw)) {
    if (id.startsWith('_')) continue;
    if (!p || typeof p !== 'object') { err(`Space ${spaceId}: talentPositions.${id} must be an object`); continue; }
    out[id] = {
      name: p.name || id,
      key: p.key || p.roles?.key || null,
      fill: p.fill || p.roles?.fill || null,
      back: p.back || p.roles?.back || null,
      side: p.side || p.roles?.side || null,
    };
  }
  return out;
}
