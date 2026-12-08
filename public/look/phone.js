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
      box.replaceChildren(
        h('div', { class: 'phst' + (st.onAir ? ' air' : '') + (st.safe ? ' safe' : '') },
          h('span', { class: 'k live' }, 'PROGRAM'), h('b', {}, Q.name('look', live).toUpperCase()),
          h('span', { class: 'k next' }, 'NEXT'), h('b', {}, nx === undefined ? '—' : Q.name('look', nx || null).toUpperCase()),
          h('div', { class: 'tags' },
            h('span', { class: 'tag air' + (st.onAir ? '' : ' ghost') }, 'ON AIR'),
            h('span', { class: 'tag warn' + (st.safe ? '' : ' ghost') }, 'WORK LIGHTS'),
            h('span', { class: 'tag air' + (Q.connected ? ' ghost' : '') }, 'NO LINK'))),
        h('div', { class: 'phlooks' },
          looks.map(([id, L]) => h('button', { class: (live === id ? 'cur ' : '') + (nx === id ? 'nx' : ''), 'data-run': live === id ? `fade:${sid}` : null, onclick: () => pick(id) }, L.name.toUpperCase())),
          h('button', { class: 'home' + (nx === '' ? ' nx' : ''), 'data-run': live === null ? `fade:${sid}` : null, onclick: () => pick('') }, 'HOME')),
        h('div', { class: 'phgo' },
          h('button', { class: 'take' + (nx !== undefined ? ' armed' : ''), 'data-run': `via:take:${sid} via:release:${sid}`, onclick: take }, 'TAKE'),
          h('button', { disabled: st.back === undefined, 'data-run': `via:back:${sid}`, onclick: () => send({ op: 'back' }) }, 'BACK'),
          h('button', { class: 'safe' + (st.safe ? ' on' : '') + (S.hasSafe || st.safe ? '' : ' ghost'), disabled: !(S.hasSafe || st.safe), title: 'SAFE: work lights over everything', onclick: () => send({ op: 'panic', on: !st.safe }) }, st.safe ? 'WORK LIGHTS ON' : 'WORK LIGHTS')),
      );
    },
  });
})();
