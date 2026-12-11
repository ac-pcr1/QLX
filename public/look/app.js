// QLX web UI (milestone 4): the shell for the look engine's panel. Top bar with RUN / EDIT / SETUP, the page, and
// one command line at the bottom of every page. Built on the v2 panel's pieces (core.css, the command bar, boards)
// but talks to the look server (src/look/server.js).
//
// One command set: every button sends a typed command (POST /api/command) and every typed line goes through the
// same parser as the terminal CLI (POST /api/cmd). The server prints each command back as the line it stands for,
// and the bar shows it, so a button reads the same as typing it.
//
// RUN: PLAYBACK, STAGE, DECK. Typing on RUN pages goes into MANUAL.
// EDIT: PROGRAMMER, LIBRARY (looks, overlays, FX), GROUPS, PALETTES, STAGE. Typing goes into the PROGRAMMER.
// SETUP (the shared Setup PIN): CONFIG, TRIGGERS, TSL, PATCH. Nothing else asks for the PIN.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'value') el.value = v;
      else if (v === true) el.setAttribute(k, '');
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
    return el;
  };
  const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };
  const session = { get(k) { try { return sessionStorage.getItem(k); } catch { return null; } }, set(k, v) { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch {} } };
  // A tab keeps its own command line on the server (selection, open look, history), keyed by this id.
  let client = session.get('qlx.client');
  if (!client) { client = Math.random().toString(36).slice(2, 12); session.set('qlx.client', client); }

  const Q = {
    $, h, store, client,
    show: null, state: null, connected: false, levels: {}, levelsStage: false,
    mode: session.get('qlx.mode') || (/\/setup\/?$/.test(location.pathname) ? 'setup' : 'run'),
    page: null, setupKey: session.get('qlx.setup'), setupOk: false,
    space: store.get('qlx.space'),
    // Last space a command actually ran against. Changing the STUDIO select before Enter
    // lights the control until the next line commits it (or the user picks this space again).
    spaceCommitted: store.get('qlx.space'),
    bar: null,
    pages: {},
  };
  window.QLX = Q;
  // Tablets and phones (AC, Dec 6). touch: a finger, not a mouse (bigger targets in touch.css, no focus that pops
  // the on-screen keyboard unasked). phone: a phone-size screen, which gets the small PLAYBACK view in phone.js
  // instead of the full panel. Both follow the screen live (rotate a phone to landscape and it stays a phone).
  const mqTouch = matchMedia('(pointer: coarse)'), mqPhone = matchMedia('(max-width: 599px), (max-height: 499px) and (pointer: coarse)');
  Q.touch = mqTouch.matches; Q.phone = mqPhone.matches;
  mqTouch.addEventListener?.('change', () => { Q.touch = mqTouch.matches; });
  mqPhone.addEventListener?.('change', () => { if (Q.phone !== mqPhone.matches) { Q.phone = mqPhone.matches; built = false; Q.render(true); } });
  // The on-screen keyboard: --kb is how much of the window it covers, so the command bar (position: fixed) sits on
  // top of it and the page above shrinks to fit. iOS keeps the layout viewport full height and only shrinks the
  // visual viewport, so this is where the keyboard shows up there; Android with interactive-widget=resizes-content
  // shrinks the layout instead and --kb stays 0.
  const vv = window.visualViewport;
  if (vv) {
    const kb = () => {
      const covered = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
      document.documentElement.style.setProperty('--kb', `${covered > 80 ? covered : 0}px`);
    };
    vv.addEventListener('resize', kb); vv.addEventListener('scroll', kb); kb();
  }
  Q.addPage = (id, def) => { Q.pages[id] = { id, ...def }; };
  // Page examples feed the autocomplete list above the bar. The field itself only says COMMAND. F1 is help.
  // Page examples for chips: runnable stems only (no `name` / `n` placeholders — those come from nameHints).
  const PAGE_HINT = {
    playback: 'TAKE LOOK · RELEASE · RELEASE FX', stage: 'TAKE LOOK', deck: 'TAKE LOOK',
    programmer: 'CH 101 THRU 110 AT 50 · GROUP AT FULL', library: 'RECORD LOOK · TAKE LOOK',
    talent: 'TALENT',
    groups: 'GROUP · RECORD GROUP', palettes: 'CP · IP · PRESET · RECORD CP',
    redundancy: 'SIMULATE A→B · BREAK BEFORE MAKE',
  };
  Q.pageHint = () => Q.page === 'library' && Q.pages.library?.channelTarget() ? 'DELETE CHANNEL …' : 'COMMAND';
  Q.hints = line => {
    const page = (PAGE_HINT[Q.page] || '').split(' · ').map(s => s.trim()).filter(Boolean);
    const q = String(line || '').trim().toUpperCase();
    if (!q) return page;
    return page.filter(s => s.toUpperCase().startsWith(q));
  };
  // CLI name token: parser match uses norm() (strip non-alphanumerics). Multi-word display names
  // like "Afternoon 2" / "Weekend Morning" must autofill as Afternoon2 / WeekendMorning — a bare
  // space splits tokens (TAKE LOOK Afternoon 2 → UNRECOGNIZED 2).
  Q.cliName = name => String(name ?? '').replace(/[^a-zA-Z0-9]+/g, '');
  // Panel prefs (TOOLS > SETTINGS). USER is this browser (localStorage); APP is the server's default for every
  // tablet (/api/settings, Setup PIN to change). A USER value wins; with none, the APP value applies.
  Q.appSettings = { cmdChips: true, chipPrefix: 40, popupOpacity: 100, wheelFine: false, cmdPanel: false };
  Q.appSettingDefs = null;
  const storedInt = (key, min, max) => {
    const raw = store.get(key);
    if (raw == null || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : null;
  };
  const storedBool = key => { const raw = store.get(key); return raw === '1' ? true : raw === '0' ? false : null; };
  Q.USER_PREFS = {
    cmdChips: 'qlx.cmdchips', chipPrefix: 'qlx.cmdchips.prefix', popupOpacity: 'qlx.popup.opacity', wheelFine: 'qlx.prog.fine',
    cmdPanel: 'qlx.cmdpanel',
  };
  Q.userPrefSet = key => store.get(Q.USER_PREFS[key]) != null;
  Q.cmdChipsOn = () => storedBool('qlx.cmdchips') ?? Q.appSettings.cmdChips;
  Q.cmdChipsPrefix = () => storedInt('qlx.cmdchips.prefix', 15, 100) ?? Q.appSettings.chipPrefix;
  Q.popupOpacity = () => storedInt('qlx.popup.opacity', 50, 100) ?? Q.appSettings.popupOpacity;
  Q.progFine = () => storedBool('qlx.prog.fine') ?? Q.appSettings.wheelFine;
  Q.cmdPanelOn = () => storedBool('qlx.cmdpanel') ?? Q.appSettings.cmdPanel;
  // The details open to the right of the line, so the chevron points the way they come from or go.
  const cmdMoreMark = on => (on ? '›' : '‹');
  const cmdMoreTitle = on => `${on ? 'Hide' : 'Show'} command details: SEL, RECENT, DOES and NEXT`;
  Q.applyCmdChipStyle = () => {
    const root = document.documentElement;
    root.style.setProperty('--cmdac-prefix', String(Q.cmdChipsPrefix() / 100));
    root.style.setProperty('--pop', `${Q.popupOpacity()}%`);
    root.dataset.cmdchips = Q.cmdChipsOn() ? 'on' : 'off';
    const panelOn = Q.cmdPanelOn();
    root.dataset.cmdpanel = panelOn ? 'on' : 'off';
    const more = document.getElementById('cmdmore');
    if (more) { more.textContent = cmdMoreMark(panelOn); more.title = cmdMoreTitle(panelOn); more.setAttribute('aria-pressed', String(panelOn)); }
  };
  // The details beside the command line (SEL, RECENT, DOES, NEXT): off is the simple bar. The ‹ on the bar and
  // TOOLS > SETTINGS both set this browser's choice.
  Q.setCmdPanelOn = on => {
    store.set('qlx.cmdpanel', on ? '1' : '0');
    Q.applyCmdChipStyle();
    Q.feedback(`COMMAND DETAILS · ${on ? 'MORE' : 'SIMPLE'}`);
    Q.render?.();
  };
  Q.setPopupOpacity = pct => {
    const n = Number(pct);
    const v = Number.isFinite(n) ? Math.min(100, Math.max(50, Math.round(n))) : 100;
    store.set('qlx.popup.opacity', String(v));
    Q.applyCmdChipStyle();
    Q.feedback(`POPUP OPACITY · ${v}%`);
  };
  // Back to the APP value for one USER pref.
  Q.resetUserPref = key => {
    store.set(Q.USER_PREFS[key], null);
    Q.applyCmdChipStyle();
    document.dispatchEvent(new Event('qlx-cmdchips'));
  };
  Q.loadAppSettings = async () => {
    const r = await Q.call('GET', '/api/settings').catch(() => null);
    if (!r?.ok) return r;
    Q.appSettings = { ...Q.appSettings, ...r.settings };
    Q.appSettingDefs = r.defs || Q.appSettingDefs;
    Q.applyCmdChipStyle();
    return r;
  };
  Q.setCmdChipsOn = on => {
    store.set('qlx.cmdchips', on ? '1' : '0');
    Q.applyCmdChipStyle();
    Q.feedback(`COMMAND CHIPS · ${on ? 'ON' : 'OFF'}`);
    document.dispatchEvent(new Event('qlx-cmdchips'));
  };
  Q.setCmdChipsPrefix = pct => {
    const n = Number(pct);
    const v = Number.isFinite(n) ? Math.min(100, Math.max(15, Math.round(n))) : 40;
    store.set('qlx.cmdchips.prefix', String(v));
    Q.applyCmdChipStyle();
    Q.feedback(`CHIP PREFIX FADE · ${v}%`);
    document.dispatchEvent(new Event('qlx-cmdchips'));
  };
  // Name completions for the command bar: TAKE LOOK da → TAKE LOOK DAY, CP wa → CP warm-key, TALENT desk …
  Q.nameHints = line => {
    const show = Q.show; if (!show) return [];
    const raw = String(line || '');
    const m = raw.match(/^(.*?)([^\s"]*)$/);
    if (!m) return [];
    const prefix = m[1], frag = m[2];
    if (!frag && !prefix.trim()) return [];
    const up = frag.toUpperCase();
    // Prefer the bar's home space (matches the STUDIO select) then the session space.
    const space = Q.bar?.space || Q.space || show.spaces?.[0]?.id;
    const out = [];
    const push = (line, sug) => {
      if (String(line).toUpperCase() === raw.trim().toUpperCase()) return;
      out.push({ line, prefix, sug: sug ?? line.slice(prefix.length) });
    };
    const names = (bag, sp) => {
      const entries = Object.entries(bag || {});
      const local = entries.filter(([, o]) => !sp || o.space === sp).map(([, o]) => o.name || o.id).filter(Boolean);
      // TAKE LOOK MO must still offer Morning if the home-space filter missed (stale Q.space, etc.).
      if (local.length || !sp) return local;
      return entries.map(([, o]) => o.name || o.id).filter(Boolean);
    };
    const presetNames = kind => Object.entries(show.presets || {})
      .filter(([, P]) => !kind || P.palette === kind)
      .map(([, P]) => P.name || String(P.number ?? ''))
      .filter(Boolean);
    const talentNames = () => Object.entries(show.talent || {})
      .filter(([id, P]) => !id.startsWith('_') && !P.archived)
      .flatMap(([, P]) => [P.name, P.short].filter(Boolean));
    const triggerKeys = () => {
      const t = show.triggers || {};
      return [...Object.keys(t.rosstalk || {}), ...Object.keys(t.gpi || {}).map(k => `GPI ${k}`),
        ...Object.keys(t.closures || {}).map(k => `CLOSURE ${k}`)];
    };
    const head = prefix.trimEnd().toUpperCase();
    const last = head.split(/\s+/).filter(Boolean).at(-1) || '';
    const cap = () => (innerWidth < 700 || innerHeight < 700 ? 5 : 8);
    const nameMatch = name => {
      if (!up) return true;
      const uName = String(name).toUpperCase();
      const uCli = Q.cliName(name).toUpperCase();
      return uName.startsWith(up) || uCli.startsWith(up) || uName.replace(/\s+/g, ' ').startsWith(up);
    };
    const fillAfter = list => {
      for (const name of list) {
        if (!nameMatch(name)) continue;
        // Fill the CLI-safe realname; show the friendly name in the chip.
        push(`${prefix}${Q.cliName(name)}`, String(name));
        if (out.length >= cap()) break;
      }
    };
    // TAKE / TAKE LOOK / trailing LOOK: offer look names (Morning for MO).
    // When the open word is still "LOOK" (TAKE LOOK…), treat it as the LOOK keyword, not a look name.
    const lookCtx = /^(TAKE(\s+LOOK)?\s+)?$/i.test(prefix) || last === 'LOOK'
      || (last === 'TAKE' && (!up || up === 'LOOK' || 'LOOK'.startsWith(up)));
    if (lookCtx) fillAfter(names(show.looks, space));
    else if (last === 'OVERLAY') fillAfter(names(show.overlays, space));
    else if (last === 'FX') fillAfter(names(show.fx, space));
    else if (/^(TAKE|RELEASE|RATE|STOP)\s+$/i.test(prefix) && /^FX$/i.test(frag)) {
      // RELEASE FX / TAKE FX just completed: offer show FX names as RELEASE FX pulse (not [name]).
      for (const name of names(show.fx, space)) {
        if (!nameMatch(name)) continue;
        push(`${prefix}FX ${Q.cliName(name)}`, String(name));
        if (out.length >= cap()) break;
      }
    }
    else if (last === 'FIX') {
      // The id goes on the line (FIX win-1): labels like "Key 700x" are not one token.
      const fixtures = Object.entries(show.fixtures || {});
      const local = fixtures.filter(([, F]) => F.space === space);
      for (const [id, F] of local.length ? local : fixtures) {
        if (up && !id.toUpperCase().startsWith(up) && !nameMatch(F.label || '')) continue;
        push(`${prefix}${id}`, F.label && F.label !== id ? `${id} · ${F.label}` : id);
        if (out.length >= cap()) break;
      }
    }
    else if (last === 'GROUP') fillAfter(names(show.groups));
    else if (last === 'SPACE') fillAfter(show.spaces.map(S => S.name || S.id));
    else if (last === 'CP') fillAfter(presetNames('color'));
    else if (last === 'IP') fillAfter(presetNames('intensity'));
    else if (last === 'PR' || last === 'PRESET') fillAfter(presetNames('all'));
    else if (last === 'PALETTE') fillAfter(presetNames());
    else if (last === 'TALENT') {
      const pos = show.spaces.find(S => S.id === space)?.talentPositions || {};
      const desks = Object.entries(pos).map(([id, p]) => p?.name || id).filter(Boolean);
      fillAfter(desks.length ? desks : talentNames());
    }
    else if (head.split(/\s+/).filter(Boolean).at(-2) === 'TALENT') {
      // TALENT <desk> <person|NONE>
      fillAfter([...talentNames(), 'NONE']);
    }
    else if (last === 'TRIGGER' || last === 'ROSSTALK') fillAfter(triggerKeys());
    else if (/^(RECORD|LABEL|COPY|MOVE|DELETE)\s+LOOK$/i.test(head)) fillAfter(names(show.looks, space));
    else if (/^(RECORD|LABEL|COPY|MOVE|DELETE)\s+(CP|IP|PR|PRESET|PALETTE)$/i.test(head)) {
      const kind = last === 'CP' ? 'color' : last === 'IP' ? 'intensity' : last === 'PR' || last === 'PRESET' ? 'all' : null;
      fillAfter(kind ? presetNames(kind) : presetNames());
    }
    else if (!head && up) {
      // Bare look / palette / talent name: offer the matching typed forms.
      for (const name of names(show.looks, space)) {
        if (!nameMatch(name)) continue;
        push(`TAKE LOOK ${Q.cliName(name)}`, String(name));
        if (out.length >= cap()) break;
      }
      for (const name of presetNames('color')) {
        if (out.length >= cap()) break;
        if (!nameMatch(name)) continue;
        push(`CP ${Q.cliName(name)}`, String(name));
      }
      for (const name of talentNames()) {
        if (out.length >= cap()) break;
        if (!nameMatch(name)) continue;
        push(`TALENT ${Q.cliName(name)}`, String(name));
      }
    }
    return out;
  };
  const NAV = {
    run: [['playback', 'PLAYBACK'], ['stage', 'STAGE'], ['deck', 'DECK']],
    edit: [['programmer', 'PROGRAMMER'], ['library', 'PLAYBACK'], ['talent', 'TALENT'], ['groups', 'GROUPS'], ['palettes', 'PALETTES'], ['bus', 'FX BUS'], ['stage', 'STAGE']],
    setup: [['config', 'CONFIG'], ['triggers', 'TRIGGERS'], ['tsl', 'TSL'], ['patch', 'PATCH'], ['kiosks', 'KIOSKS'], ['decks', 'DECKS'], ['show', 'SHOW']],
  };
  // Only mode pages are remembered. About, Diagnostics and Redundancy are side trips.
  // Phone EDIT keeps PROGRAMMER + PLAYBACK in the bottom nav; Talent and the rest stay on Views.
  const phoneEditNav = NAV.edit.slice(0, 2);
  const isModePage = (mode, id) => (Q.phone && mode === 'edit' ? phoneEditNav : NAV[mode]).some(([page]) => page === id);
  const pageFor = mode => {
    const id = session.get(`qlx.page.${mode}`);
    return isModePage(mode, id) ? id : NAV[mode][0][0];
  };
  Q.page = pageFor(Q.mode);

  // ---------- server ----------
  // SETTINGS > USER > OPERATOR NAME: who this tablet is in the Trigger Log. A label, not a login.
  Q.operator = () => store.get('qlx.operator') || '';
  Q.setOperator = name => {
    const clean = String(name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
    store.set('qlx.operator', clean || null);
    Q.feedback(clean ? `OPERATOR · ${clean.toUpperCase()}` : 'OPERATOR NAME CLEARED');
  };
  Q.call = async (method, path, body) => {
    const operator = Q.operator();
    const r = await fetch(path, { method, headers: { 'content-type': 'application/json', 'x-qlx-mode': Q.mode,
      ...(operator ? { 'x-qlx-operator': encodeURIComponent(operator) } : {}), ...(Q.setupKey ? { 'x-qlx-setup': Q.setupKey } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const out = await r.json().catch(() => ({ ok: false, message: `HTTP ${r.status}` }));
    if (r.status === 403 && out.setup === false && Q.setupOk) Q.lock('SETUP LOCKED: UNLOCK AGAIN');
    return out;
  };
  // Structured control commands use the server's canonical print path, just like typed commands.
  Q.send = async (cmds, { quiet = false } = {}) => {
    const list = Array.isArray(cmds) ? cmds : [cmds], k = tapKey;
    const r = await Q.call('POST', '/api/command', { cmds: list, by: 'panel', mode: Q.mode, space: Q.space });
    if (k) mark(k, r.ok === false ? 'bad' : 'sent', r.ok === false ? 1200 : 600);
    if (!quiet || r.ok === false) Q.showResult(r.echo || '', r);
    if (r.ok) flushRemount();
    return r;
  };

  // ---- Button feedback (AC, Dec 6) ----
  // Many touch screens give nothing back on a tap. Every playback button does: TAP the moment it's pressed, SENT
  // when the engine took it (red with the reason when it refused), a fill across the button for as long as its
  // fade runs (a 3 s fade fills over 3 s), then DONE. A button names what it shows with data-run="key key…":
  // fade:<space>, via:take|back|release:<space>, ov:<space>:<overlay>, fx:<space>:<fx>.
  Q.runs = new Map();                    // key -> { end (performance.now), ms, dir }
  const marks = new Map();               // key -> { cls: sent | bad | done, until }
  let tapKey = null, decoTimer = null;
  const mark = (k, cls, ms) => { marks.set(k, { cls, until: performance.now() + ms }); decorate(); };
  Q.trackRuns = state => {
    const t = performance.now(), seen = new Set();
    const put = (k, r) => {
      if (!r) return;
      seen.add(k);
      const old = Q.runs.get(k), end = t + r.left;
      // Keep the end it had unless it moved for real (a new fade), so the fill doesn't jitter with each update.
      Q.runs.set(k, old && old.ms === r.ms && old.dir === r.dir && Math.abs(old.end - end) < 200 ? old : { end, ms: r.ms, dir: r.dir });
    };
    for (const [sid, st] of Object.entries(state?.spaces || {})) {
      put(`fade:${sid}`, st.fade);
      if (st.fade) put(`via:${st.fade.via}:${sid}`, st.fade);
      for (const o of st.overlays || []) put(`ov:${sid}:${o.overlay}`, o.run);
      for (const o of st.fx || []) put(`fx:${sid}:${o.fx}`, o.run);
    }
    // Gone before its end: cut short (another TAKE, toggled back): no DONE for it.
    for (const [k, r] of Q.runs) if (!seen.has(k) && r.end - t > 250) Q.runs.delete(k);
    decorate();
  };
  function decorate() {
    const t = performance.now();
    for (const [k, r] of Q.runs) if (r.end <= t) { Q.runs.delete(k); marks.set(k, { cls: 'done', until: t + 700 }); }
    for (const [k, m] of marks) if (m.until <= t) marks.delete(k);
    for (const el of document.querySelectorAll('[data-run]')) {
      const keys = el.dataset.run.split(' ').filter(Boolean);
      const rk = keys.find(k => Q.runs.has(k)), r = rk && Q.runs.get(rk), id = r ? `${rk}@${Math.round(r.end)}` : '';
      if (el.dataset.runid !== id) {
        el.dataset.runid = id;
        el.classList.remove('running', 'runout');
        if (r) {
          el.style.setProperty('--run-ms', `${r.ms}ms`);
          el.style.setProperty('--run-at', `${-Math.max(0, r.ms - (r.end - t))}ms`);
          void el.offsetWidth;                 // restart the fill from where this fade is now
          el.classList.add('running');
          el.classList.toggle('runout', r.dir === 'out');
        }
      }
      const m = keys.map(k => marks.get(k)).find(Boolean);
      for (const c of ['sent', 'bad', 'done']) el.classList.toggle(c, m?.cls === c);
    }
    clearTimeout(decoTimer); decoTimer = null;
    if (Q.runs.size || marks.size) decoTimer = setTimeout(decorate, 100);
  }
  Q.decorate = decorate;
  document.addEventListener('pointerdown', e => {
    const b = e.target.closest?.('button'); if (!b || b.disabled) return;
    b.classList.add('tap'); setTimeout(() => b.classList.remove('tap'), 180);
  }, true);
  document.addEventListener('click', e => {
    const b = e.target.closest?.('[data-run]');
    tapKey = b ? b.dataset.run.split(' ')[0] : null;
    setTimeout(() => { tapKey = null; }, 0);
  }, true);
  // Run a typed line on this tab's command line (EDIT pages type into the PROGRAMMER, RUN pages into MANUAL).
  let barQueue = Promise.resolve();
  // Build the body when the queued request runs so a later room change is not overwritten by a stale space.
  const barRequest = (fields = {}, shouldSend = () => true) => {
    const wantSpace = () => ('space' in fields ? fields.space : Q.space) || undefined;
    const request = barQueue.then(() => {
      if (!shouldSend()) return null;
      const body = { client, mode: Q.mode === 'run' ? 'run' : 'edit', space: Q.space || undefined, ...fields };
      return Q.call('POST', '/api/cmd', body).then(r => ({ r, sentSpace: body.space, want: wantSpace() }));
    });
    barQueue = request.catch(() => {});
    return request;
  };
  const applyBar = (r, sentSpace) => {
    if (!r?.bar) return;
    // Ignore a response that still names an older home space after the selector moved on.
    if (sentSpace && Q.space && sentSpace !== Q.space && r.bar.space === sentSpace) return;
    Q.bar = r.bar;
  };
  Q.line = async (line, extra = {}, { quiet = false, shouldSend } = {}) => {
    const space = Q.space;
    // Pin the home space at Enter so a later room change does not retarget this line, and a late
    // response cannot drag the selector back.
    const packed = await barRequest({ space, line, ...extra }, shouldSend);
    if (!packed) return null;
    const { r, sentSpace } = packed;
    applyBar(r, sentSpace);
    if (r.recall != null) { const i = $('#cmd input'); if (i) { i.value = r.recall; i.dispatchEvent(new Event('input')); i.focus(); } return r; }
    if (r.help) Q.help?.(r.topic || '');
    if (!quiet || r.ok === false) Q.showResult(r.echo ?? line, r.help ? { ...r, message: 'HELP' } : r);
    renderQuestion(r.ask);
    if (Q.space === space && r.bar?.space && r.bar.space !== space) Q.setSpace(r.bar.space, false);
    if (r.opened && r.bar?.space === Q.space) Q.pages.library?.onOpen(r.opened);
    // A run clears the "space changed" highlight — null op until the select moves again.
    Q.spaceCommitted = Q.space;
    Q.render();
    return r;
  };
  Q.parse = (line, opts = {}) => Q.call('POST', '/api/parse', { line, space: Q.space, ...opts });
  Q.syncBar = async fields => {
    const packed = await barRequest(fields);
    if (!packed) return null;
    applyBar(packed.r, packed.sentSpace);
    if (packed.r?.bar && !(packed.sentSpace && Q.space && packed.sentSpace !== Q.space)) Q.render();
    return packed.r;
  };
  let latestLibrarySelection;
  Q.syncLibrarySelection = async (librarySelection, { expectedOpen, expectedShow, isCurrent }) => {
    const token = latestLibrarySelection = {};
    const current = () => token === latestLibrarySelection && isCurrent();
    const input = $('#cmdline');
    if (input?.value && input.value === Q.posted) {
      input.value = '';
      input.dispatchEvent(new Event('input'));
    }
    try {
      const packed = await barRequest({ mode: undefined, space: undefined, librarySelection, expectedOpen, expectedShow }, current);
      if (!packed || !current()) return;
      const { r, sentSpace } = packed;
      applyBar(r, sentSpace);
      if (r.bar) Q.render();
      if (r.ok) Q.feedback(`LIBRARY SELECTION · ${r.bar?.selection || 'CLEARED'}`);
      else { Q.actionResult('LIBRARY SELECTION', r); Q.toast(r.message || 'COULD NOT SELECT CHANNELS', true); }
    } catch {
      if (current()) {
        Q.feedback('LIBRARY SELECTION · CONNECTION ERROR', true);
        Q.toast('COULD NOT SELECT CHANNELS — CHECK CONNECTION', true);
      }
    }
  };
  Q.setSpace = (id, sync = true, announce = sync) => {
    const next = String(id || '');
    if (!next || (Q.show && !Q.show.spaces.some(S => S.id === next))) return;
    const changed = Q.space !== next;
    Q.space = next; store.set('qlx.space', next);
    const sel = $('#cmdspace');
    if (sel && !sel.hidden) {
      if (sel.value !== next) sel.value = next;
      for (const opt of sel.options) opt.selected = opt.value === next;
      // Leave the control so a live tick can redraw the page for the new room.
      if (document.activeElement === sel) sel.blur();
    }
    const ph = $('#phspace');
    if (ph && ph.value !== next) ph.value = next;
    if (sync) Q.syncBar({ space: next });
    remount();
    if (announce && changed) Q.feedback(`HOME SPACE · ${Q.spaceOf()?.name || next}`);
  };
  Q.spaceOf = () => Q.show?.spaces.find(S => S.id === Q.space) || Q.show?.spaces[0];
  Q.toast = (msg, err = false) => {
    let t = $('#toast'); if (!t) document.body.append(t = h('div', { id: 'toast', class: 'toast', hidden: true }));
    t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
    clearTimeout(Q.toast.t); Q.toast.t = setTimeout(() => (t.hidden = true), 2600);
  };
  Q.confirm = (text, yes = 'OK', danger = false) => new Promise(res => {
    const d = h('dialog', {}, h('div', { class: 'm' }, text),
      h('menu', {}, h('button', { onclick: () => d.close('no') }, 'CANCEL'), h('button', { class: danger ? 'danger solid' : 'on', onclick: () => d.close('yes') }, yes)));
    d.onclose = () => { res(d.returnValue === 'yes'); d.remove(); };
    document.body.append(d); d.showModal();
  });
  // Drag to adjust a number field (AC, Dec 6): press in it and drag up or down. The further from where the press
  // started, the faster it runs; close to it, fine steps. A press with no drag is a normal click (type as before).
  // Fires 'input' while dragging and 'change' on release. opts: p (a show parameter: its step and range),
  // step, min, max, start (value when blank), done (called after a drag ends).
  // Values stay inside the range (intensity 0-100, CCT 1000-20000 K…), and a drag of about 200 px covers it.
  Q.dragNum = (inp, opts = {}) => {
    const R = opts.p ? Q.paramRange(opts.p) : null;
    opts = { ...opts, step: opts.step ?? (opts.p ? Q.paramStep(opts.p) : 1), min: opts.min ?? R?.[0], max: opts.max ?? R?.[1] };
    const step = opts.step, dec = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    const span = (opts.min != null && opts.max != null ? opts.max - opts.min : 100) / step;
    let y0 = null, v0 = 0, dragging = false, pid = null, dragged = false;
    inp.classList.add('dragnum');
    inp.addEventListener('pointerdown', e => {
      if (inp.disabled || e.button > 0) return;
      y0 = e.clientY; dragging = false; pid = e.pointerId;
      const cur = parseFloat(inp.value);
      v0 = Number.isFinite(cur) ? cur : (opts.start ?? parseFloat(inp.placeholder) ?? 0);
      if (!Number.isFinite(v0)) v0 = opts.min ?? 0;
      if (opts.min != null) v0 = Math.max(opts.min, v0);
      if (opts.max != null) v0 = Math.min(opts.max, v0);
    });
    inp.addEventListener('pointermove', e => {
      if (y0 == null || e.pointerId !== pid) return;
      const d = y0 - e.clientY;
      if (!dragging) { if (Math.abs(d) < 5) return; dragging = true; inp.setPointerCapture?.(pid); inp.classList.add('dragging'); inp.blur(); window.getSelection?.()?.removeAllRanges(); }
      e.preventDefault();
      // steps: fine near the start (a step per 3 px), the whole range by about 200 px
      const a = Math.abs(d) - 5, n = Math.sign(d) * Math.round(a / 3 + (a / 200) ** 2 * span);
      let v = v0 + n * step;
      if (opts.min != null) v = Math.max(opts.min, v);
      if (opts.max != null) v = Math.min(opts.max, v);
      const t = v.toFixed(dec);
      if (inp.value !== t) { inp.value = t; inp.dispatchEvent(new Event('input', { bubbles: true })); }
    });
    const end = e => {
      if (y0 == null || (e && e.pointerId !== pid)) return;
      y0 = null;
      if (!dragging) return;
      dragging = false; dragged = true; inp.classList.remove('dragging');
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      opts.done?.();
      setTimeout(() => { dragged = false; }, 400);
    };
    inp.addEventListener('pointerup', end); inp.addEventListener('pointercancel', end);
    // The end of a drag is not a tap: no focus, no on-screen keyboard.
    inp.addEventListener('touchend', e => { if (dragged || dragging) e.preventDefault(); });
    inp.addEventListener('mouseup', e => { if (dragged) { e.preventDefault(); inp.blur(); } });
    return inp;
  };
  // The drag step for a show parameter.
  Q.paramStep = p => ({ cct: 10, x: 0.001, y: 0.001 }[p] ?? 1);
  // A show parameter's range (params.js RANGE; emitters, strobe and other parameters 0-100 %).
  Q.paramRange = p => ({ intensity: [0, 100], cct: [1000, 20000], tint: [-100, 100], hue: [0, 360], sat: [0, 100], x: [0, 0.8], y: [0, 0.9] }[p] ?? [0, 100]);
  // Selections post to the command line, as on Eos: after a tap selects something, the line holds the selection
  // ("GROUP 1 - CH 101 ") with the cursor at the end, ready for AT 50. Sending it re-selects the same thing first.
  Q.postSelection = () => {
    const i = $('#cmdline'); if (!i || !Q.bar?.selection) return;
    i.value = Q.posted = `${Q.bar.selection} `;
    i.dispatchEvent(new Event('input'));
    // On a touch screen the line fills but doesn't take focus: focus would throw the on-screen keyboard over the
    // page after every tap. A tap on the line opens it when wanted.
    if (Q.touch) return;
    i.focus({ preventScroll: true }); i.setSelectionRange(i.value.length, i.value.length);
    // Focus from a tile click isn't the operator in the line: Up/Down stay level changes until they click or type.
    Q.cmdEngaged = false;
  };
  Q.select = async line => { const r = await Q.line(line); if (r.ok !== false) Q.postSelection(); return r; };
  // How a tap selects. Click replaces. Ctrl toggles one. Shift selects from the last tap through this one.
  // ONE, ADD and THRU are the same three for a finger, with no modifier keys. Hidden on a mouse (look.css).
  Q.selMode = ['one', 'add', 'thru'].includes(store.get('qlx.selmode')) ? store.get('qlx.selmode') : 'one';
  let selAnchor = null;
  Q.selModes = () => h('div', { class: 'seg selmode', title: 'ONE replaces the selection. ADD toggles one, same as Ctrl+click. THRU selects from the last tap through this one, same as Shift+click.' },
    [['one', 'ONE', 'Replace the selection'], ['add', 'ADD', 'Toggle one. Same as Ctrl+click'], ['thru', 'THRU', 'From the last tap through this one. Same as Shift+click']].map(([id, label, title]) =>
      h('button', { class: Q.selMode === id ? 'sel' : '', title, onclick: () => {
        if (Q.selMode === id) return;
        Q.selMode = id; store.set('qlx.selmode', id); Q.feedback(`SELECTION MODE · ${label}`); Q.render();
      } }, label)));
  const fixWord = id => (/^\d+$/.test(String(id)) ? `CH ${id}` : `FIX ${id}`);
  Q.pick = (e, id, order, word = fixWord, on = null) => {
    const thru = e.shiftKey || (!e.ctrlKey && !e.metaKey && Q.selMode === 'thru');
    const add = e.ctrlKey || e.metaKey || (!e.shiftKey && Q.selMode === 'add');
    const list = (order || []).map(String);
    const at = list.indexOf(String(id));
    const key = list.join('\0');
    const anchor = selAnchor && selAnchor.key === key ? list.indexOf(selAnchor.id) : -1;
    selAnchor = { id: String(id), key };
    if (thru && anchor >= 0 && at >= 0) {
      const slice = list.slice(Math.min(anchor, at), Math.max(anchor, at) + 1);
      const nums = slice.every(x => /^\d+$/.test(x));
      const consec = nums && slice.every((x, i) => i === 0 || +x === +slice[0] + i);
      const body = slice.length === 1 ? word(slice[0]) : consec ? `CH ${slice[0]} THRU ${slice[slice.length - 1]}` : slice.map(word).join(' + ');
      return Q.select((e.ctrlKey || e.metaKey) ? `+ ${body}` : body);
    }
    if (add) {
      const lit = on ? on(id) : (Q.selIds?.() || []).includes(id);
      return Q.select(lit ? `- ${word(id)}` : ((Q.bar?.targets || []).length ? `+ ${word(id)}` : word(id)));
    }
    return Q.select(word(id));
  };
  // ---------- shared list tools (every table page: find, sort, row tap, "⋯" menu, big numbers) ----------
  // Q.findBox: a search box made once in a page's mount, so live redraws never wipe what is typed.
  Q.findBox = (id, placeholder, onInput = () => Q.render()) => h('input', { type: 'search', class: 'm findbox', id, placeholder, autocomplete: 'off', oninput: onInput });
  Q.findText = id => ($(`#${id}`)?.value || '').trim().toLowerCase();
  // A list page's one toolbar row, built once in mount: TITLE · [tabs] · find · count ······ action. One type style;
  // how-to text lives in the action's tooltip, not on the bar. Render fills the title and count by id.
  Q.toolbar = (titleId, find, countId, action, tabs = null) => h('div', { class: 'toolbar' },
    h('span', { class: 'ttl', id: titleId }), tabs, find, h('span', { class: 'count', id: countId }), h('span', { class: 'tbsp' }), action);
  // Q.sorter: a remembered sort for one list. cols: { key: compare(a, b) }. head(key, label, cls) makes a header cell
  // that sorts by it (again flips the order); apply(rows) sorts rows, ties keep their order.
  Q.sorter = (name, cols, dflt, redraw = () => Q.render()) => {
    let st; try { st = JSON.parse(store.get(`qlx.sort.${name}`)) || dflt; } catch { st = dflt; }
    if (!cols[st.key]) st = dflt;
    return {
      head: (key, label, cls = '') => h('th', { class: `sort ${cls}` + (st.key === key ? ' on' : ''), title: `Sort by ${label.toLowerCase()}`,
        onclick: () => {
          st = { key, dir: st.key === key ? -st.dir : 1 };
          store.set(`qlx.sort.${name}`, JSON.stringify(st));
          Q.feedback(`${name} SORT · ${label} ${st.dir === 1 ? 'ASCENDING' : 'DESCENDING'}`); redraw();
        } },
        label, h('i', {}, st.key === key ? (st.dir > 0 ? ' ▲' : ' ▼') : '')),
      apply: rows => rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) => st.dir * cols[st.key](a, b) || i - j).map(([r]) => r),
    };
  };
  Q.byNum = f => (a, b) => (f(a) ?? Infinity) - (f(b) ?? Infinity);
  Q.byText = f => (a, b) => String(f(a) ?? '').localeCompare(String(f(b) ?? ''), undefined, { numeric: true });
  // A row's "⋯" button.
  Q.more = (label, items) => h('button', { class: 'more', title: 'More', 'aria-label': `${label}: more`, onclick: e => { e.stopPropagation(); Q.menu(e.currentTarget, typeof items === 'function' ? items() : items); } }, '⋯');
  // A row's "⋯" menu: items [{ label, run, danger? }], opened under the button. It lives on <body>, so the page's
  // live redraws don't close it; it closes on a pick, a click elsewhere, Escape or scrolling.
  Q.menu = (anchor, items) => {
    Q.menu.close?.();
    const m = h('div', { class: 'rowmenu', role: 'menu' }, items.map(it => h('button', { role: 'menuitem', class: it.danger ? 'danger' : '', title: it.title || '',
      onclick: e => { e.stopPropagation(); close(); it.run(); } }, it.label)));
    const r = anchor.getBoundingClientRect();
    document.body.append(m);
    const w = m.offsetWidth, hgt = m.offsetHeight;
    m.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
    m.style.top = `${r.bottom + 4 + hgt > innerHeight - 8 ? r.top - hgt - 4 : r.bottom + 4}px`;
    const away = e => { if (!m.contains(e.target)) close(); };
    const key = e => { if (e.key === 'Escape') close(); };
    function close() { m.remove(); removeEventListener('pointerdown', away, true); removeEventListener('keydown', key, true); removeEventListener('scroll', close, true); Q.menu.close = null; }
    setTimeout(() => { addEventListener('pointerdown', away, true); addEventListener('keydown', key, true); addEventListener('scroll', close, true); });
    Q.menu.close = close;
    m.querySelector('button')?.focus();
  };
  Q.prompt = (text, value = '') => new Promise(res => {
    const inp = h('input', { class: 'm', value, style: { width: '100%', marginTop: '10px' } });
    const d = h('dialog', {}, h('div', { class: 'm' }, text), inp,
      h('menu', {}, h('button', { onclick: () => d.close('') }, 'CANCEL'), h('button', { class: 'on', onclick: () => d.close('ok') }, 'OK')));
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); d.close('ok'); } });
    d.onclose = () => { res(d.returnValue === 'ok' ? inp.value.trim() : null); d.remove(); };
    document.body.append(d); d.showModal(); inp.focus(); inp.select();
  });
  // A question with several answers: options [{ id, label, cls? }], resolves to the id picked (Escape gives the first).
  Q.choose = (text, options) => new Promise(res => {
    const d = h('dialog', {}, h('div', { class: 'm' }, text),
      h('menu', {}, options.map(o => h('button', { class: o.cls || '', onclick: () => d.close(o.id) }, o.label))));
    d.onclose = () => { res(options.some(o => o.id === d.returnValue) ? d.returnValue : options[0].id); d.remove(); };
    document.body.append(d); d.showModal(); d.querySelector('button.on')?.focus();
  });

  // ---- Unsaved changes (AC, Dec 10) ----
  // A Setup editor registers its form with Q.watchForm. While it differs from what it last saved, its pinned action
  // bar turns amber with UNSAVED CHANGES (ALL CHANGES SAVED once it matches). Leaving the page, changing mode or
  // picking another item (Q.leaving) asks SAVE / DISCARD / KEEP EDITING; a reload or tab close gets the browser's own
  // warning. A show change or a reconnect does not redraw a page with unsaved edits: that waits until they are saved
  // or discarded.
  const guards = new Map();      // id -> guard
  let heldRemount = false;
  const formState = scope => JSON.stringify([...scope.querySelectorAll('input, select, textarea')]
    .filter(el => el.type !== 'file' && el.type !== 'search' && !el.closest('[data-nosave]'))
    .map(el => (el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value)));
  Q.unsaved = () => {
    for (const [id, g] of guards) if (g.seen && !g.scope.isConnected) guards.delete(id);
    return [...guards.values()].filter(g => g.dirty());
  };
  function flushRemount() {
    requestAnimationFrame(() => { if (heldRemount && !Q.unsaved().length) { heldRemount = false; Q.render(true); } });
  }
  // Redraw the page from the show, unless an editor on it has unsaved edits.
  function remount() {
    if (Q.unsaved().length) { heldRemount = true; Q.render(); } else Q.render(true);
  }
  // opts: id (one guard per id; a redraw replaces it), label (named in the question), scope (the form's element),
  // bar (turns amber; gets the status text unless compact), save () => result with ok, discard? (drop a kept draft),
  // dirty? () => bool for an editor whose draft is not in its inputs (by default: any input, select or textarea in
  // scope, except file and search inputs and anything inside [data-nosave], differs from when it was drawn).
  // Wire the editor's SAVE button to the returned guard's save(), so a good save counts as the new baseline.
  Q.watchForm = ({ id, label, scope, bar = null, compact = false, save, discard = null, dirty = null }) => {
    const status = bar && !compact ? h('span', { class: 'savestate m' }) : null;
    if (bar) bar.classList.add('guarded');
    if (status) bar.append(status);
    let base = dirty ? null : formState(scope), dropped = false;
    const g = {
      id, label, scope, seen: false,
      dirty: () => !dropped && scope.isConnected && (dirty ? dirty() : formState(scope) !== base),
      paint: () => {
        const d = g.dirty();
        bar?.classList.toggle('unsaved', d);
        if (status) status.textContent = d ? 'UNSAVED CHANGES' : 'ALL CHANGES SAVED';
      },
      rebase: () => { if (!dirty) base = formState(scope); g.paint(); flushRemount(); },
      save: async () => { const r = await save(); if (r?.ok) g.rebase(); else g.paint(); return r; },
      discard: () => { dropped = true; discard?.(); g.paint(); heldRemount = true; flushRemount(); },
    };
    guards.set(id, g);
    scope.addEventListener('input', g.paint);
    scope.addEventListener('change', g.paint);
    scope.addEventListener('click', () => setTimeout(g.paint));
    requestAnimationFrame(() => { g.seen = true; g.paint(); });
    g.paint();
    return g;
  };
  // Ask about every editor with unsaved edits. Resolves true to go on (saved or discarded), false to stay.
  Q.resolveUnsaved = async () => {
    const list = Q.unsaved();
    if (!list.length) return true;
    const what = list.map(g => g.label).join(' · ');
    const a = await Q.choose(`Unsaved changes: ${what}. Save them before you go?`, [
      { id: 'keep', label: 'KEEP EDITING' },
      { id: 'discard', label: 'DISCARD', cls: 'danger' },
      { id: 'save', label: list.length > 1 ? 'SAVE ALL' : 'SAVE', cls: 'on' }]);
    if (a === 'save') {
      for (const g of list) { const r = await g.save(); if (!r?.ok) { Q.feedback(`UNSAVED · ${g.label} NOT SAVED`, true); return false; } }
      return true;
    }
    if (a === 'discard') { for (const g of list) g.discard(); Q.feedback(`UNSAVED · ${what} DISCARDED`); flushRemount(); return true; }
    return false;
  };
  // Run fn (a page change, another item picked) once unsaved edits are saved or discarded; not at all on KEEP EDITING.
  Q.leaving = fn => {
    if (!Q.unsaved().length) return fn();
    Q.resolveUnsaved().then(ok => { if (ok) fn(); });
  };
  addEventListener('beforeunload', e => { if (Q.unsaved().length) { e.preventDefault(); e.returnValue = ''; } });
  // Demo shows (examples/): a list to open as a copy. On a first start (no show given, nothing in it yet) the same
  // dialog also offers an empty show, named here; the Setup PIN is not asked then.
  Q.demos = async (first = false) => {
    const r = await Q.call('GET', '/api/demos');
    if (!r.ok) return Q.toast(r.message || 'NO DEMOS', true);
    first = first && r.firstStart;
    const done = (label, res, d) => {
      Q.actionResult(label, res);
      if (!res.ok) return Q.toast(res.message, true);
      d.close(); Q.toast(res.message); Q.doc = null; Q.render(true);
    };
    const open = async (x, d) => {
      if (!first && !await Q.confirm(`Open demo ${x.name.toUpperCase()}? Current show saved to HISTORY.`, 'OPEN', true)) return;
      done('OPEN DEMO', await Q.call('POST', '/api/show/demo', { id: x.id }), d);
    };
    const showName = h('input', { class: 'm', placeholder: 'SHOW NAME' }), spaceName = h('input', { class: 'm', placeholder: 'SPACE NAME (STUDIO, STAGE)' });
    const d = h('dialog', { class: 'demos' },
      h('div', { class: 'hd' }, first ? 'NEW STATION · PICK A STARTER' : 'OPEN DEMO SHOW'),
      h('p', { class: 'dim m demointro' }, first
        ? 'DEMO SHOWS ARE BUILT-IN STARTER FILES. OPENING ONE LOADS PATCH, PRESETS, AND LOOKS INTO THIS STATION. OR CREATE AN EMPTY SHOW BELOW.'
        : 'EACH DEMO OPENS AS A COPY OF A STARTER SHOW. YOUR CURRENT SHOW IS SAVED TO HISTORY FIRST.'),
      h('table', { class: 't demotable' }, r.items.map(x => h('tr', { class: 'demorow', onclick: () => open(x, d) },
        h('td', {}, h('b', {}, x.name.toUpperCase()), x.showKind ? h('span', { class: 'tag', style: { marginLeft: '8px' } }, String(x.showKind).toUpperCase()) : null,
          h('div', { class: 'dim' }, x.description || 'STARTER SHOW FILE')),
        h('td', { class: 'dim m' }, `${x.spaces} SP · ${x.fixtures} FIX · ${x.presets || 0} PRE · ${x.looks} LK`),
        h('td', { class: 'acts' }, h('span', { class: 'dim m' }, 'OPEN COPY')))),
        r.items.length ? null : h('tr', {}, h('td', { class: 'dim m', colspan: 3 }, 'NO DEMOS'))),
      first ? h('div', { class: 'demonew showhelp-info' }, h('div', { class: 'k' }, 'OR · EMPTY SHOW'), showName, spaceName,
        h('button', { class: 'on', onclick: async () => done('CREATE SHOW', await Q.call('POST', '/api/show/new', { name: showName.value, space: spaceName.value }), d) }, 'CREATE'),
        h('button', { title: 'Guided new show on SETUP > SHOW', onclick: () => { d.close(); Q.setMode('setup').then(ok => { if (!ok) return; Q.go('show'); Q.pages.show?.openWizard?.(); }); } }, 'NEW SHOW WIZARD…')) : null,
      h('menu', {}, h('button', { onclick: () => d.close() }, first ? 'LATER' : 'CANCEL')));
    d.onclose = () => d.remove();
    document.body.append(d); d.showModal();
  };
  Q.name = (kind, id) => (id == null ? 'HOME' : ({ look: Q.show.looks, overlay: Q.show.overlays, fx: Q.show.fx, group: Q.show.groups, preset: Q.show.presets }[kind]?.[id]?.name || id));
  Q.spaceState = id => Q.state?.spaces[id] || {};

  // Swatches may fall back to emitter brightness on fixtures without an intensity parameter.
  Q.hasIntensity = id => Q.show?.fixtures[id]?.params.includes('intensity');
  Q.intensityDirection = (before, now) => !Number.isFinite(before) || !Number.isFinite(now) || before === now
    ? '' : now > before ? 'up' : 'down';
  Q.intensityMark = direction => direction === 'up' ? '↑' : direction === 'down' ? '↓' : '';
  Q.intensityLabel = direction => direction === 'up' ? 'Intensity rising' : direction === 'down' ? 'Intensity falling' : '';
  Q.paintIntensity = (el, text, direction) => {
    if (el.dataset.levelText === text && (el.dataset.intensityDirection || '') === direction) return;
    el.dataset.levelText = text;
    if (direction) el.dataset.intensityDirection = direction;
    else delete el.dataset.intensityDirection;
    el.replaceChildren(text);
    if (direction) el.append(h('span', { 'aria-hidden': 'true' }, ` ${Q.intensityMark(direction)}`),
      h('span', { class: 'intensity-sr' }, `, ${Q.intensityLabel(direction)}`));
  };

  // ---------- live feed ----------
  let ws, wantLevels = null, levelKey = '';
  const resetLevels = () => { Q.levels = {}; Q.priorLevels = {}; Q.programmerLevels = null; };
  resetLevels();
  Q.wantLevels = (spaces, stage = false, programmer = false) => {
    const subscription = spaces?.length ? { spaces, stage, programmer: !!programmer } : null;
    const key = subscription ? JSON.stringify(subscription) : '';
    if (key === levelKey) return;
    levelKey = key; wantLevels = subscription;
    resetLevels();
    sendLevelSubscription();
  };
  function sendLevelSubscription() {
    if (ws?.readyState === 1) {
      ws.send(JSON.stringify({
        type: 'levels',
        spaces: wantLevels?.spaces || [],
        stage: wantLevels?.stage ?? false,
        programmer: wantLevels?.programmer === true,
      }));
    }
  }
  function receiveLevels(frame) {
    if (!wantLevels || wantLevels.programmer || frame.stage !== wantLevels.stage) return false;
    const spaces = Object.fromEntries(wantLevels.spaces.filter(id => Object.hasOwn(frame.spaces, id)).map(id => [id, frame.spaces[id]]));
    if (!Object.keys(spaces).length) return false;
    Q.priorLevels = Q.levels;
    Q.levels = spaces;
    return true;
  }
  function setShow(show) {
    if (show.seq !== Q.show?.seq) resetLevels();
    Q.show = show;
    // Refresh CLI chips once looks land (typing before /api/look returned left the list empty).
    // Guard $ — intensity unit tests eval this helper without the DOM/$ harness.
    const i = typeof $ === 'function' ? $('#cmdline') : null;
    if (i && typeof document !== 'undefined' && document.activeElement === i) i.dispatchEvent(new Event('input'));
  }
  const connect = () => {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => { Q.connected = true; sendLevelSubscription(); load(); };
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.type === 'state') { Q.state = m.state; Q.trackRuns(m.state); if (Q.show && m.state.showSeq !== Q.show.seq) load(); else Q.render(); }
      else if (m.type === 'show') { setShow(m.show); Q.doc = null; remount(); }
      else if (m.type === 'settings') {
        Q.appSettings = { ...Q.appSettings, ...m.settings };
        Q.applyCmdChipStyle(); document.dispatchEvent(new Event('qlx-cmdchips')); Q.render();
      }
      else if (m.type === 'levels' && receiveLevels(m)) Q.pages[Q.page]?.onLevels?.();
      else if (m.type === 'programmerLevels' && m.seq === Q.show?.seq && wantLevels?.programmer) {
        Q.programmerLevels = m;
        if (Q.page === 'programmer') Q.pages.programmer?.onLevels?.();
      }
    };
    ws.onclose = () => { Q.connected = false; resetLevels(); Q.render(); setTimeout(connect, 1500); };
  };
  Q.refreshLook = async () => {
    const r = await Q.call('GET', '/api/look');
    if (!r?.show) return { ok: false, message: r?.message || 'NO SHOW FROM ENGINE' };
    Q.loadAppSettings();
    setShow(r.show); Q.state = r.state; Q.version = r.version; Q.trackRuns(r.state);
    if (!Q.show.spaces.some(S => S.id === Q.space)) Q.space = Q.show.spaces[0]?.id;
    Q.spaceCommitted = Q.space;
    Q.doc = null;
    return { ok: true, ...r };
  };
  async function load() {
    const r = await Q.refreshLook();
    if (!r.ok) {
      document.body.replaceChildren(h('div', { class: 'pad m' },
        h('p', { class: 'bad' }, r.message || 'COULD NOT LOAD SHOW'),
        h('p', { class: 'dim' }, 'CHECK THAT THE LOOK SERVER IS RUNNING, THEN RELOAD.')));
      return;
    }
    Q.call('GET', '/api/about').then(a => { if (a.ok) { Q.about = a; Q.render(); } });
    if (Q.setupKey && !Q.setupOk) { const w = await Q.call('GET', '/api/setup/whoami'); Q.setupOk = !!w.setup; if (!Q.setupOk) { Q.setupKey = null; session.set('qlx.setup', null); } }
    if (Q.unsaved().length) { Q.syncBar(); remount(); }
    else { built = false; Q.syncBar(); Q.render(true); }
    if (Q.show.firstStart && !session.get('qlx.firstStartSeen')) { session.set('qlx.firstStartSeen', true); Q.demos(true); }
  }
  // The show document (setup pages and field forms); fetched when a page needs it, dropped on every show change.
  Q.loadDoc = async () => (Q.doc ||= await Q.call('GET', '/api/show'));

  // ---------- modes and setup ----------
  Q.setMode = async mode => {
    const changed = Q.mode !== mode;
    const page = pageFor(mode);
    if (!changed && Q.page === page) return true;
    if (!await Q.resolveUnsaved()) { Q.syncBar(); Q.render(); return false; }
    Q.mode = mode; session.set('qlx.mode', mode);
    Q.page = page;
    built = false; Q.syncBar(); Q.render(true);
    Q.feedback(changed ? `MODE · ${mode}` : `VIEW · ${page}`);
    return true;
  };
  Q.go = id => {
    const changed = Q.page !== id;
    if (!changed) return remount();
    Q.leaving(() => goTo(id));
  };
  const goTo = id => {
    const changed = Q.page !== id;
    Q.page = id;
    if (isModePage(Q.mode, id)) session.set(`qlx.page.${Q.mode}`, id);
    Q.render(true);
    if (changed) Q.feedback(`VIEW · ${NAV[Q.mode].find(([page]) => page === id)?.[1] || id}`);
  };
  let diagnosticsReturn;
  Q.openDiagnostics = (tab = 'overview') => {
    if (Q.page !== 'diagnostics') {
      diagnosticsReturn = Q.page;
      Q.go('diagnostics');
    }
    if (!['overview', 'sacn', 'log'].includes(tab)) return;
    // Let the workspace mount before using its tab controls.
    requestAnimationFrame(() => {
      if (Q.page === 'diagnostics') $(`#diag-tab-${tab}`)?.click();
    });
  };
  // Setup's monitor shortcuts still use this helper name.
  Q.openStatus = tab => Q.openDiagnostics(tab === 'log' ? 'log' : 'sacn');
  Q.toggleDiagnostics = () => {
    if (Q.page === 'diagnostics') {
      Q.go(diagnosticsReturn || pageFor(Q.mode));
    } else {
      Q.openDiagnostics();
    }
  };
  // FULL SCREEN playback (run.js). Kept per browser, so a monitor given over to lighting comes back to it after a
  // reload; the browser's own full screen needs a click, so after a reload it is the layout only (F11 for the rest).
  Q.full = store.get('qlx.full') === '1';
  Q.setFull = on => {
    if (Q.full === !!on) return;
    if (on && Q.unsaved().length) return void Q.resolveUnsaved().then(ok => { if (ok) Q.setFull(true); });
    Q.full = !!on; store.set('qlx.full', Q.full ? '1' : '0');
    if (Q.full) { if (Q.mode !== 'run') { Q.mode = 'run'; session.set('qlx.mode', 'run'); built = false; } Q.page = 'playback'; session.set('qlx.page.run', 'playback'); document.documentElement.requestFullscreen?.().catch(() => {}); }
    else if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    Q.feedback(`FULL-SCREEN PLAYBACK · ${Q.full ? 'ON' : 'OFF'}`);
    Q.render(true);
  };
  // Leaving the browser's full screen (Escape, F11) leaves the mode too.
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && Q.full) Q.setFull(false); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && Q.full && !document.querySelector('dialog[open]')) Q.setFull(false); });
  // SAVE (AC, Dec 6: "if I'm a user, I kind of want a save button"): writes the show file now and keeps a copy in
  // HISTORY. Every change is already saved as it is made; this is the one to press before walking away.
  Q.saveShow = async () => {
    const r = await Q.call('POST', '/api/show/save');
    Q.actionResult('SAVE SHOW', r);
    if (!r.ok) return Q.toast(r.message || 'NOT SAVED', true);
    if (Q.state) Q.state.saved = { at: r.at, ok: true, message: null, rev: r.rev, pending: r.pending };
    Q.toast(`SAVED ${new Date(r.at).toLocaleTimeString()}`);
    Q.pages[Q.page]?.saved?.();
    Q.render();
  };
  // SAVE AS: save, and keep a named version (as Eos SAVE AS) in SETUP > SHOW > HISTORY; OPEN THIS VERSION brings it back.
  Q.saveShowAs = async () => {
    const name = await Q.prompt('Save as a named version. Name:', Q.show?.name || '');
    if (!name) return;
    const r = await Q.call('POST', '/api/show/saveas', { name });
    Q.actionResult('SAVE SHOW AS', r);
    if (!r.ok) return Q.toast(r.message || 'NOT SAVED', true);
    if (Q.state) Q.state.saved = { at: r.at, ok: true, message: null, rev: r.rev, pending: r.pending };
    Q.toast(r.message);
    Q.pages[Q.page]?.saved?.();
    Q.render();
  };
  addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 's') return;
    e.preventDefault(); if (e.shiftKey) Q.saveShowAs(); else Q.saveShow();
  });
  Q.lock = (msg) => {
    if (Q.setupKey) Q.call('POST', '/api/setup/lock', {}).catch(() => {});
    Q.setupKey = null; Q.setupOk = false; session.set('qlx.setup', null); built = false;
    if (msg) Q.toast(msg, true);
    Q.feedback(`SETUP · ${msg ? 'SESSION EXPIRED' : 'LOCKED'}`, !!msg);
    Q.render(true);
  };
  async function unlock(pin) {
    const r = await Q.call('POST', '/api/setup/unlock', { pin });
    Q.feedback(`SETUP · ${r.ok ? 'UNLOCKED' : 'UNLOCK REFUSED'}`, !r.ok);
    if (!r.ok) return r;
    Q.setupKey = r.key; Q.setupOk = true; session.set('qlx.setup', r.key); built = false; Q.render(true);
    return r;
  }
  Q.unlock = unlock;

  // Show chip: SAVE and HISTORY. Ctrl+S still saves without opening this.
  async function openShow() {
    const sv = Q.state?.saved || {};
    const hist = (await Q.call('GET', '/api/show/history')).items || [];
    const d = h('dialog', { id: 'showdlg' },
      h('div', { class: 'hd' }, 'SHOW'),
      h('div', { class: 'showchipline' }, h('b', {}, (Q.show?.name || '').toUpperCase()), h('span', { class: 'ver' }, `v${sv.rev ?? 1}`), sv.pending ? h('span', { class: 'pend' }, `+${sv.pending}`) : null),
      h('div', { class: 'row' },
        h('button', { class: 'on', onclick: async () => { await Q.saveShow(); d.close(); } }, 'SAVE'),
        h('button', { onclick: async () => { await Q.saveShowAs(); d.close(); } }, 'SAVE AS…')),
      h('div', { class: 'k' }, 'HISTORY'),
      h('div', { class: 'histlist' }, hist.length ? hist.slice(0, 12).map(x => h('div', { class: 'histrow' },
        h('span', { class: 'm' }, x.at ? new Date(x.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : x.file),
        h('span', {}, x.named ? String(x.why || '').toUpperCase() : String(x.why || 'COPY').toUpperCase()),
        h('button', { onclick: async () => {
          if (!await Q.confirm(x.named ? `Open version ${String(x.why).toUpperCase()}?` : 'RESTORE THIS COPY?', x.named ? 'OPEN' : 'RESTORE', true)) return;
          const r = await Q.call('POST', '/api/show/restore', { file: x.file });
          Q.actionResult(x.named ? 'OPEN SHOW VERSION' : 'RESTORE SHOW COPY', r);
          if (!r.ok) return Q.toast(r.message, true);
          Q.toast(r.message); d.close();
        } }, x.named ? 'OPEN' : 'RESTORE'))) : h('div', { class: 'dim m' }, 'NONE')),
      h('menu', {}, h('button', { onclick: () => d.close() }, 'CLOSE')));
    d.onclose = () => d.remove();
    document.body.append(d); d.showModal();
    Q.feedback('SHOW HISTORY · OPENED');
  }

  // ---------- shell ----------
  // App chrome: one row (#top) with identity, the mode pill, the mode's views, reserved status slots (so chips never
  // reflow neighbours) and Views ▾ / Tools ▾ overflow (tablet + phone).
  let built = false;
  const modeLabel = { run: 'RUN', edit: 'EDIT', setup: 'SETUP' };
  const MODE_TITLE = { run: 'Playback; commands go to MANUAL', edit: 'Looks, overlays, FX, groups, palettes; commands go to PROGRAMMER', setup: 'Config, triggers, TSL and patch (Setup PIN)' };
  const viewerIcon = () => {
    const a = h('a', { id: 'viewicon', class: 'viewicon', href: '/viewer', target: '_blank', title: 'VIEWER', 'aria-label': 'VIEWER', hidden: Q.about?.viewer !== true });
    a.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/></svg>';
    return a;
  };
  const linkDiagnosticsLabel = (compact = document.body.classList.contains('phone')) =>
    compact ? (Q.connected ? '● LINK' : '● DIAG') : `${Q.connected ? 'LINK' : 'NO LINK'} · DIAGNOSTICS`;
  const LINK_BAR_HIDE_TOP = 1020;
  const LINK_BAR_SHOW_TOP = 1080;
  const TAB_PACK_SLACK = 48;
  let linkChipInBar = true;
  let stableNavVisible = 0;
  const linkDiagnosticsTucked = () => !linkChipInBar;
  const syncLinkChipWidthHysteresis = () => {
    if (Q.page === 'diagnostics') {
      linkChipInBar = true;
      return;
    }
    const w = $('#top')?.clientWidth || 0;
    if (w <= 0) return;
    if (linkChipInBar && w < LINK_BAR_HIDE_TOP) linkChipInBar = false;
    else if (!linkChipInBar && w > LINK_BAR_SHOW_TOP) linkChipInBar = true;
  };
  const linkDiagnosticsMenuItem = () => ({
    label: linkDiagnosticsLabel(false),
    title: Q.page === 'diagnostics' ? 'Return to the previous panel' : 'Open Diagnostics',
    run: () => Q.toggleDiagnostics(),
  });
  const diagnosticsButton = () => h('button', { id: 'linkchip', type: 'button', onclick: Q.toggleDiagnostics });
  const navOverflowIds = () => new Set([...document.querySelectorAll('#nav button[data-p][hidden]')].map(b => b.dataset.p));
  const openViewsMenu = (anchor) => {
    const diag = Q.page === 'diagnostics';
    const locked = Q.mode === 'setup' && !Q.setupOk && !diag;
    if (diag) {
      Q.menu(anchor, [
        { label: 'OVERVIEW', run: () => Q.pages.diagnostics?.selectTab?.(0) },
        { label: 'sACN', run: () => Q.pages.diagnostics?.selectTab?.(1) },
        { label: 'TRIGGER LOG', run: () => Q.pages.diagnostics?.selectTab?.(2) },
        { label: 'EXIT DIAGNOSTICS', run: () => Q.toggleDiagnostics() },
      ]);
      return;
    }
    const overflow = navOverflowIds();
    const list = locked
      ? [{ label: 'HELP', run: () => Q.help?.() }, { label: 'UNLOCK SETUP…', run: () => Q.go(NAV.setup[0][0]) }]
      : NAV[Q.mode].filter(([id]) => !overflow.size || overflow.has(id))
        .map(([id, l]) => ({ label: `${Q.page === id ? '● ' : ''}${l}`, run: () => Q.go(id) }));
    if (linkDiagnosticsTucked()) list.push(linkDiagnosticsMenuItem());
    Q.menu(anchor, list);
  };
  const openToolsMenu = (anchor) => {
    const items = [
      ...(linkDiagnosticsTucked() ? [linkDiagnosticsMenuItem()] : []),
      { label: 'ABOUT', run: () => Q.go('about') },
      { label: 'HELP', run: () => Q.help?.() },
      { label: 'SETTINGS', title: 'User (this browser) and app (every tablet) settings', run: () => Q.go('settings') },
      ...(Q.about?.viewer === true ? [{ label: 'VIEWER', run: () => window.open('/viewer', '_blank') }] : []),
      ...(Q.mode !== 'run' ? [{ label: 'SAVE', run: () => Q.saveShow() }] : []),
      { label: 'REDUNDANCY', run: () => Q.go('redundancy') },
      ...(Q.mode === 'setup' && Q.setupOk ? [{ label: 'LOCK', run: () => Q.lock() }] : []),
    ];
    Q.menu(anchor, items);
  };
  const viewButtons = () => {
    const diag = Q.page === 'diagnostics';
    const locked = Q.mode === 'setup' && !Q.setupOk && !diag;
    const nav = diag ? [] : NAV[Q.mode];
    return { nav, locked, diag };
  };
  let navLayoutQueued = false;
  let navLayoutObs;
  const queueNavLayout = () => {
    if (navLayoutQueued) return;
    navLayoutQueued = true;
    requestAnimationFrame(() => { navLayoutQueued = false; layoutNavTabs(); });
  };
  const layoutNavTabs = () => {
    const nav = $('#nav');
    const viewsBtn = $('#viewsbtn');
    if (!nav) return;
    const buttons = [...nav.querySelectorAll('button[data-p]')];
    if (!buttons.length) {
      if (viewsBtn) viewsBtn.hidden = true;
      nav.dataset.overflow = '0';
      return;
    }
    const tabClipX = () => {
      const box = nav.getBoundingClientRect();
      let right = box.right;
      for (const el of [$('#decksel'), $('#stat')]) {
        if (!el || el.hidden) continue;
        const r = el.getBoundingClientRect();
        if (r.left < right && r.left > box.left + 8) right = r.left;
      }
      return { left: box.left, right };
    };
    const tabsFullyVisible = (slack = 0) => {
      const { left, right } = tabClipX();
      const clipRight = right - slack;
      if (clipRight - left <= 0) return true;
      for (const b of buttons) {
        if (b.hidden) continue;
        const t = b.getBoundingClientRect();
        if (t.width <= 0) continue;
        if (t.left < left - 0.5 || t.right > clipRight + 0.5) return false;
      }
      return true;
    };
    const hideRightmostVisible = (keep) => {
      for (let i = buttons.length - 1; i >= 0; i--) {
        if (!buttons[i].hidden && buttons[i] !== keep) {
          buttons[i].hidden = true;
          return true;
        }
      }
      return false;
    };
    const trimUntilFit = (keep) => {
      while (buttons.some(b => !b.hidden) && !tabsFullyVisible()) {
        if (!hideRightmostVisible(keep)) break;
      }
    };
    const packPrefix = () => {
      for (const b of buttons) b.hidden = true;
      for (let i = 0; i < buttons.length; i++) {
        const b = buttons[i];
        b.hidden = false;
        if (!tabsFullyVisible(0)) {
          b.hidden = true;
          continue;
        }
        if (i >= stableNavVisible && !tabsFullyVisible(TAB_PACK_SLACK)) b.hidden = true;
      }
      trimUntilFit();
      const cur = buttons.find(b => b.dataset.p === Q.page);
      if (cur?.hidden) {
        cur.hidden = false;
        trimUntilFit(cur);
      }
      const overflow = buttons.some(b => b.hidden);
      nav.dataset.overflow = overflow ? '1' : '0';
      if (viewsBtn) viewsBtn.hidden = !overflow;
      stableNavVisible = buttons.filter(b => !b.hidden).length;
    };
    const packChrome = () => {
      if (viewsBtn) viewsBtn.hidden = false;
      packPrefix();
      if (nav.dataset.overflow === '0') {
        if (viewsBtn) viewsBtn.hidden = true;
        for (const b of buttons) b.hidden = false;
        if (!tabsFullyVisible(0)) {
          if (viewsBtn) viewsBtn.hidden = false;
          packPrefix();
        }
      }
    };
    const runLayout = () => {
      syncLinkChipWidthHysteresis();
      paintLinkDiagnostics();
      packChrome();
      if (linkChipInBar && nav.dataset.overflow === '1') linkChipInBar = false;
      else if (!linkChipInBar && ($('#top')?.clientWidth || 0) > LINK_BAR_SHOW_TOP) {
        linkChipInBar = true;
        paintLinkDiagnostics();
        packChrome();
        if (nav.dataset.overflow === '1') linkChipInBar = false;
      }
      paintLinkDiagnostics();
    };
    runLayout();
    requestAnimationFrame(runLayout);
  };
  const paintLinkDiagnostics = () => {
    const chip = $('#linkchip');
    if (!chip) return;
    const active = Q.page === 'diagnostics';
    const tucked = linkDiagnosticsTucked();
    chip.hidden = tucked;
    const linkLabel = linkDiagnosticsLabel(document.body.classList.contains('phone'));
    if (chip.textContent !== linkLabel) chip.textContent = linkLabel;
    chip.dataset.connected = String(Q.connected);
    chip.setAttribute('aria-pressed', String(active));
    chip.title = active ? 'Return to the previous panel' : 'Open Diagnostics';
  };
  const watchNavLayout = () => {
    const top = $('#top');
    if (!top) return;
    navLayoutObs?.disconnect();
    navLayoutObs = new ResizeObserver(() => queueNavLayout());
    const nav = $('#nav');
    navLayoutObs.observe(top);
    if (nav) navLayoutObs.observe(nav);
    queueNavLayout();
  };
  function build() {
    document.title = `QLX · ${Q.show.name}`;
    const phoneEdit = Q.phone && Q.mode === 'edit';
    document.body.classList.toggle('phone', Q.phone);
    document.body.classList.toggle('phone-edit', phoneEdit);
    // One slim bar shared by every page and mode, including phone (SB-LX board): mark,
    // show, RUN/EDIT/SETUP (colour-coded), that mode's page tabs once, then status and tools.
    const { nav } = viewButtons();
    document.body.replaceChildren(
      h('div', { id: 'chrome', 'data-mode': Q.mode },
        h('div', { id: 'top', 'data-mode': Q.mode },
          h('button', { class: 'appmark', id: 'aboutnav', title: 'ABOUT', onclick: () => Q.go('about') }, 'QLX'),
          h('button', { class: 'showchip', id: 'showchip', title: 'SAVE AND HISTORY', onclick: () => openShow() },
            h('b', {}, Q.show.name.toUpperCase()),
            h('span', { class: 'ver', id: 'showver' }, 'v1'),
            h('span', { class: 'pend', id: 'showpend' })),
          h('div', { class: 'seg modes', 'aria-label': 'Mode' }, [['run', 'RUN'], ['edit', 'EDIT'], ['setup', 'SETUP']].map(([id, l]) =>
            h('button', { class: Q.mode === id ? 'sel' : '', 'data-mode': id, title: MODE_TITLE[id], onclick: () => Q.setMode(id) }, l))),
          h('nav', { id: 'nav', class: 'view-links', 'aria-label': `${modeLabel[Q.mode]} pages` },
            nav.map(([id, l]) => h('button', { 'data-p': id, title: l, onclick: () => Q.go(id) }, l))),
          h('div', { id: 'decksel', class: 'decksel', hidden: true, 'aria-label': 'Stream Decks' }),
          h('div', { id: 'stat', 'aria-label': 'Status' }),
          diagnosticsButton(),
          h('span', { id: 'panelclock', class: 'm dim' }),
          Q.mode !== 'run' ? h('button', { id: 'savebtn', class: 'chrome-save', title: 'Save the show file now (Ctrl+S). Every change is also saved as it is made.', onclick: () => Q.saveShow() }, 'SAVE') : null,
          viewerIcon(),
          h('div', { class: 'view-tools' },
            h('button', { type: 'button', class: 'chrome-tool', id: 'viewsbtn', hidden: true, 'aria-haspopup': 'menu', title: 'More views for this mode', onclick: e => openViewsMenu(e.currentTarget) }, 'VIEWS ▾'),
            h('button', { type: 'button', class: 'chrome-tool', id: 'toolsbtn', 'aria-haspopup': 'menu', title: 'About, Help, Save, Redundancy, Lock', onclick: e => openToolsMenu(e.currentTarget) }, 'TOOLS')))),
      h('div', { id: 'page' }),
      ...(Q.phone && Q.mode === 'run' ? [] : [cmdBar()]),
      compactFeedback());
    built = true;
    watchNavLayout();
  }
  function renderStat() {
    const el = $('#stat'); if (!el) return;
    const st = Q.state?.spaces || {};
    const man = Object.values(st).reduce((n, s) => n + (s.manual || 0), 0);
    const progSpaces = Object.entries(st).filter(([, s]) => s.programmer).map(([id]) => id);
    const progFix = progSpaces.reduce((n, id) => n + (st[id].programmerFixtures ?? st[id].programmer), 0), live = progSpaces.some(id => st[id].onStage);
    const air = Object.entries(st).filter(([, s]) => s.onAir).map(([id]) => id.toUpperCase());
    const safe = Object.entries(st).filter(([, s]) => s.safe).map(([id]) => id.toUpperCase());
    const sv = Q.state?.saved || {};
    const ver = $('#showver'), pend = $('#showpend');
    if (ver) ver.textContent = sv.ok === false ? 'NOT SAVED' : `v${sv.rev ?? 1}`;
    if (pend) pend.textContent = sv.ok !== false && sv.pending ? `+${sv.pending}` : '';
    // Live chips only in the single-row chrome (#stat .ghost display:none in look.css); avoids ghost placeholders
    // reserving width and clipping page tabs.
    const airSlot = air.length
      ? h('span', { class: 'stat-slot on air', title: `ON AIR ${air.join(' ')}` }, `ON AIR ${air.join(' ')}`)
      : null;
    const workSlot = safe.length
      ? h('span', { class: 'stat-slot warn', title: 'SAFE: work lights over everything' }, `WORK ${safe.join(' ')}`)
      : null;
    const progSlot = progFix
      ? h('span', { class: 'stat-slot on progchip' + (live ? ' live' : ''), title: `Programmer: ${progFix} fixture${progFix > 1 ? 's' : ''}${live ? ', on stage' : ''}. Kept until RECORD, CLEAR or RELEASE.` },
        h('button', { class: 'pc', onclick: async () => { if (Q.mode !== 'edit' && !await Q.setMode('edit')) return; Q.go('programmer'); } }, `PROG ${progFix}${live ? ' · LIVE' : ''}`),
        h('button', { class: 'px', title: 'CLEAR the programmer', onclick: () => Q.send(progSpaces.map(sp => ({ op: 'clear', space: sp, layer: 'programmer' }))) }, '×'))
      : null;
    const manSlot = man ? h('span', { class: 'stat-slot on chipm' }, `M ${man}`) : null;
    const saveSlot = !ver && sv.ok === false
      ? h('span', { class: 'stat-slot on air', title: 'The show file could not be written. SETUP > SHOW.' }, 'SHOW NOT SAVED')
      : null;
    el.replaceChildren(...[airSlot, workSlot, progSlot, manSlot, saveSlot].filter(Boolean));
    paintLinkDiagnostics();
    const clock = $('#panelclock');
    if (clock) clock.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    for (const b of document.querySelectorAll('.modes button[data-mode]')) b.classList.toggle('sel', b.dataset.mode === Q.mode);
    document.getElementById('chrome')?.setAttribute('data-mode', Q.mode);
    document.getElementById('top')?.setAttribute('data-mode', Q.mode);
    const nav = $('#nav');
    if (nav) nav.setAttribute('aria-label', `${modeLabel[Q.mode]} pages`);
    const crumb = $('#viewcrumb');
    if (crumb) {
      const loc = Q.page === 'diagnostics' ? 'DIAGNOSTICS' : Q.page === 'redundancy' || Q.page === 'settings' ? 'TOOLS' : (modeLabel[Q.mode] || Q.mode.toUpperCase());
      const view = Q.page === 'diagnostics' ? (Q.pages.diagnostics?.tabLabel?.() || 'OVERVIEW')
        : Q.page === 'about' ? 'ABOUT'
        : Q.page === 'redundancy' ? 'REDUNDANCY'
        : Q.page === 'settings' ? 'SETTINGS'
        : (NAV[Q.mode]?.find(([id]) => id === Q.page)?.[1] || String(Q.page).toUpperCase());
      crumb.textContent = `${loc} / ${view}`;
    }
    for (const b of document.querySelectorAll('#nav button[data-p]')) b.classList.toggle('sel', b.dataset.p === Q.page);
    queueNavLayout();
    // RUN multi-deck selector: visible on any RUN page when the show has more than one Stream Deck.
    const deckSel = $('#decksel');
    if (deckSel) {
      const decks = Object.entries(Q.show?.decks || {});
      const showDecks = Q.mode === 'run' && !Q.phone && decks.length > 1;
      deckSel.hidden = !showDecks;
      if (showDecks) {
        const active = Q.runDeckId?.() || Q.store.get('qlx.deck') || decks[0][0];
        const key = decks.map(([id]) => id).join(',') + '|' + active + '|' + Q.page;
        if (deckSel.dataset.key !== key) {
          deckSel.dataset.key = key;
          deckSel.replaceChildren(
            h('span', { class: 'k' }, 'DECK'),
            h('div', { class: 'seg' }, decks.map(([id, d]) => h('button', {
              class: id === active ? 'sel' : '',
              title: `Open ${d.name || id} on RUN > DECK`,
              onclick: () => Q.setRunDeck?.(id),
            }, String(d.name || id).toUpperCase()))));
        }
      }
    }
  }
  let pending = false, force = false;
  Q.render = (f = false) => { force ||= f; if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; const ff = force; force = false; render(ff); }); } };
  function render(f) {
    if (!Q.show) return;
    if (!['about', 'diagnostics', 'redundancy', 'settings'].includes(Q.page) && !isModePage(Q.mode, Q.page)) Q.page = pageFor(Q.mode);
    const phoneEdit = Q.phone && Q.mode === 'edit';
    if (!built || document.body.classList.contains('phone') !== Q.phone || document.body.classList.contains('phone-edit') !== phoneEdit) {
      Q.pages[$('#page')?.dataset.p]?.leave?.();
      build();
    }
    document.body.classList.toggle('full', !!Q.full && !Q.phone && Q.mode === 'run' && Q.page === 'playback');
    paintFeedback();
    $('#aboutnav')?.classList.toggle('upd', !!(Q.about?.update?.newer || Q.about?.update?.branchBehind));
    const view = $('#viewicon'); if (view) view.hidden = Q.about?.viewer !== true;
    document.getElementById('chrome')?.setAttribute('data-mode', Q.mode);
    document.getElementById('top')?.setAttribute('data-mode', Q.mode);
    const cl = $('#cmdline'); if (cl && cl.placeholder !== Q.pageHint()) cl.placeholder = Q.pageHint();
    const root = $('#page');
    const pg = Q.page === 'diagnostics' ? Q.pages.diagnostics : Q.page === 'about' ? Q.pages.about : Q.page === 'redundancy' ? Q.pages.redundancy : Q.page === 'settings' ? Q.pages.settings : Q.phone && Q.mode !== 'edit' && Q.pages.phone ? Q.pages.phone : Q.mode === 'setup' && !Q.setupOk ? unlockPage : Q.pages[Q.page];
    if (!pg) { root.replaceChildren(h('div', { class: 'pad dim m' }, `NO PAGE ${Q.page}`)); return; }
    if (f || root.dataset.p !== pg.id) {
      Q.pages[root.dataset.p]?.leave?.();
      if (root.dataset.p !== pg.id) Q.wantLevels(null);
      root.dataset.p = pg.id; root.replaceChildren();
      pg.mount?.(root, Q);
    }
    // A live-state tick must not rebuild a dropdown that is open under the pointer (it would snap shut). While a
    // select on the page has focus, only forced renders draw; picking an option lets go of focus (below).
    else if (document.activeElement?.tagName === 'SELECT' && root.contains(document.activeElement)) { renderStat(); renderBar(); return; }
    pg.render?.(root, Q);
    renderStat(); renderBar(); decorate();
  }

  // ---------- UNLOCK (Setup PIN) ----------
  const unlockPage = {
    id: 'unlock',
    mount(root) {
      const inp = h('input', { type: 'password', class: 'm', inputmode: 'numeric', autocomplete: 'off', style: { fontSize: '20px', width: '180px' } });
      const msg = h('div', { class: 'm dim' });
      const go = async () => { const r = await unlock(inp.value); if (!r.ok) { msg.textContent = r.message; inp.value = ''; inp.focus(); } };
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
      root.append(h('div', { class: 'pad unlock' },
        h('div', { class: 'hd' }, 'SETUP'),
        h('p', { class: 'dim' }, 'Config, triggers, TSL, universes and patch.'),
        h('div', { class: 'row' }, inp, h('button', { class: 'on', onclick: go }, 'UNLOCK')), msg));
      Q.call('GET', '/api/setup/whoami').then(w => { if (!w.pinSet) msg.textContent = 'NO PIN YET: THE PIN YOU TYPE BECOMES THE SETUP PIN'; });
      setTimeout(() => inp.focus(), 50);
    },
  };

  // ---------- COMMAND BAR ----------
  // Context above the field, on the left. The field is only the line you type.
  const hist = JSON.parse(store.get('qlx.hist') || '[]');
  let hIdx = -1;
  // RECENT (the bar's panel): the last few lines sent and how each went. Up/Down still walk qlx.hist.
  const RECENT_MAX = 5;
  const recent = (() => {
    try {
      const saved = JSON.parse(store.get('qlx.recent') || '[]');
      return Array.isArray(saved) ? saved.filter(x => typeof x?.line === 'string').slice(0, RECENT_MAX) : [];
    } catch { return []; }
  })();
  const noteRecent = (line, r) => {
    if (!line.trim() || !r) return;
    recent.unshift({ line, ok: r.ok !== false, message: String(r.message || '').slice(0, 120) });
    recent.length = Math.min(recent.length, RECENT_MAX);
    store.set('qlx.recent', JSON.stringify(recent));
    paintRecent();
  };
  // While true, Up/Down walk local command history and check.js keeps chips closed.
  Q.cmdHistNav = false;
  Q.selIds = () => {
    const targets = Q.bar?.targets || [], space = Q.bar?.space || Q.space;
    const fixtures = Q.show?.fixtures || {}, groups = Q.show?.groups || {};
    let ids = [];
    for (const raw0 of targets) {
      const neg = String(raw0).startsWith('-'), raw = neg ? String(raw0).slice(1) : String(raw0);
      const i = raw.indexOf(':'); if (i < 0) continue;
      const type = raw.slice(0, i), ref = raw.slice(i + 1);
      let fx = [];
      if (type === 'group') fx = (groups[ref]?.members || []).filter(f => fixtures[f]?.space === space);
      else if (type === 'fix') fx = fixtures[ref]?.space === space ? [ref] : [];
      else if (type === 'range') {
        const [a, b] = ref.split('-').map(Number), lo = Math.min(a, b), hi = Math.max(a, b);
        fx = Object.keys(fixtures).filter(id => /^\d+$/.test(id) && +id >= lo && +id <= hi && fixtures[id].space === space);
      }
      if (neg) ids = ids.filter(f => !fx.includes(f));
      else for (const f of fx) if (!ids.includes(f)) ids.push(f);
    }
    return ids;
  };
  Q.selCount = () => Q.selIds().length;
  // Eos stores the channel number as the fixture id. A fixture without one shows its address.
  Q.chNo = id => {
    const s = String(id ?? '');
    if (/^\d+(\.\d+)?$/.test(s)) return s;
    const a = Q.show?.fixtures?.[id]?.address;
    return a != null ? String(a) : s;
  };
  Q.clearSelection = async () => {
    const hadSelection = !!Q.bar?.targets?.length;
    const r = await Q.syncBar({ clear: 'selection' });
    if (hadSelection || !r?.ok) Q.actionResult('CLEAR SELECTION', r || { ok: false });
    return r;
  };
  // The bar's clear button says what it will clear: the typed line first, then the selection.
  const paintCmdClear = () => {
    const b = $('#cmdclear'), inp = $('#cmdline'); if (!b || !inp) return;
    const label = inp.value ? 'CLEAR LINE' : Q.bar?.targets?.length ? 'CLEAR SEL' : 'CLEAR LINE';
    if (b.textContent !== label) b.textContent = label;
    b.title = label === 'CLEAR SEL' ? 'Deselect everything (the line is empty)' : 'Clear what is typed (Esc)';
  };
  function cmdBar() {
    const inp = h('input', { id: 'cmdline', autocomplete: 'off', spellcheck: 'false', placeholder: Q.pageHint() });
    const clearSel = Q.clearSelection;
    let draft = null;
    const trackDraft = () => {
      if (!inp.value.trim()) draft = null;
      else if (!draft) draft = { page: Q.page, space: Q.space, seq: Q.show?.seq,
        revision: Q.page !== 'library' || Q.pages.library?.channelTarget() ? Q.bar?.openRevision : null };
      showSelection();
    };
    inp.addEventListener('keydown', async e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const line = inp.value;
        if (line.trim()) { hist.unshift(line); hist.length = Math.min(hist.length, 100); store.set('qlx.hist', JSON.stringify(hist)); }
        const scope = draft?.page === Q.page && draft?.space === Q.space ? draft : null;
        hIdx = -1; Q.cmdHistNav = false; inp.value = ''; draft = null;
        noteRecent(line, await Q.line(line, { expectedOpen: scope?.revision ?? null, expectedShow: scope?.seq }));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (hIdx < hist.length - 1) {
          inp.value = hist[++hIdx]; draft = { revision: null }; Q.cmdHistNav = true;
          inp.dispatchEvent(new Event('input'));
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        hIdx = Math.max(-1, hIdx - 1);
        inp.value = hIdx < 0 ? '' : hist[hIdx];
        draft = inp.value ? { revision: null } : null;
        Q.cmdHistNav = hIdx >= 0;
        inp.dispatchEvent(new Event('input'));
      } else if (e.key === 'Escape' || (e.key === 'Backspace' && e.shiftKey)) {
        e.preventDefault();
        inp.value = ''; hIdx = -1; Q.cmdHistNav = false; draft = null;
        inp.dispatchEvent(new Event('input'));
        if (e.key === 'Backspace') Q.feedback('COMMAND DRAFT · CLEARED');
      }
    });
    // Typing or deleting leaves history-browse mode so chips can return.
    inp.addEventListener('beforeinput', () => { Q.cmdHistNav = false; hIdx = -1; });
    inp.addEventListener('input', trackDraft);
    inp.addEventListener('input', paintCmdClear);
    inp.addEventListener('keyup', () => showSelection());
    // The line is only what you type, about 40 characters (most lines are three or four words). Context sits above
    // it: where it will land, the home space's state, and the selection. With COMMAND DETAILS on (MORE…, wide screens
    // only) the rest of the strip is the panel: SEL (the fixtures), RECENT (lines sent and how they went), DOES (what
    // this line will do) and NEXT (the grammar being typed). Otherwise the line takes the width.
    // #cmdac lives on document.body (check.js): fixed above the bar so PLAYBACK boards never cover it.
    const cell = (label, id, extra = '') => h('div', { class: 'cpcell' }, h('span', { class: 'cplbl' }, label), h('span', { id, class: `cpval ${extra}` }));
    return h('div', { id: 'cmd' }, h('div', { class: 'cmdmain' },
      h('div', { class: 'cmdinfo', onclick: () => { if (!Q.touch) return; const t = [...document.querySelectorAll('#cmd .cmdinfo > *')].map(el => el.title || el.textContent).filter(Boolean).join(' · '); if (t) Q.toast(t); } },
        h('span', { class: 'lbl', id: 'cmdlayer' }),
        h('span', { id: 'cmdtally' }),
        h('span', { class: 'lbl', id: 'cmdsel' }),
        h('span', { id: 'cmdhintslot' }),
        h('span', { class: 'res', id: 'cmdres', role: 'status' })),
      h('div', { class: 'cmdrow' },
        h('select', { id: 'cmdspace', 'aria-label': 'Home space', title: 'Home space for TAKE, RELEASE, SAFE and a new look. A channel number finds that fixture in any space.', onchange: e => Q.setSpace(e.target.value) }),
        h('span', { class: 'cmdwrap' }, inp),
        h('span', { id: 'cmdask' }),
        h('button', { id: 'cmdclear', class: 'cmdsub', onclick: () => {
          if (!inp.value) { clearSel(); return; }
          inp.value = ''; hIdx = -1; inp.dispatchEvent(new Event('input')); inp.focus(); Q.feedback('COMMAND DRAFT · CLEARED');
        } }, 'CLEAR LINE'),
        h('button', { class: 'on', onclick: () => { inp.focus(); inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); } }, 'ENTER'),
        h('button', { id: 'cmdhelp', class: 'cmdsub', title: 'Help (F1)', 'aria-label': 'Help', onclick: () => Q.help?.() }, '?'),
        h('button', { id: 'cmdmore', 'aria-label': 'Command details', 'aria-pressed': String(Q.cmdPanelOn()), 'aria-controls': 'cmdpanel', title: cmdMoreTitle(Q.cmdPanelOn()),
          onclick: () => Q.setCmdPanelOn(!Q.cmdPanelOn()) }, cmdMoreMark(Q.cmdPanelOn())))),
      h('div', { id: 'cmdpanel', 'aria-label': 'Command details' },
        cell('SEL', 'cpsel'), cell('RECENT', 'cprecent'), cell('DOES', 'cpdoes'), cell('NEXT', 'cpnext', 'dim')));
  }
  const EMPTY_CELL = '—';
  function paintRecent() {
    const el = $('#cprecent'); if (!el) return;
    if (!recent.length) { el.replaceChildren(h('span', { class: 'dim' }, EMPTY_CELL)); return; }
    el.replaceChildren(...recent.map(item => h('button', {
      type: 'button', class: `cprun ${item.ok ? 'ok' : 'bad'}`, title: `${item.line}${item.message ? ` · ${item.message}` : ''}\nTap to put it back on the line`,
      onclick: () => { const inp = $('#cmdline'); if (!inp) return; inp.value = item.line; inp.dispatchEvent(new Event('input')); inp.focus(); },
    }, `${item.ok ? '✓' : '✗'} ${item.line.toUpperCase()}`)));
  }
  function paintSelPanel() {
    const el = $('#cpsel'); if (!el) return;
    const targets = Q.bar?.targets || [];
    if (!targets.length) { el.textContent = 'NOTHING SELECTED'; el.title = ''; el.classList.add('dim'); return; }
    el.classList.remove('dim');
    const fixtures = Q.selectionFixtures?.(targets);
    if (!fixtures) { el.textContent = Q.bar.selection || EMPTY_CELL; el.title = el.textContent; return; }
    const SHOWN = 8, labels = fixtures.map(f => f.label);
    el.textContent = `${fixtures.length} · ${labels.slice(0, SHOWN).join(' · ')}${labels.length > SHOWN ? ` +${labels.length - SHOWN}` : ''}`;
    el.title = `${Q.bar.selection}\n${labels.join(', ')}`;
  }
  // From check.js on every change to the line: DOES says what Enter will do, NEXT the grammar being typed.
  let lastCheck = { state: 'empty', line: '' };
  Q.paintCmdPanel = (r = lastCheck) => {
    lastCheck = r;
    const does = $('#cpdoes'), nxt = $('#cpnext'); if (!does || !nxt) return;
    // A take-out line (GROUP keys AT) needs a second Enter (check.js): DOES says so in amber before and after the first.
    const text = r.state === 'ok' ? (r.help != null ? 'OPEN HELP'
      : r.armed ? `ENTER AGAIN: ${r.preview}` : r.confirm ? `→ ${r.preview} · ENTER TWICE`
      : r.preview ? `→ ${r.preview}` : EMPTY_CELL)
      : r.state === 'error' ? 'WON\u2019T RUN · FIX THE MARKED WORD' : r.state === 'incomplete' ? '… NOT FINISHED' : EMPTY_CELL;
    does.textContent = text;
    does.title = r.state === 'error' ? r.message || '' : text;
    does.className = `cpval ${r.state === 'ok' && r.confirm ? 'warn' : r.state === 'ok' && r.preview ? 'ok' : r.state === 'error' ? 'bad' : 'dim'}`;
    const syntax = Q.nextSyntax?.(r.line) || '';
    nxt.textContent = syntax || (r.line ? EMPTY_CELL : 'F1 FOR HELP · ↑ FOR THE LAST LINE');
    nxt.title = syntax;
  };
  function paintTally() {
    const el = $('#cmdtally'); if (!el) return;
    const st = Q.spaceState(Q.space), tags = [];
    if (st.onAir) tags.push(['ON AIR', 'air']);
    if (st.safe) tags.push(['SAFE', 'warn']);
    if (st.blackout) tags.push(['BLACKOUT', 'air']);
    if (st.programmer) tags.push([`PROG ${st.programmer}`, st.onStage ? 'prev' : '']);
    if (st.manual) tags.push([`MAN ${st.manual}`, 'man']);
    const key = tags.map(t => t.join(':')).join('|');
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    el.replaceChildren(...tags.map(([label, kind]) => h('span', { class: `tag ${kind}` }, label)));
  }
  function renderBar() {
    paintCmdClear();
    paintTally();
    paintSelPanel();
    if ($('#cprecent') && !$('#cprecent').childElementCount) paintRecent();
    if ($('#cpdoes') && !$('#cpdoes').textContent) Q.paintCmdPanel();
    const el = $('#cmdlayer');
    if (el && Q.bar) {
      el.textContent = Q.bar.text;
      el.title = Q.bar.selection ? `${Q.bar.text} · ${Q.bar.selection}` : Q.bar.text;
      el.className = 'lbl' + (Q.bar.onStage ? ' onstage' : '') + (Q.bar.layer === 'MANUAL' ? ' manual' : '');
    }
    const sel = $('#cmdspace');
    // Patch, config and the other whole-show pages are not "typed into" one space. The menu stays for
    // playback and for recording a look, where a command does not already name its target.
    const wholeShow = ['patch', 'config', 'triggers', 'tsl', 'show', 'diagnostics', 'kiosks'].includes(Q.page);
    if (sel) sel.hidden = wholeShow;
    if (el && Q.bar && wholeShow) {
      el.textContent = Q.page.toUpperCase();
      el.title = 'This page is the whole show. Type a channel number; it finds that fixture. The space menu is for playback and new looks.';
    }
    if (sel && Q.show && !wholeShow) {
      const key = Q.show.spaces.map(S => S.id).join(',');
      if (sel.dataset.spaces !== key) {
        sel.replaceChildren(...Q.show.spaces.map(S => h('option', { value: S.id, selected: S.id === Q.space }, S.name.toUpperCase())));
        sel.dataset.spaces = key;
      }
      if (Q.space && sel.value !== Q.space) sel.value = Q.space;
      for (const opt of sel.options) opt.selected = opt.value === Q.space;
    }
    paintSpacePending();
    showSelection();
  }
  const SPACE_TITLE = 'Home space for TAKE, RELEASE, SAFE and a new look. A channel number finds that fixture in any space.';
  function paintSpacePending() {
    const pending = !!(Q.space && Q.spaceCommitted && Q.space !== Q.spaceCommitted);
    const name = (Q.spaceOf()?.name || Q.space || '').toUpperCase();
    for (const [id, idleTitle] of [['cmdspace', SPACE_TITLE], ['phspace', 'Space']]) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.classList.toggle('pending', pending);
      el.title = pending ? `Home space changed to ${name} — run a command to clear` : idleTitle;
    }
  }
  // SELECTED CH 101 THRU 501, beside the layer. Hidden while the line already starts with that text.
  function showSelection() {
    const s = $('#cmdsel'); if (!s) return;
    const sel = Q.bar?.selection || '', line = ($('#cmdline')?.value || '').trim().toUpperCase();
    const show = sel && !line.startsWith(sel.toUpperCase());
    s.textContent = show ? `· SELECTED ${sel}` : '';
    s.title = show ? `Selected: ${sel}. CLEAR with an empty line clears it.` : '';
  }
  Q.showSelection = showSelection;
  // Feedback is output only: never put it in the executable field, draft, history or answer controls.
  let feedback = { text: '', bad: false, title: '' };
  const compactFeedback = () => h('div', { id: 'cmdcompact', class: 'm', role: 'status', hidden: true });
  function paintFeedback() {
    const compact = $('#cmdcompact');
    const useCompact = Q.phone || document.body.classList.contains('full');
    if (compact) compact.hidden = !useCompact || !feedback.text;
    const res = useCompact ? compact : $('#cmdres'); if (!res) return;
    if (res.textContent !== feedback.text) res.textContent = feedback.text;
    res.classList.toggle('bad', feedback.bad);
    res.title = feedback.title || feedback.text;
  }
  Q.feedback = (label, bad = false) => {
    feedback = { text: `UI · ${label}`.toUpperCase(), bad };
    paintFeedback();
  };
  // Non-command endpoints may return private data. Only a fixed, caller-supplied label and outcome go here.
  Q.actionResult = (label, r) => Q.feedback(`${label} · ${r.ok ? 'OK' : 'REFUSED'}`, !r.ok);
  Q.showResult = (echo, r) => {
    const msg = r.message || (r.ok === false ? 'REFUSED' : 'OK');
    const same = echo && String(msg).trim().toUpperCase() === String(echo).trim().toUpperCase();
    feedback = { text: (same ? echo : `${echo ? echo + '  →  ' : ''}${msg}`).toUpperCase(),
      bad: r.ok === false && !r.ask, title: r.help };
    paintFeedback();
    if (r.ok === false && !r.ask) Q.toast(r.message || 'REFUSED', true);
  };
  function renderQuestion(question) {
    const ask = $('#cmdask'); if (!ask) return;
    ask.replaceChildren();
    if (question) ask.append(h('span', { class: 'cmdquestion', title: question.question }, question.question),
      ...question.answers.map((a, n) => h('button', { class: n ? '' : 'on', title: a.line, onclick: async e => {
      if (!ask.contains(e.currentTarget)) return;
      // Remove synchronously so a double tap cannot answer the next question.
      ask.replaceChildren();
      const r = await barRequest({ answer: n }); if (r.bar) Q.bar = r.bar;
      Q.showResult(r.echo ?? a.line, r); renderQuestion(r.ask); Q.render();
      } }, a.label.toUpperCase())));
  }

  // ---------- ABOUT ----------
  // Version, build, where it runs, and the release check (AC, Dec 6). The check only reads the git remote.
  Q.updateText = u => !u ? 'NOT CHECKED YET'
    : !u.ok ? u.message
    : u.newer ? `UPDATE AVAILABLE: ${u.latest} (RUNNING ${u.current})`
    : u.branchBehind ? `NEWER COMMITS ON ORIGIN/${String(u.branch).toUpperCase()}`
    : `UP TO DATE${u.latest ? ` (LATEST RELEASE ${u.latest})` : ' (NO RELEASES YET)'}`;
  const ago = s => { const d = Math.floor(s / 86400), hh = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d}D ${hh}H` : hh ? `${hh}H ${m}M` : `${m}M`; };
  const kv = rows => h('div', { class: 'kv' }, ...rows.filter(r => r && r[1] != null && r[1] !== '').flatMap(([k, v]) => [h('span', {}, k), h('b', {}, String(v))]));
  let abBusy = false;
  Q.addPage('about', {
    mount(root) {
      root.append(h('div', { class: 'pad about' },
        h('div', { class: 'aboutgrid' },
          h('div', { class: 'panel', id: 'abver' }), h('div', { class: 'panel', id: 'abupd' }),
          h('div', { class: 'panel', id: 'abshow' }), h('div', { class: 'panel', id: 'abports' }),
          h('div', { class: 'panel', id: 'abapp' }),
          h('div', { class: 'panel', id: 'abdesign' }))));
      Q.call('GET', '/api/about').then(a => { if (a.ok) { Q.about = a; Q.render(); } });
    },
    render() {
      const a = Q.about; if (!a || !$('#abver')) return;
      const b = a.build || {}, u = a.update;
      $('#abver').replaceChildren(h('div', { class: 'hd' }, 'QLX'), h('div', { class: 'abbig' }, a.version), kv([
        ['COMMIT', b.commit ? `${b.commit}${b.dirty ? ' + LOCAL CHANGES' : ''}` : 'UNKNOWN'],
        ['BRANCH', b.branch], ['RELEASE', b.tag || (b.git ? 'NONE (UNTAGGED BUILD)' : null)],
        ['COMMIT DATE', b.date ? new Date(b.date).toLocaleString() : null],
        ['NODE', a.node], ['PLATFORM', a.platform], ['HOST', a.host],
        ['STARTED', new Date(a.started).toLocaleString()], ['UPTIME', ago(a.uptime)]]));
      $('#abupd').replaceChildren(h('div', { class: 'hd' }, 'UPDATES'),
        h('div', { class: `abstat ${u?.newer || u?.branchBehind ? 'warn' : u?.ok ? 'ok' : 'dim'}` }, abBusy ? 'CHECKING…' : Q.updateText(u)),
        kv([['LAST CHECK', u?.at ? new Date(u.at).toLocaleString() : 'NEVER'], ['SOURCE', b.git ? 'GIT REMOTE ORIGIN, TAGS vX.Y.Z' : null]]),
        h('div', { class: 'row', style: { marginTop: '10px' } },
          h('button', { disabled: abBusy || !b.git, onclick: async () => {
            abBusy = true; Q.render();
            const r = await Q.call('POST', '/api/about/check');
            Q.actionResult('CHECK FOR UPDATES', { ok: r.ok && r.update?.ok });
            abBusy = false; if (r.ok) Q.about = r; Q.render();
          } }, 'CHECK NOW')),
        h('div', { class: 'hd', style: { marginTop: '14px' } }, 'TO UPDATE'),
        h('pre', { class: 'abcmd' }, b.singleFile ? 'download the new release zip\nquit QLX, replace the app, start it' : 'git pull\nthen restart the server'),
        h('div', { class: 'dim m' }, 'NOTHING IS DOWNLOADED OR INSTALLED AUTOMATICALLY.'));
      const saved = Q.state?.saved ? (Q.state.saved.ok ? (Q.state.saved.at ? new Date(Q.state.saved.at).toLocaleString() : 'YES') : Q.state.saved.message) : null;
      const filePath = a.show?.file || '';
      $('#abshow').replaceChildren(h('div', { class: 'hd' }, 'SHOW'),
        h('div', { class: 'toolbar showpath-bar about-showpath' }, h('span', { class: 'ttl' }, 'ON DISK'),
          h('span', { class: 'count m path-clip', title: filePath }, filePath || '—')),
        h('div', { class: 'kv' },
          h('span', {}, 'NAME'), h('b', {}, a.show?.name || ''),
          h('span', {}, 'STATION'), h('b', {}, a.show?.station || ''),
          h('span', {}, 'SAVED'), h('b', {}, saved || '')),
        Q.show?.firstStart ? h('div', { class: 'about-demo-info showhelp-info' },
          h('p', { class: 'dim m' }, 'THIS STATION HAS AN EMPTY SHOW FILE. USE DEMO STARTERS FOR PATCH, PRESETS, AND LOOKS — OR CREATE YOUR OWN FROM SETUP · SHOW.'),
          h('button', { type: 'button', class: 'helplink', onclick: () => Q.demos(true) }, 'BROWSE DEMO SHOWS…')) : null);
      const p = a.ports || {}, on = v => (v ? v : 'OFF');
      // HTTPS and the installed app. A tablet trusts the box's CA once; the panel then installs as an app.
      const t = a.https, base = t?.port ? `https://${location.hostname}:${t.port}/` : null;
      const appStatus = Q.desktopShell ? 'DESKTOP SHELL'
        : Q.installed ? 'INSTALLED'
        : window.isSecureContext ? 'NOT INSTALLED'
        : 'NEEDS HTTPS';
      $('#abapp').replaceChildren(h('div', { class: 'hd' }, 'HTTPS AND APP'),
        kv([['THIS PAGE', location.protocol === 'https:' ? 'HTTPS' : 'HTTP'], ['APP', appStatus],
          ['HTTPS', t ? (t.port ? base : `OFF: ${String(t.error || '').toUpperCase()}`) : 'OFF (--no-https)'],
          ['CERTIFICATE', t ? (t.own ? `OWN: ${t.ca}` : t.ca) : null], ['CA SHA-256', t?.fingerprint], ['NAMES', t?.names?.join(', ')],
          ['RENEWS', t?.expires && !t.own ? `BY ${new Date(Date.parse(t.expires) - 30 * 864e5).toLocaleDateString()} (AUTOMATIC)` : null],
          ['NOT COVERED', t?.outside?.length ? t.outside.join(', ') : null]]),
        h('div', { class: 'row', style: { marginTop: '10px' } },
          t?.fingerprint && t.port ? h('a', { class: 'btn', href: '/qlx-ca.crt', download: 'qlx-ca.crt' }, 'CA CERTIFICATE') : null,
          base && location.protocol !== 'https:' ? h('a', { class: 'btn', href: base }, 'OPEN HTTPS') : null,
          !Q.desktopShell && Q.installPrompt ? h('button', { class: 'primary', onclick: async () => { const p = Q.installPrompt; Q.installPrompt = null; p.prompt(); await p.userChoice; Q.render(); } }, 'INSTALL APP') : null),
        h('div', { class: 'dim m', style: { marginTop: '8px' } }, Q.desktopShell ? '' : Q.ios && window.isSecureContext && !Q.installed ? 'IPAD: SHARE > ADD TO HOME SCREEN' : t?.fingerprint ? 'TRUST THE CA ONCE PER TABLET: docs/INSTALL.md' : ''));
      $('#abports').replaceChildren(h('div', { class: 'hd' }, 'PORTS'), kv([['HTTP', p.http], ['HTTPS', on(p.https)], ['ROSSTALK TCP', on(p.rosstalk)], ['CLOSURES UDP', on(p.closures)], ['OSC UDP', on(p.osc)], ['sACN', a.sacn ? 'ON' : 'OFF'], ['TSL', a.tsl ? 'ON' : 'OFF']]));
      const talentCount = Object.keys(Q.show?.talent || {}).filter(id => !id.startsWith('_')).length;
      $('#abdesign')?.replaceChildren(
        h('div', { class: 'hd' }, 'DESIGN BOOK'),
        h('div', { class: 'dim m' }, 'Dec 5 control-model catalog · shared chrome vs page body'),
        kv([
          ['EDIT · TALENT', talentCount ? `${talentCount} PEOPLE IN SHOW` : 'ROUTE LIVE · SEED SAMPLE SHOW'],
          ['SHARED CHROME', 'MODES · VIEW RAIL · CMD · STAT RAIL'],
          ['DELTA READOUT', 'LOOK → LOOK + TALENT · FIXED 44×64 COLUMNS'],
        ]),
        h('div', { class: 'row', style: { marginTop: '10px' } },
          h('button', { onclick: async () => { if (Q.mode !== 'edit' && !await Q.setMode('edit')) return; Q.go('talent'); } }, 'EDIT · TALENT')));
    },
  });

  // Once an option is picked the select lets go of focus, so the page goes back to drawing on every tick.
  document.addEventListener('change', e => { if (e.target.tagName === 'SELECT' && $('#page')?.contains(e.target)) { e.target.blur(); Q.render(); } });
  setInterval(renderStat, 10000);
  // Installable app (PWA): the service worker needs a secure context (HTTPS or localhost). Chrome and Edge offer
  // an install prompt, kept for ABOUT > INSTALL APP; iPad installs from Share > Add to Home Screen.
  // Tauri WebView is the desktop shell — show DESKTOP SHELL instead of PWA NOT INSTALLED.
  Q.desktopShell = !!(window.__TAURI_INTERNALS__ || window.__TAURI__);
  Q.ios = /iPad|iPhone/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  Q.installed = matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone === true;
  if (window.isSecureContext && navigator.serviceWorker) navigator.serviceWorker.register('/sw.js').catch(() => {});
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); Q.installPrompt = e; if (Q.page === 'about') Q.render(); });
  addEventListener('appinstalled', () => { Q.installPrompt = null; Q.installed = true; if (Q.page === 'about') Q.render(); });
  Q.applyCmdChipStyle();
  connect();
})();
