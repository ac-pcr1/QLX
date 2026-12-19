// QLX web UI: DEV NOTES. Development only; inert unless the server build has the dev-tools feature (/api/about devTools).
// NOTE button (status bar) and LABS > DEV NOTES: grab this view as an image, add a typed note and an optional marked
// region, send both with the panel's state to POST /api/devnotes. The line NOTE text saves the server's part; the image
// follows from here. Removing the feature: delete this file, its <script> in index.html, the LABS hook in settings.js.
// The image is the DOM serialised into an SVG and drawn to a canvas (no library, no screen-share prompt): it follows the
// page's CSS, not scroll offsets, dialogs in the top layer, or CSS background images. Docs: docs/DEV-NOTES.md.
(() => {
  const Q = window.QLX, { h } = Q;
  const KEY = 'qlx.devnotes';
  let info = null;                       // /api/about devTools: { dir } when the build has it
  let busy = false, msg = '';

  const on = () => !!info && Q.store.get(KEY) === '1';
  const setOn = v => { Q.store.set(KEY, v ? '1' : '0'); sync(); Q.labsRedraw?.(); };

  // Last errors from this page, for the bundle.
  const errs = [];
  const keep = s => { errs.push(String(s).slice(0, 300)); if (errs.length > 10) errs.shift(); };
  addEventListener('error', e => keep(`${e.message} ${e.filename || ''}:${e.lineno || ''}`));
  addEventListener('unhandledrejection', e => keep(`REJECTED ${e.reason?.message || e.reason}`));
  const ce = console.error.bind(console);
  console.error = (...a) => { keep(a.map(String).join(' ')); ce(...a); };

  function panelState() {
    const sel = s => [...document.querySelectorAll(s)].map(e => (e.textContent || '').trim().slice(0, 40)).filter(Boolean);
    const b = Q.bar || {};
    return {
      page: Q.page, mode: Q.mode, space: Q.space, url: location.pathname + location.hash,
      tabs: sel('[aria-selected="true"], .tab.on, .sel[role=tab], nav .on'),
      bar: { text: b.text, selection: b.selection, selectionInput: b.selectionInput, open: b.open },
      command: document.querySelector('#cmdline, #cmd input, input.cmd')?.value || '',
      feedback: document.querySelector('#cmdfeedback, .cmdfeedback')?.textContent?.trim() || '',
      viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, ua: navigator.userAgent,
      errors: errs.slice(),
    };
  }

  // ---- image ----
  const dataUrl = async src => {
    try { const b = await (await fetch(src)).blob(); return await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); }); } catch { return null; }
  };
  async function grab() {
    const W = innerWidth, H = innerHeight;
    const root = document.documentElement.cloneNode(true);
    root.querySelectorAll('script, link, dialog, [data-devnote-skip]').forEach(e => e.remove());
    const pairs = (sel) => [...document.querySelectorAll(sel)].map((e, i) => [e, root.querySelectorAll(sel)[i]]).filter(p => p[1]);
    for (const [c, k] of pairs('canvas')) {
      try { const im = document.createElement('img'); im.setAttribute('src', c.toDataURL()); im.setAttribute('class', c.className); im.setAttribute('style', `${c.getAttribute('style') || ''};width:${c.clientWidth}px;height:${c.clientHeight}px`); k.replaceWith(im); } catch { /* tainted */ }
    }
    for (const [e, k] of pairs('input, textarea, select')) {
      if (e.type === 'checkbox' || e.type === 'radio') e.checked ? k.setAttribute('checked', '') : k.removeAttribute('checked');
      else if (e.tagName === 'TEXTAREA') k.textContent = e.value; else if (e.tagName === 'SELECT') [...k.options].forEach((o, i) => { o.selected = i === e.selectedIndex; }); else k.setAttribute('value', e.value);
    }
    for (const [e, k] of pairs('img')) { const u = await dataUrl(e.currentSrc || e.src); if (u) k.setAttribute('src', u); }
    const css = [...document.styleSheets].map(s => { try { return [...s.cssRules].map(r => r.cssText).join('\n'); } catch { return ''; } }).join('\n');
    const st = document.createElement('style'); st.textContent = css; (root.querySelector('head') || root).append(st);
    root.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(root)}</foreignObject></svg>`;
    const img = new Image();
    await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('IMAGE FAILED')); img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`; });
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d'); g.fillStyle = getComputedStyle(document.body).backgroundColor || '#000'; g.fillRect(0, 0, W, H); g.drawImage(img, 0, 0);
    return cv;
  }
  // PNG as base64, scaled down until the request fits the server's 1 MB body limit.
  async function encode(cv) {
    let scale = 1;
    for (let i = 0; i < 5; i++) {
      const o = document.createElement('canvas'); o.width = Math.round(cv.width * scale); o.height = Math.round(cv.height * scale);
      o.getContext('2d').drawImage(cv, 0, 0, o.width, o.height);
      const blob = await new Promise(r => o.toBlob(r, 'image/png'));
      const b64 = await new Promise(r => { const f = new FileReader(); f.onload = () => r(String(f.result).split(',')[1] || ''); f.readAsDataURL(blob); });
      if (b64.length < 880000) return { b64, scale };
      scale *= 0.75;
    }
    return { b64: '', scale: 0 };
  }

  const post = body => Q.call('POST', '/api/devnotes', body);
  const say = (text, bad) => { msg = text; Q.feedback?.(text, !!bad); Q.labsRedraw?.(); };

  // ---- the note dialog: preview, drag a box to mark a region, type, SAVE ----
  function ask(cv) {
    return new Promise(res => {
      const shown = document.createElement('canvas'); shown.width = cv.width; shown.height = cv.height;
      shown.style.cssText = 'width:100%;max-height:46vh;object-fit:contain;border:1px solid var(--ln);touch-action:none;cursor:crosshair';
      let box = null, from = null;
      const paint = () => {
        const g = shown.getContext('2d'); g.drawImage(cv, 0, 0);
        if (box) { g.strokeStyle = '#ff2d2d'; g.lineWidth = Math.max(3, cv.width / 400); g.strokeRect(box.x, box.y, box.w, box.h); }
      };
      const at = e => { const r = shown.getBoundingClientRect(), k = Math.min(r.width / cv.width, r.height / cv.height), ox = (r.width - cv.width * k) / 2, oy = (r.height - cv.height * k) / 2;
        return { x: Math.max(0, Math.min(cv.width, (e.clientX - r.left - ox) / k)), y: Math.max(0, Math.min(cv.height, (e.clientY - r.top - oy) / k)) }; };
      shown.onpointerdown = e => { shown.setPointerCapture(e.pointerId); from = at(e); box = null; };
      shown.onpointermove = e => { if (!from) return; const p = at(e); box = { x: Math.min(from.x, p.x), y: Math.min(from.y, p.y), w: Math.abs(p.x - from.x), h: Math.abs(p.y - from.y) }; paint(); };
      shown.onpointerup = () => { from = null; if (box && (box.w < 6 || box.h < 6)) { box = null; paint(); } };
      const txt = h('textarea', { rows: 4, class: 'm', style: { width: '100%', marginTop: '8px' }, placeholder: 'NOTE' });
      const d = h('dialog', { 'data-devnote-skip': '' }, h('div', { class: 'm' }, 'DEV NOTE · DRAG ON THE IMAGE TO MARK A REGION'), shown, txt,
        h('menu', {}, h('button', { onclick: () => d.close('') }, 'CANCEL'), h('button', { class: 'on', onclick: () => d.close('ok') }, 'SAVE')));
      d.onclose = () => { const ok = d.returnValue === 'ok' && txt.value.trim(); res(ok ? { text: txt.value.trim(), box: box && { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) }, marked: shown } : null); d.remove(); };
      paint(); document.body.append(d); d.showModal(); txt.focus();
    });
  }

  // The button: image first (a clean frame), then the dialog.
  async function noteNow() {
    if (busy || !info) return;
    busy = true; sync();
    try {
      let cv = null;
      try { cv = await grab(); } catch (e) { say(`NO IMAGE · ${e.message}`, true); }
      const state = panelState();
      const a = cv ? await ask(cv) : await Q.prompt('DEV NOTE (NO IMAGE)').then(t => t && { text: t, box: null, marked: null });
      if (!a) return;
      const enc = a.marked ? await encode(a.marked) : { b64: '' };
      const r = await post({ note: a.text, png: enc.b64, panel: { ...state, region: a.box, imageScale: enc.scale } });
      say(r.message || (r.ok ? 'NOTE SAVED' : 'NOT SAVED'), !r.ok);
    } finally { busy = false; sync(); }
  }

  // The line NOTE text: the server has saved its part; send the image and the panel's state for that number.
  async function attach(seq) {
    if (!info) return;
    const state = panelState();
    try {
      const enc = await encode(await grab());
      await post({ seq, png: enc.b64, panel: { ...state, imageScale: enc.scale } });
    } catch (e) { await post({ seq, panel: { ...state, imageError: e.message } }); }
  }
  const showResult = Q.showResult;
  Q.showResult = (echo, r) => {
    showResult(echo, r);
    const m = /^NOTE (\d+) SAVED$/.exec(String(r?.message || ''));
    if (m && r.ok !== false) attach(Number(m[1]));
  };

  // ---- the status bar button, only while ON ----
  function sync() {
    let b = document.getElementById('devnotebtn');
    if (!on()) { b?.remove(); return; }
    if (!b) {
      const at = document.getElementById('sbstate');
      if (!at) return;
      b = h('button', { id: 'devnotebtn', class: 'sb-state', title: 'DEV NOTE', 'data-devnote-skip': '', onclick: noteNow }, 'NOTE');
      at.before(b);
    }
    b.disabled = busy;
  }
  setInterval(sync, 1500);

  // ---- LABS > DEV NOTES ----
  Q.devNotesPanel = () => {
    if (!info) return null;
    const row = (label, hint, ctl) => h('div', { class: 'setrow' }, h('div', { class: 'setlab' }, h('b', {}, label), h('span', { class: 'dim' }, hint)), ctl, h('div', { class: 'setsrc' }, h('span', { class: 'tag dim' }, 'DEV')));
    return h('div', { class: 'panel setpanel' },
      h('div', { class: 'hd' }, 'DEV NOTES', h('span', { class: 'r dim m' }, 'THIS BROWSER')),
      row('NOTE BUTTON', 'Status bar. Line: NOTE text', h('div', { class: 'seg' }, [[true, 'ON'], [false, 'OFF']].map(([v, l]) => h('button', { class: on() === v ? 'sel' : '', 'aria-pressed': String(on() === v), onclick: () => setOn(v) }, l)))),
      row('NOTE NOW', 'Image of this page, state, text', h('button', { onclick: noteNow, disabled: busy }, 'NOTE')),
      row('FOLDER', info.dir || '-', h('span', {})),
      msg ? h('div', { class: 'dim m' }, msg) : null);
  };

  fetch('/api/about').then(r => r.json()).then(a => { info = a.devTools || null; sync(); Q.labsRedraw?.(); }).catch(() => {});
})();
