// QLX sACN view: live network activity from the look server's sACN monitor (src/sacn-monitor.js), over the
// WebSocket ({ type: 'sacn', universe }) four times a second. Read only; WATCH only adds a multicast group to listen on.
(() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  const qs = new URLSearchParams(location.search);
  let sel = +(qs.get('u') || store.get('qlx.sacn.u') || 0) || null;
  let fmt = store.get('qlx.sacn.fmt') || 'pct', view = store.get('qlx.sacn.view') || 'lvl';
  let snap = null, hov = -1, pin = -1, ws = null;
  // Show patch: universe:address -> the fixture and the parameter on that DMX slot.
  let patch = new Map();
  // Universe -> the space that owns it, so the list can show which universes sit together.
  let spaceOf = new Map();
  const SPACE_HUE = [210, 168, 262, 28, 332, 145];
  const hueOf = s => { let n = 0; for (let i = 0; i < String(s).length; i++) n = (n * 33 + String(s).charCodeAt(i)) % 360; return n; };
  const slotsOf = m => {
    if (!m) return [];
    if (Array.isArray(m.slots)) return m.slots.map(s => ({ param: s.param, ch: Number(s.ch), bits: s.bits === 16 ? 16 : 8, fine: s.bits === 16 ? Number(s.fine ?? Number(s.ch) + 1) : null, min: s.min, max: s.max }));
    if (Array.isArray(m.params)) return m.params.map(([name, ch, size]) => ({ param: String(name), ch: Number(ch), bits: Number(size) === 2 ? 16 : 8, fine: Number(size) === 2 ? Number(ch) + 1 : null }));
    return [];
  };
  const DFLT = { intensity: [0, 100, '%'], cct: [1000, 20000, 'K'], tint: [-100, 100, ''], hue: [0, 360, '°'], sat: [0, 100, '%'] };
  const say = (s, off) => {
    const d = DFLT[s.param] || [0, 100, '%'];
    const role = s.bits === 16 ? (s.fine === off ? '16-BIT FINE' : '16-BIT COARSE') : '8-BIT';
    return `${String(s.param).toUpperCase()} ${s.min ?? d[0]}–${s.max ?? d[1]}${d[2] || '%'} ${role}`;
  };
  async function loadPatch() {
    const doc = await fetch('/api/show').then(r => r.json()).catch(() => null);
    if (!doc) return;
    const owned = new Map();
    let nSpace = 0;
    for (const [id, S] of Object.entries(doc.spaces || {})) {
      if (id.startsWith('_')) continue;
      const list = Array.isArray(S.universes) ? S.universes : Object.keys(S.universes || {});
      const hue = SPACE_HUE[nSpace % SPACE_HUE.length];
      nSpace++;
      for (const u of list) owned.set(Number(u), { id, name: S.name || id, hue });
    }
    spaceOf = owned;
    if (!doc.fixtures) { if (snap) render(); return; }
    const map = new Map();
    for (const [id, F] of Object.entries(doc.fixtures)) {
      if (id.startsWith('_') || F.universe == null || F.address == null) continue;
      const mode = doc.profiles?.[F.profile]?.modes?.[F.mode];
      const list = slotsOf(mode);
      const fp = Number(mode?.footprint) || Math.max(1, ...list.map(s => (s.bits === 16 ? s.fine : s.ch)));
      for (let a = Number(F.address); a < Number(F.address) + fp && a <= 512; a++) {
        const off = a - Number(F.address) + 1;
        const here = list.filter(s => s.ch === off || s.fine === off);
        map.set(`${Number(F.universe)}:${a}`, {
          label: F.label || id, id, hue: hueOf(F.profile || id),
          type: `${doc.profiles?.[F.profile]?.name || F.profile || ''} ${F.mode || ''}`.trim(),
          param: here.length ? here.map(s => say(s, off)).join(', ') : `OFFSET ${off}`,
          map: list.map(s => `${s.ch} ${String(s.param).toUpperCase()}${s.bits === 16 ? `+${s.fine}` : ''}`).join(' · '),
        });
      }
    }
    patch = map; if (snap) render(); else paint();
  }

  // One colour per CID, steady across refreshes.
  const PAL = ['#2d8cff', '#2fd27a', '#f0b429', '#a26bff', '#ff6b9a', '#3fd0d4', '#ff9f0a', '#c3e14b', '#e36bff', '#8bb8ff'];
  const colourOf = cid => { let h = 0; for (const ch of cid || '') h = (h * 31 + ch.charCodeAt(0)) >>> 0; return PAL[h % PAL.length]; };
  const b64 = s => Uint8Array.from(atob(s || ''), c => c.charCodeAt(0));
  const shortCid = c => (c ? `${c.slice(0, 8)}-${c.slice(8, 12)}-${c.slice(12, 16)}-${c.slice(16, 20)}-${c.slice(20)}` : '');
  const age = ms => (ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60000)} min`);
  const val = v => (fmt === 'dec' ? String(v) : fmt === 'hex' ? v.toString(16).toUpperCase().padStart(2, '0') : String(Math.round(v * 100 / 255)));

  // ---- 512-slot grid ----
  const grid = $('#grid'), cells = [];
  for (let k = 0; k < 512; k++) {
    const i = document.createElement('i'); i.innerHTML = `<s>${k + 1}</s><b></b>`; i.dataset.k = k;
    grid.append(i); cells.push(i);
  }
  grid.addEventListener('pointermove', e => { const k = +(e.target.closest('i')?.dataset.k ?? -1); if (k !== hov) { cells[hov]?.classList.remove('hov'); hov = k; cells[k]?.classList.add('hov'); slotInfo(); } });
  grid.addEventListener('pointerleave', () => { cells[hov]?.classList.remove('hov'); hov = -1; slotInfo(); });
  grid.addEventListener('click', e => { const k = +(e.target.closest('i')?.dataset.k ?? -1); if (k < 0) return; pin = pin === k ? -1 : k; cells.forEach((c, i) => c.classList.toggle('pin', i === pin)); slotInfo(); });

  function seg(id, cur, set) {
    for (const b of $(id).children) { b.classList.toggle('sel', (b.dataset.f || b.dataset.v) === cur); b.onclick = () => { set(b.dataset.f || b.dataset.v); seg(id, b.dataset.f || b.dataset.v, set); paint(); }; }
  }
  seg('#fmt', fmt, v => { fmt = v; store.set('qlx.sacn.fmt', v); });
  seg('#view', view, v => { view = v; store.set('qlx.sacn.view', v); });

  let L = null;   // decoded slots of the selected universe
  function decode() {
    const s = snap?.slots;
    L = s && s.universe === sel ? { lv: b64(s.levels), pr: b64(s.prio), wn: b64(s.winner), src: s.sources } : null;
  }
  function paint() {
    for (let k = 0; k < 512; k++) {
      const c = cells[k], b = c.lastChild;
      if (!L) { b.textContent = ''; c.style.setProperty('--h', '0%'); c.classList.add('z'); }
      else {
        const w = L.wn[k], v = L.lv[k], p = L.pr[k], cid = w === 255 ? null : L.src[w];
        c.classList.toggle('z', w === 255 || (view === 'lvl' && v === 0));
        if (view === 'lvl') { b.textContent = w === 255 ? '' : val(v); c.style.setProperty('--h', `${(v * 100 / 255).toFixed(1)}%`); }
        else if (view === 'pri') { b.textContent = w === 255 ? '' : String(p); c.style.setProperty('--h', `${(p * 100 / 200).toFixed(1)}%`); }
        else { b.textContent = w === 255 ? '' : String(w + 1); c.style.setProperty('--h', w === 255 ? '0%' : '100%'); }
        c.style.setProperty('--c', cid ? colourOf(cid) : 'transparent');
      }
      const hit = patch.get(`${sel}:${k + 1}`);
      c.classList.toggle('fx', !!hit);
      if (hit) c.style.setProperty('--fh', `hsl(${hit.hue} 72% 62%)`);
    }
    slotInfo();
  }
  function slotInfo() {
    const el = $('#slot'); if (!el) return;
    const set = (k, v) => { const n = el.querySelector(`[data-k="${k}"]`); if (n && n.textContent !== v) { n.textContent = v; n.title = v; } };
    const k = hov >= 0 ? hov : pin;
    if (k < 0) {
      set('address', '—'); set('fixture', '—'); set('type', '—'); set('param', 'Click a channel'); set('level', '—'); set('source', '—'); set('map', '—');
      return;
    }
    const addr = k + 1, hit = patch.get(`${sel}:${addr}`);
    let level = '—', source = '—';
    if (L) {
      const w = L.wn[k], v = L.lv[k], cid = w === 255 ? null : L.src[w];
      const s = cid && snap?.sources.find(x => x.cid === cid);
      level = w === 255 ? 'NO SOURCE' : `${Math.round(v * 100 / 255)}% · DMX ${v} · 0x${v.toString(16).toUpperCase().padStart(2, '0')} · PRI ${L.pr[k]}`;
      source = w === 255 ? 'NONE' : (s?.name || shortCid(cid));
    }
    set('address', String(addr));
    set('fixture', hit ? `${hit.label} · ${hit.id}` : 'NOT IN THE PATCH');
    set('type', hit ? hit.type : '—');
    set('param', hit ? hit.param : 'No parameter mapped here');
    set('level', level);
    set('source', source);
    set('map', hit?.map || '—');
  }

  // ---- tables ----
  const rate = n => `${Number(n || 0).toFixed(1)}/s`;
  function universes() {
    const us = snap.universes;
    const box = $('#us');
    if (!sel && us.length) { sel = (us.find(u => u.live) || us[0]).universe; send(); }
    // Rebuild only when the universe list or its spaces change. A rate tick updates the numbers in place,
    // so the row under the pointer is not thrown away four times a second.
    const key = us.map(u => `${u.universe}:${spaceOf.get(u.universe)?.id || ''}`).join(',');
    if (box.dataset.key !== key) {
      box.dataset.key = key;
      let prev = null;
      box.replaceChildren(...(us.length ? us.flatMap(u => {
        const sp = spaceOf.get(u.universe);
        const id = sp?.id || '';
        const head = id !== prev ? Object.assign(document.createElement('div'), { className: 'ugroup', textContent: sp ? sp.name.toUpperCase() : 'NO SPACE' }) : null;
        if (head && sp) head.style.setProperty('--sh', sp.hue);
        prev = id;
        const b = document.createElement('button');
        b.className = 'ur'; b.dataset.u = String(u.universe);
        if (sp) { b.classList.add('sp'); b.style.setProperty('--sh', sp.hue); }
        b.innerHTML = '<span class="n"></span><span class="src"></span><span class="rate"></span><span class="f"></span>';
        b.onclick = () => { sel = +b.dataset.u; store.set('qlx.sacn.u', sel); send(); render(); };
        return head ? [head, b] : [b];
      }) : [Object.assign(document.createElement('div'), { className: 'dim', textContent: 'NO UNIVERSES' })]));
    }
    for (const u of us) {
      const b = box.querySelector(`[data-u="${u.universe}"]`); if (!b) continue;
      b.classList.toggle('sel', u.universe === sel);
      b.classList.toggle('idle', !u.live);
      b.querySelector('.n').textContent = String(u.universe);
      b.querySelector('.src').textContent = `${u.live} SRC${u.topPriority != null ? ` · PRI ${u.topPriority}` : ''}`;
      b.querySelector('.rate').textContent = rate(u.pps);
      const fl = [u.contention ? '<span class="flag warn">MERGE</span>' : '', u.sources.some(s => s.pap) ? '<span class="flag">PAP</span>' : '',
        u.sources.some(s => s.sync) ? `<span class="flag">SYNC ${u.sources.find(s => s.sync).sync}</span>` : '', u.sources.some(s => s.preview) ? '<span class="flag">PREVIEW</span>' : '',
        !u.sources.length && u.discoveredBy.length ? '<span class="flag">DISC</span>' : '', u.watched && !u.joined ? '<span class="flag bad">NOT JOINED</span>' : ''].join('');
      const f = b.querySelector('.f');
      if (f.dataset.fl !== fl) { f.dataset.fl = fl; f.innerHTML = fl || '&nbsp;'; }
    }
    const sync = snap.syncs.length ? snap.syncs.map(y => `ADDR ${y.address} · ${rate(y.pps)} · ${y.sources.length} SRC`).join('\n') : '—';
    const syncEl = $('#sync');
    if (syncEl.textContent !== sync) syncEl.textContent = sync;
  }
  // Rebuild a table only when the rows change. A packet count updates the cell, so the columns do not move.
  function liveTable(el, key, heads, rows) {
    if (el.dataset.key !== key) {
      el.dataset.key = key;
      el.innerHTML = `<thead><tr>${heads.map(h => `<th class="${h[1] || ''}">${h[0]}</th>`).join('')}</tr></thead><tbody></tbody>`;
    }
    const tb = el.tBodies[0];
    const want = rows.map(r => r.key).join('|');
    const put = (tr, r) => {
      tr.className = r.cls || '';
      [...tr.children].forEach((td, i) => {
        const c = r.cells[i];
        if (td.dataset.h !== c.html) { td.dataset.h = c.html; td.innerHTML = c.html; }
        td.className = c.cls || '';
      });
    };
    if (tb.dataset.keys !== want) {
      tb.dataset.keys = want;
      tb.replaceChildren(...(rows.length ? rows.map(r => {
        const tr = document.createElement('tr');
        tr.dataset.k = r.key;
        tr.innerHTML = r.cells.map(() => '<td></td>').join('');
        put(tr, r);
        return tr;
      }) : [Object.assign(document.createElement('tr'), { innerHTML: `<td colspan="${heads.length}" class="dim">NO SOURCES</td>` })]));
      return;
    }
    for (const r of rows) { const tr = tb.querySelector(`[data-k="${CSS.escape(r.key)}"]`); if (tr) put(tr, r); }
  }
  const cell = (html, cls = '') => ({ html: String(html), cls });
  const num = (v, cls = '') => cell(v, `num ${cls}`.trim());
  function uSources() {
    const u = snap.universes.find(x => x.universe === sel);
    $('#uh').textContent = sel ? `UNIVERSE ${sel}` : '—';
    const rows = (u?.sources || []).map(t => {
      const s = snap.sources.find(x => x.cid === t.cid) || {};
      const state = t.terminated ? '<span class="bad">TERMINATED</span>' : t.preview ? 'PREVIEW' : t.live ? '<span class="ok">LIVE</span>' : 'LOST';
      return { key: t.cid, cls: t.live ? '' : 'off', cells: [
        cell(`<span class="sw" style="background:${colourOf(t.cid)}"></span>${esc(t.name || '—')}`),
        cell(esc(s.ip || '')), num(t.priority ?? '—'), num(rate(t.pps)), num(t.packets), num(t.seqErrors, t.seqErrors ? 'bad' : ''),
        cell(t.sync || '—', 'num'), num(t.slots), cell(state, 'st'), cell(age(t.ageMs), 'num'), cell(esc(shortCid(t.cid)), 'cid'),
      ] };
    });
    liveTable($('#usrc'), 'u', [['SOURCE'], ['IP'], ['PRI', 'num'], ['PKT/S', 'num'], ['PKTS', 'num'], ['SEQ ERR', 'num'], ['SYNC', 'num'], ['SLOTS', 'num'], ['STATE', 'st'], ['LAST', 'num'], ['CID']], rows);
  }
  function sources() {
    const rows = snap.sources.map(s => ({ key: s.cid, cls: s.online ? '' : 'off', cells: [
      cell(`<span class="sw" style="background:${colourOf(s.cid)}"></span>${esc(s.name || '—')}${s.own ? ' <span class="flag">THIS BOX</span>' : ''}`),
      cell(esc(s.ip)), cell(esc(s.universes.join(', '))), cell(s.discovered ? esc(s.discovered.join(', ')) : '—'),
      num(rate(s.pps)), num(s.packets), num(s.seqErrors, s.seqErrors ? 'bad' : ''),
      cell(s.own ? (s.onWire ? '<span class="ok">YES</span>' : '<span class="warn">NOT HEARD</span>') : '—', 'st'),
      cell(s.online ? '<span class="ok">ONLINE</span>' : 'OFFLINE', 'st'), cell(age(s.ageMs), 'num'), cell(esc(shortCid(s.cid)), 'cid'),
    ] }));
    liveTable($('#src'), 'all', [['SOURCE'], ['IP'], ['UNIVERSES'], ['DISCOVERY'], ['PKT/S', 'num'], ['PKTS', 'num'], ['SEQ ERR', 'num'], ['ON WIRE', 'st'], ['STATE', 'st'], ['LAST', 'num'], ['CID']], rows);
  }
  function render() {
    if (!snap) return;
    const pps = snap.universes.reduce((a, u) => a + u.pps, 0);
    $('#tot').innerHTML = `${snap.sources.filter(s => s.online).length} SRC · ${snap.universes.filter(u => u.live).length} UNIV LIVE · ${Math.round(pps)} PKT/S · ${snap.packets} PKTS${snap.bad ? ` · <span class="warn">${snap.bad} NOT E1.31</span>` : ''}${snap.listening ? '' : ' · <span class="bad">NOT LISTENING</span>'}${snap.lastError ? ` · <span class="bad">${esc(snap.lastError)}</span>` : ''}`;
    universes(); uSources(); sources(); decode(); paint();
  }

  // ---- feed ----
  function send() { if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'sacn', on: true, universe: sel })); }
  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => { $('#link').innerHTML = '<span class="ok">LINKED</span>'; send(); };
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.type === 'sacn') { snap = m; render(); } };
    ws.onclose = () => { $('#link').innerHTML = '<span class="bad">NO SERVER</span>'; setTimeout(connect, 1500); };
  }
  fetch('/api/sacn').then(r => r.json()).then(r => { if (!r.ok) $('#tot').innerHTML = `<span class="warn">${esc(r.message)}</span>`; }).catch(() => {});
  $('#watch').onsubmit = async e => {
    e.preventDefault();
    const u = +$('#wu').value;
    const r = await fetch('/api/sacn/watch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ universe: u }) }).then(x => x.json());
    if (r.ok) { sel = u; store.set('qlx.sacn.u', u); $('#wu').value = ''; send(); }
    else $('#tot').innerHTML = `<span class="warn">${esc(r.message)}</span>`;
  };
  connect();
  slotInfo();
  loadPatch();
  setInterval(loadPatch, 15000);
})();
