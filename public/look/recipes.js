// QLX EDIT · FX BUS: the effects-bus recipe editor (docs/design/2026-12-10-live-effects-bus.md §8.2).
// Recipes live in the show file under effectsBus.recipes; this page edits one at a time as a draft and saves it whole
// with { op: 'recipe', id, recipe } (no Setup PIN, one UNDO step). The server compiles the show with it before it
// is kept, so a bad recipe comes back refused with the compiler's message and nothing changes.
// TEST fires the saved recipe on the FX bus (over whatever look is up), and again fades it out.
(() => {
  const Q = window.QLX, { h, $ } = Q;
  const up = s => String(s ?? '').toUpperCase();
  const KINDS = [['pulse', 'PULSE'], ['wash', 'WASH'], ['chase', 'CHASE']];
  const SHAPES = ['sine', 'triangle', 'square', 'ramp', 'saw'];
  const ORDERS = ['forward', 'reverse', 'out', 'in', 'random'];
  const ORDER_HINTS = {
    forward: 'first target in the list leads the spread',
    reverse: 'last target leads',
    out: 'ends of the rig lead, middle follows',
    in: 'center leads, ends follow',
    random: 'random fixture order along the spread (seed on recipe)',
  };
  const DIRECTION_HINTS = {
    forward: 'steps run 1 → 2 → 3…',
    reverse: 'steps run backwards',
    bounce: 'there and back without repeating end steps',
    random: 'shuffled step order each cycle',
  };
  const DIRECTIONS = ['forward', 'reverse', 'bounce', 'random'];
  const RATE_KEYS = ['rate', 'bpm', 'period'];
  const KIND_FIELDS = {
    pulse: ['param', 'shape', 'low', 'high', 'size', 'order', 'spread', 'seed', 'rate', 'bpm', 'period'],
    wash: ['set', 'param', 'shape', 'low', 'high', 'satLow', 'satHigh', 'steps', 'fade', 'direction', 'order', 'spread', 'seed', 'rate', 'bpm', 'period'],
    chase: ['steps', 'fade', 'direction', 'spread', 'seed', 'rate', 'bpm', 'period'],
  };
  const MOTION_FIELDS = ['rate', 'bpm', 'period', 'spread', 'order'];
  const NEW_RECIPE = {
    pulse: { kind: 'pulse', param: 'intensity', shape: 'sine', low: 0, high: 100, period: 2, spread: 50, in: 0.5, out: 1 },
    wash: { kind: 'wash', param: 'hue', shape: 'sine', low: 200, high: 280, satLow: 90, satHigh: 75, period: 18, spread: 50, in: 1, out: 1 },
    chase: { kind: 'chase', steps: [{ intensity: 100, hue: 220, sat: 85 }, { intensity: 30, hue: 220, sat: 40 }], period: 1.5, fade: 25, spread: 50, direction: 'forward', in: 0.5, out: 1 },
  };
  const BUS_KEEP_KEYS = new Set(['name', 'space', 'targets', 'merge', 'priority', 'exclusive', 'stopOnTake', 'clearBusOnCueGo', 'level']);
  const applyKindSwitch = k => {
    if (!draft || draft.kind === k) return;
    const keep = Object.fromEntries(Object.entries(draft).filter(([key]) => BUS_KEEP_KEYS.has(key) || key.startsWith('_')));
    draft = { ...structuredClone(NEW_RECIPE[k]), ...keep, kind: k };
    dirty = true;
    touch(); forceBusRemount();
  };

  const starterRecipesForSpace = sid => (window.QLX_BUS_STARTERS || (() => ({})))(sid);

  let selected = null, draft = null, dirty = false, message = null, loading = false, sig = '';
  let washStepColorOpen = false;
  let previewAnimId = null, previewAnimStart = 0;
  const busScrollEl = () => document.getElementById('page');
  const restoreBusScroll = top => {
    const page = busScrollEl();
    if (!page) return;
    const y = Number.isFinite(top) ? top : 0;
    const apply = () => { page.scrollTop = y; };
    apply();
    requestAnimationFrame(() => { apply(); requestAnimationFrame(apply); });
  };
  /** Rebuild the recipe form (layout change). Scroll on #page is restored — that is the real scroll container. */
  const forceBusRemount = () => { sig = `!${Date.now()}`; Q.render(); };
  const onBusPointerDown = e => {
    if (e.target.closest('input[type=color], .busstepchip, .busstepstrip, .buswash-body')) return;
    if (e.target.closest('button, .seg button, .bussoftkey, .wash-style button')) e.preventDefault();
  };
  const cancelPreviewAnim = () => {
    if (previewAnimId != null) cancelAnimationFrame(previewAnimId);
    previewAnimId = null;
  };

  const spaceId = () => Q.spaceOf()?.id;
  const doc = () => Q.doc;
  const savedRecipes = () => {
    const R = doc()?.effectsBus?.recipes;
    return R && typeof R === 'object' ? R : {};
  };
  const inSpace = () => Object.entries(savedRecipes()).filter(([id, R]) => !id.startsWith('_') && R?.space === spaceId());
  const liveOf = id => Q.spaceState(spaceId()).bus?.find(o => o.recipe === id);
  const num = v => (v === '' || v == null ? undefined : Number(v));

  const loadDoc = async () => {
    if (loading) return;
    loading = true;
    try { await Q.loadDoc(); } catch { Q.doc = null; } finally { loading = false; }
    sig = '';
    Q.render();
  };
  // The draft is taken from the show doc when the page next draws (render), so a doc reload racing a pick is fine.
  const pick = id => {
    cancelPreviewAnim();
    selected = id; draft = null;
    dirty = false; message = null; sig = '';
    Q.render();
  };
  const touch = () => {
    dirty = true;
    paintHeader();
    paintPreview();
    if (draft?.kind === 'wash') {
      const ws = washStyleOf(draft);
      if (ws === 'step') paintWashStepStrip();
      else if (ws === 'drift') paintWashDriftEndpoints();
      paintWashStyleChrome();
    }
    paintMotionSoftKeys();
  };
  function paintWashStepStrip() {
    if (!draft?.steps?.length) return;
    draft.steps.forEach((st, i) => {
      const wrap = document.querySelector(`.busstepchip-wrap[data-step="${i}"]`);
      if (!wrap) return;
      const chip = wrap.querySelector('.busstepchip');
      const inp = wrap.querySelector('input[type=color]');
      if (chip) chip.style.background = stepCss(st);
      if (inp) {
        if (st._hex) inp.value = st._hex;
        else if (st.hue != null) inp.value = hslToHex(st.hue, st.sat ?? 85);
      }
    });
  }
  function paintMotionSoftKeys() {
    if (!draft) return;
    const grids = [
      ['busorder', draft.order ?? 'forward'],
      ['busshape', draft.shape ?? 'sine'],
      ['busdirection', draft.direction ?? 'forward'],
    ];
    for (const [id, val] of grids) {
      const root = document.querySelector(`#${id}`);
      if (!root) continue;
      for (const btn of root.querySelectorAll('.bussoftkey')) {
        btn.classList.toggle('sel', btn.dataset.key === val);
      }
    }
  }

  // ---- values: "intensity=100 hue=240" or "preset=cp1" <-> { intensity: 100, hue: 240 } ----
  const valuesText = v => Object.entries(v || {}).filter(([k]) => k !== 'weight' && k !== 'fade' && k !== 'under').map(([k, x]) => `${k}=${x}`).join(' ');
  const parseValues = text => {
    const out = {};
    for (const tok of String(text).trim().split(/\s+/).filter(Boolean)) {
      const m = tok.match(/^([a-z][a-z0-9_]*)=(.+)$/i);
      if (!m) return { error: `"${tok}" is not param=value` };
      const k = m[1].toLowerCase();
      out[k] = k === 'preset' ? m[2] : Number(m[2]);
      if (k !== 'preset' && !Number.isFinite(out[k])) return { error: `${k}: ${m[2]} is not a number` };
    }
    return { values: out };
  };

  // Targets: show-file ids (groups or fixtures), typed or taken from the bar's selection.
  const selectionIds = () => {
    const ids = [];
    for (const t of Q.bar?.targets || []) {
      const m = String(t).match(/^(group|fix|range):(.+)$/);
      if (!m) continue;
      if (m[1] === 'range') {
        const [a, b] = m[2].split('-').map(Number);
        for (let n = Math.min(a, b); n <= Math.max(a, b); n++) if (Q.show.fixtures[String(n)]) ids.push(String(n));
      } else ids.push(m[2]);
    }
    return [...new Set(ids)];
  };
  // Level + colour only (same family as show FX); intersection across every resolved target fixture.
  const BUS_WAVE_PARAM_ORDER = ['intensity', 'hue', 'sat', 'cct', 'tint', 'x', 'y', 'red', 'green', 'blue', 'white', 'amber', 'lime'];
  const BUS_WAVE_PARAM_SET = new Set(BUS_WAVE_PARAM_ORDER);
  const paramsOnTargets = targets => {
    const ids = recipeFixtures(targets);
    if (!ids.length) return [];
    let common = null;
    for (const id of ids) {
      const ps = new Set((Q.show.fixtures[id]?.params || []).filter(p => BUS_WAVE_PARAM_SET.has(p)));
      if (!ps.size) return [];
      common = common == null ? ps : new Set([...common].filter(p => ps.has(p)));
      if (!common.size) return [];
    }
    return BUS_WAVE_PARAM_ORDER.filter(p => common.has(p));
  };
  const snapPulseParam = () => {
    if (!draft || draft.kind !== 'pulse') return;
    const list = paramsOnTargets(draft.targets);
    if (!list.length) return;
    const cur = draft.param || 'intensity';
    if (!list.includes(cur)) draft.param = list.includes('intensity') ? 'intensity' : list[0];
  };
  const pulseParamChoices = () => {
    snapPulseParam();
    return paramsOnTargets(draft?.targets);
  };
  const stepCss = st => {
    if (!st || st.under) return 'repeating-linear-gradient(135deg, color-mix(in srgb, var(--p2) 92%, var(--ln)), color-mix(in srgb, var(--p2) 92%, var(--ln)) 5px, var(--ln) 5px, var(--ln) 10px)';
    if (st._hex && /^#[0-9a-f]{6}$/i.test(st._hex)) return st._hex;
    if (st.preset) {
      const via = Q.valueSwatch?.(presetToStep(st.preset));
      if (via) return via;
    }
    const lit = st.intensity ?? 100;
    const hue = st.hue ?? 0;
    const sat = st.sat ?? (st.hue != null ? 85 : 0);
    return `hsl(${hue} ${sat}% ${Math.min(72, 28 + lit * 0.44)}%)`;
  };
  const CHASE_SWATCHES = [
    { label: 'GOLD', hue: 45, sat: 90, intensity: 100 },
    { label: 'RED', hue: 0, sat: 100, intensity: 100 },
    { label: 'WHITE', hue: 0, sat: 0, intensity: 100 },
  ];
  const presetOpts = () => Object.entries(Q.show.presets || {}).map(([id, P]) => [id, `${up(P.name || id)}${P.number != null ? ` · ${P.number}` : ''}`]);
  const hexToHsl = hex => {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
    if (!m) return { h: 220, s: 85 };
    const rn = parseInt(m[1], 16) / 255, gn = parseInt(m[2], 16) / 255, bn = parseInt(m[3], 16) / 255;
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
    let h = 0;
    if (d) {
      if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
      else if (max === gn) h = ((bn - rn) / d + 2) * 60;
      else h = ((rn - gn) / d + 4) * 60;
    }
    const l = (max + min) / 2;
    const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
    return { h: Math.round(h), s: Math.round(s * 100) };
  };
  const stepFromPickerHex = (hex, base = {}) => {
    const { h: hh, s: ss } = hexToHsl(hex);
    return { ...base, intensity: base.intensity ?? 100, hue: hh, sat: ss, _hex: hex };
  };
  const hslToHex = (h, s, l = 50) => {
    const S = s / 100, L = l / 100;
    const c = (1 - Math.abs(2 * L - 1)) * S;
    const x = c * (1 - Math.abs((h / 60) % 2 - 1));
    const m = L - c / 2;
    let rp = 0, gp = 0, bp = 0;
    if (h < 60) { rp = c; gp = x; }
    else if (h < 120) { rp = x; gp = c; }
    else if (h < 180) { gp = c; bp = x; }
    else if (h < 240) { gp = x; bp = c; }
    else if (h < 300) { rp = x; bp = c; }
    else { rp = c; bp = x; }
    const hex = n => Math.round((n + m) * 255).toString(16).padStart(2, '0');
    return `#${hex(rp)}${hex(gp)}${hex(bp)}`;
  };
  const lerpHue = (a, b, t) => {
    let d = ((b - a + 540) % 360) - 180;
    return Math.round((a + d * t + 360) % 360);
  };
  const presetToStep = id => {
    const P = Q.show.presets[id];
    if (!P) return { intensity: 100, hue: 220, sat: 85 };
    const vals = (P.values && Object.values(P.values)[0]) || (P.profiles && Object.values(P.profiles)[0]) || {};
    const step = { intensity: vals.intensity ?? 100 };
    if (vals.hue != null) { step.hue = vals.hue; step.sat = vals.sat ?? 85; }
    else if (vals.cct != null) { step.cct = vals.cct; step.hue = lerpHue(30, 220, (vals.cct - 2700) / (6500 - 2700)); step.sat = 25; }
    else { step.hue = 220; step.sat = 40; }
    return step;
  };
  const lerpSteps = (A, B, count) => {
    const n = Math.max(2, Math.min(24, Number(count) || 6));
    const steps = [];
    for (let i = 0; i < n; i++) {
      const t = n <= 1 ? 0 : i / (n - 1);
      if (A.cct != null && B.cct != null) {
        const mA = 1e6 / A.cct, mB = 1e6 / B.cct, cct = Math.round(1e6 / (mA + (mB - mA) * t));
        steps.push({ intensity: 100, cct, hue: lerpHue(A.hue ?? 30, B.hue ?? 220, t), sat: 20 + 60 * t });
      } else {
        steps.push({
          intensity: 100,
          hue: lerpHue(A.hue ?? 220, B.hue ?? 240, t),
          sat: Math.round((A.sat ?? 85) + ((B.sat ?? 85) - (A.sat ?? 85)) * t),
        });
      }
    }
    return steps;
  };
  const washStepped = d => d?.kind === 'wash' && Array.isArray(d.steps) && d.steps.length > 0;
  const washHoldPalette = d => d?.kind === 'wash' && !washStepped(d) && d?.set?.preset != null;
  const washStyleOf = d => {
    if (!d || d.kind !== 'wash') return 'drift';
    if (washStepColorOpen && d._washStyle !== 'hold' && d._washStyle !== 'drift') return 'step';
    if (d._washStyle === 'step' || d._washStyle === 'hold' || d._washStyle === 'drift') return d._washStyle;
    if (washStepped(d)) return 'step';
    if (washHoldPalette(d)) return 'hold';
    return 'drift';
  };
  const stripWashDriftFields = () => {
    delete draft.param;
    delete draft.low;
    delete draft.high;
    delete draft.satLow;
    delete draft.satHigh;
    delete draft.set;
  };
  function paintWashStyleChrome() {
    if (!draft || draft.kind !== 'wash') return;
    const style = washStyleOf(draft);
    const seg = document.getElementById('buswashstyle');
    if (seg) {
      const modes = ['drift', 'step', 'hold'];
      [...seg.querySelectorAll('button')].forEach((btn, i) => btn.classList.toggle('sel', modes[i] === style));
    }
    const panel = document.getElementById('buswashpanel');
    if (panel && panel.dataset.washStyle && panel.dataset.washStyle !== style) forceBusRemount();
  }

  const snapshotWashDrift = () => {
    draft._washDrift = {
      param: draft.param ?? 'hue', shape: draft.shape, low: draft.low, high: draft.high,
      satLow: draft.satLow, satHigh: draft.satHigh,
      startPreset: draft._washDrift?.startPreset ?? null,
      endPreset: draft._washDrift?.endPreset ?? null,
      spread: draft.spread, period: draft.period, rate: draft.rate, bpm: draft.bpm,
    };
  };
  const restoreWashDrift = () => {
    delete draft.set; delete draft.steps;
    const b = draft._washDrift;
    if (b) {
      draft.param = b.param ?? 'hue'; draft.shape = b.shape ?? 'sine';
      draft.low = b.low ?? 200; draft.high = b.high ?? 240;
      draft.satLow = b.satLow ?? 85; draft.satHigh = b.satHigh ?? 85;
      if (b.spread != null) draft.spread = b.spread;
      if (b.period != null) draft.period = b.period;
      if (b.rate != null) draft.rate = b.rate;
      if (b.bpm != null) draft.bpm = b.bpm;
    } else {
      draft.param = 'hue'; draft.shape = 'sine'; draft.low = 200; draft.high = 240;
      draft.satLow = 85; draft.satHigh = 85;
    }
  };
  const washDriftCss = (hue, sat) => stepCss({ intensity: 100, hue: hue ?? 200, sat: sat ?? 85 });
  const washDriftEndpointLabel = (presetId, hue, sat) => {
    if (presetId && Q.show.presets?.[presetId]) {
      const P = Q.show.presets[presetId];
      const name = up(P.name || presetId) + (P.number != null ? ` · ${P.number}` : '');
      return { text: `Show palette · ${name}`, title: 'Hue/sat drift approximates this palette on fixtures' };
    }
    return { text: `Custom colour · H ${hue} S ${sat}%`, title: 'Picked with the colour control below' };
  };
  function paintWashDriftEndpoints() {
    if (!draft || draft.kind !== 'wash' || washStyleOf(draft) !== 'drift') return;
    for (const which of ['start', 'end']) {
      const root = document.querySelector(`#buswash-${which}`);
      if (!root) continue;
      const hue = which === 'start' ? (draft.low ?? 200) : (draft.high ?? 240);
      const sat = which === 'start' ? (draft.satLow ?? 85) : (draft.satHigh ?? 85);
      const presetId = which === 'start' ? draft._washDrift?.startPreset : draft._washDrift?.endPreset;
      const usingPal = !!(presetId && Q.show.presets?.[presetId]);
      const inp = root.querySelector('input[type=color]');
      const cap = root.querySelector('.buswash-endsrc');
      const sel = root.querySelector('select');
      if (inp && usingPal) inp.value = hslToHex(hue, sat);
      else if (inp) {
        const hex = which === 'start' ? draft._washDrift?.startHex : draft._washDrift?.endHex;
        if (hex) inp.value = hex;
      }
      if (sel) sel.value = usingPal ? presetId : '';
      root.querySelector('.buswash-source-custom')?.classList.toggle('active', !usingPal);
      root.querySelector('.buswash-source-pal')?.classList.toggle('active', usingPal);
      if (cap) {
        const { text, title } = washDriftEndpointLabel(usingPal ? presetId : null, hue, sat);
        cap.textContent = text;
        cap.title = title;
      }
    }
  }
  const busHash32 = (...xs) => {
    let h = 0x9e3779b9;
    for (const x of xs) {
      h = Math.imul(h ^ (x | 0), 0x85ebca6b); h ^= h >>> 13;
      h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
    }
    return h >>> 0;
  };
  const fixtureSpreadPos = (list, order, seed = 1) => {
    const n = list.length, out = {};
    if (!n) return out;
    if (order === 'random') {
      const idx = [...Array(n).keys()];
      for (let i = n - 1; i > 0; i--) {
        const j = busHash32(seed, 0, i) % (i + 1);
        [idx[i], idx[j]] = [idx[j], idx[i]];
      }
      idx.forEach((from, rank) => { out[list[from]] = rank / n; });
      return out;
    }
    if (order === 'out' || order === 'in') {
      const d = list.map((_, i) => Math.floor(Math.abs(i - (n - 1) / 2)));
      const m = Math.max(0, ...d);
      list.forEach((f, i) => { out[f] = (order === 'out' ? d[i] : m - d[i]) / (m + 1); });
    } else list.forEach((f, i) => { out[f] = (order === 'reverse' ? n - 1 - i : i) / n; });
    return out;
  };
  const chaseSeq = (n, direction) => {
    const fw = [...Array(n).keys()];
    if (direction === 'reverse') return fw.reverse();
    if (direction === 'bounce' && n > 2) return [...fw, ...fw.slice(1, -1).reverse()];
    return fw;
  };
  const chaseShuffle = (n, seed, pass) => {
    const a = [...Array(n).keys()];
    for (let i = n - 1; i > 0; i--) {
      const j = busHash32(seed, pass, i) % (i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const stepWeight = st => (st?.weight != null && st.weight > 0 ? st.weight : 1);
  const chasePreviewFrame = (steps, direction, seed, cf, fadePct) => {
    const n = steps.length;
    if (!n) return { cur: 0, prev: 0, mix: 1 };
    const pass = Math.floor(cf);
    const u = previewFrac(cf);
    let cur, prev, stepU;
    if (direction === 'random') {
      const x = u * n;
      const j = Math.min(n - 1, Math.floor(x));
      const seq = chaseShuffle(n, seed ?? 1, pass);
      cur = seq[j];
      stepU = x - j;
      prev = j > 0 ? seq[j - 1] : (pass > 0 ? chaseShuffle(n, seed ?? 1, pass - 1)[n - 1] : cur);
      if (pass === 0 && j === 0) prev = cur;
    } else {
      const seq = chaseSeq(n, direction ?? 'forward');
      let x = u * seq.reduce((a, i) => a + stepWeight(steps[i]), 0);
      let j = 0;
      while (j < seq.length - 1 && x >= stepWeight(steps[seq[j]])) { x -= stepWeight(steps[seq[j]]); j++; }
      cur = seq[j];
      const w = stepWeight(steps[cur]);
      stepU = w > 0 ? Math.min(1, x / w) : 1;
      prev = j > 0 ? seq[j - 1] : seq[seq.length - 1];
      if (pass === 0 && j === 0) prev = cur;
    }
    const fd = (steps[cur].fade ?? fadePct ?? 0) / 100;
    const mix = fd > 0 ? Math.min(1, stepU / fd) : 1;
    return { cur, prev, mix };
  };
  const chasePreviewBg = (steps, { cur, prev, mix }) => {
    const a = stepCss(steps[prev]);
    const b = stepCss(steps[cur]);
    if (mix >= 0.999) return b;
    if (mix <= 0.001) return a;
    return `color-mix(in srgb, ${a} ${(1 - mix) * 100}%, ${b} ${mix * 100}%)`;
  };
  const previewFrac = x => x - Math.floor(x);
  const previewShapeAt = (shape, ph) => {
    switch (shape) {
      case 'square': return ph < 0.5 ? 1 : 0;
      case 'ramp': return ph;
      case 'saw': return 1 - ph;
      case 'triangle': return ph < 0.5 ? ph * 2 : 2 - ph * 2;
      default: return (1 - Math.cos(2 * Math.PI * ph)) / 2;
    }
  };
  const draftRateHz = () => {
    if (!draft) return 1;
    if (draft.rate != null && Number(draft.rate) > 0) return Number(draft.rate);
    if (draft.bpm != null && Number(draft.bpm) > 0) return Number(draft.bpm) / 60;
    if (draft.period != null && Number(draft.period) > 0) return 1 / Number(draft.period);
    return 1 / 18;
  };
  const stopPreviewAnim = () => {
    cancelPreviewAnim();
    const btn = document.querySelector('#busprevplay');
    if (btn) {
      btn.textContent = 'PLAY PREVIEW';
      btn.classList.remove('on');
    }
    paintPreview();
  };
  const previewAnimTick = now => {
    if (previewAnimId == null) return;
    paintPreview((now - previewAnimStart) / 1000 * draftRateHz());
    previewAnimId = requestAnimationFrame(previewAnimTick);
  };
  const startPreviewAnim = () => {
    if (!draft) return;
    previewAnimStart = performance.now();
    cancelPreviewAnim();
    previewAnimId = requestAnimationFrame(previewAnimTick);
    const btn = document.querySelector('#busprevplay');
    if (btn) {
      btn.textContent = 'STOP PREVIEW';
      btn.classList.add('on');
    }
  };
  const togglePreviewAnim = () => (previewAnimId != null ? stopPreviewAnim() : startPreviewAnim());

  // The draft as the show file should hold it: only this kind's fields, one rate, no blanks.
  const cleanDraft = d => {
    const out = {};
    for (const [k, v] of Object.entries(d)) {
      if (String(k).startsWith('_')) continue;
      if (v === undefined || v === '' || (typeof v === 'number' && !Number.isFinite(v))) continue;
      const owner = Object.entries(KIND_FIELDS).find(([, ks]) => ks.includes(k))?.[0];
      if (owner && owner !== d.kind) continue;
      out[k] = v;
    }
    if (d.kind === 'pulse') { if (out.size != null) { delete out.low; delete out.high; } }
    if (Array.isArray(out.steps)) {
      out.steps = out.steps.map(st => {
        if (!st || typeof st !== 'object') return st;
        const { _hex, ...rest } = st;
        return rest;
      });
    }
    if (d.kind === 'wash' && Array.isArray(d.steps) && d.steps.length) {
      out.kind = 'chase';
      if (out.fade == null) out.fade = 25;
      if (out.direction == null) out.direction = 'forward';
      delete out.param; delete out.shape; delete out.low; delete out.high; delete out.set;
    }
    if (!out.stopOnTake) delete out.stopOnTake;
    if (out.merge === 'auto') delete out.merge;
    const rates = RATE_KEYS.filter(k => out[k] != null && Number(out[k]) > 0);
    if (rates.length > 1) {
      const keep = RATE_KEYS.find(k => d[k] != null && Number(d[k]) > 0) || rates[0];
      for (const k of RATE_KEYS) if (k !== keep) delete out[k];
    }
    const holdPal = d.kind === 'wash' && !(Array.isArray(d.steps) && d.steps.length) && d?.set?.preset != null;
    if (!holdPal && !RATE_KEYS.some(k => out[k] != null && Number(out[k]) > 0)) {
      const fallback = RATE_KEYS.find(k => d[k] != null && Number(d[k]) > 0)
        || (d.kind && NEW_RECIPE[d.kind] ? RATE_KEYS.find(k => NEW_RECIPE[d.kind][k] != null) : null)
        || 'period';
      out[fallback] = d[fallback] ?? NEW_RECIPE[d.kind]?.[fallback] ?? 2;
      for (const k of RATE_KEYS) if (k !== fallback) delete out[k];
    }
    if (out.kind === 'wash' && !(Array.isArray(out.steps) && out.steps.length) && out.set?.preset == null) {
      out.param ??= d.param ?? 'hue';
      out.shape ??= d.shape ?? 'sine';
      if (out.low == null) out.low = d.low ?? 200;
      if (out.high == null) out.high = d.high ?? 240;
      if (out.satLow == null && d.satLow != null) out.satLow = d.satLow;
      if (out.satHigh == null && d.satHigh != null) out.satHigh = d.satHigh;
      if (out.spread == null && d.spread != null) out.spread = d.spread;
    }
    return out;
  };
  const refuseHint = msg => {
    if (!msg) return 'Could not save — try again';
    const body = String(msg).replace(/^REFUSED:\s*/i, '').trim();
    if (/give one of rate, bpm or period/i.test(body)) {
      return 'Not saved: use one rate only (PERIOD, HZ, or BPM). Switching units clears the others — set a value and save again.';
    }
    return `Not saved — the show file rejected this recipe (${body}). Fix the fields below or use DUPLICATE for a new copy.`;
  };
  const syncRateFromDraft = () => {
    if (!draft) return;
    const mode = RATE_KEYS.find(k => draft[k] != null && Number(draft[k]) > 0);
    if (!mode) return;
    const v = draft[mode];
    for (const k of RATE_KEYS) delete draft[k];
    draft[mode] = v;
  };

  // ---- controls ----
  const field = (label, control, hint) => h('label', { class: 'busfield' }, h('span', { class: 'k' }, label), control, hint ? h('span', { class: 'dim busfield-hint' }, hint) : null);
  const text = (key, opts = {}) => h('input', { class: 'm', type: 'text', value: draft[key] ?? '', placeholder: opts.ph || '', 'aria-label': opts.label || key,
    oninput: e => { draft[key] = e.target.value; touch(); } });
  const number = (key, opts = {}) => h('input', { class: 'm', type: 'number', step: 'any', min: opts.min, max: opts.max, value: draft[key] ?? '', placeholder: opts.ph || '', 'aria-label': opts.label || key,
    oninput: e => {
      let v = num(e.target.value);
      if (v != null && opts.min != null) v = Math.max(opts.min, v);
      if (v != null && opts.max != null) v = Math.min(opts.max, v);
      draft[key] = v;
      touch();
    } });
  const pctSlider = (label, value, onChange, opts = {}) => {
    const min = opts.min ?? 0, max = opts.max ?? 100, step = opts.step ?? 1;
    const v = Math.min(max, Math.max(min, Number(value ?? min)));
    return field(label, h('span', { class: 'busrow busslider' },
      h('input', { type: 'range', min, max, step, value: v, 'aria-label': label,
        oninput: e => { onChange(Number(e.target.value)); touch(); } }),
      h('span', { class: 'busval' }, String(Math.round(v)))));
  };
  const sliderRow = (label, value, onChange, opts = {}) => {
    const min = opts.min ?? 0, max = opts.max ?? 100, step = opts.step ?? 1;
    const v = Math.min(max, Math.max(min, Number(value ?? min)));
    return h('div', { class: 'busslider-row' },
      h('span', { class: 'k' }, label),
      h('span', { class: 'busrow busslider' },
        h('input', { type: 'range', min, max, step, value: v, 'aria-label': label,
          oninput: e => { onChange(Number(e.target.value)); touch(); } }),
        h('span', { class: 'busval' }, String(Math.round(v)))));
  };
  const setWashFromSliders = (set, patch) => {
    draft.set = { ...set, ...patch };
    if (draft.kind === 'wash' && draft.set.intensity == null) draft.set.intensity = 100;
  };
  const select = (key, options, opts = {}) => h('select', { class: 'm', 'aria-label': opts.label || key, onchange: e => { draft[key] = e.target.value || undefined; touch(); if (opts.redraw) { forceBusRemount(); } } },
    options.map(([v, l]) => h('option', { value: v, selected: (draft[key] ?? opts.dflt ?? '') === v }, l)));

  function rateField() {
    const mode = RATE_KEYS.find(k => draft[k] != null) || 'period';
    const val = draft[mode] ?? '';
    const sel = h('select', { class: 'm', 'aria-label': 'rate unit', onchange: e => { const v = draft[mode]; for (const k of RATE_KEYS) delete draft[k]; draft[e.target.value] = v; touch(); } },
      [['period', 'PERIOD s'], ['rate', 'HZ'], ['bpm', 'BPM']].map(([v, l]) => h('option', { value: v, selected: v === mode }, l)));
    const inp = h('input', { class: 'm', type: 'number', step: 'any', min: 0, value: val, 'aria-label': 'rate',
      oninput: e => { const k = RATE_KEYS.find(x => draft[x] != null) || sel.value; for (const x of RATE_KEYS) delete draft[x]; draft[k] = num(e.target.value); touch(); } });
    return field('RATE', h('span', { class: 'busrow' }, inp, sel), draft.kind === 'chase' ? 'a chase cycle is the whole step list; BPM counts steps' : null);
  }

  const softKeyGrid = (gridId, entries, value, onPick, ariaLabel) => h('span', { class: 'bussoftkeys', id: gridId, role: 'group', 'aria-label': ariaLabel },
    entries.map(([v, label, hint]) => h('button', {
      type: 'button',
      class: 'bussoftkey' + ((value ?? entries[0][0]) === v ? ' sel' : ''),
      'data-key': v,
      title: hint || label,
      onmousedown: e => e.preventDefault(),
      onclick: e => {
        e.preventDefault();
        const cur = e.currentTarget.closest('.bussoftkeys')?.querySelector('.bussoftkey.sel')?.dataset?.key;
        if (cur === v) { paintMotionSoftKeys(); return; }
        onPick(v);
        touch();
      },
    }, label)));

  function motionFields() {
    if (draft.kind === 'wash' && washHoldPalette(draft)) return [];
    draft.seed ??= 1;
    if (draft.spread == null) draft.spread = 50;
    const wave = draft.kind === 'pulse' || (draft.kind === 'wash' && !washStepped(draft));
    const chase = draft.kind === 'chase' || washStepped(draft);
    const spreadHint = draft.kind === 'wash' && hueWash(draft)
      ? '0 = all fixtures wash in sync; 100 = full cycle along the rig (order below)'
      : '0 = all together · 100 = one spread cycle across targets';
    const out = [
      rateField(),
      field('SPREAD %', number('spread', { min: 0, max: 100, ph: '50' }), spreadHint),
    ];
    if (wave) {
      draft.shape ??= 'sine';
      draft.order ??= 'forward';
      out.push(
        field('FIXTURE ORDER', softKeyGrid('busorder',
          ORDERS.map(o => [o, up(o), ORDER_HINTS[o]]),
          draft.order, v => { draft.order = v; }, 'fixture order along spread'),
          'EOS-style spread map · try OUT/IN or RANDOM GROUP with PLAY PREVIEW'),
        field('WAVE SHAPE', softKeyGrid('busshape',
          SHAPES.map(s => [s, up(s), `${up(s)} wave over the colour or level range`]),
          draft.shape, v => { draft.shape = v; }, 'wave shape'), null),
      );
    }
    if (chase) {
      draft.direction ??= 'forward';
      draft.order ??= 'forward';
      const stepN = (draft.steps || []).length;
      const stepOrderHint = stepN < 3
        ? `only ${stepN} colour${stepN === 1 ? '' : 's'} — FORWARD / REVERSE flip the chase; BOUNCE needs 3+ · try SPREAD 0 so the whole rig steps together, then PLAY PREVIEW`
        : 'PLAY PREVIEW · step fade crossfades between colours · matches the bus chase generator';
      out.push(
        field('FIXTURE ORDER', softKeyGrid('busorder',
          ORDERS.map(o => [o, up(o), ORDER_HINTS[o]]),
          draft.order, v => { draft.order = v; }, 'fixture order along spread'),
          'which end leads when spread is above 0'),
        field('STEP ORDER', softKeyGrid('busdirection',
          DIRECTIONS.map(d => [d, up(d), DIRECTION_HINTS[d]]),
          draft.direction, v => { draft.direction = v; }, 'chase step order'),
          stepOrderHint),
      );
    }
    return out.filter(Boolean);
  }

  const recipeFixtures = targets => {
    const out = [], seen = new Set();
    const add = id => { if (id != null && !seen.has(id) && Q.show.fixtures?.[id]) { seen.add(id); out.push(id); } };
    const walk = t => {
      if (Q.show.groups?.[t]) { for (const m of Q.show.groups[t].members || []) walk(m); return; }
      add(t);
    };
    for (const t of targets || []) walk(t);
    return out;
  };
  /** Targets for preview / fire: committed draft plus unparsed text still in the field. */
  const draftTargets = () => {
    const inp = typeof document !== 'undefined' ? $('#bustargets') : null;
    const raw = inp?.value?.trim();
    if (raw && Q.parseTargetExpression) {
      const r = Q.parseTargetExpression(raw, spaceId());
      if (r.ok && r.targets?.length) return r.targets;
    }
    return draft?.targets || [];
  };
  const resolvedFixtureCount = () => recipeFixtures(draftTargets()).length;

  const TARGET_CHIP_CAP = 36;
  function paintTargetSummary(box, targets) {
    if (!box) return;
    const ids = recipeFixtures(targets);
    if (!ids.length) {
      box.replaceChildren(h('span', { class: 'dim bustarget-empty' }, 'No fixtures yet — type target ids, or select on the command line and USE SELECTION'));
      return;
    }
    const shown = ids.slice(0, TARGET_CHIP_CAP);
    const more = ids.length - shown.length;
    Q.put(box,
      h('span', { class: 'k bustarget-count' }, `${ids.length} FIXTURE${ids.length === 1 ? '' : 'S'}`),
      ...shown.map(id => {
        const label = Q.show.fixtures[id]?.label || id;
        return h('span', { class: 'bustarget-chip', title: label }, Q.chNo(id));
      }),
      more > 0 ? h('span', { class: 'dim bustarget-more' }, `+ ${more} MORE`) : null);
  }

  let targetPressTimer = null;
  function pulseUseSelection(btn) {
    if (!btn) return;
    clearTimeout(targetPressTimer);
    btn.classList.add('pressed');
    targetPressTimer = setTimeout(() => btn.classList.remove('pressed'), 280);
  }

  const barTargetsLine = () => (Q.bar?.targets || []).filter(t => !t.startsWith('-')).map(t => {
    const m = String(t).match(/^(group|fix|range):(.+)$/);
    if (!m) return t;
    if (m[1] === 'range') return m[2];
    if (m[1] === 'fix') return m[2];
    return /^g[A-Za-z0-9]/.test(m[2]) ? m[2] : `G${m[2]}`;
  }).join('+');

  function commitTargetField(inp, sum) {
    const raw = inp.value.trim();
    if (!raw) {
      draft.targets = [];
      touch();
      paintTargetSummary(sum, []);
      inp.classList.remove('bad');
      return;
    }
    if (Q.parseTargetExpression) {
      const r = Q.parseTargetExpression(raw, spaceId());
      if (!r.ok) {
        inp.classList.add('bad');
        Q.toast(r.message || 'BAD TARGETS', true);
        return;
      }
      inp.classList.remove('bad');
      draft.targets = r.targets;
      if (r.line && r.line !== raw) inp.value = r.line;
      snapPulseParam();
      touch();
      paintTargetSummary(sum, draft.targets);
      if (draft.kind === 'pulse') { forceBusRemount(); }
      return;
    }
    draft.targets = raw.split(/[\s,]+/).filter(Boolean);
    snapPulseParam();
    touch();
    paintTargetSummary(sum, draft.targets);
    if (draft.kind === 'pulse') { forceBusRemount(); }
  }

  function targetsField() {
    const sum = h('div', { class: 'bustarget-sum', id: 'bustargetsum', 'aria-live': 'polite' });
    paintTargetSummary(sum, draftTargets());
    const inp = h('input', { class: 'm', type: 'text', id: 'bustargets', value: (draft.targets || []).join(' '), placeholder: '1-5+23-30+G3 or group ids', 'aria-label': 'targets',
      oninput: () => { inp.classList.remove('bad'); paintTargetSummary(sum, draftTargets()); paintPreview(); },
      onchange: e => commitTargetField(e.target, sum),
      onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); commitTargetField(e.target, sum); } } });
    const useSel = h('button', { type: 'button', class: 'mini', 'data-action': 'use-bar-selection',
      title: 'Copy groups and fixtures from the command bar selection',
      onclick: () => {
        let ids, text;
        const line = barTargetsLine();
        if (line && Q.parseTargetExpression) {
          const r = Q.parseTargetExpression(line, spaceId());
          if (r.ok) { ids = r.targets; text = r.line || line; }
        }
        if (!ids?.length) {
          ids = selectionIds();
          text = ids.join(' ');
        }
        if (!ids.length) return Q.toast('SELECT GROUPS OR CHANNELS FIRST', true);
        draft.targets = ids;
        snapPulseParam();
        touch();
        Q.feedback(`TARGETS · ${Q.bar?.selection || text}`);
        sig = '';
        Q.render();
        requestAnimationFrame(() => {
          const field = $('#bustargets');
          if (field && text) field.value = text;
          paintTargetSummary($('#bustargetsum'), ids);
          pulseUseSelection(document.querySelector('[data-action="use-bar-selection"]'));
        });
      } }, 'USE SELECTION');
    const hint = (draft.targets || []).length ? 'in order: the order drives the spread' : 'no fixtures yet — type target ids, or select on the command line and USE SELECTION';
    return field('TARGETS', h('span', { class: 'bustarget-wrap' }, h('span', { class: 'busrow' }, inp, useSel), sum), hint);
  }

  function pulseFields() {
    const rel = draft.size != null;
    const choices = pulseParamChoices();
    const param = draft.param ?? 'intensity';
    const paramCtl = choices.length
      ? h('select', { class: 'm', 'aria-label': 'parameter', onchange: e => { draft.param = e.target.value; touch(); } },
        choices.map(p => h('option', { value: p, selected: p === param }, up(p))))
      : h('span', { class: 'dim m' }, 'assign targets');
    const paramHint = choices.length
      ? 'intensity and colour only · fixture must share the parameter'
      : 'no list until targets resolve — fan, mode and other “other” params are out';
    return [
      field('PARAMETER', paramCtl, paramHint),
      field('RANGE', h('span', { class: 'seg' },
        h('button', { type: 'button', class: rel ? '' : 'sel', onclick: () => { delete draft.size; draft.low ??= 0; draft.high ??= 100; touch(); forceBusRemount(); } }, 'LOW–HIGH'),
        h('button', { type: 'button', class: rel ? 'sel' : '', onclick: () => { delete draft.low; delete draft.high; draft.size ??= 20; touch(); forceBusRemount(); } }, 'SIZE ±')),
      rel ? 'either side of whatever is under the FX bus' : 'absolute values'),
      ...(rel ? [field('SIZE', number('size', { min: 0 }))] : [
        pctSlider('LOW', draft.low ?? 0, v => { draft.low = v; touch(); }),
        pctSlider('HIGH', draft.high ?? 100, v => { draft.high = v; touch(); }),
      ]),
    ];
  }

  function chaseStepSliders(st, i, steps) {
    const hue = st.hue ?? 220;
    const chipStyle = { background: stepCss(st) };
    const patch = p => {
      steps[i] = { ...steps[i], ...p }; delete steps[i].under;
      if ('hue' in p || 'sat' in p) delete steps[i]._hex;
    };
    return h('div', { class: 'busstep busstep-sliders' },
      h('span', { class: 'n' }, String(i + 1)),
      h('span', { class: 'buschip', style: chipStyle, title: 'step colour preview' }),
      h('div', { class: 'busstepvals' },
        pctSlider('LVL', st.intensity ?? 100, v => patch({ intensity: v })),
        pctSlider('HUE', hue, v => patch({ hue: v }), { min: 0, max: 360, step: 1 }),
        pctSlider('SAT', st.sat ?? 85, v => patch({ sat: v }))),
      h('label', { class: 'busunder', title: 'REST: show what is under the FX bus' },
        h('input', { type: 'checkbox', checked: !!st.under, onchange: e => {
          steps[i] = e.target.checked ? { under: true, ...(st.weight != null ? { weight: st.weight } : {}) }
            : { intensity: 100, hue: 220, sat: 85 }; touch(); forceBusRemount();
        } }), 'REST'),
      h('input', { class: 'm', type: 'number', step: 'any', min: 0, value: st.weight ?? '', placeholder: '1', title: 'Weight', 'aria-label': `step ${i + 1} weight`,
        oninput: e => { const v = num(e.target.value); if (v == null) delete steps[i].weight; else steps[i].weight = v; touch(); } }),
      h('button', { type: 'button', class: 'mini', disabled: i === 0, title: 'Move up', onclick: () => { [steps[i - 1], steps[i]] = [steps[i], steps[i - 1]]; touch(); forceBusRemount(); } }, '▲'),
      h('button', { type: 'button', class: 'mini danger', disabled: steps.length <= 1, title: 'Remove step', onclick: () => { steps.splice(i, 1); touch(); forceBusRemount(); } }, '✕'));
  }

  const hueWash = d => d?.kind === 'wash' && !washStepped(d) && !washHoldPalette(d) && !d?.set
    && (d?.param === 'hue' || (d?.low != null && d?.high != null));

  function washColorAddRow(steps) {
    const presetIds = Object.keys(Q.show.presets || {});
    const colorInp = h('input', { type: 'color', class: 'buspick', value: '#3366cc',
      'aria-label': 'pick colour' });
    const palSel = presetIds.length
      ? h('select', { class: 'm', 'aria-label': 'palette to add', id: 'busaddpal' },
        presetOpts().map(([id, lab]) => h('option', { value: id }, lab)))
      : null;
    return h('div', { class: 'busaddcolor' },
      h('span', { class: 'busrow' }, colorInp,
        h('button', { type: 'button', class: 'mini', onclick: () => {
          steps.push(stepFromPickerHex(colorInp.value));
          draft._washStyle = 'step';
          touch(); forceBusRemount();
        } }, 'ADD COLOUR')),
      palSel ? h('span', { class: 'busrow' }, palSel,
        h('button', { type: 'button', class: 'mini', onclick: () => {
          const el = $('#busaddpal'); const id = el?.value || presetIds[0];
          steps.push({ preset: id, intensity: 100 }); touch(); forceBusRemount();
        } }, 'ADD PALETTE')) : null);
  }

  function washStepStrip(steps) {
    const lockStepWash = () => {
      draft._washStyle = 'step';
      stripWashDriftFields();
    };
    const applyStepHex = (i, hex) => {
      steps[i] = stepFromPickerHex(hex, { ...steps[i], intensity: steps[i].intensity ?? 100 });
      delete steps[i].preset;
      lockStepWash();
      touch();
    };
    return h('div', { class: 'busstepstrip' }, steps.map((st, i) => {
      const swatchInp = h('input', {
        type: 'color', class: 'buspick-inchip',
        value: st._hex || hslToHex(st.hue ?? 220, st.sat ?? 85),
        'aria-label': `step ${i + 1} colour`,
        onclick: e => e.stopPropagation(),
        onmousedown: e => e.stopPropagation(),
        onfocus: () => { washStepColorOpen = true; lockStepWash(); },
        onblur: () => {
          washStepColorOpen = false;
          lockStepWash();
          requestAnimationFrame(() => { touch(); paintWashStyleChrome(); });
        },
        oninput: e => { e.stopPropagation(); applyStepHex(i, e.target.value); },
        onchange: e => { e.stopPropagation(); applyStepHex(i, e.target.value); },
      });
      const chip = h('span', { class: 'busstepchip', style: { background: stepCss(st) },
        title: `Step ${i + 1} — click to tweak colour` }, swatchInp, h('span', { class: 'n' }, String(i + 1)));
      const del = h('button', { type: 'button', class: 'mini danger buschipx', title: 'Remove', disabled: steps.length <= 1,
        onclick: e => { e.stopPropagation(); steps.splice(i, 1); touch(); forceBusRemount(); } }, '✕');
      return h('span', { class: 'busstepchip-wrap', 'data-step': String(i) }, chip, del);
    }));
  }

  function washStyleButtons(presetIds, drift, stepped, holdPal) {
    return h('span', { class: 'seg wash-style', id: 'buswashstyle' },
      h('button', { type: 'button', class: drift ? 'sel' : '', onclick: () => {
        if (drift) return;
        draft._washStyle = 'drift';
        restoreWashDrift();
        touch(); forceBusRemount();
      } }, 'DRIFT'),
      h('button', { type: 'button', class: stepped ? 'sel' : '', onclick: () => {
        if (stepped) return;
        if (!draft._washDrift && (draft.low != null || draft.param === 'hue')) snapshotWashDrift();
        const lo = draft._washDrift?.low ?? draft.low ?? 200, hi = draft._washDrift?.high ?? draft.high ?? 240;
        const sLo = draft._washDrift?.satLow ?? draft.satLow ?? 85, sHi = draft._washDrift?.satHigh ?? draft.satHigh ?? 85;
        draft._washStyle = 'step';
        draft.steps = [{ intensity: 100, hue: lo, sat: sLo }, { intensity: 100, hue: hi, sat: sHi }];
        delete draft.param; delete draft.low; delete draft.high; delete draft.set;
        draft.fade ??= 30; draft.direction ??= 'forward'; draft.spread ??= 100;
        touch(); forceBusRemount();
      } }, 'STEP COLOURS'),
      h('button', { type: 'button', class: holdPal ? 'sel' : '', disabled: !presetIds.length,
        title: presetIds.length ? '' : 'no show palettes in this file',
        onclick: () => {
          if (holdPal || !presetIds.length) return;
          if (hueWash(draft) || draft.low != null || draft.param) snapshotWashDrift();
          const pid = draft.set?.preset && presetIds.includes(draft.set.preset) ? draft.set.preset : presetIds[0];
          draft._washStyle = 'hold';
          draft.set = { preset: pid, intensity: 100 };
          delete draft.param; delete draft.low; delete draft.high; delete draft.steps;
          touch(); forceBusRemount();
        } }, 'HOLD PALETTE'));
  }

  // One full-width block: STYLE tabs stay put; only the pane below swaps (no grid reflow).
  function washFields() {
    const presetIds = Object.keys(Q.show.presets || {});
    const style = washStyleOf(draft);
    const stepped = style === 'step';
    const holdPal = style === 'hold';
    const drift = style === 'drift';
    if (stepped) {
      draft._washStyle = 'step';
      stripWashDriftFields();
    }
    if (drift) {
      draft.param = 'hue';
      draft.low ??= draft._washDrift?.low ?? 200;
      draft.high ??= draft._washDrift?.high ?? 240;
      draft.satLow ??= draft._washDrift?.satLow ?? 85;
      draft.satHigh ??= draft._washDrift?.satHigh ?? 85;
      draft.shape ??= 'sine';
      if (!draft._washDrift) snapshotWashDrift();
    }
    const patchWashEndpoint = (which, hue, sat, source, pickerHex) => {
      if (washStyleOf(draft) !== 'drift') return;
      const fromPicker = source === 'picker';
      if (which === 'start') {
        draft.low = hue; draft.satLow = sat;
        draft._washDrift.low = hue; draft._washDrift.satLow = sat;
        if (fromPicker) {
          draft._washDrift.startPreset = null;
          if (pickerHex) draft._washDrift.startHex = pickerHex;
        } else if (source?.preset) {
          draft._washDrift.startPreset = source.preset;
          delete draft._washDrift.startHex;
        }
      } else {
        draft.high = hue; draft.satHigh = sat;
        draft._washDrift.high = hue; draft._washDrift.satHigh = sat;
        if (fromPicker) {
          draft._washDrift.endPreset = null;
          if (pickerHex) draft._washDrift.endHex = pickerHex;
        } else if (source?.preset) {
          draft._washDrift.endPreset = source.preset;
          delete draft._washDrift.endHex;
        }
      }
      touch();
    };
    const washColorEndpoint = (label, hue, sat, which) => {
      const presetId = which === 'start' ? draft._washDrift?.startPreset : draft._washDrift?.endPreset;
      const { text: capText, title: capTitle } = washDriftEndpointLabel(presetId, hue, sat);
      const pal = presetIds.length
        ? h('select', { class: 'm buswash-palsel', 'aria-label': `${label} show palette`,
          onchange: e => {
            const id = e.target.value;
            if (!id) {
              if (which === 'start') draft._washDrift.startPreset = null;
              else draft._washDrift.endPreset = null;
              touch();
              return;
            }
            const st = presetToStep(id);
            patchWashEndpoint(which, st.hue ?? 200, st.sat ?? 85, { preset: id });
          } },
          h('option', { value: '' }, '— custom colour —'),
          presetOpts().map(([id, lab]) => h('option', { value: id, selected: id === presetId }, lab)))
        : null;
      const usingPal = !!(presetId && presetIds.includes(presetId));
      return h('div', { class: 'buswash-endcolor', id: `buswash-${which}` },
        h('span', { class: 'k' }, label),
        h('span', { class: 'dim buswash-endsrc', title: capTitle }, capText),
        h('div', { class: 'buswash-sources' },
          h('div', { class: 'buswash-source buswash-source-custom' + (usingPal ? '' : ' active') },
            h('span', { class: 'buswash-srctag' }, 'ACTIVE'), h('span', { class: 'buswash-srclabel' }, 'CUSTOM'),
            h('input', { type: 'color', class: 'buspick buswash-pick', value: hslToHex(hue, sat),
              'aria-label': `${label} custom colour`,
              oninput: e => {
                const hex = e.target.value;
                const { h: hh, s: ss } = hexToHsl(hex);
                patchWashEndpoint(which, hh, ss, 'picker', hex);
              } })),
          pal ? h('div', { class: 'buswash-source buswash-source-pal' + (usingPal ? ' active' : '') },
            h('span', { class: 'buswash-srctag' }, 'ACTIVE'), h('span', { class: 'buswash-srclabel' }, 'PALETTE'),
            pal) : null));
    };
    let washBodyPane;
    if (drift) {
      washBodyPane = h('div', { class: 'buswash-pane' },
        h('div', { class: 'buswash-endcolors' },
          washColorEndpoint('START', draft.low ?? 200, draft.satLow ?? 85, 'start'),
          h('span', { class: 'dim buswash-arrow', 'aria-hidden': 'true' }, '→'),
          washColorEndpoint('END', draft.high ?? 240, draft.satHigh ?? 85, 'end')),
        h('p', { class: 'dim busfield-hint' }, 'highlighted box is what drives this end · saved drift is hue + saturation'));
    } else if (stepped) {
      draft._washStyle = 'step';
      const stepList = draft.steps ||= [{
        intensity: 100, hue: draft._washDrift?.low ?? 200, sat: draft._washDrift?.satLow ?? 85,
      }, {
        intensity: 100, hue: draft._washDrift?.high ?? 240, sat: draft._washDrift?.satHigh ?? 85,
      }];
      washBodyPane = h('div', { class: 'buswash-pane' }, ...[
        h('div', { class: 'buswash-section' }, h('span', { class: 'k' }, 'COLOURS'), washStepStrip(stepList)),
        h('div', { class: 'buswash-section' }, h('span', { class: 'k' }, 'ADD'), washColorAddRow(stepList)),
        presetIds.length >= 2 ? h('div', { class: 'buswash-section' },
          h('span', { class: 'k' }, 'PALETTE RANGE'),
          h('div', { class: 'busrange' },
            h('select', { class: 'm', 'aria-label': 'from palette', id: 'busrangefrom' },
              presetOpts().map(([id, lab], i) => h('option', { value: id, selected: i === 0 }, lab))),
            h('span', { class: 'dim m' }, '→'),
            h('select', { class: 'm', 'aria-label': 'to palette', id: 'busrangeto' },
              presetOpts().map(([id, lab], i) => h('option', { value: id, selected: i === 1 }, lab))),
            h('input', { class: 'm', type: 'number', min: 2, max: 24, value: 6, id: 'busrangecount', 'aria-label': 'steps', style: { width: '4rem' } }),
            h('button', { type: 'button', class: 'mini', onclick: () => {
              const a = $('#busrangefrom')?.value, b = $('#busrangeto')?.value, n = $('#busrangecount')?.value;
              draft.steps = lerpSteps(presetToStep(a), presetToStep(b), n);
              draft._washStyle = 'step';
              touch(); forceBusRemount();
            } }, 'BUILD RANGE'))) : null,
        pctSlider('STEP FADE %', draft.fade ?? 30, v => { draft.fade = v; touch(); }, { min: 0, max: 100 }),
      ].filter(Boolean));
    } else {
      const pid = holdPal ? draft.set?.preset : (presetIds[0] || '');
      washBodyPane = h('div', { class: 'buswash-pane' },
        h('span', { class: 'busrow bus-palhold' },
          h('span', { class: 'buschip buspal-swatch', style: { background: stepCss({ preset: pid }) }, title: 'palette preview' }),
          h('select', { class: 'm', 'aria-label': 'show palette', onchange: e => { draft.set = { preset: e.target.value, intensity: 100 }; touch(); forceBusRemount(); } },
            presetOpts().map(([id, lab]) => h('option', { value: id, selected: id === draft.set?.preset }, lab)))),
        draft._washDrift ? h('p', { class: 'dim busfield-hint' },
          `saved drift HUE ${draft._washDrift.low ?? '—'} → ${draft._washDrift.high ?? '—'} · tap DRIFT to restore`) : null,
        h('p', { class: 'dim busfield-hint' }, 'fixtures hold this palette — no hue drift'));
    }
    return [field('COLOUR WASH', h('div', { class: 'buswash-panel', id: 'buswashpanel', 'data-wash-style': style },
      h('div', { class: 'buswash-style' }, h('span', { class: 'k' }, 'STYLE'), washStyleButtons(presetIds, drift, stepped, holdPal)),
      h('div', { class: 'buswash-body' }, washBodyPane)),
      'style tabs stay here — only the panel below changes · hue range remembered until save')];
  }

  function chaseFields() {
    const steps = draft.steps ||= [];
    const rows = steps.map((st, i) => (st.under
      ? h('div', { class: 'busstep busstep-rest' },
        h('span', { class: 'n' }, String(i + 1)),
        h('span', { class: 'dim m' }, 'REST — shows what is under the FX bus'),
        h('label', { class: 'busunder' },
          h('input', { type: 'checkbox', checked: true, onchange: e => { if (!e.target.checked) { steps[i] = { intensity: 100, hue: 220, sat: 85 }; touch(); forceBusRemount(); } } }), 'REST'),
        h('input', { class: 'm', type: 'number', step: 'any', min: 0, value: st.weight ?? '', placeholder: '1', 'aria-label': `step ${i + 1} weight`,
          oninput: e => { const v = num(e.target.value); if (v == null) delete steps[i].weight; else steps[i].weight = v; touch(); } }),
        h('button', { type: 'button', class: 'mini', disabled: i === 0, onclick: () => { [steps[i - 1], steps[i]] = [steps[i], steps[i - 1]]; touch(); forceBusRemount(); } }, '▲'),
        h('button', { type: 'button', class: 'mini danger', disabled: steps.length <= 1, onclick: () => { steps.splice(i, 1); touch(); forceBusRemount(); } }, '✕'))
      : chaseStepSliders(st, i, steps)));
    const presetIds = Object.keys(Q.show.presets || {});
    const swatchRow = h('span', { class: 'busswatches' }, CHASE_SWATCHES.map(s => h('button', {
      type: 'button', class: 'buswatch', style: { background: stepCss(s) }, title: `Add ${s.label} step`,
      onclick: () => { steps.push({ intensity: s.intensity, hue: s.hue, sat: s.sat }); touch(); forceBusRemount(); },
    }, s.label)));
    const stepFoot = [
      h('button', { type: 'button', class: 'mini', onclick: () => { steps.push({ intensity: 100, hue: 220, sat: 85 }); touch(); forceBusRemount(); } }, '+ STEP'),
      ...(presetIds.length ? [h('button', { type: 'button', class: 'mini', onclick: () => {
        steps.push({ preset: presetIds[0], intensity: 100 }); touch(); forceBusRemount();
      } }, '+ PALETTE STEP')] : []),
    ];
    return [
      field('QUICK COLOUR', swatchRow, 'tap to append a step (design-board swatches)'),
      field('STEPS', h('div', { class: 'bussteps bussteps-sliders' }, ...rows, ...stepFoot)),
      pctSlider('STEP FADE %', draft.fade ?? 25, v => { draft.fade = v; touch(); }, { min: 0, max: 100 }),
    ];
  }

  // ---- header: name, state, actions (painted in place so typing is not interrupted) ----
  function paintHeader() {
    const box = $('#bushead');
    if (!box || !draft) return;
    const live = selected && liveOf(selected);
    const saved = selected && savedRecipes()[selected];
    box.replaceChildren(...[
      h('b', {}, up(draft.name || selected || 'NEW RECIPE')),
      h('span', { class: 'tag' }, up(draft.kind || 'pulse')),
      live ? h('span', { class: 'tag hit' }, `LIVE ${live.level}%`) : null,
      dirty ? h('span', { class: 'tag live' }, 'UNSAVED') : null,
      h('span', { class: 'sp1' }),
      h('button', { type: 'button', class: 'mini' + (live ? ' on' : ''), disabled: !saved, title: dirty ? 'Fires the saved version (save first to test your changes)' : 'Fire on the FX bus over the look; again fades it out',
        onclick: async () => { const r = await Q.send({ op: 'bus', space: spaceId(), recipe: selected, on: !(live && live.run?.dir !== 'out') }); Q.actionResult('FX BUS TEST', r); } }, live ? 'STOP TEST' : 'TEST'),
      h('button', { type: 'button', class: 'mini', disabled: !dirty || !saved, onclick: () => pick(selected) }, 'REVERT'),
      h('button', { type: 'button', class: 'mini', disabled: !dirty, title: 'Save as a new recipe id (keeps the original template)', onclick: saveAsNew }, 'SAVE AS'),
      h('button', { type: 'button', class: 'act', disabled: !dirty, onclick: save }, 'SAVE')].filter(Boolean));
  }

  function syncTargetsFromField() {
    const inp = $('#bustargets');
    const sum = $('#bustargetsum');
    if (!inp || !draft) return;
    commitTargetField(inp, sum);
  }

  async function fireOnBus() {
    if (!selected || !draft) return;
    syncTargetsFromField();
    if (!resolvedFixtureCount()) return Q.toast('ADD TARGETS FIRST', true);
    if (dirty) return Q.toast('SAVE THE RECIPE FIRST · use SAVE in the header', true);
    if (!savedRecipes()[selected]) return Q.toast('SAVE RECIPE FIRST', true);
    const live = liveOf(selected);
    const on = !(live && live.run?.dir !== 'out');
    const r = await Q.send({ op: 'bus', space: spaceId(), recipe: selected, on });
    Q.actionResult('FX BUS', r);
    if (r.ok) Q.feedback(on ? 'FX BUS · LIVE ON STAGE — STOP ON BUS or TEST again to fade out' : 'FX BUS · FADING OUT');
    paintLive();
  }

  function onStageField() {
    const nFix = resolvedFixtureCount();
    const live = selected && liveOf(selected);
    const canFire = nFix > 0 && !dirty && !!savedRecipes()[selected];
    let hint = 'runs on PLAYBACK over the current look · header TEST fires the saved recipe';
    if (!nFix) hint = 'add targets in the field above · Enter or USE SELECTION to commit';
    else if (dirty) hint = `${nFix} fixture${nFix === 1 ? '' : 's'} in targets · save with header SAVE before firing on the bus`;
    else if (live) hint = 'effect is running on the FX bus over the current look';
    return field('FX BUS', h('button', { type: 'button', class: 'act busfire' + (live ? ' on' : ''),
      disabled: !nFix || (!live && !canFire),
      onclick: fireOnBus }, live ? 'STOP ON BUS' : 'FIRE ON BUS'), hint);
  }

  async function saveAsNew() {
    if (!draft) return;
    syncTargetsFromField();
    syncRateFromDraft();
    let id = `${selected || 'recipe'}-custom`, n = 2;
    while (savedRecipes()[id]) id = `${selected || 'recipe'}-custom-${n++}`;
    const oldSel = selected;
    selected = id;
    const r = await save();
    if (!r.ok) selected = oldSel;
  }

  async function save() {
    if (!draft || !selected) return { ok: false };
    syncTargetsFromField();
    syncRateFromDraft();
    const recipe = cleanDraft({ ...draft, space: draft.space || spaceId() });
    const r = await Q.send({ op: 'recipe', id: selected, recipe });
    message = r.ok ? null : refuseHint(r.message);
    Q.actionResult('SAVE RECIPE', r);
    if (r.ok) { dirty = false; Q.doc = null; pick(selected); }
    else { forceBusRemount(); }
    return r;
  }

  // + NEW RECIPE asks nothing: it opens an unsaved pulse draft with empty targets (operator types or USE SELECTION).
  // The kind comes from the PULSE / WASH / CHASE selector on the form, the name from its NAME field (AC, Dec 11).
  function create() {
    let id = 'new-recipe', n = 2;
    while (savedRecipes()[id]) id = `new-recipe-${n++}`;
    selected = id;
    const seed = structuredClone(NEW_RECIPE.pulse);
    delete seed.targets;
    draft = { name: 'New recipe', space: spaceId(), ...seed, targets: [] };
    dirty = true;
    message = null;
    forceBusRemount();
  }

  async function duplicate() {
    if (!selected || !savedRecipes()[selected]) return;
    const R = savedRecipes()[selected];
    let id = `${selected}-copy`, n = 2;
    while (savedRecipes()[id]) id = `${selected}-copy-${n++}`;
    const r = await Q.send({ op: 'recipe', id, recipe: { ...structuredClone(R), name: `${R.name || selected} copy` } });
    Q.actionResult('DUPLICATE RECIPE', r);
    if (r.ok) { Q.doc = null; pick(id); }
  }

  async function remove() {
    if (!selected) return;
    if (!savedRecipes()[selected]) { pick(null); return; }
    if (!await Q.confirm(`Delete recipe ${up(savedRecipes()[selected].name || selected)}? (UNDO brings it back)`, 'DELETE', true)) return;
    const r = await Q.send({ op: 'recipe', id: selected, recipe: null });
    Q.actionResult('DELETE RECIPE', r);
    if (r.ok) { Q.doc = null; pick(null); }
    else { message = r.message; forceBusRemount(); }
  }

  function previewCells(phaseCycles = null) {
    if (!draft) return { placeholder: true, cap: '', cells: [] };
    const spread = Math.min(100, Math.max(0, Number(draft.spread ?? 0))) / 100;
    const shape = draft.shape ?? 'sine';
    const anim = phaseCycles != null;
    let fixtures = recipeFixtures(draftTargets());
    const placeholder = !fixtures.length;
    if (placeholder) fixtures = Array.from({ length: 24 }, (_, i) => `ex${i}`);
    const n = fixtures.length;
    const order = draft.order ?? 'forward';
    const seed = draft.seed ?? 1;
    const spreadPos = fixtureSpreadPos(fixtures, order, seed);
    const cells = fixtures.slice(0, 64).map((id, i) => {
      let bg = 'var(--p2)';
      const pos = spreadPos[id] ?? i / Math.max(1, n);
      if (draft.kind === 'chase' || washStepped(draft)) {
        const steps = draft.steps || [];
        const dir = draft.direction ?? 'forward';
        const fade = draft.fade ?? 30;
        if (steps.length) {
          const cf = anim ? (phaseCycles - pos * spread) : (pos * spread);
          bg = chasePreviewBg(steps, chasePreviewFrame(steps, dir, seed, cf, fade));
        }
      } else if (draft.kind === 'wash' && hueWash(draft)) {
        const lo = draft.low ?? 200, hi = draft.high ?? 240;
        const sLo = draft.satLow ?? 85, sHi = draft.satHigh ?? 85;
        let t;
        if (anim) {
          const cf = phaseCycles - pos * spread;
          t = previewShapeAt(shape, previewFrac(cf));
        } else {
          const along = n <= 1 ? 0.5 : pos;
          t = spread > 0 ? (0.5 + 0.5 * Math.sin(pos * spread * Math.PI * 2)) : along;
        }
        const hue = lerpHue(lo, hi, t);
        const sat = Math.round(sLo + (sHi - sLo) * t);
        bg = `hsl(${hue} ${sat}% 55%)`;
      } else if (draft.kind === 'wash' && draft.set) {
        bg = stepCss(draft.set);
      } else if (draft.kind === 'pulse') {
        const lo = draft.low ?? 0, hi = draft.high ?? 100;
        let t;
        if (anim) {
          const cf = phaseCycles - pos * spread;
          t = previewShapeAt(shape, previewFrac(cf));
        } else {
          t = 0.5 + 0.5 * Math.sin(pos * spread * Math.PI * 2);
        }
        const v = draft.size != null
          ? lo + draft.size * (2 * t - 1)
          : lo + (hi - lo) * t;
        if ((draft.param || 'intensity') === 'hue') bg = `hsl(${v} 85% 55%)`;
        else bg = `hsl(0 0% ${Math.min(100, Math.max(0, v)) * 0.45}%)`;
      }
      return { bg, title: placeholder ? '' : (Q.chNo?.(id) || id), ph: placeholder };
    });
    const hz = draftRateHz();
    const rateWord = draft.rate != null ? `${draft.rate} Hz`
      : draft.bpm != null ? `${draft.bpm} BPM`
        : draft.period != null ? `${draft.period} s period` : `${hz.toFixed(3)} Hz`;
    const spreadPct = Math.round(spread * 100);
    let cap = placeholder
      ? 'example 24 fixtures — assign targets to match your rig'
      : `${fixtures.length} fixture${fixtures.length === 1 ? '' : 's'}, spread ${spreadPct}%`;
    if (draft.kind === 'chase' || washStepped(draft)) {
      const n = (draft.steps || []).length;
      cap += ` · ${n} step${n === 1 ? '' : 's'} · ${up(draft.direction ?? 'forward')}`;
      if (n < 3) cap += ' · bounce needs 3+ colours';
    }
    if (anim) cap += ` · simulating ${rateWord}`;
    return { placeholder, cap, cells };
  }

  function paintPreview(phaseCycles = null) {
    const wrap = document.querySelector('.buspreview');
    if (!wrap || !draft) return;
    const cycles = phaseCycles != null ? phaseCycles
      : (previewAnimId != null ? (performance.now() - previewAnimStart) / 1000 * draftRateHz() : null);
    const { cap, cells } = previewCells(cycles);
    const hint = wrap.closest('.busfield')?.querySelector('.busfield-hint');
    wrap.setAttribute('aria-label', `Preview ${cap}`);
    wrap.replaceChildren(...cells.map(c => h('span', { class: 'busprevcell' + (c.ph ? ' ph' : ''), style: { background: c.bg }, title: c.title })));
    if (hint) hint.textContent = cap;
  }

  function previewField() {
    const playing = previewAnimId != null;
    const { cap, cells } = previewCells();
    return field('PREVIEW',
      h('div', { class: 'buspreview-wrap' },
        h('button', { type: 'button', class: 'mini busprevplay' + (playing ? ' on' : ''), id: 'busprevplay',
          onclick: togglePreviewAnim }, playing ? 'STOP PREVIEW' : 'PLAY PREVIEW'),
        h('div', { class: 'buspreview', role: 'img', 'aria-label': `Preview ${cap}` },
          ...cells.map(c => h('span', { class: 'busprevcell' + (c.ph ? ' ph' : ''), style: { background: c.bg }, title: c.title })))),
      'static strip shows start→end · PLAY uses rate, spread, and shape like the bus');
  }

  function editor() {
    if (!draft) return h('section', { class: 'busedit' }, h('div', { class: 'dim m pad' }, inSpace().length ? 'PICK A RECIPE, OR + NEW RECIPE' : 'NO RECIPES IN THIS SPACE YET · + NEW RECIPE'));
    draft.kind ||= 'pulse';
    const kindSeg = h('span', { class: 'seg', id: 'buskind' }, KINDS.map(([k, l]) => h('button', { type: 'button', class: draft.kind === k ? 'sel' : '',
      onclick: () => applyKindSwitch(k) }, l)));
    const head = h('div', { class: 'bushead', id: 'bushead' });
    const section = h('section', { class: 'busedit' },
      head,
      message ? h('div', { class: 'busmsg bad m', role: 'alert' }, message) : null,
      h('div', { class: 'busgrid' },
        field('NAME', text('name', { ph: 'Recipe name' })),
        field('KIND', kindSeg),
        targetsField(),
        ...(draft.kind === 'pulse' ? pulseFields() : draft.kind === 'wash' ? washFields() : chaseFields()),
        ...motionFields(),
        field('IN s', number('in', { min: 0, ph: '0' })),
        field('OUT s', number('out', { min: 0, ph: '0' })),
        field('MERGE', select('merge', [['auto', draft.kind === 'pulse' ? 'AUTO (HTP)' : 'AUTO (LTP)'], ['htp', 'HTP · intensity only adds'], ['ltp', 'LTP · latest wins']], { dflt: 'auto' })),
        field('PRIORITY', number('priority', { ph: '0' })),
        field('EXCLUSIVE', text('exclusive', { ph: 'group name' }), 'firing one stops the others with the same name'),
        field('ON TAKE', h('label', { class: 'busrow' }, h('input', { type: 'checkbox', checked: !!draft.stopOnTake, onchange: e => { draft.stopOnTake = e.target.checked; touch(); } }), 'STOP ON TAKE'),
          'off: the FX bus keeps painting over the next look')),
      previewField(),
      onStageField(),
      h('div', { class: 'busfoot' },
        h('span', { class: 'dim m' }, `ID ${selected}${draft.space ? ` · ${up(draft.space)}` : ''}`),
        h('span', { class: 'sp1' }),
        h('button', { type: 'button', class: 'mini', disabled: !savedRecipes()[selected], onclick: duplicate }, 'DUPLICATE'),
        h('button', { type: 'button', class: 'mini danger', onclick: remove }, savedRecipes()[selected] ? 'DELETE' : 'DISCARD')));
    Q.watchForm({ id: 'busrecipe', label: `RECIPE ${up(draft.name || selected)}`, scope: section, bar: head, compact: true,
      save, dirty: () => dirty, discard: () => { dirty = false; message = null; draft = savedRecipes()[selected] ? structuredClone(savedRecipes()[selected]) : null; if (!draft) selected = null; sig = ''; } });
    return section;
  }

  const starterRecipeId = (baseId, sid) => {
    const spaces = Object.keys(Q.show.spaces || {}).filter(id => !id.startsWith('_'));
    return spaces.length > 1 ? `${sid}__${baseId}` : baseId;
  };

  async function seedStarters() {
    const sid = spaceId();
    if (!sid) return;
    const bag = starterRecipesForSpace(sid);
    let n = 0;
    for (const [baseId, recipe] of Object.entries(bag)) {
      const id = starterRecipeId(baseId, sid);
      if (savedRecipes()[id]) continue;
      const r = await Q.send({ op: 'recipe', id, recipe });
      if (!r.ok) { message = r.message; Q.actionResult('STARTER RECIPES', r); forceBusRemount(); return; }
      n++;
    }
    if (!n) { Q.toast('STARTERS ALREADY IN THIS SHOW'); return; }
    Q.doc = null;
    await loadDoc();
    Q.toast(`ADDED ${n} STARTER RECIPE${n === 1 ? '' : 'S'}`);
    sig = '';
    Q.render();
  }

  function library() {
    const list = inSpace().sort(([, a], [, b]) => String(a.name || '').localeCompare(String(b.name || '')));
    const sid = spaceId() || 'main';
    const missingStarters = Object.keys(starterRecipesForSpace(sid)).some(baseId => !savedRecipes()[starterRecipeId(baseId, sid)]);
    return h('aside', { class: 'buslib' },
      h('div', { class: 'k' }, `RECIPES · ${up(Q.spaceOf()?.name)}`),
      h('div', { class: 'buslist', id: 'buslist' }, ...list.map(([id, R]) =>
        h('button', { type: 'button', class: 'busitem' + (id === selected ? ' sel' : ''), 'data-recipe': id,
          onclick: () => { if (id !== selected) Q.leaving(() => pick(id)); },
          // Right-click / long press: open the recipe, then the editor's own DUPLICATE / DELETE (also in its footer).
          ...Q.contextMenu(() => {
            const then = fn => () => Q.leaving(() => { if (id !== selected) pick(id); return fn?.(); });
            return [
              { label: 'OPEN', run: then() },
              { label: 'DUPLICATE', run: then(duplicate) },
              { label: 'DELETE…', danger: true, run: then(remove) },
            ];
          }) },
          h('span', { class: 'name' }, up(R.name || id)),
          h('span', { class: 'tag' }, up(R.kind || 'pulse')),
          h('span', { class: 'live' }, ''))),
        ...(list.length ? [] : [h('div', { class: 'dim m' }, 'NONE YET — ADD STARTERS OR + NEW')])),
      missingStarters ? h('button', { type: 'button', class: 'mini busseed', onclick: () => Q.leaving(seedStarters) }, 'ADD STARTER RECIPES') : null,
      h('button', { type: 'button', class: 'talnew', onclick: () => Q.leaving(create) }, '+ NEW RECIPE'));
  }

  function paintLive() {
    for (const b of document.querySelectorAll('#buslist .busitem')) {
      const live = liveOf(b.dataset.recipe);
      const tag = b.querySelector('.live');
      if (tag) { tag.textContent = live ? `LIVE ${live.level}%` : ''; tag.className = 'live' + (live ? ' tag hit' : ''); }
    }
    paintHeader();
  }

  let busPageHost = null;
  Q.addPage('bus', {
    mount(root) {
      busPageHost = root;
      root.append(h('div', { class: 'buspage', id: 'buspage' }));
      root.addEventListener('mousedown', onBusPointerDown, true);
      sig = ''; if (!doc()) loadDoc();
    },
    leave() {
      stopPreviewAnim();
      busPageHost?.removeEventListener('mousedown', onBusPointerDown, true);
      busPageHost = null;
      sig = '';
    },
    render() {
      const box = $('#buspage'); if (!box) return;
      if (!doc()) { if (!loading) loadDoc(); box.replaceChildren(h('div', { class: 'dim m pad' }, 'LOADING…')); return; }
      if (selected && !savedRecipes()[selected] && !dirty) { selected = null; draft = null; }
      if (draft && draft.space && draft.space !== spaceId()) { selected = null; draft = null; dirty = false; }
      if (selected && !draft && savedRecipes()[selected]) draft = structuredClone(savedRecipes()[selected]);
      // Structural key only — motion/colour/dirty/wash STYLE update in place (touch / paint*) so scroll is kept.
      // Wash STYLE tab changes call forceBusRemount(); do not key on wash mode here (colour picker blur used to flip panes).
      const want = `${Q.show.seq}|${spaceId()}|${selected}|${!!draft}|${draft?.kind || ''}|${inSpace().map(([id, R]) => `${id}:${R.name}:${R.kind}`).join(',')}`;
      if (want !== sig) {
        const scrollTop = busScrollEl()?.scrollTop ?? 0;
        stopPreviewAnim();
        sig = want;
        box.replaceChildren(library(), editor());
        restoreBusScroll(scrollTop);
      }
      paintLive();
    },
  });
})();
