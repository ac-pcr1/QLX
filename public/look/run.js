// QLX web UI: PLAYBACK, one board per space. Preview before TAKE: tapping a look makes it NEXT (amber) and the
// board's NEXT strip shows what the space would look like; TAKE puts it up. No Live/Blind: the programmer is the
// only blind place, and the stage map shows it.
// Every button is one typed command; the bar shows the line it stands for (TAKE LOOK day, TAKE OVERLAY goal...).
(() => {
  const Q = window.QLX, { h, $ } = Q;
  const next = {};            // space -> previewed look id ('' = home)
  const preview = {};         // space -> { look, i, c } from /api/preview
  let filter = Q.store.get('qlx.play.filter') || 'all';
  let timer = null;

  const pct = v => `${Math.round(v)}%`;
  const dot = (i, c) => h('i', { style: { background: c || '#d8d8d8', opacity: String(0.12 + 0.88 * (i || 0) / 100) }, title: `${i}%` });
  const strip = (sw, n) => h('div', { class: 'strip' }, (sw ? sw.i : Array(n).fill(0)).map((i, k) => dot(i, sw?.c[k])));
  // A level readout that keeps its width when off: the placeholder holds the space, hidden.
  const lv = (text, room, cls = '') => h('span', { class: `lv ${cls}` + (text ? '' : ' ghost') }, text || room);

  async function refreshPreviews() {
    for (const [sp, look] of Object.entries(next)) {
      const r = await Q.call('GET', `/api/preview?space=${encodeURIComponent(sp)}&look=${encodeURIComponent(look || '')}`);
      if (r.ok) preview[sp] = r; else { delete next[sp]; delete preview[sp]; }
    }
    Q.render();
  }

  function board(S) {
    const st = Q.spaceState(S.id), sid = S.id;
    const looks = Object.entries(Q.show.looks).filter(([, L]) => L.space === sid);
    const ovs = Object.entries(Q.show.overlays).filter(([, O]) => O.space === sid);
    const fxs = Object.entries(Q.show.fx).filter(([, X]) => X.space === sid);
    const nx = next[sid];
    const live = st.look || null;
    const send = c => Q.send({ ...c, space: c.space ?? sid });
    const take = () => {
      if (nx === undefined) return Q.toast('PICK A LOOK FIRST: TAP IT, THEN TAKE', true);
      const c = nx ? { op: 'fire', look: nx } : { op: 'release', space: sid };
      delete next[sid]; delete preview[sid];
      return send(c);
    };
    const parts = {
      bh:
      h('div', { class: 'bh' },
        h('b', {}, S.name.toUpperCase()),
        h('button', { class: 'airbtn' + (st.onAir ? ' on' : ''), title: 'Tally: programmer held off stage on air', onclick: () => send({ op: 'onair', on: !st.onAir }) }, st.onAir ? 'ON AIR' : 'OFF AIR'),
        h('span', { class: 'sp1' }),
        h('span', { class: 'tag' + (st.programmer ? (st.onStage ? ' prev' : '') : ' ghost'), title: st.onStage ? 'The programmer shows on stage (off air)' : 'Programmer held off stage while on air' }, st.programmer ? `PROG ${st.programmer}${st.onStage ? ' ON STAGE' : ''}` : 'PROG'),
        h('span', { class: 'tag hit man' + (st.manual ? '' : ' ghost'), title: 'MANUAL: live changes over the look; cleared on TAKE' }, st.manual ? `M ${st.manual}` : 'M')),
      live:
      h('div', { class: 'live' },
        h('div', { class: 'lr' }, h('span', { class: 'k live' }, 'PROGRAM'), h('b', {}, Q.name('look', live).toUpperCase()), strip(Q.levels[sid], S.fixtures.length)),
        h('div', { class: 'lr' }, h('span', { class: 'k next' }, 'NEXT'),
          h('b', {}, nx === undefined ? '—' : Q.name('look', nx || null).toUpperCase()),
          nx === undefined ? h('div', { class: 'strip empty' }) : strip(preview[sid], S.fixtures.length))),
      lk:
      h('div', { class: 'sec' }, h('span', { class: 'k' }, 'LOOKS', h('b', { class: 'n' }, String(looks.length))),
      h('div', { class: 'lk' },
        looks.map(([id, L]) => h('button', { class: (live === id ? 'cur ' : '') + (nx === id ? 'nx' : ''), title: `${L.name}: select for NEXT`, 'data-run': live === id ? `fade:${sid}` : null,
          onclick: () => { next[sid] = nx === id ? undefined : id; if (next[sid] === undefined) delete next[sid]; refreshPreviews(); Q.render(); },
          ondblclick: () => { next[sid] = id; take(); } }, L.name.toUpperCase())),
        h('button', { class: 'home' + (nx === '' ? ' nx' : ''), title: 'RELEASE to home', 'data-run': live === null ? `fade:${sid}` : null, onclick: () => { next[sid] = nx === '' ? undefined : ''; if (next[sid] === undefined) delete next[sid]; refreshPreviews(); Q.render(); } }, 'HOME'))),
      go:
      h('div', { class: 'go' },
        h('button', { class: 'take' + (nx !== undefined ? ' armed' : ''), 'data-run': `via:take:${sid} via:release:${sid}`, onclick: take }, 'TAKE'),
        h('button', { title: st.back !== undefined ? `BACK to ${Q.name('look', st.back)}` : 'Nothing to go back to', 'data-run': `via:back:${sid}`, disabled: st.back === undefined, onclick: () => send({ op: 'back' }) }, 'BACK'),
        h('button', { class: 'danger', 'data-run': `via:release:${sid}`, onclick: async () => { if (await Q.confirm(`${S.name}: RELEASE to home? Clears overlays, FX, MANUAL and programmer.`, 'RELEASE', true)) send({ op: 'release' }); } }, 'RELEASE')),
      ov:
      ovs.length ? h('div', { class: 'sub' }, h('span', { class: 'k' }, 'OVERLAYS', h('b', { class: 'n' }, String(st.overlays?.length || 0))),
        h('div', { class: 'pack' }, ovs.map(([id, O]) => {
          const on = st.overlays?.find(o => o.overlay === id);
          return h('button', { class: (on ? 'on ' : '') + (O.hit ? 'hit' : ''), title: O.hit ? 'Hit: runs in, holds, releases itself' : O.exclusive ? `Exclusive: ${O.exclusive}` : 'Overlay in / out', 'data-run': `ov:${sid}:${id}`,
            onclick: () => send({ op: 'overlay', overlay: id, on: O.hit ? true : !on }) },
            h('span', { class: 'nm' }, O.name.toUpperCase()), lv(on && pct(on.level), '100%'));
        }))) : null,
      fx:
      fxs.length ? h('div', { class: 'sub' }, h('span', { class: 'k' }, 'FX', h('b', { class: 'n' }, String(st.fx?.length || 0))),
        h('div', { class: 'pack' }, ...fxs.map(([id, X]) => {
          const on = st.fx?.find(o => o.fx === id);
          const hz = Number(on?.hz);
          const rate = Number.isFinite(hz) ? `${hz.toFixed(1)} HZ` : '0.0 HZ';
          return h('span', { class: 'fxb' },
            h('button', { class: on ? 'on' : '', title: `${X.type}${X.stopOnTake ? ', stops on TAKE' : ''}`, 'data-run': `fx:${sid}:${id}`, onclick: () => send({ op: 'fx', fx: id, on: !on }) },
              h('span', { class: 'nm' }, X.name.toUpperCase()), lv(on && `${pct(on.level)} · ${rate}`, '100% · 0.0 HZ', 'fxlv')),
            // The BPM key stays in the cell when the FX is off, so the row does not reflow.
            h('button', { class: 'mini' + (on ? '' : ' ghost'), disabled: !on, tabindex: on ? null : '-1', title: 'Rate in BPM (blank = show file rate)', onclick: async () => {
              const v = await Q.prompt(`${X.name}: rate in BPM (blank = show file rate)`, '');
              if (v === null) return;
              send({ op: 'fxrate', fx: id, rate: v === '' ? null : { bpm: Number(v) } });
            } }, 'BPM'));
        }), h('button', { class: 'mini', disabled: !st.fx?.length, onclick: () => send({ op: 'fx', fx: 'all', on: false }) }, 'STOP ALL FX'))) : null,
      gm:
      h('div', { class: 'gm' },
        h('span', { class: 'k' }, 'GM'),
        h('input', { type: 'range', min: 0, max: 100, value: st.gm ?? 100, oninput: e => gm(sid, +e.target.value), onchange: e => gm(sid, +e.target.value, true) }),
        h('b', { class: 'm' }, pct(st.gm ?? 100))),
      foot:
      h('div', { class: 'foot' },
        h('button', { class: 'mini', disabled: !st.manual, onclick: () => send({ op: 'clear', space: sid, layer: 'manual' }) }, 'CLEAR MANUAL'),
        S.hasSafe || st.safe ? h('button', { class: 'safebtn' + (st.safe ? ' on' : ''), title: 'SAFE: work lights over everything. Tap again to release.', onclick: () => send({ op: 'panic', on: !st.safe }) }, st.safe ? 'WORK LIGHTS ON' : 'WORK LIGHTS') : null,
        h('button', { class: 'danger' + (st.blackout ? ' solid' : ''), onclick: () => send({ op: 'blackout', on: !st.blackout }) }, 'BLACKOUT')),
    };
    const cls = 'board' + (st.onAir ? ' air' : '') + (st.safe ? ' safe' : '');
    if (!Q.full) return h('section', { class: cls, 'data-space': sid }, parts.bh, parts.live, parts.lk, parts.go, parts.ov, parts.fx, parts.gm, parts.foot);
    // FULL SCREEN (AC, Dec 6): looks, overlays and FX on the left; on the right what is up (LIVE, NEXT, a level map
    // that grows with the room), what is running, then TAKE / BACK / RELEASE and GM at a capped size.
    const lit = (Q.levels[sid]?.i || []).filter(v => v > 0).length;
    const stats = h('div', { class: 'fstats m' },
      h('span', {}, h('b', {}, String(lit)), ` / ${S.fixtures.length} LIT`),
      h('span', {}, h('b', {}, String(st.overlays?.length || 0)), ' OVERLAYS'),
      h('span', {}, h('b', {}, String(st.fx?.length || 0)), ' FX'));
    return h('section', { class: cls + ' fullb', 'data-space': sid }, parts.bh,
      h('div', { class: 'bbody' },
        h('div', { class: 'bleft' }, parts.lk, parts.ov, parts.fx),
        h('div', { class: 'bright' }, parts.live, stats, parts.go, parts.gm)),
      parts.foot);
  }
  // A fader drag sends at most every 80 ms, and the last value always.
  const gmT = {};
  function gm(space, level, last = false) {
    clearTimeout(gmT[space]?.t);
    const now = Date.now();
    if (last || !gmT[space] || now - gmT[space].at > 80) { gmT[space] = { at: now }; Q.send({ op: 'gm', space, level }, { quiet: !last }); }
    else gmT[space].t = setTimeout(() => gm(space, level, true), 90);
  }

  // FULL SCREEN (AC, Dec 6): a control-room monitor given over to playback. The boards fill the screen, one column
  // per space as far as the width allows (about 560 px a board). A wide board splits in two: looks, overlays and FX
  // on the left, LIVE / NEXT level maps, counts, TAKE and GM on the right. Sizes are capped, so a bigger screen gives
  // more room, not giant buttons. Every control stays (not a kiosk). The top bar and the command line go; EXIT or
  // Escape brings them back.
  const onResize = () => { if (Q.full) Q.render(); };
  Q.addPage('playback', {
    mount(root) {
      root.append(h('div', { class: 'pad playpage' }, h('div', { class: 'row tabs', id: 'pfilter' }), h('div', { class: 'boards', id: 'boards' })));
      clearInterval(timer); timer = setInterval(() => { if (Object.keys(next).length) refreshPreviews(); }, 500);
      addEventListener('resize', onResize);
    },
    leave() { clearInterval(timer); removeEventListener('resize', onResize); },
    render() {
      // One space: no ALL SPACES button, the board is that space.
      const single = Q.show.spaces.length === 1;
      if (single) filter = Q.show.spaces[0].id;
      const spaces = Q.show.spaces.filter(S => filter === 'all' || S.id === filter);
      if (!spaces.length) filter = 'all';
      Q.wantLevels(spaces.map(S => S.id));
      $('#pfilter').replaceChildren(...[
        h('span', { class: 'hd' }, 'PLAYBACK'),
        ...[...(single ? [] : [['all', 'ALL SPACES']]), ...Q.show.spaces.map(S => [S.id, S.name.toUpperCase()])].map(([id, l]) =>
          h('button', { class: filter === id ? 'sel' : '', onclick: () => { filter = id; Q.store.set('qlx.play.filter', id); if (id !== 'all') Q.setSpace(id); else Q.render(); } }, l)),
        h('span', { class: 'sp1' }),
        Q.full ? h('span', { class: 'fullstat m' },
          Q.connected ? null : h('span', { class: 'tag air' }, 'NO LINK'),
          new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) : null,
        Q.phone ? null : h('button', { class: 'fullbtn', title: Q.full ? 'Exit full screen (Escape)' : 'Full-screen playback', onclick: () => Q.setFull(!Q.full) },
          Q.full ? 'EXIT FULL SCREEN' : 'FULL SCREEN')].filter(Boolean));
      const box = $('#boards');
      // Full screen: as many columns as spaces, while each board keeps about 560 px; rows share the height.
      const n = spaces.length, cols = Math.max(1, Math.min(n, Math.floor((innerWidth - 24) / 560) || 1));
      box.style.gridTemplateColumns = Q.full ? `repeat(${cols}, minmax(0, 1fr))` : '';
      box.style.gridTemplateRows = Q.full ? `repeat(${Math.ceil(n / cols)}, minmax(0, 1fr))` : '';
      // Don't redraw under a finger on the GM fader.
      if (box.contains(document.activeElement) && document.activeElement.type === 'range') return;
      box.replaceChildren(...spaces.map(board));
    },
    onLevels() {
      for (const S of Q.show.spaces) {
        const el = document.querySelector(`.board[data-space="${CSS.escape(S.id)}"] .live .lr:first-child .strip`);
        if (el && Q.levels[S.id]) el.replaceWith(strip(Q.levels[S.id], S.fixtures.length));
      }
    },
  });
})();
