// Panel v2. PATCH, tally, sACN and config stay behind the programmer PIN.
// Groups, palettes and playback are Edit: the confirm on Edit is enough, and the controller accepts those writes without the PIN.
// Every change is saved on the controller (rig.json) and goes to the peer copy. RESET TO STATION FILE stays on the PIN.
(() => {
  const lx = window.LX; if (!lx) return;
  const { h, backend } = lx;
  const su = { space: null, rig: null, loading: false, ver: 0, filter: '', group: null, kind: 'cp', pal: null, form: {}, gform: {}, pform: null };

  const spaces = () => lx.state?.spaces || [];
  const NEW = '+new'; // the picked row is a new group or sub
  async function load(id = su.space) {
    if (!id) return;
    su.loading = true;
    const r = await backend.call('GET', `/api/setup/${id}/rig`).catch(e => ({ ok: false, message: e.message }));
    su.loading = false;
    if (id !== su.space) return;
    if (r && r.ok === false) { su.rig = null; su.err = r.message; } else { su.rig = r; su.err = null; }
    su.ver++; lx.render();
  }
  (lx.onRig ||= []).push(m => { if (!m.space || m.space === su.space) load(); });
  // SETUP > CONFIG opens a space here
  lx.setupSpace = id => { su.space = id; su.rig = null; su.err = null; su.group = null; su.pal = null; su.pform = null; su.ver++; };
  function ensure() {
    if (!su.space) su.space = (spaces().find(s => s.id === lx.studio?.id) || spaces()[0])?.id;
    if (su.space && !su.rig && !su.loading && !su.err) load();
    lx.cmdSpace = su.space;
  }
  // Run a Setup edit through lx.act (on-air lockout asks first), then reload the rig.
  async function edit(action, args) {
    const r = await lx.act(`/api/setup/${su.space}/${action}`, { args });
    if (r && r.ok !== false && !r.refused) { if (r.message) lx.toast(r.message.toUpperCase()); await load(); }
    return r;
  }
  const check = (action, args) => backend.call('POST', `/api/setup/${su.space}/check/${action}`, { args });
  const fxLabel = f => `${f[0]}${f[4] ? ' ' + f[4] : ''}`;
  const prof = id => su.rig?.profiles?.[id] || su.rig?.fixtureTypes?.[id];
  const groupsOf = () => {
    const m = new Map();
    for (const [g, d] of Object.entries(su.rig?.groups || {})) for (const c of d.fixtures || []) (m.get(c) || m.set(c, []).get(c)).push(d.label || g);
    return m;
  };
  // Re-render only when the data changed (keeps typing and scroll position while the live state ticks).
  const fresh = (root, tag) => { const k = `${tag}|${su.space}|${su.ver}|${su.err || ''}`; if (root.dataset.k === k) return false; root.dataset.k = k; return true; };
  const spaceBar = (extra) => h('div', { class: 'row', style: { marginBottom: '10px' } },
    h('div', { class: 'seg' }, h('span', { class: 'mut' }, 'SPACE'), spaces().map(s => h('button', { class: s.id === su.space ? 'sel' : '', onclick: () => { su.space = s.id; su.rig = null; su.err = null; su.group = null; su.pal = null; su.pform = null; su.ver++; ensure(); lx.render(); } }, s.name.toUpperCase()))),
    extra);
  const editedTag = () => su.rig?.edited
    ? h('span', { class: 'tag warn', title: `Edited ${su.rig.editedAt || ''} by ${su.rig.editedBy || ''}` }, 'EDITED ON THE CONTROLLER')
    : h('span', { class: 'tag' }, 'AS THE STATION FILE');
  const resetBtn = () => su.rig?.edited && lx.prog.ok ? h('button', { class: 'danger', onclick: async () => {
    if (!(await lx.confirm(`RESET ${su.rig.name.toUpperCase()} PATCH, GROUPS AND PALETTES TO THE STATION FILE? EVERY SETUP EDIT IN THIS SPACE IS LOST.`, 'RESET'))) return;
    const r = await lx.act(`/api/setup/${su.space}/reset`, {}); if (r && r.ok !== false) { lx.toast(r.message?.toUpperCase() || 'RESET'); await load(); }
  } }, 'RESET TO STATION FILE') : null;
  const wait = (root) => { root.replaceChildren(h('div', { class: 'pad dim' }, su.err ? su.err.toUpperCase() : 'LOADING…')); };
  const listDialog = (title, sections, yes) => {
    const body = h('div', {}, h('div', {}, title), sections.filter(([, l]) => l.length).map(([hd, l]) => h('div', { style: { marginTop: '10px' } }, h('div', { class: 'dim' }, hd), h('ul', {}, l.map(x => h('li', {}, x))))));
    return new Promise(res => {
      const d = h('dialog', {}, h('div', { class: 'm' }, body),
        h('menu', {}, h('button', { onclick: () => d.close('no') }, 'CANCEL'), yes ? h('button', { class: 'danger solid', onclick: () => d.close('yes') }, yes) : null));
      d.onclose = () => { res(d.returnValue === 'yes'); d.remove(); };
      document.body.append(d); d.showModal();
    });
  };

  // ---------- PATCH ----------
  // Searchable mode picker: type to filter (Enter takes the top match), FAVORITES / IN SHOW / LIBRARY, sort by
  // name, how many are patched, or channel count. Favorites are kept in this browser.
  const favKey = 'lx2.favProfiles';
  const favs = () => { try { return new Set(JSON.parse(localStorage.getItem(favKey) || '[]')); } catch { return new Set(); } };
  const setFavs = f => { try { localStorage.setItem(favKey, JSON.stringify([...f])); } catch {} };
  const pk = su.pick ||= { tab: 'all', sort: 'name' };
  function profilePicker(sel, onPick) {
    const types = su.rig.fixtureTypes || {};
    const used = {}; for (const f of su.rig.fixtures || []) used[f[1]] = (used[f[1]] || 0) + 1;
    const all = [...Object.entries(types).map(([id, t]) => ({ id, t, show: true })),
      ...Object.entries(su.rig.profiles || {}).filter(([id, t]) => t.library && !types[id]).map(([id, t]) => ({ id, t, show: false }))];
    const name = x => String(x.t.model || x.id);
    const label = id => { const t = prof(id); return t ? `${t.model || id}${t.footprint ? ` · ${t.footprint} ch` : ''}` : ''; };
    let q = '', hi = 0, shown = [];
    const inp = h('input', { class: 'pp-in', value: label(sel), placeholder: 'Search modes: name, maker, 4 ch…', spellcheck: false, autocomplete: 'off' });
    const list = h('div', { class: 'pp-list' });
    const bar = h('div', { class: 'pp-bar' });
    const pop = h('div', { class: 'pp-pop', hidden: true }, bar, list);
    const wrap = h('div', { class: 'pp' }, inp, pop);
    Object.defineProperty(wrap, 'value', { get: () => sel || '' });
    const choose = id => { sel = id; inp.value = label(id); close(); onPick?.(id); };
    const close = () => { pop.hidden = true; document.removeEventListener('pointerdown', outside, true); };
    const outside = e => { if (!wrap.contains(e.target)) { close(); inp.value = label(sel); } };
    const open = () => { if (!pop.hidden) return; pop.hidden = false; q = ''; inp.select(); draw(); document.addEventListener('pointerdown', outside, true); };
    function draw() {
      const F = favs();
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      const match = x => { const s = `${name(x)} ${x.id} ${x.t.footprint || ''} ch ${x.t.note || ''}`.toLowerCase(); return words.every(w => s.includes(w)); };
      const inTab = x => pk.tab === 'fav' ? F.has(x.id) : pk.tab === 'show' ? x.show : pk.tab === 'lib' ? !x.show : true;
      const cmp = { name: (a, b) => name(a).localeCompare(name(b)), used: (a, b) => (used[b.id] || 0) - (used[a.id] || 0) || name(a).localeCompare(name(b)), ch: (a, b) => (a.t.footprint || 0) - (b.t.footprint || 0) || name(a).localeCompare(name(b)) }[pk.sort];
      // favorites first, then in show, then library, each sorted
      const rank = x => F.has(x.id) ? 0 : x.show ? 1 : 2;
      shown = all.filter(x => inTab(x) && match(x)).sort((a, b) => rank(a) - rank(b) || cmp(a, b));
      hi = Math.min(hi, Math.max(0, shown.length - 1));
      const n = t => all.filter(t).length;
      const tab = (k, t, c) => h('button', { class: pk.tab === k ? 'sel' : '', onclick: () => { pk.tab = k; hi = 0; draw(); inp.focus(); } }, `${t} ${c}`);
      const srt = (k, t) => h('button', { class: pk.sort === k ? 'sel' : '', onclick: () => { pk.sort = k; draw(); inp.focus(); } }, t);
      bar.replaceChildren(h('div', { class: 'seg' }, tab('all', 'ALL', all.length), tab('fav', '★', n(x => F.has(x.id))), tab('show', 'IN SHOW', n(x => x.show)), tab('lib', 'LIBRARY', n(x => !x.show))),
        h('div', { class: 'seg' }, h('span', { class: 'mut' }, 'SORT'), srt('name', 'NAME'), srt('used', 'USED'), srt('ch', 'CH')));
      let last = -1;
      list.replaceChildren(...(shown.length ? shown.flatMap((x, i) => {
        const r = rank(x), hd = r !== last ? h('div', { class: 'pp-hd' }, ['FAVORITES', 'IN THIS SHOW', 'LIBRARY · CHECK ON A FIXTURE FIRST'][r]) : null; last = r;
        const row = h('div', { class: 'pp-row' + (i === hi ? ' hi' : '') + (x.id === sel ? ' sel' : ''), onmousedown: e => e.preventDefault(), onclick: () => choose(x.id), onmouseenter: () => { hi = i; for (const el of list.querySelectorAll('.pp-row')) el.classList.toggle('hi', el === row); } },
          h('button', { class: 'star' + (F.has(x.id) ? ' on' : ''), title: F.has(x.id) ? 'Take out of favorites' : 'Add to favorites', onclick: e => { e.stopPropagation(); const f = favs(); f.has(x.id) ? f.delete(x.id) : f.add(x.id); setFavs(f); draw(); } }, F.has(x.id) ? '★' : '☆'),
          h('span', { class: 'nm' }, name(x)), h('span', { class: 'ch' }, `${x.t.footprint || '?'} ch`),
          used[x.id] ? h('span', { class: 'n', title: 'Patched in this space' }, `×${used[x.id]}`) : h('span', { class: 'n' }),
          x.t.unconfirmed ? h('span', { class: 'tag unc' }, 'UNCONFIRMED') : null);
        return [hd, row].filter(Boolean);
      }) : [h('div', { class: 'note' }, q ? `No mode matches "${q}"` : 'Nothing here yet. ☆ a mode to add it to favorites.')]));
      list.querySelector('.pp-row.hi')?.scrollIntoView({ block: 'nearest' });
    }
    inp.onfocus = open; inp.onclick = open;
    inp.oninput = () => { q = inp.value; hi = 0; if (pop.hidden) { pop.hidden = false; document.addEventListener('pointerdown', outside, true); } draw(); };
    inp.onkeydown = e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (pop.hidden) open(); hi = Math.max(0, Math.min(shown.length - 1, hi + (e.key === 'ArrowDown' ? 1 : -1))); draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (shown[hi]) choose(shown[hi].id); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); inp.value = label(sel); inp.blur(); }
      else if (e.key === 'Tab') { close(); inp.value = label(sel); }
    };
    return wrap;
  }
  function profileNote(id) {
    const t = prof(id); if (!t) return h('div', { class: 'note' }, 'The mode sets how many addresses the fixture takes and what each one does.');
    return h('div', { class: 'note' },
      h('div', {}, h('b', {}, t.model), ` · ${t.footprint} address${t.footprint > 1 ? 'es' : ''}`, t.unconfirmed ? h('span', { class: 'tag unc', style: { marginLeft: '6px' } }, 'UNCONFIRMED') : null),
      h('div', { class: 'mut' }, (t.params || []).map(p => `${p[1]} ${p[0]}${p[2] > 1 ? ' (16b)' : ''}`).join(' · ')),
      t.unconfirmed ? h('div', { style: { color: 'var(--warn)' } }, 'Channel layout not confirmed on a real fixture. Step through the channels on the fixture before using it on air.') : null,
      t.note ? h('div', { class: 'mut' }, t.note) : null);
  }
  function nextFree(u, size, from = 1) {
    const used = new Set();
    for (const f of su.rig.fixtures) if (Number(f[2]) === Number(u)) { const n = Math.max(1, prof(f[1])?.footprint || 1); for (let i = 0; i < n; i++) used.add(f[3] + i); }
    for (let a = Math.max(1, from); a + size - 1 <= 512; a++) { let ok = true; for (let i = 0; i < size; i++) if (used.has(a + i)) { ok = false; a += i; break; } if (ok) return a; }
    return null;
  }
  function fixtureDialog(f) {
    const F = { label: f[4] || '', type: f[1], universe: f[2], address: f[3] };
    const note = h('div', {}, profileNote(F.type));
    const lb = h('input', { value: F.label }), tp = profilePicker(F.type, id => note.replaceChildren(profileNote(id))), un = h('input', { type: 'number', min: 1, value: F.universe, style: { width: '80px' } }), ad = h('input', { type: 'number', min: 1, max: 512, value: F.address, style: { width: '80px' } });
    const d = h('dialog', {}, h('div', { class: 'm form', style: { minWidth: '380px' } },
      h('div', { class: 'hd' }, `CHANNEL ${f[0]}`),
      h('label', {}, 'LABEL', lb), h('label', {}, 'MODE (PROFILE)', tp), note,
      h('div', { class: 'two' }, h('label', {}, 'UNIVERSE', un), h('label', {}, 'ADDRESS', ad))),
      h('menu', {}, h('button', { onclick: () => d.close('no') }, 'CANCEL'), h('button', { class: 'on', onclick: () => d.close('yes') }, 'UPDATE')));
    d.onclose = async () => {
      const yes = d.returnValue === 'yes'; d.remove();
      if (yes) await edit('editFixture', { channel: f[0], label: lb.value.trim(), type: tp.value, universe: Number(un.value), address: Number(ad.value) });
    };
    document.body.append(d); d.showModal();
  }
  async function deleteFixture(f) {
    const c = await check('deleteFixture', { channel: f[0] });
    if (c && c.ok === false) return lx.toast(c.message?.toUpperCase() || 'REFUSED', true);
    const ok = await listDialog(`DELETE CHANNEL ${fxLabel(f).toUpperCase()} FROM THE PATCH?`, [
      ['IT COMES OUT OF THESE GROUPS', (c.groups || []).map(g => su.rig.groups[g]?.label || g)],
      ['ITS RECORDED LEVELS COME OUT OF THESE LOOKS (AS NEW VERSIONS, SO YOU CAN ROLL BACK)', (c.looks || []).map(l => `${l.label} (${l.why})`)],
    ], 'DELETE');
    if (ok) await edit('deleteFixture', { channel: f[0] });
  }
  function fixtureRows(tbody) {
    const q = su.filter.trim().toLowerCase(), gm = groupsOf();
    const list = su.rig.fixtures.filter(f => !q || `${f[0]} ${f[4] || ''} ${prof(f[1])?.model || ''} ${f[2]}/${f[3]} ${(gm.get(f[0]) || []).join(' ')}`.toLowerCase().includes(q));
    const shown = list.slice(0, su.showAll ? list.length : 250);
    tbody.replaceChildren(...shown.map(f => {
      const t = prof(f[1]);
      return h('tr', {}, h('td', {}, String(f[0])), h('td', {}, f[4] || ''),
        h('td', {}, t?.model || f[1], t?.unconfirmed ? h('span', { class: 'tag unc', style: { marginLeft: '6px' } }, 'UNCONFIRMED') : null),
        h('td', {}, `${f[2]}/${f[3]}${t?.footprint > 1 ? `-${f[3] + t.footprint - 1}` : ''}`),
        h('td', { class: 'dim' }, (gm.get(f[0]) || []).slice(0, 3).join(', ') + ((gm.get(f[0]) || []).length > 3 ? ` +${gm.get(f[0]).length - 3}` : '')),
        h('td', { class: 'act' }, h('button', { onclick: () => fixtureDialog(f) }, 'EDIT'), ' ', h('button', { class: 'danger', onclick: () => deleteFixture(f) }, 'DELETE')));
    }), list.length > shown.length ? h('tr', {}, h('td', { colspan: 6 }, h('button', { onclick: () => { su.showAll = true; fixtureRows(tbody); } }, `SHOW ALL ${list.length}`))) : null);
    return list.length;
  }
  // The patch grid: every address of one universe, each fixture across its footprint, other spaces' fixtures
  // greyed, the free gaps listed. A new fixture is placed before it is patched: FLOW fills the gaps that fit
  // (from a start address, or 1), PICK takes a start address per fixture from the grid. The grid shows each
  // planned fixture green where it fits and red where it doesn't, and PATCH stays off until all of them fit.
  const hue = id => { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
  function occupancy(u) {
    const occ = new Array(513).fill(null);
    for (const f of su.rig.fixtures) if (Number(f[2]) === Number(u)) { const n = Math.max(1, prof(f[1])?.footprint || 1); for (let i = 0; i < n && f[3] + i <= 512; i++) occ[f[3] + i] = { f, i, n }; }
    for (const o of su.rig.others || []) if (Number(o.u) === Number(u)) for (let i = 0; i < o.n && o.addr + i <= 512; i++) occ[o.addr + i] ||= { other: o, i, n: o.n };
    return occ;
  }
  function gaps(occ) {
    const out = []; let s0 = null;
    for (let a = 1; a <= 513; a++) { const free = a <= 512 && !occ[a]; if (free && s0 == null) s0 = a; if (!free && s0 != null) { out.push([s0, a - 1]); s0 = null; } }
    return out;
  }
  // Where the planned fixtures go: [{ch, start, ok, why}]. FLOW works like a console's "patch to next available":
  // from the start address, each fixture takes the next run of free addresses it fits in, and GAP leaves that many
  // addresses empty after each one (grandMA's offset). KEEP TOGETHER puts the whole batch in one unbroken block.
  function plan(occ) {
    const P = su.pp, t = prof(P.type), n = Math.max(1, t?.footprint || 1), k = Math.max(1, Math.min(100, Number(P.count) || 1));
    const gap = Math.max(0, Math.min(511, Number(P.gap) || 0)), step = n + gap;
    const ch0 = Number(P.channel) || 0, from = Math.max(1, Math.min(512, Number(P.from) || 1));
    let out = [];
    if (!t) return { n, k, list: out };
    const freeAt = (a, len) => { if (a < 1 || a + len - 1 > 512) return false; for (let j = 0; j < len; j++) if (occ[a + j]) return false; return true; };
    if (P.mode === 'pick') {
      for (let i = 0; i < k; i++) out.push({ ch: ch0 + i, start: Number(P.addrs[i]) || null });
    } else if (P.together) {
      const need = k * n + (k - 1) * gap;
      let start = null;
      for (let a = from; a + need - 1 <= 512; a++) { if (freeAt(a, need)) { start = a; break; } }
      out = Array.from({ length: k }, (_, i) => ({ ch: ch0 + i, start: start == null ? null : start + i * step, why: start == null ? `NO FREE BLOCK OF ${need} FROM ${from}` : null }));
    } else {
      let a = from;
      for (let i = 0; i < k; i++) {
        while (a + n - 1 <= 512 && !freeAt(a, n)) a++;
        if (a + n - 1 > 512) { out.push({ ch: ch0 + i, start: null, why: 'NO ROOM LEFT ON THIS UNIVERSE' }); continue; }
        out.push({ ch: ch0 + i, start: a }); a += step;
      }
    }
    // check each against the patch and against each other
    const taken = new Set(), chs = new Set(su.rig.fixtures.map(f => f[0]));
    for (const x of out) {
      if (x.start == null) { x.ok = false; x.why ||= 'PICK A START ADDRESS'; continue; }
      if (x.start < 1 || x.start + n - 1 > 512) { x.ok = false; x.why = x.start < 1 ? 'ADDRESS MUST BE 1 TO 512' : `RUNS PAST 512 (NEEDS ${n})`; continue; }
      let hit = null;
      for (let j = 0; j < n; j++) { const o = occ[x.start + j]; if (o) { hit = o.f ? `CH ${o.f[0]}${o.f[4] ? ' ' + o.f[4] : ''} AT ${x.start + j}` : `${o.other.space} CH ${o.other.ch} AT ${x.start + j}`; break; } if (taken.has(x.start + j)) { hit = `ANOTHER NEW FIXTURE AT ${x.start + j}`; break; } }
      x.ok = !hit; if (hit) x.why = `OVERLAPS ${hit.toUpperCase()}`;
      for (let j = 0; j < n; j++) taken.add(x.start + j);
      if (chs.has(x.ch)) { x.ok = false; x.why = `CHANNEL ${x.ch} IS ALREADY PATCHED`; }
    }
    return { n, k, gap, list: out };
  }
  function universesOf() {
    const us = new Set(su.rig.fixtures.map(f => Number(f[2])));
    for (const g of Object.values(su.rig.groups || {})) if (g.u) us.add(Number(g.u));
    if (su.pu) us.add(Number(su.pu));
    return [...us].sort((a, b) => a - b);
  }
  function fixturePanel(f) {
    const t = prof(f[1]), gm = groupsOf(), n = Math.max(1, t?.footprint || 1);
    return h('div', { class: 'panel', style: { marginBottom: '10px' } },
      h('div', { class: 'hd' }, `CHANNEL ${f[0]}`, h('span', { class: 'r' }, h('button', { onclick: () => { su.psel = null; su.ver++; lx.render(); } }, '×'))),
      h('div', { class: 'kv' }, h('span', {}, 'LABEL'), h('b', {}, f[4] || '—'), h('span', {}, 'MODE'), h('div', {}, t?.model || f[1], t?.unconfirmed ? h('span', { class: 'tag unc', style: { marginLeft: '6px' } }, 'UNCONFIRMED') : null),
        h('span', {}, 'ADDRESSES'), h('div', {}, `${f[2]}/${f[3]}${n > 1 ? `-${f[3] + n - 1}` : ''} (${n})`), h('span', {}, 'GROUPS'), h('div', {}, (gm.get(f[0]) || []).join(', ') || '—')),
      h('div', { class: 'row', style: { marginTop: '10px' } }, h('button', { onclick: () => fixtureDialog(f) }, 'EDIT'), h('button', { class: 'danger', onclick: () => deleteFixture(f) }, 'DELETE')));
  }
  lx.addPage('patch', 'PATCH', (root) => {
    ensure();
    if (!su.rig) return wait(root);
    const P = su.pp ||= { mode: 'flow', type: '', count: 1, channel: '', from: '', gap: 0, together: false, addrs: [], label: '', group: '' };
    const us = universesOf();
    if (!su.pu) su.pu = us[0] || 1;
    if (!fresh(root, `patch|${su.pu}|${su.pview || 'grid'}|${su.psel}|${su.pk || 0}`)) return;
    const occ = occupancy(su.pu), gl = gaps(occ), pl = plan(occ);
    const byStart = new Map(); pl.list.forEach((x, i) => { if (x.start) for (let j = 0; j < pl.n; j++) byStart.set(x.start + j, { x, i, j }); });
    const redo = () => { su.pk = (su.pk || 0) + 1; lx.render(); };
    const maxCh = Math.max(0, ...su.rig.fixtures.map(f => f[0]));
    if (P.channel === '') P.channel = maxCh + 1;
    const freeCount = gl.reduce((n, [a, b]) => n + b - a + 1, 0);

    // ---- the grid ----
    const cells = [];
    for (let a = 1; a <= 512; a++) {
      const o = occ[a], p = byStart.get(a);
      const cls = ['cell'];
      let txt = '', title = `${su.pu}/${a}`, style = {};
      if (o?.f) {
        cls.push('occ'); if (o.i === 0) cls.push('first'); if (o.i === o.n - 1) cls.push('last'); if (su.psel === o.f[0]) cls.push('sel');
        style.background = `hsl(${hue(o.f[1])} 45% ${su.psel === o.f[0] ? 42 : 26}%)`;
        if (o.i === 0) txt = String(o.f[0]);
        title += ` · CH ${o.f[0]}${o.f[4] ? ' ' + o.f[4] : ''} · ${prof(o.f[1])?.model || o.f[1]} (${o.i + 1}/${o.n})`;
      } else if (o?.other) { cls.push('oth'); if (o.i === 0) txt = String(o.other.ch); title += ` · ${o.other.space} CH ${o.other.ch}${o.other.label ? ' ' + o.other.label : ''}`; }
      else cls.push('free');
      if (p) { cls.push('ghost', p.x.ok ? 'fit' : 'bad'); if (p.j === 0) { cls.push('gfirst'); txt = String(p.x.ch); } title += ` · NEW CH ${p.x.ch}${p.x.ok ? '' : ': ' + p.x.why}`; }
      if (!txt) txt = a % 8 === 1 || a === 512 ? String(a) : '';
      cells.push(h('div', { class: cls.join(' '), title, style, 'data-a': a, onclick: () => {
        if (o?.f) { su.psel = o.f[0]; lx.cmdPut?.(`CH ${o.f[0]}`); su.ver++; lx.render(); return; }
        if (o?.other) return lx.toast(`${o.other.space.toUpperCase()} USES ${su.pu}/${a}`, true);
        if (!prof(P.type)) return lx.toast('PICK A MODE FIRST, THEN THE GRID SHOWS WHERE IT FITS', true);
        if (P.mode === 'pick') { const k = Math.max(1, Number(P.count) || 1); let i = P.addrs.findIndex((x, j) => j < k && !x); if (i < 0) i = (P.next || 0) % k; P.addrs[i] = a; P.next = i + 1; }
        else P.from = a;
        redo();
      } }, txt));
    }
    const grid = h('div', { class: 'pgrid' }, cells);

    // ---- universe bar and gaps ----
    const newU = h('input', { type: 'number', min: 1, max: 63999, placeholder: 'other', style: { width: '80px' }, onkeydown: e => { if (e.key === 'Enter' && Number(e.target.value) >= 1) { su.pu = Number(e.target.value); P.from = ''; P.addrs = []; redo(); } } });
    const ubar = h('div', { class: 'row', style: { marginBottom: '8px', flexWrap: 'wrap' } },
      h('div', { class: 'seg' }, h('span', { class: 'mut' }, 'UNIVERSE'), us.map(u => h('button', { class: u === Number(su.pu) ? 'sel' : '', onclick: () => { su.pu = u; P.from = ''; P.addrs = []; su.psel = null; redo(); } }, String(u)))), newU,
      h('span', { class: 'r mut', style: { marginLeft: 'auto', font: '11px var(--mono)' } }, `${512 - freeCount} USED · ${freeCount} FREE`));
    // sACN priority for this universe: one number per universe; panic and the backup copy follow it.
    const up = su.rig.priorities?.[su.pu] || { priority: 150, set: false, stationDefault: 150, panic: 200, backup: 140, backupPanic: 190 };
    const priIn = h('input', { type: 'number', min: 11, max: 190, value: up.priority, style: { width: '64px' }, title: 'sACN priority for every address on this universe (11 to 190)' });
    const setPri = async (priority) => {
      const what = priority == null ? `PUT UNIVERSE ${su.pu} BACK TO THE STATION FILE'S PRIORITY (${up.stationDefault})?` : `SEND UNIVERSE ${su.pu} AT sACN PRIORITY ${priority}? THE NODES TAKE IT AT ONCE; ANOTHER SOURCE ON THIS UNIVERSE AT A HIGHER PRIORITY WILL WIN OVER IT.`;
      if (!(await lx.confirm(what, 'SET', false))) return;
      const r = await backend.call('POST', `/api/setup/universe/${su.pu}/priority`, { priority });
      if (r && r.ok !== false) { lx.toast((r.message || 'PRIORITY SET').toUpperCase()); await load(); redo(); } else lx.toast((r?.message || 'NOT SET').toUpperCase(), true);
    };
    const priBar = h('div', { class: 'pri' },
      h('span', { class: 'mut' }, 'sACN PRIORITY'), priIn,
      h('button', { onclick: () => { const v = Number(priIn.value); if (v !== up.priority || !up.set) setPri(v); } }, 'SET'),
      up.set ? h('button', { title: `Station file: ${up.stationDefault}`, onclick: () => setPri(null) }, 'STATION DEFAULT') : h('span', { class: 'tag' }, 'STATION FILE'),
      h('span', { class: 'mut' }, `PANIC ${up.panic} · BACKUP ${up.backup} (${up.backupPanic} IN PANIC)`));
    const need = P.mode === 'flow' && P.together ? pl.k * pl.n + (pl.k - 1) * (pl.gap || 0) : pl.n;
    const gapRow = h('div', { class: 'gaps' }, h('span', { class: 'mut' }, 'FREE:'), gl.length ? gl.map(([a, b]) => h('button', { class: prof(P.type) && b - a + 1 < need ? 'na' : '', title: `${b - a + 1} free addresses`, onclick: () => { if (P.mode === 'pick') { P.addrs = []; P.next = 0; const k = Math.max(1, Number(P.count) || 1); for (let i = 0; i < k && a + (i + 1) * pl.n - 1 <= b; i++) P.addrs[i] = a + i * pl.n; } else P.from = a; redo(); } }, `${a}${b > a ? `-${b}` : ''}`, h('small', {}, ` ${b - a + 1}`))) : h('span', { class: 'mut' }, 'NONE'));

    // ---- the add form ----
    const tp = profilePicker(P.type, id => { P.type = id; redo(); });
    const cnt = h('input', { type: 'number', min: 1, max: 100, value: P.count, style: { width: '100%' }, onchange: e => { P.count = Math.max(1, Math.min(100, Number(e.target.value) || 1)); redo(); } });
    const ch = h('input', { type: 'number', min: 1, value: P.channel, style: { width: '100%' }, onchange: e => { P.channel = Number(e.target.value) || ''; redo(); } });
    const lb = h('input', { value: P.label, placeholder: 'e.g. Key Cam L', oninput: e => (P.label = e.target.value) });
    const gp = h('select', { onchange: e => (P.group = e.target.value) }, h('option', { value: '' }, '— none —'), Object.entries(su.rig.groups).map(([g, d]) => h('option', { value: g, selected: g === P.group }, d.label || g)));
    const modeSeg = h('div', { class: 'seg' },
      h('button', { class: P.mode === 'flow' ? 'sel' : '', title: 'Place them in the free gaps that fit, in order', onclick: () => { P.mode = 'flow'; redo(); } }, 'FLOW INTO GAPS'),
      h('button', { class: P.mode === 'pick' ? 'sel' : '', title: 'Pick each start address on the grid or type it', onclick: () => { P.mode = 'pick'; if (!P.addrs.some(Boolean)) { P.addrs = pl.list.map(x => x.start); } redo(); } }, 'PICK ADDRESSES'));
    let placeBox;
    if (P.mode === 'flow') {
      placeBox = h('div', {},
        h('div', { class: 'two' }, h('label', {}, 'FROM ADDRESS', h('input', { type: 'number', min: 1, max: 512, value: P.from, placeholder: '1', style: { width: '100%' }, onchange: e => { P.from = e.target.value; redo(); } })),
          h('label', { title: 'Addresses left empty after each fixture, for spares or a later mode change' }, 'GAP AFTER EACH', h('input', { type: 'number', min: 0, max: 511, value: P.gap || 0, style: { width: '100%' }, onchange: e => { P.gap = Math.max(0, Number(e.target.value) || 0); redo(); } }))),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: P.together, onchange: e => { P.together = e.target.checked; redo(); } }), 'KEEP TOGETHER IN ONE BLOCK'),
        h('div', { class: 'note' }, P.together ? 'The whole batch in one unbroken run of addresses, in the first free block big enough from the start address.' : 'Next available: each fixture takes the next free run it fits in, from the start address. Click the grid or a free range to move the start.'));
    } else {
      const k = Math.max(1, Number(P.count) || 1);
      placeBox = h('div', {}, h('div', { class: 'addrs' }, Array.from({ length: k }, (_, i) => h('label', {}, `CH ${(Number(P.channel) || 0) + i}`,
        h('input', { type: 'number', min: 1, max: 512, value: P.addrs[i] ?? '', placeholder: 'click grid', style: { width: '100%' }, onchange: e => { P.addrs[i] = Number(e.target.value) || null; redo(); } })))),
        h('div', { class: 'note' }, 'Click a free address on the grid to fill the next empty one, or type them.'));
    }
    const okAll = prof(P.type) && pl.list.length && pl.list.every(x => x.ok);
    const bad = pl.list.filter(x => !x.ok);
    const status = !prof(P.type) ? h('div', { class: 'note' }, 'Pick a mode: the grid then shows where each fixture would go.')
      : okAll ? h('div', { class: 'fitmsg ok' }, `FITS: ${pl.k} × ${pl.n} ADDRESS${pl.n > 1 ? 'ES' : ''} AT ${su.pu}/${pl.list.map(x => x.start).join(', ')}`)
      : h('div', { class: 'fitmsg bad' }, bad.slice(0, 3).map(x => h('div', {}, `CH ${x.ch}: ${x.why}`)), bad.length > 3 ? h('div', {}, `+${bad.length - 3} MORE`) : null);
    const form = h('div', { class: 'panel form addf' },
      h('div', { class: 'hd' }, 'ADD FIXTURES'),
      h('div', { class: 'fa' },
        h('label', {}, 'MODE (PROFILE)', tp), profileNote(P.type),
        h('div', { class: 'two' }, h('label', {}, 'HOW MANY', cnt), h('label', {}, 'FIRST CHANNEL', ch)),
        h('button', { onclick: () => { P.channel = maxCh + 1; redo(); } }, `NEXT FREE CHANNEL (${maxCh + 1})`),
        h('label', {}, 'LABEL', lb), h('label', {}, 'ADD TO GROUP', gp)),
      h('div', { class: 'fb' }, modeSeg, placeBox, status),
      h('button', { class: 'on', disabled: !okAll, onclick: async () => {
        const r = await edit('addFixture', { channel: Number(P.channel), count: pl.k, type: P.type, universe: Number(su.pu), addresses: pl.list.map(x => x.start), label: (P.label || '').trim(), group: P.group || undefined });
        if (r && r.ok !== false && !r.refused) { su.pp = { ...P, channel: '', from: '', addrs: [], next: 0, label: '' }; redo(); }
      } }, okAll ? `PATCH ${pl.k > 1 ? `${pl.k} FIXTURES` : 'IT'}` : 'PATCH'),
      h('div', { class: 'note' }, 'Channel is the Eos channel number. Grey on the grid is another space using this universe.'));

    // ---- list view (every universe) ----
    const tbody = h('tbody', {});
    const count = h('span', { class: 'r' }, '');
    const flt = h('input', { placeholder: 'filter: channel, label, mode, 2/101, group', value: su.filter, style: { width: '320px' }, oninput: e => { su.filter = e.target.value; su.showAll = false; count.textContent = `${fixtureRows(tbody)}`; } });
    const view = su.pview || 'grid';
    const left = view === 'grid'
      ? h('div', { class: 'panel' }, ubar, priBar, grid, gapRow)
      : h('div', { class: 'panel' }, h('div', { class: 'hd' }, 'FIXTURES', count), h('div', { class: 'row', style: { marginBottom: '8px' } }, flt),
        h('div', { class: 'scroll' }, h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['CH', 'LABEL', 'MODE', 'U/ADDR', 'GROUPS', ''].map(x => h('th', {}, x)))), tbody)));
    const selF = su.psel != null && su.rig.fixtures.find(f => f[0] === su.psel);
    root.replaceChildren(h('div', { class: 'pad' },
      spaceBar([h('div', { class: 'seg' }, h('button', { class: view === 'grid' ? 'sel' : '', onclick: () => { su.pview = 'grid'; redo(); } }, 'GRID'), h('button', { class: view === 'list' ? 'sel' : '', onclick: () => { su.pview = 'list'; redo(); } }, 'LIST')), editedTag(), resetBtn()]),
      h('div', { class: 'setup patch' + (view === 'grid' ? ' pgridv' : '') }, h('div', { class: 'pl' }, left), h('div', { class: 'ps' }, selF ? fixturePanel(selF) : h('div', { class: 'panel ps-empty' }, h('div', { class: 'hd' }, 'FIXTURE'), h('div', { class: 'note' }, 'Click a fixture on the grid to see its mode, addresses and groups, and to edit or delete it.'))), form)));
    if (view === 'list') count.textContent = `${fixtureRows(tbody)}`;
  });

  // ---------- GROUPS ----------
  function parseChanText(text) {
    const out = [];
    for (const part of String(text || '').split(/[^0-9-]+/)) {
      if (!part) continue;
      const m = part.match(/^(\d+)-(\d+)$/);
      if (m) {
        let a = +m[1], b = +m[2]; if (a > b) [a, b] = [b, a];
        for (let i = a; i <= b && out.length < 4000; i++) out.push(i);
      } else if (/^\d+$/.test(part)) out.push(+part);
    }
    return [...new Set(out)];
  }
  function formatChans(ids) {
    const rows = [...ids].map(Number).filter(n => Number.isInteger(n)).sort((a, b) => a - b);
    const parts = [];
    for (let i = 0; i < rows.length;) {
      let j = i;
      while (j + 1 < rows.length && rows[j + 1] === rows[j] + 1) j++;
      parts.push(j > i ? `${rows[i]}-${rows[j]}` : `${rows[i]}`);
      i = j + 1;
    }
    return parts.join(', ');
  }
  // A channel field: type 101-110, 205, or click the table. Shift extends from the last click. Ctrl toggles one row.
  function channelField(anchorKey, input, fixtures, inGroup) {
    const body = h('tbody', {});
    const more = h('div', { class: 'note' }, '');
    const filter = h('input', { placeholder: 'Find a channel', value: (su.find ||= {})[anchorKey] || '' });
    const paint = () => {
      const q = filter.value.trim().toLowerCase();
      (su.find ||= {})[anchorKey] = filter.value;
      const selected = new Set(parseChanText(input.value));
      const matched = fixtures.filter(f => selected.has(f[0]) || !q || `${f[0]} ${f[4] || ''} ${prof(f[1])?.model || ''}`.toLowerCase().includes(q));
      const shown = matched.slice(0, 80);
      const order = shown.map(f => f[0]);
      body.replaceChildren(...(shown.length ? shown.map(f => h('tr', {
        class: 'click' + (selected.has(f[0]) ? ' sel' : ''),
        onmousedown: e => { if (e.shiftKey) e.preventDefault(); },
        onclick: e => {
          const cur = new Set(parseChanText(input.value));
          const r = lx.rangeClick(order, cur, (su.anchors ||= {})[anchorKey], f[0], e);
          su.anchors[anchorKey] = r.anchor;
          input.value = formatChans(r.selected);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          lx.cmdPut?.(lx.chLine(r.selected));
          paint();
        },
      }, h('td', {}, String(f[0])), h('td', {}, f[4] || ''), h('td', {}, prof(f[1])?.model || f[1]), h('td', {}, `${f[2]}/${f[3]}`),
        h('td', {}, inGroup?.has(f[0]) ? h('span', { class: 'tag' }, 'IN GROUP') : ''))) : [h('tr', {}, h('td', { colspan: 5 }, q ? 'No matches' : 'No fixtures'))]));
      more.textContent = matched.length > shown.length ? `Showing ${shown.length} of ${matched.length}. The field keeps the rest of the selection.` : 'Click selects. Shift selects the range. Ctrl adds or removes one.';
    };
    filter.addEventListener('input', paint);
    input.addEventListener('input', paint);
    paint();
    return h('div', {}, filter, h('div', { class: 'scroll', style: { maxHeight: '280px' } }, h('table', { class: 't pick' },
      h('thead', {}, h('tr', {}, ['CH', 'LABEL', 'MODE', 'U/ADDR', ''].map(x => h('th', {}, x)))), body)), more);
  }
  lx.addPage('groups', 'GROUPS', (root) => {
    ensure();
    if (!su.rig) return wait(root);
    if (!fresh(root, 'groups')) return;
    const G = su.gform, gs = Object.entries(su.rig.groups);
    if (su.group && su.group !== NEW && !su.rig.groups[su.group]) su.group = null;
    // LIST: numbered as the command line and EDIT number them (GROUP 3 AT 50); universe copies share a number
    const cat = lx.groupCatalog(su.rig), numOf = id => cat.find(e => e.ids.includes(id))?.num;
    const order = cat.flatMap(e => e.ids.filter(id => su.rig.groups[id]).map(id => [id, su.rig.groups[id]]));
    const pickG = id => { su.group = id; su.gform = {}; if (id && id !== NEW) lx.cmdPut?.(`GROUP ${numOf(id)}`); su.ver++; lx.render(); };
    if (!su.group && order.length) su.group = order[0][0];
    const shown = order.map(([n, d]) => [n, d, numOf(n)]);
    // filter in place, so the field keeps focus while typing
    const filt = () => { const q = (su.gfind || '').trim().toLowerCase(); for (const b of rowsBox.children) if (b.dataset.q) b.hidden = !!q && !b.dataset.q.includes(q); };
    const find = h('input', { placeholder: 'Find a group', value: su.gfind || '', oninput: e => { su.gfind = e.target.value; filt(); } });
    const rowsBox = h('div', { class: 'brows' });
    const aside = h('div', { class: 'panel blist' },
      h('div', { class: 'hd' }, 'GROUPS', h('span', { class: 'r' }, String(gs.length))),
      find,
      rowsBox);
    rowsBox.replaceChildren(...(shown.length ? shown.map(([n, d, i]) => h('button', { class: 'brow' + (n === su.group ? ' sel' : ''), 'data-q': `${i} ${d.label || n} ${n}`.toLowerCase(), onclick: () => pickG(n) },
        h('span', { class: 'num' }, String(i)), h('span', { class: 'lb' }, d.label || n),
        d.locked ? h('span', { class: 'tag', title: d.locked }, 'LOCKED') : null,
        h('span', { class: 'mt' }, `U${d.u ?? '—'} · ${(d.fixtures || []).length}`))) : [h('div', { class: 'note' }, 'No groups yet.')]));
    filt();
    aside.append(h('button', { class: 'add' + (su.group === NEW ? ' sel' : ''), onclick: () => pickG(NEW) }, '+ NEW GROUP'));

    let main, side;
    const g = su.group && su.group !== NEW && su.rig.groups[su.group];
    if (su.group === NEW) {
      const nl = h('input', { value: G.label ?? '', placeholder: 'e.g. Set LEDs left', oninput: e => (G.label = e.target.value) });
      const nc = h('input', { value: G.channels ?? '', placeholder: '101-110, 205', oninput: e => (G.channels = e.target.value) });
      main = h('div', { class: 'panel form bmain' },
        h('div', { class: 'hd' }, 'NEW GROUP'),
        h('div', { class: 'two' }, h('label', {}, 'LABEL', nl), h('label', {}, 'CHANNELS', nc)),
        channelField('gnew', nc, su.rig.fixtures, new Set()),
        h('div', { class: 'row' }, h('button', { class: 'on big', onclick: async () => {
          const r = await edit('createGroup', { label: (G.label || '').trim(), channels: G.channels || '' });
          if (r && r.ok !== false && !r.refused) pickG(r.group);
        } }, 'CREATE GROUP')));
      side = h('div', { class: 'panel' }, h('div', { class: 'hd' }, 'GROUPS'),
        h('div', { class: 'note' }, 'A group is a saved selection of fixtures, like an Eos group. It plays on one universe. Type channels (101-110, 205) or click rows: Shift selects a range, Ctrl adds or removes one.'));
    } else if (g) {
      const rn = h('input', { value: g.label || su.group });
      const add = h('input', { placeholder: '101-110, 205', value: G.pick || '', oninput: e => (G.pick = e.target.value) });
      const members = new Set(g.fixtures || []);
      const num = numOf(su.group);
      main = h('div', { class: 'panel form bmain' },
        h('div', { class: 'hd' }, `GROUP ${num} · ${(g.label || su.group).toUpperCase()}`, h('span', { class: 'r' }, `${su.group} · ${g.u ? `UNIVERSE ${g.u}` : 'EMPTY'}`)),
        g.locked ? h('div', { class: 'note', style: { color: 'var(--warn)' } }, g.locked) : null,
        h('div', { class: 'row' }, h('label', { style: { flex: '1' } }, 'LABEL', rn), h('button', { style: { alignSelf: 'end' }, onclick: () => edit('editGroup', { group: su.group, label: rn.value }) }, 'RENAME')),
        h('div', { class: 'row' }, h('label', { style: { flex: '1' } }, 'CHANNELS TO ADD OR TAKE OUT', add),
          h('button', { class: 'on', style: { alignSelf: 'end' }, onclick: () => edit('assign', { group: su.group, channels: add.value }) }, 'ADD'),
          h('button', { style: { alignSelf: 'end' }, onclick: () => edit('unassign', { group: su.group, channels: add.value }) }, 'TAKE OUT')),
        channelField('gedit', add, su.rig.fixtures, members));
      side = h('div', { class: 'bside' },
        h('div', { class: 'panel' }, h('div', { class: 'hd' }, 'IN THIS GROUP', h('span', { class: 'r' }, `${members.size} FIX`)),
          h('div', { class: 'note' }, members.size ? formatChans(members) : 'No fixtures yet.')),
        h('div', { class: 'panel' }, h('div', { class: 'hd' }, 'USED BY', h('span', { class: 'r' }, String((g.looks || []).length))),
          (g.looks || []).length ? h('div', { class: 'note' }, g.looks.join(', ')) : h('div', { class: 'note' }, 'No looks use this group.'),
          h('div', { class: 'note' }, `Command line: GROUP ${num} AT 50`)),
        h('button', { class: 'danger big', disabled: !!g.locked, title: g.locked || '', onclick: async () => {
          const c = await check('deleteGroup', { group: su.group });
          if (c && c.ok === false) return lx.toast(c.message?.toUpperCase() || 'REFUSED', true);
          const ok = await listDialog(`DELETE GROUP ${(g.label || su.group).toUpperCase()}? THE FIXTURES STAY PATCHED.`, [['THESE LOOKS USE IT, AND LOSE THAT PART', (c.looks || []).map(l => `${l.label} (${l.why})`)]], 'DELETE');
          if (ok) { await edit('deleteGroup', { group: su.group }); pickG(null); }
        } }, 'DELETE GROUP'));
    } else {
      main = h('div', { class: 'panel bmain' }, h('div', { class: 'note' }, 'Pick a group on the left, or make one with + NEW GROUP.'));
      side = h('div', {});
    }
    root.replaceChildren(h('div', { class: 'pad' },
      spaceBar([editedTag(), resetBtn()]),
      h('div', { class: 'board3' }, aside, main, side)));
  });

  // ---------- PALETTES ----------
  const KINDS = [['ip', 'INTENSITY', 'IP'], ['cp', 'COLOUR', 'CP'], ['pr', 'PRESET', 'PR']];
  const short = k => KINDS.find(x => x[0] === k)?.[2] || k.toUpperCase();
  // An approximate swatch for a colour palette, from its first set of values.
  function swatch(p) {
    const v = { ...(p.all || {}), ...(Object.values(p.byType || {})[0] || {}), ...(Object.values(p.byFixture || {})[0] || {}) };
    const n = Object.fromEntries(Object.entries(v).map(([k, x]) => [k.toLowerCase().replace(/[^a-z]/g, ''), x / 100]));
    let r = 0, g = 0, b = 0, any = false;
    const add = (k, rr, gg, bb) => { if (n[k] != null) { r += n[k] * rr; g += n[k] * gg; b += n[k] * bb; any = true; } };
    add('red', 1, 0, 0); add('green', 0, 1, 0); add('blue', 0, 0, 1); add('white', 1, 1, 1); add('amber', 1, .75, 0); add('lime', .7, 1, 0);
    add('coolwhite', .85, .92, 1); add('warmwhite', 1, .8, .55);
    if (!any && n.colortemperature != null) { const t = n.colortemperature; r = 1; g = .75 + .2 * t; b = .45 + .55 * t; any = true; }
    if (!any) return null;
    const m = Math.max(r, g, b, 1e-6), c = x => Math.round(Math.min(1, x / m) * 255);
    return `rgb(${c(r)},${c(g)},${c(b)})`;
  }
  function paletteScope(P) {
    const types = [...new Map((su.rig.fixtures || []).map(f => [f[1], prof(f[1])?.model || f[1]])).entries()];
    const params = su.kind === 'ip' ? [] : paramChoices(su.kind);
    const typeRows = types.map(([id, model]) => {
      const vals = P.byType?.[id] || {};
      const add = (name, value) => { ((P.byType ||= {})[id] ||= {})[name] = value; su.ver++; lx.render(); };
      return h('div', { style: { marginTop: '6px' } },
        h('div', { class: 'dim', style: { font: '11px var(--mono)' } }, model),
        su.kind === 'ip'
          ? h('div', { class: 'row' }, h('span', {}, 'LEVEL'), h('input', { type: 'number', min: 0, max: 100, value: vals._level ?? '', style: { width: '80px' }, oninput: e => { const slot = ((P.byType ||= {})[id] ||= {}); if (e.target.value === '') delete slot._level; else slot._level = Number(e.target.value); } }), h('span', { class: 'mut' }, '%'))
          : h('div', {},
            ...Object.entries(vals).map(([k, v]) => h('div', { class: 'row' },
              h('span', { style: { minWidth: '140px', font: '12px var(--mono)' } }, k),
              h('input', { type: 'number', min: 0, max: 100, value: v, style: { width: '70px' }, oninput: e => { P.byType[id][k] = Number(e.target.value); } }),
              h('button', { onclick: () => { delete P.byType[id][k]; if (!Object.keys(P.byType[id]).length) delete P.byType[id]; su.ver++; lx.render(); } }, '×'))),
            h('div', { class: 'row' }, h('select', { class: 'typeadd' }, params.filter(n => !(n in vals)).map(n => h('option', { value: n }, n))),
              h('button', { onclick: e => { const sel = e.target.previousSibling; if (sel?.value) add(sel.value, 100); } }, 'ADD'))));
    });
    const fxPick = h('select', {}, h('option', { value: '' }, 'channel'), (su.rig.fixtures || []).filter(f => !P.byFixture?.[f[0]]).map(f => h('option', { value: f[0] }, `${f[0]} ${f[4] || prof(f[1])?.model || f[1]}`)));
    const exceptions = Object.entries(P.byFixture || {}).map(([ch, vals]) => {
      const f = (su.rig.fixtures || []).find(x => String(x[0]) === String(ch));
      return h('div', { style: { marginTop: '6px' } },
        h('div', { class: 'dim', style: { font: '11px var(--mono)' } }, `${ch} ${f?.[4] || prof(f?.[1])?.model || ''}`),
        su.kind === 'ip'
          ? h('div', { class: 'row' }, h('span', {}, 'LEVEL'), h('input', { type: 'number', min: 0, max: 100, value: vals._level ?? '', style: { width: '80px' }, oninput: e => { P.byFixture[ch]._level = Number(e.target.value); } }),
            h('button', { onclick: () => { delete P.byFixture[ch]; su.ver++; lx.render(); } }, '×'))
          : h('div', {},
            ...Object.entries(vals).filter(([k]) => k !== '_level').map(([k, v]) => h('div', { class: 'row' },
              h('span', { style: { minWidth: '140px', font: '12px var(--mono)' } }, k),
              h('input', { type: 'number', min: 0, max: 100, value: v, style: { width: '70px' }, oninput: e => { P.byFixture[ch][k] = Number(e.target.value); } }),
              h('button', { onclick: () => { delete P.byFixture[ch][k]; if (!Object.keys(P.byFixture[ch]).length) delete P.byFixture[ch]; su.ver++; lx.render(); } }, '×'))),
            h('div', { class: 'row' }, h('select', {}, params.filter(n => !(n in vals)).map(n => h('option', { value: n }, n))),
              h('button', { onclick: e => { const sel = e.target.previousSibling; if (!sel?.value) return; P.byFixture[ch][sel.value] = 100; su.ver++; lx.render(); } }, 'ADD'))));
    });
    const groups = Object.entries(su.rig.groups || {});
    return h('div', {},
      h('div', { class: 'hd', style: { marginTop: '12px' } }, 'BY FIXTURE TYPE'),
      h('div', { class: 'note' }, 'What every fixture of that type plays. Quantums can be 5600 while LitePanels are a different point, in the same palette.'),
      ...typeRows,
      h('div', { class: 'hd', style: { marginTop: '12px' } }, 'ONE FIXTURE'),
      h('div', { class: 'note' }, 'Overrides the type. One unit out of spec keeps its own point; the rest of the type stay together.'),
      ...exceptions,
      h('div', { class: 'row' }, fxPick, h('button', { onclick: () => { if (!fxPick.value) return; (P.byFixture ||= {})[fxPick.value] = su.kind === 'ip' ? { _level: P.level ?? 100 } : {}; su.ver++; lx.render(); } }, 'ADD FIXTURE')),
      groups.length ? h('div', {},
        h('div', { class: 'hd', style: { marginTop: '12px' } }, 'GROUPS'),
        h('div', { class: 'note' }, 'None selected: the palette is studio-wide. Selected: it applies only to those groups.'),
        h('div', { class: 'seg' }, groups.map(([g, d]) => h('button', { class: (P.groups || []).includes(g) ? 'sel' : '', onclick: () => { const set = new Set(P.groups || []); set.has(g) ? set.delete(g) : set.add(g); P.groups = [...set]; su.ver++; lx.render(); } }, d.label || g)))) : null);
  }
  function paramChoices(kind) {
    const names = new Set();
    for (const f of su.rig.fixtures) for (const p of prof(f[1])?.params || []) if (kind === 'pr' || p[3] === 3) names.add(p[0]);
    return [...names].sort();
  }
  lx.addPage('palettes', 'PALETTES', (root) => {
    ensure();
    if (!su.rig) return wait(root);
    if (!fresh(root, `pal|${su.kind}|${su.pal}`)) return;
    const pals = su.rig.palettes?.[su.kind] || {};
    const list = Object.entries(pals).sort((a, b) => Number(a[0]) - Number(b[0]));
    if (su.pal != null && su.pal !== 'new' && !pals[su.pal]) su.pal = null;
    const P = su.pform ||= su.pal && pals[su.pal] ? structuredClone({ id: su.pal, ...pals[su.pal] }) : { id: '', label: '', all: {} };
    let editor = h('div', { class: 'panel dim' }, 'PICK A PALETTE, OR + NEW');
    if (su.pal != null) {
      const isNew = su.pal === 'new';
      const id = h('input', { value: P.id ?? '', placeholder: 'next free', disabled: !isNew, oninput: e => (P.id = e.target.value), style: { width: '100%' } });
      const lb = h('input', { value: P.label ?? '', oninput: e => (P.label = e.target.value) });
      const lv = h('input', { type: 'number', min: 0, max: 100, value: P.level ?? '', placeholder: su.kind === 'ip' ? 'required' : 'leave empty to keep levels', oninput: e => (P.level = e.target.value === '' ? null : Number(e.target.value)), style: { width: '100%' } });
      const rows = h('div', { class: 'form' });
      const paint = () => rows.replaceChildren(...Object.entries(P.all || {}).map(([k, v]) => h('div', { class: 'row' },
        h('span', { style: { minWidth: '150px', font: '12px var(--mono)' } }, k),
        h('input', { type: 'number', min: 0, max: 100, value: v, style: { width: '80px' }, oninput: e => { P.all[k] = Number(e.target.value); } }), h('span', { class: 'mut' }, '%'),
        h('button', { onclick: () => { delete P.all[k]; paint(); } }, '×'))));
      paint();
      const pick = h('select', {}, paramChoices(su.kind).filter(n => !(n in (P.all || {}))).map(n => h('option', { value: n }, n)));
      editor = h('div', { class: 'panel form' },
        h('div', { class: 'hd' }, isNew ? `NEW ${short(su.kind)}` : `${short(su.kind)} ${su.pal}`, P.eos ? h('span', { class: 'r' }, `FROM EOS ${P.eos}`) : null),
        h('div', { class: 'two' }, h('label', {}, 'NUMBER', id), h('label', {}, 'LEVEL %', lv)),
        h('label', {}, 'LABEL', lb),
        su.kind !== 'ip' ? h('div', {}, h('div', { class: 'dim', style: { font: '11px var(--mono)', margin: '4px 0' } }, 'VALUES FOR EVERY FIXTURE THAT HAS THEM'), rows,
          h('div', { class: 'row', style: { marginTop: '6px' } }, pick, h('button', { onclick: () => { if (!pick.value) return; (P.all ||= {})[pick.value] = 100; su.ver++; lx.render(); } }, 'ADD VALUE'))) : null,
        paletteScope(P),
        h('div', { class: 'row' },
          h('button', { class: 'on', onclick: async () => {
            const r = await edit('savePalette', { kind: su.kind, id: isNew ? (P.id || '') : su.pal, label: P.label, level: P.level ?? null, all: P.all || {}, byType: P.byType || {}, byFixture: P.byFixture || {}, groups: P.groups || [] });
            if (r && r.ok !== false && !r.refused) { su.pal = r.id; su.pform = null; su.ver++; lx.render(); }
          } }, isNew ? 'RECORD' : 'UPDATE'),
          !isNew ? h('button', { class: 'danger', onclick: async () => {
            const c = await check('deletePalette', { kind: su.kind, id: su.pal });
            if (c && c.ok === false) return lx.toast(c.message?.toUpperCase() || 'REFUSED', true);
            const ok = await listDialog(`DELETE ${short(su.kind)} ${su.pal} ${(P.label || '').toUpperCase()}?`, [['THESE LOOKS USE IT, AND LOSE THAT PART', (c.looks || []).map(l => l.label)]], 'DELETE');
            if (ok) { await edit('deletePalette', { kind: su.kind, id: su.pal }); su.pal = null; su.pform = null; su.ver++; lx.render(); }
          } }, 'DELETE') : null),
        h('div', { class: 'note' }, 'A type value is what every fixture of that type plays. A single channel overrides its type, so one unit can sit off from the rest and still live in the same palette. Leave groups empty and it is studio-wide. Pick groups and it applies only there. Looks keep a reference, so updating a palette updates every look that uses it.'));
    }
    root.replaceChildren(h('div', { class: 'pad' },
      spaceBar([h('div', { class: 'seg' }, KINDS.map(([k, l]) => h('button', { class: su.kind === k ? 'sel' : '', onclick: () => { su.kind = k; su.pal = null; su.pform = null; su.ver++; lx.render(); } }, l))), editedTag(), resetBtn()]),
      h('div', { class: 'note', style: { marginBottom: '8px' } }, 'Focus and beam palettes are for moving lights; this rig has none, so they are not shown.'),
      h('div', { class: 'setup' },
        h('div', { class: 'panel' }, h('div', { class: 'hd' }, `${KINDS.find(x => x[0] === su.kind)[1]} PALETTES`, h('span', { class: 'r' }, String(list.length))),
          h('div', { class: 'pals scroll' },
            h('button', { class: su.pal === 'new' ? 'sel' : '', onclick: () => { su.pal = 'new'; su.pform = null; su.ver++; lx.render(); } }, h('b', {}, '+ NEW'), h('span', {}, 'record')),
            list.map(([id, p]) => { const sw = su.kind !== 'ip' ? swatch(p) : null; return h('button', { class: su.pal === id ? 'sel' : '', title: p.label, onclick: () => { su.pal = id; su.pform = null; su.ver++; lx.render(); } },
              h('b', {}, `${short(su.kind)} ${id}`), h('span', {}, p.label || ''), sw ? h('i', { class: 'sw', style: { background: sw } }) : p.level != null ? h('span', {}, `${p.level}%`) : null); }))),
        editor)));
  });

  // ---------- PLAYBACK ----------
  // Each look's playback priority (1-10, 5 normal, as an Eos cue list) and intensity merge. When looks stack, a
  // look at a higher priority keeps the addresses it names whatever fires after it at a lower one, until a base
  // look clears the stack; at equal priority the latest look wins (LTP), or, for an HTP look, the higher intensity.
  lx.addPage('playback', 'PLAYBACK', (root) => {
    ensure();
    if (!su.rig) return wait(root);
    const sp = spaces().find(s => s.id === su.space);
    // the stack panel is live, so the key carries what it shows
    const live = sp ? [sp.stack, sp.panic, (sp.held || []).length, sp.chase?.chase || sp.chase?.id || '', Object.keys(sp.manual || {}).length, Object.keys(sp.park || {}).length,
      (sp.lists || []).map(l => `${l.id}:${l.q}:${l.priority}`).join(','), (sp.subs || []).map(s => s.level).join(',')].join('|') : '';
    if (!fresh(root, `playback|${live}`)) return;
    const looks = (su.rig.looks || []).filter(l => l.name !== 'off');
    const lists = sp?.lists || [];
    const setPb = async (l, body) => {
      const r = await lx.act(`/api/spaces/${su.space}/looks/${l.name}/playback`, body);
      if (r && r.ok !== false && !r.refused) { lx.toast((r.held ? 'SAVED · ON AIR, TAKES EFFECT WHEN FIRED AGAIN' : `${l.label} · P${r.priority} ${String(r.intensity).toUpperCase()}`).toUpperCase()); await load(); }
    };
    const setList = async (L, priority) => {
      const r = await lx.act(`/api/spaces/${su.space}/lists/${encodeURIComponent(L.id)}/options`, { priority });
      if (r && r.ok !== false && !r.refused) lx.toast(`LIST ${L.id} · P${priority}`);
    };
    const prSel = (v, on) => h('select', { onchange: e => on(Number(e.target.value)) },
      Array.from({ length: 10 }, (_, i) => i + 1).map(n => h('option', { value: n, selected: n === v }, n === 5 ? '5 · NORMAL' : n === 8 ? '8 · HOLD' : String(n))));
    const role = (base, p) => base ? h('span', { class: 'tag' }, 'BASE') : p >= 8 ? h('span', { class: 'tag warn', title: 'Priority 8 and up holds over layers until the next base look' }, 'HOLD') : h('span', { class: 'tag prev' }, 'LAYER');
    const inStack = new Set(sp?.stack || []);
    const lookRow = l => {
      const odd = l.priority !== 5 || l.intensity === 'htp';
      return h('tr', { class: 'click' + (inStack.has(l.name) ? ' live' : ''), title: 'Puts TAKE on the command line', onclick: e => { if (!e.target.closest('select,button')) lx.cmdPut?.(`TAKE ${l.name}`); } },
        h('td', {}, inStack.has(l.name) ? h('b', {}, '▶ ', l.label) : l.label),
        h('td', { class: 'dim' }, (l.layer || '').toUpperCase()), h('td', {}, role(l.base, l.priority)),
        h('td', {}, prSel(l.priority, n => setPb(l, { priority: n }))),
        h('td', {}, h('div', { class: 'seg' }, [['ltp', 'LTP'], ['htp', 'HTP']].map(([k, t]) => h('button', { class: l.intensity === k ? 'sel' : '', onclick: () => l.intensity !== k && setPb(l, { intensity: k }) }, t)))),
        h('td', { class: 'act' }, odd ? h('button', { onclick: () => setPb(l, { priority: 5, intensity: 'ltp' }) }, 'NORMAL') : null));
    };
    const listRow = L => h('tr', { class: 'click' + (L.q != null ? ' live' : ''), onclick: e => { if (!e.target.closest('select,button')) lx.cmdPut?.(`GO LIST ${L.id}`); } },
      h('td', {}, L.q != null ? h('b', {}, '▶ ', `LIST ${L.id}`) : `LIST ${L.id}`, L.label ? h('span', { class: 'dim' }, ` ${L.label}`) : null),
      h('td', { class: 'dim' }, (L.mode || '').toUpperCase().replace('-', ' ')), h('td', {}, role(false, L.priority)),
      h('td', {}, prSel(L.priority, n => setList(L, n))), h('td', { class: 'dim' }, 'LTP'),
      h('td', { class: 'act' }, h('button', { onclick: () => { lx.curList = L.id; lx.go?.('cues') ?? (lx.page = 'cues', lx.render()); } }, 'CUES ▸')));
    const table = h('table', { class: 't pbt' },
      h('thead', {}, h('tr', {}, ['LOOK', 'LAYER', 'ROLE', 'PRIORITY', 'INTENSITY', ''].map(x => h('th', {}, x)))),
      h('tbody', {}, looks.map(lookRow), lists.length ? [h('tr', { class: 'sub' }, h('td', { colspan: 6 }, 'CUE LISTS · each list is its own layer')), ...lists.map(listRow)] : null));

    // CONTROL PRIORITY, highest first, with what is in each layer in this space now
    const subsUp = (sp?.subs || su.rig.subs || []).filter(s => (s.inhibit ? s.level < 100 : s.level > 0));
    const nMan = Object.keys(sp?.manual || {}).length, nPark = Object.keys(sp?.park || {}).length;
    const listsOn = lists.filter(l => l.q != null);
    const layer = (n, name, cls, what, now) => h('div', { class: `play ${cls}${now ? ' on' : ''}` },
      h('span', { class: 'n' }, String(n)), h('b', { class: 'nm' }, name), h('span', { class: 'what' }, what), h('span', { class: 'now' }, now || '—'));
    const stack = h('div', { class: 'panel' },
      h('div', { class: 'hd' }, 'CONTROL PRIORITY', h('span', { class: 'r' }, `${(sp?.name || '').toUpperCase()} · HIGHER WINS, PER ADDRESS`)),
      layer(8, 'WORK LIGHT', 'wl', 'Panic. Always wins.', sp?.panic ? 'ON' : ''),
      layer(7, 'WORK LT HOLD', 'wlh', 'Work-light group held at 0 unless the work look is up.', (sp?.held || []).length ? `${sp.held.length} held` : ''),
      layer(6, 'P · PARK', 'pk', 'Forced values. Survive TAKE and CLEAR MANUAL.', nPark ? `${nPark} addr` : ''),
      layer(5, 'M · MANUAL', 'mn', 'Operator values. Clear on TAKE or CLEAR.', nMan ? `${nMan} addr` : ''),
      layer(4, 'SUBMASTERS', 'sb', 'ADD by priority, INH scales down.', subsUp.length ? subsUp.map(s => `${s.label} ${s.level}%`).join(', ') : ''),
      layer(3, 'FX', 'fx', 'HIT, CHASE, PULSE.', sp?.chase ? String(sp.chase.label || sp.chase.chase || sp.chase.id || 'running').toUpperCase() : ''),
      layer(2, 'LOOKS + CUES', 'lk', 'One base, layers on top, holds (P8+) above layers. Each cue list is a layer.',
        [...(sp?.stack || []).map(n => looks.find(l => l.name === n)?.label || n), ...listsOn.map(l => `LIST ${l.id}/${l.q}`)].join(' + ')));
    const notes = h('div', { class: 'panel' }, h('div', { class: 'hd' }, 'HOW LOOKS MERGE'),
      h('ul', { class: 'note' },
        h('li', {}, 'Priority 1 to 10, 5 is normal. A higher-priority look keeps every address it names, whatever is fired after it at a lower priority. A base look still clears the stack.'),
        h('li', {}, 'At equal priority the latest wins (LTP).'),
        h('li', {}, 'HTP: intensity merges with the looks at its priority by the higher level. Colour and other parameters stay latest takes precedence.'),
        h('li', {}, 'Each change saves a new version of the look. On air, output keeps the old version until the look is fired again.')));
    root.replaceChildren(h('div', { class: 'pad' },
      spaceBar([]),
      h('div', { class: 'board2' },
        h('div', { class: 'panel' }, h('div', { class: 'hd' }, 'LOOKS AND LISTS', h('span', { class: 'r' }, `${looks.length} LOOKS · ${lists.length} LISTS`)), h('div', { class: 'scroll' }, table)),
        h('div', { class: 'bside' }, stack, notes))));
  });
  function addrList(channels) {
    const byU = {};
    for (const [k, pct] of Object.entries(channels || {})) {
      const [u, c] = k.split('/').map(Number);
      (byU[u] ||= []).push([c, pct]);
    }
    const parts = [];
    for (const u of Object.keys(byU).sort((a, b) => a - b)) {
      const rows = byU[u].sort((a, b) => a[0] - b[0]);
      for (let i = 0; i < rows.length;) {
        const pct = rows[i][1]; let j = i;
        while (j + 1 < rows.length && rows[j + 1][0] === rows[j][0] + 1 && rows[j + 1][1] === pct) j++;
        const span = j > i ? `${u}/${rows[i][0]}-${rows[j][0]}` : `${u}/${rows[i][0]}`;
        parts.push(pct === 100 ? span : `${span}@${pct}`);
        i = j + 1;
      }
    }
    return parts.join(', ');
  }
  function chanList(map) {
    const rows = Object.entries(map || {}).map(([c, p]) => [Number(c), Number(p)]).filter(([c]) => Number.isInteger(c)).sort((a, b) => a[0] - b[0]);
    const parts = [];
    for (let i = 0; i < rows.length;) {
      const pct = rows[i][1]; let j = i;
      while (j + 1 < rows.length && rows[j + 1][0] === rows[j][0] + 1 && rows[j + 1][1] === pct) j++;
      const span = j > i ? `${rows[i][0]}-${rows[j][0]}` : `${rows[i][0]}`;
      parts.push(pct === 100 ? span : `${span}@${pct}`);
      i = j + 1;
    }
    return parts.join(', ');
  }
  const emptySub = () => ({ id: null, label: '', groups: [], extra: [], omit: [], priority: 8, intensity: 'htp', inhibit: false, gq: '', cq: '' });
  lx.addPage('subs', 'SUBS', (root) => {
    ensure();
    if (!su.rig) return wait(root);
    // fader levels are live (state), the rest comes from the rig
    const liveSubs = spaces().find(x => x.id === su.space)?.subs || [];
    const lvl = new Map(liveSubs.map(x => [x.id, x.level]));
    if (!fresh(root, `subs|${liveSubs.map(x => x.level).join(',')}`)) return;
    const subs = (su.rig.subs || []).map(x => (lvl.has(x.id) ? { ...x, level: lvl.get(x.id) } : x));
    if (su.sub && su.sub !== NEW && !subs.some(s => s.id === su.sub)) { su.sub = null; su.subForm = null; }
    const groups = Object.entries(su.rig.groups || {});
    const fixtures = su.rig.fixtures || [];
    const groupFix = ids => { const inn = new Set(); for (const id of ids) for (const c of su.rig.groups[id]?.fixtures || []) inn.add(Number(c)); return inn; };
    // The form for the picked sub: its groups, plus the channels that differ from what the groups give.
    const formOf = s => {
      const has = new Set(Object.keys(s.fixtures || {}).map(Number)), inn = groupFix(s.groups || []);
      return { ...emptySub(), id: s.id, label: s.label, groups: [...(s.groups || [])], extra: [...has].filter(c => !inn.has(c)), omit: s.fixtures ? [...inn].filter(c => !has.has(c)) : [],
        priority: s.priority, intensity: s.intensity, inhibit: !!s.inhibit, legacy: !s.fixtures && s.channels ? s.channels : null };
    };
    const pickS = id => { const i = subs.findIndex(s => s.id === id); if (i >= 0) lx.cmdPut?.(`SUB ${i + 1}`); su.sub = id; su.subForm = id === NEW ? emptySub() : id ? formOf(subs.find(s => s.id === id)) : null; su.ver++; lx.render(); };
    if (!su.sub && subs.length) { su.sub = subs[0].id; su.subForm = formOf(subs[0]); }
    if (!su.sub && !subs.length) { su.sub = NEW; su.subForm = emptySub(); }
    const form = su.subForm ||= su.sub === NEW ? emptySub() : formOf(subs.find(s => s.id === su.sub));
    const cur = form.id ? subs.find(s => s.id === form.id) : null;
    const bodyOf = s => ({ id: s.id, label: s.label, fixtures: s.fixtures || undefined, channels: s.fixtures ? undefined : s.channels, groups: s.groups || [], priority: s.priority, intensity: s.intensity, inhibit: !!s.inhibit });
    const chosen = () => {
      const ch = groupFix(form.groups);
      for (const c of form.omit) ch.delete(Number(c));
      for (const c of form.extra) ch.add(Number(c));
      return ch;
    };
    const inSub = chosen();
    const save = async () => {
      let body = form.legacy ? { ...bodyOf(cur), label: form.label, priority: form.priority, intensity: form.intensity, inhibit: form.inhibit }
        : { id: form.id || undefined, label: form.label, fixtures: Object.fromEntries([...inSub].map(c => [c, 100])), groups: form.groups, priority: form.priority, intensity: form.intensity, inhibit: form.inhibit };
      if (!body.id && body.label) {
        const slug = body.label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        const had = subs.find(s => s.label.toLowerCase() === body.label.trim().toLowerCase() || s.id === slug);
        if (had && !(await lx.confirm(`RECORD OVER ${had.label.toUpperCase()}? THE STORED TARGET IS REPLACED.`, 'RECORD OVER'))) return;
        if (had) body = { ...body, id: had.id };
      }
      const r = await lx.act(`/api/spaces/${su.space}/subs`, body);
      if (r && r.ok !== false && !r.refused) { lx.toast(`${(body.label || 'SUB').toUpperCase()} SAVED`); su.sub = r.id || body.id || null; su.subForm = null; await load(); }
    };
    const setLevel = (s, level) => lx.cmdRun?.(`SUB ${subs.findIndex(x => x.id === s.id) + 1} AT ${level}`);
    const applyChanSet = next => { const inn = groupFix(form.groups); form.omit = [...inn].filter(c => !next.has(c)); form.extra = [...next].filter(c => !inn.has(c)); lx.cmdPut?.(lx.chLine(next)); su.ver++; lx.render(); };
    // group picks are by catalog entry (a group and its universe copies are one GROUP n)
    const catalog = lx.groupCatalog(su.rig);
    const onKeys = () => new Set(catalog.filter(e => e.ids.length && e.ids.every(id => form.groups.includes(id))).map(e => e.key));
    const toggleGroup = (key, ev, order) => {
      const r = lx.rangeClick(order || [key], onKeys(), form.ga, key, ev); form.ga = r.anchor;
      const picked = catalog.filter(e => r.selected.has(e.key));
      form.groups = picked.flatMap(e => e.ids);
      lx.cmdPut?.(lx.chLine(picked.map(e => e.num), 'GROUP'));
      su.ver++; lx.render();
    };
    const toggleChan = (ch, ev, order) => { const r = lx.rangeClick(order || [ch], new Set(inSub), form.ca, ch, ev); form.ca = r.anchor; applyChanSet(r.selected); };
    const pickBox = (items, on, placeholder, key, asTable) => {
      const paint = (q) => {
        const qq = q.trim().toLowerCase();
        const matched = items.filter(it => it.on || (qq && it.q.includes(qq)));
        const slice = matched.slice(0, 80);
        const order = slice.map(it => it.id);
        const row = it => {
          const click = e => { if (e.shiftKey) e.preventDefault(); on(it.id, e, order); };
          return asTable
            ? h('tr', { class: 'click' + (it.on ? ' sel' : ''), title: it.title, onmousedown: e => { if (e.shiftKey) e.preventDefault(); }, onclick: click }, h('td', {}, it.text))
            : h('button', { class: it.on ? 'sel' : '', title: it.title, onmousedown: e => { if (e.shiftKey) e.preventDefault(); }, onclick: click }, it.text);
        };
        box.replaceChildren(...(slice.length ? slice.map(row) : [asTable ? h('tr', {}, h('td', {}, qq ? 'No matches' : 'Type to find one')) : h('div', { class: 'note' }, qq ? 'No matches' : 'Type to find one')]));
        more.textContent = matched.length > slice.length ? `Showing ${slice.length} of ${matched.length}. Shift selects a range, Ctrl adds or removes one.` : 'Click selects. Shift selects the range. Ctrl adds or removes one.';
      };
      const box = asTable ? h('tbody', {}) : h('div', { class: 'chips' });
      const more = h('div', { class: 'note' }, '');
      const input = h('input', { placeholder, value: form[key] || '' });
      input.addEventListener('input', e => { form[key] = e.target.value; paint(e.target.value); });
      paint(form[key] || '');
      const list = asTable ? h('div', { class: 'scroll', style: { maxHeight: '220px' } }, h('table', { class: 't pick' }, box)) : h('div', { class: 'pickbox' }, box);
      return h('div', {}, input, list, more);
    };

    // LIST: slot, ADD/INH, name, fader level
    const active = s => (s.inhibit ? s.level < 100 : s.level > 0);
    const aside = h('div', { class: 'panel blist' },
      h('div', { class: 'hd' }, 'SUBS', h('span', { class: 'r' }, String(subs.length))),
      h('div', { class: 'brows' }, subs.length ? subs.map((s, i) => h('button', { class: 'brow' + (s.id === su.sub ? ' sel' : ''), onclick: () => pickS(s.id) },
        h('span', { class: 'num' }, String(i + 1)), h('span', { class: `tag ${s.inhibit ? 'inh' : 'addt'}` }, s.inhibit ? 'INH' : 'ADD'),
        h('span', { class: 'lb' }, s.label), h('b', { class: `lv ${active(s) ? (s.inhibit ? 'down' : 'up') : 'off'}` }, `${s.level}%`))) : h('div', { class: 'note' }, 'No submasters yet.')),
      h('button', { class: 'add' + (su.sub === NEW ? ' sel' : ''), onclick: () => pickS(NEW) }, '+ NEW SUB'));

    // EDITOR
    const onK = onKeys();
    const groupItems = catalog.map(g => ({ id: g.key, on: onK.has(g.key), text: `${g.num}  ${g.label}`, title: g.label, q: `${g.num} ${g.label} ${g.ids.join(' ')}`.toLowerCase() }));
    const selText = lx.formatSelection(catalog, { groupIds: form.groups, except: form.omit, plus: form.extra, action: form.inhibit ? 'RECORD INHIBIT SUB' : 'RECORD SUB' }) || 'NONE';
    const selInput = h('input', { class: 'cl', placeholder: 'GROUP 23 EXCEPT 8 12', title: 'Group number or name, then EXCEPT and the channels to leave out. + adds a channel. CLEAR empties the line.' });
    const applySel = () => {
      const r = lx.parseSelection(selInput.value, catalog, new Set(fixtures.map(f => f[0])));
      if (r.error) return lx.toast(r.error, true);
      form.groups = r.groups; form.omit = r.except; form.extra = r.plus; selInput.value = ''; su.ver++; lx.render();
    };
    selInput.addEventListener('keydown', e => { if (e.key === 'Enter') applySel(); });
    const chanItems = fixtures.map(f => ({ id: f[0], on: inSub.has(f[0]), text: `${f[0]} ${f[4] || prof(f[1])?.model || ''}`.trim(), title: `${f[0]} ${f[4] || ''} ${prof(f[1])?.model || f[1]}`, q: `${f[0]} ${f[4] || ''} ${prof(f[1])?.model || ''} ${f[1]}`.toLowerCase() }));
    const summary = chanList(Object.fromEntries([...inSub].map(c => [c, 100])));
    const typeBtn = (inh, t) => h('button', { class: 'type' + (form.inhibit === inh ? (inh ? ' inh sel' : ' sel') : ''), onclick: () => { form.inhibit = inh; su.ver++; lx.render(); } }, t);
    const contents = form.legacy
      ? h('div', { class: 'note' }, `Addresses: ${addrList(form.legacy)}. This sub was made from addresses; record it again from groups or channels to change them here.`)
      : h('div', {},
        h('div', { class: 'cmd selcmd' }, h('span', { class: 'mut' }, 'SELECT'), h('span', { class: 'clread', title: selText }, selText), selInput, h('button', { onclick: applySel }, 'ENTER')),
        h('div', { class: 'two' },
          h('div', {}, h('div', { class: 'mut sm' }, `GROUPS · ${form.groups.length}`), groupItems.length ? pickBox(groupItems, toggleGroup, 'Find a group', 'gq') : h('div', { class: 'note' }, 'No groups in this space.')),
          h('div', {}, h('div', { class: 'mut sm' }, `CHANNELS · ${inSub.size}`), chanItems.length ? pickBox(chanItems, toggleChan, 'Find a channel', 'cq', true) : h('div', { class: 'note' }, 'No fixtures patched.'))),
        h('div', { class: 'note' }, summary ? `IN THIS SUB: ${summary}` : 'Nothing selected. Groups fill their fixtures. Channels add or remove a single fixture.'));
    const main = h('div', { class: 'bmain bcol' },
      h('div', { class: 'panel form' },
        h('div', { class: 'hd' }, form.id ? `SUB ${subs.findIndex(s => s.id === form.id) + 1} · ${(cur?.label || '').toUpperCase()}` : 'NEW SUB'),
        h('div', { class: 'two' },
          h('label', {}, 'NAME', h('input', { value: form.label, placeholder: 'Desk dim', oninput: e => { form.label = e.target.value; } })),
          h('div', { class: 'f' }, h('span', { class: 'mut sm' }, 'TYPE'), h('div', { class: 'types' }, typeBtn(false, 'ADD ▲'), typeBtn(true, 'INH ▼')))),
        h('div', { class: 'mut sm' }, 'CONTENTS'), contents,
        h('div', { class: 'row more' },
          form.inhibit ? h('span', { class: 'mut' }, 'INHIBITIVE: no priority') : h('label', { class: 'inl' }, 'PRIORITY ', h('select', { onchange: e => { form.priority = Number(e.target.value); } }, Array.from({ length: 10 }, (_, i) => i + 1).map(n => h('option', { value: n, selected: n === form.priority }, n === 8 ? '8 · OVER CUES' : String(n))))),
          form.inhibit ? null : h('div', { class: 'seg' }, [['htp', 'HTP'], ['ltp', 'LTP']].map(([k, t]) => h('button', { class: form.intensity === k ? 'sel' : '', onclick: () => { form.intensity = k; su.ver++; lx.render(); } }, t))),
          h('span', { class: 'mut', style: { marginLeft: 'auto' } }, form.inhibit ? 'Fader at full leaves the stage alone; pulling it down limits these channels.' : 'Fader at 0 adds nothing. HTP takes the brighter level when priority matches the cue.'))),
      cur ? h('div', { class: 'panel' },
        h('div', { class: 'hd' }, 'FADER', h('span', { class: 'r' }, cur.inhibit ? 'INH · 100 = NO EFFECT' : 'ADD · 0 = NO EFFECT')),
        h('div', { class: 'row fader' },
          h('input', { type: 'range', min: 0, max: 100, value: cur.level, oninput: e => { e.target.nextSibling.textContent = `${e.target.value}%`; }, onchange: e => setLevel(cur, Number(e.target.value)) }),
          h('b', { class: 'pct' }, `${cur.level}%`),
          h('button', { onclick: () => setLevel(cur, 0) }, '0'), h('button', { onclick: () => setLevel(cur, 100) }, 'FULL')),
        h('div', { class: 'note' }, `Command line: SUB ${subs.findIndex(s => s.id === cur.id) + 1} AT 70 TIME 3`)) : null);

    const side = h('div', { class: 'bside' },
      h('button', { class: 'on big', onclick: save }, form.id ? 'UPDATE SUB' : 'ADD SUB'),
      form.id ? h('button', { class: 'big', onclick: () => pickS(form.id) }, 'UNDO CHANGES') : null,
      cur ? h('button', { class: 'danger big', onclick: async () => { if (await lx.confirm(`DELETE SUBMASTER ${cur.label.toUpperCase()}?`, 'DELETE')) { const r = await lx.act(`/api/spaces/${su.space}/subs/${cur.id}/delete`, {}); if (r && r.ok !== false && !r.refused) { su.sub = null; su.subForm = null; await load(); } } } }, 'DELETE SUB') : null,
      h('div', { class: 'panel' }, h('div', { class: 'hd' }, 'HOW SUBS MERGE'),
        h('div', { class: 'note' }, 'ADD: priority 8 and HTP by default, so a sub that is up wins over a normal cue; a fader at 0 leaves the cue alone.'),
        h('div', { class: 'note' }, 'INH: scales its channels down. At full nothing changes.'),
        h('div', { class: 'note' }, 'Manual and PARK sit above subs; the work light above everything.')));

    root.replaceChildren(h('div', { class: 'pad' }, spaceBar([]), h('div', { class: 'board3' }, aside, main, side)));
  });

  // ---------- TALLY ----------
  // TSL UMD to the multiviewer: each space's live look as under-monitor text, red tally on air, green live, amber work
  // light. The leading copy sends; the station file gives the default, an edit here replaces it on both copies.
  const tl = { data: null, loading: false, ver: 0, form: {} };
  async function tload() { tl.loading = true; const r = await backend.call('GET', '/api/setup/tsl').catch(e => ({ ok: false, message: e.message })); tl.loading = false; tl.data = r; tl.ver++; lx.render(); }
  lx.addPage('tally', 'TALLY', (root) => {
    if (!tl.data && !tl.loading) tload();
    if (!tl.data) return root.replaceChildren(h('div', { class: 'pad dim' }, 'LOADING…'));
    const k = `tally|${tl.ver}`; if (root.dataset.k === k) return; root.dataset.k = k;
    if (tl.data.ok === false) return root.replaceChildren(h('div', { class: 'pad dim' }, (tl.data.message || 'NOT AVAILABLE').toUpperCase()));
    const save = async (id, tsl) => {
      const r = await lx.act(`/api/setup/tsl/${id}`, { tsl });
      if (r && r.ok !== false && !r.refused) { lx.toast((r.message || 'SAVED').toUpperCase()); delete tl.form[id]; await tload(); }
    };
    const row = S => {
      const cur = tl.data.spaces?.[S.id] || null;
      const F = tl.form[S.id] ||= { protocol: cur?.protocol || 'off', host: cur?.host || '', port: cur?.port || 4003, version: cur?.version || '3.1', index: cur?.index ?? 0, screen: cur?.screen ?? 0, label: cur?.label ?? '' };
      const inp = (key, attrs = {}) => h('input', { value: F[key] ?? '', oninput: e => { F[key] = attrs.type === 'number' ? Number(e.target.value) : e.target.value; }, ...attrs });
      const seg = (key, opts) => h('div', { class: 'seg' }, opts.map(([v, t]) => h('button', { class: String(F[key]) === v ? 'sel' : '', onclick: () => { F[key] = v; if (key === 'version') F.port = v === '5' ? 8900 : 4003; tl.ver++; lx.render(); } }, t)));
      const st = Object.values(tl.data.status || {}).find(x => x.space === S.id);
      return h('tr', {},
        h('td', {}, S.name, h('div', { class: 'mut', style: { fontSize: '11px' } }, cur ? (cur.from === 'setup' ? 'SET HERE' : 'STATION FILE') : 'NOT SET')),
        h('td', {}, seg('protocol', [['off', 'OFF'], ['udp', 'UDP'], ['tcp', 'TCP']])),
        h('td', {}, seg('version', [['3.1', '3.1'], ['5', '5.0']])),
        h('td', {}, inp('host', { placeholder: '10.0.0.50', style: { width: '130px' } })),
        h('td', {}, inp('port', { type: 'number', min: 1, max: 65535, style: { width: '76px' } })),
        h('td', {}, inp('index', { type: 'number', min: 0, max: F.version === '5' ? 65534 : 126, style: { width: '64px' } })),
        h('td', {}, F.version === '5' ? inp('screen', { type: 'number', min: 0, style: { width: '54px' } }) : h('span', { class: 'mut' }, '—')),
        h('td', {}, inp('label', { placeholder: S.name.toUpperCase(), style: { width: '110px' } })),
        h('td', { class: 'act' }, h('button', { class: 'on', onclick: () => save(S.id, { ...F, label: F.label === '' ? null : F.label }) }, 'SAVE'),
          cur?.from === 'setup' ? h('button', { onclick: () => save(S.id, null) }, 'STATION FILE') : null),
        h('td', { class: st ? (st.ok ? 'live' : 'warn') : 'mut', style: { fontSize: '11px' } }, st ? (st.ok ? `"${st.text}"` : st.error) : ''));
    };
    root.replaceChildren(h('div', { class: 'pad' },
      h('div', { class: 'panel' }, h('div', { class: 'hd' }, 'TSL UMD TO THE MULTIVIEWER', h('span', { class: 'r' }, tl.data.sending ? 'THIS COPY IS SENDING' : 'THE LEADING COPY SENDS')),
        h('div', { class: 'scroll' }, h('table', { class: 't' },
          h('thead', {}, h('tr', {}, ['SPACE', 'PROTOCOL', 'TSL', 'HOST', 'PORT', 'INDEX', 'SCREEN', 'TEXT', '', 'LAST SENT'].map(x => h('th', {}, x)))),
          h('tbody', {}, spaces().map(row)))),
        h('div', { class: 'note', style: { marginTop: '8px' } }, 'Text is the label and the live look (STUDIO: NIGHT + ATG, WORK LIGHT, FX 49ERS). TSL 3.1: tally 1 on air, 2 live, 3 work light; 16 characters. TSL 5.0: left tally red on air, right tally green live or amber work light; UTF-16 text. Sent on every change and refreshed every 2 seconds.'),
        h('div', { class: 'note' }, 'Stream Deck keys light from the live look the same way: Companion polls /api/companion/vars (see the Companion map).'),
        h('div', { class: 'row', style: { marginTop: '8px' } }, h('button', { onclick: () => tload() }, 'REFRESH'), backend.demo ? null : h('a', { href: '/status', target: '_blank', class: 'mut' }, 'OPEN STATUS PAGE')))));
  });
})();
