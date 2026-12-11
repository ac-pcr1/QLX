// QLX web UI: SETUP pages, behind the shared Setup PIN (AC, Dec 6: the PIN guards config, triggers, TSL,
// universes and patch, nothing else). Every save is one { op: 'config', section, key, value } command; the server
// reloads the whole show as if from disk and refuses the edit with the first error (a patch overlap, a trigger that
// points nowhere), so a bad save never reaches the stage.
//
// CONFIG:   spaces (name, universes and sACN priority, sync, fades, MANUAL on TAKE, work lights) and sACN output.
// TRIGGERS: GPI, RossTalk and closure inputs, each typed as a command line (TAKE LOOK DAY ; TAKE OVERLAY BG-RED).
// TSL:      the multiviewer tally (UMD) target per space.
// PATCH:    a 512-address grid per universe and the fixtures on it. BY ADDRESS: type 6/14 and see the channel,
//           or patch a channel onto that address when it is free. Native qlx-patch review → confirm → apply
//           fills the Design Book impact table and address excerpt (primary + also) without driving sACN.
(() => {
  const Q = window.QLX;
  const { h, $ } = Q;
  const U = s => String(s ?? '').toUpperCase();
  const save = async (section, key, value, what) => {
    const r = await Q.send({ op: 'config', section, key, value });
    if (r.ok) Q.toast(r.message || `SAVED ${what || ''}`);
    return r;
  };
  const num = v => (v === '' || v == null ? null : Number(v));
  const field = (label, input) => [h('label', {}, label), input];
  // Dimmer curves (AC, 2026-12-06). CUSTOM: in:out points in %; two points at one "in" make a step.
  const CURVE_OPTS = [['linear', 'LINEAR (default)'], ['s', 'S'], ['square', 'SQUARE'], ['log', 'LOG'], ['custom', 'CUSTOM']];
  const inp = (value, attrs = {}) => h('input', { class: 'm', value: value ?? '', ...attrs });
  const sel = (value, opts, attrs = {}) => h('select', attrs, opts.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l)));
  // Setup pages draw when they open and when the show changes, never on the twice-a-second state tick, so a form
  // being typed into is never redrawn under the cursor.
  const page = (id, draw) => {
    let el = null;
    const redraw = () => el && draw(el);
    Q.addPage(id, { mount(root) { el = root; draw(root); }, leave() { el = null; } });
    return redraw;
  };

  // ---------- CONFIG ----------
  let cfgSpace = null;
  const redrawConfig = page('config', async root => {
    {
      const doc = await Q.loadDoc();
      const spaces = doc.spaces || {};
      if (!spaces[cfgSpace]) cfgSpace = Object.keys(spaces)[0] || null;
      const S = spaces[cfgSpace] || {};
      const unis = Array.isArray(S.universes) ? S.universes.map(String) : Object.entries(S.universes || {}).map(([u, o]) => (o?.priority != null ? `${u}:${o.priority}` : u));
      const f = {
        name: inp(S.name), universes: inp(unis.join(', '), { placeholder: '1, 2:120  (universe[:priority])' }), priority: inp(S.priority, { type: 'number', min: 0, max: 200 }),
        sync: inp(S.sync, { type: 'number', min: 1 }), fi: inp(S.fade?.intensity, { type: 'number', step: 0.1, min: 0 }), fc: inp(S.fade?.color, { type: 'number', step: 0.1, min: 0 }),
        fo: inp(S.fade?.other, { type: 'number', step: 0.1, min: 0 }), bf: inp(S.backFade, { type: 'number', step: 0.1, min: 0, placeholder: '2' }), mot: sel(S.manualOnTake || 'clear', [['clear', 'CLEAR (default)'], ['keep', 'KEEP']]),
      };
      const sid = cfgSpace;
      // Saves start from the show as it is now (another editor on this page may have saved since it was drawn).
      const saveSpace = async () => {
        const universes = {};
        for (const part of f.universes.value.split(/[,\s]+/).filter(Boolean)) {
          const [u, p] = part.split(':');
          universes[u] = p != null && p !== '' ? { priority: Number(p) } : {};
        }
        const cur = (await Q.loadDoc()).spaces?.[sid] || S;
        const value = { ...cur, name: f.name.value.trim() || sid, universes };
        const set = (k, v) => { if (v == null || Number.isNaN(v)) delete value[k]; else value[k] = v; };
        set('priority', num(f.priority.value)); set('sync', num(f.sync.value)); set('backFade', num(f.bf.value));
        value.fade = { ...(cur.fade || {}) };
        for (const [k, el] of [['intensity', f.fi], ['color', f.fc], ['other', f.fo]]) { const v = num(el.value); if (v == null) delete value.fade[k]; else value.fade[k] = v; }
        if (f.mot.value === 'keep') value.manualOnTake = 'keep'; else delete value.manualOnTake;
        return save('spaces', sid, value, U(sid));
      };
      const O = doc.output || {};
      const o = { rate: inp(O.rateHz ?? 40, { type: 'number', min: 1, max: 44 }), src: inp(O.sourceName ?? 'QLX'), pr: inp(O.priority ?? 150, { type: 'number', min: 0, max: 200 }),
        strobe: sel(O.strobe || 'lock', [['lock', 'LOCKED: SHUTTER OPEN (default)'], ['allow', 'ALLOWED']]) };
      // Work lights (SAFE): what WORK LIGHTS brings up over everything in this space. Edited as a draft until SAVE SAFE;
      // RECORD FROM PROGRAMMER replaces them with the programmer (the RECORD SAFE command).
      const P = await import('/qlx-src/params.js');
      const fixtureOf = id => Q.show?.fixtures?.[id];
      const fixIds = Object.keys(Q.show?.fixtures || {}).filter(id => fixtureOf(id).space === cfgSpace);
      const grpIds = Object.entries(Q.show?.groups || {}).filter(([, G]) => G.members.length && G.members.every(m => fixtureOf(m)?.space === cfgSpace)).map(([id]) => id);
      const targetName = t => (Q.show?.groups?.[t] ? `GROUP ${U(Q.show.groups[t].name || t)}` : U(fixtureOf(t)?.label || t));
      const paramsOf = t => [...new Set((Q.show?.groups?.[t]?.members ?? [t]).flatMap(m => fixtureOf(m)?.params || []))].filter(p => !P.isStrobe(p));
      const savedSafe = S.safe || {};
      const safeDraft = structuredClone(savedSafe);
      const safeRows = h('table', { class: 't' });
      const safeStatus = h('span', { class: 'r' });
      const safeSaveBtn = h('button', { class: 'on' }, 'SAVE SAFE');
      const safeUndoBtn = h('button', {}, 'UNDO CHANGES');
      const paintSafeStatus = () => {
        const dirty = JSON.stringify(safeDraft) !== JSON.stringify(savedSafe);
        safeStatus.textContent = dirty ? 'UNSAVED CHANGES' : Object.keys(savedSafe).length ? 'SAVED' : 'NONE: NO WORK LIGHTS BUTTON';
        safeStatus.classList.toggle('warn', dirty);
        safeSaveBtn.disabled = !dirty; safeUndoBtn.disabled = !dirty;
      };
      const valueIn = (t, p, v) => {
        const [lo, hi] = P.rangeOf(p);
        const el = inp(v, { type: 'number', min: lo, max: hi, step: 'any', style: { width: '110px' } });
        el.addEventListener('input', () => {
          const n = Number(el.value), ok = el.value !== '' && Number.isFinite(n) && n >= lo && n <= hi;
          el.classList.toggle('bad', !ok);
          if (ok) safeDraft[t][p] = n;
          paintSafeStatus();
        });
        return el;
      };
      const removeSafe = (t, p) => { if (p == null) delete safeDraft[t]; else { delete safeDraft[t][p]; if (!Object.keys(safeDraft[t]).length) delete safeDraft[t]; } paintSafe(); };
      const addTarget = sel('', [['', 'TARGET…'], ...grpIds.map(id => [id, targetName(id)]), ...fixIds.map(id => [id, targetName(id)])]);
      const addParam = sel('', []);
      const addValue = inp(100, { type: 'number', step: 'any', style: { width: '110px' } });
      const fillParams = () => {
        const ps = addTarget.value ? paramsOf(addTarget.value) : [];
        addParam.replaceChildren(...ps.map(p => h('option', { value: p }, U(p))));
        if (ps.includes('intensity')) addParam.value = 'intensity';
        addValue.value = P.HOME_DEFAULT[addParam.value] != null && addParam.value !== 'intensity' ? P.HOME_DEFAULT[addParam.value] : 100;
      };
      addTarget.addEventListener('change', fillParams);
      addParam.addEventListener('change', () => { addValue.value = addParam.value === 'intensity' ? 100 : P.HOME_DEFAULT[addParam.value] ?? 0; });
      const addSafe = () => {
        const t = addTarget.value, p = addParam.value, n = Number(addValue.value);
        if (!t || !p) return Q.toast('PICK A TARGET AND A PARAMETER', true);
        const [lo, hi] = P.rangeOf(p);
        if (addValue.value === '' || !Number.isFinite(n) || n < lo || n > hi) return Q.toast(`${U(p)} MUST BE ${lo}..${hi}`, true);
        if (typeof safeDraft[t]?.preset === 'string') return Q.toast(`${targetName(t)} TAKES A WHOLE PALETTE: REMOVE THAT ROW FIRST`, true);
        (safeDraft[t] ||= {})[p] = n;
        paintSafe();
      };
      const paintSafe = () => {
        const rows = [];
        for (const [t, block] of Object.entries(safeDraft)) {
          const known = Q.show?.groups?.[t] || fixtureOf(t) ? '' : ' (NOT IN THIS SHOW)';
          if (typeof block?.preset === 'string') {
            rows.push(h('tr', {}, h('td', {}, targetName(t) + known), h('td', { class: 'dim' }, 'ALL'), h('td', { class: 'dim m' }, `PALETTE ${U(Q.show?.presets?.[block.preset]?.name || block.preset)}`),
              h('td', { class: 'acts' }, h('button', { onclick: () => removeSafe(t) }, 'REMOVE'))));
            continue;
          }
          for (const [p, v] of Object.entries(block || {})) {
            const unit = P.parameterSpec(p).unit;
            rows.push(h('tr', {}, h('td', {}, targetName(t) + known), h('td', {}, `${U(p)}${unit ? ` ${unit}` : ''}`),
              h('td', {}, typeof v === 'number' ? valueIn(t, p, v) : h('span', { class: 'dim m' }, v?.preset ? `PALETTE ${U(Q.show?.presets?.[v.preset]?.name || v.preset)}` : JSON.stringify(v))),
              h('td', { class: 'acts' }, h('button', { onclick: () => removeSafe(t, p) }, 'REMOVE'))));
          }
        }
        safeRows.replaceChildren(h('tr', {}, ['TARGET', 'PARAMETER', 'VALUE', ''].map(x => h('th', {}, x))),
          ...(rows.length ? rows : [h('tr', {}, h('td', { colspan: 4, class: 'dim' }, 'NO WORK LIGHTS IN THIS SPACE YET. ADD A ROW BELOW, OR SET LEVELS AND RECORD FROM PROGRAMMER.'))]),
          h('tr', {}, h('td', {}, addTarget), h('td', {}, addParam), h('td', {}, addValue), h('td', { class: 'acts' }, h('button', { onclick: addSafe }, '+ ADD'))));
        paintSafeStatus();
      };
      const resetSafe = () => { for (const k of Object.keys(safeDraft)) delete safeDraft[k]; Object.assign(safeDraft, structuredClone(savedSafe)); };
      safeUndoBtn.onclick = () => { resetSafe(); paintSafe(); };
      const recordSafe = async () => {
        const cmd = { op: 'record', space: cfgSpace, kind: 'safe', mode: 'record' };
        let r = await Q.send(cmd, { quiet: true });
        if (r.ask && await Q.confirm(`Replace the work lights in ${U(S.name || cfgSpace)} with the programmer?`, 'REPLACE', true)) r = await Q.send({ ...cmd, replace: true }, { quiet: true });
        if (r.ok) { Q.toast(r.message); safeGuard.discard(); }
      };
      const testBtn = h('button', { title: 'SAFE on this space now, with the saved values' });
      const paintTest = on => { testBtn.textContent = on ? 'TEST: WORK LIGHTS OFF' : 'TEST: WORK LIGHTS ON'; testBtn.classList.toggle('warn', on); };
      testBtn.onclick = async () => {
        const on = !Q.spaceState(cfgSpace).safe;
        const r = await Q.send({ op: 'panic', space: cfgSpace, on }, { quiet: true });
        if (r.ok) paintTest(on);
      };
      paintTest(!!Q.spaceState(cfgSpace).safe);
      paintSafe();
      f.mot.addEventListener('change', () => Q.feedback(`SPACE DRAFT · MANUAL ON TAKE ${f.mot.value}`));
      o.strobe.addEventListener('change', () => Q.feedback(`OUTPUT DRAFT · STROBE ${o.strobe.value === 'allow' ? 'ALLOWED' : 'LOCKED'}`));
      const saveOutput = async () => {
        const strobe = o.strobe.value === 'allow' ? 'allow' : 'lock';
        const cur = (await Q.loadDoc()).output || O;
        if (strobe === 'allow' && cur.strobe !== 'allow' && !(await Q.confirm('Allow strobe? Looks, presets, FX and the programmer can then strobe fixtures.', 'ALLOW STROBE', true))) return { ok: false };
        return save('output', null, { ...cur, rateHz: num(o.rate.value), sourceName: o.src.value.trim() || 'QLX', priority: num(o.pr.value), strobe }, 'OUTPUT');
      };
      const spaceBar = h('div', { class: 'full row actbar' }, h('button', { class: 'on', onclick: () => spaceGuard.save() }, 'SAVE SPACE'),
        h('button', { class: 'danger', onclick: async () => { if (await Q.confirm(`Delete space ${U(sid)}? Remove its fixtures, looks and triggers first.`, 'DELETE', true)) save('spaces', sid, null, U(sid)); } }, 'DELETE SPACE'));
      const spaceForm = h('div', { class: 'form' },
        field('NAME', f.name), field('UNIVERSES', f.universes), field('SACN PRIORITY', f.priority), field('SYNC UNIVERSE', f.sync),
        field('FADE INTENSITY S', f.fi), field('FADE COLOUR S', f.fc), field('FADE OTHER S', f.fo), field('BACK FADE S', f.bf), field('MANUAL ON TAKE', f.mot), spaceBar);
      const spaceGuard = Q.watchForm({ id: 'config:space', label: `SPACE ${U(sid)}`, scope: spaceForm, bar: spaceBar, save: saveSpace });
      const safeBar = h('div', { class: 'row actbar' }, safeSaveBtn, safeUndoBtn,
        h('button', { onclick: recordSafe, title: 'RECORD SAFE: the programmer becomes the work lights' }, 'RECORD FROM PROGRAMMER'),
        testBtn,
        Object.keys(savedSafe).length ? h('button', { class: 'danger', onclick: async () => {
          if (!await Q.confirm(`Clear the work lights in ${U(S.name || sid)}? The WORK LIGHTS button goes away.`, 'CLEAR', true)) return;
          const r = await save('spaces', [sid, 'safe'], null, `${U(sid)} SAFE`); if (r.ok) safeGuard.discard();
        } }, 'CLEAR SAFE') : null);
      const safePanel = h('div', { class: 'panel safecfg', style: { marginTop: '12px' } }, h('div', { class: 'hd' }, 'WORK LIGHTS (SAFE)', safeStatus),
        h('p', { class: 'dim', style: { margin: '0 0 8px' } }, 'WORK LIGHTS puts these values over everything in this space, with no fade, and holds strobes open. GM and BLACKOUT do not dim them. Typed: RECORD SAFE · UPDATE SAFE.'),
        safeRows, safeBar);
      const safeGuard = Q.watchForm({ id: 'config:safe', label: `WORK LIGHTS ${U(sid)}`, scope: safePanel, bar: safeBar,
        dirty: () => JSON.stringify(safeDraft) !== JSON.stringify(savedSafe),
        save: () => save('spaces', [sid, 'safe'], Object.keys(safeDraft).length ? safeDraft : null, `${U(sid)} SAFE`), discard: resetSafe });
      safeSaveBtn.onclick = () => safeGuard.save();
      const outBar = h('div', { class: 'full row actbar' }, h('button', { class: 'on', onclick: () => outGuard.save() }, 'SAVE OUTPUT'));
      const outForm = h('div', { class: 'form' }, field('FRAMES A SECOND', o.rate), field('SOURCE NAME', o.src), field('DEFAULT PRIORITY', o.pr), field('STROBE', o.strobe),
        h('div', { class: 'full dim m' }, 'STROBE LOCKED: EVERY STROBE AND SHUTTER HELD OPEN, WHATEVER LOOKS, PRESETS, FX OR THE PROGRAMMER SET. SAFE ALWAYS HOLDS THEM OPEN.'),
        h('div', { class: 'full row' },
          h('button', { onclick: () => Q.openStatus('sacn') }, 'sACN MONITOR'),
          h('button', { onclick: () => Q.openStatus('log') }, 'TRIGGER LOG')),
        outBar);
      const outGuard = Q.watchForm({ id: 'config:output', label: 'SACN OUTPUT', scope: outForm, bar: outBar, save: saveOutput });
      root.replaceChildren(h('div', { class: 'pad setup2' },
        h('div', { class: 'panel list' }, h('div', { class: 'hd' }, 'SPACES'),
          Object.entries(spaces).filter(([id]) => !id.startsWith('_')).map(([id, x]) => h('button', { class: id === cfgSpace ? 'sel' : '', onclick: () => {
            if (cfgSpace === id) return;
            Q.leaving(() => { Q.feedback(`CONFIG SPACE · ${x.name || id}`); cfgSpace = id; redrawConfig(); });
          } }, U(x.name || id))),
          h('button', { onclick: () => Q.leaving(async () => {
            const id = await Q.prompt('Space ID (letters, digits, - _ .)'); if (!id) return;
            const u = await Q.prompt('Universe'); if (!u) return;
            const r = await save('spaces', id, { name: id, universes: { [u]: {} } }, U(id)); if (r.ok) cfgSpace = id;
          }) }, '+ SPACE')),
        h('div', {},
          h('div', { class: 'panel' }, h('div', { class: 'hd' }, `SPACE ${U(sid)}`, h('span', { class: 'r' }, 'HOME, HOME PALETTE: SHOW FILE')), spaceForm),
          h('div', { class: 'panel', style: { marginTop: '12px' } }, h('div', { class: 'hd' }, 'SACN OUTPUT'), outForm),
          safePanel)));
    }
  });

  // ---------- TRIGGERS ----------
  const KINDS = [['gpi', 'GPI', 'GPI number'], ['rosstalk', 'ROSSTALK', 'GPI number or word'], ['closures', 'CLOSURES', 'closure input name']];
  // A trigger line: one or more command lines split by ';', each parsed by the server's parser (playback only).
  async function parseTrigger(text, space) {
    const parts = String(text).split(';').map(s => s.trim()).filter(Boolean);
    if (!parts.length) return { ok: false, message: 'EMPTY' };
    const cmds = [], echo = [];
    for (const p of parts) {
      const r = await Q.parse(p, { playback: true, space });
      if (!r.ok) return { ok: false, message: r.message, incomplete: r.incomplete };
      cmds.push(...r.commands); echo.push(r.echo);
    }
    return { ok: true, cmds, echo: echo.join(' ; ') };
  }
  let trigQ = '';
  const redrawTriggers = page('triggers', async root => {
    {
      const doc = await Q.loadDoc();
      const T = doc.triggers || {};
      const space = Q.space;
      const rows = [];
      for (const [kind] of KINDS) for (const [k, v] of Object.entries(T[kind] || {})) if (!k.startsWith('_')) rows.push({ kind, key: k, v });
      const stored = rows.map(r => { const v = r.v; const open = v && !Array.isArray(v) ? v.onOpen : null; const main = open ? (({ onOpen, ...rest }) => rest)(v) : v; return [main, open]; });
      const printed = rows.length ? (await Q.call('POST', '/api/print', { cmds: stored.flatMap(([a, b]) => [a ?? [], b ?? []]) })).lines : [];
      const row = (kind, key, line, openLine, isNew = false) => {
        const keyIn = inp(key, { style: { width: '120px' }, placeholder: KINDS.find(x => x[0] === kind)[2], disabled: !isNew });
        const lineIn = inp(line, { class: 'cl m', placeholder: 'TAKE LOOK DAY ; TAKE OVERLAY BG-RED' });
        const openIn = kind === 'closures' ? inp(openLine, { class: 'cl m', placeholder: 'ON OPEN (optional)' }) : null;
        const echo = h('div', { class: 'echo' });
        const check = async () => {
          const r = await parseTrigger(lineIn.value, space);
          lineIn.classList.toggle('bad', !r.ok && !r.incomplete);
          echo.className = 'echo' + (r.ok ? '' : ' bad');
          echo.textContent = r.ok ? `= ${r.echo}` : r.message;
          return r;
        };
        let t; lineIn.addEventListener('input', () => { clearTimeout(t); t = setTimeout(check, 150); });
        const go = async () => {
          const k = keyIn.value.trim(); if (!k) return Q.toast('NEEDS AN INPUT NAME', true);
          const r = await check(); if (!r.ok) return Q.toast(r.message, true);
          let open = null;
          if (openIn?.value.trim() && r.cmds.length > 1) return Q.toast('ON OPEN NEEDS ONE COMMAND ON CLOSE', true);
          if (openIn?.value.trim()) { const o = await parseTrigger(openIn.value, space); if (!o.ok) return Q.toast(`ON OPEN: ${o.message}`, true); open = o.cmds; }
          return save('triggers', [kind, k], open ? { ...r.cmds[0], onOpen: open.length === 1 ? open[0] : open } : (r.cmds.length === 1 ? r.cmds[0] : r.cmds), `${U(kind)} ${U(k)}`);
        };
        if (line) check();
        // New-input rows always show; saved ones carry their name and line for FIND.
        const tr = h('tr', { class: 'trow', ...(isNew ? {} : { 'data-q': `${kind} ${key} ${line || ''} ${openLine || ''}`.toLowerCase() }) }, h('td', {}, keyIn), h('td', {}, lineIn, openIn, echo),
          h('td', { class: 'acts' }, h('button', { class: 'on', onclick: () => guard.save() }, 'SAVE'),
            isNew ? null : Q.more(`${kind} ${key}`, [{ label: 'DELETE…', danger: true, run: async () => { if (await Q.confirm(`Delete ${U(kind)} ${U(key)}?`, 'DELETE', true)) save('triggers', [kind, key], null); } }])));
        const guard = Q.watchForm({ id: `trigger:${kind}:${isNew ? '+new' : key}`, label: `${U(kind)} ${isNew ? 'NEW INPUT' : U(key)}`, scope: tr, bar: tr, compact: true, save: go });
        return tr;
      };
      const count = h('span', { class: 'dim m' }, '');
      const runFind = () => { const [n, all] = filterRows('trigs', trigQ); count.textContent = trigQ ? `${n} OF ${all}` : `${all} TRIGGERS`; };
      const find = Q.findBox('trigq', 'FIND: INPUT, LOOK, OVERLAY OR ANY WORD OF THE LINE', e => { trigQ = e.target.value.trim().toLowerCase(); runFind(); });
      find.value = trigQ;
      root.replaceChildren(h('div', { class: 'pad', id: 'trigs' },
        h('p', { class: 'dim', style: { marginTop: 0 } }, `Command-line syntax, playback commands only. No SPACE: runs in ${U(space)}. With ON OPEN, ON CLOSE takes one command.`),
        h('div', { class: 'row findrow' }, find, count),
        ...KINDS.map(([kind, label]) => h('div', { class: 'panel', style: { marginBottom: '12px' } },
          h('div', { class: 'hd' }, label),
          h('table', { class: 't' },
            ...rows.map((r, i) => r.kind === kind ? row(kind, r.key, printed[2 * i], printed[2 * i + 1], false) : null).filter(Boolean),
            row(kind, '', '', '', true))))));
      runFind();
    }
  });

  // ---------- TSL ----------
  const redrawTsl = page('tsl', async root => {
    {
      const doc = await Q.loadDoc();
      const spaces = Object.entries(doc.spaces || {}).filter(([id]) => !id.startsWith('_'));
      root.replaceChildren(h('div', { class: 'pad' },
        h('p', { class: 'dim', style: { marginTop: 0 } }, 'Tally to the multiviewer (TSL UMD): each space sends its look name and ON AIR, SAFE and FX state to one display index.'),
        h('table', { class: 't' }, h('tr', {}, ['SPACE', 'PROTOCOL', 'HOST', 'PORT', 'VERSION', 'INDEX', 'STATUS', ''].map(x => h('th', {}, x))),
          spaces.map(([id, S]) => {
            const t = S.tsl || {};
            const f = { protocol: sel(t.protocol || 'udp', [['udp', 'UDP'], ['tcp', 'TCP']]), host: inp(t.host, { placeholder: '10.0.0.20' }), port: inp(t.port, { type: 'number', style: { width: '90px' } }),
              version: sel(t.version ?? 5, [[5, '5.0'], [3.1, '3.1']]), index: inp(t.index ?? 0, { type: 'number', style: { width: '80px' } }) };
            const go = async () => {
              const cur = (await Q.loadDoc()).spaces?.[id]?.tsl || t;
              return save('spaces', [id, 'tsl'], { ...cur, protocol: f.protocol.value, host: f.host.value.trim(), port: num(f.port.value), version: Number(f.version.value), index: num(f.index.value) }, `${U(id)} TSL`);
            };
            const tr = h('tr', {}, h('td', {}, U(S.name || id)), h('td', {}, f.protocol), h('td', {}, f.host), h('td', {}, f.port), h('td', {}, f.version), h('td', {}, f.index),
              h('td', { class: 'dim', id: `tslst-${id}` }, S.tsl ? '' : 'OFF'),
              h('td', { class: 'acts' }, h('button', { class: 'on', onclick: () => guard.save() }, 'SAVE'), S.tsl ? h('button', { class: 'danger', onclick: () => save('spaces', [id, 'tsl'], null, `${U(id)} TSL`) }, 'OFF') : null));
            const guard = Q.watchForm({ id: `tsl:${id}`, label: `${U(S.name || id)} TSL`, scope: tr, bar: tr, compact: true, save: go });
            return tr;
          }))));
      const hl = await Q.call('GET', '/api/health');
      for (const d of Object.values(hl.tsl?.destinations || {})) { const el = d.space && $(`#tslst-${CSS.escape(d.space)}`); if (el) el.textContent = d.ok ? `SENDING · ${U(d.text)}` : `ERR ${U(d.error)}`; }
    }
  });

  // ---------- PATCH ----------
  let uni = null, pick = null, newAt = null, pinAddr = null;
  // The address field stays on the page. U/A is universe/address (3/344). ABS counts from 1: universe 1 is 1–512, so 1366 is 3/342.
  let catchAbs = false, catchText = '', catchCh = '', catchFocus = null, catchKey = '';
  const SPACE_HUE = [210, 168, 262, 28, 332, 145];
  // Fixture list: find filters rows in place (no redraw, so typing keeps focus) and keeps its text across redraws.
  let patchQ = '';
  // Native Patch review state (Design Book impact table). Reserved space keeps neighbouring controls steady.
  const patchNative = {
    profile: '', mode: '', pick: null, token: null, review: null, status: '',
    available: null, busy: false, moves: {}, focus: null,
  };
  const filterRows = (table, q) => {
    let n = 0, all = 0;
    for (const tr of document.querySelectorAll(`#${table} tr[data-q]`)) { all++; const on = !q || tr.dataset.q.includes(q); tr.hidden = !on; if (on) n++; }
    return [n, all];
  };
  const patchFind = () => {
    const count = h('span', { class: 'dim m' }, '');
    const box = Q.findBox('patchq', 'FIND: ADDRESS, NAME, ID OR PROFILE', e => { patchQ = e.target.value.trim().toLowerCase(); const [n, all] = filterRows('patchtab', patchQ); count.textContent = patchQ ? `${n} OF ${all}` : ''; });
    box.value = patchQ;
    requestAnimationFrame(() => { const [n, all] = filterRows('patchtab', patchQ); count.textContent = patchQ ? `${n} OF ${all}` : ''; });
    return h('div', { class: 'row findrow' }, box, count);
  };
  const patchSort = Q.sorter('patch', { addr: Q.byNum(([, f]) => f.address), label: Q.byText(([id, f]) => f.label || id), profile: Q.byText(r => r[3]), ch: Q.byNum(r => r[2]) }, { key: 'addr', dir: 1 }, () => redrawPatch());
  const cloneMode = mode => JSON.parse(JSON.stringify(mode || {}));
  const moveKey = (id, index) => `${id}:${index}`;
  const stagedMoves = () => Object.entries(patchNative.moves).map(([key, v]) => {
    const [fixture, index] = key.split(':');
    return { fixture, index: Number(index), universe: Number(v.universe), address: Number(v.address) };
  }).filter(m => m.fixture && Number.isFinite(m.index) && Number.isFinite(m.universe) && Number.isFinite(m.address));
  const impactVerdict = row => {
    const issues = (row.placements || []).flatMap(p => p.issues || []);
    if (!issues.length) return { label: 'FITS', bad: false };
    const codes = [...new Set(issues.map(p => String(p.code || 'issue').toUpperCase()))];
    return { label: codes[0] || 'BLOCKED', bad: true };
  };
  const sayPlace = (u, a, n) => `U${u}/${String(a).padStart(3, '0')}–${String(a + n - 1).padStart(3, '0')}`;
  const buildNativePatch = (doc, profiles) => {
    const catalog = Object.entries(profiles).filter(([id]) => id && !String(id).startsWith('_'))
      .map(([id, p]) => ({
        id,
        name: p?.name || id,
        modes: Object.keys(p?.modes || {}).filter(m => m && !String(m).startsWith('_')),
      })).filter(p => p.modes.length);
    if (!catalog.length) {
      return h('div', { class: 'panel patch-native', id: 'patch-native' },
        h('div', { class: 'hd' }, 'NATIVE PATCH REVIEW', h('span', { class: 'r dim' }, 'NO PROFILES')),
        h('p', { class: 'dim m patch-native-status' }, 'Add a fixture profile before reviewing Patch.'));
    }
    if (!catalog.some(p => p.id === patchNative.profile)) patchNative.profile = catalog[0].id;
    const entry = catalog.find(p => p.id === patchNative.profile) || catalog[0];
    if (!entry.modes.includes(patchNative.mode)) patchNative.mode = entry.modes[0];
    const profileSel = sel(patchNative.profile, catalog.map(p => [p.id, U(p.name || p.id)]), { id: 'npatch-profile', 'aria-label': 'Profile for native review' });
    const modeSel = sel(patchNative.mode, entry.modes.map(m => [m, U(m)]), { id: 'npatch-mode', 'aria-label': 'Mode for native review' });
    profileSel.addEventListener('change', () => {
      patchNative.profile = profileSel.value;
      patchNative.mode = '';
      patchNative.token = null; patchNative.review = null; patchNative.moves = {}; patchNative.pick = null;
      redrawPatch();
    });
    modeSel.addEventListener('change', () => {
      patchNative.mode = modeSel.value;
      patchNative.token = null; patchNative.review = null; patchNative.moves = {}; patchNative.pick = null;
      redrawPatch();
    });
    const review = patchNative.review;
    const affected = Array.isArray(review?.affected) ? review.affected : [];
    const problems = Array.isArray(review?.problems) ? review.problems : [];
    const blockers = affected.filter(row => impactVerdict(row).bad).length;
    const status = h('p', {
      class: 'dim m patch-native-status' + (problems.length ? ' bad' : ''),
      role: 'status',
      id: 'npatch-status',
    }, patchNative.status
      || (patchNative.available === false ? 'QLX-PATCH NOT INSTALLED IN THIS IMAGE'
        : review
          ? (review.ok
            ? `REVIEW CLEAN · ${affected.length} AFFECTED · TOKEN READY`
            : `REVIEW BLOCKED · ${problems.length || blockers} ISSUE${(problems.length || blockers) === 1 ? '' : 'S'}`)
          : 'REVIEW A MODE TO FILL THE IMPACT TABLE. APPLY NEEDS A FRESH TOKEN AND CONFIRM.'));
    const runReview = async () => {
      if (patchNative.busy) return;
      const modeDoc = profiles[patchNative.profile]?.modes?.[patchNative.mode];
      if (!modeDoc) return Q.toast('PICK A PROFILE AND MODE', true);
      patchNative.busy = true; patchNative.status = 'REVIEWING…'; redrawPatch();
      try {
        const data = await Q.call('POST', '/api/native/patch/review', {
          profile: patchNative.profile,
          mode: patchNative.mode,
          draft_mode: cloneMode(modeDoc),
          moves: stagedMoves(),
          session: 'setup',
        });
        if (data?.setup === false) { patchNative.status = 'SETUP PIN'; Q.toast('SETUP PIN', true); return; }
        if (data?.available === false) {
          patchNative.available = false;
          patchNative.review = null; patchNative.token = null;
          patchNative.status = data.message || 'QLX-PATCH NOT INSTALLED';
          return;
        }
        patchNative.available = true;
        patchNative.review = {
          ok: !!data.ok,
          affected: data.affected || data.review?.affected || [],
          problems: data.problems || data.review?.problems || [],
          grid: data.grid || data.review?.grid || null,
          footprint: data.footprint ?? data.review?.footprint ?? null,
          changed: data.changed ?? data.review?.changed,
        };
        patchNative.token = data.ok ? (data.token || null) : null;
        patchNative.status = '';
        if (!data.ok && data.message && !patchNative.review.problems.length) {
          patchNative.status = data.message;
        }
      } catch (error) {
        patchNative.token = null; patchNative.review = null;
        patchNative.status = error?.message || 'REVIEW FAILED';
      } finally {
        patchNative.busy = false; redrawPatch();
      }
    };
    const runApply = async () => {
      if (patchNative.busy || !patchNative.token) return;
      if (!await Q.confirm(
        `Apply native Patch for ${U(patchNative.profile)} / ${U(patchNative.mode)}? Revalidates the show, then writes atomically.`,
        'APPLY PATCH',
        true,
      )) return;
      patchNative.busy = true; patchNative.status = 'APPLYING…'; redrawPatch();
      try {
        const data = await Q.call('POST', '/api/native/patch/apply', {
          token: patchNative.token,
          confirm: true,
          session: 'setup',
        });
        if (data?.setup === false) { patchNative.status = 'SETUP PIN'; Q.toast('SETUP PIN', true); return; }
        if (!data?.ok) {
          patchNative.token = null;
          patchNative.status = data?.message || (data?.problems?.[0]?.message) || 'APPLY REFUSED';
          Q.toast(patchNative.status, true);
          return;
        }
        Q.doc = null;
        patchNative.token = null; patchNative.review = null; patchNative.moves = {}; patchNative.pick = null;
        patchNative.status = data.message || 'NATIVE PATCH APPLIED';
        Q.toast(patchNative.status);
      } catch (error) {
        patchNative.status = error?.message || 'APPLY FAILED';
        Q.toast(patchNative.status, true);
      } finally {
        patchNative.busy = false; redrawPatch();
      }
    };
    const impactHead = h('div', { class: 'patch-impact-head' },
      h('span', { class: 'caption' }, affected.length
        ? `${affected.length} AFFECTED · ${blockers} BLOCKER${blockers === 1 ? '' : 'S'}`
        : '0 AFFECTED'),
      h('b', {}, affected.length ? 'CURRENT FIXTURES ON THIS MODE' : 'NO REVIEW YET'));
    const impactList = h('div', { class: 'patch-impact-list', id: 'npatch-impact', 'aria-label': 'Affected fixture review' },
      ...(affected.length ? affected.map(row => {
        const verdict = impactVerdict(row);
        const primary = row.placements?.[0];
        const before = row.before?.[0];
        const fp = primary?.footprint || review?.footprint || 1;
        const also = (row.placements || []).length > 1 ? ' + ALSO' : '';
        const from = before ? sayPlace(before.universe, before.address, fp) : '—';
        const to = primary ? sayPlace(primary.universe, primary.address, fp) : '—';
        return h('button', {
          type: 'button',
          class: 'patch-impact-row' + (patchNative.pick === row.id ? ' sel' : ''),
          'aria-pressed': patchNative.pick === row.id ? 'true' : 'false',
          'data-fixture': row.id,
          onclick: () => { patchNative.pick = row.id; redrawPatch(); },
        },
          h('span', {},
            h('b', {}, `#${U(row.id)} · ${U(row.label || row.id)}${row.candidate ? ' · NEW' : ''}`),
            h('small', {}, `${from} → ${to}${also}`)),
          h('span', { class: 'verdict' + (verdict.bad ? ' bad' : '') }, verdict.label));
      }) : [h('div', { class: 'dim m patch-impact-empty' }, 'Run REVIEW to list primary and also placements.')]));
    const picked = affected.find(row => row.id === patchNative.pick) || null;
    const moveEditors = h('div', { class: 'patch-move-editors', id: 'npatch-moves' });
    if (picked) {
      moveEditors.append(
        h('p', { class: 'dim m' }, `STAGE MOVES FOR #${U(picked.id)}. RE-REVIEW AFTER CHANGES.`),
        ...(picked.placements || []).map(place => {
          const key = moveKey(picked.id, place.index);
          const staged = patchNative.moves[key];
          const uBox = inp(staged?.universe ?? place.universe, { type: 'number', min: 1, 'aria-label': `Universe for ${picked.id} placement ${place.index}` });
          const aBox = inp(staged?.address ?? place.address, { type: 'number', min: 1, max: 512, 'aria-label': `Address for ${picked.id} placement ${place.index}` });
          const commit = () => {
            patchNative.moves[key] = { universe: Number(uBox.value), address: Number(aBox.value) };
            patchNative.token = null;
            patchNative.focus = key;
          };
          uBox.addEventListener('change', commit);
          aBox.addEventListener('change', commit);
          return h('div', { class: 'row patch-move-row' },
            h('span', { class: 'dim m' }, place.index === 0 ? 'PRIMARY' : `ALSO ${place.index}`),
            uBox, aBox,
            h('span', { class: 'dim m' }, `END ${place.end} · ${place.footprint} CH`));
        }),
      );
    } else {
      moveEditors.append(h('p', { class: 'dim m patch-impact-note' },
        affected.length ? 'Select a fixture to stage primary or also address moves.' : 'Impact rows reserve this space after REVIEW.'));
    }
    const grid = review?.grid;
    const excerpt = h('div', { class: 'patch-excerpt', 'aria-label': 'Patch address excerpt' });
    if (grid?.cells?.length) {
      excerpt.append(
        h('div', { class: 'patch-excerpt-head' }, `U${grid.universe} · ${grid.start}–${grid.start + grid.cells.length - 1}${grid.fixture ? ` · #${U(grid.fixture)}` : ''}`),
        h('div', { class: 'patch-excerpt-grid' }, ...grid.cells.map(cell => {
          const owners = cell.owners || [];
          const clash = owners.length > 1 || cell.out;
          const mine = grid.fixture && owners.includes(grid.fixture);
          return h('div', {
            class: 'patch-excerpt-cell' + (mine ? ' mine' : owners.length ? ' taken' : '') + (clash ? ' clash' : '') + (cell.out ? ' out' : ''),
            title: owners.length ? owners.join(', ') : 'FREE',
          }, cell.offset != null ? String(cell.offset) : '·');
        })),
        h('div', { class: 'patch-excerpt-legend dim m' }, 'OFFSET ON FOCUS · TAKEN · CLASH / OUTSIDE'),
      );
    } else {
      excerpt.append(h('div', { class: 'patch-excerpt-empty dim m' }, 'Address excerpt appears after REVIEW.'));
    }
    const problemList = problems.length
      ? h('ul', { class: 'patch-native-problems' }, problems.slice(0, 8).map(p => h('li', {},
        `${String(p.code || '').toUpperCase()}${p.fixture ? ` · #${U(p.fixture)}` : ''}: ${p.message || ''}`)))
      : null;
    const actions = h('div', { class: 'full row actbar' },
      h('button', { class: 'on', type: 'button', disabled: patchNative.busy, onclick: runReview }, patchNative.busy && patchNative.status === 'REVIEWING…' ? 'REVIEWING…' : 'REVIEW'),
      h('button', {
        class: 'on', type: 'button',
        disabled: patchNative.busy || !patchNative.token,
        title: patchNative.token ? 'Confirm and apply the reviewed Patch' : 'Review must succeed before apply',
        onclick: runApply,
      }, 'CONFIRM APPLY'),
      h('button', {
        type: 'button',
        disabled: patchNative.busy || (!patchNative.review && !Object.keys(patchNative.moves).length),
        onclick: () => {
          patchNative.token = null; patchNative.review = null; patchNative.moves = {}; patchNative.pick = null; patchNative.status = '';
          redrawPatch();
        },
      }, 'CLEAR REVIEW'));
    return h('div', { class: 'panel patch-native', id: 'patch-native' },
      h('div', { class: 'hd' }, 'NATIVE PATCH REVIEW', h('span', { class: 'r dim' }, 'QLX-PATCH · NO SACN')),
      h('div', { class: 'form patch-native-form' },
        field('PROFILE', profileSel), field('MODE', modeSel),
        h('div', { class: 'full' }, status),
        h('div', { class: 'full patch-native-split' },
          h('div', { class: 'patch-impact' }, impactHead, impactList, moveEditors),
          excerpt),
        problemList ? h('div', { class: 'full' }, problemList) : null,
        actions));
  };
  // Every patch redraw comes from a pick, a tab or the review panel; with the fixture form edited, it asks first.
  const redrawPatch = () => Q.leaving(drawPatch);
  const drawPatch = page('patch', async root => {
    {
      const doc = await Q.loadDoc();
      const owner = {};
      for (const [id, S] of Object.entries(doc.spaces || {})) {
        if (id.startsWith('_')) continue;
        const list = Array.isArray(S.universes) ? S.universes : Object.keys(S.universes || {});
        for (const u of list) owner[Number(u)] = id;
      }
      const spaceHue = {};
      for (const id of Object.keys(doc.spaces || {})) if (!id.startsWith('_') && spaceHue[id] == null) spaceHue[id] = SPACE_HUE[Object.keys(spaceHue).length % SPACE_HUE.length];
      const unis = Object.keys(owner).map(Number).sort((a, b) => a - b);
      const hueHere = spaceHue[owner[uni]] ?? 210;
      if (!unis.includes(uni)) uni = unis[0] ?? null;
      const profiles = doc.profiles || {};
      const footprint = f => profiles[f.profile]?.modes?.[f.mode]?.footprint
        ?? Math.max(1, ...(profiles[f.profile]?.modes?.[f.mode]?.slots || []).map(s => (s.bits === 16 ? s.fine ?? s.ch + 1 : s.ch)));
      const fixtures = Object.entries(doc.fixtures || {}).filter(([id, f]) => !id.startsWith('_') && Number(f.universe) === uni).sort((a, b) => a[1].address - b[1].address);
      const slots = Array(513).fill(null);
      for (const [id, f] of fixtures) for (let a = f.address; a < f.address + footprint(f) && a <= 512; a++) slots[a] = slots[a] ? 'CLASH' : id;
      // One colour per fixture type, stable for the profile id, so a patched run reads as a block.
      const hueOf = s => { let n = 0; for (let i = 0; i < s.length; i++) n = (n * 33 + s.charCodeAt(i)) % 360; return n; };
      const DFLT = { intensity: [0, 100], cct: [1000, 20000], tint: [-100, 100], hue: [0, 360], sat: [0, 100] };
      const modeSlots = (profileId, modeId) => {
        const m = profiles[profileId]?.modes?.[modeId];
        if (!m) return [];
        if (Array.isArray(m.slots)) return m.slots.map(s => ({ param: s.param, ch: Number(s.ch), bits: s.bits === 16 ? 16 : 8, fine: s.bits === 16 ? Number(s.fine ?? s.ch + 1) : null, min: s.min, max: s.max, fixed: s.fixed }));
        if (Array.isArray(m.params)) return m.params.map(([name, ch, size]) => ({ param: String(name), ch: Number(ch), bits: Number(size) === 2 ? 16 : 8, fine: Number(size) === 2 ? Number(ch) + 1 : null }));
        return [];
      };
      const unitOf = p => p === 'cct' ? 'K' : p === 'hue' ? '°' : '%';
      const rangeOfSlot = s => { const d = DFLT[s.param] || [0, 100]; return `${s.min ?? d[0]}–${s.max ?? d[1]}${unitOf(s.param)}`; };
      const saySlot = (s, off) => {
        const fine = s.bits === 16 && s.fine === off;
        const role = s.fixed != null ? `FIXED ${s.fixed}` : s.bits === 16 ? (fine ? '16-BIT FINE' : '16-BIT COARSE') : '8-BIT';
        return `${U(s.param)} · ${role} · ${rangeOfSlot(s)}`;
      };
      const about = a => {
        const id = slots[a];
        if (!id) return { hue: null, mark: String(a), lines: [['PIN / SPAN', `${uni}/${String(a).padStart(3, '0')} · FREE`], ['FIXTURE', 'FREE'], ['TYPE', '—'], ['THIS SLOT', 'No fixture is patched here'], ['MAP', '—']] };
        if (id === 'CLASH') return { hue: null, mark: '!', lines: [['PIN / SPAN', `${uni}/${String(a).padStart(3, '0')} · CLASH`], ['FIXTURE', 'CLASH'], ['TYPE', '—'], ['THIS SLOT', 'Two fixtures use this address'], ['MAP', '—']] };
        const F = doc.fixtures[id], off = a - F.address + 1, list = modeSlots(F.profile, F.mode);
        const fp = footprint(F);
        const here = list.filter(s => s.ch === off || s.fine === off);
        const map = list.map(s => `${s.ch} ${U(s.param)}${s.bits === 16 ? `+${s.fine}` : ''}`).join(' · ');
        // A slot can carry several parameters, and one parameter can be several ranges of 0–255. That list lives
        // in the card under the grid, not in the cell.
        const slotText = here.length
          ? here.map(s => {
            const ranges = (s.ranges || []).map(r => `${r.from ?? r.min ?? ''}–${r.to ?? r.max ?? ''} ${U(r.label || r.name || '')}`.trim()).filter(Boolean);
            return saySlot(s, off) + (ranges.length ? ` (${ranges.join(', ')})` : '');
          }).join(' · ')
          : `Offset ${off}. Nothing mapped in the profile`;
        return { hue: hueOf(F.profile), lines: [
          ['PIN / SPAN', `${uni}/${String(a).padStart(3, '0')} · ${F.address}–${F.address + fp - 1}`],
          ['FIXTURE', `${U(F.label || id)} · ${id}`],
          ['TYPE', `${U(profiles[F.profile]?.name || F.profile)} · ${U(F.mode)}`],
          ['THIS SLOT', slotText],
          ['MAP', map || '—'],
        ] };
      };
      const info = h('div', { class: 'patchinfo', id: 'patchinfo' });
      const paintInfo = a => {
        const d = a ? about(a) : null;
        const lines = d ? d.lines : [['PIN / SPAN', '—'], ['FIXTURE', '—'], ['TYPE', '—'], ['THIS SLOT', 'Hover or click a DMX address'], ['MAP', '—']];
        info.replaceChildren(...lines.flatMap(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v', title: v }, v)]));
      };
      // Design Book address map: soft cell chrome, always-visible address #, amber pin (not white inset).
      const padA = n => String(n).padStart(3, '0');
      const grid = h('div', { class: 'pgrid patch-map', role: 'group', 'aria-label': 'Patch address cells' }, Array.from({ length: 512 }, (_, k) => {
        const a = k + 1, id = slots[a];
        const F = id && id !== 'CLASH' ? doc.fixtures[id] : null;
        const kind = !id ? 'free' : id === 'CLASH' ? 'conflict' : 'occupied';
        const label = kind === 'free' ? 'Free' : kind === 'conflict' ? 'Clash' : String(id);
        const inSpan = !!(F && id === pick);
        return h('button', {
          type: 'button',
          class: 'address' + (inSpan ? ' span-pick' : ''),
          'data-a': String(a),
          'data-kind': kind,
          'aria-pressed': String(a === pinAddr),
          'aria-label': `Address ${a} · ${label}`,
          title: `${uni}/${padA(a)} · ${label}`,
          onclick: () => {
            pinAddr = a;
            catchText = catchAbs ? String((uni - 1) * 512 + a) : `${uni}/${a}`;
            catchKey = `${uni}/${a}`;
            if (id && id !== 'CLASH') { pick = id; newAt = null; } else { pick = null; newAt = a; }
            Q.feedback(`PATCH ADDRESS · ${uni}/${a} · ${pick ? `CHANNEL ${pick}` : id === 'CLASH' ? 'CLASH' : 'FREE'}`);
            redrawPatch();
          },
        }, padA(a));
      }));
      const shownAddr = () => pinAddr || (pick && Number(doc.fixtures[pick]?.universe) === uni ? Number(doc.fixtures[pick].address) : null);
      grid.addEventListener('mouseover', e => { const cell = e.target.closest('[data-a]'); if (cell) paintInfo(+cell.dataset.a); });
      grid.addEventListener('mouseleave', () => paintInfo(shownAddr()));
      paintInfo(shownAddr());
      const form = h('div', { class: 'panel', id: 'pform' });
      const edit = (id, address) => {
        const f = id ? doc.fixtures[id] : { profile: Object.keys(profiles)[0], mode: Object.keys(Object.values(profiles)[0]?.modes || {})[0], universe: uni, address };
        const x = { id: inp(id || catchCh || '', { disabled: !!id, placeholder: '101' }), label: inp(f.label), profile: sel(f.profile, Object.entries(profiles).map(([pid, p]) => [pid, U(p.name || pid)])),
          mode: h('select'), universe: sel(f.universe ?? uni, unis.map(u => [u, `${u} (${U(owner[u])})`])), address: inp(f.address, { type: 'number', min: 1, max: 512 }),
          mx: inp(f.map?.x, { type: 'number', placeholder: 'x %' }), my: inp(f.map?.y, { type: 'number', placeholder: 'y %' }),
          curve: sel(Array.isArray(f.curve) ? 'custom' : f.curve || 'linear', CURVE_OPTS),
          points: inp(Array.isArray(f.curve) ? f.curve.map(([a, b]) => `${a}:${b}`).join(' ') : '', { placeholder: '0:0 100:0 100:100  (in:out %)' }) };
        const showPts = () => { x.points.style.display = x.curve.value === 'custom' ? '' : 'none'; };
        x.curve.addEventListener('change', () => {
          if (x.curve.value === 'custom' && !x.points.value) x.points.value = '0:0 100:0 100:100';
          Q.feedback(`PATCH DRAFT · DIMMER CURVE ${x.curve.value}`); showPts();
        });
        showPts();
        const modes = () => { x.mode.replaceChildren(...Object.entries(profiles[x.profile.value]?.modes || {}).map(([mid, m]) => h('option', { value: mid, selected: mid === f.mode }, `${U(mid)} · ${m.footprint ?? '?'} CH`))); plan(); };
        // Profile search: type part of a name, profile id or Eos type number; the list narrows to the matches.
        const allProfiles = Object.entries(profiles).map(([pid, p]) => [pid, U(p.name || pid)]);
        x.find = inp('', { type: 'search', placeholder: `FIND A PROFILE (${allProfiles.length})`, autocomplete: 'off' });
        x.found = h('span', { class: 'dim m found' }, '');
        const filterProfiles = () => {
          const q = x.find.value.trim().toLowerCase(), keep = x.profile.value;
          const hits = allProfiles.filter(([pid, l]) => !q || `${pid} ${l}`.toLowerCase().replace(/_/g, ' ').includes(q.replace(/_/g, ' ')));
          x.profile.replaceChildren(...(hits.length ? hits : [['', 'NO MATCH']]).map(([v, l]) => h('option', { value: v, selected: v === keep }, l)));
          x.profile.disabled = !hits.length;
          x.found.textContent = q ? `${hits.length} MATCH${hits.length === 1 ? '' : 'ES'}` : '';
          if (x.profile.value !== keep) modes();
        };
        x.find.addEventListener('input', filterProfiles);
        x.find.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); x.profile.focus(); } });
        // Range patch (new fixtures only): COUNT fixtures of this profile and mode, one after another from ADDRESS,
        // GAP spare addresses between them. IDs and labels get -1, -2... and 1, 2...; one save, all or nothing.
        x.count = inp(1, { type: 'number', min: 1, max: 512 });
        x.gap = inp(0, { type: 'number', min: 0, max: 511 });
        x.plan = h('div', { class: 'full dim m rangeplan' }, '');
        const fp = () => footprint({ profile: x.profile.value, mode: x.mode.value });
        const range = () => {
          const n = Math.max(1, Math.floor(num(x.count.value) || 1)), gap = Math.max(0, Math.floor(num(x.gap.value) || 0));
          const base = x.id.value.trim(), label = x.label.value.trim(), start = num(x.address.value) || 1, w = fp();
          return Array.from({ length: n }, (_, k) => ({
            id: n === 1 ? base : `${base}-${k + 1}`, label: n === 1 ? label : label ? `${label} ${k + 1}` : '', address: start + k * (w + gap), last: start + k * (w + gap) + w - 1 }));
        };
        function plan() {
          if (id || !x.plan) return;
          const r = range(), a = r[0], z = r[r.length - 1];
          x.plan.textContent = r.length === 1 ? `1 FIXTURE · ${fp()} CH · ADDRESSES ${a.address}-${a.last}`
            : `${r.length} × ${fp()} CH · ADDRESSES ${a.address}-${z.last} · IDS ${U(a.id || '?')} … ${U(z.id || '?')}`;
          x.plan.classList.toggle('bad', z.last > 512);
        }
        for (const el of [x.count, x.gap, x.id, x.label, x.address]) el.addEventListener('input', plan);
        x.mode.addEventListener('change', () => { Q.feedback(`PATCH DRAFT · FIXTURE MODE ${x.mode.value}`); plan(); });
        x.profile.addEventListener('change', () => { Q.feedback(`PATCH DRAFT · PROFILE ${profiles[x.profile.value]?.name || x.profile.value}`); modes(); });
        x.universe.addEventListener('change', () => Q.feedback(`PATCH DRAFT · UNIVERSE ${x.universe.value}`));
        modes();
        const go = async () => {
          const fid = x.id.value.trim(); if (!fid) return Q.toast('NEEDS AN ID', true);
          if (!x.profile.value) return Q.toast('PICK A PROFILE', true);
          const u = Number(x.universe.value);
          if (!id && range().length > 1) return goRange(u);
          const cur = (await Q.loadDoc()).fixtures || {};
          const value = { ...(id ? cur[id] || doc.fixtures[id] : {}), label: x.label.value.trim() || fid, profile: x.profile.value, mode: x.mode.value, space: owner[u], universe: u, address: num(x.address.value) };
          if (x.curve.value === 'linear') delete value.curve;
          else if (x.curve.value !== 'custom') value.curve = x.curve.value;
          else {
            const pts = x.points.value.trim().split(/[\s,]+/).filter(Boolean).map(t => t.split(':').map(Number));
            if (pts.some(p => p.length !== 2 || p.some(Number.isNaN))) return Q.toast('CURVE POINTS: IN:OUT (0:0 100:0 100:100)', true);
            value.curve = pts;
          }
          if (x.mx.value !== '' && x.my.value !== '') value.map = { x: Number(x.mx.value), y: Number(x.my.value) }; else delete value.map;
          if (!value.label) delete value.label;
          const r = await save('fixtures', fid, value, U(fid)); if (r.ok) pick = fid;
          return r;
        };
        const curveOf = () => {
          if (x.curve.value === 'linear') return undefined;
          if (x.curve.value !== 'custom') return x.curve.value;
          const pts = x.points.value.trim().split(/[\s,]+/).filter(Boolean).map(t => t.split(':').map(Number));
          return pts.some(p => p.length !== 2 || p.some(Number.isNaN)) ? null : pts;
        };
        async function goRange(u) {
          const list = range(), curve = curveOf();
          if (curve === null) return Q.toast('CURVE POINTS: IN:OUT (0:0 100:0 100:100)', true);
          const taken = list.filter(r => doc.fixtures?.[r.id]).map(r => U(r.id));
          if (taken.length) return Q.toast(`ID${taken.length > 1 ? 'S' : ''} ALREADY USED: ${taken.slice(0, 4).join(', ')}${taken.length > 4 ? '…' : ''}`, true);
          if (list[list.length - 1].last > 512) return Q.toast(`RANGE RUNS PAST 512 (ENDS AT ${list[list.length - 1].last})`, true);
          const clash = list.find(r => slots.slice(r.address, r.last + 1).some(Boolean));
          if (Number(u) === uni && clash) return Q.toast(`${U(clash.id)} AT ${clash.address} OVERLAPS ${U(slots.slice(clash.address, clash.last + 1).find(Boolean))}`, true);
          if (!await Q.confirm(`Patch ${list.length} × ${U(profiles[x.profile.value]?.name || x.profile.value)} on universe ${u}, addresses ${list[0].address}-${list[list.length - 1].last}?`, 'PATCH')) return;
          const all = { ...((await Q.loadDoc()).fixtures || {}) };
          for (const r of list) {
            all[r.id] = { label: r.label || r.id, profile: x.profile.value, mode: x.mode.value, space: owner[u], universe: u, address: r.address };
            if (curve !== undefined) all[r.id].curve = curve;
          }
          // One save of the whole section: the server checks the lot and takes all of it or none.
          const res = await save('fixtures', null, all, `${list.length} FIXTURES`);
          if (res.ok) { pick = list[0].id; newAt = null; }
          return res;
        }
        const formBar = h('div', { class: 'full row actbar' }, h('button', { class: 'on', onclick: () => guard.save() }, 'SAVE'),
          id ? h('button', { class: 'danger', onclick: async () => { if (await Q.confirm(`Unpatch ${U(id)}? Remove it from looks and groups first.`, 'DELETE', true)) { const r = await save('fixtures', id, null, U(id)); if (r.ok) { guard.discard(); pick = null; } } } }, 'DELETE') : null,
          h('button', { onclick: () => { pick = null; newAt = null; Q.feedback('PATCH · NEW FIXTURE FORM'); redrawPatch(); } }, 'NEW'));
        form.replaceChildren(h('div', { class: 'hd' }, id ? `FIXTURE ${U(id)}` : 'NEW FIXTURE', h('span', { class: 'r' }, 'SPACE FROM UNIVERSE')),
          h('div', { class: 'form' }, field('ID', x.id), field('LABEL', x.label),
            field('FIND', h('span', { class: 'row' }, x.find, x.found)), field('PROFILE', x.profile), field('MODE', x.mode), field('UNIVERSE', x.universe), field('ADDRESS', x.address),
            id ? null : field('COUNT / GAP', h('span', { class: 'row' }, x.count, x.gap)),
            id ? null : x.plan,
            field('DIMMER CURVE', h('span', { class: 'row' }, x.curve, x.points)),
            id ? null : field('', h('span', { class: 'dim m' }, 'MAP X / Y: PER FIXTURE, AFTER PATCHING')),
            field('MAP X / Y %', h('span', { class: 'row' }, x.mx, x.my)),
            formBar));
        const guard = Q.watchForm({ id: 'patch:fixture', label: id ? `FIXTURE ${U(id)}` : 'NEW FIXTURE', scope: form, bar: formBar, save: go });
      };
      const covering = (u, a) => {
        const hits = [];
        for (const [id, f] of Object.entries(doc.fixtures || {})) {
          if (id.startsWith('_') || !f) continue;
          const w = footprint(f);
          const hit = (universe, address, also) => {
            if (Number(universe) !== u || a < Number(address) || a >= Number(address) + w) return;
            hits.push({ id, f, w, off: a - Number(address) + 1, also });
          };
          hit(f.universe, f.address, false);
          for (const A of f.also || []) hit(A.universe, A.address, true);
        }
        return hits;
      };
      const sayHit = hits => {
        if (!hits.length) return null;
        return hits.map(H => {
          const name = U(H.f.label || H.id), type = U(profiles[H.f.profile]?.name || H.f.profile);
          const where = H.also ? `ALSO AT ${H.f.universe}/${H.f.address}` : `START ${H.f.universe}/${H.f.address}`;
          return `CHANNEL ${U(H.id)} · ${name} · ${type} ${U(H.f.mode)} · ${where} · ADDRESS ${H.off} OF ${H.w}`;
        }).join('   ');
      };
      const addrBox = inp(catchText, { id: 'catchaddr', placeholder: catchAbs ? '1366' : '3/344', autocomplete: 'off', spellcheck: 'false',
        title: catchAbs ? 'Absolute address, counted from 1 across universes of 512. 1366 is universe 3 address 342.' : 'Universe/address. 344 uses the universe tab. 3/344 is universe 3.' });
      const chBox = inp(catchCh, { id: 'catchch', placeholder: '101', autocomplete: 'off', title: 'Channel to patch at this address' });
      const hitEl = h('span', { class: 'hit', id: 'catchhit' }, '');
      const patchBtn = h('button', { class: 'on' }, 'PATCH');
      const toAbs = (u, a) => (u - 1) * 512 + a;
      const fromAbs = n => ({ u: Math.floor((n - 1) / 512) + 1, a: ((n - 1) % 512) + 1 });
      const where = (u, a) => `${u}/${a} · ABS ${toAbs(u, a)}`;
      const parseAddr = text => {
        const s = String(text || '').trim().replace(/^address\s+/i, '');
        if (!s) return null;
        if (catchAbs) {
          if (!/^\d+$/.test(s)) return { bad: 'TYPE 1366' };
          const n = +s;
          if (n < 1) return { bad: 'COUNT FROM 1' };
          const { u, a } = fromAbs(n);
          if (!unis.includes(u)) return { bad: `NO UNIVERSE ${u}` };
          return { u, a, abs: n };
        }
        const both = s.match(/^(\d+)\s*\/\s*(\d+)$/), bare = s.match(/^(\d+)$/);
        if (!both && !bare) return { bad: 'TYPE 3/344' };
        if (bare && +bare[1] > 512) return { bad: 'USE 3/344, OR ABS FOR A RUNNING COUNT' };
        const u = both ? +both[1] : uni, a = both ? +both[2] : +bare[1];
        if (!unis.includes(u)) return { bad: `NO UNIVERSE ${u}` };
        if (a < 1 || a > 512) return { bad: 'ADDRESS 1–512' };
        return { u, a, abs: toAbs(u, a) };
      };
      const paintCatch = () => {
        const p = parseAddr(catchText);
        chBox.hidden = patchBtn.hidden = true;
        if (!p) { hitEl.textContent = catchAbs ? 'TYPE AN ABSOLUTE ADDRESS, 1366' : 'TYPE A UNIVERSE/ADDRESS, 3/344'; hitEl.className = 'hit free'; return; }
        if (p.bad) { hitEl.textContent = p.bad; hitEl.className = 'hit free'; return; }
        const hits = covering(p.u, p.a);
        const said = sayHit(hits);
        if (said) { hitEl.textContent = `${where(p.u, p.a)} · ${said}`; hitEl.className = 'hit'; return; }
        hitEl.textContent = `${where(p.u, p.a)} IS FREE`;
        hitEl.className = 'hit free';
        chBox.hidden = patchBtn.hidden = false;
      };
      const flipAbs = abs => {
        if (abs === catchAbs) return;
        const p = parseAddr(catchText);
        catchAbs = abs;
        if (p && !p.bad) catchText = abs ? String(p.abs) : `${p.u}/${p.a}`;
        catchKey = ''; catchFocus = 'addr';
        Q.feedback(`PATCH ADDRESS FORMAT · ${abs ? 'ABSOLUTE' : 'UNIVERSE/ADDRESS'}`);
        redrawPatch();
      };
      const jump = () => {
        const p = parseAddr(catchText);
        if (!p || p.bad) { paintCatch(); return; }
        const key = `${p.u}/${p.a}`;
        const hits = covering(p.u, p.a).filter(H => !H.also);
        const id = hits[0]?.id || null;
        if (key === catchKey && p.u === uni) { pinAddr = p.a; paintCatch(); for (const cell of grid.querySelectorAll('[data-a]')) cell.classList.toggle('pin', +cell.dataset.a === p.a); paintInfo(p.a); return; }
        catchKey = key; pinAddr = p.a; uni = p.u;
        if (id) { pick = id; newAt = null; } else { pick = null; newAt = p.a; }
        catchFocus = 'addr';
        redrawPatch();
      };
      addrBox.addEventListener('input', () => { catchText = addrBox.value; catchKey = ''; jump(); });
      addrBox.addEventListener('focus', () => { catchFocus = 'addr'; });
      addrBox.addEventListener('blur', () => { if (catchFocus === 'addr') catchFocus = null; });
      addrBox.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (!chBox.hidden) chBox.focus(); } });
      chBox.addEventListener('input', () => { catchCh = chBox.value.trim(); });
      chBox.addEventListener('focus', () => { catchFocus = 'ch'; });
      chBox.addEventListener('blur', () => { if (catchFocus === 'ch') catchFocus = null; });
      const patchHere = async () => {
        const p = parseAddr(catchText);
        if (!p || p.bad) return Q.toast(p?.bad || 'TYPE 6/14', true);
        const id = chBox.value.trim();
        if (!id) return Q.toast('NEEDS A CHANNEL', true);
        if (covering(p.u, p.a).length) return Q.toast(`${p.u}/${p.a} IS ALREADY PATCHED`, true);
        catchCh = id;
        const existing = doc.fixtures?.[id];
        if (!existing) {
          pick = null; newAt = p.a; uni = p.u; catchFocus = null;
          Q.feedback(`PATCH DRAFT · CHANNEL ${id} AT ${p.u}/${p.a}`); redrawPatch();
          Q.toast(`CHANNEL ${U(id)} IS NEW. SET THE TYPE, THEN SAVE.`); return;
        }
        const w = footprint(existing);
        if (p.a + w - 1 > 512) return Q.toast(`CHANNEL ${U(id)} IS ${w} ADDRESSES AND RUNS PAST 512`, true);
        if (Number(existing.universe) === p.u && Number(existing.address) === p.a) return Q.toast(`CHANNEL ${U(id)} IS ALREADY AT ${p.u}/${p.a}`);
        if (!await Q.confirm(`Move channel ${U(id)} from ${existing.universe}/${existing.address} to ${p.u}/${p.a}?`, 'PATCH')) return;
        const value = { ...existing, universe: p.u, address: p.a, space: owner[p.u] };
        const r = await save('fixtures', id, value, `CHANNEL ${U(id)}`);
        if (r.ok) { pick = id; newAt = null; uni = p.u; catchKey = ''; }
      };
      patchBtn.addEventListener('click', patchHere);
      chBox.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); patchHere(); } });
      paintCatch();
      const catchBar = h('div', { class: 'catchbar' },
        h('span', { class: 'seg' },
          h('button', { class: catchAbs ? '' : 'sel', title: 'Universe/address, 3/344', onclick: () => flipAbs(false) }, 'U/A'),
          h('button', { class: catchAbs ? 'sel' : '', title: 'Absolute address, counted from 1. 512 ends universe 1. 1366 is 3/342.', onclick: () => flipAbs(true) }, 'ABS')),
        addrBox, hitEl, chBox, patchBtn);
      const free = 512 - slots.filter(Boolean).length;
      const rows = h('div', { class: 'prows', 'aria-hidden': 'true' }, ...Array.from({ length: 16 }, (_, i) => h('span', {}, String(i * 32 + 1))));
      const listAt = root.querySelector('#patchscroll')?.scrollTop || 0;
      const formAt = root.querySelector('#pform')?.scrollTop || 0;
      const nativeAt = root.querySelector('#patch-native')?.scrollTop || 0;
      // Prefer the selected fixture's profile/mode when the native review has no selection yet.
      if (pick && doc.fixtures[pick] && !patchNative.review) {
        const F = doc.fixtures[pick];
        if (F.profile && profiles[F.profile]?.modes?.[F.mode]) {
          if (!patchNative.profile) patchNative.profile = F.profile;
          if (!patchNative.mode) patchNative.mode = F.mode;
        }
      }
      const nativePanel = buildNativePatch(doc, profiles);
      root.replaceChildren(h('div', { class: 'pad patchpage' },
        h('div', { class: 'patchhead' },
          h('div', { class: 'row tabs' }, h('span', { class: 'hd' }, 'UNIVERSE'), unis.map(u => h('button', {
            class: 'utab' + (u === uni ? ' sel' : ''), style: { '--sh': String(spaceHue[owner[u]] ?? 210) },
            onclick: () => {
              if (uni !== u || pick != null || newAt != null) Q.feedback(`PATCH UNIVERSE · ${u}`);
              uni = u; pick = null; newAt = null; catchKey = ''; redrawPatch();
            } }, `${u} · ${U(owner[u])}`)),
            h('span', { class: 'dim m' }, `${fixtures.length} FIXTURES · ${slots.filter(Boolean).length} USED · ${free} FREE`)),
          catchBar,
          h('div', { class: 'pmap' }, rows, grid),
          info),
        h('div', { class: 'patchwork' },
          h('div', { class: 'panel spacewash patchscroll', id: 'patchscroll', style: { '--sh': String(hueHere) } }, patchFind(), h('table', { class: 't', id: 'patchtab' },
            h('tr', {}, patchSort.head('addr', 'ADDR', 'bignum'), patchSort.head('label', 'CHANNEL'), patchSort.head('profile', 'PROFILE'), patchSort.head('ch', 'CH')),
            patchSort.apply(fixtures.map(([id, f]) => [id, f, footprint(f), U(profiles[f.profile]?.name || f.profile)])).map(([id, f, w, pname]) => h('tr', {
              class: 'rowtap' + (id === pick ? ' sel' : ''), 'data-q': `${id} ${f.label || ''} ${f.address} ${pname} ${f.profile}`.toLowerCase(), onclick: () => {
                if (pick !== id || pinAddr !== Number(f.address)) Q.feedback(`PATCH INSPECT · CHANNEL ${id} · ${f.universe}/${f.address}`);
                pick = id; pinAddr = Number(f.address); newAt = null;
                if (!patchNative.review) { patchNative.profile = f.profile || patchNative.profile; patchNative.mode = f.mode || patchNative.mode; }
                redrawPatch();
              } },
              h('td', { class: 'bignum' }, `${f.address}`), h('td', { class: 'rowname' }, U(id), f.label && U(f.label) !== U(id) ? h('span', { class: 'dim' }, `  ${U(f.label)}`) : ''), h('td', { class: 'dim' }, `${pname} ${U(f.mode)}`), h('td', { class: 'dim' }, `${w}`))))),
          form),
        nativePanel));
      const sc = root.querySelector('#patchscroll');
      if (sc) sc.scrollTop = listAt;
      const nativeEl = root.querySelector('#patch-native');
      if (nativeEl) nativeEl.scrollTop = nativeAt;
      const firstFree = slots.findIndex((v, i) => i > 0 && !v);
      edit(pick && doc.fixtures[pick] ? pick : null, newAt ?? (firstFree > 0 ? firstFree : 1));
      form.scrollTop = formAt;
      const focus = catchFocus === 'ch' ? chBox : catchFocus === 'addr' ? addrBox : null;
      if (focus) { focus.focus({ preventScroll: true }); const n = focus.value.length; focus.setSelectionRange?.(n, n); }
      else if (patchNative.focus) {
        const moveFocus = root.querySelector(`#npatch-moves input[aria-label*="${CSS.escape(patchNative.focus.split(':')[0])}"]`);
        patchNative.focus = null;
        moveFocus?.focus({ preventScroll: true });
      }
    }
  });

  // ---------- SHOW: export, import (one review for every format), history and restore ----------
  // Import: choose a file -> the server reads it (format detected) -> options for that format (target space; for
  // Eos / grandMA sequences, the cue lists that become looks) -> review: per section new / changed / removed, fixtures moved from another
  // space, and the show checker's errors -> pick the mode and sections -> APPLY. A copy of the show is kept first.
  const SECT_LABEL = { spaces: 'SPACES', profiles: 'FIXTURE TYPES', fixtures: 'FIXTURES', groups: 'GROUPS', presets: 'PALETTES', looks: 'LOOKS', overlays: 'OVERLAYS', fx: 'FX', triggers: 'TRIGGERS' };
  const MODES = { replace: ['REPLACE SHOW', 'Replace the show with the file'], new: ['NEW SHOW', 'New show from the file; current show saved to HISTORY'],
    merge: ['MERGE', 'Add and update from the file; keep the rest'], sync: ['UPDATE SPACE', 'Merge, then remove items missing from the file'] };
  const whole = m => m === 'replace' || m === 'new'; // the show becomes the file: no sections to pick
  let imp = null, impFile = null, impMode = 'merge', impSections = null, impBusy = false, impNames = {}, impOpen = false;
  const readFile = file => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = () => bad(r.error); r.readAsDataURL(file); });
  // OPEN SHOW (whole QLX file): read then replace the live show in one step when Setup is unlocked.
  async function applyStagedImport({ confirm = true } = {}) {
    if (!imp?.id || !impFile) return false;
    const R = imp.review || {};
    if (R.errorCount) {
      Q.toast(R.errors?.[0] || `THE SHOW WOULDN'T LOAD (${R.errorCount})`, true);
      return false;
    }
    const nothing = !Object.values(R.sections || {}).some(x => x.counts.added || x.counts.changed || x.counts.removed);
    if (nothing) { Q.toast('NOTHING WOULD CHANGE', true); return false; }
    if (!whole(impMode) && !impSections.size) { Q.toast('PICK SECTIONS TO MERGE', true); return false; }
    if (impMode === 'new' && !String(impNames.space || '').trim()) { Q.toast('NAME THE SPACE FIRST (STUDIO, CHAPEL, STAGE)', true); return false; }
    if (confirm) {
      const n = Object.values(R.sections || {}).reduce((a, x) => a + x.counts.added + x.counts.changed + x.counts.removed, 0);
      if (!await Q.confirm(`${MODES[impMode][0]}: ${n} change${n === 1 ? '' : 's'} from ${impFile.name}. Current show saved to HISTORY.`, 'APPLY', impMode !== 'merge')) return false;
    }
    impBusy = true; redrawShow();
    const r = await Q.call('POST', '/api/import/apply', { id: imp.id, mode: impMode, sections: [...impSections], showName: impNames.show || '', spaceName: impNames.space || '' });
    impBusy = false;
    Q.actionResult(whole(impMode) ? 'OPEN IMPORTED SHOW' : 'APPLY IMPORT', r);
    if (!r.ok) { Q.toast(r.message, true); return false; }
    Q.toast(r.message);
    imp = null; impFile = null; impNames = {}; impOpen = false; Q.doc = null;
    Q.render(true);
    return true;
  }
  async function readImport(options = {}) {
    impBusy = true; redrawShow();
    const r = await Q.call('POST', '/api/import/read', { name: impFile.name, data: impFile.data, options });
    impBusy = false;
    Q.actionResult(impOpen ? 'READ SHOW FILE' : 'READ IMPORT FILE', r);
    if (!r.ok) { Q.toast(r.message || 'CAN\'T READ THAT FILE', true); imp = null; return redrawShow(); }
    imp = r; impMode = r.mode; impSections = new Set(r.sections);
    // OPEN SHOW: whole QLX show → replace immediately (IMPORT still uses review + APPLY).
    if (impOpen && r.whole) {
      impMode = 'replace';
      if (await applyStagedImport({ confirm: false })) return;
      return redrawShow();
    }
    const open = impOpen && ((r.spaces || []).length ? 'new' : null);
    if (open && open !== impMode) { impMode = open; return reReview(); }
    redrawShow();
  }
  async function reReview() {
    const r = await Q.call('POST', '/api/import/review', { id: imp.id, mode: impMode, sections: [...impSections] });
    if (!r.ok) { Q.actionResult('REVIEW IMPORT', r); Q.toast(r.message, true); imp = null; return redrawShow(); }
    imp.review = r.review; redrawShow();
  }
  const fmtSize = n => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
  // Show kinds / format metadata for SETUP > SHOW and the wizard (keep in sync with src/look/demos.js SHOW_KINDS).
  const SHOW_KINDS = [
    { id: 'tv-studio', label: 'TV STUDIO', blurb: 'Broadcast: dayparts, hits, talent looks.', demoId: 'studio',
      spaces: [{ name: 'Studio 1', from: 1, to: 3 }, { name: 'Flash 1', from: 8, to: 8 }] },
    { id: 'film', label: 'FILM SET', blurb: 'One stage: day / golden hour / night + FX.', demoId: 'film',
      spaces: [{ name: 'Stage', from: 1, to: 1 }] },
    { id: 'remote', label: 'SMALL REMOTE', blurb: 'Kit show on one universe.', demoId: 'remote',
      spaces: [{ name: 'Remote', from: 1, to: 1 }] },
    { id: 'corporate', label: 'CORPORATE', blurb: 'Lobby / boardroom install.', demoId: 'corporate',
      spaces: [{ name: 'Floor', from: 1, to: 1 }] },
    { id: 'other', label: 'OTHER', blurb: 'Custom show format; patch and presets after CREATE.', demoId: null,
      spaces: [{ name: 'Space 1', from: 1, to: 1 }] },
  ];
  const kindLabel = id => SHOW_KINDS.find(k => k.id === id)?.label || (id ? U(id) : 'UNSET');
  const kindBlurb = id => SHOW_KINDS.find(k => k.id === id)?.blurb || '';
  const locText = loc => {
    if (!loc) return '';
    if (typeof loc === 'string') return loc;
    return [loc.venue, loc.site].filter(Boolean).join(' · ') || loc.note || '';
  };
  const sectCount = (o) => Object.keys(o || {}).filter(k => !k.startsWith('_')).length;
  const presetReady = P => !!(P && ((P.values && Object.keys(P.values).length) || (P.profiles && Object.keys(P.profiles).length)));
  const jump = async (mode, pageId) => { if (Q.mode !== mode && !await Q.setMode(mode)) return; Q.go(pageId); };
  const saveShowField = async (key, value) => {
    const r = await Q.send({ op: 'config', section: 'show', key, value });
    if (r.ok) { Q.doc = null; if (!Q.unsaved().length) redrawShow(); }
    return r;
  };
  // Creation wizard draft (guided new show). Defaults follow the selected kind.
  const kindDefaults = id => {
    const K = SHOW_KINDS.find(k => k.id === id) || SHOW_KINDS[SHOW_KINDS.length - 1];
    return {
      kind: K.id,
      start: K.demoId ? 'demo' : 'empty',
      demoId: K.demoId || null,
      name: '',
      venue: '',
      site: '',
      uniMode: (K.spaces || []).length > 1 || (K.spaces?.[0] && K.spaces[0].to > K.spaces[0].from) ? 'multi' : 'single',
      spaces: (K.spaces || [{ name: 'Space 1', from: 1, to: 1 }]).map(s => ({ ...s })),
    };
  };
  let wizardOpen = false, wizardStep = 0, wiz = kindDefaults('tv-studio'), wizDemos = null, wizBusy = false, wizErr = null;
  const WIZ_STEPS = [
    { id: 'kind', label: 'KIND' },
    { id: 'start', label: 'START' },
    { id: 'identity', label: 'NAME / PLACE' },
    { id: 'universes', label: 'UNIVERSES' },
    { id: 'presets', label: 'PRESETS' },
    { id: 'create', label: 'CREATE' },
  ];
  const loadWizDemos = async () => {
    if (wizDemos) return wizDemos;
    const r = await Q.call('GET', '/api/demos');
    wizDemos = r.ok ? (r.items || []) : [];
    return wizDemos;
  };
  const demosForKind = (items, kind) => {
    const exact = items.filter(x => x.showKind === kind);
    if (exact.length) return exact;
    const K = SHOW_KINDS.find(k => k.id === kind);
    return K?.demoId ? items.filter(x => x.id === K.demoId || x.id.startsWith(K.demoId)) : items;
  };
  const uniLabel = (from, to) => (Number(from) === Number(to) ? String(from) : `${from}–${to}`);
  // AC (Dec 11): each space row may be one universe or a FROM–TO range (e.g. Studio 1 → 1–3). Confusion was labeling
  // only (“multi-universe” vs multi-location), not validation — see docs/design/2026-12-11-show-wizard-universes.md.
  // SINGLE = one location row (one universe); MULTI = multiple rows, each row may still use a range.
  const applyUniMode = mode => {
    wiz.uniMode = mode;
    if (mode === 'single') {
      const first = wiz.spaces[0] || { name: 'Space 1', from: 1, to: 1 };
      wiz.spaces = [{ name: first.name || 'Space 1', from: Number(first.from) || 1, to: Number(first.from) || 1 }];
    } else if (wiz.spaces.length < 2) {
      const base = Number(wiz.spaces[0]?.from) || 1;
      const name0 = wiz.spaces[0]?.name || 'Studio A';
      wiz.spaces = [
        { name: name0, from: base, to: base + 3 },
        { name: 'Studio B', from: base + 4, to: base + 7 },
        { name: 'Flash 1', from: base + 8, to: base + 8 },
      ];
    }
  };
  const syncWizFields = () => {
    const g = id => document.getElementById(id);
    if (g('wizname')) wiz.name = g('wizname').value;
    if (g('wizvenue')) wiz.venue = g('wizvenue').value;
    if (g('wizsite')) wiz.site = g('wizsite').value;
    if (wiz.start === 'empty') {
      const rows = [...document.querySelectorAll('[data-wiz-space]')];
      if (rows.length) {
        wiz.spaces = rows.map(row => ({
          name: row.querySelector('[data-k=name]')?.value || '',
          from: Number(row.querySelector('[data-k=from]')?.value) || 1,
          to: Number(row.querySelector('[data-k=to]')?.value) || Number(row.querySelector('[data-k=from]')?.value) || 1,
        }));
        if (wiz.uniMode === 'single' && wiz.spaces[0]) wiz.spaces[0].to = wiz.spaces[0].from;
      } else if (!wiz.spaces?.length) {
        wiz.spaces = kindDefaults(wiz.kind).spaces;
      }
    }
  };
  const wizardCreateCheck = () => {
    syncWizFields();
    if (!String(wiz.name || '').trim()) return 'NAME THE SHOW (STEP: NAME / PLACE)';
    if (wiz.start === 'empty') {
      if (!wiz.spaces.length) return 'ADD AT LEAST ONE SPACE';
      const bad = wiz.spaces.find(s => !String(s.name || '').trim());
      if (bad) return 'EVERY SPACE NEEDS A NAME (STEP: UNIVERSES)';
    }
    if (wiz.start === 'demo' && !wiz.demoId) return 'PICK A DEMO TEMPLATE';
    if (!(Q.show?.firstStart || Q.setupOk)) return 'SETUP LOCKED — UNLOCK SETUP (TOP RIGHT) TO CREATE A NEW SHOW';
    return null;
  };
  const createFromWizard = async () => {
    const block = wizardCreateCheck();
    if (block) {
      wizErr = block;
      Q.toast(block, true);
      Q.feedback(block);
      redrawShow();
      return;
    }
    wizErr = null;
    wizBusy = true;
    redrawShow();
    const body = {
      name: wiz.name.trim(),
      showKind: wiz.kind,
      venue: wiz.venue.trim(),
      site: wiz.site.trim(),
      fromDemo: wiz.start === 'demo' ? wiz.demoId : null,
      spaces: wiz.start === 'empty' ? wiz.spaces : undefined,
    };
    try {
      const r = await Q.call('POST', '/api/show/wizard', body);
      if (!r.ok) {
        wizErr = r.message || 'WIZARD FAILED';
        Q.toast(wizErr, true);
        Q.feedback(wizErr);
        return;
      }
      await Q.refreshLook?.();
      Q.feedback(r.message || 'SHOW CREATED');
      Q.toast(r.message || 'SHOW CREATED');
      wizardOpen = false;
      wizardStep = 0;
      wizErr = null;
      Q.render(true);
      redrawShow();
    } catch (e) {
      wizErr = String(e.message || e);
      Q.toast(wizErr, true);
      Q.feedback(wizErr);
    } finally {
      wizBusy = false;
      redrawShow();
    }
  };
  const fmtSavedAt = at => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const redrawShow = page('show', async root => {
    const doc = await Q.loadDoc();
    const hist = (await Q.call('GET', '/api/show/history')).items || [];
    const sv = await Q.call('GET', '/api/show/saved');
    const spaces = Object.entries(doc.spaces || {}).filter(([id]) => !id.startsWith('_'));
    const presets = Object.entries(doc.presets || {}).filter(([id]) => !id.startsWith('_'));
    const homeIds = new Set([doc.homePalette, ...spaces.map(([, S]) => S.homePalette)].filter(Boolean));
    await loadWizDemos();
    // ---- IMPORT ----
    const chooser = h('input', { type: 'file', accept: '.json,.asc,.txt,.csv,.tsv,.gdtf,.mvr,.xml,.gma', style: { display: 'none' }, onchange: async e => {
      const f = e.target.files?.[0]; if (!f) return;
      if (f.size > 55e6) return Q.toast('FILE TOO BIG (55 MB MAX)', true);
      impFile = { name: f.name, size: f.size, data: await readFile(f) }; impNames = {}; e.target.value = '';
      readImport();
    } });
    const pickOpenShow = () => { impOpen = true; chooser.click(); };
    const pickImport = () => { impOpen = false; chooser.click(); };
    const panel = h('div', { class: 'panel showimp' + (imp ? ' active' : '') },
      h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, imp ? 'IMPORT REVIEW' : 'IMPORT FROM FILE'),
        !imp ? h('span', { class: 'dim m' }, 'USE IMPORT · EXPORT IN SHOW FILE TO PICK A FILE; REVIEW APPEARS HERE.') : null),
      !imp ? h('div', { class: 'dim m imphint' },
        h('p', {}, 'OPEN SHOW: REPLACE THE SHOW AS SOON AS THE FILE IS READ. IMPORT: ADD OR UPDATE PATCH, FIXTURE TYPES, LOOKS (REVIEW, THEN APPLY).'),
        h('p', {}, 'QLX SHOW (.QLX.JSON) · STATION FILE · EOS ASCII (.ASC) · GRANDMA2/3 XML (.XML/.GMA) · CSV PATCH · GDTF · MVR · OPEN FIXTURE LIBRARY (.JSON). APPLIED ON APPLY; UNDO WITH HISTORY > RESTORE.')) : null);
    if (imp) {
      const R = imp.review || {};
      panel.append(h('div', { class: 'impreport' }, imp.report.map(l => h('div', {}, l))));
      const opts = imp.options || {};
      if (opts.space != null) {
        const isNew = !spaces.some(([id]) => id === opts.space);
        const spSel = h('select', {}, spaces.map(([id, S]) => h('option', { value: id, selected: id === opts.space }, `${String(S.name || id).toUpperCase()} (${id})`)),
          isNew ? h('option', { value: opts.space, selected: true }, `NEW SPACE: ${String(impNames.space || opts.space).toUpperCase()}`) : null,
          h('option', { value: '__new' }, 'NEW SPACE…'));
        const lists = opts.lists ? h('div', { class: 'implists' }, opts.lists.map(l => h('label', { class: 'chk' },
          h('input', { type: 'checkbox', value: l.id, checked: (opts.picked || []).includes(l.id) }), ` LIST ${l.id} ${String(l.label || '').toUpperCase()} · ${l.labelled} LABELLED CUE${l.labelled === 1 ? '' : 'S'}`))) : null;
        const picked = () => (lists ? [...lists.querySelectorAll('input:checked')].map(x => x.value) : undefined);
        spSel.addEventListener('change', async () => {
          if (spSel.value !== '__new') return;
          const name = await Q.prompt('Space name:', '');
          if (!name) { spSel.value = opts.space; return; }
          impNames.space = name;
          readImport({ space: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'space', spaceName: name, lists: picked() });
        });
        panel.append(h('div', { class: 'impopts' },
          h('div', { class: 'row' }, h('span', { class: 'k' }, 'INTO SPACE'), spSel,
            h('button', { onclick: () => readImport({ space: spSel.value === '__new' ? opts.space : spSel.value, spaceName: impNames.space || undefined, lists: picked() }) }, 'READ AGAIN')),
          lists ? h('div', {}, h('span', { class: 'k' }, 'SEQUENCES / CUE LISTS AS LOOKS (LABELLED CUES ONLY)'), lists) : null));
      }
      panel.append(h('div', { class: 'row impmode' }, h('span', { class: 'k' }, 'HOW'),
        h('div', { class: 'seg' }, Object.entries(MODES).filter(([m]) => (m !== 'replace' || imp.whole) && (m !== 'new' || (!imp.whole && (imp.spaces || []).length)) && (m !== 'sync' || (imp.spaces || []).length)).map(([m, [l, t]]) =>
          h('button', { class: impMode === m ? 'sel' : '', title: t, onclick: () => {
            if (impMode === m) return;
            impMode = m; Q.feedback(`IMPORT MODE · ${l}`); reReview();
          } }, l))),
        h('span', { class: 'dim m' }, MODES[impMode][1])));
      if (impMode === 'new') {
        if (impNames.show == null) impNames.show = imp.title || impFile.name.replace(/\.[^.]+$/, '');
        const nm = (key, ph) => h('input', { class: 'm', value: impNames[key] || '', placeholder: ph, oninput: e => { impNames[key] = e.target.value; goBtn?.toggleAttribute('disabled', !canApply()); } });
        panel.append(h('div', { class: 'impnames' },
          h('div', { class: 'row' }, h('span', { class: 'k' }, 'SHOW NAME'), nm('show', 'show name')),
          h('div', { class: 'row' }, h('span', { class: 'k' }, 'SPACE NAME'), nm('space', 'space name'),
            h('span', { class: 'dim m' }, 'REQUIRED'))));
      }
      const secs = Object.keys(SECT_LABEL).filter(s => imp.sections.includes(s) || R.sections?.[s]?.counts.removed);
      const pickable = secs.filter(s => imp.sections.includes(s));
      const ids = (list, n) => (n ? h('details', {}, h('summary', {}, String(n)), h('div', { class: 'ids m' }, list.join(', ') + (n > list.length ? ` … +${n - list.length}` : ''))) : h('span', { class: 'dim' }, '·'));
      if (!whole(impMode)) panel.append(h('div', { class: 'row impicks' },
        h('button', { onclick: () => { for (const s of pickable) impSections.add(s); Q.feedback(`IMPORT SECTIONS · ${impSections.size} CHECKED`); reReview(); } }, 'CHECK ALL'),
        h('button', { onclick: () => { for (const s of pickable) impSections.delete(s); Q.feedback(`IMPORT SECTIONS · ${impSections.size} CHECKED`); reReview(); } }, 'UNCHECK ALL'),
        h('span', { class: 'dim m' }, 'UNCHECKED SECTIONS STAY AS THEY ARE. CLEAR THEM, THEN CHECK THE ONES TO MERGE.')));
      panel.append(h('table', { class: 't imptab' },
        h('tr', {}, h('th', {}, ''), h('th', {}, 'SECTION'), h('th', {}, 'NEW'), h('th', {}, 'CHANGED'), h('th', {}, 'REMOVED'), h('th', {}, 'SAME')),
        secs.map(s => { const c = R.sections?.[s]?.counts || { added: 0, changed: 0, removed: 0, same: 0 }, L = R.sections?.[s] || {};
          return h('tr', { class: !whole(impMode) && !impSections.has(s) ? 'off' : '' },
            h('td', {}, whole(impMode) ? '' : h('input', { type: 'checkbox', checked: impSections.has(s), disabled: !imp.sections.includes(s), onchange: e => {
              e.target.checked ? impSections.add(s) : impSections.delete(s);
              Q.feedback(`IMPORT SECTION · ${SECT_LABEL[s]} ${e.target.checked ? 'INCLUDED' : 'EXCLUDED'}`); reReview();
            } })),
            h('td', { class: 'rowname' }, SECT_LABEL[s]), h('td', { class: 'add' }, ids(L.added || [], c.added)), h('td', { class: 'chg' }, ids(L.changed || [], c.changed)),
            h('td', { class: 'del' }, ids(L.removed || [], c.removed)), h('td', { class: 'dim' }, String(c.same))); })));
      if (R.movedCount) panel.append(h('div', { class: 'impwarn' }, `${R.movedCount} FIXTURE${R.movedCount > 1 ? 'S' : ''} MOVE FROM ANOTHER SPACE (SAME CHANNEL NUMBER): `, h('span', { class: 'm' }, R.moved.slice(0, 12).join(', ') + (R.movedCount > 12 ? ' …' : ''))));
      if (R.errorCount) panel.append(h('div', { class: 'imperr' }, h('b', {}, `THE SHOW WOULDN'T LOAD (${R.errorCount}): NOTHING CAN BE APPLIED`), R.errors.map(e => h('div', { class: 'm' }, e))));
      else if (R.warningCount) panel.append(h('div', { class: 'dim m' }, `${R.warningCount} WARNING${R.warningCount > 1 ? 'S' : ''} (THE SHOW LOADS): ${R.warnings.slice(0, 3).join(' · ')}`));
      const nothing = !Object.values(R.sections || {}).some(x => x.counts.added || x.counts.changed || x.counts.removed);
      const canApply = () => !R.errorCount && !nothing && (whole(impMode) || impSections.size) && (impMode !== 'new' || String(impNames.space || '').trim());
      const goBtn = h('button', { class: 'on', disabled: !canApply(), onclick: () => applyStagedImport({ confirm: true }) }, whole(impMode) ? 'OPEN THIS SHOW' : 'APPLY');
      panel.append(h('div', { class: 'row impgo actbar' }, goBtn,
        h('button', { onclick: () => { imp = null; impFile = null; impNames = {}; impOpen = false; Q.feedback('IMPORT REVIEW · DISCARDED'); redrawShow(); } }, 'CANCEL'),
        h('span', { class: 'dim m' }, nothing ? 'NOTHING WOULD CHANGE' : R.errorCount ? 'ERRORS ABOVE' : impMode === 'new' && !String(impNames.space || '').trim() ? 'SPACE NAME REQUIRED' : '')));
    }

    // ---- SHOW OVERVIEW: read-only summary (name/kind/about/location via wizard CREATE or pinned SHOW FILE bar) ----
    const overview = h('div', { class: 'panel showoverview' },
      h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, 'SHOW'), h('span', { class: 'tag' }, kindLabel(doc.showKind)),
        h('span', { class: 'count' }, `${spaces.length} SP · ${sectCount(doc.fixtures)} FIX · ${presets.length} PRE · ${sectCount(doc.looks)} LK`)),
      h('p', { class: 'm' }, U(doc.name || 'UNTITLED')),
      doc._about ? h('p', { class: 'dim m showabout-ro' }, U(doc._about)) : null);

    // ---- LOCATION: venue/site + spaces as stage locations ----
    const L0 = doc.location && typeof doc.location === 'object'
      ? { venue: doc.location.venue || '', site: doc.location.site || '', note: doc.location.note || '' }
      : { venue: typeof doc.location === 'string' ? doc.location : '', site: '', note: '' };
    const venueInp = inp(L0.venue || '', { placeholder: 'VENUE / BUILDING' });
    const siteInp = inp(L0.site || '', { placeholder: 'SITE / CITY' });
    const noteInp = inp(L0.note || '', { placeholder: 'NOTE (OPTIONAL)' });
    const locBar = h('div', { class: 'full row actbar' }, h('button', { class: 'on', onclick: () => locGuard.save() }, 'SAVE LOCATION'));
    const locForm = h('div', { class: 'form' }, field('VENUE', venueInp), field('SITE', siteInp), field('NOTE', noteInp), locBar);
    const locGuard = Q.watchForm({ id: 'show:location', label: 'SHOW LOCATION', scope: locForm, bar: locBar,
      save: () => saveShowField('location', { venue: venueInp.value, site: siteInp.value, note: noteInp.value }) });
    const locations = h('div', { class: 'panel showlocs' },
      h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, 'LOCATION'), h('span', { class: 'count' }, locText(doc.location) ? U(locText(doc.location)) : 'UNSET'),
        h('span', { class: 'tbsp' }), h('button', { onclick: () => jump('setup', 'config') }, 'SPACES…')),
      locForm,
      h('table', { class: 't' },
        h('tr', {}, h('th', {}, 'SPACE'), h('th', {}, 'UNIVERSES'), h('th', {}, 'FIXTURES'), h('th', {}, '')),
        spaces.length ? spaces.map(([id, S]) => {
          const unis = Array.isArray(S.universes) ? S.universes : Object.keys(S.universes || {});
          const nFix = Object.values(doc.fixtures || {}).filter(f => f.space === id).length;
          return h('tr', { class: 'rowtap', onclick: () => jump('setup', 'config') },
            h('td', { class: 'rowname' }, U(S.name || id)),
            h('td', { class: 'm' }, unis.join(', ') || '—'),
            h('td', { class: 'bignum' }, String(nFix)),
            h('td', { class: 'dim m' }, id));
        }) : [h('tr', {}, h('td', { class: 'dim m', colspan: 4 }, 'NO SPACES YET — ADD ONE IN CONFIG, OR RUN THE WIZARD.'))]));

    // ---- REBUILT PRESETS: palette inventory at show level ----
    const byKind = { home: [], color: [], intensity: [], all: [] };
    for (const [id, P] of presets) {
      if (homeIds.has(id) || /^home/i.test(id) || /^home\b/i.test(P.name || '')) byKind.home.push([id, P]);
      else byKind[P.palette || 'all'].push([id, P]);
    }
    const readyN = presets.filter(([, P]) => presetReady(P)).length;
    const emptyN = Math.max(0, presets.length - readyN);
    const tallyCell = (n, label) => h('div', { class: 'tcell' }, h('b', {}, String(n)), h('span', {}, label));
    const presetsPanel = h('div', { class: 'panel showpresets' },
      h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, 'PRESETS'),
        h('span', { class: 'count' }, presets.length ? `${readyN}/${presets.length} REBUILT` : 'EMPTY')),
      h('div', { class: 'showpreset-kinds' },
        [['home', 'HOME'], ['color', 'CP'], ['intensity', 'IP'], ['all', 'PR']].map(([k, l]) =>
          h('span', { class: 'chip' + (byKind[k].length ? '' : ' dim') }, `${l} ${byKind[k].length}`))),
      h('div', { class: 'showpreset-tally' },
        tallyCell(presets.length, 'PRESETS'),
        tallyCell(readyN, 'REBUILT'),
        tallyCell(emptyN, 'EMPTY'),
        tallyCell(sectCount(doc.groups), 'GROUPS'),
        tallyCell(sectCount(doc.looks), 'LOOKS'),
        tallyCell(sectCount(doc.overlays), 'OVERLAYS'),
        tallyCell(sectCount(doc.fx), 'FX')),
      h('p', { class: 'dim m showpreset-hint' },
        'INVENTORY ONLY — COUNTS FROM THIS SHOW FILE. RECORD AND EDIT ON ',
        h('button', { type: 'button', class: 'helplink', onclick: () => jump('edit', 'palettes') }, 'EDIT · PALETTES'),
        '; APPLY FROM ',
        h('button', { type: 'button', class: 'helplink', onclick: () => jump('edit', 'programmer') }, 'EDIT · PROGRAMMER'),
        '.'),
      doc.homePalette ? h('div', { class: 'dim m' }, `SHOW HOME PALETTE: ${U(doc.presets?.[doc.homePalette]?.name || doc.homePalette)}`) : null,
      presets.length ? null : h('div', { class: 'dim m' },
        'NO PRESETS YET — OPEN A DEMO OR RECORD CP / IP / PR ON ',
        h('button', { type: 'button', class: 'helplink', onclick: () => jump('edit', 'palettes') }, 'EDIT · PALETTES'),
        '.'));

    // ---- SHOW WIZARD: guided new-show creation ----
    wizardStep = Math.max(0, Math.min(wizardStep, WIZ_STEPS.length - 1));
    const W = WIZ_STEPS[wizardStep];
    const kindDemos = demosForKind(wizDemos || [], wiz.kind);
    const pickedDemo = (wizDemos || []).find(x => x.id === wiz.demoId) || kindDemos[0] || null;
    if (wiz.start === 'demo' && pickedDemo && wiz.demoId !== pickedDemo.id) wiz.demoId = pickedDemo.id;
    const setKind = id => {
      const keepName = wiz.name, keepVenue = wiz.venue, keepSite = wiz.site;
      wiz = kindDefaults(id);
      wiz.name = keepName; wiz.venue = keepVenue; wiz.site = keepSite;
      if (wiz.start === 'demo' && wiz.demoId) {
        const match = demosForKind(wizDemos || [], id).find(x => x.id === wiz.demoId) || demosForKind(wizDemos || [], id)[0];
        wiz.demoId = match?.id || wiz.demoId;
      }
      redrawShow();
    };
    const canNext = () => {
      syncWizFields();
      if (W.id === 'kind') return !!wiz.kind;
      if (W.id === 'start') return wiz.start === 'empty' || !!wiz.demoId;
      if (W.id === 'identity') return !!String(wiz.name || '').trim();
      if (W.id === 'universes') return wiz.start === 'demo' || wiz.spaces.every(s => s.name && s.from >= 1);
      return true;
    };
    const refreshWizNext = () => {
      syncWizFields();
      const btn = document.getElementById('wiznext');
      if (btn) btn.disabled = !canNext();
    };
    const wizInp = (value, attrs = {}) => inp(value, { oninput: refreshWizNext, ...attrs });
    const createBlock = W.id === 'create' ? wizardCreateCheck() : null;
    const canCreate = W.id === 'create' && !wizBusy;
    const wizardBody = () => {
      if (W.id === 'kind') {
        return h('div', { class: 'wizbody' },
          h('p', { class: 'dim m' }, 'What kind of show is being built? This sets format metadata and the wizard defaults (demo template, spaces, universes).'),
          h('div', { class: 'showkinds' }, SHOW_KINDS.map(k => h('button', {
            class: 'chip' + (wiz.kind === k.id ? ' sel' : ''), title: k.blurb, onclick: () => setKind(k.id),
          }, k.label))),
          h('p', { class: 'dim m' }, kindBlurb(wiz.kind)));
      }
      if (W.id === 'start') {
        return h('div', { class: 'wizbody' },
          h('p', { class: 'dim m' }, 'Start from a demo template (rebuilt presets, patch and looks) or an empty skeleton you allocate yourself.'),
          h('div', { class: 'seg' },
            h('button', { class: wiz.start === 'demo' ? 'sel' : '', disabled: !kindDemos.length, onclick: () => { wiz.start = 'demo'; wiz.demoId = kindDemos[0]?.id || wiz.demoId; redrawShow(); } }, 'DEMO TEMPLATE'),
            h('button', { class: wiz.start === 'empty' ? 'sel' : '', onclick: () => { wiz.start = 'empty'; redrawShow(); } }, 'EMPTY SKELETON')),
          wiz.start === 'demo' ? h('div', { class: 'wizdemos' }, kindDemos.length ? kindDemos.map(x => h('button', {
            class: 'wizdemo' + (wiz.demoId === x.id ? ' sel' : ''),
            onclick: () => { wiz.demoId = x.id; redrawShow(); },
          }, h('b', {}, U(x.name)), h('span', { class: 'dim m' }, `${x.spaces} SP · ${x.fixtures} FIX · ${x.presets} PRE · ${x.looks} LK`),
            h('span', { class: 'dim m' }, x.description || ''))) : h('div', { class: 'dim m' }, 'NO DEMO FOR THIS KIND — USE EMPTY SKELETON.'))
            : h('p', { class: 'dim m' }, 'Empty: name, location and universe allocation only. Patch and presets come next after CREATE.'));
      }
      if (W.id === 'identity') {
        return h('div', { class: 'wizbody' },
          h('p', { class: 'dim m' }, 'Show name and where it lives (venue / site). Spaces are named on the next step.'),
          h('div', { class: 'form' },
            field('SHOW NAME', wizInp(wiz.name, { id: 'wizname', placeholder: 'KGO · STUDIO 1' })),
            field('VENUE', wizInp(wiz.venue, { id: 'wizvenue', placeholder: 'BUILDING / PLANT' })),
            field('SITE', wizInp(wiz.site, { id: 'wizsite', placeholder: 'CITY / SITE' }))));
      }
      if (W.id === 'universes') {
        // Universe allocation UI — ranges per space are valid; terminology notes in 2026-12-11-show-wizard-universes.md.
        if (wiz.start === 'demo') {
          const rows = pickedDemo?.spaceList || [];
          return h('div', { class: 'wizbody' },
            h('p', { class: 'dim m' }, 'Demo template keeps its space → universe ownership (one universe, one space). Allocation below is what you will get.'),
            h('table', { class: 't' },
              h('tr', {}, h('th', {}, 'SPACE / LOCATION'), h('th', {}, 'UNIVERSES')),
              rows.length ? rows.map(s => h('tr', {}, h('td', { class: 'rowname' }, U(s.name)), h('td', { class: 'm' }, (s.universes || []).join(', ') || '—')))
                : [h('tr', {}, h('td', { class: 'dim m', colspan: 2 },
                  pickedDemo ? 'NO SPACES IN THIS DEMO FILE' : (wizDemos?.length ? 'PICK A DEMO TEMPLATE ON THE START STEP' : 'COULD NOT LOAD DEMOS')))]));
        }
        return h('div', { class: 'wizbody' },
          h('p', { class: 'dim m' }, 'Allocate DMX universes to physical locations. Each universe belongs to one space.'),
          h('div', { class: 'seg' },
            h('button', { class: wiz.uniMode === 'single' ? 'sel' : '', title: 'One location, one universe (USB / Enttec-style)', onclick: () => { syncWizFields(); applyUniMode('single'); redrawShow(); } }, 'SINGLE UNIVERSE'),
            h('button', { class: wiz.uniMode === 'multi' ? 'sel' : '', title: 'Studios and remotes each get a universe or range', onclick: () => { syncWizFields(); applyUniMode('multi'); redrawShow(); } }, 'MULTI-LOCATION')),
          wiz.uniMode === 'single'
            ? h('div', { class: 'wizunis wizunis-single' },
              h('div', { class: 'wizuni-hd' }, h('span', {}, 'LOCATION'), h('span', {}, 'UNIVERSE')),
              (wiz.spaces[0] ? [wiz.spaces[0]] : [{ name: 'Space 1', from: 1, to: 1 }]).map((s, i) => h('div', { class: 'wizuni-row', 'data-wiz-space': String(i) },
                wizInp(s.name, { 'data-k': 'name', placeholder: 'STUDIO / KIT' }),
                wizInp(s.from, { 'data-k': 'from', type: 'number', min: 1, max: 63999, title: 'DMX universe number', placeholder: '8' }))))
            : h('div', { class: 'wizunis' },
              h('div', { class: 'wizuni-hd' }, h('span', {}, 'LOCATION'), h('span', {}, 'FROM'), h('span', {}, 'TO'), h('span', {}, '')),
              wiz.spaces.map((s, i) => h('div', { class: 'wizuni-row', 'data-wiz-space': String(i) },
                wizInp(s.name, { 'data-k': 'name', placeholder: 'STUDIO / FLASH' }),
                wizInp(s.from, { 'data-k': 'from', type: 'number', min: 1, max: 63999 }),
                wizInp(s.to, { 'data-k': 'to', type: 'number', min: 1, max: 63999 }),
                h('button', { class: 'mini danger', title: 'Remove', onclick: () => { syncWizFields(); wiz.spaces.splice(i, 1); if (!wiz.spaces.length) wiz.spaces = [{ name: 'Space 1', from: 1, to: 1 }]; redrawShow(); } }, '×')))),
          wiz.uniMode === 'multi' ? h('div', { class: 'row' }, h('button', { onclick: () => {
            syncWizFields();
            const last = wiz.spaces[wiz.spaces.length - 1];
            const next = (Number(last?.to) || Number(last?.from) || 0) + 1;
            wiz.spaces.push({ name: `Space ${wiz.spaces.length + 1}`, from: next, to: next });
            redrawShow();
          } }, '+ LOCATION')) : null,
          h('p', { class: 'dim m' }, wiz.uniMode === 'single'
            ? `ONE LOCATION → UNIVERSE ${wiz.spaces[0]?.from || 1}.`
            : `RANGES: ${wiz.spaces.map(s => `${U(s.name)} ${uniLabel(s.from, s.to)}`).join(' · ')}`));
      }
      if (W.id === 'presets') {
        if (wiz.start === 'demo' && pickedDemo) {
          const list = pickedDemo.presetList || [];
          return h('div', { class: 'wizbody' },
            h('p', { class: 'dim m' }, `Demo “${U(pickedDemo.name)}” brings ${pickedDemo.presets} rebuilt presets (home + CP/IP/PR). They land with the show on CREATE.`),
            h('div', { class: 'showpreset-kinds' },
              h('span', { class: 'chip' }, `${pickedDemo.presets} PRESETS`),
              h('span', { class: 'chip' }, `${pickedDemo.looks} LOOKS`),
              h('span', { class: 'chip' }, `${pickedDemo.fixtures} FIXTURES`)),
            list.length ? h('div', { class: 'wizpreset-list m' }, list.map(p => h('span', { class: 'tag' }, U(p.name))).concat(pickedDemo.presets > list.length ? [h('span', { class: 'dim' }, `+${pickedDemo.presets - list.length}`)] : []))
              : h('div', { class: 'dim m' }, 'PRESET LIST UNAVAILABLE — DEMO STILL INCLUDES THEM.'));
        }
        return h('div', { class: 'wizbody' },
          h('p', { class: 'dim m' }, 'Empty skeleton has no presets yet. After CREATE: PATCH fixtures, then record CP/IP/PR on PALETTES (or re-run the wizard with a demo template to pull rebuilt starters).'),
          h('button', { onclick: () => { syncWizFields(); wiz.start = 'demo'; wiz.demoId = kindDemos[0]?.id || null; wizardStep = 1; redrawShow(); } }, 'SWITCH TO DEMO TEMPLATE…'));
      }
      // create
      const spaceSummary = wiz.start === 'demo'
        ? (pickedDemo?.spaceList || []).map(s => `${U(s.name)} ${ (s.universes || []).join(',') }`).join(' · ')
        : wiz.spaces.map(s => `${U(s.name)} ${uniLabel(s.from, s.to)}`).join(' · ');
      return h('div', { class: 'wizbody' },
        h('p', { class: 'dim m' }, 'Create replaces the current show (saved to HISTORY when it has content).'),
        !(Q.show?.firstStart || Q.setupOk) ? h('p', { class: 'wizwarn m' }, 'SETUP IS LOCKED. UNLOCK FROM THE TOP BAR, THEN CREATE SHOW.') : null,
        wizErr ? h('div', { class: 'wizerr m', role: 'alert' }, wizErr) : null,
        h('div', { class: 'kv wizsum' },
          h('span', {}, 'KIND'), h('b', {}, kindLabel(wiz.kind)),
          h('span', {}, 'NAME'), h('b', {}, U(wiz.name || '—')),
          h('span', {}, 'LOCATION'), h('b', {}, U([wiz.venue, wiz.site].filter(Boolean).join(' · ') || '—')),
          h('span', {}, 'START'), h('b', {}, wiz.start === 'demo' ? `DEMO ${U(pickedDemo?.name || wiz.demoId || '')}` : 'EMPTY SKELETON'),
          h('span', {}, 'UNIVERSES'), h('b', {}, spaceSummary || '—'),
          h('span', {}, 'PRESETS'), h('b', {}, wiz.start === 'demo' ? `${pickedDemo?.presets || 0} FROM DEMO` : 'NONE YET')));
    };
    const toggleWizard = () => Q.leaving(() => { wizardOpen = !wizardOpen; if (wizardOpen) wizardStep = 0; redrawShow(); });
    const wizard = h('div', { class: 'panel showwizard' + (wizardOpen ? ' open' : '') },
      h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, 'SHOW WIZARD'),
        h('span', { class: 'count' }, wizardOpen ? `STEP ${wizardStep + 1}/${WIZ_STEPS.length}` : 'USE NEW SHOW… IN SHOW FILE')),
      h('div', { class: 'wizsteps' }, WIZ_STEPS.map((s, i) => h('button', {
        class: 'wizstep' + (wizardOpen && i === wizardStep ? ' sel' : '') + (i < wizardStep ? ' ok' : ''),
        onclick: () => { syncWizFields(); wizardOpen = true; wizardStep = i; redrawShow(); },
      }, `${i < wizardStep ? '●' : '○'} ${s.label}`))),
      wizardOpen ? h('div', { class: 'wizpanel' },
        h('div', { class: 'hd' }, `STEP ${wizardStep + 1}/${WIZ_STEPS.length}: ${W.label}`),
        wizardBody(),
        h('div', { class: 'row actbar' },
          h('button', { disabled: wizardStep === 0 || wizBusy, onclick: () => { syncWizFields(); wizardStep--; redrawShow(); } }, 'BACK'),
          W.id === 'create' ? h('button', { class: 'on', disabled: !canCreate, title: createBlock || (wizBusy ? 'CREATING…' : ''), onclick: () => createFromWizard() }, wizBusy ? 'CREATING…' : 'CREATE SHOW')
            : h('button', { id: 'wiznext', class: 'on', disabled: !canNext(), onclick: () => { if (!canNext()) return Q.toast('FINISH THIS STEP', true); syncWizFields(); wizardStep++; redrawShow(); } }, 'NEXT'),
          h('button', { disabled: wizBusy, onclick: () => { wizardOpen = false; redrawShow(); } }, 'CLOSE'))) : null,
      !wizardOpen ? h('p', { class: 'dim m' }, Q.show?.firstStart
        ? 'NEW STATION: SEE GETTING STARTED ABOVE, OR RUN THE WIZARD STEP BY STEP.'
        : 'CREATE ANOTHER SHOW: KIND → START → NAME/PLACE → UNIVERSES → PRESETS → CREATE.') : null);

    const showHelp = h('div', { class: 'panel showhelp showhelp-info' },
      h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, 'FIRST-TIME HELP'), h('span', { class: 'tag' }, 'OPTIONAL')),
      h('p', { class: 'dim m' }, 'BUILT-IN DEMO SHOWS ARE STARTER FILES (PATCH, PRESETS, LOOKS). OPENING ONE REPLACES THE SHOW; THE CURRENT FILE IS SAVED TO HISTORY FIRST.'),
      h('button', { class: 'helplink', type: 'button', title: 'Browse built-in demo shows', onclick: () => Q.demos() }, 'BROWSE DEMO SHOWS…'));

    // ---- THIS SHOW / HISTORY ----
    const side = h('div', { class: 'showside' },
      wizard,
      showHelp,
      h('div', { class: 'panel thisshow' }, h('div', { class: 'toolbar showpath-bar' }, h('span', { class: 'ttl' }, 'ON DISK'),
        h('span', { class: 'count m path-clip', title: sv.file || '' }, sv.file || '—')),
        h('p', { class: 'dim m' }, 'SHOW NAME, KIND, LOCATION, VERSION, AND LAST SAVED ARE IN THE PINNED SHOW FILE BAR.')),
      h('div', { class: 'panel' }, h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, 'HISTORY'), h('span', { class: 'count' }, `${hist.length} COPIES`)),
        h('p', { class: 'dim m' }, 'SAVE AS VERSIONS ARE KEPT. COPIES BEFORE EDITS, IMPORTS AND RESTORES: LAST 100.'),
        h('div', { class: 'histlist' }, h('table', { class: 't' }, hist.length ? [...hist.filter(x => x.named), ...hist.filter(x => !x.named)].map(x => h('tr', { class: x.named ? 'named' : '' },
          h('td', { class: 'm' }, x.at ? new Date(x.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : x.file),
          h('td', { class: x.named ? '' : 'dim' }, x.named ? h('b', {}, String(x.why || '').toUpperCase()) : String(x.why || '').toUpperCase(), x.named ? h('span', { class: 'tag', style: { marginLeft: '6px' } }, 'VERSION') : null), h('td', { class: 'dim m' }, fmtSize(x.size)),
          h('td', { class: 'acts' }, Q.more(x.file, [
            { label: 'DOWNLOAD', run: () => { location.href = `/api/show/copy?file=${encodeURIComponent(x.file)}`; } },
            { label: x.named ? 'OPEN THIS VERSION…' : 'RESTORE…', danger: true, run: async () => {
              if (!await Q.confirm(x.named ? `Open version ${String(x.why).toUpperCase()} as the show? Current show saved to HISTORY.` : `Restore the show from ${x.at ? new Date(x.at).toLocaleString() : 'this copy'}? Current show saved to HISTORY.`, x.named ? 'OPEN' : 'RESTORE', true)) return;
              const r = await Q.call('POST', '/api/show/restore', { file: x.file });
              Q.actionResult(x.named ? 'OPEN SHOW VERSION' : 'RESTORE SHOW COPY', r);
              if (!r.ok) return Q.toast(r.message, true);
              Q.toast(r.message); Q.doc = null; redrawShow();
            } }])))) : [h('tr', {}, h('td', { class: 'dim m' }, 'NO COPIES YET'))]))));

    const lastNamed = hist.find(x => x.named);
    const diskFile = sv.file ? String(sv.file).replace(/^.*[/\\]/, '') : '';
    const saved0 = Q.state?.saved || {};
    const savedLabel = saved0.ok === false ? saved0.message
      : saved0.at ? fmtSavedAt(saved0.at)
      : sv.at ? fmtSavedAt(sv.at)
      : '—';
    const openImportExport = () => {
      const exportTable = h('table', { class: 't ioexp' },
        h('tr', {}, h('th', {}, 'SECTION'), h('th', {}, 'IN THIS SHOW')),
        Object.keys(SECT_LABEL).map(k => h('tr', {}, h('td', { class: 'rowname' }, SECT_LABEL[k]), h('td', { class: 'dim' }, String(sectCount(doc[k]))))));
      const importPreview = imp && impFile
        ? h('div', { class: 'ioimp-prev' },
          h('p', { class: 'm' }, `${impFile.name} · ${fmtSize(impFile.size)} · ${String(imp.label || 'FILE').toUpperCase()}`),
          h('p', { class: 'dim m' }, (imp.report || []).slice(0, 2).join(' · ') || 'FILE READ'),
          imp.review ? h('table', { class: 't ioexp' },
            h('tr', {}, h('th', {}, 'SECTION'), h('th', {}, 'NEW'), h('th', {}, 'CHG'), h('th', {}, 'DEL')),
            Object.keys(SECT_LABEL).filter(k => imp.sections?.includes(k) || imp.review.sections?.[k]).map(k => {
              const c = imp.review.sections?.[k]?.counts || {};
              return h('tr', {}, h('td', { class: 'rowname' }, SECT_LABEL[k]), h('td', { class: 'add' }, String(c.added || 0)),
                h('td', { class: 'chg' }, String(c.changed || 0)), h('td', { class: 'del' }, String(c.removed || 0)));
            })) : h('p', { class: 'dim m' }, 'READING…'))
        : h('p', { class: 'dim m' }, 'NO FILE YET. CHOOSE A FILE TO SEE WHAT IT CONTAINS AND HOW IT DIFFERS FROM THIS SHOW.');
      const d = h('dialog', { class: 'show-io', 'aria-label': 'Import and export show file' },
        h('div', { class: 'hd' }, 'IMPORT · EXPORT'),
        h('div', { class: 'iopane' },
          h('div', { class: 'k' }, 'EXPORT'),
          h('p', { class: 'dim m' }, 'DOWNLOAD IS A DATED QLX SHOW COPY (.QLX.JSON) WITH THE SECTIONS BELOW. THE LIVE SHOW FILE ON DISK IS UNCHANGED.'),
          h('p', { class: 'm' }, `${U(doc.name || 'UNTITLED')} · ${diskFile || '—'}`),
          exportTable,
          h('div', { class: 'row actbar' },
            h('a', { class: 'btn on', href: '/api/show/export', download: '', title: 'Copy the show to this computer', onclick: () => d.close() }, 'DOWNLOAD'))),
        h('div', { class: 'iopane' },
          h('div', { class: 'k' }, 'IMPORT'),
          h('p', { class: 'dim m' }, 'OPEN SHOW REPLACES THIS SHOW WHEN YOU PICK A QLX FILE. IMPORT MERGES PATCH, TYPES, LOOKS, AND MORE — REVIEW BEFORE APPLY.'),
          h('p', { class: 'dim m' }, 'QLX SHOW · STATION FILE · EOS ASCII (.ASC) · GRANDMA2/3 XML (.XML/.GMA) · CSV PATCH · GDTF · MVR · OPEN FIXTURE LIBRARY (.JSON).'),
          importPreview,
          h('div', { class: 'row iopick' },
            h('button', { class: 'act', title: 'Replace the show with a file. Current show saved to HISTORY.', onclick: () => { d.close(); pickOpenShow(); } }, 'OPEN SHOW…'),
            h('button', { class: 'act', title: 'Add or update parts of the show from a file', onclick: () => { d.close(); pickImport(); } }, 'IMPORT…'),
            imp ? h('button', { onclick: () => d.close() }, 'REVIEW ON PAGE…') : null)),
        h('menu', {}, h('button', { type: 'button', onclick: () => d.close() }, 'CLOSE')));
      d.onclose = () => d.remove();
      document.body.append(d);
      d.showModal();
    };
    const showFile = h('div', { class: 'panel showfile showfile-pinned' },
      h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, 'SHOW FILE'),
        impBusy ? h('span', { class: 'dim m' }, 'READING FILE…') : null,
        impFile ? h('span', { class: 'count' }, `${impFile.name} · ${fmtSize(impFile.size)}${imp ? ` · ${imp.label.toUpperCase()}` : ''}`) : null),
      h('div', { class: 'showfile-row' },
        h('div', { class: 'showfile-meta' },
          h('span', { class: 'sf-name', title: doc.name || '' }, U(doc.name || 'UNTITLED')),
          h('span', { class: 'tag sf-kind', title: 'Show kind' }, kindLabel(doc.showKind)),
          h('span', { class: 'sf-bit dim m', title: locText(doc.location) ? `Location · ${locText(doc.location)}` : 'Location' }, U(locText(doc.location) || '—')),
          h('span', { class: 'sf-bit dim m', title: sv.file ? `Show file · ${sv.file}` : 'Show file' }, diskFile || '—'),
          h('span', { class: 'sf-bit dim m', title: lastNamed ? `Named version · ${lastNamed.why} · ${lastNamed.file}` : 'Named SAVE AS version' },
            lastNamed ? String(lastNamed.why || '').toUpperCase() : '—'),
          h('span', { id: 'savedline', class: `savedline sf-saved m ${saved0.ok === false ? 'bad' : 'ok'}`, title: saved0.ok === false ? '' : 'Last saved to disk' }, savedLabel)),
        h('div', { class: 'showfile-actions' },
          h('button', { class: 'act' + (wizardOpen ? ' sel' : ''), title: 'Guided new show: kind, location, universes, presets', onclick: toggleWizard }, wizardOpen ? 'CLOSE WIZARD' : 'NEW SHOW…'),
          h('button', { class: 'act' + (impFile && impOpen ? ' sel' : ''), title: 'Replace the show with a file. Current show saved to HISTORY.', onclick: pickOpenShow }, 'OPEN SHOW…'),
          h('button', { class: 'act' + (impFile || imp ? ' sel' : ''), title: 'Import from another file or download a copy of this show', onclick: openImportExport }, 'IMPORT · EXPORT…'),
          h('button', { class: 'act on', title: 'Write the show file now and keep a copy in HISTORY (Ctrl+S)', onclick: () => Q.saveShow() }, 'SAVE'),
          h('button', { class: 'act', title: 'Save, and keep a named version in HISTORY (Ctrl+Shift+S)', onclick: () => Q.saveShowAs() }, 'SAVE AS…'),
          h('a', { class: 'btn', href: '/api/show/export', download: '', title: 'Copy the show to this computer. The show file on the station is unchanged.' }, 'DOWNLOAD'),
          chooser)));
    const firstRun = Q.show?.firstStart ? h('div', { class: 'panel show-firstrun showhelp-info' },
      h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, 'NEW STATION'), h('span', { class: 'tag' }, 'INFO')),
      h('p', { class: 'dim m' }, 'THIS SHOW FILE IS EMPTY. PICK A DEMO STARTER OR RUN THE WIZARD TO CREATE AN EMPTY SHOW. NOTHING RUNS UNTIL YOU CHOOSE.'),
      h('div', { class: 'row actbar' },
        h('button', { class: 'act', type: 'button', title: 'Browse built-in demo shows (replaces this empty show)', onclick: () => Q.demos(true) }, 'BROWSE DEMO SHOWS…'),
        h('button', { type: 'button', onclick: toggleWizard }, 'NEW SHOW WIZARD…'))) : null;
    const main = h('div', { class: 'showmain' }, overview, locations, presetsPanel, panel);
    root.replaceChildren(h('div', { class: 'pad showpage' }, showFile, firstRun, h('div', { class: 'showpage-grid' }, main, side)));
    savedLine(true);
  });
  // The saved line follows the live state: time stamp, or the failure reason in red.
  let savedKey = '';
  const savedLine = (force = false) => {
    const el = document.getElementById('savedline'), s = Q.state?.saved; if (!el || !s) return;
    const key = `${s.at}|${s.ok}|${s.message}`; if (!force && key === savedKey) return; savedKey = key;
    el.className = `savedline sf-saved m ${s.ok ? 'ok' : 'bad'}`;
    el.title = s.ok ? 'Last saved to disk' : '';
    el.textContent = s.ok ? (s.at ? fmtSavedAt(s.at) : '—') : s.message;
  };
  Q.pages.show.render = () => savedLine();
  Q.pages.show.saved = () => redrawShow();
  Q.pages.show.openWizard = () => { wizardOpen = true; wizardStep = 0; wiz = kindDefaults(wiz.kind || 'tv-studio'); redrawShow(); };

  // ---------- KIOSKS: locked-down playback pages for installs (/kiosk/<id>) ----------
  // A kiosk is one space and a short list of looks, overlays and FX it may fire (and optionally ALL OFF). Its key is
  // made here and shown once as a link; the server checks it on every tap. On air the kiosk locks.
  let kPick = null, kLink = null;
  // The kiosk as its screen shows it (saved settings), scaled into the column; view-only, through the Setup session.
  const kioskPreview = id => {
    const frame = h('iframe', { src: `/kiosk/${encodeURIComponent(id)}?preview=${encodeURIComponent(Q.setupKey || '')}`, title: 'Kiosk preview', tabindex: '-1' });
    const box = h('div', { class: 'kprev' }, frame);
    const fit = () => { if (box.isConnected) box.style.setProperty('--s', String(box.clientWidth / 1280)); };
    requestAnimationFrame(fit); new ResizeObserver(fit).observe(box);
    return h('div', { class: 'panel' }, h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, 'PREVIEW'), h('span', { class: 'count' }, 'AS SAVED · 1280 × 800')), box);
  };
  const redrawKiosks = page('kiosks', async root => {
    const doc = await Q.loadDoc();
    const K = doc.kiosks || {};
    const keys = (await Q.call('GET', '/api/kiosk/keys')).keys || {};
    const spaces = Object.entries(doc.spaces || {}).filter(([id]) => !id.startsWith('_'));
    if (kPick && !K[kPick]) kPick = null;
    if (!kPick) kPick = Object.keys(K)[0] || null;
    const newKiosk = async () => {
      const name = await Q.prompt('Kiosk name:', '');
      if (!name) return;
      const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'kiosk';
      if (K[id]) return Q.toast(`KIOSK ${id.toUpperCase()} EXISTS`, true);
      const r = await save('kiosks', id, { name, space: Q.space && doc.spaces[Q.space] ? Q.space : spaces[0]?.[0], items: [], release: false }, `KIOSK ${id.toUpperCase()}`);
      if (r.ok) { kPick = id; kLink = null; Q.doc = null; redrawKiosks(); }
    };
    const list = h('table', { class: 't' }, h('tr', {}, ['KIOSK', 'SPACE', 'ITEMS', 'LINK'].map(x => h('th', {}, x))),
      Object.entries(K).map(([id, k]) => h('tr', { class: 'rowtap' + (id === kPick ? ' sel' : ''), onclick: () => {
        if (kPick === id) return;
        Q.leaving(() => { Q.feedback(`KIOSK EDITOR · ${k.name || id}`); kPick = id; kLink = null; redrawKiosks(); });
      } },
        h('td', { class: 'rowname' }, U(k.name || id)), h('td', { class: 'dim' }, U(doc.spaces?.[k.space]?.name || k.space)),
        h('td', { class: 'dim' }, `${(k.items || []).length}${k.release ? ' + ALL OFF' : ''}`), h('td', { class: keys[id] ? '' : 'dim' }, keys[id] ? 'SET' : 'NONE'))),
      Object.keys(K).length ? null : h('tr', {}, h('td', { colspan: 4, class: 'dim m' }, 'NO KIOSKS YET')));
    let editor = h('div', { class: 'panel' }, h('div', { class: 'dim m' }, 'NO KIOSKS'));
    if (kPick) {
      const k = K[kPick], kid = kPick;
      const f = { name: inp(k.name || kPick), space: sel(k.space, spaces.map(([id, S]) => [id, `${U(S.name || id)} (${id})`])), release: h('input', { type: 'checkbox', checked: !!k.release }) };
      // The kiosk being edited: its tiles in order (with their own labels) and its layout and branding.
      const SECT = { look: 'looks', overlay: 'overlays', fx: 'fx' };
      const d = { items: (k.items || []).map(it => { const kind = ['look', 'overlay', 'fx'].find(x => it[x] != null); return { kind, id: String(it[kind]) }; }), style: structuredClone(k.style || {}) };
      d.style.labels ||= {};
      const nameOf = it => doc[SECT[it.kind]]?.[it.id]?.name || it.id;
      const box = h('div', { class: 'kitems' }), order = h('div', { class: 'korder' });
      const drawOrder = () => order.replaceChildren(...(d.items.length ? d.items.map((it, n) => h('div', { class: 'krow' },
        h('span', { class: 'kk' }, it.kind.toUpperCase()), h('span', { class: 'kn' }, U(nameOf(it))),
        h('input', { class: 'm', value: d.style.labels[`${it.kind}:${it.id}`] || '', placeholder: 'TILE LABEL (OPTIONAL)', oninput: e => { const v = e.target.value; if (v.trim()) d.style.labels[`${it.kind}:${it.id}`] = v; else delete d.style.labels[`${it.kind}:${it.id}`]; } }),
        h('button', { class: 'mini', title: 'Earlier', disabled: n === 0, onclick: () => {
          [d.items[n - 1], d.items[n]] = [d.items[n], d.items[n - 1]];
          Q.feedback(`KIOSK DRAFT · ${nameOf(it)} MOVED TO TILE ${n}`); drawOrder();
        } }, '▲'),
        h('button', { class: 'mini', title: 'Later', disabled: n === d.items.length - 1, onclick: () => {
          [d.items[n + 1], d.items[n]] = [d.items[n], d.items[n + 1]];
          Q.feedback(`KIOSK DRAFT · ${nameOf(it)} MOVED TO TILE ${n + 2}`); drawOrder();
        } }, '▼')))
        : [h('div', { class: 'dim m' }, 'NOTHING SELECTED')]));
      const fill = () => {
        const sp = f.space.value;
        if (sp !== k.space) d.items = d.items.filter(it => doc[SECT[it.kind]]?.[it.id]?.space === sp);
        const group = (title, kind, sect) => {
          const objs = Object.entries(doc[sect] || {}).filter(([, o]) => o.space === sp);
          return objs.length ? h('div', {}, h('div', { class: 'k' }, title), h('div', { class: 'kgrid' }, objs.map(([id, o]) =>
            h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: d.items.some(it => it.kind === kind && it.id === id), onchange: e => {
              if (e.target.checked) d.items.push({ kind, id }); else d.items = d.items.filter(it => !(it.kind === kind && it.id === id));
              Q.feedback(`KIOSK DRAFT · TILE ${o.name || id} ${e.target.checked ? 'ADDED' : 'REMOVED'}`);
              drawOrder();
            } }), ` ${U(o.name || id)}`)))) : null;
        };
        box.replaceChildren(...[group('LOOKS', 'look', 'looks'), group('OVERLAYS', 'overlay', 'overlays'), group('FX', 'fx', 'fx')].filter(Boolean));
        if (!box.children.length) box.append(h('div', { class: 'dim m' }, 'NOTHING IN THIS SPACE'));
        drawOrder();
      };
      f.space.addEventListener('change', () => { Q.feedback(`KIOSK DRAFT · SPACE ${doc.spaces?.[f.space.value]?.name || f.space.value}`); fill(); });
      f.release.addEventListener('change', () => Q.feedback(`KIOSK DRAFT · ALL OFF KEY ${f.release.checked ? 'ON' : 'OFF'}`));
      fill();
      // Layout and branding.
      const S = d.style;
      const txt = (key, ph) => h('input', { class: 'm', value: S[key] || '', placeholder: ph, maxlength: 120, oninput: e => { S[key] = e.target.value; } });
      const colour = (key, dflt) => h('span', { class: 'row' }, h('input', { type: 'color', value: S[key] || dflt, oninput: e => { S[key] = e.target.value; } }),
        h('button', { class: 'mini', title: 'Back to the default', onclick: e => {
          delete S[key]; e.target.previousSibling.value = dflt; Q.feedback(`KIOSK DRAFT · ${key === 'bg' ? 'BACKGROUND' : 'ACCENT'} DEFAULT`);
        } }, 'DEFAULT'));
      const tileSeg = h('div', { class: 'seg' }, ['S', 'M', 'L'].map(t => h('button', { class: (S.tile || 'M') === t ? 'sel' : '', onclick: e => {
        if ((S.tile || 'M') === t) return;
        S.tile = t; for (const b of e.currentTarget.parentElement.children) b.classList.toggle('sel', b === e.currentTarget);
        Q.feedback(`KIOSK DRAFT · TILE SIZE ${t}`);
      } }, t)));
      const cols = sel(S.columns || 0, [[0, 'FIT THE SCREEN'], ...[1, 2, 3, 4, 5, 6, 8].map(n => [n, `${n}`])], { onchange: e => {
        S.columns = Number(e.target.value); Q.feedback(`KIOSK DRAFT · COLUMNS ${S.columns || 'FIT THE SCREEN'}`);
      } });
      const heads = h('input', { type: 'checkbox', checked: S.headings !== false, onchange: e => {
        S.headings = e.target.checked; Q.feedback(`KIOSK DRAFT · HEADINGS ${S.headings ? 'ON' : 'OFF'}`);
      } });
      const logoImg = h('img', { class: 'klogo', src: S.logo || '', hidden: !S.logo });
      const logoPick = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/svg+xml,image/webp', style: { display: 'none' }, onchange: async e => {
        const file = e.target.files?.[0]; if (!file) return;
        if (file.size > 250_000) return Q.toast('LOGO TOO BIG (250 KB MAX)', true);
        S.logo = await new Promise(ok => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsDataURL(file); });
        logoImg.src = S.logo; logoImg.hidden = false;
        Q.feedback('KIOSK DRAFT · LOGO SELECTED'); guard.paint();
      } });
      const go = async () => {
        const items = d.items.map(it => ({ [it.kind]: it.id }));
        const style = { ...S, labels: Object.fromEntries(Object.entries(S.labels || {}).filter(([key]) => d.items.some(it => `${it.kind}:${it.id}` === key))) };
        for (const key of ['title', 'subtitle']) if (!String(style[key] || '').trim()) delete style[key];
        if (!Object.keys(style.labels).length) delete style.labels;
        if (!style.logo) delete style.logo;
        const r = await save('kiosks', kid, { ...k, name: f.name.value.trim() || kid, space: f.space.value, items, release: f.release.checked, style }, `KIOSK ${kid.toUpperCase()}`);
        if (r.ok) { Q.doc = null; redrawKiosks(); }
        return r;
      };
      const makeLink = async () => {
        if (keys[kPick] && !await Q.confirm(`New link for ${U(k.name || kPick)}? The current link stops working.`, 'NEW LINK', true)) return;
        const r = await Q.call('POST', '/api/kiosk/key', { id: kPick });
        Q.actionResult('CREATE KIOSK LINK', r);
        if (!r.ok) return Q.toast(r.message, true);
        kLink = location.origin + r.path; Q.toast(r.message); redrawKiosks();
      };
      const linkBox = kLink ? h('div', { class: 'klink' },
        h('div', { class: 'k' }, 'KIOSK LINK (SHOWN ONCE)'),
        h('input', { class: 'm', value: kLink, readonly: true, onfocus: e => e.target.select() }),
        h('div', { class: 'row' }, h('button', { onclick: async () => {
          try { await navigator.clipboard.writeText(kLink); Q.feedback('KIOSK LINK · COPIED'); Q.toast('LINK COPIED'); }
          catch { Q.feedback('KIOSK LINK · COPY FAILED', true); Q.toast('COPY FAILED: SELECT AND COPY', true); }
        } }, 'COPY'),
          h('a', { class: 'btn', href: kLink, target: '_blank', rel: 'noopener' }, 'OPEN'))) : null;
      const kBar = h('div', { class: 'row actbar' }, h('button', { class: 'on', onclick: () => guard.save() }, 'SAVE'),
        h('button', { onclick: () => Q.leaving(makeLink) }, keys[kPick] ? 'NEW LINK…' : 'MAKE LINK'),
        keys[kPick] ? h('button', { class: 'danger', onclick: () => Q.leaving(async () => {
          const r = await Q.call('POST', '/api/kiosk/revoke', { id: kid });
          Q.actionResult('REVOKE KIOSK LINK', r); Q.toast(r.message, !r.ok); kLink = null; redrawKiosks();
        }) }, 'REVOKE LINK') : null,
        h('span', { class: 'dim m' }, keys[kPick] ? 'LINK SET · LOCKS ON AIR' : 'NO LINK'));
      editor = h('div', { class: 'panel kedit' },
        h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, `KIOSK · ${U(k.name || kPick)}`), h('span', { class: 'count' }, `/kiosk/${kPick}`), h('span', { class: 'tbsp' }),
          Q.more(k.name || kPick, [{ label: 'DELETE KIOSK…', danger: true, run: async () => {
            if (!await Q.confirm(`Delete kiosk ${U(k.name || kPick)}? Its screen stops working.`, 'DELETE', true)) return;
            if (keys[kPick]) await Q.call('POST', '/api/kiosk/revoke', { id: kPick });
            const r = await save('kiosks', kPick, null, `KIOSK ${kPick.toUpperCase()}`); if (r.ok) { kPick = null; kLink = null; Q.doc = null; redrawKiosks(); }
          } }])),
        h('div', { class: 'form' }, field('NAME', f.name), field('SPACE', f.space), field('ALL OFF KEY', h('label', { class: 'chk' }, f.release, ' RELEASE THE SPACE TO HOME'))),
        h('div', { class: 'hd', style: { marginTop: '12px' } }, 'WHAT IT MAY FIRE'), box,
        h('div', { class: 'hd', style: { marginTop: '12px' } }, 'TILES: ORDER AND LABELS'), order,
        h('div', { class: 'hd', style: { marginTop: '12px' } }, 'LAYOUT AND BRANDING'),
        h('div', { class: 'form' },
          field('TITLE', txt('title', `${U(k.name || kPick)} (THE KIOSK NAME)`)), field('SUBTITLE', txt('subtitle', 'optional')),
          field('LOGO', h('span', { class: 'row' }, logoImg, logoPick, h('button', { class: 'mini', onclick: () => logoPick.click() }, S.logo ? 'REPLACE…' : 'CHOOSE…'),
            h('button', { class: 'mini', onclick: () => { if (!S.logo) return; delete S.logo; logoImg.hidden = true; Q.feedback('KIOSK DRAFT · LOGO CLEARED'); } }, 'CLEAR'), h('span', { class: 'dim m' }, 'PNG, JPEG, SVG · 250 KB'))),
          field('ACCENT', colour('accent', '#2fd17c')), field('BACKGROUND', colour('bg', '#07090b')),
          field('TILE SIZE', tileSeg), field('COLUMNS', cols), field('HEADINGS', h('label', { class: 'chk' }, heads, ' LOOKS / ON-OFF HEADINGS'))),
        kBar,
        linkBox);
      const snapshot = () => JSON.stringify({ name: f.name.value, space: f.space.value, release: f.release.checked, items: d.items, style: d.style });
      const base = snapshot();
      const guard = Q.watchForm({ id: 'kiosk', label: `KIOSK ${U(k.name || kid)}`, scope: editor, bar: kBar, save: go, dirty: () => snapshot() !== base });
    }
    root.replaceChildren(h('div', { class: 'pad' },
      h('div', { class: 'toolbar' }, h('span', { class: 'ttl' }, 'KIOSKS'), h('span', { class: 'count' }, `${Object.keys(K).length} KIOSK${Object.keys(K).length === 1 ? '' : 'S'}`), h('span', { class: 'tbsp' }),
        h('button', { class: 'act', title: 'Locked playback page for one space', onclick: () => Q.leaving(newKiosk) }, 'NEW KIOSK…')),
      h('div', { class: 'kioskpage' }, h('div', { class: 'kleft' }, h('div', { class: 'panel' }, list), kPick ? kioskPreview(kPick) : null), editor)));
  });
})();
