// QLX web UI: STAGE, the stage map. One space at a time, every fixture as a dot in its level and colour.
//   LIVE: what goes out.  STAGE: with the programmer, even on air (where the blind work shows).
//   NEXT: a look as it would be with TAKE (preview before take).
// Fixtures sit where the show file's fixtures.<id>.map says ({ x, y } in % of the plan); the rest line up in rows.
// Tap a fixture to select it. Ctrl toggles, Shift selects through from the last tap. ONE, ADD and THRU match those.
(() => {
  const Q = window.QLX, { h, $ } = Q;
  let view = Q.store.get('qlx.stage.view') || 'stage', look = null, timer = null, prev = null, pending = null;
  const previewKey = S => JSON.stringify([S?.id, look, Q.show?.seq]);

  // A fixture's button (dot, number, label) is never wider than the column pitch, so neighbours can't overlap and take
  // each other's clicks (the later one is drawn on top). Fixtures placed by map keep the full width.
  const FIXTURE_WIDTH_PX = 58;
  function layout(S) {
    const n = S.fixtures.length, cols = Math.max(4, Math.ceil(Math.sqrt(n * 1.8)));
    const free = S.fixtures.filter(id => !Q.show.fixtures[id].map);
    const width = `min(${FIXTURE_WIDTH_PX}px, ${(88 / cols).toFixed(3)}%)`;
    return Object.fromEntries(S.fixtures.map(id => {
      const m = Q.show.fixtures[id].map;
      if (m) return [id, m];
      const k = free.indexOf(id), r = Math.floor(k / cols), c = k % cols, rows = Math.ceil(free.length / cols);
      return [id, { x: 6 + (88 * (c + 0.5)) / cols, y: 8 + (84 * (r + 0.5)) / Math.max(rows, 1), width }];
    }));
  }
  // On a dense rig the buttons still overlap top to bottom (dot, number, label and level are taller than a row), so
  // a pointer click goes to the fixture whose dot and number are nearest, not to whichever button is drawn on top.
  // A keyboard click (detail 0) keeps the focused button.
  const PICK_RADIUS_PX = 48;
  function nearestFixture(e, S, fallbackId) {
    const map = $('#smap');
    if (!map || !e.detail) return fallbackId;
    let bestId = fallbackId, bestDistance = Infinity;
    S.fixtures.forEach((id, k) => {
      const el = map.children[k], dot = el?.querySelector('i'), num = el?.querySelector('b');
      if (!dot || !num) return;
      const a = dot.getBoundingClientRect(), b = num.getBoundingClientRect();
      const distance = Math.hypot(e.clientX - (a.left + a.width / 2), e.clientY - (a.top + b.bottom) / 2);
      if (distance < bestDistance) { bestDistance = distance; bestId = id; }
    });
    return bestDistance <= PICK_RADIUS_PX ? bestId : fallbackId;
  }
  function selectedIds() {
    const out = new Set();
    for (const t of Q.bar?.targets || []) {
      const minus = t.startsWith('-'), body = t.replace(/^-/, '');
      const [kind, ref] = body.split(/:(.*)/s);
      let ids = [];
      if (kind === 'fix') ids = [ref];
      else if (kind === 'group') ids = Q.show.groups[ref]?.members || [];
      else if (kind === 'range') { const [a, b] = ref.split('-').map(Number); for (let n = Math.min(a, b); n <= Math.max(a, b); n++) ids.push(String(n)); }
      for (const id of ids) minus ? out.delete(id) : out.add(id);
    }
    return out;
  }
  function paint() {
    const S = Q.spaceOf(), map = $('#smap'); if (!S || !map) return;
    const sw = view === 'next' ? (prev?.key === previewKey(S) ? prev.frame : null) : Q.levels[S.id];
    const before = view === 'next' ? sw?.program : Q.priorLevels[S.id], sel = selectedIds();
    S.fixtures.forEach((id, k) => {
      const el = map.children[k]; if (!el) return;
      const i = sw?.i[k], c = sw?.c[k] || '#e8e8e8';
      el.classList.toggle('sel', sel.has(id));
      el.style.setProperty('--c', c); el.style.setProperty('--a', String(0.1 + 0.9 * (i ?? 0) / 100));
      Q.paintIntensity(el.querySelector('em'), Number.isFinite(i) ? String(i) : '',
        Q.hasIntensity(id) ? Q.intensityDirection(before?.i[k], i) : '');
    });
  }
  async function fetchNext() {
    const S = Q.spaceOf(); if (view !== 'next' || !S) return;
    const key = previewKey(S);
    if (pending?.key === key) return;
    const request = { key };
    pending = request;
    const r = await Q.call('GET', `/api/preview?space=${encodeURIComponent(S.id)}&look=${encodeURIComponent(look || '')}`).catch(() => null);
    if (pending !== request) return;
    pending = null;
    if (Q.page !== 'stage' || view !== 'next' || previewKey(Q.spaceOf()) !== key) return;
    prev = r?.ok ? { key, frame: r } : null;
    paint();
  }

  Q.addPage('stage', {
    mount(root) {
      root.append(h('div', { class: 'pad stage' }, h('div', { class: 'row', id: 'sbar' }), h('div', { class: 'smap', id: 'smap' })));
      clearInterval(timer); timer = setInterval(fetchNext, 400);
    },
    leave() { clearInterval(timer); pending = prev = null; },
    render() {
      const S = Q.spaceOf(); if (!S) return;
      Q.wantLevels(view === 'next' ? [] : [S.id], view === 'stage');
      const looks = Object.entries(Q.show.looks).filter(([, L]) => L.space === S.id);
      if (look && Q.show.looks[look]?.space !== S.id) look = null;
      if (view === 'next' && prev?.key !== previewKey(S)) fetchNext();
      // Only rebuild the bar when what it shows changes, never on a level tick (it holds two dropdowns).
      const bar = $('#sbar'), sig = `${S.id}|${view}|${look}|${Q.show.seq}|${Q.selMode}`;
      if (bar.dataset.sig === sig) { paint(); return; }
      bar.dataset.sig = sig;
      // replaceChildren prints null as "null", so the hidden NEXT controls are filtered out.
      bar.replaceChildren(...[
        h('span', { class: 'hd' }, 'STAGE'),
        h('select', { onchange: e => Q.setSpace(e.target.value) }, Q.show.spaces.map(x => h('option', { value: x.id, selected: x.id === S.id }, x.name.toUpperCase()))),
        h('div', { class: 'seg' }, [['live', 'PROGRAM', 'What is on program'], ['stage', 'STAGE', 'Program plus programmer'], ['next', 'NEXT', 'Look preview after TAKE']].map(([id, l, t]) =>
          h('button', { class: view === id ? 'sel' : '', title: t, onclick: () => {
            if (view === id) return;
            view = id; pending = prev = null; Q.store.set('qlx.stage.view', id);
            Q.feedback(`STAGE VIEW · ${l}`); Q.render();
          } }, l))),
        view === 'next' ? h('select', { onchange: e => {
          look = e.target.value || null; Q.feedback(`STAGE PREVIEW · ${Q.name('look', look)}`); paint(); Q.render();
        } },
          h('option', { value: '' }, 'HOME'), looks.map(([id, L]) => h('option', { value: id, selected: id === look }, L.name.toUpperCase()))) : null,
        view === 'next' ? h('button', { class: look ? 'on' : '', disabled: !look, onclick: () => look && Q.send({ op: 'fire', look }) }, 'TAKE') : null,
        Q.selModes(),
        h('span', { class: 'dim m fixn' }, `${S.fixtures.length} FIXTURES`)].filter(Boolean));
      const map = $('#smap');
      if (map.dataset.s !== `${S.id}:${Q.show.seq}`) {
        map.dataset.s = `${S.id}:${Q.show.seq}`;
        const pos = layout(S);
        map.replaceChildren(...S.fixtures.map(id => {
          const F = Q.show.fixtures[id];
          return h('button', { class: 'fx', style: { left: `${pos[id].x}%`, top: `${pos[id].y}%`, ...(pos[id].width ? { width: pos[id].width } : {}) }, title: `${Q.chNo(id)} ${F.label} · ${F.universe}/${F.address} · ${F.params.join(' ')}`,
            onclick: e => Q.pick(e, nearestFixture(e, S, id), [...S.fixtures].sort((a, b) => Number(Q.chNo(a)) - Number(Q.chNo(b)) || String(a).localeCompare(String(b)))) }, h('i'), h('b', {}, Q.chNo(id)), h('span', {}, F.label), h('em'));
        }));
      }
      paint();
    },
    onLevels() { paint(); },
  });
})();
