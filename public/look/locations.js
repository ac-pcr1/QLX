// Remote locations for SAVE AS / OPEN SHOW (src/look/locations.js), and SETUP > LOCATIONS.
// Calls (Q.locations):
//   list()                      -> { items: [{ id, kind, label, sync, where, available, reason, signin, auth }] }
//   files(loc)                  -> { items: [{ name, size, modified }] }
//   save(loc, name, replace)    -> { file, label } or { ok: false, code: 'EXISTS' }
//   open(loc, file)             -> replaces the show at once (Setup PIN); OPEN SHOW uses /api/show/open/read {loc, file}
//   connect / finish / disconnect, config(), edit({op, loc, id, detect, syncFolder, localFolder, autosave}), test(loc, id)   (Setup PIN)
// UI (Q.locations):
//   saveTo(loc, name)           SAVE AS to a location (EXISTS -> REPLACE?)
//   openSection(pick)           OPEN SHOW block: one list per location; pick({ loc, file, name, size })
//   add()                       ADD LOCATION… (asks the Setup PIN when locked)
//   connect flow, edit dialog, page 'locations' (SETUP > LOCATIONS)
// Secrets typed here go to locations.json on the engine machine only; the server never sends them back.
(() => {
  const Q = window.QLX;
  if (!Q) return;
  const { h } = Q;
  const U = s => String(s ?? '').toUpperCase();
  const KIND = { folder: 'FOLDER', s3: 'S3', gdrive: 'GOOGLE DRIVE', onedrive: 'ONEDRIVE', dropbox: 'DROPBOX' };
  const KIND_HINT = {
    folder: 'Network share or a sync folder (Google Drive, OneDrive, Dropbox for desktop). The sync client uploads.',
    s3: 'S3 or S3-compatible bucket. Credentials: keys here, an AWS profile, or this machine\'s AWS chain.',
    gdrive: 'Google Drive API. Either an OAuth client (TVs and Limited Input), signed in with a device code; or a service account: KEY FILE (path to its JSON key on the QLX machine) + FOLDER ID of a Shared Drive folder it can edit. No sign-in.',
    onedrive: 'OneDrive API (Microsoft Graph). Needs an app registration (public client). Sign in with a device code.',
    dropbox: 'Dropbox API. Needs an app key (App folder). Sign in by pasting a code.',
  };
  const fmtSize = n => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round((n || 0) / 1e3))} KB`);
  const fmtWhen = t => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const showName = f => String(f).replace(/\.qlx\.json$/i, '');

  const api = {
    list: () => Q.call('GET', '/api/locations'),
    files: loc => Q.call('GET', `/api/locations/files?loc=${encodeURIComponent(loc)}`),
    save: (loc, name, replace = false) => Q.call('POST', '/api/locations/save', { loc, name, replace }),
    open: (loc, file) => Q.call('POST', '/api/locations/open', { loc, file }),
    connect: loc => Q.call('POST', '/api/locations/connect', { loc }),
    finish: (loc, code) => Q.call('POST', '/api/locations/finish', { loc, code }),
    disconnect: loc => Q.call('POST', '/api/locations/disconnect', { loc }),
    config: () => Q.call('GET', '/api/locations/config'),
    edit: body => Q.call('POST', '/api/locations/config', body),
    test: (loc, id = null) => Q.call('POST', '/api/locations/test', { loc, id }),
  };

  // A modal; resolves with what close(value) was given ('' on Escape).
  const modal = (cls, kids, focus) => new Promise(res => {
    const d = h('dialog', { class: `show-io locdlg ${cls}` }, ...kids(v => d.close(v)));
    d.onclose = () => { res(d.returnValue || ''); d.remove(); };
    document.body.append(d); d.showModal(); (focus ? d.querySelector(focus) : null)?.focus();
  });

  // The Setup PIN, asked in place when Setup is locked.
  async function ensureSetup() {
    if (Q.setupOk) return true;
    const pin = h('input', { type: 'password', class: 'm', inputmode: 'numeric', autocomplete: 'off', placeholder: 'SETUP PIN', 'aria-label': 'Setup PIN', style: { width: '100%' } });
    pin.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); pin.closest('dialog').close('ok'); } });
    const v = await modal('locpin', close => [h('div', { class: 'hd' }, 'SETUP PIN'), h('div', { class: 'dim m' }, 'LOCATIONS ARE SETUP CONFIG.'), pin,
      h('menu', {}, h('button', { onclick: () => close('') }, 'CANCEL'), h('button', { class: 'on', onclick: () => close('ok') }, 'UNLOCK'))], 'input');
    if (v !== 'ok' || !pin.value) return false;
    const r = await Q.unlock(pin.value);
    if (!r.ok) Q.toast(r.message || 'WRONG PIN', true);
    return !!r.ok;
  }

  // ---- sign-in (Google / OneDrive device code, Dropbox pasted code) ----
  async function connect(item) {
    if (!await ensureSetup()) return false;
    const r = await api.connect(item.id);
    Q.actionResult(`CONNECT ${U(item.label)}`, r);
    if (!r.ok) { Q.toast(r.message || 'NOT STARTED', true); return false; }
    const s = r.auth?.signin || {};
    if (s.mode === 'paste') {
      const code = h('input', { class: 'm', autocomplete: 'off', placeholder: 'CODE', style: { width: '100%' } });
      const v = await modal('locsign', close => [h('div', { class: 'hd' }, `CONNECT ${U(item.label)}`),
        h('ol', { class: 'm locsteps' },
          h('li', {}, 'OPEN ', h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, 'DROPBOX SIGN-IN'), ' AND ALLOW.'),
          h('li', {}, 'PASTE THE CODE DROPBOX SHOWS.')),
        code, h('menu', {}, h('button', { onclick: () => close('') }, 'CANCEL'), h('button', { class: 'on', onclick: () => close('ok') }, 'CONNECT'))], 'input');
      if (v !== 'ok' || !code.value.trim()) return false;
      const f = await api.finish(item.id, code.value.trim());
      Q.actionResult(`CONNECT ${U(item.label)}`, f);
      Q.toast(f.ok ? `CONNECTED ${U(item.label)}${f.auth?.account ? ` · ${U(f.auth.account)}` : ''}` : f.message || 'NOT CONNECTED', !f.ok);
      return !!f.ok;
    }
    if (s.mode !== 'device') { Q.toast('NO SIGN-IN STARTED', true); return false; }
    // Device code: the server polls the provider; this dialog polls the server.
    const stat = h('div', { class: 'm dim' }, 'WAITING FOR SIGN-IN');
    let timer = null, done = false;
    const v = await modal('locsign', close => {
      const tick = async () => {
        if (!stat.isConnected) return;   // dialog closed
        const l = await api.list();
        if (!stat.isConnected) return;
        const x = (l.items || []).find(i => i.id === item.id);
        const a = x?.auth || {};
        if (a.connected) { done = true; stat.textContent = `CONNECTED${a.account ? ` · ${U(a.account)}` : ''}`; stat.className = 'm on'; setTimeout(() => close('ok'), 800); return; }
        if (a.signin?.state === 'error' || a.signin?.state === 'expired') { stat.textContent = U(a.signin.message || 'SIGN-IN FAILED'); stat.className = 'm warn'; return; }
        timer = setTimeout(tick, 2500);
      };
      timer = setTimeout(tick, 2500);
      return [h('div', { class: 'hd' }, `CONNECT ${U(item.label)}`),
        h('ol', { class: 'm locsteps' },
          h('li', {}, 'OPEN ', h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, String(s.url || '').replace(/^https?:\/\//, '')), ' ON ANY DEVICE.'),
          h('li', {}, 'ENTER THIS CODE AND ALLOW:')),
        h('div', { class: 'loccode m' }, s.code || '—',
          h('button', { type: 'button', title: 'Copy the code', onclick: () => navigator.clipboard?.writeText(s.code || '').then(() => Q.toast('CODE COPIED'), () => {}) }, 'COPY')),
        stat,
        h('menu', {}, h('button', { onclick: () => close('') }, 'CLOSE'))];
    });
    clearTimeout(timer);
    if (done) Q.toast(`CONNECTED ${U(item.label)}`);
    else if (v !== 'ok') Q.feedback(`CONNECT ${U(item.label)} · ${done ? 'OK' : 'NOT FINISHED'}`, !done);
    return done;
  }

  // ---- add / edit ----
  // cfg: from config(); existing: a config entry (EDIT) or null (ADD). Resolves to the saved id or null.
  async function editDialog(cfg, existing = null, startKind = null) {
    const kinds = cfg.kinds || {};
    let kind = existing?.kind || startKind || 'folder';
    const vals = { ...(existing || {}) };
    const body = h('div', {});
    const testLine = h('div', { class: 'm dim loctest' }, '');
    // The app's own sign-in client (a build's): GOOGLE DRIVE is one CONNECT unless ADVANCED fields are filled.
    const builtin = () => !!cfg.builtin?.[kind];
    const advSet = () => (kinds[kind] || []).some(f => f.advanced && (vals[f.key] || existing?.secretSet?.[f.key]));
    const quick = () => !existing && builtin() && !advSet();
    let saveBtn = null;
    const saveLabel = () => (quick() ? 'CONNECT' : 'SAVE');
    const relabel = () => { if (saveBtn) saveBtn.textContent = saveLabel(); };
    const read = () => {
      const o = { kind, label: vals.label || '', probe: vals.probe || '' };
      for (const f of kinds[kind] || []) if (vals[f.key] != null) o[f.key] = vals[f.key];
      return o;
    };
    const field = (key, label, { secret = false, set = false, ph = '', required = false } = {}) => {
      const inp = h('input', { class: 'm', type: secret ? 'password' : 'text', autocomplete: 'off', spellcheck: 'false', value: vals[key] || '',
        placeholder: secret && set ? 'SAVED · BLANK KEEPS IT' : ph, oninput: e => { vals[key] = e.target.value; testLine.textContent = ''; relabel(); } });
      return h('label', { class: 'locfield' }, h('span', { class: 'k' }, `${label}${required ? ' *' : ''}`), inp);
    };
    const fieldFor = f => field(f.key, f.label, { secret: f.secret, set: existing?.secretSet?.[f.key], required: f.required && !f.unless && !(f.builtin && builtin()),
      ph: { region: 'us-east-1', tenant: 'common', folder: kind === 'onedrive' ? 'APP FOLDER' : 'QLX', prefix: 'qlx/shows', endpoint: 'https://… (S3-COMPATIBLE)', profile: 'AWS PROFILE NAME',
        keyFile: 'SERVICE ACCOUNT ONLY: FULL PATH TO THE .json KEY', folderId: 'SERVICE ACCOUNT ONLY: FROM THE FOLDER\'S URL' }[f.key] || '' });
    const draw = () => {
      const fs = kinds[kind] || [];
      relabel();
      const sync = kind === 'folder' && !existing ? (cfg.detected || []) : [];
      Q.put(body,
        existing ? h('div', { class: 'k' }, `TYPE · ${KIND[kind]}`)
          : h('div', { class: 'seg loctypes' }, Object.keys(KIND).map(k => h('button', { type: 'button', class: k === kind ? 'sel' : '', onclick: () => { kind = k; testLine.textContent = ''; draw(); } }, KIND[k]))),
        h('p', { class: 'dim m' }, kind === 'gdrive' && builtin() ? 'Google Drive: My Drive/QLX. Sign in with a code.' : KIND_HINT[kind]),
        sync.length ? h('div', { class: 'locsync' }, h('span', { class: 'k' }, 'FOUND ON THIS COMPUTER'),
          sync.map(s => h('button', { type: 'button', title: s.path, onclick: () => { vals.path = s.path; vals.label = vals.label || s.label; draw(); } }, `${U(s.label)} · ${s.path}`))) : null,
        field('label', 'LABEL', { ph: KIND[kind] }),
        fs.filter(f => !f.advanced).map(fieldFor),
        fs.some(f => f.advanced) ? h('details', { class: 'locadv', open: advSet() || !builtin() },
          h('summary', { class: 'k' }, 'ADVANCED'),
          builtin() ? h('p', { class: 'dim m' }, 'Own OAuth client, or a service account. Blank: built-in sign-in.') : null,
          fs.filter(f => f.advanced).map(fieldFor)) : null,
        h('details', { class: 'locadv', open: !!vals.probe },
          h('summary', { class: 'k' }, 'ONLY WHEN REACHABLE'),
          field('probe', 'PROBE', { ph: 'tcp://host:443 · dns:host · https://…' }),
          h('p', { class: 'dim m' }, 'Shown only while this answers.')));
    };
    draw();
    for (;;) {
      const v = await modal('locedit', close => [h('div', { class: 'hd' }, existing ? `EDIT ${U(existing.label || existing.id)}` : 'ADD LOCATION'),
        body, testLine,
        h('menu', {},
          h('button', { onclick: () => close('') }, 'CANCEL'),
          h('button', { type: 'button', onclick: async e => {
            e.preventDefault(); testLine.textContent = 'TESTING'; testLine.className = 'm dim loctest';
            const r = await api.test(read(), existing?.id || null);
            testLine.textContent = `${U(r.message || (r.ok ? 'OK' : 'FAILED'))}${r.where ? ` · ${r.where}` : ''}`;
            testLine.className = `m loctest ${r.ok ? 'on' : 'warn'}`;
          } }, 'TEST'),
          saveBtn = h('button', { class: 'on', onclick: () => close('save') }, saveLabel()))], 'input');
      if (v !== 'save') return null;
      const r = await api.edit(existing ? { op: 'edit', id: existing.id, loc: read() } : { op: 'add', loc: read() });
      Q.actionResult(existing ? 'EDIT LOCATION' : 'ADD LOCATION', r);
      if (r.ok) { Q.toast(r.message); return r.id; }
      Q.toast(r.message || 'NOT SAVED', true);   // stays open with what was typed
    }
  }

  // ADD LOCATION…: config, then sign-in for the API kinds.
  async function add(kind = null) {
    if (!await ensureSetup()) return null;
    const cfg = await api.config();
    if (!cfg.ok) { Q.toast(cfg.message || 'CAN\'T READ LOCATIONS', true); return null; }
    const id = await editDialog(cfg, null, kind);
    if (!id) return null;
    const x = ((await api.list()).items || []).find(i => i.id === id);
    // The built-in client: CONNECT was the button pressed, so sign in now. Any other: ask.
    if (x && x.signin === 'oauth' && !x.auth?.connected && (x.auth?.builtinClient || await Q.confirm(`${U(x.label)}: SIGN IN NOW?`, 'CONNECT'))) await connect(x);
    Q.pages.locations?.reload?.();
    return id;
  }

  // ---- SAVE AS ----
  async function saveTo(loc, name, label = loc) {
    let r = await api.save(loc, name);
    const declined = !r.ok && r.code === 'EXISTS' && !await Q.confirm(`${U(name)} IS ALREADY IN ${U(label)}. REPLACE IT?`, 'REPLACE', true);
    if (!r.ok && r.code === 'EXISTS' && !declined) r = await api.save(loc, name, true);
    Q.saveResult(U(label), r, declined);
    if (!r.ok) { if (!declined) Q.toast(r.message || 'NOT SAVED', true); return r; }
    Q.toast(`${r.message} · ${showName(r.file)}`);
    return r;
  }
  // Locations SAVE AS offers: every one the server lists. Not ready ones come back disabled with the reason.
  async function saveTargets() {
    const l = await api.list().catch(() => ({ items: [] }));
    return l.items || [];
  }

  // ---- OPEN SHOW block ----
  function openSection(pick, closeOuter = () => {}) {
    const box = h('div', { class: 'locopen' }, h('div', { class: 'dim m' }, 'LOCATIONS · LOADING'));
    (async () => {
      const items = await saveTargets();
      if (!items.length) { box.replaceChildren(); return; }
      box.replaceChildren(...items.map(x => {
        const rows = h('tbody', {}, h('tr', {}, h('td', { class: 'dim m' }, x.available ? 'LOADING' : U(x.reason))));
        const head = h('div', { class: 'k', title: x.where || '' }, `${U(x.label)} · ${KIND[x.kind] || U(x.kind)}${x.sync ? ' · SYNC FOLDER' : ''}`,
          !x.available && x.signin === 'oauth' ? h('button', { type: 'button', onclick: async () => { if (await connect(x)) { closeOuter(); } } }, 'CONNECT…') : null,
          !x.available && x.signin === 'config' ? h('button', { type: 'button', onclick: async () => { closeOuter(); await page(); } }, 'SETUP…') : null);
        if (x.available) api.files(x.id).then(r => {
          if (!r.ok) return rows.replaceChildren(h('tr', {}, h('td', { class: 'warn m' }, U(r.message || 'CAN\'T LIST'))));
          const fs = r.items || [];
          rows.replaceChildren(...(fs.length ? fs.map(f => h('tr', {},
            h('td', { class: 'rowname' }, U(showName(f.name))),
            h('td', { class: 'dim m' }, fmtWhen(f.modified)),
            h('td', { class: 'dim m' }, f.size != null ? fmtSize(f.size) : ''),
            h('td', {}, h('button', { onclick: () => pick({ loc: x.id, file: f.name, name: f.name, size: f.size }) }, 'OPEN…'))))
            : [h('tr', {}, h('td', { class: 'dim m' }, 'NO SHOWS HERE YET.'))]));
        });
        return h('div', { class: 'locblock' }, head, h('div', { class: 'histlist' }, h('table', { class: 't' }, rows)));
      }));
    })();
    return box;
  }

  // Go to SETUP > LOCATIONS.
  async function page() {
    if (Q.mode !== 'setup' && !await Q.setMode('setup')) return;
    Q.go('locations');
  }

  // ---- SETUP > LOCATIONS ----
  let rootEl = null, view = null, live = [], busy = false;
  async function load() {
    const [c, l] = await Promise.all([api.config(), api.list()]);
    view = c; live = l.items || [];
  }
  const statusOf = x => {
    if (!x) return h('span', { class: 'dim m' }, '—');
    if (x.available) return h('span', { class: 'm on' }, x.auth?.account ? `OK · ${U(x.auth.account)}` : 'OK');
    return h('span', { class: 'm warn' }, U(x.reason || 'NOT READY'));
  };
  async function act(fn) { if (busy) return; busy = true; try { await fn(); } finally { busy = false; await load(); draw(); } }
  function draw() {
    if (!rootEl) return;
    if (!view?.ok) { rootEl.replaceChildren(h('div', { class: 'pad warn m' }, U(view?.message || 'CAN\'T READ LOCATIONS'))); return; }
    const byId = new Map(live.map(x => [x.id, x]));
    const row = (L, ro) => {
      const x = byId.get(String(L.id).toLowerCase()) || byId.get(L.id);
      const oauth = x?.signin === 'oauth';
      // One list feeds the row's buttons and its right-click / long-press menu.
      const acts = [
        { label: 'TEST', disabled: ro, run: () => act(async () => { const r = await api.test(L, ro ? null : L.id); Q.toast(`${U(L.label || L.id)} · ${U(r.message)}`, !r.ok); }) },
        oauth && !x.auth?.connected ? { label: 'CONNECT…', cls: 'on', run: () => act(() => connect(x)) } : null,
        oauth && x.auth?.connected ? { label: 'DISCONNECT', run: () => act(async () => {
          if (!await Q.confirm(`DISCONNECT ${U(x.label)}? FILES THERE STAY.`, 'DISCONNECT', true)) return;
          const r = await api.disconnect(x.id); Q.actionResult('DISCONNECT', r); Q.toast(r.ok ? `DISCONNECTED ${U(x.label)}` : r.message, !r.ok);
        }) } : null,
        ro ? null : { label: 'EDIT…', run: () => act(async () => { await editDialog(view, L); }) },
        ro ? null : { label: 'REMOVE…', button: 'REMOVE', danger: true, run: () => act(async () => {
          if (!await Q.confirm(`REMOVE ${U(L.label || L.id)}? SIGN-IN FORGOTTEN. FILES THERE STAY.`, 'REMOVE', true)) return;
          const r = await api.edit({ op: 'remove', id: L.id }); Q.actionResult('REMOVE LOCATION', r); Q.toast(r.message, !r.ok);
        }) }].filter(Boolean);
      return h('tr', { ...Q.contextMenu(() => acts.filter(a => !a.disabled)) },
        h('td', { class: 'rowname' }, U(L.label || x?.label || L.id), h('div', { class: 'dim m' }, L.id)),
        h('td', { class: 'm' }, KIND[L.kind] || U(L.kind)),
        h('td', { class: 'dim m locwhere' }, x?.where || L.path || ''),
        h('td', {}, statusOf(x), L.probe ? h('div', { class: 'dim m' }, `PROBE ${L.probe}`) : null),
        h('td', { class: 'locacts' }, acts.map(a => h('button', { class: a.danger ? 'danger' : (a.cls || ''), disabled: !!a.disabled, onclick: a.run }, a.button || a.label))));
    };
    const syncShown = live.filter(x => x.sync);
    rootEl.replaceChildren(h('div', { class: 'pad locpage' },
      h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, 'STORAGE'),
        h('span', { class: 'count dim m', title: view.file || '' }, view.file || ''),
        h('button', { class: 'act on', onclick: () => act(() => add()) }, 'ADD LOCATION…')),
      h('p', { class: 'dim m' }, 'Where SAVE AS and OPEN SHOW can reach, beside the shows folder and this computer. Kept on this machine (locations.json), not in the show.'),
      h('table', { class: 't loctable' },
        h('tr', {}, ['NAME', 'TYPE', 'WHERE', 'STATUS', ''].map(t => h('th', {}, t))),
        (view.locations || []).length ? view.locations.map(L => row(L, false)) : h('tr', {}, h('td', { class: 'dim m', colspan: 5 }, 'NONE ADDED.')),
        (view.fromEnv || []).map(L => row(L, true))),
      (view.fromEnv || []).length ? h('p', { class: 'dim m' }, 'Rows without EDIT come from QLX_LOCATIONS (environment): read only here.') : null,
      h('div', { class: 'hd', style: { margin: '16px 0 6px' } }, 'ON THIS MACHINE'),
      h('div', { class: 'row locsub' },
        h('span', { class: 'k' }, 'LOCAL FOLDER'),
        h('b', { class: 'm', title: 'Where SAVE AS > THIS COMPUTER > FOLDER starts' }, view.localFolder || 'DOCUMENTS'),
        view.localFolderFromEnv ? h('span', { class: 'dim m' }, 'QLX_LOCAL_FOLDER') : null,
        h('button', { type: 'button', onclick: () => act(async () => {
          const v = await Q.prompt('LOCAL FOLDER: FULL PATH WHERE SAVE AS > THIS COMPUTER STARTS (BLANK: DOCUMENTS):', view.localFolder || '');
          if (v == null) return;
          const r = await api.edit({ op: 'localFolder', localFolder: v }); Q.actionResult('LOCAL FOLDER', r); Q.toast(r.message || (r.ok ? 'SAVED' : 'NOT SAVED'), !r.ok);
        }) }, 'CHANGE…')),
      h('div', { class: 'row locsub' },
        h('span', { class: 'k' }, 'AUTOSAVE ALSO TO'),
        (() => {
          const ids = [...(view.locations || []), ...(view.fromEnv || [])].map(L => String(L.id).toLowerCase());
          const opts = [...new Map([...live.filter(x => ids.includes(x.id) || x.sync), ...live].map(x => [x.id, x])).values()];
          const sel = h('select', { class: 'm', disabled: !!view.autosaveFromEnv, title: 'Every change is also written there as <show> (autosave)' },
            h('option', { value: '' }, 'NONE · SHOW FILE ONLY'),
            opts.map(x => h('option', { value: x.id, selected: view.autosave === x.id }, `${U(x.label)}${x.available ? '' : ` · ${U(x.reason || 'NOT READY')}`}`)),
            view.autosave && !opts.some(x => x.id === view.autosave) ? h('option', { value: view.autosave, selected: true }, `${U(view.autosave)} · NOT FOUND`) : null);
          sel.onchange = () => act(async () => {
            const r = await api.edit({ op: 'autosave', autosave: sel.value }); Q.actionResult('AUTOSAVE', r); Q.toast(r.message || (r.ok ? 'SAVED' : 'NOT SAVED'), !r.ok);
          });
          return sel;
        })(),
        view.autosaveFromEnv ? h('span', { class: 'dim m' }, 'QLX_AUTOSAVE_LOCATION') : h('span', { class: 'dim m' }, 'AS <SHOW> (AUTOSAVE), A FEW SECONDS AFTER EACH CHANGE')),
      h('div', { class: 'hd', style: { margin: '16px 0 6px' } }, 'SYNC FOLDERS ON THIS COMPUTER'),
      h('label', { class: 'm' }, h('input', { type: 'checkbox', checked: !!view.detect, onchange: e => act(async () => {
        const r = await api.edit({ op: 'detect', detect: e.target.checked }); Q.actionResult('SYNC FOLDERS', r); if (!r.ok) Q.toast(r.message, true);
      }) }), ' OFFER SYNC FOLDERS FOUND HERE'),
      h('div', { class: 'row locsub' },
        h('span', { class: 'k' }, 'FOLDER INSIDE EACH'),
        h('b', { class: 'm', title: 'Inside the sync client\'s own folder: only that folder is uploaded' }, view.syncFolder || 'QLX'),
        view.syncFolderFromEnv ? h('span', { class: 'dim m' }, 'QLX_SYNC_FOLDER') : null,
        h('button', { type: 'button', onclick: () => act(async () => {
          const v = await Q.prompt(`FOLDER INSIDE EACH SYNC FOLDER (BLANK: ${view.syncFolderDefault || 'QLX'}). NAMES SEPARATED BY \\ OR /:`, view.syncFolder || '');
          if (v == null) return;
          const r = await api.edit({ op: 'syncFolder', syncFolder: v }); Q.actionResult('SYNC FOLDERS', r); Q.toast(r.message || (r.ok ? 'SAVED' : 'NOT SAVED'), !r.ok);
        }) }, 'CHANGE…')),
      h('table', { class: 't' }, (view.detected || []).length ? view.detected.map(s => {
        const x = syncShown.find(i => i.id === s.id);
        return h('tr', {}, h('td', { class: 'rowname' }, U(s.label)), h('td', { class: 'dim m locwhere' }, s.path), h('td', {}, view.detect ? statusOf(x) : h('span', { class: 'dim m' }, 'HIDDEN')));
      }) : h('tr', {}, h('td', { class: 'dim m' }, 'NONE FOUND (GOOGLE DRIVE, ONEDRIVE, DROPBOX FOR DESKTOP).'))),
      null));
  }
  Q.addPage('locations', {
    async mount(root) { rootEl = root; root.replaceChildren(h('div', { class: 'pad dim m' }, 'LOADING')); await load(); draw(); },
    leave() { rootEl = null; },
    render() {},
    reload: () => act(async () => {}),
  });

  Q.locations = { ...api, saveTo, saveTargets, openSection, add, connect, ensureSetup, page, KIND };
})();
