// Panel v2: EDIT > CUES. Cue lists as in docs/design/tracking-spec.md and the Cues board:
// lists on the left, the cue sheet in the middle, the selected cue and the list's playback on the right.
// Edits go to /api/spaces/:id/lists/:list/... (EDIT level, like looks and subs). The command line follows the
// list picked here (CUE 2/ on the command line picks it here too).
(() => {
  const lx = window.LX; if (!lx) return;
  const { h, backend } = lx;
  const cs = { space: null, list: null, sel: null, sheet: null, loading: false, ver: 0, err: null, form: null };

  const spaces = () => lx.state?.spaces || [];
  const spaceState = () => spaces().find(s => s.id === cs.space);
  const lists = () => spaceState()?.lists || [];
  const enc = encodeURIComponent;
  const base = () => `/api/spaces/${cs.space}/lists/${enc(cs.list)}`;

  async function loadSheet() {
    if (!cs.space || !cs.list) { cs.sheet = null; cs.ver++; lx.render(); return; }
    const want = `${cs.space}|${cs.list}`;
    cs.loading = true;
    const r = await backend.call('GET', base()).catch(e => ({ ok: false, message: e.message }));
    cs.loading = false;
    if (want !== `${cs.space}|${cs.list}`) return;
    if (r && r.ok === false) { cs.sheet = null; cs.err = r.message; } else { cs.sheet = r; cs.err = null; }
    if (cs.sheet && cs.sel != null && !cs.sheet.cues.some(c => c.q === cs.sel)) cs.sel = null;
    cs.form = null; cs.ver++; lx.render();
  }
  const pick = id => { try { sessionStorage.setItem('lx2.cuelist', `${cs.space}|${id}`); } catch {} cs.list = id; cs.sel = null; cs.form = null; lx.curList = id; loadSheet(); };
  lx.onCurList = id => { if (lx.page === 'cues' && id !== cs.list) pick(id); };
  // anyone's edit (another panel, the command line, RossTalk RECORD) reloads the sheet
  backend.onMessage(m => {
    if (m.type === 'event' && m.event?.type === 'cuelist' && m.event.space === cs.space && lx.page === 'cues') loadSheet();
  });

  function ensure() {
    if (!cs.space) cs.space = (spaces().find(s => s.id === lx.studio?.id) || spaces()[0])?.id;
    const ls = lists();
    if (cs.list && !ls.some(l => l.id === cs.list)) { cs.list = null; cs.sheet = null; }
    if (!cs.list && ls.length) {
      let kept = null; try { kept = (sessionStorage.getItem('lx2.cuelist') || '').split('|'); } catch {}
      const want = [lx.curList, kept && kept[0] === cs.space ? kept[1] : null].find(id => id && ls.some(l => l.id === id));
      pick(want || ls[0].id);
    }
  }

  // ---------- small helpers ----------
  const tm = t => {
    if (t == null) return '';
    if (typeof t !== 'object') return String(t);
    return t.up === t.down ? String(t.up) : `${t.up} / ${t.down}`;
  };
  const dl = t => (t && typeof t === 'object' && (t.delayUp || t.delayDown)) ? (t.delayUp === t.delayDown ? String(t.delayUp) : `${t.delayUp} / ${t.delayDown}`) : '';
  const nextWhole = () => {
    const qs = (cs.sheet?.cues || []).map(c => Number(c.q));
    return String(qs.length ? Math.floor(Math.max(...qs)) + 1 : 1);
  };
  const lookLabel = name => spaceState()?.looks?.find(l => l.name === name)?.label || name;
  const modeTag = m => m === 'track' ? h('span', { class: 'tag trk' }, 'TRACK') : m === 'clock' ? h('span', { class: 'tag warn' }, 'CLOCK') : h('span', { class: 'tag' }, 'CUE ONLY');
  const ok = r => r && r.ok !== false && !r.refused;
  // A list that is on output while the space is on air: say so before an edit changes the stage.
  async function liveGuard(what) {
    const L = lists().find(l => l.id === cs.list);
    if (!spaceState()?.onAir || !L || L.q == null) return true;
    return lx.confirm(`${spaceState().name.toUpperCase()} IS ON AIR AND LIST ${cs.list} IS LIVE. ${what} CHANGES THE STAGE NOW.`, 'CHANGE IT');
  }
  async function edit(path, body, what) {
    if (what && !(await liveGuard(what))) return null;
    const r = await lx.act(`${base()}${path}`, body);
    if (ok(r)) { if (r.message) lx.toast(r.message.toUpperCase()); await loadSheet(); }
    return r;
  }
  // Dialog with fields; resolves to {name: value} or null.
  const ask = (title, fields, yes = 'SAVE') => new Promise(res => {
    const inputs = {};
    const rows = fields.map(f => {
      const el = f.options
        ? h('select', {}, f.options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(f.value ?? '') }, l)))
        : h('input', { value: f.value ?? '', placeholder: f.placeholder || '' });
      inputs[f.name] = el;
      return h('label', { class: 'cf' }, h('span', {}, f.label), el);
    });
    const d = h('dialog', {}, h('div', { class: 'm' }, title), h('div', { class: 'cform' }, rows),
      h('menu', {}, h('button', { onclick: () => d.close('no') }, 'CANCEL'), h('button', { class: 'on', onclick: () => d.close('yes') }, yes)));
    d.onclose = () => { res(d.returnValue === 'yes' ? Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value.trim()])) : null); d.remove(); };
    document.body.append(d); d.showModal();
    rows[0]?.querySelector('input,select')?.focus();
  });

  // ---------- actions ----------
  async function newList() {
    const taken = new Set(lists().map(l => l.id));
    let n = 1; while (taken.has(String(n))) n++;
    const a = await ask('NEW CUE LIST', [
      { name: 'id', label: 'LIST', value: String(n) },
      { name: 'label', label: 'LABEL', placeholder: 'Election open' },
      { name: 'mode', label: 'MODE', value: 'cue-only', options: [['cue-only', 'CUE ONLY'], ['track', 'TRACK']] },
    ], 'CREATE');
    if (!a || !a.id) return;
    if (taken.has(a.id) && !(await lx.confirm(`LIST ${a.id} EXISTS. REPLACE IT WITH AN EMPTY LIST?`, 'REPLACE'))) return;
    const r = await lx.act(`/api/spaces/${cs.space}/lists/${enc(a.id)}/save`, { list: { label: a.label, mode: a.mode, cues: [] } });
    if (ok(r)) { lx.toast(`LIST ${a.id} CREATED`); pick(a.id); }
  }
  async function listOptions(patch, what) { return edit('/options', patch, what); }
  async function deleteList() {
    if (!(await lx.confirm(`DELETE LIST ${cs.list}${cs.sheet?.label ? ' ' + cs.sheet.label.toUpperCase() : ''} AND ALL ITS CUES?`, 'DELETE'))) return;
    const r = await lx.act(`${base()}/delete`, {});
    if (ok(r)) { lx.toast(`LIST ${cs.list} DELETED`); cs.list = null; cs.sheet = null; cs.ver++; lx.render(); }
  }
  async function recordCue() {
    const L = cs.sheet; if (!L) return;
    const a = await ask(`RECORD INTO LIST ${cs.list} · FROM WHAT IS ON STAGE NOW (MANUAL VALUES)`, [
      { name: 'q', label: 'CUE', value: nextWhole() },
      { name: 'label', label: 'LABEL' },
      { name: 'time', label: 'TIME', placeholder: 'seconds, or up/down' },
    ], 'RECORD');
    if (!a || !a.q) return;
    const r = await edit('/record', { cue: a.q, label: a.label || undefined, time: a.time || undefined }, 'RECORD');
    if (ok(r)) { cs.sel = String(r.q ?? a.q); lx.cmdShow?.(`RECORD CUE ${cs.list}/${cs.sel}`, `RECORDED ${cs.list}/${cs.sel}${r.created ? ' (NEW)' : ''} · ${r.moves} MOVE${r.moves === 1 ? '' : 'S'}`); }
  }
  async function cueFromLook() {
    const looks = (spaceState()?.looks || []).filter(l => l.name !== 'off');
    if (!looks.length) return lx.toast('NO LOOKS IN THIS SPACE', true);
    const a = await ask(`NEW CUE IN LIST ${cs.list} · POINTS AT A LOOK`, [
      { name: 'q', label: 'CUE', value: nextWhole() },
      { name: 'look', label: 'LOOK', value: looks[0].name, options: looks.map(l => [l.name, l.label]) },
      { name: 'label', label: 'LABEL' },
      { name: 'time', label: 'TIME', placeholder: 'seconds, or up/down' },
    ], 'ADD');
    if (!a || !a.q) return;
    if (cs.sheet.cues.some(c => c.q === a.q) && !(await lx.confirm(`CUE ${a.q} EXISTS. POINT IT AT ${lookLabel(a.look).toUpperCase()}?`, 'CHANGE'))) return;
    const r = await edit(`/cues/${enc(a.q)}`, { patch: { look: a.look, label: a.label || lookLabel(a.look), ...(a.time ? { time: a.time } : {}) } }, 'ADD CUE');
    if (ok(r)) cs.sel = r.q;
  }
  async function saveCue(c) {
    const f = cs.form; if (!f) return;
    const num = v => (v === '' ? null : v);
    const time = f.up === '' && f.down === '' && f.du === '' && f.dd === '' ? null
      : { up: Number(f.up || 0), down: Number(f.down === '' ? f.up || 0 : f.down), delayUp: Number(f.du || 0), delayDown: Number(f.dd === '' ? f.du || 0 : f.dd) };
    const patch = { label: f.label, look: f.look || null, time, follow: num(f.follow), hang: num(f.hang), link: num(f.link), loop: num(f.loop), block: f.block, allfade: f.allfade };
    if (!f.look) { patch.only = null; }
    const r = await edit(`/cues/${enc(c.q)}`, { patch }, `EDITING CUE ${c.q}`);
    if (ok(r)) lx.toast(`CUE ${c.q} SAVED`);
  }
  async function updateCue(c) {
    const L = cs.sheet;
    const mode = L.mode === 'track' ? await lx.choose(`UPDATE CUE ${c.q} FROM MANUAL VALUES. TRACK carries the new values on to later cues; CUE ONLY keeps the next cue as it was.`,
      [['', 'CANCEL'], ['cue-only', 'CUE ONLY'], ['track', 'TRACK', 'on']]) : 'cue-only';
    if (!mode) return;
    if (!(await liveGuard(`UPDATE CUE ${c.q}`))) return;
    await lx.cmdRun?.(`UPDATE ${cs.list}/${c.q} ${mode === 'track' ? 'TRACK' : 'CUE ONLY'}`);
    await loadSheet();
  }
  async function deleteCue(c) {
    const mode = await lx.choose(`DELETE CUE ${c.q}${c.label ? ' ' + c.label.toUpperCase() : ''}? CUE ONLY keeps later cues looking as they did; TRACK lets them change.`,
      [['', 'CANCEL'], ['cue-only', 'DELETE CUE ONLY', 'danger'], ['track', 'DELETE TRACK', 'danger']]);
    if (!mode) return;
    const r = await edit(`/cues/${enc(c.q)}/delete`, { mode }, `DELETE CUE ${c.q}`);
    if (ok(r)) { cs.sel = null; lx.toast(`CUE ${c.q} DELETED`); }
  }
  // Playback buttons type their command: GO LIST 2, BACK LIST 2, HOLD LIST 2, RELEASE LIST 2, GOTO CUE 2/4.
  const play = (verb, body = {}) => {
    const L = cs.list;
    const line = verb === 'goto' ? `GOTO CUE ${L}/${body.cue}` : `${verb.toUpperCase()} LIST ${L}`;
    return lx.cmdRun ? lx.cmdRun(line) : lx.act(`${base()}/${verb}`, body);
  };

  // ---------- page ----------
  lx.addPage('cues', 'CUES', (root) => {
    ensure();
    lx.cmdSpace = cs.space;
    const S = spaceState();
    const L = lists().find(l => l.id === cs.list) || null;
    // re-render on data changes only, so typing in the cue form survives the live state ticking
    const k = [cs.space, cs.list, cs.sel, cs.ver, S?.onAir, L && [L.q, L.next, L.held, L.running].join(','), lists().map(l => `${l.id}:${l.q}:${l.label}:${l.mode}:${l.cues}`).join('|')].join('#');
    if (root.dataset.k === k) return;
    root.dataset.k = k;
    const sheet = cs.sheet && cs.sheet.list === cs.list && cs.sheet.space === cs.space ? cs.sheet : null;

    const spaceBar = h('div', { class: 'seg' }, h('span', { class: 'mut' }, 'SPACE'), spaces().map(s =>
      h('button', { class: s.id === cs.space ? 'sel' : '', onclick: () => { cs.space = s.id; cs.list = null; cs.sheet = null; cs.sel = null; cs.ver++; lx.render(); } }, s.name.toUpperCase())));

    // LISTS
    const listRows = lists().map(l => h('button', { class: 'clist' + (l.id === cs.list ? ' sel' : ''), onclick: () => { pick(l.id); lx.cmdRun?.(`CUE ${l.id}/`); } },
      h('span', { class: 'r1' }, h('b', {}, `LIST ${l.id}${l.label ? ' · ' + l.label.toUpperCase() : ''}`), modeTag(l.mode)),
      h('span', { class: 'r2' }, `${l.cues} cue${l.cues === 1 ? '' : 's'}${l.q != null ? ` · ${l.held ? 'HELD' : 'LIVE'} AT ${l.q}` : ''}${l.priority !== 5 ? ` · P${l.priority}` : ''}`)));
    const aside = h('div', { class: 'panel clists' }, h('div', { class: 'hd' }, 'LISTS', h('span', { class: 'r' }, String(lists().length))),
      listRows.length ? listRows : h('div', { class: 'note' }, 'No cue lists in this space yet.'),
      h('button', { class: 'add', onclick: newList }, '+ NEW LIST'));

    if (!L) {
      root.replaceChildren(h('div', { class: 'pad' }, h('div', { class: 'row', style: { marginBottom: '10px' } }, spaceBar),
        h('div', { class: 'cues' }, aside, h('div', { class: 'panel' }, h('div', { class: 'note' }, 'Make a list with + NEW LIST. A list is its own playback layer: GO, BACK, GOTO, HOLD and RELEASE run it here, from the command line, RossTalk (GO LIST 2) and Companion.')))));
      return;
    }

    // HEADER: label, mode, priority, release on base
    const head = h('div', { class: 'row chead' },
      h('b', { class: 'big' }, `LIST ${L.id}${L.label ? ' · ' + L.label.toUpperCase() : ''}`),
      h('button', { onclick: async () => { const a = await ask(`LIST ${L.id}`, [{ name: 'label', label: 'LABEL', value: L.label || '' }]); if (a) listOptions({ label: a.label }); } }, 'RENAME'),
      h('span', { style: { flex: '1' } }),
      h('div', { class: 'seg' }, h('span', { class: 'mut' }, 'MODE'),
        [['cue-only', 'CUE ONLY'], ['track', 'TRACK']].map(([m, t]) => h('button', { class: L.mode === m ? 'sel' : '', onclick: () => L.mode !== m && listOptions({ mode: m }, 'CHANGING THE MODE') }, t))),
      h('label', { class: 'mut' }, 'PRIORITY ', h('select', { onchange: e => listOptions({ priority: Number(e.target.value) }, 'CHANGING THE PRIORITY') },
        Array.from({ length: 10 }, (_, i) => i + 1).map(n => h('option', { value: n, selected: n === L.priority }, n === 5 ? '5 · NORMAL' : String(n))))),
      h('div', { class: 'seg', title: 'Release this list when a base look is taken' }, h('span', { class: 'mut' }, 'ON BASE TAKE'),
        h('button', { class: L.releaseOnBase ? '' : 'sel', onclick: () => L.releaseOnBase && listOptions({ releaseOnBase: false }) }, 'KEEP'),
        h('button', { class: L.releaseOnBase ? 'sel' : '', onclick: () => !L.releaseOnBase && listOptions({ releaseOnBase: true }) }, 'RELEASE')),
      h('button', { class: 'danger', onclick: deleteList }, 'DELETE LIST'));

    // CUE SHEET
    const cues = sheet?.cues || [];
    const cueRow = c => {
      const st = L.q === c.q ? 'live' : L.next === c.q ? 'next' : '';
      const flow = [c.follow != null ? `FOLLOW ${c.follow}` : '', c.hang != null ? `HANG ${c.hang}` : ''].filter(Boolean).join(' ');
      const link = [c.link != null ? `LINK ${c.link}` : '', c.loop != null ? `×${c.loop === 'inf' ? '∞' : c.loop}` : ''].filter(Boolean).join(' ');
      const flags = [c.block ? 'B' : '', c.allfade ? 'AF' : ''].filter(Boolean).join(' ');
      const look = c.look ? (c.only ? `(part) ${lookLabel(c.look)}` : lookLabel(c.look)) : (c.moves ? `${Object.keys(c.moves).length} ch` : '');
      return h('tr', { class: `click ${st}${cs.sel === c.q ? ' sel' : ''}`, onclick: () => { cs.sel = c.q; cs.form = null; lx.cmdPut?.(`GOTO CUE ${cs.list}/${c.q}`); cs.ver++; lx.render(); } },
        h('td', { class: 'q' }, h('b', {}, `${st === 'live' ? (L.held ? '❚❚' : '▶') : st === 'next' ? '›' : ''} ${c.q}`)),
        h('td', {}, c.label || ''), h('td', { class: 'dim' }, look), h('td', {}, tm(c.time)), h('td', { class: 'dim' }, dl(c.time)),
        h('td', { class: flow ? 'warn' : 'dim' }, flow), h('td', { class: 'dim' }, link), h('td', { class: 'dim' }, flags));
    };
    const table = h('div', { class: 'scroll' }, h('table', { class: 't csheet' },
      h('thead', {}, h('tr', {}, ['CUE', 'LABEL', 'LOOK', 'TIME', 'DELAY', 'FOLLOW / HANG', 'LINK', ''].map(x => h('th', {}, x)))),
      h('tbody', {}, cues.length ? cues.map(cueRow) : h('tr', {}, h('td', { colspan: 8, class: 'dim' }, cs.loading ? 'LOADING…' : (cs.err || 'No cues yet. RECORD takes what is on stage; FROM A LOOK points a cue at a saved look.').toString())))));
    const addRow = h('div', { class: 'row', style: { marginTop: '8px' } },
      h('button', { class: 'add', onclick: recordCue, title: 'Records the manual values on stage now. In a TRACK list only what changed is stored.' }, '+ RECORD CUE FROM STAGE'),
      h('button', { class: 'add', onclick: cueFromLook }, '+ CUE FROM A LOOK'));
    const main = h('div', { class: 'panel cmain' }, head, table, addRow);

    // SELECTED CUE
    const c = cues.find(x => x.q === cs.sel) || null;
    let inspector;
    if (c) {
      const f = cs.form ||= {
        label: c.label || '', look: c.look || '',
        up: c.time ? String(c.time.up) : '', down: c.time && c.time.down !== c.time.up ? String(c.time.down) : '',
        du: c.time?.delayUp ? String(c.time.delayUp) : '', dd: c.time && c.time.delayDown !== c.time.delayUp ? String(c.time.delayDown) : '',
        follow: c.follow != null ? String(c.follow) : '', hang: c.hang != null ? String(c.hang) : '',
        link: c.link ?? '', loop: c.loop != null ? String(c.loop) : '', block: !!c.block, allfade: !!c.allfade,
      };
      const inp = (key, ph, w) => h('input', { value: f[key], placeholder: ph || '', style: { width: w || '60px' }, oninput: e => { f[key] = e.target.value; } });
      const chk = (key, label, title) => h('label', { title }, h('input', { type: 'checkbox', checked: f[key], onchange: e => { f[key] = e.target.checked; } }), ' ', label);
      const looks = (S?.looks || []).filter(l => l.name !== 'off');
      // CONTENTS: every value the list outputs at this cue (this cue's own first); ▲/▼ against the cue before, T tracked from an earlier cue
      const idx = cues.indexOf(c), prev = idx > 0 ? cues[idx - 1].values : {};
      const vals = Object.entries(c.values || {}).sort((a, b) => { if (!a[1].t !== !b[1].t) return a[1].t ? 1 : -1; const [ua, ca] = a[0].split('/').map(Number), [ub, cb] = b[0].split('/').map(Number); return ua - ub || ca - cb; });
      const contents = vals.map(([addr, x]) => {
        const p = prev[addr]?.v;
        const kind = x.t ? 'trk' : p == null || x.v > p ? 'up' : x.v < p ? 'down' : '';
        const mark = x.t ? 'T' : kind === 'up' ? '▲' : kind === 'down' ? '▼' : '';
        return h('div', { class: 'cval' }, h('span', { class: 'a' }, addr), h('span', { class: `v ${kind}` }, `${mark} ${Math.round(x.v)}`),
          h('span', { class: 'src' }, x.t ? 'tracked' : 'this cue'));
      });
      inspector = h('div', { class: 'panel csel' },
        h('div', { class: 'hd' }, `CUE ${c.q} · LIST ${L.id}`, h('span', { class: 'r' }, L.mode === 'track' ? 'TRACK' : 'CUE ONLY')),
        h('div', { class: 'cform' },
          h('label', { class: 'cf' }, h('span', {}, 'LABEL'), inp('label', '', '100%')),
          h('label', { class: 'cf' }, h('span', {}, 'LOOK'), h('select', { onchange: e => { f.look = e.target.value; } },
            h('option', { value: '', selected: !f.look }, '— none, values only —'), looks.map(l => h('option', { value: l.name, selected: l.name === f.look }, l.label)))),
          h('div', { class: 'cf' }, h('span', {}, 'TIME'), inp('up', 'up'), h('span', { class: 'mut' }, '/'), inp('down', 'down'), h('span', { class: 'mut' }, 'DELAY'), inp('du', 'up'), h('span', { class: 'mut' }, '/'), inp('dd', 'down')),
          h('div', { class: 'cf' }, h('span', {}, 'FOLLOW'), inp('follow', 's'), h('span', { class: 'mut' }, 'HANG'), inp('hang', 's')),
          h('div', { class: 'cf' }, h('span', {}, 'LINK'), inp('link', 'cue'), h('span', { class: 'mut' }, 'LOOP'), inp('loop', 'n or inf')),
          h('div', { class: 'cf' }, h('span', {}, ''), chk('block', 'BLOCK', 'Stops TRACK edits to earlier cues from changing this cue'), chk('allfade', 'ALLFADE', 'Releases everything this cue does not move'))),
        h('div', { class: 'row' },
          h('button', { class: 'on', onclick: () => saveCue(c) }, 'SAVE CUE'),
          h('button', { onclick: () => updateCue(c), title: 'Stores the manual values on stage into this cue' }, 'UPDATE'),
          h('button', { onclick: () => play('goto', { cue: c.q }) }, 'GOTO'),
          h('button', { class: 'danger', style: { marginLeft: 'auto' }, onclick: () => deleteCue(c) }, 'DELETE')),
        h('div', { class: 'hd', style: { marginTop: '10px' } }, 'CONTENTS · WHAT THIS CUE OUTPUTS', h('span', { class: 'r' }, String(vals.length))),
        h('div', { class: 'cvals' }, contents.length ? contents : h('div', { class: 'note' }, 'This cue outputs nothing of its own.')),
        h('div', { class: 'note' }, h('span', { class: 'up' }, '▲ up'), ' · ', h('span', { class: 'down' }, '▼ down'), ' · ', h('span', { class: 'trk' }, 'T tracked from an earlier cue'), ' · white unchanged'));
    } else {
      inspector = h('div', { class: 'panel csel' }, h('div', { class: 'note' }, 'Pick a cue to edit its label, look, times and flags, and see what it outputs.'));
    }

    // PLAYBACK
    const live = L.q != null ? cues.find(x => x.q === L.q) : null, nxt = L.next != null ? cues.find(x => x.q === L.next) : null;
    const pb = h('div', { class: 'panel cpb' },
      h('div', { class: 'hd' }, `PLAYBACK · LIST ${L.id}`, h('span', { class: 'r' }, `RossTalk GO LIST ${L.id}`)),
      h('div', { class: 'row' },
        h('div', { class: 'ln' }, h('span', { class: 'mut' }, L.held ? 'HELD' : 'LIVE'), h('b', { class: 'live' }, L.q != null ? `${L.q} ${live?.label || ''}` : '—')),
        h('div', { class: 'ln' }, h('span', { class: 'mut' }, 'NEXT'), h('b', { class: 'next' }, L.next != null ? `${L.next} ${nxt?.label || ''}` : '—'))),
      S?.onAir ? h('div', { class: 'note warn' }, 'ON AIR · a GO from here asks first') : null,
      h('div', { class: 'pbk' },
        h('button', { onclick: () => play('back') }, 'BACK'),
        h('button', { onclick: () => play('hold') }, L.held ? 'HELD' : 'HOLD'),
        h('button', { class: 'go', onclick: () => play('go') }, L.held ? 'GO · RESUME' : 'GO')),
      h('button', { style: { width: '100%', marginTop: '6px' }, disabled: L.q == null, onclick: () => play('release') }, 'RELEASE LIST'));

    root.replaceChildren(h('div', { class: 'pad' },
      h('div', { class: 'row', style: { marginBottom: '10px' } }, spaceBar, S?.onAir ? h('span', { class: 'tag air' }, 'ON AIR') : null),
      h('div', { class: 'cues' }, aside, main, h('div', { class: 'cside' }, inspector, pb))));
  });
})();
