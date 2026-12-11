// QLX web UI: PLAYBACK, one board per space. Tapping a look makes it NEXT and the channel preview
// shows what would change; TAKE puts it up. No Live/Blind: the programmer is the
// only blind place, and the stage map shows it.
// Every button is one typed command; the bar shows the line it stands for (TAKE LOOK day, TAKE OVERLAY goal...).
(() => {
  const Q = window.QLX, { h, $ } = Q;
  const next = {};            // space -> previewed look id ('' = home)
  Q.queuedLook = space => next[space];
  const preview = {};         // space -> { look, frame } from /api/preview
  const previewPending = new Map(), blackoutRequests = new Set();
  let filter = Q.store.get('qlx.play.filter') || 'all';
  let timer = null;
  let blackoutPointer = null, redrawAfterPress = false, blackoutReleaseTimer = null;

  const pct = v => `${Math.round(v)}%`;
  // A level readout that keeps its width when off: the placeholder holds the space, hidden.
  const lv = (text, room, cls = '') => h('span', { class: `lv ${cls}` + (text ? '' : ' ghost') }, text || room);

  async function refreshPreviews() {
    await Promise.all(Object.entries(next).map(async ([space, look]) => {
      const seq = Q.show.seq;
      if (previewPending.get(space)?.look === look && previewPending.get(space)?.seq === seq) return;
      const request = { look, seq };
      previewPending.set(space, request);
      let frame = null;
      try {
        const result = await Q.call('GET', `/api/preview?space=${encodeURIComponent(space)}&look=${encodeURIComponent(look)}`);
        if (result.ok) frame = result;
      } catch {
        // Keep the selected shot armed and retry on the next preview poll.
      }
      if (previewPending.get(space) !== request) return;
      previewPending.delete(space);
      if (next[space] !== look || Q.show.seq !== seq) return;
      preview[space] = { look, frame, seq };
      if (Q.page === 'playback') updateChannelPreview(Q.show.spaces.find(item => item.id === space));
    }));
  }

  function paintChannelPreview(element, space) {
    const live = Q.levels[space.id], queued = next[space.id];
    const armed = queued !== undefined;
    const stored = preview[space.id];
    const result = stored?.look === queued && stored?.seq === Q.show.seq ? stored : null;
    const frame = armed ? result?.frame : live;
    const before = armed ? frame?.program : Q.priorLevels[space.id];
    const [caption, map] = element.children;
    const [, status, rising, falling] = caption.children;
    let changing = 0, lit = 0, up = 0, down = 0;
    for (const [index, fixture] of space.fixtures.entries()) {
      const level = frame?.i[index], previous = before?.i[index];
      const colour = frame?.c[index], previousColour = before?.c[index];
      const colourChanged = colour != null && previousColour != null && colour !== previousColour;
      const levelChanged = Q.intensityDirection(previous, level);
      const direction = Q.hasIntensity(fixture) ? levelChanged : '';
      const changed = !!(armed && frame && before && (levelChanged || colourChanged));
      if (changed) changing++;
      if (level > 0) lit++;
      if (direction === 'up') up++;
      if (direction === 'down') down++;
      const dot = map.children[index];
      const patch = Q.show.fixtures[fixture];
      const name = patch?.label || fixture;
      const location = patch?.universe && patch?.address ? ` · ${patch.universe}/${patch.address}` : '';
      const levelText = !Number.isFinite(level) ? 'no level' : direction || (armed && levelChanged) ? `${pct(previous)} → ${pct(level)}` : pct(level);
      const title = `${name}${location} · ${levelText}${direction ? ` · ${Q.intensityLabel(direction)}` : ''}${changed && colourChanged ? ' · COLOR CHANGE' : ''}`;
      if (dot.title !== title) dot.title = title;
      // Keep data-intensity-direction stable across equal level ticks so the CSS pulse does not restart.
      const marked = dot.dataset.intensityDirection || '';
      if (direction) {
        delete dot.dataset.intensityMisses;
        if (marked !== direction) dot.dataset.intensityDirection = direction;
      } else if (marked) {
        const fading = !!Q.spaceState(space.id).fade;
        const misses = Number(dot.dataset.intensityMisses || 0) + 1;
        if (fading || misses < 3) {
          if (!fading) dot.dataset.intensityMisses = String(misses);
        } else {
          delete dot.dataset.intensityDirection;
          delete dot.dataset.intensityMisses;
        }
      }
      dot.classList.toggle('changed', changed);
      dot.style.setProperty('--swatch', colour || 'var(--dim)');
      dot.style.setProperty('--level', String(.12 + .88 * (level ?? 0) / 100));
    }
    const summary = armed ? (frame && before ? `${changing} / ${space.fixtures.length} CHANGING` :
      result && !frame ? 'PREVIEW UNAVAILABLE' : 'WAITING FOR PREVIEW') :
      (live ? `${lit} / ${space.fixtures.length} LIT · PROGRAM` : 'WAITING FOR PROGRAM');
    if (status.textContent !== summary) status.textContent = summary;
    for (const [el, n, direction] of [[rising, up, 'up'], [falling, down, 'down']]) {
      el.hidden = !n;
      if (n) Q.paintIntensity(el, String(n), direction);
    }
  }

  function updateChannelPreview(space) {
    if (!space) return;
    const element = $(`.board[data-space="${CSS.escape(space.id)}"] .channel-preview`);
    if (element && element.lastChild.childElementCount === space.fixtures.length) paintChannelPreview(element, space);
  }

  function channelPreview(space) {
    const element = h('div', { class: 'channel-preview' },
      h('div', { class: 'channel-caption' }, h('span', { class: 'k' }, 'CHANNEL PREVIEW'),
        h('span', { class: 'dim', title: 'Compares the displayed level and color for each fixture' }),
        h('span', { hidden: true }), h('span', { hidden: true })),
      h('div', { class: 'channel-map', 'aria-hidden': 'true' }, space.fixtures.map(() => h('i'))));
    paintChannelPreview(element, space);
    return element;
  }

  async function setBlackout(space, on) {
    if (blackoutRequests.has(space.id)) return;
    blackoutRequests.add(space.id);
    try {
      const state = Q.spaceState(space.id);
      const workLights = state.safe ? ' Work lights stay on while WORK LIGHTS is active.' : '';
      if (on && !await Q.confirm(`Black out ${space.name}?${workLights}`, 'CONFIRM BLACKOUT', true)) return;
      Q.render();
      await Q.send({ op: 'blackout', space: space.id, on });
    } catch {
      Q.toast('BLACKOUT REQUEST FAILED · CHECK LINK', true);
    } finally {
      blackoutRequests.delete(space.id);
      Q.render();
    }
  }

  function board(S) {
    const st = Q.spaceState(S.id), sid = S.id;
    const looks = Object.entries(Q.show.looks).filter(([, L]) => L.space === sid);
    const ovs = Object.entries(Q.show.overlays).filter(([, O]) => O.space === sid);
    const fxs = Object.entries(Q.show.fx).filter(([, X]) => X.space === sid);
    const nx = next[sid];
    const live = st.look || null;
    const send = c => Q.send({ ...c, space: c.space ?? sid });
    const clearPreview = () => {
      delete next[sid]; delete preview[sid];
      previewPending.delete(sid);
    };
    const queue = look => {
      const alreadyQueued = next[sid] === look;
      clearPreview();
      if (!alreadyQueued) { next[sid] = look; refreshPreviews(); }
      Q.feedback(`NEXT · ${S.name} · ${alreadyQueued ? 'CLEARED' : Q.name('look', look || null)}`);
      Q.render();
    };
    const take = (look = next[sid]) => {
      if (look === undefined) {
        Q.feedback('NEXT · PICK A LOOK FIRST', true);
        return Q.toast('PICK A LOOK FIRST: TAP IT, THEN TAKE', true);
      }
      const c = look ? { op: 'fire', look } : { op: 'release', space: sid };
      clearPreview();
      Q.render();
      return send(c);
    };
    const shot = (id, name) => {
      const onProgram = live === (id || null), isQueued = nx === id;
      return h('button', {
        class: [!id && 'home', onProgram && 'cur', isQueued && 'nx'].filter(Boolean).join(' '),
        title: id ? `${name}: select for NEXT` : 'RELEASE to home',
        'aria-current': onProgram ? 'true' : null,
        'aria-pressed': String(isQueued),
        'data-run': onProgram ? `fade:${sid}` : null,
        onclick: () => queue(id),
        ...(id ? { ondblclick: () => take(id) } : {}),
      }, h('span', { class: 'shot-name' }, name.toUpperCase()),
      h('span', { class: 'shot-badges', 'aria-hidden': 'true' },
        onProgram ? h('span', { class: 'shot-badge program' }, 'PGM') : null,
        isQueued ? h('span', { class: 'shot-badge next' }, 'NEXT') : null));
    };
    const parts = {
      bh:
      h('div', { class: 'bh' },
        h('b', {}, S.name.toUpperCase()),
        h('button', { class: 'airbtn' + (st.onAir ? ' on' : ''), title: 'Tally: programmer held off stage on air', onclick: () => send({ op: 'onair', on: !st.onAir }) }, st.onAir ? 'ON AIR' : 'OFF AIR'),
        h('span', { class: 'sp1' }),
        h('span', { class: 'tag' + (st.programmer ? (st.onStage ? ' prev' : '') : ' ghost'), title: st.onStage ? 'The programmer shows on stage (off air)' : 'Programmer held off stage while on air' }, st.programmer ? `PROG ${st.programmer}${st.onStage ? ' ON STAGE' : ''}` : 'PROG'),
        h('span', { class: 'tag hit man' + (st.manual ? '' : ' ghost'), title: 'MANUAL: live changes over the look; cleared on TAKE' }, st.manual ? `M ${st.manual}` : 'M')),
      status:
      h('div', { class: 'shot-status', role: 'group', 'aria-label': 'Playback status' },
        h('span', { class: 'program' }, h('span', { class: 'status-key' }, 'PROGRAM'),
          h('b', { title: Q.name('look', live) }, Q.name('look', live).toUpperCase())),
        h('span', { class: nx === undefined ? '' : 'queued' }, h('span', { class: 'status-key' }, 'NEXT'),
          h('b', { title: nx === undefined ? '' : Q.name('look', nx || null) }, nx === undefined ? '—' : Q.name('look', nx || null).toUpperCase()))),
      lk:
      h('div', { class: 'lk' }, looks.map(([id, look]) => shot(id, look.name)), shot('', 'HOME')),
      go:
      h('div', { class: 'go' },
        h('button', { class: 'take' + (nx !== undefined ? ' armed' : ''), 'data-run': `via:take:${sid} via:release:${sid}`, onclick: () => take() }, 'TAKE'),
        h('button', { title: st.back !== undefined ? `BACK to ${Q.name('look', st.back)}` : 'Nothing to go back to', 'data-run': `via:back:${sid}`, disabled: st.back === undefined, onclick: () => send({ op: 'back' }) }, 'BACK'),
        h('button', { class: 'danger', 'data-run': `via:release:${sid}`, onclick: async () => { if (await Q.confirm(`${S.name}: RELEASE to home? Clears overlays, FX, MANUAL and programmer.`, 'RELEASE', true)) send({ op: 'release' }); } }, 'RELEASE')),
      ov:
      ovs.length ? h('div', { class: 'sub overlay-controls' },
        h('span', { class: 'k' }, 'OVERLAYS ', h('b', { class: 'n' }, String(st.overlays?.length || 0))),
        ovs.map(([id, O]) => {
          const on = st.overlays?.find(o => o.overlay === id);
          return h('button', { class: `run-layer${on ? ' on' : ''}${O.hit ? ' hit' : ''}`, title: O.hit ? 'Hit: runs in, holds, releases itself' : O.exclusive ? `Exclusive: ${O.exclusive}` : 'Overlay in / out', 'data-run': `ov:${sid}:${id}`,
            onclick: () => send({ op: 'overlay', overlay: id, on: O.hit ? true : !on }) },
            O.name.toUpperCase(), lv(on && pct(on.level), '100%'));
        })) : null,
      fx:
      fxs.length ? h('div', { class: 'sub fx-controls' },
        h('span', { class: 'k' }, 'FX ', h('b', { class: 'n' }, String(st.fx?.length || 0))),
        fxs.map(([id, X]) => {
          const on = st.fx?.find(o => o.fx === id);
          const hz = Number(on?.hz);
          const rate = Number.isFinite(hz) ? `${hz.toFixed(1)} HZ` : '0.0 HZ';
          return h('span', { class: 'fxb' },
            h('button', { class: on ? 'run-layer on' : 'run-layer', title: `${X.type}${X.stopOnTake ? ', stops on TAKE' : ''}`, 'data-run': `fx:${sid}:${id}`, onclick: () => send({ op: 'fx', fx: id, on: !on }) },
              h('span', { class: 'fx-name' }, X.name.toUpperCase()), lv(on && `${pct(on.level)} · ${rate}`, '100% · 0.0 HZ', 'fxlv')),
            // The BPM key stays in the cell when the FX is off, so the row does not reflow.
            h('button', { class: 'mini' + (on ? '' : ' ghost'), disabled: !on, tabindex: on ? null : '-1', title: 'Rate in BPM (blank = show file rate)', onclick: async () => {
              const v = await Q.prompt(`${X.name}: rate in BPM (blank = show file rate)`, '');
              if (v === null) return;
              send({ op: 'fxrate', fx: id, rate: v === '' ? null : { bpm: Number(v) } });
            } }, 'BPM'));
        }),
        h('button', { class: 'mini', disabled: !st.fx?.length, onclick: () => send({ op: 'fx', fx: 'all', on: false }) }, 'STOP ALL FX')) : null,
      gm:
      h('div', { class: 'gm' },
        h('span', { class: 'k' }, 'GM'),
        h('input', { type: 'range', min: 0, max: 100, value: st.gm ?? 100, oninput: e => gm(sid, +e.target.value), onchange: e => gm(sid, +e.target.value, true) }),
        h('b', { class: 'm' }, pct(st.gm ?? 100)),
        h('button', { class: 'mini blackout' + (st.blackout ? ' on danger' : ''), disabled: blackoutRequests.has(sid),
          title: st.blackout ? 'Clear blackout' : 'Confirm blackout for this space',
          onpointerdown: event => {
            if (event.button !== 0) return;
            clearTimeout(blackoutReleaseTimer);
            blackoutPointer = event.pointerId;
          },
          'aria-pressed': String(!!st.blackout), onclick: () => setBlackout(S, !st.blackout) },
          blackoutRequests.has(sid) ? 'BLACKOUT…' : st.blackout ? 'BLACKOUT ON' : 'BLACKOUT')),
      foot:
      h('div', { class: 'row' },
        h('button', { class: 'mini', disabled: !st.manual, onclick: () => send({ op: 'clear', layer: 'manual' }) }, 'CLEAR MANUAL'),
        S.hasSafe || st.safe ? h('button', { class: 'safebtn' + (st.safe ? ' on' : ''), title: 'SAFE: work lights over everything. Tap again to release.', onclick: () => send({ op: 'panic', on: !st.safe }) }, st.safe ? 'WORK LIGHTS ON' : 'WORK LIGHTS') : null),
    };
    const cls = 'board' + (st.onAir ? ' air' : '') + (st.safe ? ' safe' : '') + (st.blackout ? ' blackout' : '');
    return h('section', {
      class: cls,
      'data-space': sid,
      'data-blackout': st.blackout ? 'true' : null,
      'aria-label': st.blackout ? `${S.name} · BLACKOUT` : null,
    }, parts.bh, parts.status, parts.lk, parts.go, channelPreview(S),
      h('div', { class: 'play-secondary' }, parts.gm, parts.ov, parts.fx, parts.foot));
  }
  // A fader drag sends at most every 80 ms, and the last value always.
  const gmT = {};
  function gm(space, level, last = false) {
    const previous = gmT[space];
    clearTimeout(previous?.t);
    if (last && previous?.level === level) {
      delete gmT[space];
      // The input event already applied this exact value; reuse its canonical response.
      previous.result.then(r => { if (!gmT[space] && r.ok !== false) Q.showResult(r.echo, r); });
      return;
    }
    const now = Date.now();
    if (last || !previous || now - previous.at > 80) {
      const result = Q.send({ op: 'gm', space, level }, { quiet: !last });
      if (last) delete gmT[space];
      else gmT[space] = { at: now, level, result };
    } else previous.t = setTimeout(() => gm(space, level), 90);
  }

  // Full screen keeps the same hierarchy; a wider board gives the shot grid more room.
  const onResize = () => { if (Q.full) Q.render(); };
  const finishBlackoutPress = () => {
    clearTimeout(blackoutReleaseTimer);
    blackoutPointer = null;
    if (redrawAfterPress) { redrawAfterPress = false; Q.render(); }
  };
  const endBlackoutPress = event => {
    if (blackoutPointer === null || (event.type === 'blur' ? event.target !== window : event.pointerId !== blackoutPointer)) return;
    // Let pointerup produce its click before any queued render replaces the button.
    if (event.type === 'pointerup') blackoutReleaseTimer = setTimeout(finishBlackoutPress, 0);
    else finishBlackoutPress();
  };
  Q.addPage('playback', {
    mount(root) {
      root.append(h('div', { class: 'pad playpage' }, h('div', { class: 'row tabs', id: 'pfilter' }), h('div', { class: 'boards', id: 'boards' })));
      clearInterval(timer); timer = setInterval(() => { if (Object.keys(next).length) refreshPreviews(); }, 500);
      addEventListener('resize', onResize);
      for (const type of ['pointerup', 'pointercancel', 'blur']) addEventListener(type, endBlackoutPress, true);
    },
    leave() {
      clearInterval(timer);
      clearTimeout(blackoutReleaseTimer);
      removeEventListener('resize', onResize);
      for (const type of ['pointerup', 'pointercancel', 'blur']) removeEventListener(type, endBlackoutPress, true);
      blackoutPointer = null; redrawAfterPress = false;
    },
    render() {
      // One space: no ALL SPACES button, the board is that space.
      const single = Q.show.spaces.length === 1;
      if (single) filter = Q.show.spaces[0].id;
      if (!Q.show.spaces.some(space => space.id === filter)) filter = 'all';
      const spaces = Q.show.spaces.filter(S => filter === 'all' || S.id === filter);
      Q.wantLevels(spaces.map(S => S.id));
      $('#pfilter').replaceChildren(...[
        h('span', { class: 'hd' }, 'PLAYBACK'),
        ...[...(single ? [] : [['all', 'ALL SPACES']]), ...Q.show.spaces.map(S => [S.id, S.name.toUpperCase()])].map(([id, l]) =>
          h('button', { class: filter === id ? 'sel' : '', onclick: () => {
            const changed = filter !== id || (id !== 'all' && Q.space !== id);
            filter = id; Q.store.set('qlx.play.filter', id);
            if (id !== 'all') Q.setSpace(id, true, false); else Q.render();
            if (changed) Q.feedback(`PLAYBACK VIEW · ${l}`);
          } }, l)),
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
      box.style.gridTemplateRows = Q.full && n ? `repeat(${Math.ceil(n / cols)}, minmax(0, 1fr))` : '';
      // Replacing a button between pointerdown and click can swallow the press.
      if (blackoutPointer !== null) { redrawAfterPress = true; return; }
      // Don't redraw under a finger on the GM fader.
      if (box.contains(document.activeElement) && document.activeElement.type === 'range') return;
      box.replaceChildren(...spaces.map(board));
    },
    onLevels() {
      for (const space of Q.show.spaces) updateChannelPreview(space);
    },
  });
})();
