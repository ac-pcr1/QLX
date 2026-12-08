// QLX web UI: the colour picker (AC, Dec 6; modelled on how the Eos colour tools link their views, own UI).
// One target colour, held as CIE 1931 xy whichever view set it: the xy chart, the hue/saturation wheel, CCT and tint,
// or a gel. Each fixture type shows what it will really make (clamped to what it can make); APPLY hands back
// { x, y, gel } and the caller saves it (a palette's fixtures, or the programmer as XY x y).
// Gel xy is the light through the gel from a tungsten source (illuminant A). Gel data: src/look/gels.js.
(() => {
  const Q = window.QLX, { h } = Q;
  const U = s => String(s).toUpperCase();
  let C = null, G = null, bg = null;
  const load = async () => { C ||= await import('/qlx-src/colour.js'); G ||= await import('/qlx-src/gels.js'); };

  // ---- chart geometry: x 0..0.8, y 0..0.9 ----
  const W = 340, H = 360, PAD = 22;
  const px = x => PAD + x / 0.8 * (W - 2 * PAD), py = y => H - PAD - y / 0.9 * (H - 2 * PAD);
  const ix = X => (X - PAD) / (W - 2 * PAD) * 0.8, iy = Y => (H - PAD - Y) / (H - 2 * PAD) * 0.9;
  const css = rgb => `rgb(${rgb.map(c => Math.round(255 * Math.min(1, Math.max(0, C.encode(c))))).join(',')})`;
  const xyCss = (x, y) => css(C.xyToRgb(x, y).rgb);

  // The filled horseshoe, drawn once per page load at the device's pixel ratio.
  function background(dpr) {
    if (bg && bg.dpr === dpr) return bg.cv;
    const cv = document.createElement('canvas'); cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d'), im = g.createImageData(cv.width, cv.height);
    for (let j = 0; j < cv.height; j++) for (let i = 0; i < cv.width; i++) {
      const x = ix(i / dpr), y = iy(j / dpr);
      if (y <= 0.001 || !C.onChart(x, y)) continue;
      const { rgb } = C.xyToRgb(x, y), o = (j * cv.width + i) * 4;
      for (let k = 0; k < 3; k++) im.data[o + k] = Math.round(255 * C.encode(rgb[k]) * 0.82);
      im.data[o + 3] = 255;
    }
    g.putImageData(im, 0, 0);
    bg = { dpr, cv };
    return cv;
  }

  // opts: { title, profiles: { profileId: fixtureCount }, start: [x, y] | null, startValues: stored values (when no xy),
  //        gel: code | null, apply: async ({ x, y, gel }), live: ({ x, y, gel }) sent while you drag (programmer) }
  Q.picker = async opts => {
    await load();
    const types = Object.entries(opts.profiles || {}).map(([p, n]) => ({ p, n, g: Q.show.gamuts?.[p] })).filter(t => t.g?.kind);
    if (!types.length) return Q.toast('NO COLOUR FIXTURES', true);
    const gelBy = new Map(G.GELS.map(e => [e[0], e]));
    const books = [...new Set(G.GELS.map(e => e[1]))];
    let book = Q.store.get('qlx.gelbook') || 'Lee';
    if (!books.includes(book)) book = books[0];
    const start = opts.gel && gelBy.has(opts.gel) ? gelBy.get(opts.gel).slice(4, 6) : opts.start || (opts.startValues && C.nativeXy(opts.startValues)) || C.cctToXy(5600);
    const t = { x: start[0], y: start[1], gel: opts.gel && gelBy.has(opts.gel) ? opts.gel : null };
    let view = Q.store.get('qlx.pickview') || 'cct', sort = Q.store.get('qlx.gelsort') || 'hue';

    // ---- the chart ----
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const chart = h('canvas', { class: 'cpchart', width: W * dpr, height: H * dpr, style: { width: `${W}px`, height: `${H}px` } });
    const tip = h('div', { class: 'dim m cptip' }, '');
    const dots = () => G.GELS.filter(e => e[1] === book);
    function drawChart() {
      const g = chart.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, chart.width, chart.height);
      g.drawImage(background(dpr), 0, 0);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      // axes
      g.strokeStyle = '#2e3842'; g.lineWidth = 1; g.font = '10px ui-monospace,monospace'; g.fillStyle = '#5d6873';
      for (let v = 0; v <= 0.8001; v += 0.1) { g.beginPath(); g.moveTo(px(v), py(0)); g.lineTo(px(v), py(0) + 4); g.stroke(); g.fillText(v.toFixed(1), px(v) - 8, H - 6); }
      for (let v = 0.1; v <= 0.9001; v += 0.1) { g.beginPath(); g.moveTo(px(0) - 4, py(v)); g.lineTo(px(0), py(v)); g.stroke(); g.fillText(v.toFixed(1), 0, py(v) + 3); }
      // locus outline
      g.strokeStyle = '#8b97a3'; g.beginPath();
      C.LOCUS.forEach(([, x, y], i) => (i ? g.lineTo(px(x), py(y)) : g.moveTo(px(x), py(y)))); g.closePath(); g.stroke();
      // blackbody line with marks
      g.strokeStyle = '#e6ebf0'; g.beginPath();
      for (let K = 1500; K <= 20000; K *= 1.05) { const [x, y] = C.planckXy(K); K === 1500 ? g.moveTo(px(x), py(y)) : g.lineTo(px(x), py(y)); }
      g.stroke(); g.fillStyle = '#e6ebf0';
      for (const K of [2000, 3200, 5600, 10000]) { const [x, y] = C.planckXy(K); g.fillRect(px(x) - 1.5, py(y) - 1.5, 3, 3); g.fillText(K >= 10000 ? '10K' : `${K / 1000}K`.replace('.0', ''), px(x) - 6, py(y) - 6); }
      // what each fixture type can make: sRGB triangle (colour mixing), or a CCT band
      g.setLineDash([4, 3]);
      if (types.some(T => T.g.kind !== 'cct')) {
        g.strokeStyle = '#2d8cff'; g.beginPath();
        [C.SRGB.r, C.SRGB.g, C.SRGB.b].forEach(([x, y], i) => (i ? g.lineTo(px(x), py(y)) : g.moveTo(px(x), py(y)))); g.closePath(); g.stroke();
      }
      g.strokeStyle = '#f0b429';
      for (const T of types.filter(T => T.g.kind === 'cct' && T.g.cct)) {
        const [lo, hi] = T.g.cct, d = T.g.tint ? C.TINT_DUV : 0, pts = [];
        for (let K = lo; K <= hi; K += (hi - lo) / 24 || 1) pts.push(C.cctToXy(K, -d));
        for (let K = hi; K >= lo; K -= (hi - lo) / 24 || 1) pts.push(C.cctToXy(K, d));
        g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(px(x), py(y)) : g.moveTo(px(x), py(y)))); g.closePath(); g.stroke();
      }
      g.setLineDash([]);
      // gel dots of the book shown
      for (const e of dots()) { g.fillStyle = xyCss(e[4], e[5]); g.strokeStyle = '#0b0d10'; g.beginPath(); g.arc(px(e[4]), py(e[5]), 3, 0, 7); g.fill(); g.stroke(); }
      // what each type makes, where it differs from the target
      for (const T of types) {
        const r = C.xyFor(T.g, t.x, t.y); if (!r?.out) continue;
        g.strokeStyle = '#ff9f0a'; g.strokeRect(px(r.xy[0]) - 3, py(r.xy[1]) - 3, 6, 6);
      }
      // the target
      g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.arc(px(t.x), py(t.y), 7, 0, 7); g.stroke();
      g.strokeStyle = '#000'; g.lineWidth = 1; g.beginPath(); g.arc(px(t.x), py(t.y), 9, 0, 7); g.stroke();
    }
    const near = (X, Y) => { let best = null, bd = 49; for (const e of dots()) { const d = (px(e[4]) - X) ** 2 + (py(e[5]) - Y) ** 2; if (d < bd) { bd = d; best = e; } } return best; };
    const at = e => { const r = chart.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    let drag = false;
    chart.addEventListener('pointerdown', e => {
      const [X, Y] = at(e), dot = near(X, Y);
      if (dot) return pickGel(dot[0]);
      drag = true; chart.setPointerCapture(e.pointerId); setXy(ix(X), iy(Y));
    });
    chart.addEventListener('pointermove', e => {
      const [X, Y] = at(e);
      if (drag) return setXy(ix(X), iy(Y));
      const dot = near(X, Y);
      tip.textContent = dot ? gelText(dot) : `x ${ix(X).toFixed(4)} y ${iy(Y).toFixed(4)}`;
      chart.style.cursor = dot ? 'pointer' : 'crosshair';
    });
    const stop = () => { drag = false; };
    chart.addEventListener('pointerup', stop); chart.addEventListener('pointercancel', stop);
    chart.addEventListener('pointerleave', () => { if (!drag) tip.textContent = ''; });

    const mark = e => (e[7] === 'rgb' ? ' ≈' : e[7].startsWith('xref') ? ` = ${e[7].slice(5)}` : '');
    const gelText = e => `${e[0]} ${U(e[3])}${e[6] != null ? ` · T ${e[6]}%` : ''}${mark(e)}`;
    const setXy = (x, y, from = 'xy', committed = false) => {
      if (!(x > 0 && y > 0) || !C.onChart(x, y)) return;
      t.x = x; t.y = y; if (from !== 'gel') t.gel = null;
      update(from);
      if (opts.live) {
        if (committed) { clearTimeout(liveT); liveT = null; liveDirty = false; liveNow(false); }
        else sendLive();
      }
    };
    // Live (opts.live): every change goes to the rig while you drag, at most ten times a second, the last one always.
    let liveT = null, liveDirty = false;
    const liveNow = (quiet = true) => opts.live({ x: Math.round(t.x * 1e5) / 1e5, y: Math.round(t.y * 1e5) / 1e5, gel: t.gel }, { quiet });
    const sendLive = () => { if (liveT) { liveDirty = true; return; } liveNow(); liveT = setTimeout(function tick() { if (liveDirty) { liveDirty = false; liveNow(); liveT = setTimeout(tick, 100); } else liveT = null; }, 100); };
    const pickGel = code => {
      const e = gelBy.get(code); if (!e || t.gel === code) return;
      t.gel = code; setXy(e[4], e[5], 'gel', true);
      if (!opts.live) Q.feedback(`COLOUR PICKER · GEL ${code}`);
    };

    // ---- side views ----
    const numIn = (p, o = {}) => Q.dragNum(h('input', { class: 'm', type: 'text', inputmode: 'decimal', title: o.title || '' }), { p, step: o.step, min: o.min, max: o.max });
    const xIn = numIn('x', { min: 0.001, max: 0.8 }), yIn = numIn('y', { min: 0.001, max: 0.9 });
    const fromXy = () => setXy(+xIn.value, +yIn.value);
    for (const i of [xIn, yIn]) { i.addEventListener('input', fromXy); i.addEventListener('change', fromXy); }
    const hIn = numIn('hue', { min: 0, max: 360 }), sIn = numIn('sat', { min: 0, max: 100 });
    const fromHs = () => { const [x, y] = C.hsToXy(+hIn.value || 0, +sIn.value || 0); setXy(x, y, 'hs'); };
    for (const i of [hIn, sIn]) { i.addEventListener('input', fromHs); i.addEventListener('change', fromHs); }
    const kIn = numIn('cct', { min: 1000, max: 20000 }), tIn = numIn('tint', { min: -100, max: 100 });
    const mired = h('input', { type: 'range', min: 50, max: 1000, step: 1, class: 'cpmired', title: 'CCT (mired scale)' });
    const fromCct = (committed = false) => { const [x, y] = C.cctToXy(+kIn.value || 5600, (+tIn.value || 0) / 100 * C.TINT_DUV); setXy(x, y, 'cct', committed === true); };
    for (const i of [kIn, tIn]) { i.addEventListener('input', fromCct); i.addEventListener('change', fromCct); }
    mired.addEventListener('input', () => { kIn.value = String(Math.round(1e6 / +mired.value / 10) * 10); fromCct(); });
    // the hue/saturation wheel
    const WH = 180, wheel = h('canvas', { class: 'cpwheel', width: WH * dpr, height: WH * dpr, style: { width: `${WH}px`, height: `${WH}px` } });
    let wheelImg = null;
    function drawWheel() {
      const g = wheel.getContext('2d'), n = WH * dpr, r0 = n / 2;
      if (!wheelImg) {
        wheelImg = g.createImageData(n, n);
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
          const dx = i - r0, dy = r0 - j, rr = Math.hypot(dx, dy) / r0; if (rr > 1) continue;
          const rgb = C.hsToRgb((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, rr * 100), o = (j * n + i) * 4;
          for (let k = 0; k < 3; k++) wheelImg.data[o + k] = Math.round(255 * C.encode(rgb[k]));
          wheelImg.data[o + 3] = 255;
        }
      }
      g.setTransform(1, 0, 0, 1, 0, 0); g.putImageData(wheelImg, 0, 0);
      const hs = C.xyToHs(t.x, t.y), a = hs.hue * Math.PI / 180, rr = hs.sat / 100 * r0;
      g.strokeStyle = '#000'; g.lineWidth = 2 * dpr; g.beginPath(); g.arc(r0 + Math.cos(a) * rr, r0 - Math.sin(a) * rr, 6 * dpr, 0, 7); g.stroke();
    }
    let wdrag = false;
    const wheelAt = e => {
      const r = wheel.getBoundingClientRect(), dx = e.clientX - r.left - WH / 2, dy = WH / 2 - (e.clientY - r.top);
      const hue = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, sat = Math.min(100, Math.hypot(dx, dy) / (WH / 2) * 100);
      const [x, y] = C.hsToXy(hue, sat); setXy(x, y, 'hs');
    };
    wheel.addEventListener('pointerdown', e => { wdrag = true; wheel.setPointerCapture(e.pointerId); wheelAt(e); });
    wheel.addEventListener('pointermove', e => { if (wdrag) wheelAt(e); });
    wheel.addEventListener('pointerup', () => { wdrag = false; });
    wheel.addEventListener('pointercancel', () => { wdrag = false; });

    // gels: book, find, sort, list, nearest
    const bookSel = h('select', { class: 'm', onchange: e => {
      book = e.target.value; Q.store.set('qlx.gelbook', book); Q.feedback(`GEL BOOK · ${book}`); drawGels(); drawChart();
    } },
      ...books.map(b => h('option', { value: b, selected: b === book }, U(b))));
    const find = h('input', { type: 'search', class: 'm', placeholder: 'FIND: NUMBER OR NAME', autocomplete: 'off', oninput: () => drawGels(),
      onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); const f = gelMatches()[0]; if (f) pickGel(f[0]); } } });
    const sortSeg = h('div', { class: 'seg' }, ...[['hue', 'HUE'], ['num', '#']].map(([k, l]) => h('button', { class: sort === k ? 'sel' : '', onclick: e => {
      if (sort === k) return;
      sort = k; Q.store.set('qlx.gelsort', k);
      for (const b of e.currentTarget.parentNode.children) b.classList.toggle('sel', b === e.currentTarget);
      Q.feedback(`GEL SORT · ${k === 'hue' ? 'HUE' : 'NUMBER'}`); drawGels();
    } }, l)));
    const gelList = h('div', { class: 'cpgels' }), similar = h('div', { class: 'cpsim' });
    const hueOf = e => { const s = C.xyToHs(e[4], e[5]); return s.sat < 8 ? 400 + s.sat : s.hue; };
    const numOf = e => parseFloat(e[2]) || 0;
    const gelMatches = () => {
      const q = find.value.trim().toLowerCase();
      let list = G.GELS.filter(e => e[1] === book);
      if (q) {
        const exact = G.GELS.filter(e => e[0].toLowerCase() === q || (e[1] === book && e[2].toLowerCase() === q));
        list = [...exact, ...G.GELS.filter(e => !exact.includes(e) && (e[0].toLowerCase().includes(q) || (e[1] === book && (e[2].toLowerCase().startsWith(q) || e[3].toLowerCase().includes(q)))))];
      }
      return q ? list : list.sort(sort === 'hue' ? (a, b) => hueOf(a) - hueOf(b) : (a, b) => numOf(a) - numOf(b) || a[2].localeCompare(b[2]));
    };
    const gelRow = e => h('div', { class: 'cpgel' + (e[0] === t.gel ? ' sel' : ''), title: gelText(e), onclick: () => pickGel(e[0]) },
      h('i', { style: { background: xyCss(e[4], e[5]) } }), h('b', {}, e[0]), h('span', {}, U(e[3])), h('span', { class: 'dim' }, `${e[6] != null ? `${e[6]}%` : ''}${mark(e)}`));
    function drawGels() { gelList.replaceChildren(...gelMatches().slice(0, 300).map(gelRow)); }
    function drawSimilar() {
      const [u, v] = C.xyToUv(t.x, t.y);
      const d = e => { const [a, b] = C.xyToUv(e[4], e[5]); return (a - u) ** 2 + (b - v) ** 2; };
      const list = G.GELS.filter(e => e[1] === book && e[0] !== t.gel).map(e => [d(e), e]).sort((a, b) => a[0] - b[0]).slice(0, 6).map(x => x[1]);
      similar.replaceChildren(h('div', { class: 'k' }, `NEAREST · ${U(book)}`), ...list.map(gelRow));
    }

    // emitters: direct levels for the emitters these fixture types have (RGB, RGBW, RGBAL…). The mix shows live
    // as a colour with its brightness; the stored colour is the xy that mix makes.
    const emits = C.EMITTER_ORDER.filter(p => types.some(T => T.g.emitters?.includes(p)));
    const lv = {}, emSw = h('div', { class: 'cpemsw' }), emRow = {};
    const paintMix = () => { const m = C.emitMix(lv); emSw.style.background = m ? css(m.rgb) : '#000'; emSw.textContent = m ? '' : 'OFF'; };
    const fromEmit = () => { paintMix(); const m = C.emitMix(lv); if (m) setXy(m.xy[0], m.xy[1], 'emit'); };
    for (const p of emits) {
      const sl = h('input', { type: 'range', min: 0, max: 100, step: 1, class: 'cpem', 'data-p': p });
      const num = Q.dragNum(h('input', { class: 'm', type: 'text', inputmode: 'decimal' }), { p });
      const set = v => { lv[p] = Math.max(0, Math.min(100, +v || 0)); sl.value = String(Math.round(lv[p])); if (document.activeElement !== num) num.value = String(Math.round(lv[p])); };
      sl.addEventListener('input', () => { set(sl.value); fromEmit(); });
      for (const ev of ['input', 'change']) num.addEventListener(ev, () => { if (num.value.trim() === '') return; set(num.value); fromEmit(); });
      emRow[p] = { set, sl, num };
      lv[p] = 0;
    }
    const emitFromXy = () => { const v = C.xyToEmit(t.x, t.y, emits); for (const p of emits) emRow[p].set(v[p] ?? 0); paintMix(); };
    const panes = {
      xy: h('div', { class: 'cppane' }, h('label', {}, 'X', xIn), h('label', {}, 'Y', yIn)),
      hs: h('div', { class: 'cppane' }, wheel, h('div', { class: 'row' }, h('label', {}, 'HUE', hIn), h('label', {}, 'SAT', sIn))),
      cct: h('div', { class: 'cppane' }, h('div', { class: 'row' }, h('label', {}, 'CCT', kIn, h('span', { class: 'dim' }, 'K')), h('label', {}, 'TINT', tIn)),
        mired, h('div', { class: 'row cpmk' }, ...[2700, 3200, 4300, 5600, 6500].map(K => h('button', { class: 'mini', onclick: () => {
          kIn.value = String(K); tIn.value = '0'; fromCct(true);
          if (!opts.live) Q.feedback(`COLOUR PICKER · ${K} K`);
        } }, `${K}`)))),
      gel: h('div', { class: 'cppane' }, h('div', { class: 'row' }, bookSel, sortSeg), find, h('div', { class: 'dim m' }, 'XY UNDER TUNGSTEN (A)'), gelList),
      ...(emits.length ? { emit: h('div', { class: 'cppane' }, emSw,
        ...emits.map(p => h('label', { class: 'cpemrow' }, h('span', {}, U(p)), emRow[p].sl, emRow[p].num)),
        h('div', { class: 'dim m' }, `STORED AS XY${emits.some(p => C.EMITTER_MODEL[p].estimated) ? ` · ${emits.filter(p => C.EMITTER_MODEL[p].estimated).map(U).join(', ')}: ESTIMATED` : ''}`)) } : {}),
    };
    const tabs = h('div', { class: 'seg cptabs' }, ...[['xy', 'XY'], ['hs', 'HUE/SAT'], ['cct', 'CCT'], ['gel', 'GEL'], ...(emits.length ? [['emit', emits.map(p => p[0].toUpperCase()).join('')]] : [])].map(([k, l]) => h('button', { 'data-v': k, onclick: () => {
      if (view === k) return;
      view = k; Q.store.set('qlx.pickview', k); Q.feedback(`COLOUR PICKER VIEW · ${l}`); showView();
    } }, l)));
    const showView = () => {
      if (!panes[view]) view = 'cct';
      for (const b of tabs.children) b.classList.toggle('sel', b.dataset.v === view);
      for (const [k, p] of Object.entries(panes)) p.hidden = k !== view;
      if (view === 'gel') { drawGels(); const s = gelList.querySelector('.sel'); s?.scrollIntoView({ block: 'nearest' }); }
      if (view === 'hs') drawWheel();
    };

    // ---- per fixture type: what it makes ----
    const typeTab = h('table', { class: 't cptypes' });
    const read = h('div', { class: 'm cpread' });
    function update(from) {
      const cc = C.xyToCct(t.x, t.y);
      if (from !== 'xy' || document.activeElement !== xIn && document.activeElement !== yIn) { xIn.value = t.x.toFixed(4); yIn.value = t.y.toFixed(4); }
      if (from !== 'hs') { const hs = C.xyToHs(t.x, t.y); hIn.value = String(Math.round(hs.hue)); sIn.value = String(Math.round(hs.sat)); }
      if (from !== 'emit' && emits.length) emitFromXy();
      if (from !== 'cct') { kIn.value = String(Math.round(cc.cct / 10) * 10); tIn.value = String(Math.round(cc.duv / C.TINT_DUV * 100)); }
      mired.value = String(Math.round(1e6 / Math.min(20000, Math.max(1000, +kIn.value || cc.cct))));
      read.replaceChildren(h('i', { class: 'cpsw', style: { background: xyCss(t.x, t.y) } }),
        `x ${t.x.toFixed(4)} y ${t.y.toFixed(4)} · ${Math.round(cc.cct)} K ${cc.duv >= 0 ? '+' : ''}${cc.duv.toFixed(4)} Duv${t.gel ? ` · ${gelText(gelBy.get(t.gel))}` : ''}`);
      typeTab.replaceChildren(h('tr', {}, ['FIXTURE TYPE', 'N', 'MAKES', ''].map(x => h('th', {}, x))),
        ...types.map(T => {
          const r = C.xyFor(T.g, t.x, t.y), v = r.values;
          const txt = r.cm === 'cct' ? `${v.cct} K${v.tint != null ? ` TINT ${v.tint}` : ''}` : `HUE ${Math.round(v.hue)} SAT ${Math.round(v.sat)}`;
          return h('tr', {}, h('td', {}, U(T.g.name || T.p)), h('td', { class: 'm' }, String(T.n)),
            h('td', { class: 'm' }, h('i', { class: 'cpsw', style: { background: xyCss(...r.xy) } }), txt),
            h('td', { class: 'm' }, r.out ? h('span', { class: 'cpout', title: T.g.kind === 'cct' ? `Outside ${T.g.cct?.join('-')} K${T.g.tint ? ' and its tint range' : ', no tint'}` : 'Outside the RGB triangle' }, 'OUT OF RANGE') : ''));
        }));
      drawChart(); drawSimilar();
      if (view === 'hs') drawWheel();
      if (view === 'gel') for (const r of gelList.children) r.classList.toggle('sel', r.querySelector('b')?.textContent === t.gel);
    }

    let dlg = null;
    const applyBtn = h('button', { class: 'on', onclick: async () => {
      if (opts.live) { clearTimeout(liveT); liveT = null; }
      const r = await opts.apply({ x: Math.round(t.x * 1e5) / 1e5, y: Math.round(t.y * 1e5) / 1e5, gel: t.gel });
      if (r?.ok !== false && dlg) dlg.close();
    } }, opts.live ? 'DONE' : 'APPLY');
    const shell = h('div', { class: opts.host ? 'cpdock' : 'cpick' },
      h('div', { class: 'hd' }, `COLOUR · ${opts.title || ''}`),
      h('div', { class: 'cpbody' },
        h('div', { class: 'cpleft' }, chart, tip),
        h('div', { class: 'cpright' }, tabs, ...Object.values(panes), similar)),
      typeTab, read,
      h('menu', {}, opts.live ? h('span', { class: 'dim m' }, 'LIVE') : opts.host ? null : h('button', { onclick: () => dlg?.close() }, 'CANCEL'), applyBtn));
    if (opts.host) { opts.host.replaceChildren(shell); showView(); update('init'); Q.feedback('COLOUR PICKER · OPENED'); return; }
    dlg = h('dialog', { class: 'cpick' }, shell);
    dlg.onclose = () => dlg.remove();
    document.body.append(dlg); dlg.showModal();
    Q.feedback('COLOUR PICKER · OPENED');
    showView(); update('init');
  };

  // The display colour of one fixture's stored colour values (the preset table's swatch), or null.
  Q.valueSwatch = v => {
    if (!C || !v) return null;
    let xy = null;
    if (v.x != null && v.y != null) xy = [v.x, v.y];
    else if (v.hue != null || v.sat != null || v.cct != null) xy = C.nativeXy(v);
    else if (['red', 'green', 'blue'].some(p => v[p] != null)) return css([v.red ?? 0, v.green ?? 0, v.blue ?? 0].map(c => c / 100));
    return xy ? xyCss(...xy) : null;
  };
  Q.pickerReady = load;
})();
