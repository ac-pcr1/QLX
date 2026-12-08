// QLX sACN view: live network activity from the look server's sACN monitor (src/sacn-monitor.js), over the
// WebSocket ({ type: 'sacn', universe }) four times a second. Read only; WATCH only adds a multicast group to listen on.
(() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  const qs = new URLSearchParams(location.search);
  if (qs.get('embed') === '1') document.body.classList.add('sacn-embed');
  let sel = +(qs.get('u') || store.get('qlx.sacn.u') || 0) || null;
  let fmt = store.get('qlx.sacn.fmt') || 'pct', view = store.get('qlx.sacn.view') || 'lvl';
  let snap = null, hov = -1, ws = null;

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
      if (!L) { b.textContent = ''; c.style.setProperty('--h', '0%'); c.classList.add('z'); continue; }
      const w = L.wn[k], v = L.lv[k], p = L.pr[k], cid = w === 255 ? null : L.src[w];
      c.classList.toggle('z', w === 255 || (view === 'lvl' && v === 0));
      if (view === 'lvl') { b.textContent = w === 255 ? '' : val(v); c.style.setProperty('--h', `${(v * 100 / 255).toFixed(1)}%`); }
      else if (view === 'pri') { b.textContent = w === 255 ? '' : String(p); c.style.setProperty('--h', `${(p * 100 / 200).toFixed(1)}%`); }
      else { b.textContent = w === 255 ? '' : String(w + 1); c.style.setProperty('--h', w === 255 ? '0%' : '100%'); }
      c.style.setProperty('--c', cid ? colourOf(cid) : 'transparent');
    }
    slotInfo();
  }
  function slotInfo() {
    if (hov < 0 || !L) { $('#slot').textContent = ''; return; }
    const w = L.wn[hov], v = L.lv[hov], cid = w === 255 ? null : L.src[w];
    const s = cid && snap.sources.find(x => x.cid === cid);
    $('#slot').textContent = w === 255 ? `SLOT ${hov + 1} · NO SOURCE`
      : `SLOT ${hov + 1} · ${v} · ${Math.round(v * 100 / 255)}% · 0x${v.toString(16).toUpperCase().padStart(2, '0')} · PRI ${L.pr[hov]} · ${s?.name || shortCid(cid)}`;
  }

  // ---- tables ----
  function universes() {
    const us = snap.universes;
    if (!sel && us.length) { sel = (us.find(u => u.live) || us[0]).universe; send(); }
    $('#us').innerHTML = us.map(u => {
      const fl = [u.contention ? '<span class="flag warn">MERGE</span>' : '', u.sources.some(s => s.pap) ? '<span class="flag">PAP</span>' : '',
        u.sources.some(s => s.sync) ? `<span class="flag">SYNC ${u.sources.find(s => s.sync).sync}</span>` : '', u.sources.some(s => s.preview) ? '<span class="flag">PREVIEW</span>' : '',
        !u.sources.length && u.discoveredBy.length ? '<span class="flag">DISC</span>' : '', u.watched && !u.joined ? '<span class="flag bad">NOT JOINED</span>' : ''].join('');
      return `<button class="ur ${u.universe === sel ? 'sel' : ''} ${u.live ? '' : 'idle'}" data-u="${u.universe}"><span class="n">${u.universe}</span>
        <span>${u.live} SRC${u.topPriority != null ? ` · PRI ${u.topPriority}` : ''}</span><span>${u.pps}/s</span><span class="f">${fl || '&nbsp;'}</span></button>`;
    }).join('') || '<div class="dim">NO UNIVERSES</div>';
    for (const b of $('#us').children) if (b.dataset.u) b.onclick = () => { sel = +b.dataset.u; store.set('qlx.sacn.u', sel); send(); render(); };
    $('#sync').innerHTML = snap.syncs.length ? snap.syncs.map(y => `<div class="m">ADDR ${y.address} · ${y.pps}/s · ${y.sources.length} SRC</div>`).join('') : '—';
  }
  function uSources() {
    const u = snap.universes.find(x => x.universe === sel);
    $('#uh').textContent = sel ? `UNIVERSE ${sel}` : '—';
    const rows = (u?.sources || []).map(t => {
      const s = snap.sources.find(x => x.cid === t.cid) || {};
      return `<tr class="${t.live ? '' : 'off'}"><td><span class="sw" style="background:${colourOf(t.cid)}"></span>${esc(t.name || '—')}</td><td>${esc(s.ip || '')}</td>
        <td>${t.priority ?? '—'}${t.pap ? ' · PAP' : ''}</td><td>${t.pps}</td><td>${t.packets}</td><td class="${t.seqErrors ? 'bad' : ''}">${t.seqErrors}</td>
        <td>${t.sync || '—'}</td><td>${t.slots}</td><td>${t.terminated ? '<span class="bad">TERMINATED</span>' : t.preview ? 'PREVIEW' : t.live ? '<span class="ok">LIVE</span>' : 'LOST'}</td>
        <td>${age(t.ageMs)}</td><td class="cid">${shortCid(t.cid)}</td></tr>`;
    }).join('');
    $('#usrc').innerHTML = `<tr><th>SOURCE</th><th>IP</th><th>PRI</th><th>PKT/S</th><th>PKTS</th><th>SEQ ERR</th><th>SYNC</th><th>SLOTS</th><th>STATE</th><th>LAST</th><th>CID</th></tr>${rows || '<tr><td colspan="11" class="dim">NO SOURCES</td></tr>'}`;
  }
  function sources() {
    const rows = snap.sources.map(s => `<tr class="${s.online ? '' : 'off'}"><td><span class="sw" style="background:${colourOf(s.cid)}"></span>${esc(s.name || '—')}${s.own ? ' <span class="flag">THIS BOX</span>' : ''}</td>
      <td>${esc(s.ip)}</td><td>${esc(s.universes.join(', '))}</td><td>${s.discovered ? esc(s.discovered.join(', ')) : '—'}</td><td>${s.pps}</td><td>${s.packets}</td>
      <td class="${s.seqErrors ? 'bad' : ''}">${s.seqErrors}</td><td>${s.own ? (s.onWire ? '<span class="ok">YES</span>' : '<span class="warn">NOT HEARD</span>') : '—'}</td>
      <td>${s.online ? '<span class="ok">ONLINE</span>' : 'OFFLINE'}</td><td>${age(s.ageMs)}</td><td class="cid">${shortCid(s.cid)}</td></tr>`).join('');
    $('#src').innerHTML = `<tr><th>SOURCE</th><th>IP</th><th>UNIVERSES</th><th>DISCOVERY</th><th>PKT/S</th><th>PKTS</th><th>SEQ ERR</th><th>ON WIRE</th><th>STATE</th><th>LAST</th><th>CID</th></tr>${rows || '<tr><td colspan="11" class="dim">NO SOURCES</td></tr>'}`;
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
  fetch('/api/sacn').then(r => r.json()).then(r => { if (!r.ok) $('#tot').innerHTML = `<span class="warn">${esc(r.message === 'SACN MONITOR OFF' ? 'sACN MONITOR OFF' : r.message)}</span>`; }).catch(() => {});
  $('#watch').onsubmit = async e => {
    e.preventDefault();
    const u = +$('#wu').value;
    const r = await fetch('/api/sacn/watch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ universe: u }) }).then(x => x.json());
    if (r.ok) { sel = u; store.set('qlx.sacn.u', u); $('#wu').value = ''; send(); }
    else $('#tot').innerHTML = `<span class="warn">${esc(r.message)}</span>`;
  };
  connect();
})();
