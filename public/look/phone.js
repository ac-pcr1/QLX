// QLX web UI: the phone view (AC, Dec 6: the panel should be "blocked or minimally usable on a phone screen").
// A phone gets only this: one space (picked at the top), what is LIVE and NEXT, its looks to pick NEXT from, and
// TAKE, BACK and SAFE. No modes, no programming, no command line, no setup. Everything else needs a tablet or a
// computer. Every button sends the same typed command as the PLAYBACK board's (TAKE LOOK day, BACK, SAFE).
(() => {
  const Q = window.QLX, { h } = Q;
  const next = {};   // space -> look id picked for NEXT ('' = home); per space, like PLAYBACK's

  Q.addPage('phone', {
    mount(root) { root.append(h('div', { class: 'ph', id: 'ph' })); },
    render() {
      const box = document.getElementById('ph'); if (!box) return;
      const S = Q.spaceOf(); if (!S) { box.replaceChildren(h('div', { class: 'dim m' }, 'NO SPACES')); return; }
      const sid = S.id, st = Q.spaceState(sid), live = st.look || null, nx = next[sid];
      const sel = document.getElementById('phspace'); if (sel && sel.value !== sid) sel.value = sid;
      const send = c => Q.send({ space: sid, ...c });
      const pick = id => { if (nx === id) delete next[sid]; else next[sid] = id; Q.render(); };
      const take = () => {
        if (nx === undefined) return Q.toast('PICK A LOOK FIRST, THEN TAKE', true);
        delete next[sid];
        return send(nx ? { op: 'fire', look: nx } : { op: 'release' });
      };
      const looks = Object.entries(Q.show.looks).filter(([, L]) => L.space === sid);
      box.replaceChildren(
        h('div', { class: 'phst' + (st.onAir ? ' air' : '') + (st.safe ? ' safe' : '') },
          h('span', { class: 'k live' }, 'LIVE'), h('b', {}, Q.name('look', live).toUpperCase()),
          h('span', { class: 'k next' }, 'NEXT'), h('b', {}, nx === undefined ? '—' : Q.name('look', nx || null).toUpperCase()),
          h('div', { class: 'tags' },
            st.onAir ? h('span', { class: 'tag air' }, 'ON AIR') : null,
            st.safe ? h('span', { class: 'tag warn' }, 'WORK LIGHTS ON') : null,
            Q.connected ? null : h('span', { class: 'tag air' }, 'NO LINK'))),
        h('div', { class: 'phlooks' },
          looks.map(([id, L]) => h('button', { class: (live === id ? 'cur ' : '') + (nx === id ? 'nx' : ''), 'data-run': live === id ? `fade:${sid}` : null, onclick: () => pick(id) }, L.name.toUpperCase())),
          h('button', { class: 'home' + (nx === '' ? ' nx' : ''), 'data-run': live === null ? `fade:${sid}` : null, onclick: () => pick('') }, 'HOME')),
        h('div', { class: 'phgo' },
          h('button', { class: 'take' + (nx !== undefined ? ' armed' : ''), 'data-run': `via:take:${sid} via:release:${sid}`, onclick: take }, 'TAKE'),
          h('button', { disabled: st.back === undefined, 'data-run': `via:back:${sid}`, onclick: () => send({ op: 'back' }) }, 'BACK'),
          S.hasSafe || st.safe ? h('button', { class: 'safe' + (st.safe ? ' on' : ''), title: 'SAFE: work lights over everything', onclick: () => send({ op: 'panic', on: !st.safe }) }, st.safe ? 'WORK LIGHTS ON' : 'WORK LIGHTS') : null),
        h('div', { class: 'phnote' }, 'PHONE VIEW: PLAYBACK ONLY.'));
    },
  });
})();
