// SETUP > OUTPUTS: named output targets (src/look/outputs.js). Each row is one target bound to one adapter of this
// machine (or the OS route), sending all universes or a list, by sACN or Art-Net. Names come from the show type
// (SHOW INFO: SAVE AS or EDIT INFO…): TV studio = ETC + PCR, plus an optional third network. REMAP changes the adapter, never the name.
// USB DMX rows (USB PRO / USB OPEN) take a serial port and one universe instead of an adapter.
// RDM switch only on RDM-capable protocols (Art-Net); sACN has none. LIVE shows the last frame sent to one target.
// Machine settings (outputs.json), never the show file. Status polls every 2 s and patches cells in place.
// PRIORITY: per universe (the show's, both pair copies), per target (this machine), the other console (e.g. EOS 90)
// and what goes out live and standby, with warnings. KILL: off the main UI, here only, with a confirm; pair-wide.
(() => {
  const Q = window.QLX, { h } = Q;
  const U = s => String(s ?? '').toUpperCase();
  const POLL_MS = 2000, LIVE_MS = 500;
  let rootEl = null, info = null, busy = false, timer = null, liveId = null, liveTimer = null, remapId = null, structKey = '', killHow = 'stop';
  const cells = new Map();   // target id -> { state, bind, pkts, err, row }

  const KINDS = { 'tv-studio': 'TV STUDIO', film: 'FILM SET', remote: 'SMALL REMOTE', corporate: 'CORPORATE', other: 'OTHER' };
  const tone = s => (s === 'ok' ? 'on' : s === 'disabled' || s === 'off' ? 'dim' : 'warn');

  async function load(refresh = false) { info = await Q.call('GET', `/api/outputs${refresh ? '?refresh=1' : ''}`); }
  async function post(set, quiet = false) {
    if (busy) return null;
    busy = true;
    const r = await Q.call('POST', '/api/outputs', { set });
    busy = false;
    if (!r.ok || !quiet) Q.toast(r.message || (r.ok ? 'SAVED' : 'REFUSED'), !r.ok);
    if (r.targets) info = { ...info, ...r };
    draw();
    return r;
  }

  // ---------- header strip ----------
  function strip() {
    const p = info.profile || {};
    return h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', flexWrap: 'wrap', minHeight: '34px' } },
      h('span', { class: 'hd' }, 'SHOW TYPE'),
      h('b', { class: 'm' }, p.set ? KINDS[p.kind] || U(p.kind || '') : p.kind ? `NOT SET · ${KINDS[p.kind] || U(p.kind)}` : 'NOT SET'),
      h('span', { class: 'hd', style: { marginLeft: '8px' } }, 'MODE'),
      h('div', { class: 'seg' }, ['on', 'backup', 'off'].map(m =>
        h('button', { class: info.mode === m ? 'sel' : '', disabled: busy, onclick: () => setMode(m) }, U(m)))),
      h('span', { class: 'm', 'data-k': 'summary', style: { minWidth: '16ch' } }, info.summary || '—'),
      info.unicast ? h('span', { class: 'tag warn', title: `--unicast=${info.unicast}` }, 'UNICAST') : null,
      info.engine === 'off' ? h('span', { class: 'tag warn' }, 'SACN OUT OFF · --no-sacn') : null,
      h('span', { style: { flex: 1 } }),
      h('button', { onclick: async () => { await load(true); draw(); } }, 'REFRESH ADAPTERS'));
  }
  async function setMode(m) {
    if (m === info.mode) return;
    if (m === 'off' && !await Q.confirm('OUTPUT OFF: EVERY TARGET STOPS (STREAM TERMINATED). CONTINUE?', 'OFF', true)) return;
    post({ mode: m });
  }

  // ---------- targets table ----------
  const bindCell = t => h('td', { class: 'm' + (t.state === 'down' || t.state === 'unbound' || t.state === 'ambiguous' ? ' warn' : '') }, t.bindText);
  // USB DMX rows: the serial port instead of an adapter. Ports Windows or Linux lists now; a missing one stays typed.
  function portSelect(t) {
    const ports = info.serialPorts || [];
    const sel = h('select', { class: 'm' },
      h('option', { value: '' }, '— NO PORT —'),
      t.port && !ports.some(p => p.name === t.port) ? h('option', { value: t.port, selected: true }, `${t.port} · NOT FOUND`) : null,
      ports.map(p => h('option', { value: p.name, selected: p.name === t.port },
        `${p.name}${p.what ? ` · ${U(p.what)}` : ''}${p.usedBy.filter(n => n !== t.name).length ? ` · ${p.usedBy.filter(n => n !== t.name).join(', ')}` : ''}`)));
    sel.onchange = async () => { remapId = null; await post({ id: t.id, set: { port: sel.value || null } }); };
    sel.onblur = () => { setTimeout(() => { if (remapId === t.id) { remapId = null; draw(); } }, 150); };
    setTimeout(() => sel.focus());
    return sel;
  }
  function remapSelect(t) {
    const sel = h('select', { class: 'm' },
      h('option', { value: '' }, '— UNBIND —'),
      (info.adapters || []).map(a => h('option', { value: a.ip, selected: a.ip === t.bind?.ipv4 },
        `${a.ip} · ${a.name}${a.usedBy.filter(n => n !== t.name).length ? ` · ${a.usedBy.filter(n => n !== t.name).join(', ')}` : ''}`)));
    sel.onchange = async () => { remapId = null; await post({ id: t.id, remap: { ipv4: sel.value || null } }); };
    sel.onblur = () => { setTimeout(() => { if (remapId === t.id) { remapId = null; draw(); } }, 150); };
    setTimeout(() => sel.focus());
    return sel;
  }
  function rdmCell(t) {
    if (!t.rdmCapable) return h('td', { class: 'dim m' }, '—');
    return h('td', {}, h('div', { class: 'seg' }, [false, true].map(v =>
      h('button', { class: t.rdm === v ? 'sel' : '', disabled: busy, title: v ? 'ALLOW RDM ON THIS TARGET (NO RDM ENGINE YET: ARMED ONLY)' : 'NO RDM ON THIS TARGET',
        onclick: () => t.rdm !== v && post({ id: t.id, set: { rdm: v } }) }, v ? 'ON' : 'OFF'))));
  }
  async function rename(t) {
    const n = await Q.prompt(`NAME FOR ${t.name}`, t.name);
    if (n && U(n) !== t.name) post({ id: t.id, set: { name: n } });
  }
  async function universes(t) {
    const v = await Q.prompt(t.kind === 'serial' ? `UNIVERSE FOR ${t.name}: ONE NUMBER, E.G. 5` : `UNIVERSES FOR ${t.name}: ALL, OR E.G. 1-4,9`, t.universesText);
    if (v != null && v !== t.universesText) post({ id: t.id, set: { universes: v } });
  }
  async function targetPriority(t) {
    const v = await Q.prompt(`sACN PRIORITY FOR ${t.name}: 0-200, BLANK = SHOW`, t.priority ?? '');
    if (v != null && String(v) !== String(t.priority ?? '')) post({ id: t.id, set: { priority: v === '' ? null : v } });
  }
  async function protocol(t) {
    const serial = t.kind === 'serial';
    const p = serial ? (t.protocol === 'usbpro' ? 'usbopen' : 'usbpro') : t.protocol === 'sacn' ? 'artnet' : 'sacn';
    const warn = p === 'sacn' && t.rdm ? ' RDM GOES OFF.' : '';
    const lab = { sacn: 'sACN', artnet: 'ART-NET', usbpro: 'USB PRO (ENTTEC DMX USB PRO, ULTRADMX)', usbopen: 'USB OPEN (ENTTEC OPEN DMX, BREAK MADE BY THE PC)' }[p];
    if (!await Q.confirm(`${t.name}: ${t.protocolLabel} → ${lab}.${warn}`, 'CHANGE')) return;
    post({ id: t.id, set: { protocol: p } });
  }
  async function dest(t) {
    const v = await Q.prompt(`ART-NET DESTINATION FOR ${t.name} (BLANK = BROADCAST ON ITS ADAPTER)`, t.dest || '');
    if (v != null && v !== (t.dest || '')) post({ id: t.id, set: { dest: v || null } });
  }
  async function remove(t) {
    if (!await Q.confirm(t.kind === 'serial' ? `REMOVE ${t.name}? ITS DMX LINE GOES TO ZERO.` : `REMOVE ${t.name}? ITS RECEIVERS HEAR STREAM TERMINATED.`, 'REMOVE', true)) return;
    if (liveId === t.id) closeLive();
    post({ id: t.id, remove: true });
  }
  function rowFor(t) {
    const c = {
      state: h('td', { class: 'm ' + tone(t.state), title: t.lastError || '' }, t.stateText),
      bind: remapId === t.id ? h('td', {}, t.kind === 'serial' ? portSelect(t) : remapSelect(t)) : bindCell(t),
      pkts: h('td', { class: 'm bignum' }, String(t.packets)),
      err: h('td', { class: 'm bignum' + (t.errors ? ' warn' : ''), title: t.lastError || '' }, String(t.errors)),
    };
    const on = h('input', { type: 'checkbox', checked: t.enabled, disabled: busy });
    on.onchange = () => post({ id: t.id, set: { enabled: on.checked } }, true);
    const route = t.bind?.strategy === 'route';
    const menu = () => [
      { label: 'RENAME…', run: () => rename(t) },
      ...(t.live ? [{ label: liveId === t.id ? 'CLOSE LIVE' : 'LIVE', run: () => (liveId === t.id ? closeLive() : openLive(t.id)) }] : []),
      ...(route ? [] : [{ label: t.kind === 'serial' ? 'PORT' : 'REMAP', run: () => { remapId = t.id; draw(); } }]),
      ...(t.protocol === 'artnet' ? [{ label: 'DEST', run: () => dest(t) }] : []),
      { label: 'REMOVE…', danger: true, run: () => remove(t) }];
    c.row = h('tr', { 'data-id': t.id, ...Q.contextMenu(menu) },
      h('td', {}, on),
      h('td', {}, h('button', { class: 'm', title: 'RENAME', onclick: () => rename(t) }, t.name)),
      h('td', {}, h('button', { class: 'm', title: route ? '' : t.kind === 'serial' ? 'USB PRO / USB OPEN' : 'sACN / ART-NET', disabled: route, onclick: () => protocol(t) }, t.protocolLabel)),
      c.bind,
      c.state,
      h('td', {}, h('button', { class: 'm', onclick: () => universes(t) }, t.universesText)),
      h('td', {}, t.priorityCapable ? h('button', { class: 'm' + (t.priority != null ? ' sel' : ''), title: 'BLANK = SHOW PRIORITY', onclick: () => targetPriority(t) }, t.priority ?? 'SHOW') : h('span', { class: 'dim m' }, '—')),
      rdmCell(t),
      c.pkts, c.err,
      h('td', {}, h('button', { class: liveId === t.id ? 'sel' : '', disabled: !t.live, onclick: () => (liveId === t.id ? closeLive() : openLive(t.id)) }, 'LIVE')),
      h('td', { class: 'row', style: { gap: '4px' } },
        route ? null : h('button', { onclick: () => { remapId = t.id; draw(); } }, t.kind === 'serial' ? 'PORT' : 'REMAP'),
        t.protocol === 'artnet' ? h('button', { onclick: () => dest(t) }, 'DEST') : null,
        h('button', { class: 'danger', onclick: () => remove(t) }, 'REMOVE')));
    cells.set(t.id, c);
    return c.row;
  }
  function table() {
    cells.clear();
    const rows = (info.targets || []).map(rowFor);
    if (info.optionalSlot) {
      rows.push(h('tr', { class: 'dim' }, h('td', {}), h('td', { class: 'm', colspan: 2 }, 'OPTIONAL NET'), h('td', { class: 'm', colspan: 8 }, 'NOT NAMED'),
        h('td', {}, h('button', { onclick: () => add('optional') }, 'ADD'))));
    }
    return h('table', { class: 't' },
      h('tr', {}, ['ON', 'NAME', 'PROTOCOL', 'BIND', 'STATE', 'UNIVERSES', 'PRIORITY', 'RDM', 'PKTS', 'ERR', 'LIVE', ''].map(x => h('th', {}, x))),
      rows.length ? rows : h('tr', {}, h('td', { class: 'dim m', colspan: 12 }, 'NO OUTPUT TARGETS')));
  }
  async function add(role = null) {
    const name = await Q.prompt(role === 'optional' ? 'NAME FOR THE OPTIONAL NETWORK' : 'TARGET NAME', '');
    if (!name) return;
    const r = await post({ add: { name, role } });
    if (r?.ok) { const t = r.targets.find(x => x.name === U(name).trim()); if (t) { remapId = t.id; draw(); } }
  }
  async function addUsb() {
    const name = await Q.prompt('NAME FOR THE USB DMX LINE (E.G. RACK 1)', '');
    if (!name) return;
    const r = await post({ add: { name, protocol: 'usbpro' } });
    if (r?.ok) { const t = r.targets.find(x => x.name === U(name).trim()); if (t) { remapId = t.id; draw(); } }
  }
  function actions() {
    const missing = info.missingRoles || [];
    const routeListed = (info.targets || []).some(t => t.bind?.strategy === 'route');
    return h('div', { class: 'row', style: { gap: '8px', margin: '8px 0', flexWrap: 'wrap' } },
      h('button', { class: 'on', onclick: () => add() }, '+ NETWORK TARGET'),
      h('button', { onclick: addUsb, title: 'ENTTEC DMX USB PRO OR OPEN DMX: ONE LINE, ONE UNIVERSE' }, '+ USB DMX'),
      missing.length ? h('button', { onclick: () => post({ applyProfile: true }) }, `ADD PROFILE ROWS · ${missing.map(m => m.label).join(', ')}`) : null,
      routeListed ? null : h('button', { onclick: () => post({ add: { route: true, name: 'OS ROUTE' } }) }, '+ OS ROUTE'));
  }

  // ---------- PRIORITY ----------
  const span = list => { const v = [...new Set(list || [])].sort((a, b) => a - b); return !v.length ? '—' : v[0] === v[v.length - 1] ? String(v[0]) : `${v[0]}-${v[v.length - 1]}`; };
  // A show universe's priority, saved into the space that owns it (a show edit: both pair copies get it).
  async function universePriority(u, cur) {
    const v = await Q.prompt(`SHOW sACN PRIORITY FOR UNIVERSE ${u}: 0-200`, cur ?? '');
    if (v == null || v === '' || String(v) === String(cur)) return;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 200) return Q.toast('PRIORITY: 0-200', true);
    Q.doc = null; const doc = await Q.loadDoc();
    const [sid, S] = Object.entries(doc.spaces || {}).find(([, S]) => Object.keys(S.universes || {}).map(Number).includes(u)) || [];
    if (!sid) return Q.toast(`UNIVERSE ${u} NOT IN A SPACE`, true);
    const universes = Object.fromEntries(Object.entries(S.universes).map(([k, o]) => [k, +k === u ? { ...(o || {}), priority: n } : o]));
    const r = await Q.send({ op: 'config', section: 'spaces', key: sid, value: { ...S, universes } });
    Q.doc = null; Q.toast(r.message || (r.ok ? `U ${u} PRIORITY ${n}` : 'REFUSED'), !r.ok);
    if (r.ok) { await load(); draw(); }
  }
  async function allPriority() {
    const v = await Q.prompt('SHOW sACN PRIORITY FOR EVERY UNIVERSE: 0-200', '');
    if (v == null || v === '') return;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 200) return Q.toast('PRIORITY: 0-200', true);
    if (!await Q.confirm(`EVERY SHOW UNIVERSE TO ${n}. CONTINUE?`, 'SET')) return;
    Q.doc = null; const doc = await Q.loadDoc();
    for (const [sid, S] of Object.entries(doc.spaces || {})) {
      const universes = Object.fromEntries(Object.entries(S.universes || {}).map(([k, o]) => [k, { ...(o || {}), priority: n }]));
      const r = await Q.send({ op: 'config', section: 'spaces', key: sid, value: { ...S, universes } });
      if (!r.ok) { Q.toast(r.message || 'REFUSED', true); break; }
    }
    Q.doc = null; await load(); draw();
  }
  async function otherConsole() {
    const o = info.other || {};
    const name = await Q.prompt('OTHER CONSOLE ON THESE UNIVERSES (E.G. EOS). BLANK = NONE', o.name || 'EOS');
    if (name == null) return;
    if (!name.trim()) return post({ other: null });
    const pri = await Q.prompt(`${U(name)} sACN PRIORITY: 0-200`, o.priority ?? 90);
    if (pri == null || pri === '') return;
    post({ other: { name, priority: pri } });
  }
  function priority() {
    const plan = info.plan || { rows: [], warnings: [] };
    const paired = info.pairOffset != null;
    return h('div', { style: { marginTop: '14px' } },
      h('div', { class: 'row', style: { gap: '10px', alignItems: 'center', flexWrap: 'wrap' } },
        h('span', { class: 'hd' }, 'sACN PRIORITY'),
        h('span', { class: 'hd', style: { marginLeft: '8px' } }, 'OTHER CONSOLE'),
        h('button', { class: 'm', onclick: otherConsole }, info.other ? `${info.other.name} ${info.other.priority}` : 'NONE'),
        h('span', { class: 'dim m' }, paired ? `PAIR STANDBY −${info.pairOffset} (SYSTEM > FAILOVER)` : 'NOT PAIRED'),
        info.mode === 'backup' ? h('span', { class: 'dim m' }, `MODE BACKUP −${info.backupOffset}`) : null,
        h('span', { style: { flex: 1 } }),
        h('button', { onclick: allPriority }, 'SET ALL UNIVERSES')),
      h('table', { class: 't' },
        h('tr', {}, ['UNIVERSE', 'SHOW', 'LIVE', paired ? 'STANDBY' : null, info.other ? info.other.name : null].filter(x => x != null).map(x => h('th', {}, x))),
        plan.rows.map(r => {
          const lo = r.live.length ? Math.min(...r.live) : null, slo = r.standby?.length ? Math.min(...r.standby) : null, op = info.other?.priority;
          return h('tr', {},
            h('td', { class: 'm' }, String(r.u)),
            h('td', {}, h('button', { class: 'm', title: 'SHOW PRIORITY (BOTH COPIES)', onclick: () => universePriority(r.u, r.show) }, String(r.show))),
            h('td', { class: 'm' + (op != null && lo != null && lo <= op ? ' warn' : '') }, r.sent ? span(r.live) : 'NOT SENT'),
            paired ? h('td', { class: 'm' + (op != null && slo != null && slo <= op ? ' warn' : '') }, span(r.standby)) : null,
            info.other ? h('td', { class: 'm dim' }, String(op)) : null);
        })),
      plan.warnings.map(w => h('div', { class: 'warn m' }, w)),
      h('p', { class: 'dim m' }, 'SHOW: PER UNIVERSE, IN THE SHOW, BOTH COPIES. TARGET PRIORITY: THIS MACHINE, OVERRIDES THE SHOW. QLX MUST BE ABOVE THE OTHER CONSOLE LIVE AND STANDBY.'));
  }

  // ---------- KILL (off the main UI; pair-wide) ----------
  async function kill() {
    const how = killHow;
    const text = how === 'stop' ? 'STOP SENDING. RECEIVERS HOLD THE LAST LOOK, OR TAKE A LOWER-PRIORITY CONSOLE AFTER THE sACN TIMEOUT.'
      : 'SEND STREAM TERMINATED. RECEIVERS DROP QLX AT ONCE: A LOWER-PRIORITY CONSOLE TAKES OVER, ELSE THEIR LOSS SETTING.';
    if (!await Q.confirm(`KILL OUTPUT: ${text}${info.pairOffset != null ? ' BOTH PAIR COPIES.' : ''} CONTINUE?`, 'KILL', true)) return;
    busy = true;
    const r = await Q.call('POST', '/api/outputs/kill', { how });
    busy = false; Q.toast(r.message || (r.ok ? 'KILLED' : 'REFUSED'), !r.ok);
    await load(); draw();
  }
  async function release() {
    if (!await Q.confirm(`RELEASE: QLX SENDS AGAIN AT ITS PRIORITY${info.pairOffset != null ? ' (BOTH PAIR COPIES)' : ''}. CONTINUE?`, 'RELEASE', true)) return;
    busy = true;
    const r = await Q.call('POST', '/api/outputs/release', {});
    busy = false; Q.toast(r.message || (r.ok ? 'RELEASED' : 'REFUSED'), !r.ok);
    await load(); draw();
  }
  function killBlock() {
    const k = info.kill;
    return h('details', { open: !!k, style: { marginTop: '14px' } },
      h('summary', { class: 'hd' + (k ? ' warn' : '') }, k ? `KILLED · ${k.how === 'terminate' ? 'TERMINATED' : 'STOPPED'}` : 'KILL OUTPUT'),
      k ? h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', margin: '6px 0' } },
        h('span', { class: 'warn m' }, `SINCE ${k.at ? new Date(k.at).toLocaleTimeString() : '—'}${k.by ? ` · ${U(k.by)}` : ''}`),
        h('button', { class: 'on', disabled: busy, onclick: release }, 'RELEASE'))
        : h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', margin: '6px 0', flexWrap: 'wrap' } },
          h('div', { class: 'seg' }, [['stop', 'STOP SENDING · RECEIVERS HOLD'], ['terminate', 'STREAM TERMINATED · DROP NOW']].map(([v, l]) =>
            h('button', { class: killHow === v ? 'sel' : '', onclick: () => { killHow = v; draw(); } }, l))),
          h('button', { class: 'danger', disabled: busy, onclick: kill }, 'KILL OUTPUT')),
      h('p', { class: 'dim m' }, 'EVERY TARGET, sACN AND ART-NET. KEPT OVER A RESTART UNTIL RELEASE. PAIRED: BOTH COPIES; NEITHER TAKES OVER.'));
  }

  // ---------- RDM (USB PRO rows; Setup PIN; docs/design/rdm.md) ----------
  // The session lives in the server: it lends the line from the output sender, so a refresh never leaves it paused.
  let rdm = null, rdmTimer = null, rdmBusy = '';
  async function rdmLoad() { rdm = await Q.call('GET', '/api/rdm'); }
  async function rdmCall(path, body, quiet) {
    if (rdmBusy) return null;
    rdmBusy = path; rdmDraw();
    const r = await Q.call('POST', '/api/rdm/' + path, body || {});
    rdmBusy = '';
    if (!r.ok || !quiet) Q.toast(r.message || (r.ok ? 'OK' : 'REFUSED'), !r.ok);
    await rdmLoad(); rdmDraw();
    clearInterval(rdmTimer);
    rdmTimer = rdm?.open ? setInterval(async () => { if (!rdmBusy && rootEl) { await rdmLoad(); rdmDraw(); } else if (!rootEl) clearInterval(rdmTimer); }, 5000) : null;
    return r;
  }
  async function rdmOpen(t) {
    if (!await Q.confirm(`RDM ON ${t.name} (${t.port}). THIS LINE IS MINE AND ITS NODE OUTPUT IS OFF. SHOW OUTPUT ON THIS LINE PAUSES (ZERO) UNTIL CLOSE.`, 'OPEN')) return;
    await rdmCall('open', { target: t.id, mine: true });
  }
  async function rdmAddress(d) {
    const v = await Q.prompt(`START ADDRESS FOR ${d.uid} ${U(d.label || d.model)} (NOW ${d.address}), 1-512`, String(d.address));
    if (v == null || v === '' || Number(v) === d.address) return;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 512) return Q.toast('ADDRESS: 1-512', true);
    const clash = (rdm.devices || []).filter(x => x.uid !== d.uid && n < x.address + x.footprint && x.address < n + d.footprint).map(x => x.label || x.uid);
    if (!await Q.confirm(`${d.uid}: ADDRESS ${d.address} → ${n}.${clash.length ? ' OVERLAPS ' + clash.map(U).join(', ') + '.' : ''} THIS CHANGES THE FIXTURE.`, 'SET', true)) return;
    await rdmCall('set', { uid: d.uid, address: n });
  }
  async function rdmMode(d) {
    const v = await Q.prompt(`MODE NUMBER FOR ${d.uid} (NOW ${d.personality} OF ${d.personalities})`, String(d.personality));
    if (v == null || v === '' || Number(v) === d.personality) return;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > d.personalities) return Q.toast(`MODE: 1-${d.personalities}`, true);
    if (!await Q.confirm(`${d.uid}: MODE ${d.personality} → ${n}. THE FOOTPRINT CHANGES.`, 'SET', true)) return;
    await rdmCall('set', { uid: d.uid, personality: n });
  }
  const rdmBox = h('div', {});
  function rdmDraw() {
    if (!rdm) return;
    if (rdm.setup === false) { rdmBox.replaceChildren(h('p', { class: 'dim m' }, 'RDM: SETUP PIN')); return; }
    const usb = (info?.targets || []).filter(t => t.protocol === 'usbpro');
    if (!rdm.open && !usb.length) { rdmBox.replaceChildren(); return; }
    if (!rdm.open) {
      rdmBox.replaceChildren(h('div', { style: { marginTop: '14px' } },
        h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap' } }, h('span', { class: 'hd' }, 'RDM'),
          usb.map(t => h('button', { disabled: !!rdmBusy || rdm.onAir || rdm.follower || t.state === 'unbound', title: rdm.onAir ? 'ON AIR' : rdm.follower ? 'FOLLOWER' : '', onclick: () => rdmOpen(t) }, `OPEN ${t.name}`)),
          rdm.onAir ? h('span', { class: 'warn m' }, 'ON AIR') : null, rdm.follower ? h('span', { class: 'warn m' }, 'FOLLOWER COPY') : null),
        h('p', { class: 'dim m' }, 'USB PRO ONLY (NEVER sACN, NEVER USB OPEN). OPENING PAUSES THE SHOW ON THAT LINE. SETUP ONLY, OFF AIR.')));
      return;
    }
    const devs = rdm.devices || [];
    rdmBox.replaceChildren(h('div', { style: { marginTop: '14px' } },
      h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
        h('span', { class: 'hd' }, `RDM · ${U(rdm.name || '')} · ${rdm.port || ''}`),
        h('span', { class: 'warn m' }, 'SHOW OUTPUT ON THIS LINE: PAUSED'),
        rdm.busy ? h('span', { class: 'dim m' }, 'WORKING…') : null,
        h('span', { style: { flex: 1 } }),
        h('span', { class: 'dim m' }, `IDLE CLOSE IN ${Math.ceil((rdm.idleLeft || 0) / 60)} MIN`),
        h('button', { class: 'on', disabled: !!rdmBusy, onclick: () => rdmCall('discover', {}) }, rdmBusy === 'discover' ? 'DISCOVERING…' : 'DISCOVER'),
        h('button', { class: 'danger', disabled: !!rdmBusy, onclick: () => rdmCall('close', {}) }, 'CLOSE')),
      h('table', { class: 't' },
        h('tr', {}, ['UID', 'MANUFACTURER', 'MODEL', 'LABEL', 'MODE', 'ADDR', 'ID', ''].map(x => h('th', {}, x))),
        devs.length ? devs.map(d => h('tr', {},
          h('td', { class: 'm' }, d.uid), h('td', { class: 'm' }, U(d.manufacturer)), h('td', { class: 'm' }, U(d.model)), h('td', { class: 'm' }, U(d.label)),
          h('td', {}, h('button', { class: 'm', disabled: !!rdmBusy || !!d.error, onclick: () => rdmMode(d) }, U(d.mode || '—'))),
          h('td', {}, h('button', { class: 'm', disabled: !!rdmBusy || !!d.error, onclick: () => rdmAddress(d) }, d.error ? '—' : String(d.address))),
          h('td', {}, h('button', { class: d.identify ? 'sel' : '', disabled: !!rdmBusy, onclick: () => rdmCall('identify', { uid: d.uid, on: !d.identify }, true) }, 'IDENTIFY')),
          h('td', { class: 'warn m', title: d.error || '' }, d.error ? U(d.error) : ''))) : h('tr', {}, h('td', { class: 'dim m', colspan: 8 }, 'NO FIXTURES · DISCOVER'))),
      h('p', { class: 'dim m' }, 'AN ADDRESS OR MODE CHANGE IS WRITTEN TO THE FIXTURE AND READ BACK. IT DOES NOT CHANGE THE PATCH.')));
  }

  // ---------- adapters ----------
  function adapters() {
    const list = info.adapters || [];
    return h('details', { open: true, style: { marginTop: '12px' } },
      h('summary', { class: 'hd' }, `ADAPTERS ON THIS MACHINE · ${list.length}`),
      h('table', { class: 't' },
        h('tr', {}, ['NAME', 'ADDRESS', 'MASK', 'TARGETS'].map(x => h('th', {}, x))),
        list.length ? list.map(a => h('tr', {}, h('td', { class: 'm' }, a.name), h('td', { class: 'm' }, a.ip), h('td', { class: 'm dim' }, a.netmask || '—'),
          h('td', { class: 'm' + (a.usedBy.length ? '' : ' dim') }, a.usedBy.length ? a.usedBy.join(', ') : 'FREE')))
          : h('tr', {}, h('td', { class: 'dim m', colspan: 4 }, 'NO IPV4 ADAPTERS UP'))));
  }

  // ---------- LIVE: one target's last frame, 512 slots per universe ----------
  let liveEl = null;
  function openLive(id) { liveId = id; draw(); pollLive(); clearInterval(liveTimer); liveTimer = setInterval(pollLive, LIVE_MS); }
  function closeLive() { liveId = null; clearInterval(liveTimer); liveTimer = null; liveEl = null; draw(); }
  async function pollLive() {
    if (!liveId || !rootEl) return;
    const r = await Q.call('GET', `/api/outputs/live?id=${encodeURIComponent(liveId)}`);
    if (!liveEl || !r.ok) { if (!r.ok) closeLive(); return; }
    const head = `${r.name} · ${r.protocol} · ${r.bind} · ${r.stateText} · PKTS ${r.packets}`;
    liveEl.querySelector('[data-k="head"]').textContent = head;
    const body = liveEl.querySelector('[data-k="grids"]');
    const key = r.universes.map(u => u.universe).join(',');
    if (body.dataset.key !== key) {
      body.dataset.key = key;
      body.replaceChildren(...(r.universes.length ? r.universes.map(u => h('div', { class: 'olive-u' },
        h('div', { class: 'hd m' }, `U ${u.universe}`),
        h('div', { class: 'olive-grid', 'data-u': u.universe }, Array.from({ length: 512 }, (_, i) => h('i', { title: String(i + 1) })))))
        : [h('div', { class: 'dim m' }, 'NO UNIVERSES')]));
    }
    for (const u of r.universes) {
      const g = body.querySelector(`[data-u="${u.universe}"]`);
      if (!g) continue;
      const bytes = u.data ? Uint8Array.from(atob(u.data), ch => ch.charCodeAt(0)) : null;
      const kids = g.children;
      for (let i = 0; i < 512; i++) {
        const v = bytes ? bytes[i] : 0;
        const el = kids[i];
        if (el._v === v) continue;
        el._v = v;
        el.style.opacity = bytes ? String(0.08 + 0.92 * v / 255) : '0.04';
        el.title = `${i + 1} · ${v}`;
      }
    }
  }
  function livePanel() {
    if (!liveId) return null;
    liveEl = h('div', { class: 'olive', style: { marginTop: '12px' } },
      h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
        h('span', { class: 'hd' }, 'LIVE'), h('span', { class: 'm', 'data-k': 'head' }, '…'), h('span', { style: { flex: 1 } }),
        h('button', { onclick: () => Q.openDiagnostics('sacn') }, 'SACN MONITOR'),
        h('button', { onclick: closeLive }, 'CLOSE')),
      h('div', { 'data-k': 'grids', class: 'olive-body' }));
    return liveEl;
  }

  // ---------- draw / poll ----------
  const keyOf = i => JSON.stringify([i.mode, i.optionalSlot, i.unicast, i.engine, (i.missingRoles || []).length, i.other, i.kill, i.plan, i.pairOffset,
    (i.targets || []).map(t => [t.id, t.name, t.enabled, t.protocol, t.universesText, t.priority, t.rdm, t.bindText, t.dest, t.live]), (i.adapters || []).map(a => [a.ip, a.usedBy.join()])]);
  function draw() {
    if (!rootEl || !info) return;
    if (!info.ok && info.targets == null) { rootEl.replaceChildren(h('div', { class: 'pad warn m' }, U(info.message || 'OUTPUTS NOT AVAILABLE'))); return; }
    structKey = keyOf(info);
    rootEl.replaceChildren(h('div', { class: 'pad' },
      h('div', { class: 'hd', style: { marginBottom: '6px' } }, 'OUTPUTS'),
      strip(),
      table(),
      actions(),
      livePanel(),
      rdmBox,
      priority(),
      adapters(),
      killBlock(),
      h('p', { class: 'dim m' }, `THIS MACHINE ONLY · ${info.file || 'outputs.json'} · NOT IN THE SHOW, NOT SENT TO THE PAIR PEER`)));
    if (liveId) pollLive();
    rdmLoad().then(rdmDraw);
  }
  // Counters and states only: the table is rebuilt when something structural changed, never while REMAP is open.
  async function poll() {
    if (!rootEl || busy) return;
    const next = await Q.call('GET', '/api/outputs');
    if (!rootEl || !next.ok) return;
    info = next;
    if (remapId) return;
    if (keyOf(info) !== structKey) { draw(); return; }
    const sum = rootEl.querySelector('[data-k="summary"]');
    if (sum) sum.textContent = info.summary || '—';
    for (const t of info.targets || []) {
      const c = cells.get(t.id);
      if (!c) continue;
      c.state.textContent = t.stateText; c.state.className = 'm ' + tone(t.state); c.state.title = t.lastError || '';
      c.pkts.textContent = String(t.packets);
      c.err.textContent = String(t.errors); c.err.className = 'm bignum' + (t.errors ? ' warn' : ''); c.err.title = t.lastError || '';
    }
  }

  Q.addPage('outputs', {
    async mount(root) {
      rootEl = root; root.replaceChildren(h('div', { class: 'pad dim m' }, 'LOADING'));
      await load(); draw();
      clearInterval(timer); timer = setInterval(poll, POLL_MS);
    },
    leave() { if (rdm?.open) Q.call('POST', '/api/rdm/close', {}); rdm = null; clearInterval(rdmTimer); rdmTimer = null; rootEl = null; liveEl = null; liveId = null; remapId = null; clearInterval(timer); clearInterval(liveTimer); timer = liveTimer = null; },
    render() {},
  });
})();
