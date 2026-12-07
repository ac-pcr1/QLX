// Panel v2: shared shell for every Studio design.
// The Studio control page is the main page (it goes into the control rooms), with a view switch:
// TILES (default), RUNDOWN, STREAM DECK, all over the same live state; each panel remembers its view.
// Operators see Studio, B Studios and Log. EDIT pages (Edit, Cues, Groups, Palettes, Subs, Playback) open after one
// confirm, no PIN. Patch, Tally, sACN and Config open only from /setup with the shared programmer PIN (the controller
// checks the key on every Setup and config call, not just the screens; AC 2026-12-06). A view file sets LX.designs.<id> = (root, lx) => {...}.
// Talks to the controller over HTTP + WebSocket, or to window.LX_BACKEND in the demo build.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (v === true) el.setAttribute(k, '');
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
    return el;
  };

  // ---------- backend ----------
  const backend = window.LX_BACKEND || (() => {
    const listeners = [];
    let ws;
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', client: 'panel-v2' }));
      ws.onmessage = e => { const m = JSON.parse(e.data); listeners.forEach(f => f(m)); };
      ws.onclose = () => { listeners.forEach(f => f({ type: 'disconnected' })); setTimeout(connect, 1500); };
    };
    connect();
    return {
      demo: false,
      async call(method, path, body) {
        const key = window.LX?.prog?.key;
        const r = await fetch(path, { method, headers: { 'content-type': 'application/json', ...(key ? { 'x-lx-programmer': key } : {}) }, body: body ? JSON.stringify(body) : undefined });
        const ct = r.headers.get('content-type') || '';
        const out = ct.includes('json') ? await r.json() : await r.text();
        if (r.status === 403 && out && out.programmer === false && window.LX?.prog?.ok) window.LX.lockProgrammer(out.message);
        return out;
      },
      onMessage(f) { listeners.push(f); },
    };
  })();
  const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
  const session = { get(k) { try { return sessionStorage.getItem(k); } catch { return null; } }, set(k, v) { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch {} } };
  // Programmer mode: entered only from /setup (or a page built for it) with the shared PIN; the session the
  // controller gives back lives for this browser tab only and ends after a while without Setup work, or on LOCK.
  const progEntry = document.body?.dataset.mode === 'programmer' || /\/setup\/?$/.test(location.pathname) || location.hash === '#setup';

  // ---------- state ----------
  const lx = {
    $, h, backend, store,
    state: null, levels: {}, health: {}, connected: true, events: [],
    page: document.body?.dataset.start || (store.get('lx2.page') === 'unlock' ? 'studio' : store.get('lx2.page')) || 'studio',
    view: document.body?.dataset.view || store.get('lx2.view') || 'touch',
    mode: session.get('lx2.mode') || 'operate',
    editOk: session.get('lx2.edit') === '1',
    designs: {},
    prog: { entry: progEntry, key: session.get('lx2.prog'), ok: !!(backend.demo && progEntry) },
    get studio() { return lx.state?.spaces.find(s => s.id === lx.state?.panel?.studio) || lx.state?.spaces[0]; },
    space: id => lx.state?.spaces.find(s => s.id === id),
    label(S, name) { return S?.looks.find(l => l.name === name)?.label || name; },
  };
  window.LX = lx;
  const pages = {};
  lx.addPage = (id, label, fn, opts = {}) => { pages[id] = { id, label, fn, ...opts }; };

  backend.onMessage(m => {
    if (m.type === 'rig') { lx.rigTag = (lx.rigTag || 0) + 1; lx.onRig?.forEach(f => f(m)); schedule(); }
    else if (m.type === 'state') { lx.state = m.state; lx.connected = true; schedule(); }
    else if (m.type === 'levels') { lx.levels = m.spaces; pages[lx.page]?.onLevels?.(); }
    else if (m.type === 'event') { lx.events.push(m.event); if (lx.events.length > 400) lx.events.shift(); if (lx.page === 'log') schedule(); }
    else if (m.type === 'disconnected') { lx.connected = false; schedule(); }
  });
  backend.call('GET', '/api/log?n=200').then(l => { if (Array.isArray(l)) lx.events.unshift(...l.filter(e => !lx.events.some(x => x.t === e.t && x.type === e.type))); });
  setInterval(async () => { try { lx.health = await backend.call('GET', '/api/health'); } catch { lx.health = {}; } renderStat(); }, 2000);

  // ---------- actions ----------
  lx.toast = (msg, err = false) => {
    let t = $('#toast'); if (!t) document.body.append(t = h('div', { id: 'toast', class: 'toast', hidden: true }));
    t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
    clearTimeout(lx.toast.t); lx.toast.t = setTimeout(() => (t.hidden = true), 2600);
  };
  lx.confirm = (text, yes = 'OVERRIDE', danger = true) => new Promise(res => {
    const d = h('dialog', {}, h('div', { class: 'm' }, text),
      h('menu', {}, h('button', { onclick: () => d.close('no') }, 'CANCEL'), h('button', { class: danger ? 'danger solid' : 'on', onclick: () => d.close('yes') }, yes)));
    d.onclose = () => { res(d.returnValue === 'yes'); d.remove(); };
    document.body.append(d); d.showModal();
  });
  // Dialog with several answers: buttons is [[value, label, cls], ...]; Esc or the first button cancels.
  lx.choose = (text, buttons) => new Promise(res => {
    const d = h('dialog', {}, h('div', { class: 'm' }, text),
      h('menu', {}, buttons.map(([v, l, c]) => h('button', { class: c || '', onclick: () => d.close(v) }, l))));
    d.onclose = () => { res(d.returnValue || buttons[0][0]); d.remove(); };
    document.body.append(d); d.showModal();
  });
  lx.act = async (path, body = {}) => {
    let r = await backend.call('POST', path, { by: 'panel', ...body });
    if (r && r.refused === 'on-air lockout') {
      if (await lx.confirm(r.message)) r = await backend.call('POST', path, { by: 'panel', ...body, override: true });
      else return r;
    }
    if (r && r.ok === false) lx.toast(r.message || 'REFUSED', true);
    else if (r && r.queued) lx.toast(r.message, true);
    return r;
  };
  // Buttons echo the command they stand for on the command line, so every action reads the same way.
  const echoed = (line, p) => p.then(r => { lx.cmdShow?.(line, r?.ok === false ? `REFUSED · ${r.message || ''}` : (r?.message || 'OK').toUpperCase()); return r; });
  lx.fire = (space, look, extra = {}) => echoed(`TAKE ${look}`, lx.act(`/api/spaces/${space}/fire`, { look, ...extra }));
  lx.onAir = (space, on) => lx.act(`/api/spaces/${space}/onair`, { on });
  lx.hit = (space, chase) => lx.act(`/api/spaces/${space}/chase`, { chase });
  lx.stopHit = space => lx.act(`/api/spaces/${space}/chase/stop`);
  lx.blackout = async space => { if (await lx.confirm(`${lx.space(space)?.name || space}: BLACKOUT?`, 'BLACKOUT')) lx.fire(space, 'off'); };
  // Selection text shared by Edit and Subs. "group 23 except 8 12" removes channels 8 and 12 from group 23.
  // A leading + or a bare channel adds a fixture that is not in the groups. "clear" empties the selection.
  lx.parseSelection = (text, catalog, validChans) => {
    const raw = String(text || '').trim();
    if (!raw || /^(clear|clr)$/i.test(raw)) return { groups: [], except: [], plus: [] };
    let s = raw.replace(/,/g, ' ').replace(/\b(fixtures?|channels?|chan|and|the)\b/gi, ' ');
    s = s.replace(/\b(except|minus)\b/gi, ' EXCEPT ').replace(/(^|\s)-(?=\s|$)/g, ' EXCEPT ');
    s = s.replace(/\s+/g, ' ').trim();
    const chunks = s.split(/\s+EXCEPT\s+/i);
    const groups = [], plus = [], except = [];
    const nums = bit => (String(bit).match(/\d+/g) || []).map(Number);
    const addGroup = (token) => {
      const t = String(token).replace(/^(group|grp|g)\s+/i, '').trim();
      if (!t) return 'WHICH GROUP?';
      if (/^\d+$/.test(t)) {
        const hit = catalog.find(g => g.num === Number(t));
        if (!hit) return `NO GROUP ${t}`;
        groups.push(hit); return '';
      }
      const hits = catalog.filter(g => g.label.toLowerCase().includes(t.toLowerCase()) || g.ids.some(id => String(id).toLowerCase() === t.toLowerCase()));
      if (hits.length !== 1) return hits.length ? `GROUP "${t.toUpperCase()}" MATCHES ${hits.map(g => g.num).join(', ')}` : `NO GROUP ${t.toUpperCase()}`;
      groups.push(hits[0]); return '';
    };
    for (const part of chunks[0].split(/\s*\+\s*/)) {
      const p = part.trim();
      if (!p) continue;
      const asGroup = /^(group|grp|g)(\s+|\d)/i.test(p) || (/^\d+$/.test(p) && catalog.some(g => g.num === Number(p)));
      if (asGroup) {
        const err = addGroup(p.replace(/^g(?=\d)/i, 'g '));
        if (err) return { error: err };
      } else if (nums(p).length) plus.push(...nums(p));
      else { const err = addGroup(p); if (err) return { error: err }; }
    }
    for (const c of chunks.slice(1)) {
      const segs = c.split(/\s*\+\s*/);
      except.push(...nums(segs[0]));
      for (const seg of segs.slice(1)) plus.push(...nums(seg));
    }
    const bad = [...except, ...plus].filter(n => validChans && !validChans.has(n));
    if (bad.length) return { error: `NO CHANNEL ${[...new Set(bad)].join(' ')}` };
    return { groups: [...new Set(groups.flatMap(g => g.ids))], except: [...new Set(except)], plus: [...new Set(plus)] };
  };
  lx.chLine = (nums, word = 'CH') => {
    const a = [...new Set([...nums].map(Number))].sort((x, y) => x - y), out = [];
    for (let i = 0; i < a.length; i++) { let j = i; while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++; out.push(j > i + 1 ? `${a[i]} THRU ${a[j]}` : j > i ? `${a[i]} + ${a[j]}` : `${a[i]}`); i = j; }
    return out.length ? `${word} ${out.join(' + ')}` : '';
  };
  // Click a row to select it. Shift selects through from the anchor. Ctrl (or Cmd) adds or removes one row.
  lx.rangeClick = (order, selected, anchor, id, ev) => {
    const next = new Set(selected);
    const multi = !!(ev && (ev.ctrlKey || ev.metaKey));
    if (ev?.shiftKey && anchor != null && order.includes(anchor) && order.includes(id)) {
      const a = order.indexOf(anchor), b = order.indexOf(id);
      const lo = Math.min(a, b), hi = Math.max(a, b);
      if (!multi) next.clear();
      for (let i = lo; i <= hi; i++) next.add(order[i]);
      return { selected: next, anchor };
    }
    if (multi) { next.has(id) ? next.delete(id) : next.add(id); return { selected: next, anchor: id }; }
    return { selected: new Set([id]), anchor: id };
  };
  lx.formatSelection = (catalog, { groupIds = [], except = [], plus = [], action = '' } = {}) => {
    const want = new Set(groupIds.map(String));
    const chosen = catalog.filter(e => e.ids.some(id => want.has(String(id))));
    const ex = [...except].map(Number).filter(n => !Number.isNaN(n)).sort((a, b) => a - b);
    const pl = [...plus].map(Number).filter(n => !Number.isNaN(n)).sort((a, b) => a - b);
    if (!chosen.length && !pl.length && !ex.length) return '';
    let s = chosen.length ? `GROUP ${chosen.map(e => e.num).join(' + ')}` : '';
    if (ex.length) s += `${s ? ' ' : ''}EXCEPT ${ex.join(' ')}`;
    if (pl.length) s += s ? ` + ${pl.join(' + ')}` : `CHAN ${pl.join(' + ')}`;
    return action ? `${s}    ${action}` : s;
  };

  // ---------- shell ----------
  const OPERATE_NAV = [['studio', 'STUDIO'], ['spaces', 'B STUDIOS'], ['log', 'LOG']];
  const EDIT_NAV = [['studio', 'STUDIO'], ['edit', 'EDIT'], ['cues', 'CUES'], ['groups', 'GROUPS'], ['palettes', 'PALETTES'], ['subs', 'SUBS'], ['playback', 'PLAYBACK'], ['log', 'LOG']];
  const SETUP_NAV = [['patch', 'PATCH'], ['tally', 'TALLY'], ['sacn', 'sACN'], ['setup', 'CONFIG']];
  const EDIT_PAGES = new Set(['edit', 'cues', 'subs', 'groups', 'palettes', 'playback']);
  const SETUP_PAGES = new Set(['patch', 'tally', 'sacn', 'setup', 'unlock']);
  lx.lockProgrammer = (msg, { tellServer = false } = {}) => {
    if (backend.demo) return;
    if (tellServer && lx.prog.key) backend.call('POST', '/api/setup/lock', {}).catch(() => {});
    if (lx.page === 'edit') pages.edit.leave?.();
    lx.prog.ok = false; lx.prog.key = null; session.set('lx2.prog', null);
    lx.mode = 'operate'; session.set('lx2.mode', 'operate'); built = false;
    if (msg) lx.toast(String(msg).toUpperCase(), true);
    go('studio');
  };
  lx.setMode = async (mode) => {
    if (mode === lx.mode && (mode !== 'setup' || lx.prog.ok) && (mode !== 'edit' || lx.editOk)) return;
    if (mode === 'edit' && !lx.editOk) {
      const ok = await lx.confirm('EDIT MODE records cues, submasters and palettes. The stage does not move until you preview or fire.', 'ENTER EDIT', false);
      if (!ok) return;
      lx.editOk = true; session.set('lx2.edit', '1');
    }
    lx.mode = mode; session.set('lx2.mode', mode); built = false;
    go(mode === 'edit' ? 'edit' : mode === 'setup' ? (lx.prog.ok ? 'patch' : 'unlock') : 'studio');
  };
  let built = false;
  function build() {
    // Name, colour and logo come from the station profile; nothing here names a station.
    const prod = lx.state?.product || {};
    const title = lx.state?.panel?.title || prod.name || lx.state?.controller || 'Studio LX';
    if (prod.colour) document.documentElement.style.setProperty('--brand', prod.colour);
    document.title = `${title} · ${lx.prog.entry ? 'Setup' : 'Studio'}${backend.demo ? ' (demo)' : ''}`;
    const nav = lx.mode === 'setup' && (lx.prog.ok || lx.page === 'unlock') ? SETUP_NAV : lx.mode === 'edit' && lx.editOk ? EDIT_NAV : OPERATE_NAV;
    document.body.replaceChildren(
      h('div', { id: 'top' },
        h('span', { class: 'appmark', title: 'Q-LX: cue and lighting control' }, 'Q-LX'),
        h('button', { class: 'showchip', id: 'showchip', title: `${title} · show file. Version numbers arrive with HISTORY (phase 3).` },
          prod.logo ? h('img', { class: 'logo', src: prod.logo, alt: title }) : h('b', {}, (lx.state?.show?.name || title).toUpperCase()),
          h('span', { class: 'v' }), h('span', { class: 'd' })),
        h('div', { class: 'seg modes' }, [['operate', 'RUN'], ['edit', 'EDIT'], ['setup', 'SETUP']].map(([id, l]) =>
          h('button', { class: lx.mode === id ? 'sel' : '', title: id === 'edit' ? 'Cues, groups, palettes, submasters and playback' : id === 'setup' ? 'Patch and configuration, PIN required' : 'Run the show', onclick: () => lx.setMode(id) }, l))),
        h('nav', { id: 'nav' }, nav.map(([id, l]) => h('button', { 'data-p': id, onclick: () => go(id) }, l)),
          backend.demo ? null : h('a', { class: 'navlink', href: '/status', target: '_blank', title: 'Read-only status: sACN sources and priorities, which copy leads, inputs, tally and what each trigger fired' }, 'STATUS'),
          lx.mode === 'setup' && lx.prog.ok && !backend.demo ? h('button', { class: 'lock', title: 'Leave setup on this tab', onclick: () => lx.lockProgrammer(null, { tellServer: true }) }, 'LOCK') : null),
        h('div', { id: 'stat' }),
        lx.mode === 'edit' && lx.editOk ? h('span', { id: 'prog', title: 'Edit mode: recording is open on this tab' }, 'EDIT') : null,
        lx.mode === 'setup' && lx.prog.ok ? h('span', { id: 'prog', title: 'Setup is unlocked with the programmer PIN' }, 'SETUP') : null,
        backend.demo ? h('span', { id: 'demo' }, 'DEMO') : null),
      h('div', { id: 'page' }),
      lx.cmdBar());
    built = true;
  }
  // Check a saved programmer session once on load (a /setup tab that was already unlocked).
  if (lx.prog.key && !backend.demo) backend.call('GET', '/api/setup/whoami').then(r => { lx.prog.ok = !!r?.programmer; if (!lx.prog.ok) { session.set('lx2.prog', null); lx.prog.key = null; if (lx.mode === 'setup') lx.mode = 'operate'; } built = false; schedule(); });
  function go(id) { if (lx.page === 'edit' && id !== 'edit') pages.edit.leave?.(); lx.page = id; lx.cmdSpace = null; store.set('lx2.page', id); const r = $('#page'); if (r) { delete r.dataset.u; delete r.dataset.p; delete r.dataset.v; } render(true); }
  lx.go = go;
  function renderStat() {
    const el = $('#stat'); if (!el) return;
    const p = lx.state?.peer || lx.health?.peer || {};
    const out = lx.health?.sacnOut;
    const sh = lx.state?.show || {}, chip = $('#showchip');
    if (chip) {
      chip.querySelector('.v').textContent = sh.version != null ? `v${sh.version}` : '';
      const peerV = p.peer?.showVersion, mism = peerV != null && sh.version != null && peerV !== sh.version;
      const d = chip.querySelector('.d'); d.className = 'd' + (mism ? ' bad' : '');
      d.textContent = mism ? `PEER v${peerV}` : sh.unsaved ? `+ ${sh.unsaved}` : '';
    }
    const cnt = k => (lx.state?.spaces || []).reduce((n, S) => n + Object.keys(S[k] || {}).length, 0);
    const man = cnt('manual'), park = cnt('park');
    // replaceChildren prints null as the text "null", so drop the chips that are off.
    el.replaceChildren(...[
      man ? h('span', { class: 'chipm', title: 'Manual values over the looks. M = manual.' }, `M MANUAL ${man}`) : null,
      park ? h('span', { class: 'chipp', title: 'Parked addresses. They survive TAKE and CLEAR MANUAL. P = parked.' }, `P PARK ${park}`) : null,
      h('span', { class: lx.connected ? 'ok' : 'bad' }, lx.connected ? 'LINK' : 'NO LINK'),
      h('span', { class: p.standalone ? 'idle' : (p.peer?.alive ? 'ok' : 'bad') }, p.standalone ? 'SINGLE' : `${(p.role || '').toUpperCase()} ${p.node || ''}${p.peer?.alive ? ' · PEER OK' : ' · NO PEER'}`),
      h('span', { class: out?.disabled || out?.mode === 'off' ? 'idle' : out?.mode === 'backup' ? 'warn' : 'ok' }, out?.disabled || out?.mode === 'off' ? 'sACN OFF' : out?.mode === 'backup' ? 'sACN BACKUP' : 'sACN OUT'),
      h('span', { class: 'm' }, new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))].filter(Boolean));
  }
  let pending = false;
  function schedule() { if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; render(); }); } }
  function render(force) {
    if (!lx.state) return;
    if (EDIT_PAGES.has(lx.page) && !lx.editOk) { lx.mode = 'operate'; session.set('lx2.mode', 'operate'); lx.page = 'studio'; built = false; }
    if (SETUP_PAGES.has(lx.page) && lx.page !== 'unlock' && !lx.prog.ok) { lx.mode = 'setup'; session.set('lx2.mode', 'setup'); lx.page = 'unlock'; built = false; }
    if (lx.page === 'unlock' && lx.prog.ok) { lx.mode = 'setup'; session.set('lx2.mode', 'setup'); lx.page = document.body?.dataset.start || 'patch'; built = false; }
    if (!built) build();
    for (const b of document.querySelectorAll('#nav button')) b.classList.toggle('sel', b.dataset.p === lx.page);
    const pg = pages[lx.page] || pages.studio;
    const root = $('#page');
    if (force || root.dataset.p !== pg.id) { root.dataset.p = pg.id; delete root.dataset.k; root.replaceChildren(); pg.mount?.(root); }
    pg.fn(root, lx);
    renderStat();
  }
  lx.render = schedule;

  // ---------- COMMAND BAR: one fixed line at the bottom of every page ----------
  // Addresses are universe/address (1/41). Nothing typed reaches the stage before ENTER.
  const cmdHist = JSON.parse(store.get('lx2.cmdhist') || '[]');
  let cmdIdx = -1;
  // Eos keypad shorthand: 130A5 = CH 130 AT 5, 101T110A80 = CH 101 THRU 110 AT 80, @ = AT, F/FL = FULL, Q = CUE, S = SUB.
  const eosShort = raw => {
    const MAP = { '@': 'AT', A: 'AT', T: 'THRU', F: 'FULL', FL: 'FULL', G: 'GROUP', GR: 'GROUP', O: 'OUT', AF: 'AT FULL', AFL: 'AT FULL', AO: 'AT OUT', Q: 'CUE', CHAN: 'CH', CHANNEL: 'CH', S: 'SUB', DEL: 'DELETE' };
    const KEEP = /^(AT|THRU|FULL|OUT|CUE|SUB|GROUP|DELETE)$/;
    const words = raw.trim().replace(/@/g, ' @ ').split(/\s+/).filter(Boolean), out = [];
    words.forEach((w, i) => {
      const U = w.toUpperCase(), prev = (out[out.length - 1] || '').toUpperCase();
      if (/^(SUB|TAKE|FIRE|GO|FIND|MACRO)$/.test(prev) && !/^\d/.test(U)) { out.push(w); return; }   // a name, leave it
      if (MAP[U]) { out.push(MAP[U]); return; }
      const parts = U.match(/\d+(?:\.\d+)?(?:\/(?:\d+(?:\.\d+)?)?)?|[A-Z]+|[+\-]/g) || [];
      const glued = parts.length > 1 && /\d/.test(U) && parts.every(p => /^[\d+\-]/.test(p) || MAP[p] || KEEP.test(p)) && parts.join('') === U;
      if (glued) out.push(...parts.map(p => MAP[p] || p)); else out.push(w);
    });
    return out.join(' ').replace(/\bAT ([+\-]) (?=\d)/g, 'AT $1');   // AT +10, AT -5: relative, as in the 3D cue editor
  };
  lx.eosShort = eosShort;
  lx.runCmd = async (raw) => {
    const t = eosShort(raw); if (!t) return '';
    { const r = lx.editCmd?.(t.toUpperCase().replace(/\s+/g, ' ')); if (r != null) return r; }
    // the space the page is showing (SUBS, GROUPS, CUES pick one); RUN pages use the panel's studio
    const S = (lx.cmdSpace && lx.space(lx.cmdSpace)) || lx.studio, sp = S?.id, U = t.toUpperCase();
    // SACN · SACN ON|BACKUP|OFF · SACN 10.101.1.5 ON|OFF · SACN ROUTE (OS route, no NIC list). This machine only.
    { const q = raw.trim().toUpperCase().replace(/\s+/g, ' '), sm = q.match(/^SACN(?: (ON|BACKUP|OFF|ROUTE)| (\d+\.\d+\.\d+\.\d+) (ON|OFF))?$/);
      if (/^SACN\b/.test(q)) {
        if (!sm) return 'SACN · SACN ON|BACKUP|OFF · SACN <ip> ON|OFF · SACN ROUTE';
        const r = sm[1] || sm[2] ? await backend.call('POST', '/api/sacn/out', sm[2] ? { nic: sm[2], on: sm[3] === 'ON' } : sm[1] === 'ROUTE' ? { nics: null } : { mode: sm[1].toLowerCase() }).catch(e => ({ ok: false, message: e.message }))
          : await backend.call('GET', '/api/sacn/out').catch(e => ({ ok: false, message: e.message }));
        lx.sacnOut = r?.ok === false ? lx.sacnOut : r; lx.render?.();
        return r?.ok === false ? `REFUSED · ${r.message || ''}` : r.message ? r.message.toUpperCase() : `SACN ${String(r.mode).toUpperCase()} · ${r.sending.length ? r.sending.join(' + ') : 'NO NIC'}`;
      } }
    // CH 101, CH 101 THRU 105 + 110: channel numbers map through the patch to the intensity address.
    const patch = lx._cmdPatch?.[sp] || (lx._cmdPatch = { ...lx._cmdPatch, [sp]: await backend.call('GET', `/api/spaces/${sp}/patch`) })[sp];
    const chAddr = n => {
      const f = (patch?.fixtures || []).find(x => x[0] === n); if (!f) throw new Error(`NO CH ${n}`);
      const p = (patch.fixtureTypes?.[f[1]]?.params || []).find(x => /^(intens|intensity|dimmer)$/i.test(x[0]));
      if (!p) throw new Error(`CH ${n} HAS NO INTENSITY · use its group, or ${f[2]}/${f[3]}`);
      return `${f[2]}/${f[3] + p[1] - 1}`;
    };
    const addrs = str => str.replace(/^CH\s+/i, '').split(/\s*\+\s*|\s+AND\s+/i).map(a => a.trim()).filter(Boolean).flatMap(a => {
      if (/^\d+\/\d+$/.test(a)) return [a];
      const r = a.match(/^(\d+)(?:(?:\s+(?:THRU|T)\s+|\s*-\s*)(\d+))?$/i); if (!r) throw new Error(`BAD ADDRESS ${a}`);
      const lo = +r[1], hi = +(r[2] || r[1]), out = [];
      for (let n = lo; n <= hi; n++) if (!r[2] || (patch?.fixtures || []).some(x => x[0] === n)) out.push(chAddr(n));
      return out;
    });
    const lvl = v => /^(FULL|FL)$/i.test(v) ? 100 : /^OUT$/i.test(v) ? 0 : Number(v);
    let m;
    const say = r => r?.ok === false ? `REFUSED · ${r.message || ''}` : r?.error ? `ERROR · ${r.error}` : (r?.message || 'OK');
    try {
    if ((m = U.match(/^SOURCE\s+(.+)$/))) {
      const a = addrs(m[1])[0];
      const r = await backend.call('GET', `/api/spaces/${sp}/source?addr=${encodeURIComponent(a)}`);
      return r?.error ? `ERROR · ${r.error}` : `${m[1]} (${a}) = ${r?.value ?? 0}% · ${r?.name || r?.layer || 'nothing'}${r?.under ? ` · under: ${typeof r.under === 'object' ? `${r.under.name || r.under.layer || ''}${r.under.value != null ? ` ${r.under.value}%` : ''}` : r.under}` : ''}`;
    }
    if ((m = U.match(/^SUB\s+(\S+)\s+AT\s+(\S+)(?:\s+TIME\s+([\d.]+)(?:\s*\/\s*([\d.]+))?)?$/))) {
      const time = m[3] ? (m[4] ? `${m[3]}/${m[4]}` : m[3]) : null;
      // SUB 3 is the third sub as SUBS numbers them; a name is the sub's id
      const subs = S.subs || [], byId = subs.find(x => x.id === m[1].toLowerCase()), byNum = /^\d+$/.test(m[1]) ? subs[+m[1] - 1] : null;
      const id = (byId || byNum)?.id; if (!id) return `NO SUB ${m[1]}`;
      return say(await lx.act(`/api/spaces/${sp}/subs/${encodeURIComponent(id)}/level`, { level: lvl(m[2]), time }));
    }
    // Cue lists (tracking spec §4). CUE 202/ puts the command line in list 202; GO, BACK, HOLD then mean that list.
    {
      const lists = S.lists || [], has = id => lists.some(l => l.id === id);
      const cur = () => lx.curList && has(lx.curList) ? lx.curList : lists.length === 1 ? lists[0].id : null;
      const want = id => { const L = id || cur(); if (!L) throw new Error(lists.length ? 'WHICH LIST? · CUE 2/ OR GO LIST 2' : 'NO CUE LISTS IN THIS SPACE'); if (!has(L)) throw new Error(`NO LIST ${L}`); return L; };
      const cueSay = r => r?.ok === false ? (r.ask ? `ON AIR · ${r.message} · ADD ! TO SEND` : say(r)) : r?.q != null ? `LIST ${r.list} · CUE ${r.q}${r.label ? ` ${r.label}` : ''}${r.held ? ' · HELD' : ''}${r.next ? ` · NEXT ${r.next}` : ''}` : r?.released ? `LIST ${r.list} RELEASED` : say(r);
      const play = (id, verb, body = {}) => lx.act(`/api/spaces/${sp}/lists/${encodeURIComponent(id)}/${verb}`, body).then(cueSay);
      const force = /!$/.test(U), V = U.replace(/\s*!$/, '');
      if ((m = V.match(/^CUE\s+([\w.-]+)\/$/))) {
        if (!has(m[1])) return `NO LIST ${m[1]} · ${lists.map(l => l.id).join(', ') || 'none yet'}`;
        lx.curList = m[1]; lx.onCurList?.(m[1]);
        return `IN LIST ${m[1]}${lists.find(l => l.id === m[1])?.label ? ` ${lists.find(l => l.id === m[1]).label.toUpperCase()}` : ''} · CUE 4.5 MEANS ${m[1]}/4.5`;
      }
      if ((m = V.match(/^(GO|BACK|HOLD)(?:\s+LIST\s+([\w.-]+))?$/))) return play(want(m[2]), m[1].toLowerCase(), { override: force });
      if ((m = V.match(/^RELEASE\s+LIST\s+([\w.-]+)(?:\s+TIME\s+([\d.]+))?$/))) return play(want(m[1]), 'release', { time: m[2] != null ? +m[2] : null, override: force });
      if ((m = V.match(/^GOTO\s+(?:CUE\s+)?(?:([\w.-]+)\/)?(\d+(?:\.\d+)?)(?:\s+TIME\s+([\d.]+))?$/))) return play(want(m[1]), 'goto', { cue: m[2], time: m[3] != null ? +m[3] : null, override: force });
      // CUE 201/4.5 on a real list jumps to it (live, as GOTO); otherwise the cue the 3D editor saved as a look, below.
      if ((m = V.match(/^CUE\s+(?:([\w.-]+)\/)?(\d+(?:\.\d+)?)$/)) && (m[1] ? has(m[1]) : cur())) return play(want(m[1]), 'goto', { cue: m[2], override: force });
      // RECORD CUE [list/]q [CUE ONLY|TRACK] stores MANUAL as moves; UPDATE [CUE ONLY|TRACK] writes it into the current cue.
      if ((m = V.match(/^RECORD\s+(?:CUE\s+)?(?:([\w.-]+)\/)?(\d+(?:\.\d+)?)?(?:\s+(CUE ONLY|TRACK))?$/)) && (m[1] || m[2] || lists.length)) {
        const L = m[1] || cur() || (lists.length ? null : '1');
        if (!L) return 'WHICH LIST? · RECORD CUE 2/5';
        const r = await lx.act(`/api/spaces/${sp}/lists/${encodeURIComponent(L)}/record`, { cue: m[2] ?? null, mode: m[3] ? m[3].toLowerCase().replace(' ', '-') : undefined });
        return r?.ok === false ? say(r) : `RECORDED ${r.list}/${r.q}${r.created ? ' (NEW)' : ''} · ${r.moves} MOVE${r.moves === 1 ? '' : 'S'}`;
      }
      if ((m = V.match(/^UPDATE(?:\s+(?:LIST\s+)?([\w.-]+)\/(\d+(?:\.\d+)?))?(?:\s+(CUE ONLY|TRACK))?$/)) && lists.length) {
        const L = want(m[1]);
        const r = await lx.act(`/api/spaces/${sp}/lists/${encodeURIComponent(L)}/update`, { cue: m[2] ?? null, mode: m[3] ? m[3].toLowerCase().replace(' ', '-') : undefined });
        return r?.ok === false ? say(r) : `UPDATED ${r.list}/${r.q} ${r.mode.toUpperCase()} · ${r.moves} VALUE${r.moves === 1 ? '' : 'S'}`;
      }
    }
    if ((m = U.match(/^(?:TAKE|FIRE|GO)\s+(.+)$/))) {
      const name = (S.looks || []).find(l => l.name.toUpperCase() === m[1] || (l.label || '').toUpperCase() === m[1])?.name;
      if (!name) return `NO LOOK ${m[1]}`;
      return say(await lx.fire(sp, name));
    }
    if ((m = U.match(/^(.+?)\s+UNPARK$/))) return say(await lx.act(`/api/spaces/${sp}/park`, { release: addrs(m[1]) }));
    if (/^UNPARK ALL$/.test(U)) return say(await lx.act(`/api/spaces/${sp}/park`, { clear: true }));
    if ((m = U.match(/^(.+?)\s+PARK\s+AT\s+(\S+)$/))) return say(await lx.act(`/api/spaces/${sp}/park`, { channels: Object.fromEntries(addrs(m[1]).map(a => [a, lvl(m[2])])) }));
    // GROUP 10 AT 50, G10A50, GROUP 3 THRU 5 + 9 FULL: numbered as on the EDIT page; each group's channels go to MANUAL
    if ((m = U.match(/^GROUP\s+(\d+(?:\s*(?:THRU|\+)\s*\d+)*)\s+(?:AT\s+(\S+)|(FULL|OUT))$/))) {
      const was = ed.patch; let list; ed.patch = patch; try { list = entries(Object.keys(patch?.groups || {})); } finally { ed.patch = was; }
      const nums = new Set(); let prev = null, thru = false;
      for (const t of m[1].replace(/\+/g, ' ').split(/\s+/).filter(Boolean)) { if (t === 'THRU') { thru = true; continue; } const n = +t; if (thru && prev != null) for (let k = Math.min(prev, n); k <= Math.max(prev, n); k++) nums.add(k); else nums.add(n); prev = n; thru = false; }
      const hit = list.filter(e => nums.has(e.num)); if (!hit.length) return `NO GROUP ${m[1]}`;
      const ad = [...new Set(hit.flatMap(e => e.ids.flatMap(g => { const d = patch.groups[g]; return (Array.isArray(d.ch) ? d.ch : []).map(a => `${d.u}/${a}`); })))];
      const v = lvl(m[2] || m[3]);
      const r = say(await lx.act(`/api/spaces/${sp}/manual`, { channels: Object.fromEntries(ad.map(a => [a, v])) }));
      return r === 'OK' ? `${hit.map(e => `G${e.num} ${e.label}`).join(' + ')} AT ${v} · ${ad.length} CH` : r;
    }
    // Same command line as the KGO 3D cue editor, read live: there it edits a cue, here it acts on MANUAL.
    // CUE 201/4.5 takes the look the 3D editor saved for that cue (q201-4_5); CUE 4.5 when only one list has it.
    if ((m = U.match(/^CUE\s+(?:(\d+)\/)?(\d+(?:\.\d+)?)$/))) {
      const tail = m[2].replace(/\./g, '_'), hit = (S.looks || []).filter(l => m[1] ? l.name === `q${m[1]}-${tail}` : /^q\d+-/.test(l.name) && l.name.endsWith(`-${tail}`));
      if (hit.length !== 1) return hit.length ? `CUE ${m[2]} IS IN ${hit.length} LISTS · CUE ${hit[0].name.slice(1).split('-')[0]}/${m[2]}` : `NO CUE ${m[1] ? m[1] + '/' : ''}${m[2]} · save it from the 3D cue editor first`;
      return say(await lx.fire(sp, hit[0].name));
    }
    // CH 101 AT (no level), 101 DELETE, 101 RELEASE: let go of the manual level, the look underneath shows again
    if ((m = U.match(/^(.+?)\s+(?:AT|DELETE|RELEASE)$/)) && /^(CH\s+)?\d/.test(m[1])) return say(await lx.act(`/api/spaces/${sp}/manual`, { release: addrs(m[1]) }));
    // CH 101 THRU 105 AT +10 / AT -5: from what each channel shows now
    if ((m = U.match(/^(.+?)\s+AT\s+([+\-])\s*(\d+(?:\.\d+)?)$/)) && /^(CH\s+)?\d/.test(m[1])) {
      const ad = addrs(m[1]), d = (m[2] === '-' ? -1 : 1) * +m[3];
      const now = await Promise.all(ad.map(a => backend.call('GET', `/api/spaces/${sp}/source?addr=${encodeURIComponent(a)}`).then(r => +(r?.value ?? 0))));
      return say(await lx.act(`/api/spaces/${sp}/manual`, { channels: Object.fromEntries(ad.map((a, i) => [a, Math.max(0, Math.min(100, Math.round(now[i] + d)))])) }));
    }
    if (/^(CLEAR MANUAL|RELEASE)$/.test(U)) return say(await lx.act(`/api/spaces/${sp}/manual`, { clear: true }));
    if ((m = U.match(/^(.+?)\s+(?:AT\s+(\S+)|(FULL|OUT))$/)) && /^(CH\s+)?\d/.test(m[1])) return say(await lx.act(`/api/spaces/${sp}/manual`, { channels: Object.fromEntries(addrs(m[1]).map(a => [a, lvl(m[2] || m[3])])) }));
    if (/^(HELP|\?)$/.test(U)) return 'Eos shorthand: 130A5 = CH 130 AT 5, G10A50 = GROUP 10 AT 50, T or - = THRU, @ = AT, F = FULL, O = OUT, S3A70 = SUB 3 AT 70 · CH 101 AT +10 / AT -5 · CH 101 AT (or 101 DEL) releases it · CUE 201/4.5 takes that saved cue · TAKE look · SUB id AT n [TIME up/down] · CH 101 THRU 105 AT 80 · 1/41 AT 80 · CH 41 PARK AT 100 · CH 41 UNPARK · SOURCE CH 41 · CLEAR MANUAL (or RELEASE) · Cue lists: CUE 2/ (be in list 2) · GO · BACK · HOLD · GO LIST 2 · GOTO CUE 2/14 [TIME 3] · CUE 14 · RELEASE LIST 2 [TIME 3] · RECORD CUE 5 [CUE ONLY|TRACK] · UPDATE [CUE ONLY|TRACK] · end with ! to send on air';
    } catch (e) { return String(e.message || e); }
    return `NOT UNDERSTOOD · F1 for help`;
  };
  { const run = lx.runCmd; lx.runCmd = async raw =>   // answer with how shorthand was read: 130A5 -> 130 AT 5 · OK
      { const r = await run(raw), t = eosShort(raw);
      const said = t.toUpperCase() !== raw.trim().replace(/\s+/g, ' ').toUpperCase() ? t.toUpperCase() + ' · ' : '';
      return r && said && !String(r).startsWith(said) ? said + r : r; }; }
  lx.cmdBar = () => {
    const inp = h('input', { id: 'cmdin', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Command line' });
    const last = h('span', { class: 'last' }, cmdHist[0] || ''), res = h('span', { class: 'res' });
    const enter = async () => {
      const v = inp.value.trim() || cmdHist[0] || ''; if (!v) return;
      res.textContent = '…'; res.className = 'res';
      const out = await lx.runCmd(v);
      res.textContent = out; res.className = 'res' + (/^(REFUSED|ERROR|NOT|NO |BAD|CH \d+ HAS)/.test(out) ? ' bad' : '');
      if (v !== cmdHist[0]) { cmdHist.unshift(v); cmdHist.length = Math.min(cmdHist.length, 100); store.set('lx2.cmdhist', JSON.stringify(cmdHist)); }
      last.textContent = v; inp.value = ''; cmdIdx = -1;
    };
    inp.onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); enter(); }
      else if (e.key === 'Escape') { if (inp.value) inp.value = ''; else res.textContent = ''; }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (cmdIdx < cmdHist.length - 1) inp.value = cmdHist[++cmdIdx] || ''; }
      else if (e.key === 'ArrowDown') { e.preventDefault(); cmdIdx = Math.max(-1, cmdIdx - 1); inp.value = cmdIdx < 0 ? '' : cmdHist[cmdIdx]; }
      else if (e.key === 'F1') { e.preventDefault(); inp.value = 'HELP'; enter(); }
    };
    lx.cmdPut = t => { inp.value = t ? t + ' ' : ''; cmdIdx = -1; };
    lx.cmdShow = (t, out = '') => { last.textContent = t; res.textContent = out; res.className = 'res'; };
    lx.cmdRun = t => { inp.value = t; return enter(); };
    return h('div', { id: 'cmd' }, h('span', { class: 'lbl' }, 'COMMAND'), last, inp, res,
      h('button', { onclick: () => { inp.value = ''; res.textContent = ''; inp.focus(); } }, 'CLEAR'),
      h('button', { onclick: () => { if (!/^SOURCE/i.test(inp.value)) inp.value = 'SOURCE ' + inp.value; inp.focus(); } }, 'SOURCE'),
      h('button', { class: 'on', onclick: enter }, 'ENTER'),
      h('span', { class: 'f1' }, 'F1'));
  };

  // Every page: typing anywhere goes to the command line, as on the Eos and in the 3D cue editor. A page that
  // takes keys itself (the EDIT grid keypad) handles them first and stops them; fields keep their own keys.
  window.addEventListener('keydown', ev => {
    if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey || ev.isComposing) return;
    if (ev.target?.closest?.('input,select,textarea,[contenteditable],dialog') || document.querySelector('dialog[open]')) return;
    const inp = $('#cmdin'); if (!inp) return;
    if (ev.key === 'Enter' && inp.value.trim()) { ev.preventDefault(); inp.focus(); inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return; }
    if (ev.key === 'Backspace' && inp.value) { ev.preventDefault(); inp.focus(); inp.value = inp.value.slice(0, -1); return; }
    // a printable key: focus the line at its end and let the key land there
    if (ev.key.length === 1 && /[0-9a-z/@+\-.!*# ]/i.test(ev.key) && !(ev.key === ' ' && !inp.value)) {
      inp.focus(); const n = inp.value.length; inp.setSelectionRange(n, n);
    }
  });

  // ---------- helpers ----------
  lx.parseKey = k => { const [u, a] = k.split('/').map(Number); return { u, a }; };
  lx.dmx = pct => Math.round(Math.max(0, Math.min(100, pct)) * 2.55);
  lx.ago = t => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`; };
  lx.clock = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  // Studio header shared by every design: status, stack readout, fade, preview, hit, ON AIR.
  lx.isLive = (S, name) => S.stack?.length ? S.stack.includes(name) : S.look === name;
  const VIEWS = [['touch', 'TILES'], ['rundown', 'RUNDOWN'], ['deck', 'STREAM DECK']];
  lx.setView = id => { lx.view = id; store.set('lx2.view', id); go('studio'); };
  lx.viewSwitch = () => h('div', { class: 'seg vw' }, h('span', { class: 'mut' }, 'VIEW'),
    VIEWS.filter(([id]) => lx.designs[id]).map(([id, l]) => h('button', { class: lx.view === id ? 'sel' : '', onclick: () => lx.setView(id) }, l)));
  lx.studioBar = (S, opts = {}) => h('div', { class: 'sbar' + (S.onAir ? ' air' : '') },
    h('div', { class: 'sname' }, (S.name || 'STUDIO').toUpperCase()),
    h('span', { class: 'tag' }, 'BROADCAST DAY · NO AUTO-RESET'),
    S.preview ? h('span', { class: 'tag prev' }, 'PREVIEW') : null,
    S.chase ? h('span', { class: 'tag hit' }, `FX ${S.chase.label.toUpperCase()}${S.chase.remainingSec != null ? ` ${S.chase.remainingSec}s` : " LOOP"}`) : null,
    h('div', { class: 'stack' }, h('span', { class: 'mut' }, 'LIVE '), S.look && S.look !== 'off' ? (S.lookLabel || lx.label(S, S.look)) : 'BLACKOUT'),
    h('div', { class: 'bar fade' }, h('i', { style: { width: `${Math.round((S.fadeProgress ?? 1) * 100)}%` } })),
    S.chase ? h('button', { onclick: () => lx.stopHit(S.id) }, 'STOP FX') : null,
    lx.viewSwitch(),
    opts.noAir ? null : h('button', { class: 'airbtn' + (S.onAir ? ' on' : ''), onclick: () => lx.onAir(S.id, !S.onAir) }, S.onAir ? 'ON AIR · LOCKED' : 'ON AIR'));
  // A look's playback setting, when it isn't the normal one: P8 for priority 8, HTP for highest takes precedence.
  lx.pbTag = (S, name) => {
    const l = S?.looks?.find(x => x.name === name);
    if (!l) return '';
    return [l.priority != null && l.priority !== 5 ? `P${l.priority}` : '', l.intensity === 'htp' ? 'HTP' : ''].filter(Boolean).join(' ');
  };
  lx.hitLabel = (S, n) => S.hits?.find(x => x.name === n)?.label || n;
  // Look definitions (for "then" links): fetched once per look.
  const defs = {};
  lx.def = (space, name) => {
    const k = `${space}/${name}`;
    if (!(k in defs)) { defs[k] = null; backend.call('GET', `/api/looks/${space}/${name}`).then(d => { defs[k] = d && !d.error ? d : {}; schedule(); }); }
    return defs[k];
  };

  // ---------- STUDIO (design supplies it) ----------
  lx.addPage('studio', 'STUDIO', (root) => {
    const v = lx.designs[lx.view] ? lx.view : VIEWS.map(([id]) => id).find(id => lx.designs[id]);
    if (!v) { root.replaceChildren(h('div', { class: 'pad dim' }, 'NO VIEW LOADED')); return; }
    if (root.dataset.v !== v) { root.dataset.v = v; root.replaceChildren(); }
    lx.designs[v](root, lx);
  }, { onLevels: () => lx.studioLevels?.() });

  // Live output in Eos data colours, against the last value seen: rising blue, falling green, a steady value keeps
  // the colour of its last move, steady with no move seen is tracked magenta, zero is grey. Lighter while moving.
  const dirs = new Map();
  lx.liveClass = (key, v) => {
    const d = dirs.get(key), now = Date.now();
    let c = d ? d.c : 'd-trk', t = d ? d.t : 0;
    if (d && v !== d.v) { c = v > d.v ? 'd-up' : 'd-down'; t = now; }
    dirs.set(key, { v, c, t });
    return v ? c + (now - t < 600 ? ' mv' : '') : 'd-def';
  };

  // B Studios on the STUDIO screen's side panel: status plus a chip per basic look and OFF, so the operator can
  // bring one up without leaving the studio. The name opens that space on B STUDIOS for anything more.
  lx.bStudioRows = (list) => list.map(Sp => {
    const on = Sp.look && Sp.look !== 'off';
    const open = () => { lx.focusSpace = Sp.id; lx.go('spaces'); };
    return h('div', { class: 'spstat' + (Sp.onAir ? ' air' : '') },
      h('button', { class: 'n', title: `Open ${Sp.name} on B STUDIOS`, onclick: open }, Sp.name.toUpperCase(), h('span', { class: 'go' }, '▸'),
        Sp.onAir ? h('span', { class: 'tag air' }, 'ON AIR') : on ? h('span', { class: 'tag live' }, 'LIVE') : h('span', { class: 'tag' }, 'OFF')),
      h('div', { class: 'look' }, on ? (Sp.lookLabel || lx.label(Sp, Sp.look)).toUpperCase() : 'OFF',
        Sp.sensor?.auto ? h('span', { class: 'mut', title: 'Daylight sensor is setting the level' }, ` · AUTO ${Math.round(Sp.sensor.level ?? 0)}%`) : null,
        Sp.shutoff?.remainingSec != null && on ? h('span', { class: 'mut', title: 'Turns off when idle this long' }, ` · OFF IN ${Math.ceil(Sp.shutoff.remainingSec / 60)}m`) : null,
        Sp.chase ? h('span', { class: 'mut' }, ' · FX') : null,
        Object.keys(Sp.manual || {}).length ? h('span', { class: 'mut' }, ' · M') : null,
        Object.keys(Sp.park || {}).length ? h('span', { class: 'mut' }, ' · P') : null),
      h('div', { class: 'chips' },
        (Sp.looks || []).filter(l => l.name !== 'off').map(l => h('button', { class: Sp.look === l.name ? 'cur' : '', onclick: () => lx.fire(Sp.id, l.name) }, l.label.toUpperCase())),
        h('button', { class: 'off' + (on ? '' : ' cur'), onclick: () => on && lx.fire(Sp.id, 'off') }, 'OFF')));
  });

  // ---------- SPACES: every non-studio space on one page ----------
  lx.addPage('spaces', 'SPACES', (root) => {
    const list = lx.state.spaces.filter(s => s.id !== lx.studio.id);
    root.replaceChildren(h('div', { class: 'pad' },
      h('div', { class: 'bshd' }, h('button', { class: 'back', title: 'Back to the studio (Esc)', onclick: () => lx.go('studio') }, '◂ STUDIO'),
        h('div', { class: 'hd' }, 'B STUDIOS', h('span', { class: 'r' }, 'AUTO-RESET WHEN IDLE'))),
      h('div', { class: 'spaces' }, list.map(S => {
        const off = !S.look || S.look === 'off';
        const so = S.shutoff;
        return h('div', { class: 'sp' + (S.onAir ? ' air' : '') + (S.onAir ? ' locked' : ''), 'data-space': S.id },
          h('div', { class: 'n' }, S.name, S.onAir ? h('span', { class: 'tag air' }, 'ON AIR') : off ? h('span', { class: 'tag' }, 'OFF') : h('span', { class: 'tag live' }, 'LIVE')),
          h('div', { class: 'dim m', style: { fontSize: '11px' } }, off ? '—' : (S.lookLabel || lx.label(S, S.look)), S.fading ? ' · FADE' : '', S.panic ? ' · PANIC' : ''),
          h('div', { class: 'lk' }, S.looks.filter(l => l.name !== 'off').map(l =>
            h('button', { class: S.look === l.name ? 'cur' : '', onclick: () => lx.fire(S.id, l.name) }, l.label.toUpperCase()))),
          h('div', { class: 'glv', 'data-sid': S.id }),
          h('div', { class: 'ft' },
            h('button', { class: S.onAir ? 'on' : '', onclick: () => lx.onAir(S.id, !S.onAir) }, S.onAir ? 'ON AIR' : 'AIR'),
            h('button', { class: 'lk', onclick: () => lx.fire(S.id, 'off') }, 'OFF'),
            so && !off ? h('button', { onclick: () => lx.act(`/api/spaces/${S.id}/keep-on`) }, 'KEEP ON') : null,
            h('span', { style: { marginLeft: 'auto' }, class: so?.warning ? 'tag warn' : '' },
              !so ? 'NO AUTO-RESET' : off ? `RESET ${so.afterMin}m IDLE` : so.remainingSec != null ? `RESET IN ${Math.ceil(so.remainingSec / 60)}m` : `RESET ${so.afterMin}m IDLE`)));
      }))));
    spaceLevels();
    if (lx.focusSpace) { const el = root.querySelector(`[data-space="${lx.focusSpace}"]`); lx.focusSpace = null; if (el) { el.scrollIntoView({ block: 'nearest' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1200); } }
  }, { onLevels: () => spaceLevels() });
  // Esc on B STUDIOS goes back to the studio
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && lx.page === 'spaces' && !document.querySelector('dialog[open]') && !e.target.matches?.('input,select,textarea')) lx.go('studio'); });
  // Group levels on each B Studio card, in the same Eos colours as the sACN view.
  const gLabels = {};
  function spaceLevels() {
    for (const el of document.querySelectorAll('.glv[data-sid]')) {
      const sid = el.dataset.sid, lv = lx.levels?.[sid]?.groups; if (!lv) continue;
      if (!gLabels[sid]) { gLabels[sid] = {}; backend.call('GET', `/api/spaces/${sid}/patch`).then(p => { for (const [g, d] of Object.entries(p?.groups || {})) gLabels[sid][g] = d.label || g; spaceLevels(); }).catch(() => {}); }
      const ks = Object.keys(lv);
      if (el.childElementCount !== ks.length) el.replaceChildren(...ks.map(g => h('span', { 'data-g': g }, h('em', {}, ''), h('b', {}, ''))));
      for (const s of el.children) {
        const g = s.dataset.g, v = Math.round(lv[g] ?? 0);
        s.className = lx.liveClass(`${sid}:${g}`, v);
        s.firstChild.textContent = (gLabels[sid][g] || g).replace(/_/g, ' ');
        s.lastChild.textContent = v ? `${v}` : '0';
      }
    }
  }

  // ---------- EDIT LEVELS ----------
  const ed = { space: null, look: null, def: null, base: null, patch: null, group: null, preview: false, hist: null, dirty: false };
  async function loadPatch(id) { ed.patch = await backend.call('GET', `/api/spaces/${id}/patch`); }
  async function loadLook(name) {
    ed.look = name; ed.dirty = false; ed.hist = null;
    const d = name ? await backend.call('GET', `/api/looks/${ed.space}/${name}`) : null;
    ed.base = d && !d.error ? d : { label: '', fade: 3, groups: {}, channels: {} };
    ed.def = JSON.parse(JSON.stringify(ed.base));
    ed.def.channels = ed.def.channels || {};
    ed.def.groups = ed.def.groups || {};
    // Eos data colours compare each level with the previous cue; here that is the look before it in the space's list.
    const list = (lx.space(ed.space)?.looks || []).filter(l => l.name !== 'off');
    const i = name ? list.findIndex(l => l.name === name) : list.length;
    ed.prevName = i > 0 ? list[i - 1].name : null;
    ed.prev = ed.prevName ? await backend.call('GET', `/api/looks/${ed.space}/${ed.prevName}`) : null;
    if (ed.prev?.error) ed.prev = null;
    if (name) backend.call('GET', `/api/looks/${ed.space}/${name}/history`).then(hs => { ed.hist = hs; schedule(); });
    if (ed.preview) pushPreview();
  }
  function groupAddrs(g) {
    const d = ed.patch?.groups?.[g]; if (!d) return [];
    const u = d.u; const ch = Array.isArray(d.ch) ? d.ch : [];
    return ch.map(a => `${u}/${a}`);
  }
  function groupLevel(g, def = ed.def) {
    if (!def) return 0;
    if (def.groups?.[g] != null) return def.groups[g];
    const a = groupAddrs(g).map(k => def.channels?.[k] ?? 0);
    return a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : 0;
  }
  function setGroup(g, v) {
    v = Math.max(0, Math.min(100, Number(v) || 0));
    if (ed.def.groups[g] != null || !Object.keys(ed.def.channels).length && !groupAddrs(g).length) ed.def.groups[g] = v;
    else for (const k of groupAddrs(g)) ed.def.channels[k] = v;
    ed.dirty = true; pushPreview();
  }
  function intensityAddrsOf(f) {
    const t = ed.patch?.fixtureTypes?.[f[1]];
    const ints = (t?.params || []).filter(p => p[3] === 1);
    return ints.length ? ints.map(p => f[3] + p[1] - 1) : [f[3]];
  }
  function fixturesOfGroup(g) {
    const d = ed.patch?.groups?.[g]; if (!d) return [];
    const set = new Set(d.ch || []);
    return (ed.patch.fixtures || []).filter(f => Number(f[2]) === Number(d.u) && intensityAddrsOf(f).some(a => set.has(a)));
  }
  const EMIT = /^(red|green|blue|white|amber|lime|cyan|indigo|uv|mint|cool_?white|warm_?white|ww|cw)$/i;
  function lightAddrs(f) {
    const ps = ed.patch?.fixtureTypes?.[f[1]]?.params || [];
    const ints = ps.filter(p => p[3] === 1 || /^(intens|intensity|dimmer)$/i.test(p[0]));
    const use = ints.length ? ints : ps.filter(p => EMIT.test(p[0]));
    return { virt: !ints.length && use.length > 0, addrs: (use.length ? use : [[null, 1]]).map(p => `${f[2]}/${f[3] + p[1] - 1}`) };
  }
  function chanLevel(f, def = ed.def) {
    if (!def) return 0;
    const vals = lightAddrs(f).addrs.map(a => def.channels?.[a]).filter(v => v != null).map(Number);
    if (vals.length) return Math.round(Math.max(...vals));
    for (const [g, pct] of Object.entries(def.groups || {})) if (fixturesOfGroup(g).some(x => x[0] === f[0])) return Math.round(Number(pct));
    return 0;
  }
  // Set a channel's level in the editor. Virtual intensity (no intensity parameter): the colour mix keeps its ratio.
  function setChan(f, v) {
    v = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
    const { virt, addrs } = lightAddrs(f);
    if (virt) {
      const cur = addrs.map(a => Number(ed.def.channels[a] ?? 0)), mx = Math.max(...cur);
      addrs.forEach((a, i) => { ed.def.channels[a] = mx > 0 ? Math.round(cur[i] / mx * v * 100) / 100 : v; });
    } else for (const a of addrs) ed.def.channels[a] = v;
  }
  function dropChan(f) { for (const a of lightAddrs(f).addrs) delete ed.def.channels[a]; }
  lx.editCmd = U => {
    if (lx.page !== 'edit' || !ed.def || !ed.patch) return null;
    const fx = ed.patch.fixtures || [], byCh = n => fx.find(f => Number(f[0]) === n);
    const SPEC = String.raw`(\d+(?:\s*(?:THRU|-|\+)\s*\d+)*)`, LV = String.raw`(FULL|OUT|[+\-]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?)`;
    const nums = (txt, exists) => { const out = []; let prev = null, thru = false;
      for (const w of txt.replace(/-/g, ' THRU ').replace(/\+/g, ' ').split(/\s+/).filter(Boolean)) {
        if (w === 'THRU') { thru = true; continue; } const n = +w;
        if (thru && prev != null) { for (let k = Math.min(prev, n); k <= Math.max(prev, n); k++) if (exists(k)) out.push(k); } else out.push(n);
        prev = n; thru = false; }
      return [...new Set(out)]; };
    const val = (w, now) => w === 'FULL' ? 100 : w === 'OUT' ? 0 : /^[+\-]/.test(w) ? Math.max(0, Math.min(100, now + Number(w.replace(/\s+/g, '')))) : Math.max(0, Math.min(100, Number(w)));
    const mode = ed.preview ? 'PREVIEW' : 'BLIND', done = () => { ed.dirty = true; pushPreview(); schedule(); markModified(); };
    const chSel = list => { ed.csel = new Set(list); ed.canchor = list[0]; if (lx.editLayout !== 'chans') { lx.editLayout = 'chans'; } };
    let m;
    if ((m = U.match(new RegExp(`^GROUP\\s+${SPEC}(?:\\s+(?:AT\\s+${LV}|(FULL|OUT)))?$`)))) {
      const cat = selCatalog(), want = nums(m[1], k => cat.some(e => e.num === k)), hit = cat.filter(e => want.includes(e.num));
      if (!hit.length) return `NO GROUP ${m[1]}`;
      ed.gsel = new Set(hit.map(e => e.key)); ed.group = hit[0].ids[0];
      const w = m[2] || m[3];
      if (!w) { schedule(); return `${hit.map(e => `G${e.num} ${e.label}`).join(' + ')} SELECTED`; }
      for (const e of hit) eSet(e, val(w, eLevel(e)));
      done(); return `${hit.length} GROUP${hit.length > 1 ? 'S' : ''} AT ${w} · IN THE EDITOR (${mode}) · RECORD TO KEEP`;
    }
    if ((m = U.match(new RegExp(`^(?:CH\\s+)?${SPEC}(?:\\s+(?:AT\\s+${LV}|(FULL|OUT)|(AT|DELETE|RELEASE)))?$`)))) {
      const list = nums(m[1], k => !!byCh(k)), bad = list.filter(n => !byCh(n));
      if (bad.length) return `NO CH ${bad.join(', ')} IN THIS SPACE'S PATCH`;
      if (!list.length) return `NO CH ${m[1]}`;
      chSel(list);
      const line = lx.chLine(list), w = m[2] || m[3];
      if (m[4]) { list.forEach(n => dropChan(byCh(n))); done(); return `${line} OUT OF THE CUE · ${list.length} CH · ${mode}`; }
      if (!w) { schedule(); return `${list.length} CH SELECTED · TYPE AT 50, AT +10, FULL`; }
      for (const n of list) { const f = byCh(n); setChan(f, val(w, chanLevel(f))); }
      done(); return `${list.length} CH AT ${w} · IN THE EDITOR (${mode}) · RECORD TO KEEP`;
    }
    return null;
  };
  function fixtureLevel(f) {
    const vals = intensityAddrsOf(f).map(a => ed.def.channels?.[`${f[2]}/${a}`]).filter(v => v != null);
    if (vals.length) return Math.max(...vals.map(Number));
    for (const [g, pct] of Object.entries(ed.def.groups || {})) if (fixturesOfGroup(g).some(x => x[0] === f[0])) return Number(pct);
    return null;
  }
  function paramPct(f, p) {
    const v = ed.def.channels?.[`${f[2]}/${f[3] + p[1] - 1}`];
    return v == null || v === '' ? null : Number(v);
  }
  function recordSelection() {
    const groups = selectedGroups(Object.keys(ed.patch?.groups || {}));
    const except = ed.except || new Set();
    const picked = ed.chans || new Set();
    const seen = new Set();
    const inGroup = new Set();
    const fixtures = [];
    const add = f => { if (!f || seen.has(f[0]) || except.has(f[0])) return; seen.add(f[0]); fixtures.push(f); };
    for (const g of groups) for (const f of fixturesOfGroup(g)) { inGroup.add(f[0]); add(f); }
    for (const f of ed.patch?.fixtures || []) if (picked.has(f[0]) && !inGroup.has(f[0])) add(f);
    return { groups, fixtures, picked, except, inGroup, limited: groups.length > 0 || picked.size > 0 };
  }
  function cueSlice() {
    const sel = recordSelection();
    if (!sel.limited) return {};
    const channels = {}, glevels = {};
    const whole = new Set();
    for (const g of sel.groups) {
      const members = fixturesOfGroup(g);
      if (members.some(f => sel.except.has(f[0]))) continue;
      whole.add(g);
      if (ed.def.groups?.[g] != null) glevels[g] = ed.def.groups[g];
    }
    for (const f of sel.fixtures) {
      if (sel.groups.some(g => whole.has(g) && fixturesOfGroup(g).some(x => x[0] === f[0]))) continue;
      for (const p of ed.patch.fixtureTypes?.[f[1]]?.params || []) {
        const k = `${f[2]}/${f[3] + p[1] - 1}`;
        if (ed.def.channels?.[k] != null) channels[k] = ed.def.channels[k];
      }
      const lv = fixtureLevel(f);
      if (lv != null) for (const a of intensityAddrsOf(f)) { const k = `${f[2]}/${a}`; if (channels[k] == null) channels[k] = lv; }
    }
    return { channels, groups: glevels };
  }
  function chanPick() {
    const fx = ed.patch?.fixtures || [];
    ed.chans ||= new Set();
    ed.except ||= new Set();
    const sel = recordSelection();
    const items = fx.map(f => { const model = ed.patch.fixtureTypes?.[f[1]]?.model || ''; const text = `${f[0]} ${f[4] || model}`.trim(); return { f, text, q: `${f[0]} ${f[4] || ''} ${model}`.toLowerCase() }; });
    const body = h('tbody', {});
    const more = h('div', { class: 'note' }, '');
    const applySet = (next) => {
      ed.except = new Set([...sel.inGroup].filter(c => !next.has(c)));
      ed.chans = new Set([...next].filter(c => !sel.inGroup.has(c)));
      schedule();
    };
    const paint = (q) => {
      const qq = q.trim().toLowerCase();
      const onNow = new Set(sel.fixtures.map(f => f[0]));
      const matched = items.filter(it => sel.inGroup.has(it.f[0]) || ed.chans.has(it.f[0]) || ed.except.has(it.f[0]) || (qq && it.q.includes(qq)));
      const slice = matched.slice(0, 80);
      const order = slice.map(it => it.f[0]);
      body.replaceChildren(...(slice.length ? slice.map(it => {
        const ch = it.f[0], out = ed.except.has(ch);
        return h('tr', { class: 'click' + (onNow.has(ch) ? ' sel' : '') + (out ? ' out' : ''), title: out ? 'Left out of the group' : it.text,
          onmousedown: e => { if (e.shiftKey) e.preventDefault(); },
          onclick: e => { const r = lx.rangeClick(order, onNow, ed.chanAnchor, ch, e); ed.chanAnchor = r.anchor; applySet(r.selected); } },
          h('td', {}, String(ch)), h('td', {}, it.f[4] || it.text));
      }) : [h('tr', {}, h('td', { colspan: 2 }, qq ? 'No matches' : 'Type a channel or a name'))]));
      more.textContent = matched.length > slice.length ? `Showing ${slice.length} of ${matched.length}. Shift selects a range, Ctrl adds or removes one.` : 'Click selects. Shift selects the range. Ctrl adds or removes one.';
    };
    const input = h('input', { placeholder: 'Find a channel', value: ed.cq || '' });
    input.addEventListener('input', e => { ed.cq = e.target.value; paint(e.target.value); });
    paint(ed.cq || '');
    return h('div', {},
      h('div', { class: 'dim', style: { font: '11px var(--mono)', margin: '8px 0 4px' } }, `CHANNELS · ${sel.fixtures.length}`),
      input, h('div', { class: 'scroll', style: { maxHeight: '220px' } }, h('table', { class: 't pick' }, h('thead', {}, h('tr', {}, h('th', {}, 'CH'), h('th', {}, 'FIXTURE'))), body)), more,
      h('div', { class: 'note' }, 'Click a channel in a selected group to leave it out (EXCEPT). Click one outside the groups to add it. With nothing selected, record uses the whole editor.'));
  }
  // Record the editor, blind or live. Blind is the default (PREVIEW off): the stage does not move.
  async function recordTarget(target, fields) {
    const sel = recordSelection();
    const groups = sel.groups;
    if (target === 'cue') return;
    if (target === 'sub') {
      const label = fields.label || 'Sub';
      const rig = ed.palRig?.subs ? ed.palRig : await backend.call('GET', `/api/setup/${ed.space}/rig`).catch(() => null);
      const slug = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const had = (rig?.subs || []).find(s => s.label.toLowerCase() === label.trim().toLowerCase() || s.id === slug);
      if (had && !(await confirmOverwrite(had.label || label))) return;
      const pool = sel.limited ? sel.fixtures : (ed.patch?.fixtures || []).filter(f => fixtureLevel(f) > 0);
      const seen = new Set();
      const fixtures = {};
      for (const f of pool) {
        if (seen.has(f[0])) continue; seen.add(f[0]);
        const lv = fields.inhibit ? 100 : fixtureLevel(f);
        if (lv > 0) fixtures[f[0]] = Math.round(lv * 10) / 10;
      }
      if (!Object.keys(fixtures).length) return lx.toast(fields.inhibit ? 'PICK GROUPS OR CHANNELS FIRST' : 'SET A LEVEL ON THE CHANNELS FIRST', true);
      const r = await lx.act(`/api/spaces/${ed.space}/subs`, { id: had?.id, label, fixtures, groups, priority: 8, intensity: 'htp', inhibit: !!fields.inhibit });
      if (r && r.ok !== false && !r.refused) lx.toast(`SUB ${String(r.label || fields.label || '').toUpperCase()} RECORDED`);
      return;
    }
    const kind = target === 'preset' ? 'pr' : (fields.kind || 'cp');
    const palLabel = fields.label || (kind === 'cp' ? 'Colour' : kind === 'pr' ? 'Preset' : 'Intensity');
    const hadPal = Object.entries(ed.pals?.[kind] || {}).find(([, p]) => (p.label || '').toLowerCase() === palLabel.toLowerCase());
    if (hadPal && !(await confirmOverwrite(`${kind.toUpperCase()} ${hadPal[0]} ${hadPal[1].label || ''}`))) return;
    const palId = hadPal ? hadPal[0] : '';
    const universe = sel.limited ? sel.fixtures : (ed.patch?.fixtures || []);
    const pickedOnly = sel.picked.size > 0 && !groups.length;
    const want = p => kind === 'ip' ? p[3] === 1 : kind === 'cp' ? p[3] === 3 : p[3] !== 1;
    const byType = {}, byFixture = {}, all = {};
    const types = [...new Set(universe.map(f => f[1]))];
    let any = false;
    if (pickedOnly) {
      if (kind === 'ip') {
        for (const f of universe) { const v = fixtureLevel(f); if (v != null) (byFixture[f[0]] ||= {})._level = v; }
        if (!Object.keys(byFixture).length) return lx.toast('SET A LEVEL FIRST', true);
      } else {
        for (const f of universe) for (const p of ed.patch.fixtureTypes?.[f[1]]?.params || []) if (want(p)) { const v = paramPct(f, p); if (v != null) { (byFixture[f[0]] ||= {})[p[0]] = v; any = true; } }
        if (!any) return lx.toast(kind === 'cp' ? 'SET COLOUR ON THE FIXTURES FIRST' : 'SET A PARAMETER FIRST', true);
      }
    } else if (kind === 'ip') {
      const levels = universe.map(f => [f, fixtureLevel(f)]).filter(([, v]) => v != null);
      if (!levels.length) return lx.toast('SET A LEVEL FIRST', true);
      const same = levels.every(([, v]) => v === levels[0][1]) && levels.length === universe.length;
      if (same) return lx.act(`/api/setup/${ed.space}/savePalette`, { args: { kind, id: palId, label: palLabel, level: levels[0][1], groups } }).then(r => r && r.ok !== false && !r.refused && lx.toast(`IP ${r.id} RECORDED`));
      for (const type of types) {
        const rows = universe.filter(f => f[1] === type).map(f => [f, fixtureLevel(f)]);
        if (rows.every(([, v]) => v != null && v === rows[0][1])) byType[type] = { _level: rows[0][1] };
        else for (const [f, v] of rows) if (v != null) (byFixture[f[0]] ||= {})._level = v;
      }
    } else {
      const names = new Set();
      for (const f of universe) for (const p of ed.patch.fixtureTypes?.[f[1]]?.params || []) if (want(p)) names.add(p[0]);
      for (const name of names) {
        const rows = [];
        for (const f of universe) {
          const p = (ed.patch.fixtureTypes?.[f[1]]?.params || []).find(x => x[0] === name && want(x));
          if (!p) continue;
          rows.push([f, paramPct(f, p)]);
        }
        const set = rows.filter(([, v]) => v != null);
        if (!set.length) continue;
        any = true;
        const allSame = set.length === rows.length && set.every(([, v]) => v === set[0][1]);
        const everyType = types.every(type => {
          const mine = rows.filter(([f]) => f[1] === type);
          return mine.length && mine.every(([, v]) => v != null && v === mine[0][1]);
        });
        if (allSame && everyType) { all[name] = set[0][1]; continue; }
        for (const type of types) {
          const mine = rows.filter(([f]) => f[1] === type);
          const setVals = mine.filter(([, v]) => v != null);
          if (!setVals.length) continue;
          if (setVals.length !== mine.length) { for (const [f, v] of setVals) (byFixture[f[0]] ||= {})[name] = v; continue; }
          let mode = setVals[0][1], n = 0; const counts = new Map();
          for (const [, v] of setVals) counts.set(v, (counts.get(v) || 0) + 1);
          for (const [v, c] of counts) if (c > n) { mode = v; n = c; }
          if (n >= 2 || setVals.length === 1) (byType[type] ||= {})[name] = mode;
          for (const [f, v] of setVals) if (v !== ((byType[type] || {})[name])) (byFixture[f[0]] ||= {})[name] = v;
        }
      }
      if (!any && !Object.keys(all).length) return lx.toast(kind === 'cp' ? 'SET COLOUR ON THE FIXTURES FIRST' : 'SET A PARAMETER FIRST', true);
    }
    if (!pickedOnly && sel.picked.size) {
      const inGroup = new Set(groups.flatMap(g => fixturesOfGroup(g).map(f => f[0])));
      for (const f of sel.fixtures) {
        if (inGroup.has(f[0])) continue;
        if (kind === 'ip') { const v = fixtureLevel(f); if (v != null) (byFixture[f[0]] ||= {})._level = v; }
        else for (const p of ed.patch.fixtureTypes?.[f[1]]?.params || []) if (want(p)) { const v = paramPct(f, p); if (v != null) (byFixture[f[0]] ||= {})[p[0]] = v; }
      }
    }
    const r = await lx.act(`/api/setup/${ed.space}/savePalette`, { args: { kind, id: palId, label: palLabel, all, byType, byFixture, groups: pickedOnly ? [] : groups } });
    if (r && r.ok !== false && !r.refused) lx.toast(`${kind.toUpperCase()} ${r.id} RECORDED`);
  }
  let pvT = 0;
  function pushPreview() {
    if (!ed.preview) return;
    clearTimeout(pvT); pvT = setTimeout(() => lx.act(`/api/spaces/${ed.space}/preview`, { def: ed.def, fade: 0 }), 60);
  }
  async function setPreview(on) {
    if (on) {
      const r = await lx.act(`/api/spaces/${ed.space}/preview`, { def: ed.def, fade: 0 });
      ed.preview = !(r && r.ok === false) && !(r && r.refused);
    } else { ed.preview = false; await lx.act(`/api/spaces/${ed.space}/preview`, { def: null, fade: 0 }); }
    schedule();
  }
  async function save(name, extra = {}) {
    const def = { ...ed.def, ...extra };
    const r = await lx.act(`/api/spaces/${ed.space}/looks/${name}/save`, { def, note: extra.note || (ed.look === name ? 'Edit Levels: update' : 'Edit Levels: record') });
    if (r && r.ok !== false) { lx.toast(r.held ? r.message.toUpperCase() : `${name.toUpperCase()} SAVED`, !!r.held); await loadLook(name); }
    schedule();
    return r;
  }
  // ---------- FIRE from Edit ----------
  // FIRE sends the RECORDED look to output with its fade. Unrecorded (red) edits are offered as UPDATE + FIRE.
  // On air, FIRE asks first; firing is the one way an on-air edit reaches output, and it releases a HELD version.
  // Feedback: FIRING button, a fade bar timed to the look's fade, a toast, LIVE in the looks list and on Studio.
  async function fireEdit(S, lk, fadeIn) {
    const name = ed.look; if (!name || ed.firing?.state === 'arm') return;
    const lab = (lk?.label || name).toUpperCase();
    let mode = 'recorded';
    if (ed.dirty) {
      mode = await lx.choose(`${lab} HAS UNRECORDED CHANGES (RED). FIRE SENDS THE RECORDED LOOK.`,
        [['cancel', 'CANCEL'], ['recorded', `FIRE RECORDED v${lk?.version ?? ''}`.trim()], ['update', 'UPDATE + FIRE', 'on']]);
      if (mode === 'cancel') return;
    }
    if (S.onAir && !(await lx.confirm(`${S.name.toUpperCase()} IS ON AIR. FIRE ${lab} TO OUTPUT NOW?`, 'FIRE ON AIR'))) return;
    if (mode === 'update') { const r = await save(name, { fade: Number(fadeIn) || 0 }); if (!r || r.ok === false) return; }
    ed.firing = { look: name, state: 'arm' }; schedule();
    const r = await lx.act(`/api/spaces/${ed.space}/fire`, { look: name, ...(S.onAir ? { override: true } : {}) });
    if (!r || r.ok === false || r.refused) { ed.firing = null; schedule(); return; }
    ed.preview = false; // the controller ends an Edit preview when a look is fired
    const fade = Number(r.fade ?? ed.def.fade ?? 3) || 0;
    ed.firing = { look: name, state: 'fade', t0: performance.now(), fade, version: r.version };
    lx.toast(`${lab} FIRED · v${r.version ?? lk?.version ?? ''} · ${fade}s FADE${r.onAir ? ' · ON AIR' : ''}`);
    schedule(); fireTick();
  }
  const fireP = f => !f ? 0 : f.state === 'done' ? 1 : f.state !== 'fade' ? 0 : f.fade > 0 ? Math.min(1, (performance.now() - f.t0) / (f.fade * 1000)) : 1;
  function fireTick() {
    const f = ed.firing; if (!f || f.state !== 'fade') return;
    const p = fireP(f);
    const bar = document.querySelector('#fbar i'), lab = document.querySelector('#fbar span'), btn = document.querySelector('#firebtn');
    if (bar) bar.style.width = `${(p * 100).toFixed(1)}%`;
    if (lab) lab.textContent = p < 1 ? `FADING ${Math.round(p * 100)}% · ${Math.max(0, f.fade * (1 - p)).toFixed(1)}s` : `LIVE v${f.version ?? ''}`;
    if (btn) btn.textContent = p < 1 ? `FADING ${Math.round(p * 100)}%` : 'FIRE';
    if (p < 1) return requestAnimationFrame(fireTick);
    f.state = 'done'; f.doneAt = performance.now();
    setTimeout(() => { if (ed.firing === f) { ed.firing = null; schedule(); } }, 2500);
    schedule();
  }
  async function del(name) {
    if (!(await lx.confirm(`DELETE ${name.toUpperCase()}?`, 'DELETE'))) return;
    const r = await lx.act(`/api/spaces/${ed.space}/looks/${name}/delete`);
    if (r && r.ok !== false) { lx.toast(`${name.toUpperCase()} DELETED`); await loadLook(null); }
    schedule();
  }
  function fixturesIn(g) {
    if (!ed.patch) return [];
    const set = new Set(groupAddrs(g));
    return (ed.patch.fixtures || []).filter(f => {
      const t = ed.patch.fixtureTypes?.[f[1]]; if (!t || t.params.length < 2) return false;
      for (let i = 0; i < t.footprint; i++) if (set.has(`${f[2]}/${f[3] + i}`)) return true;
      return false;
    });
  }
  // ---------- Edit Levels group layouts: FADERS (default), ROWS, GRID ----------
  // Groups are shown by area: TALENT, SET, FIXTURE TYPES, HOUSE, OTHER. A group's "area" in the station file wins;
  // otherwise it is guessed from its name. Eos groups split across universes ("... (universe 2)") show as one control.
  const LAYOUTS = [['chans', 'CHANNELS'], ['faders', 'FADERS'], ['rows', 'ROWS'], ['grid', 'GRID']];
  lx.editLayout = document.body?.dataset.edit || store.get('lx2.editLayout') || 'faders';
  if (!LAYOUTS.some(([id]) => id === lx.editLayout)) lx.editLayout = 'faders';
  const AREAS = [['house', /practical|work|house/i], ['talent', /(^|_|\s)ad(_|\s|$)|chair|talent|key|fill|back(?!ing)|boost|traffic|lamp/i],
    ['set', /set|led|chroma|cyc|backing|bg|spill|tape|rgb|scenic/i], ['types', /(^|\s)all_|400|quantum|lustr|maverick|astra|48s|fixture/i]];
  const AREA_LABEL = { talent: 'TALENT', set: 'SET', types: 'FIXTURE TYPES', house: 'HOUSE', other: 'OTHER' };
  const AREA_ORDER = ['talent', 'set', 'types', 'house', 'other'];
  function modelsByGroup() {
    if (ed.patch._models) return ed.patch._models;
    const at = {};
    for (const f of ed.patch.fixtures || []) { const t = ed.patch.fixtureTypes?.[f[1]]; if (!t) continue; for (let i = 0; i < (t.footprint || 1); i++) at[`${f[2]}/${f[3] + i}`] = String(t.model || f[1]).replace(/_/g, ' '); }
    const out = {};
    for (const g of Object.keys(ed.patch.groups || {})) out[g] = [...new Set(groupAddrs(g).map(k => at[k]).filter(Boolean))];
    return (ed.patch._models = out);
  }
  function entries(groups) {
    const M = modelsByGroup(), map = new Map();
    for (const g of groups) {
      const d = ed.patch.groups[g], label = d.label || g, norm = label.replace(/\s*\(universe \d+\)\s*$/i, '');
      const key = norm !== label ? `u:${norm}` : g;
      let e = map.get(key);
      if (!e) { e = { key, label: norm, ids: [], us: new Set(), n: 0, models: new Set() }; map.set(key, e); }
      e.ids.push(g); if (d.u != null) e.us.add(d.u); e.n += groupAddrs(g).length; (M[g] || []).forEach(m => e.models.add(m));
    }
    for (const e of map.values()) {
      const d = ed.patch.groups[e.ids[0]];
      e.area = d.area || (AREAS.find(([, re]) => re.test(`${e.ids[0]} ${e.label}`)) || ['other'])[0];
      e.meta = [[...e.us].map(u => `U${u}`).join('+'), `${e.n} CH`, [...e.models].slice(0, 2).join(', ') + (e.models.size > 2 ? ` +${e.models.size - 2}` : '')].filter(Boolean).join(' · ');
    }
    const list = [...map.values()].sort((a, b) => AREA_ORDER.indexOf(a.area) - AREA_ORDER.indexOf(b.area));
    list.forEach((e, i) => (e.num = i + 1));
    return list;
  }
  // GROUP n means the same group on every page: the numbering EDIT shows. Takes {groups, fixtures, fixtureTypes}.
  lx.groupCatalog = P => { const was = ed.patch; ed.patch = { groups: P?.groups || {}, fixtures: P?.fixtures || [], fixtureTypes: P?.fixtureTypes || P?.profiles || {} }; try { return entries(Object.keys(ed.patch.groups)); } finally { ed.patch = was; } };
  const byArea = list => AREA_ORDER.map(a => [a, list.filter(e => e.area === a)]).filter(([, l]) => l.length);
  const eLevel = (e, def = ed.def) => Math.round(e.ids.reduce((s, g) => s + groupLevel(g, def), 0) / e.ids.length);
  // ETC Eos data colours: red manual (changed, not recorded), blue up from the previous cue, green down,
  // magenta tracked (unchanged), grey default (nothing there).
  lx.eosClass = (cur, stored, prev) => cur !== stored ? 'd-man' : !cur && !prev ? 'd-def' : cur > prev ? 'd-up' : cur < prev ? 'd-down' : 'd-trk';
  const eCls = e => lx.eosClass(eLevel(e), eLevel(e, ed.base), eLevel(e, ed.prev));
  const EOS = ['d-man', 'd-up', 'd-down', 'd-trk', 'd-def'];
  const repaint = (e, ...els) => { const c = eCls(e); for (const el of els) { el.classList.remove(...EOS); el.classList.add(c); } markModified(); };
  const markModified = () => { const t = $('#edmod'); if (t) t.hidden = !ed.dirty; };
  const eSet = (e, v) => { for (const g of e.ids) setGroup(g, v); };
  const eSel = e => ed.gsel?.size ? ed.gsel.has(e.key) : e.ids.includes(ed.group);
  const pick = e => {
    ed.gsel ||= new Set();
    if (ed.gsel.has(e.key)) { ed.gsel.delete(e.key); if (e.ids.includes(ed.group)) ed.group = null; }
    else { ed.gsel.add(e.key); ed.group = e.ids[0]; }
    if (!ed.gsel.size) ed.group = null;
    else if (!ed.group) ed.group = [...ed.gsel].map(k => (ed.glist || []).find(x => x.key === k)?.ids[0]).find(Boolean) || e.ids[0];
    lx.cmdPut?.(lx.chLine(selCatalog().filter(x => ed.gsel.has(x.key)).map(x => x.num), 'GROUP'));
    schedule();
  };
  const clamp100 = v => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  // While a fader or level bar is held, the page is not redrawn under the finger.
  document.addEventListener('pointerup', () => { if (ed.drag) { ed.drag = false; schedule(); } });
  document.addEventListener('pointercancel', () => { if (ed.drag) { ed.drag = false; schedule(); } });
  const held = { onpointerdown: () => { ed.drag = true; } };

  const layouts = {
    // A: compact console faders in banks by area, like a desk's fader wing.
    faders: list => h('div', { class: 'efd' }, byArea(list).map(([a, l]) => h('div', { class: 'bank' },
      h('div', { class: 'hd' }, AREA_LABEL[a], h('span', { class: 'r' }, `${l.length}`)),
      h('div', { class: 'strip' }, l.map(e => {
        const v = eLevel(e);
        const num = h('input', { class: `val ${eCls(e)}`, type: 'number', min: 0, max: 100, value: v, onchange: ev => { eSet(e, clamp100(ev.target.value)); schedule(); } });
        return h('div', { class: 'fd' + (eSel(e) ? ' sel' : '') },
          num,
          h('div', { class: 'thr' }, h('i', { class: 'sc' }),
            h('input', { class: `v ${eCls(e)}`, type: 'range', min: 0, max: 100, value: v, 'aria-label': e.label, ...held,
              oninput: ev => { eSet(e, ev.target.value); num.value = ev.target.value; repaint(e, num, ev.target); },
              onwheel: ev => { ev.preventDefault(); const nv = clamp100(eLevel(e) + (ev.deltaY < 0 ? 1 : -1) * (ev.shiftKey ? 5 : 1)); eSet(e, nv); num.value = nv; ev.target.value = nv; repaint(e, num, ev.target); } })),
          h('button', { class: 'nm', title: `${e.label}\n${e.meta}`, onclick: () => pick(e) }, e.label));
      }))))),
    // B: numbered rows with a level bar, nudge keys and an Eos-style command line ("3 @ 50", "1 thru 4 @ full", "keys @ +10").
    rows: list => {
      const cl = h('input', { class: 'cl', placeholder: '3 @ 50 · 1 thru 4 @ FULL · KEYS @ +10', onkeydown: ev => { if (ev.key === 'Enter') { command(cl.value, list) && (cl.value = ''); } } });
      return h('div', { class: 'erw' },
        h('div', { class: 'cmd' }, h('span', { class: 'mut' }, 'CMD'), cl, h('button', { onclick: () => command(cl.value, list) && (cl.value = '') }, 'ENTER')),
        byArea(list).map(([a, l]) => h('div', { class: 'blk' }, h('div', { class: 'hd' }, AREA_LABEL[a]),
          l.map(e => {
            const v = eLevel(e);
            const fill = h('i', { class: eCls(e), style: { width: `${v}%` } }), val = h('input', { class: eCls(e), type: 'number', min: 0, max: 100, value: v, onchange: ev => { eSet(e, clamp100(ev.target.value)); schedule(); } });
            const setX = ev => { const r = ev.currentTarget.getBoundingClientRect(); const nv = clamp100((ev.clientX - r.left) / (r.width || 1) * 100); fill.style.width = `${nv}%`; val.value = nv; eSet(e, nv); repaint(e, fill, val); };
            const nudge = d => { eSet(e, clamp100(eLevel(e) + d)); schedule(); };
            return h('div', { class: 'rw' + (eSel(e) ? ' sel' : '') },
              h('span', { class: 'no' }, String(e.num)),
              h('button', { class: 'nm', title: e.ids.join(', '), onclick: () => pick(e) }, e.label),
              h('div', { class: 'lvl', onpointerdown: ev => { ed.drag = true; ev.currentTarget.setPointerCapture?.(ev.pointerId); setX(ev); }, onpointermove: ev => { if (ed.drag && ev.buttons) setX(ev); },
                onwheel: ev => { ev.preventDefault(); nudge((ev.deltaY < 0 ? 1 : -1) * (ev.shiftKey ? 5 : 1)); } }, fill),
              val,
              h('div', { class: 'nd' }, h('button', { onclick: () => nudge(-5) }, '−5'), h('button', { onclick: () => nudge(5) }, '+5'),
                h('button', { onclick: () => { eSet(e, 100); schedule(); } }, 'FL'), h('button', { onclick: () => { eSet(e, 0); schedule(); } }, '0')),
              h('span', { class: 'mt' }, e.meta));
          }))));
    },
    // C: numbered tiles by area and fixture type, an Eos-style keypad (the computer keyboard drives it too) and a level wheel.
    grid: list => {
      ed.glist = list;
      ed.gsel = new Set([...(ed.gsel || [])].filter(k => list.some(e => e.key === k)));
      const sel = list.filter(e => ed.gsel.has(e.key));
      const step = ed.fine ? 1 : 5;
      const avg = () => sel.length ? Math.round(sel.reduce((s, e) => s + eLevel(e), 0) / sel.length) : 0;
      const tiles = new Map();
      const kb = t => h('button', { 'data-k': t, class: (t === 'ENTER' ? 'on ' : '') + (/%/.test(t) ? 'w2 ' : '') + (ed.kpHit?.t === t && Date.now() - ed.kpHit.at < 180 ? 'hit' : ''), title: KEYNAME[t] ? `Keyboard: ${KEYNAME[t]}` : '', onclick: () => kpKey(t) },
        t === '-' ? '−' : t === '-%' ? '−%' : t === 'CLR' ? 'CLEAR' : t, KEYCAP[t] ? h('small', {}, KEYCAP[t]) : null);
      const avgEl = h('span', { class: 'r' }, sel.length ? `${avg()}%` : '');
      const knob = h('div', { class: 'knob', style: { transform: `rotate(${ed.wrot || 0}deg)` } });
      const wv = h('span', { class: 'wv' }, sel.length ? `${avg()}%` : 'SELECT', h('small', {}, ed.wsum ? `${ed.wsum > 0 ? '+' : ''}${ed.wsum}` : `${step}% / CLICK`));
      // One wheel click moves every selected group by the step; the knob turns and the readouts follow as it moves.
      const turn = (wel, n) => {
        if (!sel.length || !n) return;
        const d = n * step;
        for (const e of sel) { eSet(e, clamp100(eLevel(e) + d)); const t = tiles.get(e.key); if (t) { const v = eLevel(e); t.b.textContent = v; t.i.style.height = `${v}%`; repaint(e, t.b, t.i); } }
        ed.wrot = ((ed.wrot || 0) + n * 15) % 360; ed.wsum = (ed.wsum || 0) + d;
        knob.style.transform = `rotate(${ed.wrot}deg)`;
        wv.firstChild.textContent = `${avg()}%`; wv.lastChild.textContent = `${ed.wsum > 0 ? '+' : ''}${ed.wsum}`; avgEl.textContent = `${avg()}%`;
        wel.classList.add('turn');
        clearTimeout(ed.wt); ed.wt = setTimeout(() => { ed.wsum = 0; wel.classList.remove('turn'); if (!ed.drag) schedule(); }, 700);
      };
      lx.gridTurn = n => { const w = $('.egr .whl'); if (w) turn(w, n); };
      let wx = null;
      return h('div', { class: 'egr' },
        h('div', { class: 'areas' }, byArea(list).map(([a, l]) => h('div', { class: 'col2' }, h('div', { class: 'hd' }, AREA_LABEL[a], h('span', { class: 'r' }, `${l.length}`)),
          h('div', { class: 'tl' }, l.map(e => {
            const v = eLevel(e);
            const b = h('b', { class: eCls(e) }, `${v}`), fill = h('i', { class: eCls(e), style: { height: `${v}%` } });
            tiles.set(e.key, { b, i: fill });
            return h('button', { class: 'gt' + (ed.gsel.has(e.key) ? ' sel' : ''), title: e.meta,
              onclick: () => { ed.gsel.has(e.key) ? ed.gsel.delete(e.key) : ed.gsel.add(e.key); ed.group = ed.gsel.has(e.key) ? e.ids[0] : (sel.find(x => x !== e)?.ids[0] || null); schedule(); },
              onwheel: ev => { ev.preventDefault(); eSet(e, clamp100(v + (ev.deltaY < 0 ? 1 : -1) * step)); schedule(); } },
              h('span', { class: 'gl' }, h('em', {}, `${e.num}`), e.label), b, h('small', {}, [...e.models][0] || `${e.n} CH`), fill);
          }))))),
        h('div', { class: 'kp panel' },
          h('div', { class: 'hd' }, `${sel.length} SELECTED`, avgEl),
          h('div', { class: 'ent' + (kbFocus() ? '' : ' nofocus'), title: 'ETC Eos keyboard shortcuts work here: digits, A @, T Thru, F Full, O Out, = +, - −, Shift= +%, Shift- −%, Enter, Backspace Clear, Shift+Backspace clear line, Page Up Last, Page Down Next, Ctrl+L Select Last.' },
            (ed.kp || []).length ? ed.kp.map(t => t === '-' ? '−' : t === '-%' ? '−%' : t).join(' ') : sel.length ? '@ _' : '_',
            kbFocus() ? null : h('small', {}, 'CLICK HERE FOR KEYBOARD')),
          h('div', { class: 'pad4 kpad' }, ['7', '8', '9', 'THRU', '4', '5', '6', '@', '1', '2', '3', 'FULL', 'CLR', '0', '+', 'OUT', 'LAST', 'NEXT', '-', 'ENTER', '+%', '-%'].map(kb)),
          h('div', { class: 'seg fc' }, h('button', { class: ed.fine ? 'sel' : '', onclick: () => { ed.fine = true; store.set('lx2.wheelFine', 1); schedule(); } }, 'FINE 1%'),
            h('button', { class: ed.fine ? '' : 'sel', onclick: () => { ed.fine = false; store.set('lx2.wheelFine', 0); schedule(); } }, 'COARSE 5%')),
          h('div', { class: 'whl' + (sel.length ? '' : ' off'), title: 'Drag up/down or left/right, or scroll, to trim the selection. Arrow keys work too.',
            onpointerdown: ev => { if (!sel.length) return; ed.drag = true; wx = ev.clientX - ev.clientY; ev.currentTarget.setPointerCapture?.(ev.pointerId); },
            onpointermove: ev => { if (wx == null || !ev.buttons) return; const p = ev.clientX - ev.clientY, n = Math.trunc((p - wx) / 8); if (n) { wx += n * 8; turn(ev.currentTarget, n); } },
            onpointerup: () => { wx = null; },
            onwheel: ev => { ev.preventDefault(); turn(ev.currentTarget, ev.deltaY < 0 ? 1 : -1); } }, knob, wv),
          h('div', { class: 'row' }, h('button', { disabled: !sel.length, onclick: () => { ed.gsel.clear(); ed.group = null; schedule(); } }, 'CLEAR SELECTION'),
            h('button', { onclick: () => { for (const e of list) ed.gsel.add(e.key); schedule(); } }, 'ALL'))));
    },
  };
  // Grid keypad, Eos-style: [targets] @ [level] ENTER. Targets are tile numbers, "a THRU b", joined with + and taken out
  // with −; with no targets the selection is used. FULL and OUT finish the command at once, as on Eos.
  // Targets with no @ just select, as Eos selects channels. After @, "+ n" and "− n" trim up or down.
  ed.fine = store.get('lx2.wheelFine') === '1';
  // Keys as ETC's Eos Family hotkeys page lists them, shown on the keypad.
  const KEYCAP = { '@': 'A', THRU: 'T', FULL: 'F', OUT: 'O', '+': '=', '-': '-', '+%': '⇧=', '-%': '⇧-', CLR: '⌫', ENTER: '↵', LAST: 'PGUP', NEXT: 'PGDN' };
  const KEYNAME = { '@': 'A (or @ or *)', THRU: 'T', FULL: 'F', OUT: 'O', '+': '= (or +)', '-': '-', '+%': 'Shift =', '-%': 'Shift -', CLR: 'Backspace (Shift+Backspace clears the line)', ENTER: 'Enter', LAST: 'Page Up', NEXT: 'Page Down' };
  const PCT = 10; // what +% and −% move by
  const kbFocus = () => { try { return document.hasFocus(); } catch { return true; } };
  window.addEventListener('focus', () => { if (lx.page === 'edit') schedule(); });
  window.addEventListener('blur', () => { if (lx.page === 'edit') schedule(); });
  const selNums = () => (ed.glist || []).filter(e => ed.gsel?.has(e.key)).map(e => e.num);
  const selectNums = nums => { const list = ed.glist || []; const pick = list.filter(e => nums.includes(e.num)); if (!pick.length) return; ed.lastSel = [...(ed.gsel || [])]; ed.gsel = new Set(pick.map(e => e.key)); ed.group = pick[0].ids[0]; };
  function kpKey(t) {
    const k = ed.kp ||= [];
    ed.kpHit = { t, at: Date.now() }; setTimeout(schedule, 200);
    const last = k[k.length - 1];
    const n = (ed.glist || []).length;
    if (t === 'NEXT' || t === 'LAST') {
      // Eos Next / Last: step the selection to the following or previous number.
      const cur = selNums(), from = cur.length ? (t === 'NEXT' ? Math.max(...cur) : Math.min(...cur)) : 0;
      if (n) selectNums([(((from - 1 + (t === 'NEXT' ? 1 : -1)) % n) + n) % n + 1]);
      k.length = 0; schedule(); return;
    }
    if (t === 'SELLAST') { if (ed.lastSel) { const was = [...(ed.gsel || [])]; ed.gsel = new Set(ed.lastSel); ed.lastSel = was; } schedule(); return; }
    if (t === '+%' || t === '-%') { const i = k.indexOf('@'); if (i >= 0) k.length = i; k.push('@', t === '+%' ? '+' : '-', String(PCT)); runKp(); schedule(); return; }
    if (/^\d$/.test(t)) { if (/^\d+$/.test(last || '')) k[k.length - 1] = String(Number(last + t)).slice(0, 3); else k.push(t); }
    else if (t === 'CLR') k.pop();
    else if (t === 'CLRALL') k.length = 0;
    else if (t === 'ENTER') runKp();
    else if (t === 'FULL' || t === 'OUT') { const i = k.indexOf('@'); if (i < 0) k.push('@'); else k.length = i + 1; k.push(t); runKp(); }
    else if (t !== last || /^\d/.test(t)) k.push(t);
    schedule();
  }
  function runKp() {
    const k = ed.kp || [], list = ed.glist || []; ed.kp = [];
    if (!k.length) return;
    const at = k.indexOf('@'), left = at < 0 ? k : k.slice(0, at), right = at < 0 ? [] : k.slice(at + 1);
    let targets = new Set(list.filter(e => ed.gsel?.has(e.key)));
    if (left.length) {
      targets = new Set(); let op = '+';
      for (let i = 0; i < left.length; i++) {
        const t = left[i];
        if (t === '+' || t === '-') { op = t; continue; }
        if (!/^\d+$/.test(t)) continue;
        let lo = +t, hi = +t;
        if (left[i + 1] === 'THRU' && /^\d+$/.test(left[i + 2] || '')) { hi = +left[i + 2]; i += 2; }
        for (const e of list) if (e.num >= Math.min(lo, hi) && e.num <= Math.max(lo, hi)) op === '+' ? targets.add(e) : targets.delete(e);
      }
    }
    if (!targets.size) { lx.toast('NOTHING SELECTED', true); return; }
    const keys = [...targets].map(e => e.key);
    if (keys.join() !== [...(ed.gsel || [])].join()) ed.lastSel = [...(ed.gsel || [])];
    ed.gsel = new Set(keys); ed.group = [...targets][0].ids[0];
    if (at < 0) return;
    const r = right.join(' ');
    const m = r.match(/^(FULL|OUT|[+-]?\s*\d+)$/);
    if (!m) { lx.toast('LEVEL? TYPE @ 50, @ FULL OR @ + 10', true); return; }
    for (const e of targets) eSet(e, r === 'FULL' ? 100 : r === 'OUT' ? 0 : /^[+-]/.test(r) ? clamp100(eLevel(e) + Number(r.replace(/\s/g, ''))) : clamp100(r));
    lx.toast(`${targets.size} GROUP${targets.size > 1 ? 'S' : ''} @ ${r}`);
  }
  // The computer keyboard drives the grid keypad with the ETC Eos Family hotkeys (ETC's Hotkeys page):
  // digits, A/@/* At, T Thru, F Full, O Out, = or + plus, - minus, Shift = +%, Shift - −%, Enter, Backspace Clear,
  // Shift+Backspace or Ctrl+Alt+Backspace Clear Command Line, Page Up Last, Page Down Next, Ctrl+L Select Last.
  // Esc also clears the line, and the arrow keys turn the level wheel.
  lx.gridKey = ev => {
    const k = ev.key, ca = ev.ctrlKey && ev.altKey, plain = !ev.ctrlKey && !ev.metaKey && !ev.altKey;
    if (k === 'Backspace') return ev.shiftKey || ca ? 'CLRALL' : plain ? 'CLR' : null;
    if (ca && (k === '=' || k === '+')) return '+%';
    if (ca && (k === '-' || k === '_')) return '-%';
    if (ev.ctrlKey && !ev.altKey && (k === 'l' || k === 'L')) return 'SELLAST';
    if (!plain) return null;
    if (/^[0-9]$/.test(k)) return k;
    if (k === 'a' || k === 'A' || k === '@' || k === '*') return '@';
    if (k === 't' || k === 'T') return 'THRU';
    if (k === 'f' || k === 'F') return 'FULL';
    if (k === 'o' || k === 'O') return 'OUT';
    if (k === '=') return '+';
    if (k === '+') return ev.shiftKey && ev.code === 'Equal' ? '+%' : '+';
    if (k === '-') return '-';
    if (k === '_') return '-%';
    if (k === 'Enter') return 'ENTER';
    if (k === 'Escape') return 'CLRALL';
    if (k === 'PageUp') return 'LAST';
    if (k === 'PageDown') return 'NEXT';
    return null;
  };
  window.addEventListener('keydown', ev => {
    if (lx.page !== 'edit' || lx.editLayout !== 'grid' || !ed.glist) return;
    if (ev.target?.closest?.('input,select,textarea,[contenteditable]')) return;
    const t = lx.gridKey(ev);
    if (t) { ev.preventDefault(); ev.stopPropagation(); kpKey(t); return; }
    const n = !ev.ctrlKey && !ev.metaKey && !ev.altKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowDown' || ev.key === 'ArrowLeft' ? -1 : 0);
    if (n) { ev.preventDefault(); lx.gridTurn?.(n); }
  }, true);
  // Command line for layout B. Targets: row numbers, "a thru b", or words from a group name; "+" joins targets.
  function command(text, list) {
    const m = String(text).trim().match(/^(.+?)\s*(?:@|at)\s*(full|fl|out|[+-]?\d+)$/i);
    if (!m) { lx.toast('TYPE: TARGET @ LEVEL', true); return false; }
    const hit = new Set();
    for (const part of m[1].split(/\s*\+\s*/)) {
      const r = part.match(/^(\d+)\s*(?:thru|through|-)\s*(\d+)$/i);
      if (r) { for (let i = Math.min(+r[1], +r[2]); i <= Math.max(+r[1], +r[2]); i++) list.filter(e => e.num === i).forEach(e => hit.add(e)); }
      else if (/^\d+$/.test(part)) list.filter(e => e.num === +part).forEach(e => hit.add(e));
      else list.filter(e => e.label.toLowerCase().includes(part.toLowerCase())).forEach(e => hit.add(e));
    }
    if (!hit.size) { lx.toast('NO MATCHING GROUP', true); return false; }
    const w = m[2].toLowerCase();
    for (const e of hit) eSet(e, w === 'full' || w === 'fl' ? 100 : w === 'out' ? 0 : /^[+-]/.test(w) ? clamp100(eLevel(e) + Number(w)) : clamp100(w));
    lx.toast(`${hit.size} GROUP${hit.size > 1 ? 'S' : ''} @ ${w.toUpperCase()}`);
    schedule(); return true;
  }
  // CHANNELS: one tile per channel (fixture) by number. Level in Eos colours against the stored cue and the one before.
  // Click selects and puts CH n on the command line; Ctrl adds or removes one; Shift selects through. The bar moves the selection.
  function chanView() {
    const fx = [...(ed.patch?.fixtures || [])].sort((a, b) => a[0] - b[0]);
    ed.csel ||= new Set(); ed.cshow ||= 'all';
    const lv = f => chanLevel(f), base = f => chanLevel(f, ed.base), prev = f => chanLevel(f, ed.prev);
    const shown = fx.filter(f => ed.cshow === 'all' || (ed.cshow === 'active' ? lv(f) > 0 || base(f) > 0 : ed.csel.has(f[0])));
    const order = shown.map(f => f[0]), sel = fx.filter(f => ed.csel.has(f[0]));
    const line = lx.chLine(sel.map(f => f[0]));
    const lvs = sel.map(lv), lo = lvs.length ? Math.min(...lvs) : 0, hi = lvs.length ? Math.max(...lvs) : 0, mixed = lo !== hi;
    const click = (ch, ev) => { const r = lx.rangeClick(order, ed.csel, ed.canchor, ch, ev); ed.canchor = r.anchor; ed.csel = r.selected; lx.cmdPut?.(lx.chLine([...ed.csel])); schedule(); };
    const out = h('output', { class: 'mut' }, mixed ? '±0' : '');
    const slider = h('input', { type: 'range', min: mixed ? -100 : 0, max: 100, value: mixed ? 0 : lo, disabled: !sel.length, 'aria-label': mixed ? 'Move all by' : 'Level', ...held,
      oninput: ev => { if (mixed) { const d = +ev.target.value; out.textContent = (d > 0 ? '+' : d < 0 ? '−' : '±') + Math.abs(d); } else num.value = ev.target.value; },
      onchange: ev => { const v = +ev.target.value; if (mixed) { if (v) lx.cmdRun?.(`${line} AT ${v > 0 ? '+' : '-'}${Math.abs(v)}`); } else lx.cmdRun?.(`${line} AT ${v}`); } });
    const num = h('input', { type: 'number', min: 0, max: 100, value: mixed || !sel.length ? '' : lo, placeholder: 'AT', disabled: !sel.length, onchange: ev => { if (ev.target.value !== '') lx.cmdRun?.(`${line} AT ${Math.max(0, Math.min(100, +ev.target.value))}`); } });
    return h('div', { class: 'ech' },
      h('div', { class: 'echbar' },
        h('div', { class: 'seg' }, [['all', 'ALL'], ['active', 'ACTIVE'], ['sel', `SELECTED${sel.length ? ' ' + sel.length : ''}`]].map(([k, t]) => h('button', { class: ed.cshow === k ? 'sel' : '', onclick: () => { ed.cshow = k; schedule(); } }, t))),
        h('span', { class: 'echsel', title: line }, sel.length ? `${line} · ${mixed ? `${lo}–${hi}% · slider moves all by the same amount` : `${lo}%`}` : 'Click a channel, or type CH 101 THRU 105 below'),
        slider, mixed ? out : null, num,
        h('button', { disabled: !sel.length, onclick: () => lx.cmdRun?.(`${line} AT FULL`) }, 'FULL'),
        h('button', { disabled: !sel.length, onclick: () => lx.cmdRun?.(`${line} AT 0`) }, '0'),
        h('button', { disabled: !sel.length, title: 'Take these channels out of the cue', onclick: () => lx.cmdRun?.(`${line} AT`) }, 'OUT OF CUE'),
        h('button', { disabled: !sel.length, onclick: () => { ed.csel = new Set(); lx.cmdPut?.(''); schedule(); } }, 'CLEAR')),
      h('div', { class: 'echgrid' }, shown.length ? shown.map(f => {
        const v = lv(f), c = lx.eosClass(v, base(f), prev(f)), ch = f[0];
        return h('button', { class: `ct ${c}${ed.csel.has(ch) ? ' sel' : ''}`, title: `${ch} ${f[4] || ''}\n${ed.patch.fixtureTypes?.[f[1]]?.model || f[1]} · ${f[2]}/${f[3]}`,
          onmousedown: ev => { if (ev.shiftKey) ev.preventDefault(); }, onclick: ev => click(ch, ev),
          onwheel: ev => { if (!ed.csel.has(ch)) return; ev.preventDefault(); const d = (ev.deltaY < 0 ? 1 : -1) * (ev.shiftKey ? 5 : 1); lx.cmdRun?.(`${line} AT ${d > 0 ? '+' : '-'}${Math.abs(d)}`); } },
          h('b', {}, String(ch)), h('span', { class: 'lv' }, v ? String(v) : '·'), h('small', {}, f[4] || ''));
      }) : h('div', { class: 'dim' }, ed.cshow === 'active' ? 'NOTHING UP IN THIS CUE · TRY ALL' : 'NO CHANNELS')));
  }
  function groupArea(groups) {
    if (lx.editLayout === 'chans') return chanView();
    if (!groups.length) return h('div', { class: 'dim' }, 'NO GROUPS');
    const list = entries(groups);
    return h('div', { class: 'gctl' }, (layouts[lx.editLayout] || layouts.faders)(list));
  }
  function layoutSwitch() {
    return h('div', { class: 'seg' }, h('span', { class: 'mut' }, 'LAYOUT'), LAYOUTS.map(([id, l]) =>
      h('button', { class: lx.editLayout === id ? 'sel' : '', onclick: () => { lx.editLayout = id; store.set('lx2.editLayout', id); schedule(); } }, l)));
  }
  function paramBlock(fx) {
    return ed.group ? h('div', { class: 'fx', style: { marginTop: '12px' } },
          h('div', { class: 'hd' }, `PARAMETERS · ${(ed.patch.groups[ed.group].label || ed.group).toUpperCase()}`, h('span', { class: 'r' }, fx.length ? 'DMX 0-255' : 'INTENSITY ONLY')),
          fx.map(f => {
            const t = ed.patch.fixtureTypes[f[1]];
            return h('div', { class: 'f' }, h('div', {}, `${f[0]} ${f[4] || ''}`, h('span', { class: 'mut' }, `  ${t.model} · ${f[2]}/${f[3]}`)),
              t.params.map(([pn, off, size]) => {
                const k = `${f[2]}/${f[3] + off - 1}`;
                const cur = lx.dmx(ed.def.channels[k] ?? 0);
                const pc = lx.eosClass(cur, lx.dmx(ed.base.channels?.[k] ?? 0), lx.dmx(ed.prev?.channels?.[k] ?? 0));
                return h('div', { class: 'p' }, h('span', {}, pn + (size > 1 ? ' (16b)' : '')),
                  h('input', { type: 'number', class: pc, min: 0, max: 255, value: cur, onchange: e => { const d = Math.max(0, Math.min(255, Number(e.target.value) || 0)); ed.def.channels[k] = Math.round(d / 2.55 * 100) / 100; ed.dirty = true; pushPreview(); schedule(); } }),
                  h('span', { class: 'mut' }, k));
              }));
          })) : h('div', { class: 'mut', style: { marginTop: '10px', fontSize: '11px' } }, 'SELECT A GROUP FOR FIXTURE PARAMETERS');
  }
  // ---------- palettes in Edit: apply an intensity, colour or preset palette to the selected groups ----------
  // The look stores a reference ({group: {cp: "15"}}), so changing the palette later changes every look using it.
  const PK = [['ip', 'IP', 'INTENSITY'], ['cp', 'CP', 'COLOUR'], ['pr', 'PR', 'PRESET']];
  ed.palKind = 'cp';
  async function loadPalettes(id) { const r = await backend.call('GET', `/api/setup/${id}/rig`).catch(() => null); if (id === ed.palsFor) { ed.pals = r && r.palettes ? r.palettes : {}; ed.palRig = r && r.fixtures ? r : null; schedule(); } }
  // Does a palette hold values for any of these fixtures? (Eos palettes are often recorded for a few fixtures only.)
  const palFits = (p, fx, sel) => {
    if (p.groups?.length && sel?.length && !sel.some(g => p.groups.includes(g))) return false;
    return !fx || p.level != null || Object.keys(p.all || {}).length > 0 || fx.some(f => p.byType?.[f[1]] || p.byFixture?.[f[0]]);
  };
  (lx.onRig ||= []).push(m => { if (!ed.space || (m.space && m.space !== ed.space)) return; ed.palsFor = null; loadPatch(ed.space).then(schedule); });
  function selectedGroups(groups) {
    const list = ed.glist?.length ? ed.glist : entries(groups);
    if (ed.gsel?.size) return list.filter(e => ed.gsel.has(e.key)).flatMap(e => e.ids);
    if (!ed.group) return [];
    const e = list.find(x => x.ids.includes(ed.group));
    return e ? e.ids : [ed.group];
  }
  function selCatalog() { return entries(Object.keys(ed.patch?.groups || {})); }
  function selAction() {
    const rec = ed.rec || 'cue';
    if (rec === 'sub') return ed.subInhibit ? 'RECORD INHIBIT SUB' : 'RECORD SUB';
    if (rec === 'palette') return 'RECORD PALETTE';
    if (rec === 'preset') return 'RECORD PRESET';
    return 'RECORD CUE';
  }
  function applySelection(text) {
    const list = selCatalog();
    const valid = new Set((ed.patch?.fixtures || []).map(f => f[0]));
    const r = lx.parseSelection(text, list.map(e => ({ num: e.num, ids: e.ids, label: e.label })), valid);
    if (r.error) { lx.toast(r.error, true); return false; }
    ed.gsel = new Set(list.filter(e => e.ids.some(id => r.groups.includes(id))).map(e => e.key));
    ed.group = r.groups[0] || null;
    ed.except = new Set(r.except);
    ed.chans = new Set(r.plus);
    schedule();
    return true;
  }
  function selectionLine() {
    const list = selCatalog();
    const ids = selectedGroups(Object.keys(ed.patch?.groups || {}));
    const text = lx.formatSelection(list, { groupIds: ids, except: ed.except || [], plus: ed.chans || [], action: selAction() }) || 'NONE';
    const input = h('input', { class: 'cl', placeholder: 'GROUP 23 EXCEPT 8 12', title: 'Group number or name, then EXCEPT and the channels to leave out. + adds a channel. CLEAR empties the line.', onkeydown: ev => { if (ev.key === 'Enter') { applySelection(input.value); input.value = ''; } } });
    return h('div', { class: 'cmd selcmd' },
      h('span', { class: 'mut' }, 'SELECT'),
      h('span', { class: 'clread', title: text }, text),
      input,
      h('button', { onclick: () => { applySelection(input.value); input.value = ''; } }, 'ENTER'));
  }
  async function confirmOverwrite(label) {
    return lx.confirm(`RECORD OVER ${String(label).toUpperCase()}? THE STORED TARGET IS REPLACED.`, 'RECORD OVER');
  }
  function paletteStrip(groups) {
    if (ed.palsFor !== ed.space) { ed.palsFor = ed.space; ed.pals = null; loadPalettes(ed.space); }
    if (!ed.pals) return null;
    const kinds = PK.filter(([k]) => Object.keys(ed.pals[k] || {}).length);
    if (!kinds.length) return null;
    if (!kinds.some(([k]) => k === ed.palKind)) ed.palKind = kinds[0][0];
    const sel = selectedGroups(groups);
    const refs = ed.def.palettes || {};
    const cur = sel.map(g => refs[g]?.[ed.palKind]).filter(x => x != null);
    const apply = id => {
      if (!sel.length) return lx.toast('SELECT A GROUP FIRST', true);
      if (id != null) {
        const p = ed.pals[ed.palKind]?.[id];
        if (p?.groups?.length && !sel.some(g => p.groups.includes(g))) return lx.toast('THAT PALETTE IS FOR OTHER GROUPS', true);
      }
      ed.def.palettes = { ...(ed.def.palettes || {}) };
      for (const g of sel) {
        const r = { ...(ed.def.palettes[g] || {}) };
        if (id == null) delete r[ed.palKind]; else r[ed.palKind] = id;
        if (Object.keys(r).length) ed.def.palettes[g] = r; else delete ed.def.palettes[g];
      }
      ed.dirty = true; pushPreview(); schedule(); markModified();
    };
    const list = Object.entries(ed.pals[ed.palKind] || {}).sort((a, b) => Number(a[0]) - Number(b[0]));
    const chs = new Set(sel.flatMap(g => ed.palRig?.groups?.[g]?.fixtures || []));
    const fx = sel.length && ed.palRig ? ed.palRig.fixtures.filter(f => chs.has(f[0])) : null;
    const used = Object.entries(refs).filter(([, r]) => r && Object.keys(r).length);
    return h('div', { class: 'palstrip' },
      h('div', { class: 'hd' }, 'PALETTES', h('span', { class: 'r' }, sel.length ? `→ ${sel.map(g => (ed.patch?.groups?.[g]?.label || g)).join(', ').toUpperCase()}` : 'SELECT A GROUP')),
      h('div', { class: 'row' }, h('div', { class: 'seg' }, kinds.map(([k, s]) => h('button', { class: ed.palKind === k ? 'sel' : '', onclick: () => { ed.palKind = k; schedule(); } }, s))),
        h('button', { disabled: !cur.length, onclick: () => apply(null) }, `CLEAR ${PK.find(x => x[0] === ed.palKind)[1]}`)),
      h('div', { class: 'pals' }, list.map(([id, p]) => h('button', { class: (cur.includes(id) ? 'sel' : '') + (palFits(p, fx, sel) ? '' : ' na'), title: palFits(p, fx, sel) ? (p.groups?.length ? `${p.label || ''} · ${p.groups.join(', ')}` : p.label) : `${p.label || ''}: no values for these fixtures`, onclick: () => apply(id) },
        h('b', {}, `${PK.find(x => x[0] === ed.palKind)[1]} ${id}`), h('span', {}, p.label || '')))),
      used.length ? h('div', { class: 'mut', style: { fontSize: '11px', marginTop: '6px' } }, 'IN THIS LOOK: ', used.map(([g, r]) => `${(ed.patch?.groups?.[g]?.label || g).toUpperCase()} ${Object.entries(r).map(([k, v]) => `${k.toUpperCase()} ${v}`).join(' ')}`).join(' · ')) : null);
  }
  lx.addPage('edit', 'EDIT', (root) => {
    if (!ed.space) { ed.space = lx.studio.id; loadPatch(ed.space).then(() => loadLook(lx.studio.look && lx.studio.look !== 'off' ? lx.studio.look : null)).then(schedule); }
    const S = lx.space(ed.space);
    if (!ed.def) { root.replaceChildren(h('div', { class: 'pad dim' }, 'LOADING…')); return; }
    if (ed.drag) return;
    const looks = S.looks;
    const groups = Object.keys(ed.patch?.groups || {});
    if (ed.group && !groups.includes(ed.group)) ed.group = null;
    const fx = ed.group ? fixturesIn(ed.group) : [];
    const lk = looks.find(l => l.name === ed.look);
    // On-air edit lock: the controller ends a preview when the space goes on air and refuses a new one.
    if (S.onAir && ed.preview) ed.preview = false;
    const held = (S.held || []).find(x => x.look === ed.look);
    const sel = h('select', { onchange: async e => { if (ed.preview) await setPreview(false); ed.space = e.target.value; ed.group = null; await loadPatch(ed.space); await loadLook(null); schedule(); } },
      lx.state.spaces.map(s => h('option', { value: s.id, selected: s.id === ed.space }, s.name)));
    const nm = h('input', { placeholder: 'name', size: 12 }), lb = h('input', { placeholder: 'label', size: 14 }), fd = h('input', { type: 'number', value: ed.def.fade ?? 3, min: 0, max: 60, step: 0.5, style: { width: '60px' } });
    const ly = S.sections ? h('select', {}, h('option', { value: '' }, '—'), Object.entries(S.sections).map(([k, v]) => h('option', { value: k === 'dayparts' ? 'talent' : 'scenic' }, v))) : null;
    root.replaceChildren(h('div', { class: 'edit' },
      h('div', { class: 'col' },
        h('div', { class: 'hd' }, 'SPACE'), sel,
        h('div', { class: 'hd', style: { marginTop: '12px' } }, 'LOOKS', h('span', { class: 'r' }, `${looks.length}`)),
        h('div', { class: 'lklist' },
          h('button', { class: !ed.look ? 'sel' : '', onclick: () => loadLook(null).then(schedule) }, h('span', {}, '+ NEW'), h('span', { class: 'mut' }, '')),
          looks.map(l => h('button', { class: ed.look === l.name ? 'sel' : '', onclick: () => loadLook(l.name).then(schedule) },
            h('span', {}, l.label,
              S.look === l.name || S.stack?.includes(l.name) ? h('span', { class: 'tag live', style: { marginLeft: '6px' } }, S.fading && S.look === l.name ? 'FADING' : 'LIVE') : null),
            h('span', { class: 'mut' }, [(S.held || []).some(x => x.look === l.name) ? 'HELD ' : '', l.layer ? l.layer.slice(0, 3).toUpperCase() + ' ' : '', l.recorded ? `REC v${l.version}` : `v${l.version}`].join('')))))),
      h('div', { class: 'col' },
        h('div', { class: 'hd' }, ed.look ? `${(lk?.label || ed.look).toUpperCase()}` : 'NEW LOOK', h('span', { id: 'edmod', class: 'tag man', hidden: !ed.dirty, title: 'Manual data: changed here, not recorded yet' }, 'MANUAL'),
          ed.preview ? h('span', { class: 'tag prev', title: 'Your unrecorded levels are on output now' }, 'PREVIEW ON OUTPUT')
            : h('span', { class: 'tag', title: 'Edits stay off output until PREVIEW, UPDATE on a live look (off air), or FIRE' }, 'BLIND'),
          ed.look && (S.look === ed.look || S.stack?.includes(ed.look)) ? h('span', { class: 'tag live', title: 'This look is on output' }, S.fading && S.look === ed.look ? 'FADING' : `LIVE v${lk?.version ?? ''}`) : null,
          held ? h('span', { class: 'tag warn', title: `Output still has v${held.onOutput}; v${held.saved} goes out when the look is fired` }, `HELD v${held.onOutput} ON OUTPUT`) : null,
          h('span', { class: 'r' }, `${Object.keys(ed.def.channels).length} ADDR · ${groups.length} GROUPS`)),
        h('div', { class: 'row', style: { marginBottom: '10px' } },
          h('button', { class: ed.preview ? 'on' : '', disabled: S.onAir && !ed.preview, title: S.onAir ? 'On air: Edit changes stay off output until you fire the look' : '', onclick: () => setPreview(!ed.preview) }, S.onAir ? 'PREVIEW LOCKED' : ed.preview ? 'PREVIEW OFF' : 'PREVIEW'),
          h('button', { disabled: !ed.dirty, onclick: () => { ed.def = JSON.parse(JSON.stringify(ed.base)); ed.def.channels ||= {}; ed.def.groups ||= {}; ed.dirty = false; pushPreview(); schedule(); } }, 'REVERT'),
          ed.look ? h('button', { id: 'firebtn', class: `fire${ed.firing ? ' ' + ed.firing.state : ''}${S.onAir ? ' air' : ''}`, title: S.onAir ? 'On air: asks first, then sends the recorded look to output' : 'Send the recorded look to output with its fade',
            disabled: ed.firing?.state === 'arm', onclick: () => fireEdit(S, lk, fd.value) }, ed.firing?.state === 'arm' ? 'FIRING…' : ed.firing?.state === 'fade' ? 'FADING' : S.onAir ? 'FIRE ON AIR' : 'FIRE') : null,
          S.onAir ? h('span', { class: 'tag air', title: 'Saves are kept, but output keeps the fired version until the look is fired again' }, 'ON AIR · EDIT LOCKED') : null,
          layoutSwitch()),
        ed.look && ed.firing && ed.firing.look === ed.look ? h('div', { id: 'fbar', class: `fbar ${ed.firing.state}` }, h('i', { style: { width: `${(fireP(ed.firing) * 100).toFixed(1)}%` } }),
          h('span', {}, ed.firing.state === 'arm' ? 'FIRING…' : ed.firing.state === 'done' ? `LIVE v${ed.firing.version ?? ''}` : 'FADING')) : null,
        h('div', { class: 'ehint' }, h('b', {}, 'BLIND'), ' edits stay off the stage · ', h('b', {}, 'PREVIEW'), ' the same edits on output, off air only · ', h('b', {}, 'RECORD'), ' writes the editor to a cue, submaster, palette or preset'),
        selectionLine(),
        groupArea(groups), paletteStrip(groups), paramBlock(fx)),
      h('div', { class: 'col' },
        h('div', { class: 'panel form' },
          h('div', { class: 'hd' }, 'RECORD'),
          h('div', { class: 'seg' }, [['cue', 'CUE'], ['sub', 'SUB'], ['palette', 'PALETTE'], ['preset', 'PRESET']].map(([k, t]) =>
            h('button', { class: (ed.rec || 'cue') === k ? 'sel' : '', onclick: () => { ed.rec = k; schedule(); } }, t))),
          chanPick(),
          (ed.rec || 'cue') === 'cue' ? h('div', { class: 'form' },
            h('label', {}, 'NAME', nm), h('label', {}, 'LABEL', lb), h('label', {}, 'FADE s', fd), ly ? h('label', {}, 'LAYER', ly) : null,
            h('div', { class: 'stickygo' }, h('button', { class: 'on', onclick: async () => {
              const n = nm.value.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_');
              if (!n) return lx.toast('NAME REQUIRED', true);
              const had = looks.find(l => l.name === n);
              if (had && !(await confirmOverwrite(had.label || n))) return;
              save(n, { label: lb.value.trim() || had?.label || n, fade: Number(fd.value) || 0, ...(ly?.value ? { layer: ly.value } : {}), ...cueSlice() });
            } }, 'RECORD CUE'))) : null,
          (ed.rec || 'cue') === 'sub' ? h('div', { class: 'form' },
            h('label', {}, 'LABEL', lb),
            h('div', { class: 'seg' }, [['add', 'ADD'], ['inh', 'INHIBIT']].map(([k, t]) => h('button', { class: (ed.subInhibit ? k === 'inh' : k === 'add') ? 'sel' : '', onclick: () => { ed.subInhibit = k === 'inh'; schedule(); } }, t))),
            h('div', { class: 'note' }, ed.subInhibit ? 'Inhibitive sub of the selected groups and channels. The fader comes up at full.' : 'Additive sub at the levels in this editor. Priority 8, HTP. The fader stays down until you raise it on SUBS.'),
            h('div', { class: 'stickygo' }, h('button', { class: 'on', onclick: () => recordTarget('sub', { label: lb.value.trim() || 'Sub', inhibit: !!ed.subInhibit }) }, 'RECORD SUBMASTER'))) : null,
          (ed.rec || 'cue') === 'palette' || ed.rec === 'preset' ? h('div', { class: 'form' },
            h('label', {}, 'LABEL', lb),
            ed.rec === 'palette' ? h('div', { class: 'seg' }, [['cp', 'COLOUR'], ['ip', 'INTENSITY']].map(([k, t]) =>
              h('button', { class: (ed.palRec || 'cp') === k ? 'sel' : '', onclick: () => { ed.palRec = k; schedule(); } }, t))) : null,
            h('div', { class: 'note' }, ed.rec === 'preset'
              ? 'A preset stores the parameters of the selected groups and channels. A fixture picked on its own is stored on that channel.'
              : 'A colour palette stores each fixture type in the selection, and any one unit that is off from its type. A channel picked on its own is stored on that fixture.'),
            h('div', { class: 'stickygo' }, h('button', { class: 'on', onclick: () => recordTarget(ed.rec === 'preset' ? 'preset' : 'palette', { label: lb.value.trim() || (ed.rec === 'preset' ? 'Preset' : '5600'), kind: ed.palRec || 'cp' }) }, ed.rec === 'preset' ? 'RECORD PRESET' : 'RECORD PALETTE'))) : null),
        ed.look ? h('div', { class: 'panel form', style: { marginTop: '10px' } },
          h('div', { class: 'hd' }, ed.look.toUpperCase(), h('span', { class: 'r', title: 'Playback priority and intensity merge: change them on PLAYBACK' }, `P${lk?.priority ?? 5} ${(lk?.intensity || 'ltp').toUpperCase()}`)),
          h('button', { disabled: !ed.dirty, onclick: async () => { if (await confirmOverwrite(lk?.label || ed.look)) save(ed.look, { fade: Number(fd.value) || 0 }); } }, 'UPDATE'),
          lk?.recorded ? h('button', { class: 'danger', onclick: () => del(ed.look) }, 'DELETE') : h('div', { class: 'mut', style: { fontSize: '11px' } }, 'STATION FILE LOOK. UPDATE ONLY.')) : null,
        ed.look ? h('div', { class: 'panel', style: { marginTop: '10px' } },
          h('div', { class: 'hd' }, 'HISTORY'),
          !ed.hist ? h('div', { class: 'mut' }, '…') : h('table', { class: 't' }, h('tbody', {}, (ed.hist.versions || []).slice().reverse().map(x => ({ ...x, version: x.version ?? x.v })).map(v =>
            h('tr', {}, h('td', {}, `v${v.version}`), h('td', { class: 'dim', title: v.at || '' }, (v.by || '') + (v.note ? ` · ${v.note}` : '')),
              h('td', {}, v.version === ed.hist.current ? h('span', { class: 'tag live' }, 'CUR') : h('button', { style: { padding: '3px 8px' }, onclick: async () => {
                if (await lx.confirm(`ROLL ${ed.look.toUpperCase()} BACK TO v${v.version}?`, 'ROLLBACK')) { await lx.act(`/api/spaces/${ed.space}/looks/${ed.look}/rollback`, { version: v.version }); await loadLook(ed.look); schedule(); }
              } }, 'ROLLBACK'))))))) : null)));
  });
  pages.edit.leave = () => { if (ed.preview) setPreview(false); };

  // ---------- sACN live view ----------
  const sa = { u: null, data: {}, labels: {}, patchFor: null, t: 0, unit: store.get('lx2.sacnUnit') === 'pct' ? 'pct' : 'dmx' };
  const sacnNum = v => sa.unit === 'pct' ? Math.round(v / 2.55) : v;
  async function sacnPoll() {
    if (lx.page !== 'sacn') return;
    try {
      const r = await backend.call('GET', '/api/levels?universes=1');
      for (const [u, o] of Object.entries(r.universes || {})) { const b = atob(o.data); const a = new Uint8Array(512); for (let i = 0; i < b.length && i < 512; i++) a[i] = b.charCodeAt(i); sa.data[u] = { a, pri: o.priority }; }
      paintDmx();
    } catch {}
    setTimeout(sacnPoll, 250);
  }
  async function sacnLabels() {
    for (const S of lx.state.spaces) {
      const p = await backend.call('GET', `/api/spaces/${S.id}/patch`).catch(() => null); if (!p) continue;
      for (const [g, d] of Object.entries(p.groups || {})) for (const a of d.ch || []) sa.labels[`${d.u}/${a}`] ??= `${S.name} · ${d.label || g}`;
      for (const f of p.fixtures || []) { const t = p.fixtureTypes?.[f[1]]; if (!t) continue; for (const [pn, off] of t.params) sa.labels[`${f[2]}/${f[3] + off - 1}`] = `${S.name} · ${f[0]} ${f[4] || ''} · ${pn}`; }
    }
  }
  function paintDmx() {
    const g = $('#dmx'); if (!g) return; const d = sa.data[sa.u]; if (!d) return;
    const cells = g.children;
    for (let i = 0; i < 512; i++) { const v = d.a[i]; const c = cells[i]; c.lastChild.textContent = v ? String(sacnNum(v)) : ''; c.className = lx.liveClass(`${sa.u}/${i + 1}`, v); c.style.setProperty('--a', v ? (0.12 + v / 255 * 0.5).toFixed(2) : 0); }
    const pi = $('#upri'); if (pi) pi.textContent = `PRIORITY ${d.pri ?? '—'}`;
  }
  lx.addPage('sacn', 'sACN', (root) => {
    const us = [...new Set(lx.state.spaces.flatMap(s => lx.levels?.[s.id]?.universes || []))];
    const all = Object.keys(sa.data).length ? Object.keys(sa.data).map(Number).sort((a, b) => a - b) : us;
    if (sa.u == null || !all.includes(Number(sa.u))) sa.u = all[0] ?? 1;
    if (!sa.patchFor) { sa.patchFor = 1; sacnLabels(); }
    if (root.dataset.u !== String(sa.u) || root.dataset.n !== String(all.length) || root.dataset.unit !== sa.unit) {
      root.dataset.u = sa.u; root.dataset.n = all.length; root.dataset.unit = sa.unit;
      const info = h('div', { class: 'dim m', id: 'hover', style: { minHeight: '18px', margin: '8px 0', fontSize: '12px' } }, 'HOVER AN ADDRESS');
      const unitBtn = h('button', { class: sa.unit === 'pct' ? 'sel' : '', title: 'Show each address as DMX 0-255 or as percent 0-100', onclick: () => { sa.unit = sa.unit === 'pct' ? 'dmx' : 'pct'; store.set('lx2.sacnUnit', sa.unit); render(true); } }, sa.unit === 'pct' ? '0-100' : '0-255');
      root.replaceChildren(h('div', { class: 'pad' },
        h('div', { class: 'hd' }, 'sACN OUTPUT', h('span', { class: 'r' }, unitBtn, ' ', h('span', { id: 'upri' }, ''))),
        h('div', { class: 'utabs' }, all.map(u => h('button', { class: String(u) === String(sa.u) ? 'sel' : '', onclick: () => { sa.u = u; render(true); } }, `U${u}`))),
        info,
        h('div', { class: 'dmx', id: 'dmx' }, Array.from({ length: 512 }, (_, i) => h('div', {
          onmouseenter: () => { const k = `${sa.u}/${i + 1}`; const v = sa.data[sa.u]?.a[i] ?? 0; const pct = Math.round(v / 2.55); info.textContent = `${k}  ${sa.unit === 'pct' ? pct + '%' : v}  (${sa.unit === 'pct' ? v : pct + '%'})  ${sa.labels[k] || 'UNPATCHED'}`; },
        }, String(i + 1), h('b', {}, ''))))));
      if (!sa.t) { sa.t = 1; sacnPoll().finally(() => (sa.t = 0)); }
      paintDmx();
    }
  });

  // ---------- SETUP (read only) ----------
  // ---------- SETUP > CONFIG ----------
  // Station facts and spaces are live. TRIGGERS is the editor for what a RossTalk line, a GPI, a CC button or a
  // contact closure does. Saving stores the whole map as a Setup edit (it goes to the peer); RESET goes back to the
  // station file. TEST sends the same line or closure the PCR would.
  let cfg = null;
  let C = null; // {el, st, sp, tp, key, kind, draft, fired, open}
  const KINDS = [['rosstalk', 'ROSSTALK'], ['gpi', 'GPI'], ['cc', 'CC'], ['closures', 'CLOSURES']];
  const ATYPES = [['look', 'FIRE LOOK'], ['chase', 'RUN HIT'], ['stopChase', 'STOP HIT'], ['list', 'CUE LIST'], ['onair', 'ON AIR'], ['panic', 'WORK LIGHT'], ['release', 'RELEASE'], ['rundown', 'RUNDOWN'], ['raw', 'JSON']];
  const atype = a => !a || typeof a !== 'object' ? 'look' : a.rundown ? 'rundown' : a.list != null ? 'list' : a.panic ? 'panic' : a.release ? 'release'
    : 'onair' in a ? 'onair' : 'chase' in a ? 'chase' : a.stopChase ? 'stopChase' : 'look' in a ? 'look' : 'raw';
  const sendLine = (kind, k) => kind === 'rosstalk' ? k : kind === 'gpi' ? `GPI ${k}` : kind === 'cc' ? `CC ${k}` : `CLOSE ${k}`;
  const logInput = (kind, k) => kind === 'closures' ? `Closure ${k} close` : `RossTalk "${sendLine(kind, k)}"`;
  const toDraft = t => Object.fromEntries(KINDS.map(([k]) => [k, Object.entries(t?.[k] || {}).filter(([x]) => !x.startsWith('_')).map(([key, a]) => ({ key, a: structuredClone(a) }))]));
  const fromDraft = d => Object.fromEntries(KINDS.map(([k]) => [k, Object.fromEntries(d[k].filter(r => r.key.trim()).map(r => [r.key.trim(), r.a]))]).filter(([, m]) => Object.keys(m).length));
  const clean = t => fromDraft(toDraft(t));
  const loadFired = async () => {
    const log = await backend.call('GET', '/api/triggers?n=300').catch(() => []);
    if (!C) return;
    C.fired = {}; for (const e of Array.isArray(log) ? log : []) if (!(e.input in C.fired)) C.fired[e.input] = e;
    drawT();
  };
  const loadCfg = () => backend.call('GET', '/api/config').then(c => { cfg = c; schedule(); });
  const ago = t => { const d = new Date(t), now = new Date(); return d.toDateString() === now.toDateString() ? d.toLocaleTimeString([], { hour12: false }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };

  function actionEditor(row, slot = 'a') {
    const a = row[slot] || (row[slot] = {});
    const spaces = lx.state?.spaces || [];
    const ty = atype(a);
    const S = spaces.find(s => s.id === a.space) || null;
    const set = (patch, redraw) => { Object.assign(a, patch); for (const k of Object.keys(a)) if (a[k] === '' || a[k] == null) delete a[k]; dirty(); if (redraw) drawT(); };
    const sel = (val, opts, on, attrs = {}) => h('select', { ...attrs, onchange: e => on(e.target.value) },
      opts.map(([v, t]) => h('option', { value: v, selected: String(v) === String(val ?? '') }, t)),
      val != null && val !== '' && !opts.some(([v]) => String(v) === String(val)) ? h('option', { value: val, selected: true }, `${val} (missing)`) : null);
    const spaceOpts = (all, none) => [...(none ? [['', none]] : []), ...(all ? [['all', 'ALL SPACES']] : []), ...spaces.map(s => [s.id, s.name.toUpperCase()])];
    const typeSel = sel(ty, ATYPES, v => {
      const sp = a.space || a.panic || a.release || spaces[0]?.id || '';
      for (const k of Object.keys(a)) delete a[k];
      const sp1 = sp === 'all' ? spaces[0]?.id || '' : sp;
      Object.assign(a, v === 'look' ? { space: sp1, look: '' } : v === 'chase' ? { space: sp1, chase: '' } : v === 'stopChase' ? { space: sp1, stopChase: true }
        : v === 'onair' ? { space: sp1, onair: true } : v === 'panic' ? { panic: sp } : v === 'release' ? { release: sp } : v === 'list' ? { list: '' }
        : v === 'rundown' ? { rundown: 'go' } : {});
      dirty(); drawT();
    }, { class: 'ty' });
    let f = [];
    if (ty === 'look') f = [sel(a.space, spaceOpts(), v => set({ space: v, look: '' }, true)), sel(a.look, [['', '— look —'], ...(S?.looks || []).map(l => [l.name, l.label])], v => set({ look: v }))];
    else if (ty === 'chase') f = [sel(a.space, spaceOpts(), v => set({ space: v, chase: '' }, true)), sel(a.chase, [['', '— hit —'], ...(S?.hits || []).map(c => [c.name, c.label])], v => set({ chase: v }))];
    else if (ty === 'stopChase') f = [sel(a.space, spaceOpts(), v => set({ space: v }))];
    else if (ty === 'onair') f = [sel(a.space, spaceOpts(), v => set({ space: v })), sel(a.onair ? '1' : '0', [['1', 'ON AIR'], ['0', 'OFF AIR']], v => set({ onair: v === '1' }))];
    else if (ty === 'panic') f = [sel(a.panic, spaceOpts(true), v => set({ panic: v }))];
    else if (ty === 'release') f = [sel(a.release, spaceOpts(true), v => set({ release: v }))];
    else if (ty === 'list') {
      const LS = spaces.find(s => s.id === (a.space || lx.studio?.id))?.lists || [];
      const verb = a.cue != null ? 'goto' : a.verb || 'go';
      f = [sel(a.space, spaceOpts(false, 'STUDIO'), v => set({ space: v, list: '' }, true)),
        sel(a.list, [['', '— list —'], ...LS.map(L => [L.id, `${L.id}${L.label ? ` · ${L.label}` : ''}`])], v => set({ list: v })),
        sel(verb, [['go', 'GO'], ['back', 'BACK'], ['hold', 'HOLD'], ['release', 'RELEASE'], ['goto', 'GOTO']], v => { if (v === 'goto') set({ verb: null, cue: a.cue ?? '1' }, true); else { delete a.cue; set({ verb: v === 'go' ? null : v }, true); } }),
        verb === 'goto' ? h('input', { class: 'sm', placeholder: 'CUE', value: a.cue ?? '', oninput: e => { a.cue = e.target.value; dirty(); } }) : null,
        h('input', { class: 'sm', placeholder: 'TIME', value: a.time ?? '', oninput: e => set({ time: e.target.value === '' ? null : Number(e.target.value) }) })];
    } else if (ty === 'rundown') f = [sel(a.rundown, [['go', 'GO'], ['next', 'NEXT'], ['back', 'BACK'], ['cue', 'CUE ROW']], v => set({ rundown: v, row: v === 'go' || v === 'cue' ? a.row : null }, true)),
      a.rundown === 'go' || a.rundown === 'cue' ? h('input', { class: 'sm', placeholder: 'ROW', value: a.row ?? '', oninput: e => set({ row: e.target.value === '' ? null : Number(e.target.value) }) }) : null];
    else {
      const inp = h('input', { class: 'raw', value: JSON.stringify(a), spellcheck: false, oninput: e => {
        try { const v = JSON.parse(e.target.value); if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0; for (const k of Object.keys(a)) delete a[k]; Object.assign(a, v); inp.classList.remove('bad'); dirty(); } catch { inp.classList.add('bad'); }
      } });
      f = [inp];
    }
    return h('div', { class: 'act' }, typeSel, ...f);
  }

  function dirty() {
    if (!C) return;
    const now = JSON.stringify(fromDraft(C.draft)), was = JSON.stringify(clean(cfg?.triggers));
    C.isDirty = now !== was;
    const keys = new Map();
    for (const r of C.draft[C.kind]) { const k = r.key.trim(); keys.set(k, (keys.get(k) || 0) + 1); }
    C.tp.querySelectorAll('tr[data-i]').forEach(tr => {
      const r = C.draft[C.kind][+tr.dataset.i], k = r?.key.trim();
      tr.classList.toggle('dup', !!k && keys.get(k) > 1);
      const s = tr.querySelector('.send code'); if (s) s.textContent = k ? sendLine(C.kind, k) : '';
    });
    const bar = C.tp.querySelector('.tbar'); if (bar) bar.classList.toggle('dirty', C.isDirty);
    for (const b of C.tp.querySelectorAll('[data-need-dirty]')) b.disabled = !C.isDirty;
  }

  async function saveT() {
    const map = fromDraft(C.draft);
    const dup = KINDS.find(([k]) => new Set(C.draft[k].map(r => r.key.trim()).filter(Boolean)).size !== C.draft[k].filter(r => r.key.trim()).length);
    if (dup) return lx.toast(`TWO ${dup[1]} ROWS HAVE THE SAME KEY`, true);
    const need = { look: 'look', chase: 'chase', list: 'list' };
    for (const [k, t] of KINDS) for (const r of C.draft[k]) for (const a of [r.a, r.a.onOpen].filter(Boolean)) {
      const f = need[atype(a)];
      if (r.key.trim() && f && !String(a[f] ?? '').trim()) { C.kind = k; drawT(); return lx.toast(`${t} ${r.key.trim()} NEEDS A ${f.toUpperCase()}`, true); }
    }
    const r = await backend.call('POST', '/api/config/triggers', { triggers: map }).catch(e => ({ ok: false, message: e.message }));
    if (r?.ok === false || r?.error) return lx.toast(String(r.message || r.error || 'REFUSED').toUpperCase(), true);
    lx.toast('TRIGGERS SAVED · PEER UPDATED');
    C.key = null; loadCfg();
  }

  async function testRow(kind, r) {
    const k = r.key.trim(); if (!k) return;
    const line = sendLine(kind, k);
    const saved = JSON.stringify(clean(cfg?.triggers)?.[kind]?.[k]) === JSON.stringify(r.a);
    if (!await lx.confirm(`TEST ${kind === 'closures' ? `CLOSURE ${k}` : `"${line}"`}? IT RUNS ON THE STAGE NOW${saved ? '' : ', AS SAVED (THIS ROW HAS UNSAVED CHANGES)'}.`, 'TEST', false)) return;
    const res = kind === 'closures' ? await backend.call('POST', `/api/closure/${encodeURIComponent(k)}`, { state: 'close', by: 'setup test' }).catch(e => ({ ok: false, message: e.message }))
      : await backend.call('POST', '/api/rosstalk', { text: line, by: 'setup test' }).catch(e => ({ ok: false, message: e.message }));
    lx.toast(res?.ok === false ? String(res.message || 'FAILED').toUpperCase() : `${line} · OK`, res?.ok === false);
    setTimeout(loadFired, 300);
  }

  function drawT() {
    if (!C || !cfg?.triggers || !C.draft || !C.tp.isConnected) return;
    const kind = C.kind, rows = C.draft[kind];
    const from = cfg.triggersFrom || 'station';
    const tabs = h('div', { class: 'seg ttabs' }, KINDS.map(([k, t]) => h('button', { class: k === kind ? 'sel' : '', onclick: () => { C.kind = k; drawT(); } }, `${t} ${C.draft[k].length}`)));
    const keyPh = { rosstalk: 'macro on STUDIO_A-…', gpi: '1', cc: '1/1/1', closures: '1' }[kind];
    const keyHd = { rosstalk: 'ROSSTALK STRING', gpi: 'GPI', cc: 'BANK/PAGE/BTN', closures: 'CLOSURE' }[kind];
    const body = rows.map((r, i) => {
      const k = r.key.trim(), last = k && C.fired?.[logInput(kind, k)];
      const main = h('tr', { 'data-i': i },
        h('td', { class: 'key' }, h('input', { value: r.key, placeholder: keyPh, spellcheck: false, oninput: e => { r.key = e.target.value; dirty(); } })),
        h('td', {}, actionEditor(r, 'a'),
          kind === 'closures' ? h('label', { class: 'oo' }, h('input', { type: 'checkbox', checked: !!r.a.onOpen, onchange: e => { if (e.target.checked) r.a.onOpen = { space: r.a.space || lx.studio?.id, look: '' }; else delete r.a.onOpen; dirty(); drawT(); } }), 'ON OPEN') : null),
        h('td', { class: 'send' }, kind === 'closures' ? h('span', { class: 'dim' }, 'UDP ') : null, kind === 'rosstalk' ? null : h('code', {}, k ? sendLine(kind, k) : ''),
          k ? h('button', { class: 'ic', title: 'Copy', onclick: () => navigator.clipboard?.writeText(sendLine(kind, k)).then(() => lx.toast('COPIED')) }, '⧉') : null),
        h('td', { class: 'last' + (last && last.ok === false ? ' bad' : '') }, last ? h('span', { title: `${last.t}\n${last.by || ''}${last.ok === false ? `\n${last.error || ''}` : ''}` }, ago(last.t)) : h('span', { class: 'dim' }, '—')),
        h('td', { class: 'btns' }, h('button', { disabled: !k, onclick: () => testRow(kind, r) }, 'TEST'),
          h('button', { class: 'ic danger', title: 'Remove', onclick: () => { rows.splice(i, 1); dirty(); drawT(); } }, '✕')));
      const oo = kind === 'closures' && r.a.onOpen ? h('tr', { class: 'onopen' }, h('td', { class: 'dim' }, '↳ ON OPEN'), h('td', { colspan: 4 }, actionEditor(r.a, 'onOpen'))) : null;
      return [main, oo];
    });
    const table = h('table', { class: 't trig' },
      h('thead', {}, h('tr', {}, [keyHd, 'DOES', 'SEND', 'LAST', ''].map(x => h('th', {}, x)))),
      h('tbody', {}, body.length ? body.flat().filter(Boolean) : h('tr', {}, h('td', { colspan: 5, class: 'dim' }, 'Nothing mapped. + ADD makes one.'))));
    const help = {
      rosstalk: 'Each string is matched whole. Lines that match nothing fall through to the built-in commands below.',
      gpi: 'The switcher sends "GPI n" over RossTalk.',
      cc: 'A Carbonite custom control sends "CC bank/page/button" over RossTalk.',
      closures: 'A GPI-to-network box sends "CLOSE n" and "OPEN n" over UDP. ON OPEN runs a second action when the contact opens.',
    }[kind];
    C.tp.replaceChildren(...[
      h('div', { class: 'hd' }, 'TRIGGERS',
        h('span', { class: 'tag' + (from === 'setup' ? ' warn' : '') }, from === 'setup' ? 'EDITED IN SETUP' : 'STATION FILE'),
        h('span', { class: 'r' },
          from === 'setup' ? h('button', { onclick: async () => {
            if (!await lx.confirm('PUT THE TRIGGERS BACK TO THE STATION FILE? SETUP EDITS ARE DROPPED ON BOTH CONTROLLERS.', 'RESET')) return;
            const r = await backend.call('POST', '/api/config/triggers', { triggers: null }).catch(e => ({ ok: false, message: e.message }));
            if (r?.ok === false) return lx.toast(String(r.message).toUpperCase(), true);
            lx.toast('TRIGGERS BACK TO THE STATION FILE'); C.key = null; loadCfg();
          } }, 'RESET TO STATION FILE') : null)),
      h('div', { class: 'tbar' + (C.isDirty ? ' dirty' : '') }, tabs, h('span', { style: { flex: '1' } }),
        h('span', { class: 'unsaved' }, 'UNSAVED'),
        h('button', { 'data-need-dirty': '', disabled: !C.isDirty, onclick: () => { C.draft = toDraft(cfg.triggers); C.isDirty = false; drawT(); } }, 'DISCARD'),
        h('button', { class: 'on', 'data-need-dirty': '', disabled: !C.isDirty, onclick: saveT }, 'SAVE')),
      h('div', { class: 'note' }, help),
      h('div', { class: 'scroll' }, table),
      h('div', { class: 'row' }, h('button', { onclick: () => {
        const used = new Set(rows.map(r => r.key.trim()));
        let key = '';
        if (kind === 'gpi' || kind === 'closures') { let n = 1; while (used.has(String(n))) n++; key = String(n); }
        if (kind === 'cc') { let n = 1; while (used.has(`1/1/${n}`)) n++; key = `1/1/${n}`; }
        rows.push({ key, a: { space: lx.studio?.id || lx.state?.spaces?.[0]?.id || '', look: '' } }); dirty(); drawT();
        const ins = C.tp.querySelectorAll('td.key input'); ins[ins.length - 1]?.focus();
      } }, `+ ADD ${{ rosstalk: 'ROSSTALK STRING', gpi: 'GPI', cc: 'CC BUTTON', closures: 'CLOSURE' }[kind]}`)),
      kind === 'rosstalk' ? h('details', { class: 'builtin' }, h('summary', {}, 'BUILT-IN ROSSTALK COMMANDS'),
        h('div', { class: 'kv' }, [
          ['LOOK space look', 'fire a look'], ['CHASE space hit', 'run a hit'], ['STOPCHASE space', 'stop the hit'], ['ONAIR space 1|0', 'on-air lock'],
          ['PANIC space|all', 'work light'], ['RELEASE space|all', 'release'], ['GO|BACK|HOLD|RELEASE LIST [space] id [TIME t]', 'cue list'],
          ['GOTO [space] [CUE] id/q [TIME t]', 'go to a cue'], ['RUNDOWN GO [row] · NEXT · BACK · CUE n', 'shared rundown'], ['GPI n · CC b/p/n', 'the maps above'],
        ].flatMap(([c, d]) => [h('code', {}, c), h('span', { class: 'dim' }, d)]))) : null].filter(Boolean));
    dirty();
  }

  // sACN OUT on this machine: mode and the NICs that send. Every click goes through the command line (SACN …).
  // Per copy: the A and B PCs each keep their own, nothing goes to the peer.
  let soAt = 0;
  function drawSacnOut(el) {
    if (Date.now() - soAt > 3000) { soAt = Date.now(); backend.call('GET', '/api/sacn/out').then(r => { if (r?.ok !== false) { lx.sacnOut = r; schedule(); } }).catch(() => {}); }
    const o = lx.sacnOut;
    const k = JSON.stringify(o || null); if (el.dataset.k === k) return; el.dataset.k = k;
    if (!o) return el.replaceChildren(h('div', { class: 'hd' }, 'sACN OUT'), h('div', { class: 'note' }, 'LOADING…'));
    const run = line => lx.cmdRun?.(line);
    el.replaceChildren(
      h('div', { class: 'hd' }, 'sACN OUT', h('span', { class: 'tag' + (o.mode === 'on' ? '' : ' warn') }, o.disabled ? 'DISABLED' : o.mode.toUpperCase()),
        h('span', { class: 'r' }, h('div', { class: 'seg' }, [['on', 'ON'], ['backup', 'BACKUP'], ['off', 'OFF']].map(([m, t]) =>
          h('button', { class: o.mode === m ? 'sel' : '', onclick: () => run(`SACN ${t}`) }, t))))),
      h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['OUT', 'NIC', 'IP', 'PKTS'].map(x => h('th', {}, x)))),
        h('tbody', {}, o.nics.map(n => h('tr', { class: n.up ? '' : 'warn' },
          h('td', {}, h('input', { type: 'checkbox', checked: n.on, disabled: !!o.unicast, onchange: e => run(`SACN ${n.ip} ${e.target.checked ? 'ON' : 'OFF'}`) })),
          h('td', {}, n.up ? n.name : 'DOWN'), h('td', {}, h('code', {}, n.ip)),
          h('td', { class: n.errors ? 'warn' : 'dim', title: n.lastError || '' }, n.on || o.osRoute ? `${n.packets}${n.errors ? ` · ${n.errors} ERR` : ''}` : '—'))))),
      h('div', { class: 'row', style: { marginTop: '6px', fontSize: '12px' } },
        h('span', { class: o.sending.length ? 'dim' : 'warn' }, `SENDING ${o.sending.length ? o.sending.join(' + ') : 'NONE'}`),
        o.unicast ? h('span', { class: 'tag warn' }, `UNICAST ${o.unicast}`) : null,
        o.osRoute ? h('span', { class: 'tag' }, 'OS ROUTE') : h('button', { onclick: () => run('SACN ROUTE') }, 'OS ROUTE')));
  }

  lx.addPage('setup', 'SETUP', (root) => {
    if (!C || !root.contains(C.el)) {
      cfg = null;
      const st = h('div', { class: 'panel' }), so = h('div', { class: 'panel' }), sp = h('div', { class: 'panel' }), tp = h('div', { class: 'panel tpanel' });
      C = { el: h('div', { class: 'pad cfgp' }, h('div', { class: 'cfgl' }, st, so, sp), tp), st, so, sp, tp, key: null, kind: C?.kind || 'rosstalk', draft: null, fired: {} };
      root.replaceChildren(C.el);
    }
    if (!cfg) { cfg = {}; loadCfg(); loadFired(); }
    const hl = lx.health || {};
    C.st.replaceChildren(
      h('div', { class: 'hd' }, 'STATION', backend.demo ? null : h('span', { class: 'r' }, h('button', { onclick: () => lx.changePin() }, 'CHANGE PIN'))),
      h('div', { class: 'kv' },
        h('span', {}, 'CONTROLLER'), h('b', {}, lx.state.controller || '—'),
        h('span', {}, 'STATION'), h('b', {}, `${lx.state.station?.name || ''} (${lx.state.station?.id || ''})`),
        h('span', {}, 'ROLE'), h('b', {}, (lx.state.role || '—').toUpperCase()),
        h('span', {}, 'PEER'), h('b', {}, hl.peer?.standalone ? 'SINGLE' : hl.peer?.peer ? `${hl.peer.peer.node || ''} ${hl.peer.peer.alive ? 'ALIVE' : 'DOWN'}` : '—'),
        h('span', {}, 'ROSSTALK'), h('b', {}, hl.rosstalk ? `${hl.rosstalk.listening ? `LISTENING :${hl.rosstalk.port ?? ''}` : 'DOWN'} · ${hl.rosstalk.clients ?? 0} CLIENTS` : '—'),
        h('span', {}, 'sACN OUT'), h('b', {}, hl.sacnOut?.disabled ? 'DISABLED' : `${(hl.sacnOut?.mode || 'on').toUpperCase()} · ${(hl.sacnOut?.nics || []).join(' + ') || 'NO NIC'}`),
        h('span', {}, 'sACN IN'), h('b', {}, `${(hl.sacnIn?.sources || []).length} SOURCES`)));
    drawSacnOut(C.so);
    const live = new Map((lx.state.spaces || []).map(s => [s.id, s]));
    C.sp.replaceChildren(
      h('div', { class: 'hd' }, 'SPACES', h('span', { class: 'r dim' }, 'CLICK TO OPEN')),
      h('table', { class: 't' }, h('thead', {}, h('tr', {}, ['SPACE', 'UNIV', 'PRI', 'LOOKS', 'NOW', 'RESET'].map(x => h('th', {}, x)))),
        h('tbody', {}, (cfg.spaces || []).map(s => {
          const L = live.get(s.id);
          return h('tr', { class: 'click', title: 'Open this space on PATCH', onclick: () => { lx.setupSpace?.(s.id); go('patch'); } },
            h('td', {}, s.name), h('td', {}, (s.universes || []).join(',')), h('td', {}, s.priority), h('td', {}, s.looks),
            h('td', { class: L?.onAir ? 'warn' : 'dim' }, L ? `${L.onAir ? 'ON AIR · ' : ''}${(L.lookLabel || L.look || '—').toUpperCase()}` : '—'),
            h('td', {}, s.idleShutoffMin ? `${s.idleShutoffMin}m` : 'NEVER'));
        }))));
    if (!cfg.triggers) { C.tp.replaceChildren(h('div', { class: 'hd' }, 'TRIGGERS'), h('div', { class: 'note' }, 'Loading…')); return; }
    const key = `${JSON.stringify(cfg.triggers)}|${cfg.triggersFrom}`;
    if (key !== C.key) {
      // a save here, or one from the other panel or the peer: take it unless there are unsaved edits
      if (C.key && C.isDirty) { if (!C.stale) { C.stale = true; lx.toast('TRIGGERS CHANGED ELSEWHERE · DISCARD TO SEE THEM', true); } return; }
      C.key = key; C.stale = false; C.draft = toDraft(cfg.triggers); C.isDirty = false; drawT();
    }
  });
  // another panel or the peer saved: reload the map
  (lx.onRig ||= []).push(() => { if (lx.page === 'setup' && C) loadCfg(); });

  // ---------- UNLOCK (shared programmer PIN, /setup only) ----------
  // Running the show needs no sign-in. Setup unlocks with one PIN the programmers share, typed here on the
  // keypad (or a keyboard). The first time, there is no PIN yet: this page asks for one to be set.
  let who = null;
  lx.addPage('unlock', 'SETUP', (root) => {
    if (!who) { who = {}; backend.call('GET', '/api/setup/whoami').then(r => { who = r || { pinSet: true }; root.dataset.v = ''; schedule(); }).catch(() => { who = { pinSet: true }; schedule(); }); }
    if (root.dataset.v === 'u' || who.pinSet == null && !who.ok) return;
    root.dataset.v = 'u';
    const first = who.pinSet === false;
    const k = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', placeholder: first ? 'new PIN' : 'PIN', style: { width: '100%', fontSize: '20px', textAlign: 'center', letterSpacing: '.3em' } });
    const k2 = first ? h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', placeholder: 'same PIN again', style: { width: '100%', fontSize: '20px', textAlign: 'center', letterSpacing: '.3em' } }) : null;
    let focus = k;
    k.onfocus = () => (focus = k); if (k2) k2.onfocus = () => (focus = k2);
    const msg = h('div', { class: 'mut', style: { fontSize: '11px', minHeight: '14px' } }, '');
    const done = r => { lx.prog.key = r.session; lx.prog.ok = true; session.set('lx2.prog', r.session); lx.mode = 'setup'; session.set('lx2.mode', 'setup'); who = null; built = false; go(document.body?.dataset.start || 'patch'); };
    const submit = async () => {
      msg.textContent = '';
      if (first) {
        if (k.value !== k2.value) { msg.textContent = 'THE TWO PINS DIFFER'; return; }
        const r = await backend.call('POST', '/api/setup/pin', { pin: k.value }).catch(() => null);
        if (r?.ok && r.session) return done(r);
        msg.textContent = (r?.message || 'COULD NOT SET THE PIN').toUpperCase();
      } else {
        const r = await backend.call('POST', '/api/setup/unlock', { pin: k.value }).catch(() => null);
        if (r?.ok && r.session) return done(r);
        if (r?.pinSet === false) { who = null; root.dataset.v = ''; return schedule(); }
        msg.textContent = (r?.message || 'NO ANSWER FROM THE CONTROLLER').toUpperCase(); k.value = ''; focus = k;
      }
    };
    for (const i of [k, k2]) if (i) i.onkeydown = e => { if (e.key === 'Enter') submit(); };
    const key = (label, fn, cls = '') => h('button', { class: cls, onclick: () => { fn(); focus.focus(); } }, label);
    const pad = h('div', { class: 'keypad' },
      ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(d => key(d, () => (focus.value += d))),
      key('CLR', () => (focus.value = ''), 'dim'), key('0', () => (focus.value += '0')), key('⌫', () => (focus.value = focus.value.slice(0, -1)), 'dim'));
    root.replaceChildren(h('div', { class: 'pad', style: { maxWidth: '340px' } }, h('div', { class: 'panel form' },
      h('div', { class: 'hd' }, first ? 'SET THE PROGRAMMER PIN' : 'PROGRAMMER SETUP'),
      h('div', { class: 'dim', style: { fontSize: '12px' } }, first
        ? 'No PIN yet. Pick one the programmers will share: 4 to 12 characters. It unlocks patch, tally, sACN and config on both controllers. Running the show and the EDIT pages never need it.'
        : `Patch, tally, sACN and config. Locks after ${who.timeoutMin || 30} minutes without Setup work, or on LOCK.`),
      k, k2, pad, h('button', { class: 'on', onclick: submit }, first ? 'SET PIN AND UNLOCK' : 'UNLOCK'), msg)));
    setTimeout(() => k.focus(), 0);
  });
  // Change the PIN (CONFIG page): the current PIN, then the new one twice.
  lx.changePin = () => {
    const ins = ['current PIN', 'new PIN', 'new PIN again'].map(p => h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', placeholder: p, style: { width: '100%' } }));
    const msg = h('div', { class: 'mut', style: { fontSize: '11px', minHeight: '14px', marginTop: '6px' } }, '');
    const d = h('dialog', {}, h('div', { class: 'm form' }, h('div', { class: 'hd' }, 'CHANGE THE PROGRAMMER PIN'), ins, msg),
      h('menu', {}, h('button', { onclick: () => d.close() }, 'CANCEL'), h('button', { class: 'on', onclick: async () => {
        if (ins[1].value !== ins[2].value) { msg.textContent = 'THE NEW PINS DIFFER'; return; }
        const r = await backend.call('POST', '/api/setup/pin', { current: ins[0].value, pin: ins[1].value }).catch(() => null);
        if (r?.ok) { d.close(); lx.toast('PROGRAMMER PIN CHANGED'); } else msg.textContent = (r?.message || 'NO ANSWER').toUpperCase();
      } }, 'CHANGE PIN')));
    d.onclose = () => d.remove();
    document.body.append(d); d.showModal(); ins[0].focus();
  };

  // ---------- LOG ----------
  lx.addPage('log', 'LOG', (root) => {
    const ev = lx.events.slice(-300).reverse();
    root.replaceChildren(h('div', { class: 'pad' }, h('div', { class: 'hd' }, 'EVENTS', h('span', { class: 'r' }, `${ev.length}`)),
      h('div', { class: 'log' }, ev.map(e => h('div', { class: e.type }, `${lx.clock(e.t)}  ${(e.space || '').padEnd(10)} ${(e.type || '').toUpperCase().padEnd(8)} ${e.message || e.look || ''}${e.by ? `  · ${e.by}` : ''}`)))));
  });

  // Re-render the clock and shutoff timers once a second.
  setInterval(() => { if (lx.page === 'spaces') schedule(); else renderStat(); }, 1000);
})();
