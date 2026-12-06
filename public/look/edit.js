// QLX web UI: EDIT pages. Everything here is a typed line on this tab's command line (the bar shows it and the
// trigger log records it), so a button teaches the line and the line does what the button does.
//   PROGRAMMER: select groups and fixtures, set levels, colour and palettes, record and update looks and overlays.
//   LIBRARY: the space's looks, overlays and FX: open, take, update, copy, label, delete, and their fields.
//   GROUPS and PALETTES: select or apply, record from the selection, label, delete. No Setup PIN (AC, Dec 6).
(() => {
  const Q = window.QLX, { h, $ } = Q;
  const U = s => String(s).toUpperCase();
  const groupRef = id => { const G = Q.show.groups[id]; return `GROUP ${G?.number ?? id}`; };
  const palRef = id => { const P = Q.show.presets[id]; const k = { color: 'CP', intensity: 'IP', all: 'PR' }[P?.palette]; return k && P.number != null ? `${k} ${P.number}` : `PALETTE ${id}`; };
  const groupsOf = S => Object.entries(Q.show.groups).filter(([, G]) => G.members.some(f => Q.show.fixtures[f]?.space === S.id));
  const ask = async (text, line) => { const v = await Q.prompt(text); if (v) Q.line(line(v)); };

  // ---------- PROGRAMMER ----------
  let layers = null, layersSeq = -1;
  async function loadLayers() {
    const S = Q.spaceOf(); if (!S) return;
    layers = await Q.call('GET', `/api/layers?space=${encodeURIComponent(S.id)}`);
    const t = $('#ltab'); if (t) drawLayers(t);
  }
  function drawLayers(t) {
    const rows = [...(layers?.programmer || []).map(e => ['PROG', e]), ...(layers?.manual || []).map(e => ['MANUAL', e])];
    t.replaceChildren(h('tr', {}, ['LAYER', 'FIXTURE', 'PARAM', 'VALUE', 'FROM'].map(x => h('th', {}, x))),
      ...(rows.length ? rows.map(([l, e]) => h('tr', {}, h('td', { class: l === 'MANUAL' ? 'manual' : '' }, l), h('td', {}, Q.show.fixtures[e.f]?.label || e.f), h('td', {}, U(e.p)), h('td', {}, String(e.v)), h('td', { class: 'dim' }, e.preset ? palRef(e.preset) : '')))
        : [h('tr', {}, h('td', { colspan: 5, class: 'dim' }, 'EMPTY: SELECT, THEN AT 70 OR A PALETTE'))]));
  }
  Q.addPage('programmer', {
    mount(root) {
      root.append(h('div', { class: 'edit3' },
        h('div', { class: 'col', id: 'pgroups' }),
        h('div', { class: 'col', id: 'pset' }),
        h('div', { class: 'col' }, h('div', { class: 'hd' }, 'PROGRAMMER AND MANUAL', h('span', { class: 'r', id: 'pstage' })), h('table', { class: 't', id: 'ltab' }))));
      layersSeq = -1;
    },
    render() {
      const S = Q.spaceOf(); if (!S) return;
      const st = Q.spaceState(S.id);
      if (Q.state.seq !== layersSeq) { layersSeq = Q.state.seq; loadLayers(); }
      $('#pstage').textContent = st.onAir ? 'ON AIR: PROGRAMMER HELD OFF STAGE' : st.programmer ? 'OFF AIR: PROGRAMMER ON STAGE' : '';
      $('#pgroups').replaceChildren(
        h('div', { class: 'hd' }, `GROUPS · ${U(S.name)}`, h('span', { class: 'r' }, 'shift adds')),
        h('div', { class: 'btns' }, groupsOf(S).map(([id, G]) => h('button', { title: `${G.members.length} fixtures`, onclick: e => Q.line(`${e.shiftKey ? '+ ' : ''}${groupRef(id)}`) },
          G.number != null ? h('span', { class: 'num' }, G.number) : null, U(G.name)))),
        h('div', { class: 'hd', style: { marginTop: '14px' } }, 'FIXTURES'),
        h('div', { class: 'btns small' }, S.fixtures.slice(0, 400).map(id => h('button', { onclick: e => Q.line(`${e.shiftKey ? '+ ' : ''}FIX ${id}`) }, U(Q.show.fixtures[id].label)))));
      const lvl = [['FULL', 'FULL'], ['85', 'AT 85'], ['70', 'AT 70'], ['50', 'AT 50'], ['30', 'AT 30'], ['OUT', 'OUT'], ['+10', 'AT +10'], ['-10', 'AT -10']];
      const ccts = [3200, 4300, 5600];
      const pals = Object.entries(Q.show.presets);
      $('#pset').replaceChildren(
        h('div', { class: 'hd' }, 'LEVEL'), h('div', { class: 'btns' }, lvl.map(([l, line]) => h('button', { onclick: () => Q.line(line) }, l))),
        h('div', { class: 'hd' }, 'CCT'), h('div', { class: 'btns' }, ccts.map(k => h('button', { onclick: () => Q.line(`CCT ${k}`) }, `${k} K`))),
        h('div', { class: 'hd' }, 'PALETTES'), h('div', { class: 'btns' }, pals.map(([id, P]) => h('button', { title: palRef(id), onclick: () => Q.line(palRef(id)) }, U(P.name)))),
        h('div', { class: 'hd' }, 'RECORD'),
        h('div', { class: 'btns' },
          h('button', { class: 'on', onclick: () => ask('Record the programmer as a look. Name:', v => `RECORD LOOK ${v}`) }, 'RECORD LOOK…'),
          h('button', { onclick: () => ask('Record what shows on stage (not only the programmer) as a look. Name:', v => `RECORD LOOK ${v} STAGE`) }, 'RECORD STAGE…'),
          h('button', { onclick: () => ask('Record the programmer as an overlay. Name:', v => `RECORD OVERLAY ${v}`) }, 'RECORD OVERLAY…'),
          h('button', { title: 'UPDATE the open look with the programmer', onclick: () => Q.line('UPDATE') }, 'UPDATE'),
          h('button', { class: 'danger', onclick: () => Q.line('CLEAR') }, Q.mode === 'run' ? 'CLEAR MANUAL' : 'CLEAR'),
          h('button', { class: 'danger', onclick: () => Q.line('CLEAR MANUAL') }, 'CLEAR MANUAL')));
    },
  });

  // ---------- LIBRARY: looks, overlays, FX ----------
  let tab = Q.store.get('qlx.lib.tab') || 'look', open = null;
  const KIND = { look: ['looks', 'LOOK'], overlay: ['overlays', 'OVERLAY'], fx: ['fx', 'FX'] };
  const FIELD_HINT = {
    look: 'TIME 3/5 · DELAY 1 · TAG day 2shot · LABEL Day two shot',
    overlay: 'PRIORITY 3 · LTP | HTP · IN 0.5 · OUT 1 · EXCLUSIVE bg · HIT 2 · RETRIGGER RESTART|IGNORE|STACK · LABEL …',
    fx: 'SHAPE SINE · SIZE 20 · BPM 90 · SPREAD 50 · ORDER OUT · DURATION 10 · LOOP · ONTAKE STOP · STEPS CP 3 FULL OUT · LABEL …',
  };
  Q.addPage('library', {
    mount(root) { root.append(h('div', { class: 'pad' }, h('div', { class: 'row', id: 'libbar' }), h('div', { class: 'lib' }, h('div', { id: 'liblist' }), h('div', { id: 'libobj', class: 'panel' })))); },
    async render() {
      const S = Q.spaceOf(); if (!S) return;
      const [sect, word] = KIND[tab];
      const st = Q.spaceState(S.id);
      $('#libbar').replaceChildren(h('span', { class: 'hd' }, `LIBRARY · ${U(S.name)}`),
        h('div', { class: 'seg' }, Object.entries(KIND).map(([k, [, w]]) => h('button', { class: tab === k ? 'sel' : '', onclick: () => { tab = k; open = null; Q.store.set('qlx.lib.tab', k); Q.render(); } }, `${w}S`.replace('FXS', 'FX')))),
        h('button', { class: 'on', onclick: () => ask(`Record the programmer as a new ${word.toLowerCase()}. Name:`, v => `RECORD ${word} ${v}`) }, `RECORD ${word}…`));
      const items = Object.entries(Q.show[sect]).filter(([, o]) => o.space === S.id);
      const live = id => tab === 'look' ? st.look === id : tab === 'overlay' ? st.overlays?.some(o => o.overlay === id) : st.fx?.some(o => o.fx === id);
      $('#liblist').replaceChildren(h('table', { class: 't' },
        h('tr', {}, ['', 'NAME', 'ID', ''].map(x => h('th', {}, x))),
        items.map(([id, o]) => h('tr', { class: open === id ? 'sel' : '' },
          h('td', {}, live(id) ? h('span', { class: 'tag live' }, 'UP') : ''),
          h('td', {}, h('a', { href: '#', onclick: e => { e.preventDefault(); open = id; Q.line(`${word} ${id}`); } }, U(o.name))),
          h('td', { class: 'dim' }, id + (o.type ? ` · ${o.type}` : '') + (o.hit ? ' · hit' : '') + (o.tags?.length ? ` · ${o.tags.join(' ')}` : '')),
          h('td', { class: 'acts' },
            h('button', { onclick: () => Q.line(live(id) && tab !== 'look' ? `RELEASE ${word} ${id}` : `TAKE ${word} ${id}`) }, live(id) && tab !== 'look' ? 'RELEASE' : 'TAKE'),
            h('button', { onclick: () => { open = id; Q.line(`${word} ${id}`); } }, 'OPEN')))),
        items.length ? null : h('tr', {}, h('td', { colspan: 4, class: 'dim' }, `NO ${word}S IN ${U(S.name)}`))));
      const box = $('#libobj');
      if (!open || !Q.show[sect][open]) { box.replaceChildren(h('div', { class: 'dim m' }, 'OPEN ONE TO SEE AND EDIT ITS FIELDS')); return; }
      const doc = await Q.loadDoc();
      const raw = doc[sect]?.[open] || {};
      const fieldInp = h('input', { class: 'm', style: { flex: '1' }, placeholder: FIELD_HINT[tab] });
      fieldInp.addEventListener('keydown', e => { if (e.key === 'Enter' && fieldInp.value.trim()) { Q.line(`${word} ${open} ${fieldInp.value}`); fieldInp.value = ''; } });
      const id = open;
      box.replaceChildren(
        h('div', { class: 'hd' }, `${word} ${U(Q.show[sect][id].name)}`, h('span', { class: 'r' }, id)),
        h('div', { class: 'btns' },
          h('button', { onclick: () => Q.line(`UPDATE ${word} ${id}`) }, 'UPDATE'),
          h('button', { onclick: () => ask('Copy to (new id):', v => `COPY ${word} ${id} TO ${v}`) }, 'COPY…'),
          h('button', { onclick: () => ask('Label:', v => `LABEL ${word} ${id} ${v}`) }, 'LABEL…'),
          h('button', { class: 'danger', onclick: async () => { if (await Q.confirm(`DELETE ${word} ${U(id)}?`, 'DELETE', true)) { open = null; Q.line(`DELETE ${word} ${id}`); } } }, 'DELETE')),
        h('div', { class: 'row', style: { margin: '10px 0' } }, h('span', { class: 'k' }, 'FIELDS'), fieldInp),
        h('pre', { class: 'json' }, JSON.stringify(raw, null, 1)));
    },
  });

  // ---------- GROUPS ----------
  Q.addPage('groups', {
    mount(root) { root.append(h('div', { class: 'pad' }, h('div', { class: 'row', id: 'gbar' }), h('table', { class: 't', id: 'gtab' }))); },
    render() {
      const S = Q.spaceOf(); if (!S) return;
      $('#gbar').replaceChildren(h('span', { class: 'hd' }, 'GROUPS'), h('span', { class: 'dim m' }, 'Select fixtures first, then RECORD GROUP'),
        h('button', { class: 'on', onclick: () => ask('Record the selection as a group. Number or name:', v => `RECORD GROUP ${v}`) }, 'RECORD GROUP…'));
      $('#gtab').replaceChildren(h('tr', {}, ['#', 'NAME', 'MEMBERS', ''].map(x => h('th', {}, x))),
        ...Object.entries(Q.show.groups).map(([id, G]) => h('tr', {},
          h('td', {}, G.number ?? ''), h('td', {}, U(G.name)), h('td', { class: 'dim' }, G.members.map(f => Q.show.fixtures[f]?.label || f).join(', ').slice(0, 160)),
          h('td', { class: 'acts' },
            h('button', { onclick: e => Q.line(`${e.shiftKey ? '+ ' : ''}${groupRef(id)}`) }, 'SELECT'),
            h('button', { onclick: () => Q.line(`UPDATE ${groupRef(id)}`) }, 'UPDATE'),
            h('button', { onclick: () => ask('Label:', v => `LABEL ${groupRef(id)} ${v}`) }, 'LABEL…'),
            h('button', { class: 'danger', onclick: async () => { if (await Q.confirm(`DELETE GROUP ${U(G.name)}?`, 'DELETE', true)) Q.line(`DELETE ${groupRef(id)}`); } }, 'DELETE')))));
    },
  });

  // ---------- PALETTES ----------
  Q.addPage('palettes', {
    mount(root) { root.append(h('div', { class: 'pad' }, h('div', { class: 'row', id: 'pbar' }), h('table', { class: 't', id: 'ptab' }))); },
    render() {
      $('#pbar').replaceChildren(h('span', { class: 'hd' }, 'PALETTES'), h('span', { class: 'dim m' }, 'Set the programmer, then record: CP colour, IP intensity, PR everything'),
        ...[['CP', 'colour'], ['IP', 'intensity'], ['PR', 'all']].map(([k, w]) => h('button', { onclick: () => ask(`Record a ${w} palette (${k}). Number:`, v => `RECORD ${k} ${v}`) }, `RECORD ${k}…`)),
        h('button', { onclick: () => ask('Record a named palette. Name:', v => `RECORD PALETTE ${v}`) }, 'RECORD NAMED…'));
      const home = new Set([...Q.show.spaces.map(S => S.homePalette)].filter(Boolean));
      $('#ptab').replaceChildren(h('tr', {}, ['REF', 'NAME', 'KIND', ''].map(x => h('th', {}, x))),
        ...Object.entries(Q.show.presets).map(([id, P]) => h('tr', {},
          h('td', {}, palRef(id)), h('td', {}, U(P.name), home.has(id) ? h('span', { class: 'tag', style: { marginLeft: '6px' } }, 'HOME') : null), h('td', { class: 'dim' }, P.palette || '—'),
          h('td', { class: 'acts' },
            h('button', { title: 'Apply to the selection', onclick: () => Q.line(palRef(id)) }, 'APPLY'),
            h('button', { onclick: () => Q.line(`UPDATE ${palRef(id)}`) }, 'UPDATE'),
            h('button', { onclick: () => ask('Label:', v => `LABEL ${palRef(id)} ${v}`) }, 'LABEL…'),
            h('button', { class: 'danger', disabled: home.has(id), onclick: async () => { if (await Q.confirm(`DELETE ${palRef(id)}?`, 'DELETE', true)) Q.line(`DELETE ${palRef(id)}`); } }, 'DELETE')))));
    },
  });
})();
