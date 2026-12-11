// QLX web UI: Stream Decks. RUN > DECK is the live deck (what Companion's keys do, lit by what is live, tappable);
// SETUP > DECKS lays decks out (model, pages, what each key does, label and colour, dials) and writes the Companion
// build sheet. Both draw the deck the same way, from src/look/deck.js (the same module the server presses keys with).
(() => {
  const Q = window.QLX, { h, $ } = Q;
  const U = s => String(s ?? '').toUpperCase();
  let L = null; // src/look/deck.js, loaded once
  const lib = async () => (L ||= await import('/qlx-src/deck.js'));
  // deck.js wants spaces keyed by id; the panel's show summary lists them.
  const showFor = () => ({ ...Q.show, spaces: Object.fromEntries((Q.show.spaces || []).map(S => [S.id, S])) });

  // The deck as a rack unit: dials at the ends (Studio: one each side; Plus: four under the keys), keys in the model's grid.
  function rack(model, keys, { live = () => false, sel = null, onKey, dials = [] } = {}) {
    const M = L.MODELS[model], show = showFor();
    const grid = h('div', { class: 'dkeys', style: { gridTemplateColumns: `repeat(${M.cols},minmax(0,1fr))` } },
      Array.from({ length: M.cols * M.rows }, (_, i) => {
        const key = keys?.[i];
        const cls = 'dkey' + (key ? ` k-${key.do}` : ' empty') + (key && live(key) ? ' live' : '') + (sel === i ? ' sel' : '');
        return h('button', { class: cls, title: key ? `${L.ACTIONS[key.do]}: ${L.keyLabel(show, key)}` : `Key ${i + 1}: empty`, style: key?.color ? { '--kc': key.color } : {},
          onclick: () => onKey?.(i, key) }, key ? [h('b', {}, U(L.keyLabel(show, key))), h('small', {}, L.keySub(show, key))] : h('small', {}, String(i + 1)));
      }));
    const dial = d => h('div', { class: 'ddial' }, h('div', { class: 'knob' }, d.label || ''), h('div', { class: 'ptr' }, d.text || ''), d.buttons || null);
    if (M.dials === 2) return h('div', { class: 'drack studio' }, dial(dials[0] || {}), grid, dial(dials[1] || {}));
    return h('div', { class: 'drack', style: { maxWidth: `${Math.max(420, M.cols * 110)}px` } }, grid, M.dials ? h('div', { class: 'ddials' }, Array.from({ length: M.dials }, (_, i) => dial(dials[i] || {}))) : null);
  }

  // ---------- RUN > DECK ----------
  let runDeck = Q.store.get('qlx.deck') || null, runPage = 0, dialText = {};
  Q.runDeckId = () => runDeck;
  Q.setRunDeck = (id, { go = true } = {}) => {
    if (!id) return;
    if (runDeck !== id) { runDeck = id; runPage = 0; Q.store.set('qlx.deck', id); }
    if (go) {
      if (Q.mode !== 'run') Q.setMode('run').then(ok => { if (ok) Q.go('deck'); });
      else Q.go('deck');
    }
    Q.render(true);
  };
  const press = async (id, page, key, pages) => {
    const r = await Q.call('GET', `/api/deck/press?deck=${encodeURIComponent(id)}&page=${page}&key=${key}&by=panel&space=${encodeURIComponent(Q.space)}`);
    if (r.page != null) {
      if (runDeck === id && runPage !== r.page) {
        runPage = r.page; Q.feedback(`DECK PAGE · ${pages[runPage]?.name || runPage + 1}`); Q.render();
      }
      return;
    }
    if (r.echo) Q.showResult(r.echo, { ...r, ask: undefined });
    else Q.actionResult(`DECK KEY ${key + 1}`, r);
    if (r.ok === false && !r.echo) Q.toast(r.message || 'REFUSED', true);
  };
  const turn = async (id, i, q) => {
    const r = await Q.call('GET', `/api/deck/dial?deck=${encodeURIComponent(id)}&dial=${i}&space=${encodeURIComponent(Q.space)}${q}`);
    const dial = `${id}:${i}`;
    if (r.echo) Q.showResult(r.echo, r);
    else if (!r.ok) { Q.actionResult(`DECK DIAL ${i + 1}`, r); Q.toast(r.message, true); }
    else if (dialText[dial] !== r.text) Q.feedback(`DECK DIAL ${i + 1} · NEXT ${Q.name('look', r.look)}`);
    dialText[dial] = r.text || ''; Q.render();
  };
  Q.addPage('deck', {
    async mount(root) { await lib(); root.append(h('div', { class: 'pad' }, h('div', { class: 'toolbar', id: 'dtool' }), h('div', { id: 'dbody' }))); },
    async render() {
      if (!L) return;
      const doc = await Q.loadDoc(), decks = Object.entries(doc.decks || {});
      if (!decks.length) { $('#dtool').replaceChildren(h('span', { class: 'ttl' }, 'STREAM DECK')); $('#dbody').replaceChildren(h('p', { class: 'dim m' }, 'NO DECKS (SETUP > DECKS)')); return; }
      if (!doc.decks[runDeck]) runDeck = decks[0][0];
      const d = doc.decks[runDeck], M = L.MODELS[d.model], pages = d.pages || [];
      if (runPage >= pages.length) runPage = 0;
      const pg = pages[runPage] || { keys: {} }, show = showFor(), status = Q.state?.spaces || {};
      // replaceChildren prints null as text: the hidden page tabs are filtered out.
      $('#dtool').replaceChildren(...[h('span', { class: 'ttl' }, 'STREAM DECK'),
        decks.length > 1 ? h('div', { class: 'seg' }, decks.map(([id, x]) => h('button', { class: id === runDeck ? 'sel' : '', onclick: () => {
          if (runDeck === id && runPage === 0) return;
          runDeck = id; runPage = 0; Q.store.set('qlx.deck', id); Q.feedback(`DECK VIEW · ${x.name || id}`); Q.render();
        } }, U(x.name || id)))) : h('span', { class: 'count' }, U(d.name || runDeck)),
        h('span', { class: 'count' }, `${M.name.toUpperCase()}`), h('span', { class: 'tbsp' }),
        pages.length > 1 ? h('div', { class: 'seg' }, pages.map((p, n) => h('button', { class: n === runPage ? 'sel' : '', onclick: () => {
          if (runPage === n) return;
          runPage = n; Q.feedback(`DECK PAGE · ${p.name || n + 1}`); Q.render();
        } }, U(p.name || `PAGE ${n + 1}`)))) : null].filter(Boolean));
      const dials = (d.dials || []).map((sp, i) => ({ label: U(doc.spaces?.[sp]?.name || sp || ''), text: dialText[`${runDeck}:${i}`] || '',
        buttons: sp ? h('div', { class: 'turn' }, h('button', { onclick: () => turn(runDeck, i, '&step=-1') }, '◀'), h('button', { onclick: () => turn(runDeck, i, '&push=1') }, 'PUSH'), h('button', { onclick: () => turn(runDeck, i, '&step=1') }, '▶')) : null }));
      $('#dbody').replaceChildren(rack(d.model, pg.keys, { live: k => L.keyLive(show, status, k), onKey: (i, k) => k && press(runDeck, runPage, i, pages), dials }));
    },
  });

  // ---------- SETUP > DECKS ----------
  let sDeck = null, sPage = 0, sKey = null;
  const drafts = {}; // deck id -> the deck being edited, until SAVE
  const save = async (key, value, what) => { const r = await Q.send({ op: 'config', section: 'decks', key, value }); if (r.ok) Q.toast(r.message || `SAVED ${what}`); return r; };
  const redraw = () => { if (Q.page === 'decks') Q.render(true); };
  Q.addPage('decks', {
    async mount(root) {
      await lib();
      const doc = await Q.loadDoc(), decks = doc.decks || {};
      if (!decks[sDeck]) { sDeck = Object.keys(decks)[0] || null; sPage = 0; sKey = null; }
      const show = showFor(), spaces = Object.entries(doc.spaces || {}).filter(([id]) => !id.startsWith('_'));
      const newDeck = async () => {
        const name = await Q.prompt('Deck name:', '');
        if (!name) return;
        const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'deck';
        if (decks[id]) return Q.toast(`DECK ${U(id)} EXISTS`, true);
        const sp = Q.space && doc.spaces[Q.space] ? Q.space : spaces[0]?.[0];
        const r = await save(id, { name, model: 'studio', pages: L.autoFill(show, sp, 'studio'), dials: [sp, null] }, `DECK ${U(id)}`);
        if (r.ok) { sDeck = id; sPage = 0; sKey = null; Q.doc = null; redraw(); }
      };
      const list = h('table', { class: 't' }, h('tr', {}, ['DECK', 'MODEL', 'PAGES'].map(x => h('th', {}, x))),
        Object.entries(decks).map(([id, d]) => h('tr', { class: 'rowtap' + (id === sDeck ? ' sel' : ''), onclick: () => {
          if (id === sDeck) { if (sPage !== 0 || sKey != null) { sPage = 0; sKey = null; redraw(); } return; }
          Q.leaving(() => { Q.feedback(`DECK EDITOR · ${d.name || id}`); sDeck = id; sPage = 0; sKey = null; redraw(); });
        } },
          h('td', { class: 'rowname' }, U(d.name || id)), h('td', { class: 'dim' }, U(L.MODELS[d.model]?.name || d.model)), h('td', { class: 'dim' }, String((d.pages || []).length)))),
        Object.keys(decks).length ? null : h('tr', {}, h('td', { colspan: 3, class: 'dim m' }, 'NO DECKS YET')));
      let editor = h('div', { class: 'panel' }, h('div', { class: 'dim m' }, 'NO DECK SELECTED'));
      if (sDeck) {
        const d = (drafts[sDeck] ||= structuredClone(decks[sDeck]));
        d.pages ||= [{ name: 'PAGE 1', keys: {} }];
        if (sPage >= d.pages.length) sPage = 0;
        const M = L.MODELS[d.model], pg = d.pages[sPage];
        const dirty = JSON.stringify(d) !== JSON.stringify(decks[sDeck]);
        // the key inspector
        const key = sKey != null ? pg.keys[sKey] : null;
        const draftChange = label => { Q.feedback(`DECK DRAFT · ${label}`); redraw(); };
        const setKey = v => {
          if (v) pg.keys[sKey] = v; else delete pg.keys[sKey];
          draftChange(`KEY ${sKey + 1} · ${v ? L.ACTIONS[v.do] : 'CLEARED'}`);
        };
        const objs = (sect, sp) => Object.entries(doc[sect] || {}).filter(([, o]) => !sp || o.space === sp);
        let inspector = h('div', { class: 'dim m' }, 'SELECT A KEY');
        if (sKey != null) {
          const act = h('select', { onchange: e => { const v = e.target.value; setKey(v ? { do: v, ...(key?.label ? { label: key.label } : {}), ...(key?.color ? { color: key.color } : {}),
            ...(['look', 'overlay', 'fx'].includes(v) ? { id: objs({ look: 'looks', overlay: 'overlays', fx: 'fx' }[v])[0]?.[0] } : v === 'page' ? { page: 0 } : v === 'line' ? { line: '' } : { space: keySpaceOr(key) }) } : null); } },
            h('option', { value: '' }, 'EMPTY'), Object.entries(L.ACTIONS).map(([v, l]) => h('option', { value: v, selected: key?.do === v }, l)));
          const keySpaceOr = k => (k && L.keySpace(show, k)) || Q.space || spaces[0]?.[0];
          const what = !key ? null
            : ['look', 'overlay', 'fx'].includes(key.do) ? h('select', { onchange: e => {
              key.id = e.target.value; draftChange(`KEY ${sKey + 1} · ${key.do} ${Q.name(key.do, key.id)}`);
            } },
              spaces.map(([sid, S]) => { const os = objs({ look: 'looks', overlay: 'overlays', fx: 'fx' }[key.do], sid); return os.length ? h('optgroup', { label: U(S.name || sid) }, os.map(([id, o]) => h('option', { value: id, selected: key.id === id }, U(o.name || id)))) : null; }))
            : key.do === 'page' ? h('select', { onchange: e => {
              key.page = Number(e.target.value); draftChange(`KEY ${sKey + 1} · PAGE ${key.page + 1}`);
            } }, d.pages.map((p, n) => h('option', { value: n, selected: key.page === n }, U(p.name || `PAGE ${n + 1}`))))
            : key.do === 'line' ? h('input', { class: 'm', value: key.line || '', placeholder: 'GROUP 1 AT 50 · TAKE LOOK DAY', onchange: e => { key.line = e.target.value; redraw(); } })
            : h('select', { onchange: e => {
              key.space = e.target.value; draftChange(`KEY ${sKey + 1} · SPACE ${doc.spaces[key.space]?.name || key.space}`);
            } }, spaces.map(([sid, S]) => h('option', { value: sid, selected: key.space === sid }, U(S.name || sid))));
          inspector = h('div', { class: 'form' },
            h('div', { class: 'full hd' }, `PAGE ${sPage + 1} · KEY ${sKey + 1} (ROW ${Math.floor(sKey / M.cols) + 1}, COLUMN ${(sKey % M.cols) + 1})`),
            h('label', {}, 'DOES'), act,
            key ? h('label', {}, 'WHAT') : null, what,
            key ? h('label', {}, 'LABEL') : null, key ? h('input', { class: 'm', value: key.label || '', placeholder: U(L.keyLabel(show, { ...key, label: '' })), onchange: e => { if (e.target.value.trim()) key.label = e.target.value; else delete key.label; redraw(); } }) : null,
            key ? h('label', {}, 'COLOUR') : null,
            key ? h('span', { class: 'row' }, h('input', { type: 'color', value: key.color || '#2a323b', onchange: e => {
              key.color = e.target.value; draftChange(`KEY ${sKey + 1} · COLOUR ${key.color}`);
            } }),
              h('button', { class: 'mini', onclick: () => {
                if (!key.color) return;
                delete key.color; draftChange(`KEY ${sKey + 1} · DEFAULT COLOUR`);
              } }, 'DEFAULT')) : null);
        }
        const autoSp = h('select', {}, spaces.map(([sid, S]) => h('option', { value: sid }, U(S.name || sid))));
        const model = h('select', { onchange: async e => {
          const m = e.target.value, n = M.cols * M.rows, n2 = L.keyCount(m);
          if (n2 < n && d.pages.some(p => Object.keys(p.keys).some(k => Number(k) >= n2)) && !await Q.confirm(`A ${L.MODELS[m].name} has ${n2} keys: keys past ${n2} are dropped.`, 'CHANGE', true)) { e.target.value = d.model; return; }
          d.model = m; for (const p of d.pages) for (const k of Object.keys(p.keys)) if (Number(k) >= n2) delete p.keys[k];
          d.dials = Array.from({ length: L.MODELS[m].dials }, (_, i) => d.dials?.[i] || null); sKey = null; draftChange(`MODEL · ${L.MODELS[m].name}`);
        } }, Object.entries(L.MODELS).map(([id, m]) => h('option', { value: id, selected: d.model === id }, `${U(m.name)} · ${m.rows} × ${m.cols}${m.dials ? ` + ${m.dials} DIALS` : ''}`)));
        const dialSel = M.dials ? Array.from({ length: M.dials }, (_, i) => h('select', { onchange: e => {
          d.dials ||= []; d.dials[i] = e.target.value || null; draftChange(`DIAL ${i + 1} · ${doc.spaces?.[d.dials[i]]?.name || 'NOT USED'}`);
        } },
          h('option', { value: '' }, 'NOT USED'), spaces.map(([sid, S]) => h('option', { value: sid, selected: d.dials?.[i] === sid }, `${U(S.name || sid)} LOOKS`)))) : [];
        const did = sDeck;
        const bar = h('div', { class: 'row actbar' },
          h('button', { class: 'on', disabled: !dirty, onclick: () => guard.save() }, 'SAVE'),
          h('button', { disabled: !dirty, onclick: () => { delete drafts[did]; sKey = null; Q.feedback('DECK DRAFT · CHANGES DISCARDED'); redraw(); } }, 'UNDO CHANGES'),
          h('span', { class: 'dim m' }, 'COMPANION MAP AND RUN > DECK USE THE SAVED LAYOUT'));
        editor = h('div', { class: 'panel dedit' },
          h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, `DECK · ${U(d.name || sDeck)}`), h('span', { class: 'count' + (dirty ? ' warn' : '') }, dirty ? 'UNSAVED CHANGES' : 'ALL CHANGES SAVED'), h('span', { class: 'tbsp' }),
            h('a', { class: 'btn', href: `/api/deck/companion?deck=${encodeURIComponent(sDeck)}`, title: 'Per key: the GET Companion sends and the variable that lights it (as saved)' }, 'COMPANION MAP'),
            Q.more(d.name || sDeck, [{ label: 'DELETE DECK…', danger: true, run: async () => {
              if (!await Q.confirm(`Delete deck ${U(d.name || sDeck)}? Companion keys pointing at it stop working.`, 'DELETE', true)) return;
              const r = await save(sDeck, null, `DECK ${U(sDeck)}`); if (r.ok) { delete drafts[sDeck]; sDeck = null; Q.doc = null; redraw(); }
            } }])),
          h('div', { class: 'row dmeta' }, h('span', { class: 'k' }, 'NAME'), h('input', { class: 'm', value: d.name || '', onchange: e => { d.name = e.target.value; redraw(); } }), h('span', { class: 'k' }, 'MODEL'), model),
          h('div', { class: 'row dpages' }, h('span', { class: 'k' }, 'PAGES'),
            h('div', { class: 'seg' }, d.pages.map((p, n) => h('button', { class: n === sPage ? 'sel' : '', onclick: () => {
              if (sPage !== n || sKey != null) Q.feedback(`DECK EDITOR PAGE · ${p.name || n + 1}`);
              sPage = n; sKey = null; redraw();
            } }, U(p.name || `PAGE ${n + 1}`)))),
            h('button', { class: 'mini', onclick: () => {
              d.pages.push({ name: `PAGE ${d.pages.length + 1}`, keys: {} }); sPage = d.pages.length - 1; sKey = null;
              draftChange(`PAGE ${sPage + 1} ADDED`);
            } }, '+ PAGE'),
            h('button', { class: 'mini', onclick: async () => {
              const v = await Q.prompt('Page name:', pg.name || ''); if (v && v !== pg.name) { pg.name = v; draftChange(`PAGE ${sPage + 1} RENAMED`); }
            } }, 'RENAME'),
            d.pages.length > 1 ? h('button', { class: 'mini danger', onclick: async () => {
              if (!await Q.confirm(`Delete page ${U(pg.name || sPage + 1)}?`, 'DELETE', true)) return;
              const removed = sPage;
              d.pages.splice(removed, 1);
              for (const p of d.pages) for (const k of Object.values(p.keys)) if (k.do === 'page') k.page = Math.min(k.page, d.pages.length - 1);
              sPage = 0; sKey = null; draftChange(`PAGE ${removed + 1} DELETED`);
            } }, 'DELETE PAGE') : null),
          h('div', { class: 'drackwrap' }, rack(d.model, pg.keys, { sel: sKey, onKey: i => {
            if (sKey !== i) Q.feedback(`DECK EDITOR · KEY ${i + 1}`);
            sKey = i; redraw();
          }, dials: (d.dials || []).map(sp => ({ label: U(doc.spaces?.[sp]?.name || ''), text: sp ? 'TURN · PUSH' : '' })) })),
          h('div', { class: 'dlower' },
            h('div', { class: 'panel dinsp' }, inspector, sKey != null && key ? h('div', { class: 'row', style: { marginTop: '8px' } }, h('button', { class: 'mini danger', onclick: () => setKey(null) }, 'CLEAR KEY')) : null),
            h('div', { class: 'panel' },
              h('div', { class: 'hd' }, 'AUTO FILL'), h('p', { class: 'dim m' }, "A SPACE'S LOOKS, OVERLAYS AND FX, WITH ALL OFF, ON AIR AND BLACKOUT; REPLACES THIS DECK'S PAGES."),
              h('div', { class: 'row' }, autoSp, h('button', { class: 'mini', onclick: async () => {
                if (!await Q.confirm(`Auto fill ${U(d.name || sDeck)} from ${U(doc.spaces?.[autoSp.value]?.name || autoSp.value)}? Replaces its pages (not saved until SAVE).`, 'AUTO FILL')) return;
                d.pages = L.autoFill(show, autoSp.value, d.model); sPage = 0; sKey = null; draftChange('AUTO FILL');
              } }, 'AUTO FILL')),
              M.dials ? h('div', {}, h('div', { class: 'hd', style: { marginTop: '10px' } }, 'DIALS: TURN = SELECT LOOK, PUSH = TAKE'), ...dialSel.map((s, i) => h('div', { class: 'row' }, h('span', { class: 'k' }, `DIAL ${i + 1}`), s))) : null)),
          bar);
        const guard = Q.watchForm({ id: 'deck', label: `DECK ${U(d.name || did)}`, scope: editor, bar,
          dirty: () => !!drafts[did] && JSON.stringify(drafts[did]) !== JSON.stringify(decks[did]),
          save: async () => { const r = await save(did, drafts[did], `DECK ${U(did)}`); if (r.ok) { delete drafts[did]; Q.doc = null; redraw(); } return r; },
          discard: () => { delete drafts[did]; } });
      }
      root.append(h('div', { class: 'pad' },
        h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, 'DECKS'), h('span', { class: 'count' }, `${Object.keys(decks).length} DECK${Object.keys(decks).length === 1 ? '' : 'S'}`), h('span', { class: 'tbsp' }),
          h('button', { class: 'act', title: 'Stream Deck layout: model, pages, key actions', onclick: () => Q.leaving(newDeck) }, 'NEW DECK…')),
        h('div', { class: 'deckpage' }, h('div', { class: 'panel' }, list), editor)));
    },
  });
})();
