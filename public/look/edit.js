// QLX web UI: EDIT pages. Everything here is a typed line on this tab's command line (the bar shows it and the
// trigger log records it), so a button teaches the line and the line does what the button does.
//   PROGRAMMER: select groups and fixtures, set levels, colour and palettes, record and update looks and overlays.
//   LIBRARY: the space's looks, overlays and FX: open, take, update, copy, label, delete, and their fields.
//   GROUPS and PALETTES: select or apply, record from the selection, label, delete. No Setup PIN (AC, Dec 6).
(() => {
  const Q = window.QLX, { h, $ } = Q;
  const U = s => String(s).toUpperCase();
  const groupRef = id => { const G = Q.show.groups[id]; return `GROUP ${G?.number ?? id}`; };
  // A palette's typed form (CP 5, IP 5, PR 5, PALETTE name) and its label (CP 5, IP 5, PRESET 5, name). No kind = preset.
  const palRef = id => { const P = Q.show.presets[id]; const k = { color: 'CP', intensity: 'IP', all: 'PR' }[P?.palette ?? 'all']; return P && P.number != null ? `${k} ${P.number}` : `PALETTE ${id}`; };
  const palLabel = id => { const P = Q.show.presets[id]; return P?.number != null && (P.palette ?? 'all') === 'all' ? `PRESET ${P.number}` : P?.number != null ? palRef(id) : U(P?.name ?? id); };
  const groupsOf = S => Object.entries(Q.show.groups).filter(([, G]) => G.members.some(f => Q.show.fixtures[f]?.space === S.id));
  const ask = async (text, line, value = '') => { const v = await Q.prompt(text, value); if (v) Q.line(line(v)); };
  // The bar's selection as fixture ids (groups expanded, "-" items taken out), to light what's selected.
  const selectedFixtures = () => {
    const out = new Set();
    for (const t of Q.bar?.targets || []) {
      const minus = t.startsWith('-'), [kind, ref] = t.replace(/^-/, '').split(/:(.*)/s);
      let ids = [];
      if (kind === 'group') ids = Q.show.groups[ref]?.members || [];
      else if (kind === 'fix') ids = [ref];
      else if (kind === 'range') { const [a, b] = ref.split('-').map(Number); for (let n = Math.min(a, b); n <= Math.max(a, b); n++) ids.push(String(n)); }
      for (const id of ids) minus ? out.delete(id) : out.add(id);
    }
    return out;
  };

  // ---------- PROGRAMMER ----------
  let layers = null, layersSeq = -1, layerRequest, layerDirections = {}, layerTimer;
  const layerKey = (layer, fixture) => JSON.stringify([layer, fixture]);
  const layerRows = data => [...(data?.programmer || []).map(e => ['PROG', e]), ...(data?.manual || []).map(e => ['MANUAL', e])];
  async function loadLayers() {
    const S = Q.spaceOf(); if (!S) return;
    const request = { space: S.id, seq: Q.show.seq };
    layerRequest = request;
    const sample = await Q.call('GET', `/api/layers?space=${encodeURIComponent(S.id)}`).catch(() => null);
    if (layerRequest !== request) return;
    layerRequest = null;
    if (Q.page !== 'programmer' || Q.spaceOf()?.id !== request.space || Q.show.seq !== request.seq || !Q.connected) return;
    const before = new Map(layerRows(layers).filter(([, e]) => e.p === 'intensity').map(([l, e]) => [layerKey(l, e.f), e.v]));
    layers = sample?.ok ? sample : null;
    layerDirections = Object.fromEntries(layerRows(layers).filter(([, e]) => e.p === 'intensity').map(([l, e]) => {
      const key = layerKey(l, e.f);
      return [key, Q.intensityDirection(before.get(key), e.v)];
    }));
    const t = $('#ltab'); if (t) drawLayers(t);
    return true;
  }
  function drawLayers(t) {
    const rows = layerRows(layers);
    t.replaceChildren(h('tr', {}, ['LAYER', 'FIXTURE', 'PARAM', 'VALUE', 'FROM'].map(x => h('th', {}, x))),
      ...(rows.length ? rows.map(([l, e]) => {
        const text = e.v == null ? '—' : String(e.v), value = h('td', {}, text);
        if (e.p === 'intensity') Q.paintIntensity(value, text, layerDirections[layerKey(l, e.f)] || '');
        return h('tr', {}, h('td', { class: l === 'MANUAL' ? 'manual' : '' }, l), h('td', {}, `${Q.chNo(e.f)} ${Q.show.fixtures[e.f]?.label || ''}`.trim()), h('td', {}, U(e.p)), value, h('td', { class: 'dim' }, e.preset ? palRef(e.preset) : ''));
      })
        : [h('tr', {}, h('td', { colspan: 5, class: 'dim' }, 'EMPTY: SELECT, THEN AT 70 OR A PALETTE'))]));
  }
  // Channel tiles separate identity, on-stage level, and layer/selection state.
  // The selection posts to the command line, ready for AT 50.
  let chView = Q.store.get('qlx.prog.view') || 'all', chSig = '';
  const CH_VIEWS = [['all', 'ALL'], ['sel', 'SELECTED'], ['prog', 'PROGRAMMER'], ['lit', 'LIT']];
  const chOrder = ids => [...ids].sort((a, b) => {
    const na = Number(Q.chNo(a)), nb = Number(Q.chNo(b));
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    return String(a).localeCompare(String(b), undefined, { numeric: true });
  });
  const progFix = () => new Set((layers?.programmer || []).map(e => e.f));
  const manFix = () => new Set((layers?.manual || []).map(e => e.f));
  function paintChannels() {
    const S = Q.spaceOf(), grid = $('#chgrid'); if (!S || !grid) return;
    const sw = Q.levels[S.id], before = Q.priorLevels[S.id];
    const idx = new Map(S.fixtures.map((id, k) => [id, k]));
    for (const el of grid.children) {
      const k = idx.get(el.dataset.id); if (k == null) continue;
      const i = sw?.i[k], hasLevel = Number.isFinite(i);
      el.style.setProperty('--c', sw?.c[k] || '#e8e8e8'); el.style.setProperty('--a', String(hasLevel ? i / 100 : 0));
      const readout = el.querySelector('.ch-level');
      Q.paintIntensity(readout, hasLevel ? `${Math.round(i)}%` : '—',
        Q.hasIntensity(el.dataset.id) ? Q.intensityDirection(before?.i[k], i) : '');
      readout.classList.toggle('quiet', !hasLevel || i === 0);
    }
  }
  function channelTile(fixture, id, shown, { selected, programmed, manual }) {
    const number = Q.chNo(id);
    return h('button', {
      class: 'ch' + (selected ? ' sel' : ''), 'data-id': id,
      'aria-pressed': String(selected),
      title: `${number} ${fixture.label} · ${fixture.universe}/${fixture.address}${programmed ? ' · in the programmer' : ''}${manual ? ' · MANUAL' : ''}. Click selects. Ctrl toggles. Shift selects through.`,
      onclick: e => Q.pick(e, id, shown),
    },
    h('span', { class: 'ch-top' }, h('b', { class: 'ch-number' }, number),
      h('span', { class: 'ch-state', 'aria-hidden': 'true' },
        programmed ? h('span', { class: 'ch-layer' }, 'P') : null,
        manual ? h('span', { class: 'ch-layer' }, 'M') : null,
        selected ? h('span', { class: 'ch-check' }, '✓') : null)),
    h('span', { class: 'ch-level quiet' }, '—'),
    h('span', { class: 'ch-name' }, fixture.label),
    h('span', { class: 'ch-swatch', 'aria-hidden': 'true' }));
  }
  // RECORD actions: first in the side column, so they're in view without scrolling.
  const recordBar = () => h('div', { class: 'precord' },
    h('button', { class: 'on', onclick: () => ask('Record programmer as look. Name:', v => `RECORD LOOK ${v}`) }, 'RECORD LOOK…'),
    h('button', { onclick: () => ask('Record stage output as look. Name:', v => `RECORD LOOK ${v} STAGE`) }, 'RECORD STAGE…'),
    h('button', { onclick: () => ask('Record programmer as overlay. Name:', v => `RECORD OVERLAY ${v}`) }, 'RECORD OVERLAY…'),
    h('button', { title: 'Update the open look from the programmer', onclick: () => Q.line('UPDATE') }, 'UPDATE'),
    h('button', { class: 'danger', title: 'Empty the programmer (CLEAR)', onclick: () => Q.line('CLEAR') }, 'CLEAR PROG'),
    h('button', { class: 'danger', title: 'Drop manual levels (CLEAR MANUAL)', onclick: () => Q.line('CLEAR MANUAL') }, 'CLEAR MANUAL'));
  // What the programmer holds, on the page itself (the PROG chip in the status rail says the same).
  const PINPROG_SHOWN = 12;
  const fixWord = id => (/^\d+$/.test(id) ? `CH ${id}` : `FIX ${id}`);
  function inProgrammer(st, prog) {
    const box = $('#pinprog'); if (!box) return;
    const ids = [...prog], F = Q.show.fixtures;
    const sig = [ids.join(','), !!st.onStage, !!st.onAir].join('|');
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.classList.toggle('empty', !ids.length);
    box.replaceChildren(
      h('div', { class: 'hd' }, 'IN PROGRAMMER',
        h('span', { class: 'r' }, ids.length ? `${ids.length} CH` : 'EMPTY',
          h('span', { class: 'tag prev' + (ids.length && st.onStage ? '' : ' ghost') }, st.onAir ? 'HELD' : 'LIVE'))),
      ids.length
        ? h('div', { class: 'pinlist' }, ids.slice(0, PINPROG_SHOWN).map(id => h('span', { class: 'pinfix', title: `${Q.chNo(id)} ${F[id]?.label || id}` },
            h('b', {}, Q.chNo(id)), ` ${F[id]?.label || id}`)),
          ids.length > PINPROG_SHOWN ? h('span', { class: 'dim m' }, `+${ids.length - PINPROG_SHOWN} MORE`) : null)
        : h('div', { class: 'dim m' }, 'SELECT, THEN AT 70 OR A PALETTE'),
      h('div', { class: 'row' },
        h('button', { class: 'mini', disabled: !ids.length, title: 'Select every fixture in the programmer', onclick: () => Q.select(ids.map(fixWord).join(' + ')) }, 'SELECT THESE'),
        h('button', { class: 'mini danger', disabled: !ids.length, title: 'Empty the programmer (CLEAR)', onclick: () => Q.line('CLEAR') }, 'CLEAR PROG')));
  }
  // Level wheel, as on the Dec 5 panel: press anywhere on it and drag left/right (or up/down), or scroll. Each click
  // is the step (FINE 1 / COARSE 5 points); moves are sent as AT +n / AT -n on the selection, a few times a second.
  let palSig = '', wheel = null, wAcc = 0, wTimer = null, wOff = null, wRot = 0, wSum = 0, wq = Promise.resolve();
  const wStep = () => (Q.store.get('qlx.prog.fine') === '1' ? 1 : 5);
  const hasSel = () => (Q.bar?.targets || []).length > 0;
  const selectedLevels = () => {
    const S = Q.spaceOf(), sw = S && Q.levels[S.id]; if (!sw) return [];
    const before = Q.priorLevels[S.id], selected = selectedFixtures(), current = [], prior = [];
    let complete = true;
    for (const [k, id] of S.fixtures.entries()) {
      if (!selected.has(id) || !Q.hasIntensity(id)) continue;
      const level = sw.i[k];
      if (!Number.isFinite(level)) { complete = false; continue; }
      current.push(level); prior.push(before?.i[k]);
    }
    const roundedMean = values => values.length && values.every(Number.isFinite)
      ? Math.round(values.reduce((sum, level) => sum + level, 0) / values.length) : null;
    return [roundedMean(current), complete ? roundedMean(prior) : null];
  };
  function wheelReadout() {
    if (!wheel?.isConnected) return;
    const on = hasSel(), [lv, before] = selectedLevels();
    wheel.classList.toggle('off', !on);
    Q.paintIntensity(wheel.querySelector('.wv b'), on ? (lv == null ? '—' : `${lv}%`) : 'SELECT', on ? Q.intensityDirection(before, lv) : '');
    wheel.querySelector('.wv small').textContent = wSum ? `${wSum > 0 ? '+' : ''}${wSum}` : `${wStep()}% / CLICK`;
  }
  const flushWheel = () => { wTimer = null; const d = wAcc; wAcc = 0; if (d) wq = wq.then(() => Q.line(`AT ${d > 0 ? '+' : '-'}${Math.abs(d)}`)).catch(() => {}); };
  function turn(n) {
    if (!n || !hasSel()) return;
    const d = n * wStep(); wAcc += d; wSum += d; wRot = (wRot + n * 15) % 360;
    wheel.querySelector('.knob').style.transform = `rotate(${wRot}deg)`;
    wheel.classList.add('turn'); wheelReadout();
    if (!wTimer) wTimer = setTimeout(flushWheel, 150);
    clearTimeout(wOff); wOff = setTimeout(() => { wSum = 0; wheel.classList.remove('turn'); wheelReadout(); }, 900);
  }
  async function adjustRelativeIntensity() {
    if (!selectedFixtures().size) return Q.toast('SELECT FIXTURES FIRST', true);
    const value = await Q.prompt('Relative intensity in the Programmer: enter +5% or -2% to scale each selected fixture’s own level.', '+5%');
    if (value == null || value === '') return;
    const percent = value.replace(/%$/, '');
    if (!/^[+-](?:\d+(?:\.\d*)?|\.\d+)$/.test(percent) || !Number.isFinite(Number(percent))) {
      return Q.toast('ENTER A SIGNED PERCENTAGE, E.G. +5% OR -2%', true);
    }
    return Q.line(`AT ${percent}%`);
  }
  function levelBox() {
    let wx = null;
    wheel = h('div', { class: 'pwhl off', tabindex: '0', title: 'Drag or scroll to change the selected level. Arrow keys: up/down.',
      onpointerdown: e => { if (!hasSel()) return; wx = e.clientX - e.clientY; e.currentTarget.setPointerCapture?.(e.pointerId); },
      onpointermove: e => { if (wx == null || !e.buttons) return; const p = e.clientX - e.clientY, n = Math.trunc((p - wx) / 8); if (n) { wx += n * 8; turn(n); } },
      onpointerup: () => { wx = null; }, onpointercancel: () => { wx = null; },
      onwheel: e => { e.preventDefault(); turn(e.deltaY < 0 ? 1 : -1); },
      onkeydown: e => { const n = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key]; if (n) { e.preventDefault(); turn(n); } } },
      h('div', { class: 'knob' }), h('span', { class: 'wv' }, h('b', {}, 'SELECT'), h('small', {}, '')));
    const fc = (fine, l) => h('button', { class: (Q.store.get('qlx.prog.fine') === '1') === fine ? 'sel' : '', onclick: e => {
      if ((Q.store.get('qlx.prog.fine') === '1') === fine) return;
      Q.store.set('qlx.prog.fine', fine ? '1' : '0');
      for (const b of e.currentTarget.parentNode.children) b.classList.toggle('sel', b === e.currentTarget);
      Q.feedback(`INTENSITY WHEEL STEP · ${l}`); wheelReadout();
    } }, l);
    return h('div', { class: 'plevel' }, wheel,
      h('div', { class: 'pbtns' }, h('button', { onclick: () => Q.line('FULL') }, 'FULL'), h('button', { onclick: () => Q.line('OUT') }, 'OUT'),
        h('button', { title: 'Relative intensity: scale each selected fixture’s current level', onclick: adjustRelativeIntensity }, 'RELATIVE %'),
        h('div', { class: 'seg' }, fc(true, '1%'), fc(false, '5%'))));
  }
  // Colour: the studio's CCT (remembered per browser, typed once) and the palettes as one dropdown.
  function colourRow() {
    // While dragging, the CCT goes to the rig live (at most ten times a second); Enter or release sends the last.
    let cctT = null;
    const cct = Q.dragNum(h('input', { class: 'm', type: 'text', inputmode: 'decimal', value: Q.store.get('qlx.prog.cct') || 5600,
      onkeydown: e => { if (e.key === 'Enter') go(); },
      oninput: e => { if (e.target.classList.contains('dragging') && !cctT) cctT = setTimeout(() => { cctT = null; if (cct.classList.contains('dragging')) go(true); }, 100); } }),
      { p: 'cct', done: () => { clearTimeout(cctT); cctT = null; go(); } });
    const go = (quiet = false) => { const v = Math.round(Number(cct.value)); if (!(v >= 1000 && v <= 20000)) return Q.toast('CCT 1000-20000 K', true); Q.store.set('qlx.prog.cct', String(v)); Q.line(`CCT ${v}`, {}, { quiet: quiet === true }); };
    const pal = h('select', { id: 'ppal', class: 'm', onchange: e => { const id = e.target.value; e.target.value = ''; if (id) Q.line(palRef(id)); } });
    // COLOUR…: the picker for the selection; APPLY types XY x y.
    const pickBtn = h('button', { title: 'Colour picker for the selected fixtures', onclick: async () => {
      const fs = [...selectedFixtures()]; if (!fs.length) return Q.toast('SELECT FIXTURES FIRST', true);
      const profiles = {}; for (const f of fs) { const p = Q.show.fixtures[f]?.profile; if (p) profiles[p] = (profiles[p] || 0) + 1; }
      Q.picker({ title: `${fs.length} FIXTURE${fs.length > 1 ? 'S' : ''}`, profiles, apply: ({ x, y }) => Q.line(`XY ${x} ${y}`),
        live: ({ x, y }, opts) => Q.line(`XY ${x} ${y}`, {}, opts) });
    } }, 'COLOUR…');
    return h('div', { class: 'pcolour' }, h('button', { onclick: go }, 'CCT'), cct, h('span', { class: 'dim m' }, 'K'), pickBtn, pal);
  }
  // OTHER: the selection's parameters that are neither intensity nor colour (zoom, strobe, shutter, raw slots…).
  // Each sends "ZOOM 40" style lines to the selection. Strobe and shutter show LOCKED while the show's strobe lock is on.
  const NOT_OTHER = new Set(['intensity', 'cct', 'tint', 'hue', 'sat', 'x', 'y', 'red', 'green', 'blue', 'white', 'amber', 'lime']);
  const isStrobeP = p => /^(strobe|shutter)/.test(p);
  let otherSig = '';
  function otherBox(force = false) {
    const box = $('#pother'); if (!box) return;
    const sel = [...selectedFixtures()], locked = Q.show.strobe !== 'allow';
    const ps = [...new Set(sel.flatMap(f => Q.show.fixtures[f]?.params || []))].filter(p => !NOT_OTHER.has(p)).sort();
    const sig = [Q.show.seq, locked, ps.join(',')].join('|');
    if (!force && sig === otherSig) return;
    if (!force && box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    otherSig = sig;
    box.hidden = !ps.length;
    box.replaceChildren(h('div', { class: 'hd' }, 'OTHER', h('span', { class: 'r dim' }, locked && ps.some(isStrobeP) ? 'STROBE LOCKED' : '')),
      h('div', { class: 'pogrid' }, ps.map(p => {
        const lock = locked && isStrobeP(p);
        const inp = Q.dragNum(h('input', { class: 'm', type: 'text', inputmode: 'decimal', disabled: lock, placeholder: lock ? 'OPEN' : '',
          title: lock ? `${U(p)} held open: strobe lock (SETUP > CONFIG)` : `${U(p)} on the selection` }), { p, done: () => go() });
        const go = () => { const v = inp.value.trim(); if (v === '') return; if (!/^-?\d+(\.\d+)?$/.test(v)) return Q.toast('A NUMBER', true); Q.line(`${U(p)} ${v}`); };
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); go(); } });
        return h('label', { class: 'po' + (lock ? ' lock' : '') }, h('span', {}, U(p)), inp, h('i', { class: lock ? '' : 'ghost' }, 'LOCKED'));
      })));
  }
  Q.addPage('programmer', {
    mount(root) {
      root.append(h('div', { class: 'prog2' },
        h('div', { class: 'pstrips', id: 'pstrips' }),
        h('div', { class: 'col chcol' },
          h('div', { class: 'row findrow' }, h('span', { class: 'hd' }, 'CHANNELS'), Q.findBox('chq', 'FIND: CHANNEL, NAME OR 101-120'), h('div', { class: 'seg', id: 'chview' }), h('div', { id: 'selmode' }), h('span', { class: 'dim m', id: 'chcount' }),
            h('button', { class: 'mini', id: 'chclearsel', title: 'Deselect everything (the programmer keeps its values)', onclick: () => Q.clearSelection() }, 'CLEAR SELECTION')),
          h('div', { class: 'chgrid', id: 'chgrid' })),
        h('div', { class: 'col pside' },
          recordBar(),
          h('div', { class: 'pinprog', id: 'pinprog' }),
          levelBox(),
          colourRow(),
          h('div', { class: 'pother', id: 'pother', hidden: true }),
          h('details', { class: 'pgroups', open: Q.store.get('qlx.prog.groups') === '1', ontoggle: e => Q.store.set('qlx.prog.groups', e.target.open ? '1' : '0') },
            h('summary', { class: 'hd' }, 'GROUPS', h('span', { class: 'r', id: 'pgcount' })),
            h('div', { class: 'row findrow' }, Q.findBox('pgq', 'FIND A GROUP')),
            h('div', { class: 'glist', id: 'pglist' })),
          h('details', { class: 'pvals' }, h('summary', { class: 'hd' }, 'PROGRAMMER AND MANUAL VALUES', h('span', { class: 'r', id: 'pstage' })), h('table', { class: 't', id: 'ltab' })))));
      layers = null; layersSeq = -1; layerRequest = null; layerDirections = {}; chSig = ''; palSig = ''; otherSig = '';
      clearInterval(layerTimer);
      layerTimer = setInterval(() => {
        if (Q.connected && !layerRequest && $('.pvals', root)?.open) loadLayers();
      }, 250);
    },
    leave() { clearInterval(layerTimer); layerRequest = null; },
    onLevels() { paintChannels(); wheelReadout(); },
    render() {
      const S = Q.spaceOf(); if (!S) return;
      const st = Q.spaceState(S.id);
      const changed = progFix();
      const strips = $('#pstrips');
      if (strips) strips.replaceChildren(
        h('div', { class: 'pstrip program' }, h('span', { class: 'k live' }, 'PROGRAM'), h('b', {}, Q.name('look', st.look).toUpperCase()), h('span', { class: 'tag air' + (st.onAir ? '' : ' ghost') }, 'ON AIR')),
        h('div', { class: 'pstrip preview' }, h('span', { class: 'k next' }, 'PREVIEW'), h('b', {}, changed.size ? `${changed.size} CH` : '—'), h('span', { class: 'chg' }, changed.size ? `${changed.size} CH CHANGED` : '')));
      Q.wantLevels([S.id], true);
      if (Q.connected && Q.state.seq !== layersSeq) { layersSeq = Q.state.seq; loadLayers().then(updated => { if (updated) Q.render(); }); }
      if (!Q.connected && layers) { layers = null; layerDirections = {}; drawLayers($('#ltab')); }
      $('#pstage').textContent = st.onAir ? 'ON AIR: HELD OFF STAGE' : st.programmer ? 'ON STAGE' : '';
      const sel = selectedFixtures(), targets = Q.bar?.targets || [];
      inProgrammer(st, changed);
      const clearSelBtn = $('#chclearsel'); if (clearSelBtn) clearSelBtn.disabled = !targets.length;
      // Groups: numbered list, sorted by number, filtered by the find box.
      const pickedGroups = new Set(targets.filter(t => t.startsWith('group:')).map(t => t.slice(6)));
      const gq = Q.findText('pgq');
      const groups = groupsOf(S).filter(([, G]) => !gq || String(G.number ?? '').startsWith(gq) || G.name.toLowerCase().includes(gq))
        .sort(([, a], [, b]) => (a.number ?? Infinity) - (b.number ?? Infinity));
      $('#pgcount').textContent = String(groups.length);
      $('#pglist').replaceChildren(...groups.map(([id, G]) => h('button', { class: 'grp' + (pickedGroups.has(id) ? ' sel' : ''),
        title: `${G.name}: ${G.members.length} channels. Click selects, Ctrl toggles, Shift selects through.`,
        onclick: e => Q.pick(e, id, groups.map(([gid]) => gid), groupRef, gid => pickedGroups.has(gid)) }, h('b', {}, G.number ?? ''), h('span', {}, U(G.name)), h('i', {}, G.members.length))));
      // Channels: rebuilt only when what they show changes; levels paint in place.
      $('#chview').replaceChildren(...CH_VIEWS.map(([v, l]) => h('button', {
        class: chView === v ? 'sel' : '', 'aria-pressed': String(chView === v),
        onclick: () => {
          if (chView === v) return;
          chView = v; Q.store.set('qlx.prog.view', v); chSig = '';
          Q.feedback(`CHANNEL VIEW · ${l}`); Q.render();
        },
      }, l)));
      const mode = $('#selmode'); if (mode) mode.replaceChildren(Q.selModes());
      const q = Q.findText('chq'), rng = q.match(/^(\d+)\s*(?:-|thru)\s*(\d+)$/);
      const prog = progFix(), man = manFix(), sw = Q.levels[S.id], idx = new Map(S.fixtures.map((id, k) => [id, k]));
      const sig = [S.id, Q.show.seq, chView, q, [...sel].join(','), [...prog].join(','), [...man].join(','), chView === 'lit' ? (sw?.i || []).map(v => (v > 0 ? 1 : 0)).join('') : ''].join('|');
      if (sig !== chSig) {
        chSig = sig;
        const F = Q.show.fixtures;
        const shown = chOrder(S.fixtures).filter(id => {
          if (chView === 'sel' && !sel.has(id)) return false;
          if (chView === 'prog' && !prog.has(id) && !man.has(id)) return false;
          if (chView === 'lit' && !(sw?.i[idx.get(id)] > 0)) return false;
          if (!q) return true;
          const number = Q.chNo(id);
          if (rng) { const n = Number(number); return Number.isFinite(n) && n >= Math.min(+rng[1], +rng[2]) && n <= Math.max(+rng[1], +rng[2]); }
          return number.toLowerCase().startsWith(q) || id.toLowerCase().startsWith(q) || (F[id].label || '').toLowerCase().includes(q);
        });
        $('#chcount').textContent = `${shown.length} OF ${S.fixtures.length} · ${sel.size} SELECTED`;
        $('#chgrid').replaceChildren(...shown.map(id => channelTile(F[id], id, shown, {
          selected: sel.has(id), programmed: prog.has(id), manual: man.has(id),
        })));
      }
      paintChannels();
      // Palettes: one dropdown, rebuilt only when the show changes.
      if (String(Q.show.seq) !== palSig) {
        palSig = String(Q.show.seq);
        const KINDS = [['color', 'COLOUR'], ['intensity', 'INTENSITY'], ['all', 'PRESETS']];
        const pals = Object.entries(Q.show.presets);
        $('#ppal').replaceChildren(h('option', { value: '' }, pals.length ? 'PALETTE…' : 'NO PALETTES'),
          ...KINDS.map(([k, l]) => { const list = pals.filter(([, P]) => (P.palette || 'all') === k); return list.length ? h('optgroup', { label: l }, list.map(([id, P]) => h('option', { value: id }, `${palLabel(id)} · ${U(P.name)}`))) : null; }).filter(Boolean));
      }
      wheelReadout();
      otherBox();
    },
  });

  // A stored value as a person would say it: INT 100%, CCT 5600K, or the palette it points at.
  const PARAM_SAY = { intensity: 'INT', cct: 'CCT', tint: 'TINT', hue: 'HUE', sat: 'SAT', red: 'RED', green: 'GREEN', blue: 'BLUE', white: 'WHITE', amber: 'AMBER', lime: 'LIME', strobe: 'STROBE', x: 'X', y: 'Y' };
  const PARAM_UNIT = { intensity: '%', sat: '%', cct: 'K', hue: '°' };
  const sayNum = n => String(Math.round(n * 10) / 10);
  const sayVal = v => {
    if (v && typeof v === 'object' && v.preset) return palLabel(v.preset);
    if (typeof v === 'number') return sayNum(v);
    return v == null ? '' : U(v);
  };
  const sayParams = obj => {
    if (obj == null) return '';
    if (typeof obj === 'number') return `INT ${sayNum(obj)}%`;
    if (typeof obj !== 'object') return U(obj);
    if (obj.preset && Object.keys(obj).every(k => k === 'preset' || k === 'weight' || k === 'fade')) return palLabel(obj.preset);
    return Object.entries(obj).filter(([k]) => k !== 'weight' && k !== 'fade').map(([p, v]) => {
      if (p === 'preset') return palLabel(v);
      const n = typeof v === 'number' ? `${sayNum(v)}${PARAM_UNIT[p] || ''}` : sayVal(v);
      return `${PARAM_SAY[p] || U(p)} ${n}`;
    }).join(' · ');
  };
  const sayTime = t => {
    if (t == null) return null;
    if (typeof t === 'number') return `${sayNum(t)}s`;
    const up = t.up ?? t.time, down = t.down;
    if (up != null && down != null && up !== down) return `${sayNum(up)}s UP · ${sayNum(down)}s DOWN`;
    if (up != null) return `${sayNum(up)}s`;
    return null;
  };
  const sayTiming = t => {
    if (!t) return 'SHOW DEFAULT';
    const bits = [['INTENSITY', t.intensity], ['COLOUR', t.color], ['OTHER', t.other]].map(([k, v]) => { const s = sayTime(v); return s ? `${k} ${s}` : null; }).filter(Boolean);
    if (t.delay) bits.push(`DELAY ${sayNum(t.delay)}s`);
    return bits.join(' · ') || 'SHOW DEFAULT';
  };
  const targetName = tid => {
    const F = Q.show.fixtures[tid], G = Q.show.groups[tid];
    if (F) return U(F.label || tid);
    if (G) return `GROUP ${U(G.name || tid)}`;
    return U(tid);
  };
  const factRows = pairs => {
    const rows = pairs.filter(([, v]) => v != null && v !== '');
    return rows.length ? h('div', { class: 'libfacts' }, ...rows.flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', {}, v)])) : null;
  };
  // Show stored settings alongside the fixture-level channel editor.
  function libraryFacts(kind, raw) {
    if (!raw) return null;
    const rate = raw.bpm != null ? `${sayNum(raw.bpm)} BPM` : raw.period != null ? `${sayNum(raw.period)}s` : raw.rate != null ? `${sayNum(raw.rate)} HZ` : null;
    return kind === 'fx'
      ? factRows([
        ['TYPE', U(raw.type || 'WAVE')],
        ['ON', (raw.targets || []).map(targetName).join(' · ')],
        ['PARAMETER', raw.param ? (PARAM_SAY[raw.param] || U(raw.param)) : null],
        ['SHAPE', raw.shape ? U(raw.shape) : null],
        ['SIZE', raw.size != null ? sayNum(raw.size) : null],
        ['RANGE', raw.low != null || raw.high != null ? `${raw.low ?? '—'} – ${raw.high ?? '—'}` : null],
        ['RATE', rate],
        ['SPREAD', raw.spread != null ? `${sayNum(raw.spread)}%` : null],
        ['ORDER', raw.order ? U(raw.order) : null],
        ['DIRECTION', raw.direction ? U(raw.direction) : null],
        ['FADE', raw.fade != null ? `${sayNum(raw.fade)}%` : null],
        ['IN', raw.in != null ? `${sayNum(raw.in)}s` : null],
        ['OUT', raw.out != null ? `${sayNum(raw.out)}s` : null],
        ['RUNS', raw.duration != null ? `${sayNum(raw.duration)}s` : 'LOOPS'],
        ['TAKE', raw.stopOnTake ? 'STOPS' : null],
        ['EXCLUSIVE', raw.exclusive ? U(raw.exclusive) : null],
        ['PRIORITY', raw.priority != null ? String(raw.priority) : null],
      ])
      : factRows([
        ['TIME', sayTiming(raw.timing)],
        ['TAGS', (raw.tags || []).map(U).join(' · ')],
        ['PRIORITY', raw.priority != null ? String(raw.priority) : null],
        ['MERGE', raw.merge ? U(raw.merge) : null],
        ['IN', raw.in != null ? `${sayNum(raw.in)}s` : null],
        ['OUT', raw.out != null ? `${sayNum(raw.out)}s` : null],
        ['EXCLUSIVE', raw.exclusive ? U(raw.exclusive) : null],
        ['HIT', raw.hit ? `${raw.hit.hold != null ? `${sayNum(raw.hit.hold)}s HOLD` : 'HIT'}${raw.hit.retrigger ? ` · ${U(raw.hit.retrigger)}` : ''}` : null],
      ]);
  }

  // ---------- LIBRARY: looks, overlays, FX ----------
  let tab = Q.store.get('qlx.lib.tab') || 'look', libraryPicker, tabChange = 0, switchingTab = false;
  const KIND = { look: ['looks', 'LOOK'], overlay: ['overlays', 'OVERLAY'], fx: ['fx', 'FX'] };
  if (!Object.hasOwn(KIND, tab)) tab = 'look';
  const openIn = space => !switchingTab && Q.bar?.space === space && Q.bar.open?.kind === tab ? Q.bar.open.id : null;
  const FIELD_HINT = {
    look: 'TIME 3/5 · DELAY 1 · TAG day 2shot · LABEL Day two shot',
    overlay: 'PRIORITY 3 · LTP | HTP · IN 0.5 · OUT 1 · EXCLUSIVE bg · HIT 2 · RETRIGGER RESTART|IGNORE|STACK · LABEL …',
    fx: 'SHAPE SINE · SIZE 20 · BPM 90 · SPREAD 50 · ORDER OUT · DURATION 10 · LOOP · ONTAKE STOP · STEPS CP 3 FULL OUT · LABEL …',
  };
  const libSort = Q.sorter('library', { num: Q.byNum(([, o]) => o.number), name: Q.byText(([, o]) => o.name), id: Q.byText(([id]) => id) }, { key: 'num', dir: 1 });
  const libNumber = n => n.toLocaleString('en-US', { useGrouping: false, maximumSignificantDigits: 17 });
  const channelTitle = fixture => Q.show.fixtures[fixture]?.label || fixture;
  const intensityEntry = (label, value = '', placeholder = '') => {
    const input = h('input', { class: 'm', type: 'number', min: 0, max: 100, step: 'any', required: true,
      'aria-label': `${label} (%)`, value, placeholder });
    const field = h('span', { class: 'intensity-entry' }, input, h('span', { class: 'dim', 'aria-hidden': 'true' }, '%'));
    return { input, field };
  };
  const PICK_LIMIT = 12;
  const searchText = value => String(value ?? '').trim().toLowerCase();
  const matchRank = (item, query) => {
    const number = searchText(item.number), id = searchText(item.id), name = searchText(item.name);
    if (number === query || id === query || name === query) return 0;
    if (number.startsWith(query) || id.startsWith(query) || name.startsWith(query)) return 1;
    return name.includes(query) || id.includes(query) || (item.tags || []).some(tag => searchText(tag).includes(query)) ? 2 : -1;
  };
  const pickText = item => `${item.number} · ${item.name}`;
  function typeahead(id, label, { keep = false, onPick, onInput } = {}) {
    let items = [], matches = [], active = -1, picked = null;
    const list = h('div', { id: `${id}-choices`, class: 'lib-choices', role: 'listbox', 'aria-label': label, hidden: true });
    const status = h('div', { class: 'lib-choice-status', role: 'status' });
    const input = h('input', { id, class: 'm', role: 'combobox', 'aria-label': label, placeholder: label,
      'aria-autocomplete': 'list', 'aria-controls': list.id, 'aria-expanded': 'false', autocomplete: 'off' });
    const close = () => {
      list.hidden = true; active = -1; status.textContent = '';
      input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant');
    };
    const choose = item => {
      if (!item) return;
      picked = keep ? item : null;
      input.value = keep ? pickText(item) : '';
      input.setCustomValidity(''); close();
      onPick?.(item);
    };
    const paint = () => {
      const query = searchText(input.value);
      if (!query || picked) return close();
      const ranks = [[], [], []];
      let total = 0;
      for (const item of items) {
        const rank = matchRank(item, query);
        if (rank === -1) continue;
        total++;
        if (ranks[rank].length < PICK_LIMIT) ranks[rank].push(item);
      }
      matches = ranks.flat().slice(0, PICK_LIMIT); active = -1;
      input.removeAttribute('aria-activedescendant');
      list.replaceChildren(...matches.map((item, index) => h('div', { id: `${id}-choice-${index}`, class: 'lib-choice', role: 'option',
        'aria-selected': 'false', onmousedown: e => e.preventDefault(), onclick: () => choose(item) }, pickText(item))));
      list.hidden = matches.length === 0;
      input.setAttribute('aria-expanded', String(!list.hidden));
      status.textContent = total > PICK_LIMIT ? `${PICK_LIMIT} OF ${total} MATCHES` : total ? `${total} MATCH${total === 1 ? '' : 'ES'}` : 'NO MATCHES';
    };
    input.addEventListener('focus', paint);
    input.addEventListener('blur', close);
    input.addEventListener('input', () => { picked = null; input.setCustomValidity(''); paint(); onInput?.(); });
    input.addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (e.key === 'Escape' && (!list.hidden || status.textContent)) { e.preventDefault(); e.stopPropagation(); close(); }
      if (e.key === 'Enter' && !list.hidden) { e.preventDefault(); e.stopPropagation(); choose(matches[Math.max(0, active)]); }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (list.hidden) paint();
      if (list.hidden) return;
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      active = active === -1 ? (delta > 0 ? 0 : matches.length - 1) : (active + delta + matches.length) % matches.length;
      const option = list.children[active];
      for (const child of list.children) child.setAttribute('aria-selected', String(child === option));
      input.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    });
    return { root: h('div', { class: 'lib-picker' }, input, list, status), input, picked: () => picked,
      setItems: choices => { items = choices; if (document.activeElement === input) paint(); },
      reset: () => { picked = null; input.value = ''; input.setCustomValidity(''); close(); } };
  }

  const attributeValue = param => param.value == null ? '—' : `${param.value}${PARAM_UNIT[param.name] || ''}`;
  const attributeLabel = name => PARAM_SAY[name] || U(name);
  const sourceText = ({ source }) => {
    if (!source) return '—';
    if (source.kind === 'fixture') return `FIXTURE · ${Q.chNo(source.id)} ${channelTitle(source.id)}`;
    const group = Q.show.groups[source.id];
    return `GROUP · ${group?.number != null ? `${group.number} ` : ''}${group?.name || source.id}`;
  };
  const paletteText = param => param.paletteRef
    ? `${palRef(param.paletteRef.id)} · ${param.palette}${param.paletteRef.gel ? ` · ${param.paletteRef.gel}` : ''}`
    : '—';
  const channelView = () => ({ query: '', expanded: new Set(), selected: new Set(), anchor: null });
  let channelLayout = 'list', channelViewKey, itemChannelView;
  function libraryChannels(channels, space, view, saveChannel, saveGridIntensity, postSelection) {
    const { expanded } = view;
    const indexed = new Map(channels.map(channel => [channel.fixture, channel.params]));
    for (const fixture of view.selected) if (!indexed.has(fixture)) view.selected.delete(fixture);
    if (!indexed.has(view.anchor)) view.anchor = null;
    const rows = chOrder(indexed.keys()).map(fixture => {
      const params = indexed.get(fixture), number = Q.chNo(fixture), name = channelTitle(fixture);
      const intensity = params.find(p => p.name === 'intensity');
      return { fixture, params, number, name, intensity, levelText: intensity ? attributeValue(intensity) : '—',
        attributes: params.filter(p => p.name !== 'intensity' && p.value != null), search: searchText(`${number} ${name} ${fixture}`) };
    });
    const available = saveChannel ? chOrder(space.fixtures.filter(fixture => !indexed.has(fixture) && Q.show.fixtures[fixture]?.params.includes('intensity'))) : [];
    const run = (event, fixture, input) => {
      event.preventDefault();
      if (input.reportValidity()) saveChannel(fixture, input.valueAsNumber);
    };
    const { input: addLevel, field: addLevelField } = intensityEntry('New channel intensity');
    const picker = available.length ? typeahead('lib-add-channel', 'Find channel to add', { keep: true, onPick: () => addLevel.focus() }) : null;
    picker?.setItems(available.map(id => ({ id, number: Q.chNo(id), name: channelTitle(id) })));
    const add = picker ? h('form', { class: 'lib-add', onsubmit: e => {
      e.preventDefault();
      if (picker.picked()) run(e, picker.picked().id, addLevel);
      else { picker.input.setCustomValidity('Choose a channel from the matches'); picker.input.reportValidity(); }
    } }, picker.root, addLevelField, h('button', { type: 'submit', class: 'on' }, 'ADD CHANNEL')) : null;
    const countText = `${channels.length} CHANNEL${channels.length === 1 ? '' : 'S'}`;
    const count = h('span', { class: 'dim m', role: 'status' }, countText);
    const cards = h('div', { class: 'lib-channel-scroll' });
    const listCards = rows.map(({ fixture, params, number, name, intensity, levelText, attributes, search }) => {
      const keyValues = attributes.slice(0, 4)
        .map(p => `${attributeLabel(p.name)} ${attributeValue(p)}`).join(' · ');
      const card = h('details', { class: 'lib-tombstone', open: expanded.has(fixture), 'data-search': search },
      h('summary', {}, h('b', { class: 'lib-channel-number' }, number), h('span', { class: 'lib-channel-name' }, name),
        h('b', { class: 'lib-int' }, levelText), h('span', { class: 'dim lib-key-values' }, keyValues)));
      const fill = () => {
        if (card.children.length > 1) return;
        const { input: level, field: levelField } = intensityEntry(`Channel ${number} intensity`, intensity?.value ?? '', '—');
        const draftMark = h('span', { 'aria-hidden': 'true', hidden: true });
        level.addEventListener('input', () => {
          const direction = level.validity.valid ? Q.intensityDirection(intensity?.value, level.valueAsNumber) : '';
          if (direction) {
            level.dataset.intensityDirection = draftMark.dataset.intensityDirection = direction;
            level.setAttribute('aria-description', `${Q.intensityLabel(direction)} from the stored value`);
          } else {
            delete level.dataset.intensityDirection;
            delete draftMark.dataset.intensityDirection;
            level.removeAttribute('aria-description');
          }
          draftMark.hidden = !direction;
          draftMark.textContent = Q.intensityMark(direction);
        });
        const levelForm = saveChannel && Q.show.fixtures[fixture]?.params.includes('intensity')
          ? h('form', { class: 'lib-level', onsubmit: e => run(e, fixture, level) }, h('label', {}, 'INTENSITY ', levelField),
            draftMark, h('button', { type: 'submit' }, 'SET')) : null;
        card.append(h('div', { class: 'lib-channel-detail' }, levelForm,
          h('table', { class: 't', 'aria-label': `Channel ${number} programmed attributes` },
            h('thead', {}, h('tr', {}, ['ATTRIBUTE', 'VALUE', 'SOURCE', 'PALETTE'].map(text => h('th', { scope: 'col' }, text)))),
            h('tbody', {}, params.map(p => h('tr', {}, h('th', { scope: 'row' }, attributeLabel(p.name)), h('td', {}, attributeValue(p)),
              h('td', {}, sourceText(p)), h('td', {}, paletteText(p))))))));
      };
      if (card.open) fill();
      card.addEventListener('toggle', () => {
        if (!card.isConnected) return;
        if (card.open) { expanded.add(fixture); fill(); } else expanded.delete(fixture);
      });
      return card;
    });
    let gridTiles;
    const selectionStatus = h('span', { class: 'm dim', role: 'status' });
    const storedIntensity = h('span', { class: 'm dim', role: 'status' });
    const targetList = h('ul');
    const targets = h('details', {}, h('summary', {}, 'Selected channels'), targetList);
    const selectedRows = () => rows.filter(({ fixture }) => view.selected.has(fixture));
    const visibleTile = fixture => gridTiles?.get(fixture)?.hidden === false;
    const supportsIntensity = ({ fixture }) => Q.show.fixtures[fixture]?.params.includes('intensity');
    const syncSelection = () => postSelection?.(selectedRows().map(({ fixture }) => fixture));
    const clearSelection = h('button', { type: 'button', onclick: () => {
      view.selected.clear();
      view.anchor = null;
      paintSelection();
      syncSelection();
    } }, 'Clear selection');
    const { input: bulkLevel, field: bulkLevelField } = intensityEntry('Selected channel intensity');
    const applyIntensity = h('button', { type: 'submit', class: 'on' }, 'Apply to selected');
    const bulkForm = saveGridIntensity && h('form', { class: 'lib-grid-bulk', onsubmit: e => {
      e.preventDefault();
      const selected = selectedRows();
      if (selected.length && selected.every(supportsIntensity) && bulkLevel.reportValidity()) {
        saveGridIntensity(selected.map(({ fixture }) => fixture), bulkLevel.valueAsNumber);
      }
    } }, h('label', {}, 'Intensity ', bulkLevelField), applyIntensity);
    const gridControls = h('div', { class: 'lib-grid-controls', hidden: true },
      h('div', { class: 'lib-grid-bulk' }, selectionStatus, storedIntensity, clearSelection, bulkForm), targets);
    const paintSelection = () => {
      if (cards.dataset.layout !== 'grid') return;
      for (const [fixture, tile] of gridTiles) {
        const pressed = String(view.selected.has(fixture));
        if (tile.getAttribute('aria-pressed') !== pressed) tile.setAttribute('aria-pressed', pressed);
      }
      const selected = selectedRows();
      const hidden = selected.filter(({ fixture }) => !visibleTile(fixture)).length;
      const unsupported = Boolean(saveGridIntensity) && selected.some(row => !supportsIntensity(row));
      const label = `${selected.length} selected${hidden ? ` (${hidden} hidden by filter)` : ''}${unsupported ? ' · Some selected channels have no intensity' : ''}`;
      if (selectionStatus.textContent !== label) selectionStatus.textContent = label;
      const levels = new Set(selected.map(({ intensity }) => intensity?.value ?? null));
      const stored = !selected.length ? '' : levels.size > 1 ? `Stored intensity: Mixed${levels.has(null) ? ' (includes unset)' : ''}`
        : `Stored intensity: ${levels.has(null) ? 'Unset' : `${levels.values().next().value}%`}`;
      if (storedIntensity.textContent !== stored) storedIntensity.textContent = stored;
      clearSelection.disabled = targets.hidden = selected.length === 0;
      bulkLevel.disabled = applyIntensity.disabled = selected.length === 0 || unsupported;
      targetList.replaceChildren(...selected.map(({ fixture, number, name }) => h('li', {},
        `${number} · ${name}${fixture === number ? '' : ` (${fixture})`}${visibleTile(fixture) ? '' : ' — hidden by filter'}`)));
    };
    const selectTile = (fixture, event) => {
      const toggle = event.ctrlKey || event.metaKey;
      if (event.shiftKey) {
        const visible = [...gridTiles.keys()].filter(visibleTile);
        const end = visible.indexOf(fixture);
        if (end < 0) return;
        if (!visibleTile(view.anchor)) view.anchor = visible.find(id => view.selected.has(id)) ?? fixture;
        const start = visible.indexOf(view.anchor);
        const range = visible.slice(Math.min(start, end), Math.max(start, end) + 1);
        view.selected = new Set(toggle ? [...view.selected, ...range] : range);
      } else {
        if (!toggle) view.selected = new Set([fixture]);
        else if (view.selected.has(fixture)) view.selected.delete(fixture);
        else view.selected.add(fixture);
        view.anchor = fixture;
      }
      paintSelection();
      syncSelection();
    };
    const createGridTiles = () => new Map(rows.map(({ fixture, number, name, levelText, attributes, search }) => [
      fixture, h('button', { type: 'button', class: 'lib-channel-tile', 'data-search': search,
        'aria-pressed': String(view.selected.has(fixture)), onclick: e => selectTile(fixture, e), onkeydown: e => {
          if (e.isComposing || (e.key !== 'Enter' && e.key !== ' ') || !(e.shiftKey || e.ctrlKey || e.metaKey)) return;
          e.preventDefault();
          if (!e.repeat) selectTile(fixture, e);
        } },
      h('span', { class: 'lib-tile-check', 'aria-hidden': 'true' }, '✓'),
      h('b', { class: 'lib-channel-number' }, number), h('span', { class: 'lib-channel-name' }, name),
      h('b', { class: 'lib-int' }, levelText),
      h('span', { class: 'dim lib-attribute-count' }, `${attributes.length} ATTR${attributes.length === 1 ? '' : 'S'}`)),
    ]));
    const applyFilter = () => {
      const query = searchText(view.query);
      let matches = 0;
      for (const card of cards.children) {
        card.hidden = !card.dataset.search.includes(query);
        if (!card.hidden) matches++;
      }
      const text = query ? `${matches} OF ${channels.length}` : countText;
      if (count.textContent !== text) count.textContent = text;
      paintSelection();
    };
    const filter = h('input', { type: 'search', class: 'm', value: view.query, placeholder: 'Find programmed channel',
      'aria-label': 'Find programmed channels', oninput: e => { view.query = e.target.value; applyFilter(); } });
    const layout = h('div', { class: 'lib-layout', role: 'group', 'aria-label': 'Channel layout' },
      ['List', 'Grid'].map(label => h('button', { type: 'button', 'data-layout': label.toLowerCase(), onclick: () => {
        if (channelLayout === label.toLowerCase()) return;
        channelLayout = label.toLowerCase();
        Q.feedback(`LIBRARY CHANNEL VIEW · ${label}`); applyLayout();
      } }, label)));
    const applyLayout = () => {
      if (cards.dataset.layout === channelLayout) return;
      cards.dataset.layout = channelLayout;
      gridControls.hidden = channelLayout !== 'grid';
      if (channelLayout === 'grid') {
        gridTiles ??= createGridTiles();
        cards.replaceChildren(...gridTiles.values());
      } else {
        cards.replaceChildren(...listCards);
      }
      for (const button of layout.children) button.setAttribute('aria-pressed', String(button.dataset.layout === channelLayout));
      applyFilter();
    };
    applyLayout();
    return h('section', { class: 'lib-channels', 'aria-label': 'Programmed channels' },
      h('div', { class: 'lib-section-head' }, h('h3', {}, 'PROGRAMMED CHANNELS'),
        channels.length ? filter : null, channels.length ? layout : null, count),
      add, channels.length ? [gridControls, cards] : h('p', { class: 'dim m lib-empty' }, 'NO PROGRAMMED CHANNELS'));
  }

  function libraryEffect(detail, space, raw, view, postSelection) {
    if (detail.steps) {
      const step = h('select', { 'aria-label': 'Chase step' }, detail.steps.map((_, i) => h('option', { value: i }, `Step ${i + 1}`)));
      step.value = Math.min(view.step, Math.max(0, detail.steps.length - 1));
      const channels = h('div');
      const renderStep = () => {
        const index = Number(step.value), stored = raw?.steps?.[index];
        view.step = index;
        const stepView = view.steps[index] ??= channelView();
        const settings = stored && [sayParams(stored), stored.weight != null && stored.weight !== 1 ? `WEIGHT ${sayNum(stored.weight)}` : null,
          stored.fade != null ? `FADE ${sayNum(stored.fade)}%` : null].filter(Boolean).join(' · ');
        channels.replaceChildren(libraryChannels(detail.steps[index] || [], space, stepView, undefined, undefined,
          fixtures => postSelection(fixtures, index, () => Number(step.value) === index)));
        if (settings) channels.prepend(h('p', { class: 'dim m' }, settings));
      };
      renderStep();
      step.addEventListener('change', () => { Q.feedback(`FX CHASE VIEW · STEP ${Number(step.value) + 1}`); renderStep(); });
      return h('section', {}, h('label', { class: 'lib-step m' }, 'CHASE STEP', step), channels);
    }
    return h('section', { class: 'lib-channels' },
      h('div', { class: 'lib-section-head' }, h('h3', {}, 'EFFECT TARGETS'), h('span', { class: 'dim m' }, `${detail.targets.length} CHANNELS`)),
      h('p', { class: 'dim m' }, `${U(detail.param)} · ${detail.size != null ? `SIZE ${detail.size}` : `${detail.low}–${detail.high}`}`),
      h('ul', { class: 'lib-targets m' }, detail.targets.map(fixture => h('li', {}, h('strong', {}, Q.chNo(fixture)), ` · ${channelTitle(fixture)}`))));
  }

  Q.addPage('library', {
    onOpen({ kind }) { if (!switchingTab) { tab = kind; Q.store.set('qlx.lib.tab', kind); } },
    channelTarget() {
      const id = openIn(Q.space);
      return tab !== 'fx' && id && Q.show?.[KIND[tab][0]][id]?.space === Q.space ? id : null;
    },
    // Delete key: the open look, overlay or effect (asks first).
    async del() {
      const [sect, word] = KIND[tab];
      const open = openIn(Q.spaceOf()?.id);
      const o = Q.show[sect][open];
      if (!o || o.space !== Q.spaceOf()?.id) return false;
      if (await Q.confirm(`DELETE ${word} ${U(o.name)}?`, 'DELETE', true) && open === openIn(o.space)) Q.line(`SPACE ${o.space} DELETE ${word} ${libNumber(o.number)}`);
      return true;
    },
    mount(root) {
      const open = Q.bar?.space === Q.space && Q.bar?.open;
      if (open) this.onOpen(open);
      libraryPicker = typeahead('libq', 'Find number, name, ID or tag', { onPick: item => item.select(), onInput: () => Q.render() });
      const tabs = h('div', { class: 'seg', id: 'libtabs' }, Object.entries(KIND).map(([k, [, w]]) => h('button', { 'data-k': k, onclick: async () => {
        if (k === tab) return;
        const change = ++tabChange;
        switchingTab = true; tab = k;
        libraryPicker.reset(); Q.store.set('qlx.lib.tab', k); Q.feedback(`LIBRARY VIEW · ${w === 'FX' ? w : `${w}S`}`); Q.render();
        try { await Q.syncBar({ clear: 'open' }); }
        finally { if (change === tabChange) { switchingTab = false; Q.render(); } }
      } }, `${w}S`.replace('FXS', 'FX'))));
      root.append(h('div', { class: 'pad' },
        Q.toolbar('libtitle', libraryPicker.root, 'libqcount',
          h('button', { class: 'act', title: 'Record programmer as new item', onclick: () => { const w = KIND[tab][1]; ask(`Record programmer as ${w.toLowerCase()}. Name:`, v => `RECORD ${w} ${v}`); } }, 'RECORD…'), tabs),
        h('div', { class: 'lib' }, h('div', { id: 'liblist' }), h('section', { id: 'libobj', class: 'panel', 'aria-label': 'Library item editor' }))));
    },
    async render() {
      const S = Q.spaceOf(); if (!S) return;
      const [sect, word] = KIND[tab];
      const open = openIn(S.id);
      const st = Q.spaceState(S.id);
      $('#libtitle').textContent = `LIBRARY · ${U(S.name)}`;
      for (const b of document.querySelectorAll('#libtabs button')) b.classList.toggle('sel', b.dataset.k === tab);
      const all = Object.entries(Q.show[sect]).filter(([, o]) => o.space === S.id);
      const live = (id, state = st, kind = tab) => kind === 'look' ? state.look === id : kind === 'overlay' ? state.overlays?.some(o => o.overlay === id) : state.fx?.some(o => o.fx === id);
      const queued = tab === 'look' ? Q.queuedLook?.(S.id) : null;
      const nextBadge = (id, o) => queued === id ? h('span', { class: 'tag next' }, `NEXT ${libNumber(o.number)}`) : null;
      const q = searchText(libraryPicker.input.value);
      const items = libSort.apply(all.filter(([id, o]) => !q || matchRank({ ...o, id }, q) !== -1));
      $('#libqcount').textContent = q ? `${items.length} OF ${all.length}` : `${all.length} ${word}${all.length === 1 || word === 'FX' ? '' : 'S'}`;
      const ref = o => `${word} ${libNumber(o.number)}`;
      const select = o => { if (!switchingTab) Q.line(`SPACE ${S.id} ${ref(o)}`); };
      const menu = (id, o) => [
        { label: 'OPEN', run: () => select(o) },
        { label: 'UPDATE FROM PROGRAMMER', run: () => Q.line(`UPDATE ${ref(o)}`) },
        { label: 'COPY…', run: () => ask('Copy to (new ID or number):', v => `COPY ${ref(o)} TO ${v}`) },
        { label: 'LABEL…', run: () => ask(`Label for ${ref(o)}:`, v => `LABEL ${ref(o)} ${v}`, o.name) },
        { label: 'RENUMBER…', run: async () => {
          const value = await Q.prompt(`New number for ${ref(o)}:`, libNumber(o.number));
          if (value == null || value === '' || +value === o.number) return;
          if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || +value <= 0 || +value > Number.MAX_SAFE_INTEGER) {
            Q.toast('NUMBER MUST BE ABOVE 0 AND WITHIN THE SAFE RANGE', true);
            return;
          }
          Q.send({ op: 'move', kind: word.toLowerCase(), id, number: +value });
        } },
        { label: 'DELETE…', danger: true, run: async () => { if (await Q.confirm(`DELETE ${ref(o)} · ${U(o.name)}?`, 'DELETE', true)) Q.line(`SPACE ${S.id} DELETE ${ref(o)}`); } },
      ];
      const pickerKey = JSON.stringify([Q.show.seq, tab, S.id]);
      if (libraryPicker.root.dataset.key !== pickerKey) {
        libraryPicker.root.dataset.key = pickerKey;
        libraryPicker.setItems(all.map(([id, o]) => ({ ...o, id, select: () => select(o) })));
      }
      const list = $('#liblist');
      const listKey = JSON.stringify([Q.show.seq, tab, S.id, q, open, queued, Q.store.get('qlx.sort.library'), items.map(([id]) => !!live(id))]);
      if (list.dataset.key !== listKey) {
        list.dataset.key = listKey;
        list.replaceChildren(h('table', { class: 't' },
          h('tr', {}, libSort.head('num', '#', 'bignum'), libSort.head('name', 'NAME'), h('th', { 'aria-label': 'Actions' })),
          items.map(([id, o]) => h('tr', { class: 'rowtap' + (open === id ? ' sel' : ''), onclick: () => select(o) },
            h('td', { class: 'bignum' }, libNumber(o.number)),
            h('td', {}, h('button', { class: 'lib-item', 'aria-current': open === id ? 'true' : null,
              onclick: e => { e.stopPropagation(); select(o); } },
            h('span', { class: 'rowname' }, U(o.name)),
            live(id) ? h('span', { class: 'tag ' + (tab === 'fx' ? 'hit' : tab === 'look' ? 'air' : 'live') }, tab === 'look' ? 'PROGRAM' : 'UP') : null,
            nextBadge(id, o),
            h('small', { class: 'dim' }, id + (o.type ? ` · ${o.type}` : '') + (o.hit ? ' · hit' : '') + (o.tags?.length ? ` · ${o.tags.join(' ')}` : '')))),
            h('td', { class: 'acts', onclick: e => e.stopPropagation() },
              h('button', { class: 'take', onclick: () => Q.line(`${live(id) && tab !== 'look' ? 'RELEASE' : 'TAKE'} ${ref(o)}`) }, live(id) && tab !== 'look' ? 'RELEASE' : 'TAKE'),
              Q.more(o.name, () => menu(id, o))))),
          items.length ? null : h('tr', {}, h('td', { colspan: 3, class: 'dim' }, q ? 'NOTHING MATCHES' : `NO ${word === 'FX' ? word : `${word}S`} IN ${U(S.name)}`))));
      }
      const box = $('#libobj');
      const kind = tab, id = open, o = Q.show[sect][id];
      const selected = o?.space === S.id;
      const openRevision = Q.bar?.openRevision;
      const key = JSON.stringify([Q.show.seq, S.id, kind, id, openRevision]);
      const paintStatus = host => host.replaceChildren(...[
        live(id) ? h('span', { class: 'tag ' + (st.onAir ? 'air' : 'live') }, st.onAir ? 'ON AIR' : kind === 'look' ? 'PROGRAM' : 'UP') : null,
        selected ? nextBadge(id, o) : null,
        !live(id) && queued !== id ? h('span', { class: 'tag', 'aria-label': 'Not live' }, '—') : null,
      ].filter(Boolean));
      const status = $('.lib-status', box);
      const statusKey = `${!!live(id)}|${st.onAir}|${queued}`;
      if (status && status.dataset.key !== statusKey) { status.dataset.key = statusKey; paintStatus(status); }
      if (box.dataset.key === key) return;
      box.dataset.key = key;
      if (!selected) { box.replaceChildren(h('p', { class: 'dim m lib-empty' }, 'SELECT AN ITEM TO EDIT')); return; }
      const seq = Q.show.seq;
      const loading = h('p', { class: 'dim m lib-empty', role: 'status' }, 'LOADING CHANNELS…');
      box.replaceChildren(loading);
      const query = new URLSearchParams({ kind, id });
      const [detail, doc] = await Promise.all([
        Q.call('GET', `/api/library?${query}`).catch(() => ({ ok: false, message: 'COULD NOT LOAD CHANNELS' })),
        Q.loadDoc().catch(() => null),
      ]);
      if (!box.isConnected || box.dataset.key !== key || seq !== Q.show.seq) return;
      if (!detail.ok) {
        loading.replaceChildren(detail.message, ' ', h('button', { onclick: () => { delete box.dataset.key; Q.render(); } }, 'RETRY'));
        return;
      }
      if (detail.seq !== seq) return; // the show event will refresh the editor with the matching revision
      const itemRef = ref(o), actions = menu(id, o).slice(1), raw = doc?.[sect]?.[id];
      const fields = h('input', { class: 'm', 'aria-label': 'Additional item fields', placeholder: FIELD_HINT[kind] });
      const message = h('p', { class: 'lib-message m', role: 'status' });
      let busy = false;
      const send = async run => {
        if (busy) return;
        busy = true;
        message.textContent = 'SAVING…';
        try {
          const r = await run();
          message.textContent = !r ? '' : r.ok ? 'SAVED' : r.ask ? 'CONFIRM IN THE COMMAND BAR' : r.message || 'NOT SAVED';
        } catch { message.textContent = 'COULD NOT SAVE — CHECK CONNECTION'; }
        finally { busy = false; }
      };
      const saveChannel = (fixture, level) => {
        if (box.isConnected && box.dataset.key === key) {
          send(() => Q.line(`SPACE ${S.id} ${itemRef} CHANNEL ${fixture} AT ${libNumber(level)}`, { expectedItem: { kind, id } }));
        }
      };
      const currentItem = () => box.isConnected && box.dataset.key === key && Q.page === 'library' && Q.mode === 'edit'
        && Q.space === S.id && openIn(S.id) === id && Q.bar?.openRevision === openRevision && Q.show.seq === seq;
      const saveGridIntensity = (fixtures, level) => {
        if (!currentItem()) return;
        send(() => Q.line('', { mode: undefined, space: undefined, expectedOpen: openRevision, expectedShow: seq,
          libraryChannels: { kind, id, space: S.id, fixtures, level } }, { shouldSend: currentItem }));
      };
      const postGridSelection = (fixtures, step, currentStep = () => true) =>
        Q.syncLibrarySelection({ kind, id, space: S.id, fixtures, step },
          { expectedOpen: openRevision, expectedShow: seq, isCurrent: () => currentItem() && currentStep() });
      const channelKey = JSON.stringify([S.id, kind, id]);
      if (channelViewKey !== channelKey) {
        channelViewKey = channelKey;
        itemChannelView = kind === 'fx' ? { step: 0, steps: [] } : channelView();
      }
      const indicator = h('div', { class: 'lib-status', 'data-key': statusKey });
      paintStatus(indicator);
      box.replaceChildren(
        h('div', { class: 'lib-head' },
          h('div', {}, h('div', { class: 'k' }, `${word} · ${id}`), h('h2', {}, o.name)),
          h('div', { class: 'lib-chrome' }, h('b', { class: 'm bignum', 'aria-label': `Number ${libNumber(o.number)}` }, libNumber(o.number)),
            indicator, Q.more(o.name, actions))),
        libraryFacts(kind, raw),
        kind === 'fx' ? libraryEffect(detail, S, raw, itemChannelView, postGridSelection)
          : libraryChannels(detail.channels, S, itemChannelView, saveChannel, saveGridIntensity, postGridSelection),
        message,
        h('details', { class: 'lib-fields' }, h('summary', { class: 'm dim' }, 'MORE FIELDS'),
          h('form', { class: 'row', onsubmit: e => { e.preventDefault(); if (fields.value.trim()) { Q.line(`${itemRef} ${fields.value}`); fields.value = ''; } } },
            fields, h('button', { type: 'submit' }, 'SET FIELDS'))));
    },
  });

  // ---------- GROUPS ----------
  const gsort = Q.sorter('groups', { num: Q.byNum(([, G]) => G.number), name: Q.byText(([, G]) => G.name), size: Q.byNum(([, G]) => G.members.length) }, { key: 'num', dir: 1 });
  Q.addPage('groups', {
    // Delete key: the one selected group (asks first).
    async del() {
      const ids = (Q.bar?.targets || []).filter(t => t.startsWith('group:')).map(t => t.slice(6)).filter(id => Q.show.groups[id]);
      if (ids.length !== 1) return false;
      const id = ids[0];
      if (await Q.confirm(`DELETE GROUP ${U(Q.show.groups[id].name)}?`, 'DELETE', true)) Q.line(`DELETE ${groupRef(id)}`);
      return true;
    },
    // Left: the space's groups; tap a row to select it (shift-tap adds). Right: the space's channels; tap one to add
    // it to the selection or take it out (a group's members light up and can be taken out one by one). Then
    // RECORD GROUP records exactly what is lit. Every tap is a typed line, shown in the bar.
    mount(root) {
      const find = h('input', { type: 'search', class: 'm', id: 'gfind', placeholder: 'FIND A CHANNEL', autocomplete: 'off', oninput: () => Q.render() });
      // Built once (never redrawn by the live tick), so typing in it is never wiped.
      const gq = Q.findBox('gq', 'FIND A GROUP: NUMBER, NAME OR CHANNEL');
      root.append(h('div', { class: 'pad' },
        Q.toolbar('gtitle', gq, 'gqcount', h('button', { class: 'act', title: 'Record selection as group (number or name)',
          onclick: () => ask('Record selection as group. Number or name:', v => `RECORD GROUP ${v}`) }, 'RECORD…')),
        h('div', { class: 'gsplit' },
          h('div', { class: 'gtabwrap' }, h('table', { class: 't', id: 'gtab' })),
            h('div', { class: 'panel gpick' }, h('div', { class: 'hd' }, 'CHANNELS', h('span', { class: 'r', id: 'gpcount' }, '')), h('div', { id: 'gselmode' }),
            h('div', { class: 'row' }, find), h('div', { class: 'gchips', id: 'gchips' })))));
    },
    render() {
      const S = Q.spaceOf(); if (!S) return;
      const sel = selectedFixtures(), targets = Q.bar?.targets || [];
      const pickedGroups = new Set(targets.filter(t => t.startsWith('group:')).map(t => t.slice(6)));
      $('#gtitle').textContent = `GROUPS · ${U(S.name)}`;
      // Find: a number ("60" finds 60, 60.1, 60.2), a word of the name, or a channel number or label in it.
      const gq = Q.findText('gq');
      const hit = G => !gq || String(G.number ?? '').startsWith(gq) || G.name.toLowerCase().includes(gq)
        || G.members.some(f => f.toLowerCase() === gq || (gq.length > 2 && (Q.show.fixtures[f]?.label || '').toLowerCase().includes(gq)));
      const all = groupsOf(S), groups = gsort.apply(all.filter(([, G]) => hit(G)));
      $('#gqcount').textContent = gq ? `${groups.length} OF ${all.length}` : `${all.length} GROUPS`;
      $('#gtab').replaceChildren(h('tr', {}, gsort.head('num', '#', 'bignum'), gsort.head('name', 'NAME'), gsort.head('size', 'MEMBERS'), h('th', {})),
        ...groups.map(([id, G]) => h('tr', { class: 'rowtap' + (pickedGroups.has(id) ? ' sel' : ''), title: 'Click selects. Ctrl toggles. Shift selects through.', onclick: e => Q.pick(e, id, groups.map(([gid]) => gid), groupRef, gid => pickedGroups.has(gid)) },
          h('td', { class: 'bignum' }, G.number ?? ''), h('td', { class: 'rowname' }, U(G.name)), h('td', { class: 'dim' }, h('b', { class: 'count' }, G.members.length), ` ${G.members.map(f => `${Q.chNo(f)} ${Q.show.fixtures[f]?.label || ''}`.trim()).join(', ').slice(0, 160)}`),
          h('td', { class: 'acts', onclick: e => e.stopPropagation() }, Q.more(G.name, [
            { label: 'UPDATE FROM SELECTION', run: () => Q.line(`UPDATE ${groupRef(id)}`) },
            { label: 'LABEL…', run: () => ask(`Label for ${groupRef(id)}:`, v => `LABEL ${groupRef(id)} ${v}`, G.name) },
            { label: 'DELETE…', danger: true, run: async () => { if (await Q.confirm(`DELETE GROUP ${U(G.name)}?`, 'DELETE', true)) Q.line(`DELETE ${groupRef(id)}`); } },
          ])))));
      // Channel chips: rebuilt only when the space, show, selection or search changes.
      const q = ($('#gfind')?.value || '').trim().toLowerCase();
      const box = $('#gchips'), sig = `${S.id}|${Q.show.seq}|${[...sel].join(',')}|${q}`;
      $('#gpcount').textContent = `${sel.size} SELECTED`;
      const gmode = $('#gselmode'); if (gmode) gmode.replaceChildren(Q.selModes());
      if (box.dataset.sig === sig) return;
      box.dataset.sig = sig;
      const fx = chOrder(S.fixtures).filter(id => !q || `${id} ${Q.chNo(id)} ${Q.show.fixtures[id].label}`.toLowerCase().includes(q));
      box.replaceChildren(...fx.map(id => h('button', { class: 'chip' + (sel.has(id) ? ' on' : ''), title: `${Q.chNo(id)} ${Q.show.fixtures[id].label} · ${Q.show.fixtures[id].universe}/${Q.show.fixtures[id].address}`,
        onclick: e => Q.pick(e, id, fx) },
        h('b', {}, Q.chNo(id)), h('span', {}, Q.show.fixtures[id].label))));
    },
  });

  // ---------- HOME PALETTE (on PALETTES) ----------
  // The colour every fixture rests at (AC, Dec 6): a measured setpoint per fixture type, entered by the operator,
  // plus per-fixture tweaks, like Eos's home palette. A user setting, so no Setup PIN. Each change is one typed
  // line: HOME PROFILE <type> CCT 5400, HOME FIX <id> CCT 5520, ... CCT DEFAULT to clear. Blank = the shipped
  // default (5600 K), which the show warns about until a setpoint is entered.
  const HOME_PARAMS = ['cct', 'tint', 'hue', 'sat'];
  const HOME_DEFAULT = { cct: 5600, tint: 0, hue: 0, sat: 0 };
  let homeOpen = null;
  async function homePalette(force = false) {
    const box = $('#phome'); if (!box) return;
    const S = Q.spaceOf(); if (!S) return;
    const key = `${S.id}:${Q.show.seq}:${homeOpen}`;
    if (!force && box.dataset.s === key) return;
    if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && !force) return;
    box.dataset.s = key;
    const doc = await Q.loadDoc();
    const palId = doc.spaces?.[S.id]?.homePalette ?? doc.homePalette ?? null;
    const P = (palId && doc.presets?.[palId]) || {};
    const types = {};
    for (const f of S.fixtures) { const F = Q.show.fixtures[f]; (types[F.profile] ||= []).push(f); }
    const params = ids => HOME_PARAMS.filter(p => ids.some(f => Q.show.fixtures[f].params.includes(p)));
    const cell = (line, cur, dflt) => {
      const p = line.trim().split(/\s+/).slice(-1)[0].toLowerCase();
      const inp = Q.dragNum(h('input', { class: 'm', type: 'text', inputmode: 'decimal', value: cur ?? '', placeholder: dflt != null ? String(dflt) : '', style: { width: '90px' } }), { p });
      let last = String(cur ?? '');
      const go = () => { const v = inp.value.trim(); if (v === last) return; last = v; Q.line(`${line} ${v === '' ? 'DEFAULT' : v}`); };
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); go(); } });
      inp.addEventListener('change', go);
      return inp;
    };
    const rows = [];
    for (const [pid, ids] of Object.entries(types)) {
      const ps = params(ids);
      if (!ps.length) continue;
      const tweaks = ids.filter(f => P.values?.[f] && ps.some(p => P.values[f][p] != null)).length;
      rows.push(h('tr', {},
        h('td', {}, h('b', {}, U(doc.profiles?.[pid]?.name || pid)), h('div', { class: 'dim' }, `${ids.length} FIXTURE${ids.length > 1 ? 'S' : ''}`)),
        h('td', {}, ps.map(p => h('label', { class: 'hp' }, U(p), cell(`HOME PROFILE ${pid} ${U(p)}`, P.profiles?.[pid]?.[p], HOME_DEFAULT[p])))),
        h('td', { class: 'acts' }, h('button', { class: homeOpen === pid ? 'on' : '', onclick: () => {
          homeOpen = homeOpen === pid ? null : pid;
          Q.feedback(`HOME PALETTE · ${pid} · FIXTURE OVERRIDES ${homeOpen ? 'SHOWN' : 'HIDDEN'}`); homePalette(true);
        } }, `PER FIXTURE${tweaks ? ` (${tweaks})` : ''}`))));
      if (homeOpen === pid) for (const f of ids) rows.push(h('tr', { class: 'sub' },
        h('td', { class: 'dim' }, `↳ ${U(Q.show.fixtures[f].label)}`),
        h('td', {}, ps.filter(p => Q.show.fixtures[f].params.includes(p)).map(p => h('label', { class: 'hp' }, U(p), cell(`HOME FIX ${f} ${U(p)}`, P.values?.[f]?.[p], P.profiles?.[pid]?.[p] ?? HOME_DEFAULT[p])))),
        h('td', {})));
    }
    box.replaceChildren(
      h('div', { class: 'hd' }, `HOME PALETTE · ${U(S.name)}`, h('span', { class: 'r' }, palId ? `${U(doc.presets?.[palId]?.name || palId)}${Q.show.spaces.filter(x => x.homePalette === palId).length > 1 ? ' · SHARED BY ' + Q.show.spaces.filter(x => x.homePalette === palId).map(x => U(x.name)).join(', ') : ''}` : 'NONE')),
      h('p', { class: 'dim', style: { margin: '0 0 8px' } }, 'BLANK = 5600 K'),
      rows.length ? h('table', { class: 't' }, h('tr', {}, ['FIXTURE TYPE', 'SETPOINT', ''].map(x => h('th', {}, x))), rows) : h('p', { class: 'dim m' }, 'NO COLOUR FIXTURES IN THIS SPACE'));
  }

  // ---------- PALETTE DETAIL ----------
  // What a palette holds, fixture by fixture, edited in place (AC, Dec 6: "how do I know what's actually in it ... and
  // how do I edit it?"). Each cell saves on Enter or when you leave it; blank takes that value out. Tick rows, then use
  // the TICKED row to set a parameter on all of them at once. x takes a fixture out of the palette. No PIN, no programmer.
  let detTicked = new Set(), detFor = null, palValues = false;
  // Colour and Values open in the lower half of the palette panel. The channel summary stays in the upper half.
  const syncPalTools = () => {
    const tools = $('#pdtools'), table = $('#pdtable'), host = $('#ppick');
    if (table) table.hidden = !palValues;
    const colourOn = !!(host && (host.childElementCount || host.dataset.busy === '1'));
    $('#pdcolour')?.classList.toggle('on', colourOn);
    $('#pdvalues')?.classList.toggle('on', palValues);
    tools?.classList.toggle('on', colourOn || palValues);
  };
  const fmtV = v => (typeof v === 'number' ? String(v) : v == null || v === '' ? '' : JSON.stringify(v));
  async function palDetail(force = false) {
    const box = $('#pdet'); if (!box) return;
    $('#psplit').classList.toggle('open', !!palPick);
    if (!palPick) { box.hidden = true; box.dataset.s = ''; const host = $('#ppick'); if (host) { host.replaceChildren(); host.dataset.sig = ''; } return; }
    box.hidden = false;
    const key = `${palPick}:${Q.show.seq}`;
    if (!force && box.dataset.s === key) return;
    if (!force && box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    box.dataset.s = key;
    if (detFor !== palPick) {
      detTicked = new Set(); detFor = palPick; palValues = false;
      const host = $('#ppick'); if (host) { host.replaceChildren(); host.dataset.sig = ''; host.dataset.busy = ''; }
    }
    const id = palPick, d = await Q.call('GET', `/api/preset?id=${encodeURIComponent(id)}`);
    if (id !== palPick) return;
    if (!d.ok) { box.replaceChildren(h('p', { class: 'dim m' }, d.message || 'NOT FOUND')); return; }
    detTicked = new Set([...detTicked].filter(f => d.rows.some(r => r.f === f)));
    // Colour picker: one column of swatches; a pick saves CIE xy (and its gel, if any) and clears the
    // fixture's other colour values, in one edit (one UNDO).
    await Q.pickerReady();
    const kind = d.palette;
    const colourOf = fs => fs.filter(f => Q.show.gamuts?.[Q.show.fixtures[f]?.profile]?.kind);
    const colourCol = kind !== 'intensity' && d.rows.some(r => Q.show.gamuts?.[r.profile]?.kind);
    const CLEAR = ['cct', 'tint', 'hue', 'sat', 'red', 'green', 'blue', 'white', 'amber', 'lime'];
    const pick = fs => {
      fs = colourOf(fs); if (!fs.length) return;
      const host = $('#ppick');
      const sig = `${id}:${fs.join(',')}`;
      if (host?.dataset.sig === sig && (host.childElementCount || host.dataset.busy === '1')) return;
      if (host) { host.dataset.sig = sig; host.dataset.busy = '1'; }
      syncPalTools();
      const rows = d.rows.filter(r => fs.includes(r.f)), first = rows.find(r => Q.valueSwatch(r.values)) || rows[0];
      const fv = first.values, profiles = {};
      for (const r of rows) profiles[r.profile] = (profiles[r.profile] || 0) + 1;
      const start = fv.x != null && fv.y != null ? [fv.x, fv.y] : null;
      const whole = colourOf(d.rows.map(r => r.f)).every(f => fs.includes(f));
      Q.picker({ host, title: `${palLabel(id)} · ${fs.length === 1 ? U(first.label || first.f) : `${fs.length} FIXTURES`}`, profiles, start, startValues: fv, gel: whole ? d.gel : null,
        apply: async ({ x, y, gel }) => {
          const set = {};
          for (const r of rows) { set[r.f] = { x, y }; for (const p of CLEAR) if (r.values[p] != null) set[r.f][p] = null; }
          // The gel label belongs to the whole palette: kept only when every colour fixture in it got the gel.
          const r = await Q.send({ op: 'palvalue', id, set, gel: whole ? gel : null });
          if (r.ok !== false) palDetail(true);
          return r;
        } }).finally(() => { if (host?.dataset.sig === sig) host.dataset.busy = ''; syncPalTools(); });
    };
    // A single cell keeps its focus (Tab to the next one); a TICKED set or a take-out redraws the table.
    const send = async (fixtures, param, value, redraw = fixtures.length > 1 || param === '*') => {
      const r = await Q.send({ op: 'palvalue', id, fixtures, param, value });
      if (redraw && r.ok !== false) palDetail(true);
    };
    const num = (cur, onSet, opts = {}) => {
      const inp = Q.dragNum(h('input', { class: 'm', type: 'text', inputmode: 'decimal', value: fmtV(cur), placeholder: opts.ph ?? '', disabled: !!opts.disabled, title: opts.title || '' }),
        { p: opts.p, start: opts.start });
      let last = inp.value;
      const go = () => {
        const v = inp.value.trim(); if (v === last) return;
        if (v !== '' && !/^-?\d+(\.\d+)?$/.test(v)) { Q.toast('A NUMBER, OR BLANK TO TAKE IT OUT', true); inp.value = last; return; }
        last = v; onSet(v === '' ? null : +v, inp);
      };
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); go(); } if (e.key === 'Escape') { inp.value = last; inp.blur(); } });
      inp.addEventListener('change', go);
      if (opts.preview) inp.addEventListener('input', () => { const v = inp.value.trim(); if (/^-?\d+(\.\d+)?$/.test(v)) opts.preview(+v); });
      return inp;
    };
    // While a colour value is dragged or typed, the row's swatch follows it; the value is saved on release or Enter.
    const SW_PARAMS = new Set(['cct', 'tint', 'hue', 'sat', 'x', 'y', 'red', 'green', 'blue']);
    const preview = (r, p) => SW_PARAMS.has(p) ? v => { const sw = box.querySelector(`.pdsw[data-f="${CSS.escape(r.f)}"]`); if (sw) sw.style.background = Q.valueSwatch({ ...r.values, [p]: v }) || 'transparent'; } : null;
    const tickAll = h('input', { type: 'checkbox', title: 'Tick all', checked: d.rows.length && detTicked.size === d.rows.length,
      onchange: e => {
        detTicked = e.target.checked ? new Set(d.rows.map(r => r.f)) : new Set();
        Q.feedback(`PALETTE FIXTURES · ${detTicked.size} CHECKED`); palDetail(true);
      } });
    const nT = detTicked.size;
    const bulk = h('tr', { class: 'bulk' }, h('td', {}, tickAll), h('td', { colspan: 2, class: 'dim m' }, nT ? `TICKED (${nT})` : ''),
      colourCol ? h('td', {}, h('button', { class: 'mini', disabled: !colourOf([...detTicked]).length, title: 'Colour picker for the ticked fixtures', onclick: () => pick([...detTicked]) }, 'PICK…')) : null,
      ...d.params.map(p => h('td', {}, num('', v => { if (v !== null) send([...detTicked], p, v); }, { p, disabled: !nT, ph: nT ? U(p) : '', title: `Set ${U(p)} on the ticked fixtures` }))),
      h('td', {}, h('button', { class: 'mini danger', disabled: !nT, title: 'Remove the ticked fixtures from this palette', onclick: async () => {
        if (await Q.confirm(`Remove ${nT} fixture${nT > 1 ? 's' : ''} from ${palLabel(id)}?`, 'REMOVE', true)) { send([...detTicked], '*', null); detTicked = new Set(); }
      } }, 'REMOVE')));
    const rows = d.rows.map(r => h('tr', { class: detTicked.has(r.f) ? 'sel' : '' },
      h('td', {}, h('input', { type: 'checkbox', checked: detTicked.has(r.f), onchange: e => {
        e.target.checked ? detTicked.add(r.f) : detTicked.delete(r.f);
        Q.feedback(`PALETTE FIXTURES · ${detTicked.size} CHECKED`); palDetail(true);
      } })),
      h('td', { class: 'pf' }, Q.chNo(r.f)), h('td', { class: 'pl' }, U(r.label || ''), Object.keys(r.values).length ? null : h('span', { class: 'pdtype-tag', title: 'Only the values set for its fixture type' }, 'TYPE')),
      colourCol ? h('td', {}, Q.show.gamuts?.[r.profile]?.kind ? h('button', { class: 'pdsw', 'data-f': r.f, title: `Colour picker: ${U(r.label || r.f)}`, onclick: () => pick([r.f]),
        style: { background: Q.valueSwatch(r.values) || 'transparent' } }, Q.valueSwatch(r.values) ? '' : '…') : null) : null,
      ...d.params.map(p => h('td', {}, r.params.includes(p)
        ? num(r.values[p], v => send([r.f], p, v), { p, preview: preview(r, p), ph: r.type?.[p] != null ? fmtV(r.type[p]) : '—', start: r.type?.[p],
            title: r.values[p] == null && r.type?.[p] != null ? `${U(r.label || r.f)} ${U(p)}: ${fmtV(r.type[p])} from its fixture type` : `${U(r.label || r.f)} ${U(p)}. Blank takes it out.` })
        : h('span', { class: 'dim' }, ''))),
      h('td', {}, Object.keys(r.values).length ? h('button', { class: 'mini', title: 'Remove this fixture from the palette', onclick: () => send([r.f], '*', null) }, '×') : null)));
    // Column groups over the value columns: INTENSITY, COLOUR, OTHER.
    const CLS_LABEL = { intensity: 'INTENSITY', color: 'COLOUR', other: 'OTHER' }, clsRuns = [];
    for (const p of d.params) { const c = d.classes?.[p] || 'other', last = clsRuns[clsRuns.length - 1]; if (last?.[0] === c) last[1]++; else clsRuns.push([c, 1]); }
    const own = d.rows.filter(r => Object.keys(r.values).length);
    const bunches = new Map();
    for (const r of own) {
      const key = JSON.stringify(r.values);
      if (!bunches.has(key)) bunches.set(key, { values: r.values, rows: [] });
      bunches.get(key).rows.push(r);
    }
    const usedBy = d.usedBy || { looks: [], overlays: [], fx: [] };
    const usedLine = (label, names) => names.length ? h('div', { class: 'm' }, `${label}: ${names.map(U).join(', ')}`) : null;
    const stored = new Set(own.map(r => r.f));
    const hasParam = (fid, p) => (Q.show.fixtures[fid]?.params || []).includes(p);
    const seedFor = fid => {
      const sample = own[0]?.values || d.byType[0]?.values || {};
      const copied = Object.fromEntries(Object.entries(sample).filter(([p]) => hasParam(fid, p)));
      if (Object.keys(copied).length) return copied;
      if ((kind === 'intensity' || kind === 'all') && hasParam(fid, 'intensity')) return { intensity: 100 };
      if (hasParam(fid, 'cct')) return { cct: 5600 };
      if (hasParam(fid, 'hue')) return { hue: 0, ...(hasParam(fid, 'sat') ? { sat: 0 } : {}) };
      if (hasParam(fid, 'red')) return { red: 100, ...(hasParam(fid, 'green') ? { green: 100 } : {}), ...(hasParam(fid, 'blue') ? { blue: 100 } : {}) };
      const p = (Q.show.fixtures[fid]?.params || [])[0];
      return p ? { [p]: 0 } : null;
    };
    const addFixtures = async ids => {
      const set = {};
      for (const fid of ids) { const vals = seedFor(fid); if (vals) set[fid] = vals; }
      if (!Object.keys(set).length) return Q.toast('THAT FIXTURE HAS NO PARAMETER THIS PALETTE CAN STORE', true);
      const r = await Q.send({ op: 'palvalue', id, set });
      if (r.ok !== false) palDetail(true);
    };
    const spaceOf = Q.space;
    const candidates = Object.entries(Q.show.fixtures).filter(([fid, F]) => !stored.has(fid) && F.space === spaceOf);
    const findFx = h('input', { placeholder: 'Find a fixture', title: 'Filter the fixtures you can add' });
    const fxSel = h('select', { title: 'A fixture in this space that is not stored in the palette' }, h('option', { value: '' }, candidates.length ? 'FIXTURE…' : 'EVERY FIXTURE IN THIS SPACE IS IN IT'));
    const paintFx = () => {
      const q = findFx.value.trim().toLowerCase();
      const cur = fxSel.value;
      fxSel.replaceChildren(h('option', { value: '' }, 'FIXTURE…'), ...candidates.filter(([fid, F]) => !q || fid.toLowerCase().includes(q) || String(F.label || '').toLowerCase().includes(q) || Q.chNo(fid).includes(q)).slice(0, 200).map(([fid, F]) => h('option', { value: fid }, `${Q.chNo(fid)} · ${F.label || fid}`)));
      if ([...fxSel.options].some(o => o.value === cur)) fxSel.value = cur;
    };
    findFx.addEventListener('input', paintFx);
    paintFx();
    const selectedExtra = [...selectedFixtures()].filter(fid => Q.show.fixtures[fid] && !stored.has(fid));
    const members = h('div', { class: 'pdmembers' },
      h('div', { class: 'hd' }, 'FIXTURES', h('span', { class: 'r' }, String(stored.size))),
      h('div', { class: 'k' }, 'ADD OR REMOVE'),
      h('div', { class: 'row' }, findFx, fxSel, h('button', { onclick: () => { if (fxSel.value) addFixtures([fxSel.value]); } }, 'ADD FIXTURE'),
        selectedExtra.length ? h('button', { title: 'Add the fixtures selected in the programmer', onclick: () => addFixtures(selectedExtra) }, `ADD SELECTED ${selectedExtra.length}`) : null),
      stored.size ? h('div', { class: 'pdmem' }, own.map(r => h('div', { class: 'pdline' },
        h('b', {}, `${Q.chNo(r.f)} · ${U(r.label || r.f)}`),
        h('button', { class: 'mini danger', title: 'Take this fixture out of the palette', onclick: () => send([r.f], '*', null) }, 'REMOVE')))) : h('div', { class: 'dim m' }, 'No fixture is stored on its own.'));
    const board = h('div', { class: 'pdboard' },
      h('div', { class: 'hd' }, 'BY FIXTURE TYPE', h('span', { class: 'r' }, String(d.byType.length))),
      d.byType.length
        ? d.byType.map(t => h('div', { class: 'pdline' }, h('b', {}, U(t.name)), h('span', {}, Object.entries(t.values).map(([p, v]) => `${U(p)} ${fmtV(v)}`).join(' · '))))
        : h('div', { class: 'dim m' }, 'NONE'),
      h('div', { class: 'hd' }, 'OVERRIDES', h('span', { class: 'r' }, `${own.length} FIXTURE${own.length === 1 ? '' : 'S'}`)),
      bunches.size
        ? [...bunches.values()].map(({ values, rows: rs }) => h('div', { class: 'pdline' },
          h('b', { title: rs.map(r => r.label || r.f).join(', ') }, `${rs.map(r => r.f).join(', ')} · ${[...new Set(rs.map(r => r.label).filter(Boolean))].join(', ') || 'FIXTURE'}`),
          h('span', {}, Object.entries(values).map(([p, v]) => `${U(p)} ${fmtV(v)}`).join(' · '))))
        : h('div', { class: 'dim m' }, 'NONE'),
    );
    const side = h('div', {},
      h('div', { class: 'hd' }, 'USED BY', h('span', { class: 'r' }, String(usedBy.looks.length + usedBy.overlays.length + usedBy.fx.length))),
      usedBy.looks.length || usedBy.overlays.length || usedBy.fx.length
        ? h('div', {}, usedLine('LOOKS', usedBy.looks), usedLine('OVERLAYS', usedBy.overlays), usedLine('FX', usedBy.fx))
        : h('div', { class: 'dim m' }, 'NONE'),
      h('button', { class: 'big', onclick: () => Q.line(palRef(id)) }, 'PREVIEW TO STAGE'),
      h('button', { class: 'on big', onclick: () => Q.line(`UPDATE ${palRef(id)}`) }, 'UPDATE PALETTE'));
    const swatch = (own[0] && Q.valueSwatch(own[0].values)) || Q.show.presets[id]?.colour || 'var(--p2)';
    $('#pdetbody').replaceChildren(
      h('div', { class: 'pdhead' },
        h('i', { class: 'psq lg', style: { background: swatch } }),
        h('div', {}, h('b', {}, palLabel(id)), h('div', { class: 'dim' }, U(d.name))),
        colourCol ? h('button', { id: 'pdcolour', onclick: () => {
          const host = $('#ppick'), fs = colourOf(detTicked.size ? [...detTicked] : d.rows.map(r => r.f));
          const sig = `${id}:${fs.join(',')}`;
          if (host?.dataset.sig === sig && host.childElementCount) {
            host.replaceChildren(); host.dataset.sig = ''; syncPalTools(); Q.feedback('PALETTE COLOUR PICKER · CLOSED'); return;
          }
          pick(fs);
        } }, 'COLOUR') : null,
        h('button', { id: 'pdvalues', class: palValues ? 'on' : '', onclick: () => {
          palValues = !palValues; Q.feedback(`PALETTE VALUES · ${palValues ? 'SHOWN' : 'HIDDEN'}`); syncPalTools();
        } }, 'VALUES')),
      board,
      members);
    $('#pused').replaceChildren(side);
    $('#pdtable').replaceChildren(
      h('div', { class: 'hd' }, 'FIXTURES'),
      d.rows.length ? h('div', { class: 'pdscroll' }, h('table', { class: 't pdtab' },
        h('tr', { class: 'pdcls' }, h('th', { colspan: colourCol ? 4 : 3 }, ''), ...clsRuns.map(([c, n]) => h('th', { colspan: n, class: 'c-' + c }, CLS_LABEL[c])), h('th', {}, '')),
        h('tr', {}, h('th', {}, ''), h('th', {}, '#'), h('th', {}, 'FIXTURE'), colourCol ? h('th', {}, 'COLOUR') : null, ...d.params.map(p => h('th', { class: 'c-' + (d.classes?.[p] || 'other') }, U(p))), h('th', {}, '')),
        bulk, rows)) : h('p', { class: 'dim m' }, 'NO FIXTURE VALUES'));
    if (!colourCol) { const host = $('#ppick'); if (host && host.dataset.sig) { host.replaceChildren(); host.dataset.sig = ''; host.dataset.busy = ''; } }
    syncPalTools();
  }

  // ---------- PALETTES ----------
  const KORD = { color: 1, intensity: 2, all: 3 };
  const homeIds = () => new Set(Q.show.spaces.map(S => S.homePalette).filter(Boolean));
  const palSort = Q.sorter('palettes', {
    ref: (a, b) => (KORD[a[1].palette ?? 'all'] ?? 9) - (KORD[b[1].palette ?? 'all'] ?? 9) || (a[1].number ?? Infinity) - (b[1].number ?? Infinity),
    name: Q.byText(([, P]) => P.name), kind: Q.byText(([, P]) => P.palette || 'all'),
  }, { key: 'ref', dir: 1 });
  // PALETTES: tap a row to apply it to the selection; UPDATE, LABEL and DELETE act on the row last tapped.
  // The home palette is not in the list: HOME PALETTE… opens its editor in place of the list (AC, Dec 6).
  let palPick = null, homeView = false, palKind = 'color';
  const PAL_KIND = { color: 'COLOUR', intensity: 'INTENSITY', all: 'PRESET' };
  const PAL_TABS = [['color', 'COLOUR'], ['intensity', 'INTENSITY'], ['all', 'PRESET']];
  Q.addPage('palettes', {
    // Delete key: the palette last tapped (asks first).
    async del() {
      if (homeView || !palPick || !Q.show.presets[palPick]) return false;
      const id = palPick;
      if (await Q.confirm(`DELETE ${palLabel(id)}?`, 'DELETE', true)) { Q.line(`DELETE ${palRef(id)}`); palPick = null; }
      return true;
    },
    mount(root) {
      // One RECORD control: CP colour, IP intensity, PRESET everything, or a named palette.
      const rec = h('span', { class: 'recseg', title: 'Set the programmer, then record: CP colour, IP intensity, PRESET everything' }, h('span', { class: 'ttl' }, 'RECORD'),
        h('div', { class: 'seg' },
          ...[['CP', 'CP', 'colour palette'], ['IP', 'IP', 'intensity palette'], ['PR', 'PRESET', 'preset']].map(([k, l, w]) => h('button', { title: `Record a ${w} (${l} n)`, onclick: () => ask(`Record a ${w} (${l}). Number:`, v => `RECORD ${k} ${v}`) }, l)),
          h('button', { title: 'Record palette by name', onclick: () => ask('Record a named palette. Name:', v => `RECORD PALETTE ${v}`) }, 'NAMED')));
      const acts = h('span', { class: 'palacts', id: 'palacts' });
      root.append(h('div', { class: 'pad' },
        Q.toolbar('paltitle', Q.findBox('palq', 'FIND: CP 5, PRESET 5, NAME OR KIND'), 'palqcount', h('span', { class: 'row' }, acts, rec)),
        h('div', { class: 'seg palkinds', id: 'palkinds' }),
        h('div', { class: 'hd pprog', id: 'pprog' }),
        h('div', { class: 'palsplit', id: 'psplit' }, h('div', { class: 'pallist' }, h('div', { class: 'palgrid', id: 'ptab' })),
          h('div', { class: 'panel paldet', id: 'pdet', hidden: true },
            h('div', { class: 'pdsum', id: 'pdsum' }, h('div', { id: 'pdetbody' }), h('div', { class: 'pdside', id: 'pused' })),
            h('div', { class: 'pdtools', id: 'pdtools' }, h('div', { id: 'ppick' }), h('div', { id: 'pdtable', hidden: true })))),
        h('div', { class: 'panel homepal', id: 'phome', hidden: true })));
      $('#paltitle').textContent = 'PALETTES';
    },
    render() {
      const home = homeIds();
      const q = Q.findText('palq');
      if (q && homeView) homeView = false;
      $('#psplit').hidden = homeView; $('#phome').hidden = !homeView;
      if (homeView) homePalette();
      const all = Object.entries(Q.show.presets).filter(([id]) => !home.has(id));
      if (palPick && !Q.show.presets[palPick]) palPick = null;
      const kindOf = P => P.palette || 'all';
      const counts = { color: 0, intensity: 0, all: 0 };
      for (const [, P] of all) counts[kindOf(P)] = (counts[kindOf(P)] || 0) + 1;
      if (palPick && kindOf(Q.show.presets[palPick]) !== palKind) palKind = kindOf(Q.show.presets[palPick]);
      $('#palkinds').replaceChildren(
        ...PAL_TABS.map(([k, l]) => h('button', { class: palKind === k ? 'sel' : '', onclick: () => {
          if (palKind === k) return;
          palKind = k;
          if (palPick && kindOf(Q.show.presets[palPick]) !== k) { palPick = null; const host = $('#ppick'); if (host) { host.replaceChildren(); host.dataset.sig = ''; } }
          Q.feedback(`PALETTE VIEW · ${l}`); Q.render();
        } }, `${l} ${counts[k] || 0}`)),
        h('button', { disabled: true, class: 'more' }, 'FOCUS'),
        h('button', { disabled: true, class: 'more' }, 'BEAM'));
      const sp = Q.show.spaces.find(s => s.id === Q.space), st = Q.spaceState(Q.space);
      const live = st.look ? (Q.show.looks[st.look]?.name || st.look) : 'OFF';
      $('#pprog').textContent = `${(sp?.name || Q.space || '').toUpperCase()} · PROGRAM: ${String(live).toUpperCase()}${st.onAir ? ' · ON AIR' : ''}`;
      const matched = all.filter(([id, P]) => !q || palLabel(id).toLowerCase().includes(q) || palRef(id).toLowerCase().includes(q) || String(P.number ?? '').startsWith(q) || P.name.toLowerCase().includes(q) || PAL_KIND[kindOf(P)].toLowerCase().includes(q));
      const rows = palSort.apply(matched.filter(([, P]) => kindOf(P) === palKind));
      if (rows.length && (!palPick || kindOf(Q.show.presets[palPick]) !== palKind)) palPick = rows[0][0];
      $('#palqcount').textContent = `${rows.length} ${PAL_KIND[palKind]}`;
      const P0 = !homeView && palPick && Q.show.presets[palPick], ref0 = P0 && palRef(palPick);
      $('#palacts').replaceChildren(
        h('button', { class: homeView ? 'on' : '', title: 'Resting colour per fixture type for this space', onclick: () => {
          homeView = !homeView; Q.feedback(`PALETTE VIEW · ${homeView ? 'HOME PALETTE' : 'ALL PALETTES'}`); Q.render();
        } }, homeView ? '← ALL PALETTES' : 'HOME PALETTE…'),
        h('span', { class: 'dim m' }, P0 ? palLabel(palPick) : ''),
        h('button', { disabled: !P0, onclick: () => Q.line(`UPDATE ${ref0}`) }, 'UPDATE'),
        h('button', { disabled: !P0, onclick: () => ask(`Label for ${palLabel(palPick)}:`, v => `LABEL ${ref0} ${v}`, P0.name) }, 'LABEL…'),
        h('button', { class: 'danger', disabled: !P0, onclick: async () => { if (await Q.confirm(`DELETE ${palLabel(palPick)}?`, 'DELETE', true)) { Q.line(`DELETE ${ref0}`); palPick = null; } } }, 'DELETE…'));
      if (homeView) return;
      palDetail();
      const recKind = { color: ['CP', 'a colour palette (CP). Number:'], intensity: ['IP', 'an intensity palette (IP). Number:'], all: ['PRESET', 'a preset. Number:'] }[palKind];
      $('#ptab').replaceChildren(...rows.map(([id, P]) => { const k = kindOf(P);
          return h('button', { class: `rowtap pk-${k} palcard` + (id === palPick ? ' sel' : ''),
            // Tap: open what's in it; with fixtures selected, also apply it to them (as before).
            onclick: () => {
              const changed = palPick !== id;
              palPick = id;
              if (selectedFixtures().size) Q.line(palRef(id));
              else { if (changed) Q.feedback(`INSPECT PALETTE · ${palLabel(id)}`); Q.render(); }
            },
            oncontextmenu: e => {
              e.preventDefault(); if (palPick === id) return;
              palPick = id; Q.feedback(`INSPECT PALETTE · ${palLabel(id)}`); Q.render();
            } },
            h('i', { class: 'psq', style: { background: P.colour || 'var(--p2)' } }),
            h('span', { class: 'pcopy' }, h('b', {}, P.number != null ? palLabel(id) : ''), h('span', {}, U(P.name)))); }),
        h('button', { class: 'palcard new', onclick: () => ask(`Record ${recKind[1]}`, v => `RECORD ${recKind[0]} ${v}`) }, '+ NEW'));
    },
  });
})();
