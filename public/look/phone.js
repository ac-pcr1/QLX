// QLX web UI: the phone view (AC, Dec 6: the panel should be "blocked or minimally usable on a phone screen").
// A phone gets only this: one space (picked at the top), what is LIVE and NEXT, its looks to pick NEXT from, and
// TAKE, BACK and SAFE. No modes, no programming, no command line, no setup. Everything else needs a tablet or a
// computer. Every button sends the same typed command as the PLAYBACK board's (TAKE LOOK day, BACK, SAFE).
(() => {
  const Q = window.QLX, { h } = Q;
  const next = {};   // space -> look id picked for NEXT ('' = home); per space, like PLAYBACK's
  // Same mid-click rebuild hazard as PLAYBACK: hold the phone board while a tap is in progress.
  let phonePointer = null, redrawAfterPress = false, phoneReleaseTimer = null;

  const beginPhonePress = event => {
    if (event.button !== 0) return;
    const box = document.getElementById('ph');
    if (!box?.contains(event.target)) return;
    if (!event.target.closest?.('button')) return;
    clearTimeout(phoneReleaseTimer);
    phonePointer = event.pointerId;
  };
  const finishPhonePress = () => {
    clearTimeout(phoneReleaseTimer);
    phonePointer = null;
    if (redrawAfterPress) { redrawAfterPress = false; Q.render(); }
  };
  const endPhonePress = event => {
    if (phonePointer === null || (event.type === 'blur' ? event.target !== window : event.pointerId !== phonePointer)) return;
    if (event.type === 'pointerup') phoneReleaseTimer = setTimeout(finishPhonePress, 0);
    else finishPhonePress();
  };

  Q.addPage('phone', {
    mount(root) {
      root.append(h('div', { class: 'ph', id: 'ph' }));
      addEventListener('pointerdown', beginPhonePress, true);
      for (const type of ['pointerup', 'pointercancel', 'blur']) addEventListener(type, endPhonePress, true);
    },
    leave() {
      clearTimeout(phoneReleaseTimer);
      removeEventListener('pointerdown', beginPhonePress, true);
      for (const type of ['pointerup', 'pointercancel', 'blur']) removeEventListener(type, endPhonePress, true);
      phonePointer = null; redrawAfterPress = false;
    },
    render() {
      const box = document.getElementById('ph'); if (!box) return;
      const S = Q.spaceOf(); if (!S) { box.replaceChildren(h('div', { class: 'dim m' }, 'NO SPACES')); return; }
      const sid = S.id, st = Q.spaceState(sid), live = st.look || null, nx = next[sid];
      const sel = document.getElementById('phspace'); if (sel && sel.value !== sid) sel.value = sid;
      const send = c => Q.send({ space: sid, ...c });
      const pick = id => {
        if (nx === id) delete next[sid]; else next[sid] = id;
        Q.feedback(`NEXT · ${nx === id ? 'CLEARED' : Q.name('look', id || null)}`);
        Q.render();
      };
      const take = () => {
        if (nx === undefined) {
          Q.feedback('NEXT · PICK A LOOK FIRST', true);
          return Q.toast('PICK A LOOK FIRST, THEN TAKE', true);
        }
        delete next[sid];
        return send(nx ? { op: 'fire', look: nx } : { op: 'release' });
      };
      const looks = Object.entries(Q.show.looks).filter(([, L]) => L.space === sid);
      const structure = `${sid}|${Q.show.seq}|${looks.map(([id]) => id).join(',')}|${S.hasSafe ? 1 : 0}`;
      if (box.dataset.structure === structure && box.querySelector('.phlooks')) {
        const stEl = box.querySelector('.phst');
        if (stEl) {
          stEl.classList.toggle('air', !!st.onAir);
          stEl.classList.toggle('safe', !!st.safe);
          const labels = stEl.querySelectorAll('b');
          if (labels[0]) labels[0].textContent = Q.name('look', live).toUpperCase();
          if (labels[1]) labels[1].textContent = nx === undefined ? '—' : Q.name('look', nx || null).toUpperCase();
          const tags = stEl.querySelectorAll('.tags .tag');
          if (tags[0]) tags[0].classList.toggle('ghost', !st.onAir);
          if (tags[1]) tags[1].classList.toggle('ghost', !st.safe);
          if (tags[2]) tags[2].classList.toggle('ghost', !!Q.connected);
        }
        for (const btn of box.querySelectorAll('.phlooks button[data-shot]')) {
          const id = btn.dataset.shot;
          const onProgram = live === (id || null), isQueued = nx === id;
          btn.className = `${id === '' ? 'home ' : ''}${onProgram ? 'cur ' : ''}${isQueued ? 'nx' : ''}`.trim();
          if (onProgram) btn.dataset.run = `fade:${sid}`; else delete btn.dataset.run;
        }
        const takeBtn = box.querySelector('.phgo .take');
        if (takeBtn) takeBtn.classList.toggle('armed', nx !== undefined);
        const backBtn = box.querySelector('.phgo [data-run^="via:back:"]');
        if (backBtn) backBtn.disabled = st.back === undefined;
        const safeBtn = box.querySelector('.phgo .safe');
        if (safeBtn) {
          safeBtn.className = 'safe' + (st.safe ? ' on' : '') + (S.hasSafe || st.safe ? '' : ' ghost');
          safeBtn.disabled = !(S.hasSafe || st.safe);
          safeBtn.textContent = st.safe ? 'WORK LIGHTS OFF' : 'WORK LIGHTS';
        }
        return;
      }
      if (phonePointer !== null) { redrawAfterPress = true; return; }
      box.dataset.structure = structure;
      box.replaceChildren(
        h('div', { class: 'phst' + (st.onAir ? ' air' : '') + (st.safe ? ' safe' : '') },
          h('span', { class: 'k live' }, 'PROGRAM'), h('b', {}, Q.name('look', live).toUpperCase()),
          h('span', { class: 'k next' }, 'NEXT'), h('b', {}, nx === undefined ? '—' : Q.name('look', nx || null).toUpperCase()),
          h('div', { class: 'tags' },
            h('span', { class: 'tag air' + (st.onAir ? '' : ' ghost') }, 'ON AIR'),
            h('span', { class: 'tag warn' + (st.safe ? '' : ' ghost') }, 'WORK LIGHTS'),
            h('span', { class: 'tag air' + (Q.connected ? ' ghost' : '') }, 'NO LINK'))),
        h('div', { class: 'phlooks' },
          looks.map(([id, L]) => h('button', { class: (live === id ? 'cur ' : '') + (nx === id ? 'nx' : ''), 'data-shot': id, 'data-run': live === id ? `fade:${sid}` : null, onclick: () => pick(id) }, L.name.toUpperCase())),
          h('button', { class: 'home' + (nx === '' ? ' nx' : ''), 'data-shot': '', 'data-run': live === null ? `fade:${sid}` : null, onclick: () => pick('') }, 'HOME')),
        h('div', { class: 'phgo' },
          h('button', { class: 'take' + (nx !== undefined ? ' armed' : ''), 'data-run': `via:take:${sid} via:release:${sid}`, onclick: take }, 'TAKE'),
          h('button', { disabled: st.back === undefined, 'data-run': `via:back:${sid}`, onclick: () => send({ op: 'back' }) }, 'BACK'),
          h('button', { class: 'safe' + (st.safe ? ' on' : '') + (S.hasSafe || st.safe ? '' : ' ghost'), disabled: !(S.hasSafe || st.safe), title: 'SAFE: work lights over everything',
            onclick: () => send({ op: 'panic', on: !Q.spaceState(sid).safe }) }, st.safe ? 'WORK LIGHTS OFF' : 'WORK LIGHTS')),
      );
    },
  });
})();
