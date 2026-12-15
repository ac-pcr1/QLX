// Edit channel tiles. An adapter supplies values and edit permissions; this component never calls the server.
(() => {
  const Q = window.QLX, { h } = Q;
  const paramLabel = p => ({ intensity: 'INTENSITY', sat: 'SAT', cct: 'CCT' }[p] || p.toUpperCase());
  const unit = p => ({ cct: ' K', hue: '°', x: '', y: '' }[p] ?? '%');
  // Mid-fade values are fractions: two decimals at most, but CIE x/y need four to mean anything.
  const decimals = p => (p === 'x' || p === 'y' ? 4 : 2);
  const valueText = (param, value) => value == null ? '—' : `${Number(value.toFixed(decimals(param)))}${unit(param)}`;
  const fieldText = f => `${paramLabel(f.param)} ${valueText(f.param, f.value)}`;
  const TILE_MAX_PX = 120;   // about as wide as a tile is tall: room for "CCT 5150 K  +2"
  const TILE_GAP_PX = 6;     // .chgrid gap
  // What else a channel answers to: its groups, type and profile, tags, talent positions ("chair 1 key") and patch.
  // Built once per show; a channel search reads it as one lower-case string.
  let indexShow = null, searchIndex = new Map();
  const groupMembers = (show, ref, seen = new Set()) => {
    if (seen.has(ref)) return [];
    seen.add(ref);
    const G = show.groups[ref];
    if (!G) return show.fixtures[ref] ? [ref] : [];
    return (G.members || []).flatMap(m => groupMembers(show, m, seen));
  };
  const indexFor = id => {
    const show = Q.show;
    if (!show) return { text: '', patch: '' };
    if (indexShow !== show) {
      indexShow = show; searchIndex = new Map();
      const extra = new Map();
      const add = (fixtureId, words) => { if (!extra.has(fixtureId)) extra.set(fixtureId, []); extra.get(fixtureId).push(words); };
      const groupIds = new Map(Object.keys(show.groups).map(g => [g, [...new Set(groupMembers(show, g))]]));
      for (const [g, members] of groupIds) for (const f of members) add(f, show.groups[g].name || g);
      for (const S of show.spaces) for (const P of Object.values(S.talentPositions || {})) {
        for (const role of ['key', 'fill', 'back', 'side']) for (const f of groupIds.get(P[role]) || []) add(f, `${P.name} ${role}`);
      }
      for (const [fixtureId, F] of Object.entries(show.fixtures)) {
        const words = [F.type, F.profile, ...(F.tags || []), ...(extra.get(fixtureId) || [])].filter(Boolean);
        searchIndex.set(fixtureId, { text: words.join(' · ').toLowerCase(), patch: F.universe != null && F.address != null ? `${F.universe}/${F.address}` : '' });
      }
    }
    return searchIndex.get(id) || { text: '', patch: '' };
  };
  const matches = (tile, query) => {
    if (!query) return true;
    const range = query.match(/^(\d+)\s*(?:-|thru)\s*(\d+)$/);
    if (range) return Number(tile.number) >= Math.min(+range[1], +range[2]) && Number(tile.number) <= Math.max(+range[1], +range[2]);
    if (String(tile.number).toLowerCase().startsWith(query) || tile.id.toLowerCase().startsWith(query) || tile.label.toLowerCase().includes(query)) return true;
    if (/^\d+$/.test(query)) return false;
    const index = indexFor(tile.id);
    return /^\d+\/\d+$/.test(query) ? index.patch === query : index.text.includes(query);
  };
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  // A level's unit (%, °, K) is set apart so it can sit back from the number.
  const levelText = (node, value) => {
    if (node.dataset.shown === value && node.textContent === value) return;
    node.dataset.shown = value;
    const [, amount, unitText] = value.match(/^(.*?)(%|°| K)?$/);
    node.replaceChildren(amount, ...(unitText ? [h('span', { class: 'ch-unit' }, unitText)] : []));
  };

  // menu: optional id => [{ label, run }] for a tile's right-click / long press (context-menu.js).
  Q.channelGrid = ({ title, note, menu = null }) => {
    let model, page = 0, pageSize = 32, columns = 8, cursor, edit, inspection, previousQuery = '';
    const tiles = new Map();
    const search = h('input', { type: 'search', class: 'm', placeholder: 'Channel, name, group, type…', title: 'Channel number or range (1-20), name, group, fixture type, tag, talent position (chair 1 key) or patch (2/41)', 'aria-label': `Find ${title.toLowerCase()}`, oninput: () => draw() });
    const count = h('span', { class: 'm dim' });
    const status = h('p', { class: 'ch-status m dim', role: 'status' }, note);
    const list = h('div', { class: 'chgrid', role: 'group', 'aria-label': title });
    const detailTitle = h('strong', { class: 'm' });
    const detailFields = h('p', { class: 'm dim', tabindex: '0' });
    const detail = h('div', { class: 'ch-detail', role: 'region', 'aria-label': `${title} source details` }, detailTitle, detailFields);
    const shift = delta => { if (page + delta >= 0 && page + delta <= lastPage()) { page += delta; draw(); } };
    const prev = h('button', { type: 'button', 'aria-label': 'Previous channel page', onclick: () => shift(-1) }, '‹');
    const next = h('button', { type: 'button', 'aria-label': 'Next channel page', onclick: () => shift(1) }, '›');
    const pageText = h('span', { class: 'm', 'aria-live': 'polite' });
    const root = h('section', { class: 'channel-grid', 'aria-label': title },
      h('div', { class: 'ch-toolbar' }, h('h3', { class: 'm' }, title), search, count,
        h('div', { class: 'ch-pagination' }, prev, pageText, next)), list, detail, status);
    const lastPage = () => Math.max(0, Math.ceil((cursor?.length || 0) / pageSize) - 1);
    const resize = () => {
      if (!root.isConnected) { observer.disconnect(); return; }
      const width = root.clientWidth;
      const fitted = width >= 800 ? 8 : width >= 570 ? 6 : width >= 310 ? 4 : width >= 220 ? 3 : 2;
      // A wide panel gets more columns, not wider tiles: a tile never grows past TILE_MAX_PX.
      const cols = Math.max(fitted, Math.ceil((width + TILE_GAP_PX) / (TILE_MAX_PX + TILE_GAP_PX)));
      const size = cols * (innerHeight >= 780 && width >= 570 ? 4 : innerHeight >= 650 && width >= 450 ? 3 : 2);
      if (cols === columns && size === pageSize) return;
      page = Math.floor(page * pageSize / size);
      columns = cols; pageSize = size;
      list.style.setProperty('--ch-columns', cols);
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(root);

    const select = (e, id) => {
      inspection = id;
      model.onSelect?.(e, id, cursor.map(tile => tile.id));
      draw();
    };
    function finish(restoreFocus = false) {
      if (!edit) return;
      const { cell, control, input } = edit;
      input.replaceWith(control);
      edit = null;
      if (restoreFocus && cell.isConnected) control.focus({ preventScroll: true });
    }
    function begin(cell, control, tile, field) {
      if (edit?.busy) return;
      finish();
      inspection = tile.id;
      text(status, model.editHint);
      const input = h('input', { type: 'text', inputmode: 'decimal', enterkeyhint: 'done', autocomplete: 'off', value: field.value ?? '',
        'aria-label': `Channel ${tile.number} ${paramLabel(field.param).toLowerCase()}${unit(field.param) ? ` (${unit(field.param).trim()})` : ''}` });
      input.addEventListener('keydown', async e => {
        if (!['Enter', 'Escape'].includes(e.key)) return;
        e.preventDefault(); e.stopPropagation();
        if (edit?.busy) return;
        if (e.key === 'Escape') { finish(true); text(status, 'Input canceled'); return; }
        const [min, max] = field.range, raw = input.value.trim(), value = Number(raw);
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) || !Number.isFinite(value) || value < min || value > max) {
          input.setAttribute('aria-invalid', 'true');
          text(status, `${paramLabel(field.param)} must be ${min}–${max}${unit(field.param)}`);
          return;
        }
        const current = edit;
        current.busy = true; input.readOnly = true;
        let result;
        try { result = await model.onEdit(tile.id, field.param, value); }
        catch { result = { ok: false, message: 'Not acknowledged · check connection' }; }
        if (!root.isConnected) return;
        text(status, result.message || (result.ok ? note : 'Not applied'));
        if (edit !== current) return;
        if (result.ok) { finish(true); draw(); }
        else { current.busy = false; input.readOnly = false; input.focus(); }
      });
      input.addEventListener('input', () => input.removeAttribute('aria-invalid'));
      edit = { id: tile.id, param: field.param, cell, input, control };
      control.replaceWith(input);
      input.focus({ preventScroll: true });
      input.select();
      drawDetail();
    }
    function tileNode(id) {
      const number = h('span', { class: 'ch-number' });
      const state = h('span', { class: 'ch-state', 'aria-hidden': 'true' });
      // The whole tile selects (quick clicks, Ctrl / Shift multi-select); only the value text itself opens an edit,
      // so a fast click near a level or CCT still just selects. The pick button keeps selection on the keyboard.
      const pick = h('button', { class: 'ch-pick', type: 'button' }, number, state);
      const level = h('div', { class: 'ch-level' });
      const label = h('div', { class: 'ch-name' });
      const attr = h('div', { class: 'ch-attr' });
      const more = h('span', { class: 'ch-more', 'aria-hidden': 'true' });
      const node = h('article', { class: 'ch', 'data-id': id, onclick: e => { if (!e.target.closest('.ch-val, input')) select(e, id); },
        ...(menu ? Q.contextMenu(() => menu(id)) : {}) },
        pick, level, label, h('div', { class: 'ch-attributes' }, attr, more));
      return { node, pick, number, state, level, label, attr, more };
    }
    function fieldNode(cell, tile, field, attribute = false) {
      if (edit?.cell === cell) {
        if (edit.param === field?.param && field.range) return;
        finish();
      }
      const writable = !!field?.range && !!model.onEdit;
      const key = `${field?.param}|${writable}`;
      if (cell.dataset.field !== key) {
        cell.dataset.field = key;
        cell.replaceChildren(writable
          ? h('button', { type: 'button', class: 'ch-val', onclick: e => {
            const current = tiles.get(tile.id)?.tile;
            const f = current?.fields.find(f => f.param === field.param);
            if (f?.range) begin(cell, e.currentTarget, current, f);
          } })
          : h('span'));
      }
      const control = cell.firstChild;
      const display = field ? (attribute ? fieldText(field) : valueText(field.param, field.value)) : attribute ? '' : '—';
      attribute ? text(control, display) : levelText(control, display);
      control.title = field?.ref ? `${fieldText(field)} · ${field.ref}` : display;
      if (writable) control.setAttribute('aria-label', `Edit channel ${tile.number} ${fieldText(field)}`);
    }
    function paint(view, tile) {
      view.tile = tile;
      const attrs = tile.fields.filter(f => f.param !== 'intensity');
      const picked = model.localSelection === false ? !!tile.selected : tile.id === inspection;
      view.node.classList.toggle('sel', picked);
      view.node.classList.toggle('dirty', !!tile.dirty);
      view.pick.setAttribute('aria-pressed', String(picked));
      view.pick.setAttribute('aria-label', `Channel ${tile.number}, ${tile.label}${tile.mark ? `, ${tile.mark}` : ''}${attrs.length > 1 ? `, ${attrs.length - 1} more attributes` : ''}`);
      text(view.number, String(tile.number)); text(view.state, tile.mark || '');
      text(view.label, tile.label); view.label.title = tile.label;
      fieldNode(view.level, tile, tile.fields.find(f => f.param === 'intensity'));
      fieldNode(view.attr, tile, attrs.find(f => f.param === edit?.param && edit?.cell === view.attr) || attrs[0], true);
      text(view.more, attrs.length > 1 ? `+${attrs.length - 1}` : '');
    }
    function drawDetail() {
      const tile = model.tiles.find(t => t.id === inspection) || cursor[page * pageSize];
      const selected = model.localSelection === false ? model.tiles.filter(t => t.selected) : [];
      if (selected.length > 1) { drawSelectionDetail(selected); model.onInspect?.(tile?.id); return; }
      text(detailTitle, tile ? `CH ${tile.number} · ${tile.label}` : 'CHANNEL SOURCE');
      detailTitle.title = detailTitle.textContent;
      const fields = tile?.fields.filter(f => f.value != null || f.ref);
      const description = fields?.map(f => `${fieldText(f)}${f.ref ? ` (${f.ref})` : ''}`).join(' · ');
      text(detailFields, [tile?.source, description].filter(Boolean).join(' · ') || 'No value in this source');
      model.onInspect?.(tile?.id);
    }
    // Several channels, Eos style: a parameter they all share at one value shows it; values that differ show as
    // "CCT *". Channel numbers run together as CH 1 THRU 5 + 9 (two in a row stay 5 + 6).
    function drawSelectionDetail(selected) {
      const numbers = selected.map(t => String(t.number));
      const parts = [];
      for (let k = 0; k < numbers.length; k++) {
        let j = k;
        while (/^\d+$/.test(numbers[k]) && j + 1 < numbers.length && /^\d+$/.test(numbers[j + 1]) && +numbers[j + 1] === +numbers[j] + 1) j++;
        if (j > k + 1) { parts.push(`${numbers[k]} THRU ${numbers[j]}`); k = j; } else parts.push(numbers[k]);
      }
      text(detailTitle, `CH ${parts.join(' + ')} · ${selected.length} SELECTED`);
      detailTitle.title = detailTitle.textContent;
      const params = [...new Set(selected.flatMap(t => t.fields.filter(f => f.value != null || f.ref).map(f => f.param)))];
      const description = params.map(param => {
        // Only channels that carry the parameter count: a CCT fixture beside a dimmer still shows its CCT.
        const fields = selected.map(t => t.fields.find(f => f.param === param)).filter(f => f && (f.value != null || f.ref));
        const first = fields[0];
        const agree = fields.every(f => f.value === first.value && f.ref === first.ref);
        return agree ? `${fieldText(first)}${first.ref ? ` (${first.ref})` : ''}` : `${paramLabel(param)} *`;
      }).join(' · ');
      const sources = new Set(selected.map(t => t.source).filter(Boolean));
      text(detailFields, [sources.size === 1 ? [...sources][0] : sources.size ? 'Mixed sources' : '', description].filter(Boolean).join(' · ') || 'No value in this source');
    }
    function draw() {
      if (!model) return;
      const query = search.value.trim().toLowerCase();
      if (query !== previousQuery) { page = 0; previousQuery = query; }
      cursor = model.tiles.filter(tile => matches(tile, query));
      page = Math.min(page, lastPage());
      const shown = cursor.slice(page * pageSize, (page + 1) * pageSize);
      const visible = new Set(shown.map(t => t.id));
      if (edit && !visible.has(edit.id)) finish();
      for (const [id, view] of tiles) if (!visible.has(id)) { view.node.remove(); tiles.delete(id); }
      if (!shown.length) {
        if (!list.firstChild) list.append(h('p', { class: 'ch-empty m dim' }, 'No matching channels'));
      } else {
        list.querySelector('.ch-empty')?.remove();
        shown.forEach((tile, index) => {
          if (!tiles.has(tile.id)) tiles.set(tile.id, tileNode(tile.id));
          const view = tiles.get(tile.id);
          if (list.children[index] !== view.node) list.insertBefore(view.node, list.children[index] ?? null);
          paint(view, tile);
        });
      }
      text(count, `${cursor.length} / ${model.total ?? model.tiles.length}`);
      text(pageText, `${page + 1} / ${lastPage() + 1}`);
      prev.setAttribute('aria-disabled', String(page === 0)); next.setAttribute('aria-disabled', String(page === lastPage()));
      drawDetail();
    }
    return {
      root,
      get inspected() { return inspection; },
      set(nextModel) {
        if (model?.key !== nextModel.key) { finish(); inspection = undefined; page = 0; text(status, note); }
        model = nextModel;
        draw();
      },
    };
  };
  Q.channelValue = valueText;
})();
