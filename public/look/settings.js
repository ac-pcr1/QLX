// QLX web UI: TOOLS > SETTINGS. USER settings belong to this browser (localStorage) and win on this tablet; APP
// settings are the server's defaults for every tablet (/api/settings), changed behind the Setup PIN. A USER row
// with nothing set here follows the APP value; USE APP puts it back.
(() => {
  const Q = window.QLX, { h, $ } = Q;
  const ROWS = [
    { key: 'cmdChips', label: 'COMMAND CHIPS', hint: 'Name suggestions above the command line', kind: 'bool', on: 'ON', off: 'OFF' },
    { key: 'cmdPanel', label: 'COMMAND DETAILS', hint: 'SEL, RECENT, DOES and NEXT beside the command line on a wide screen (‹ at the end of the bar)', kind: 'bool', on: 'MORE', off: 'SIMPLE' },
    { key: 'chipPrefix', label: 'CHIP PREFIX FADE', hint: 'How light the command words (TAKE LOOK) read beside the bold name', kind: 'pct', min: 15, max: 100 },
    { key: 'popupOpacity', label: 'POPUP OPACITY', hint: 'Dialogs, menus, command chips and messages', kind: 'pct', min: 50, max: 100 },
    { key: 'wheelFine', label: 'LEVEL WHEEL STEP', hint: 'Programmer level wheel: points per click', kind: 'bool', on: 'FINE 1', off: 'COARSE 5' },
  ];
  const rangeOf = row => {
    const d = Q.appSettingDefs?.[row.key];
    return { min: d?.min ?? row.min, max: d?.max ?? row.max };
  };
  const sayValue = (row, v) => (row.kind === 'bool' ? (v ? row.on : row.off) : `${v}%`);

  const userValue = key => ({ cmdChips: Q.cmdChipsOn(), cmdPanel: Q.cmdPanelOn(), chipPrefix: Q.cmdChipsPrefix(), popupOpacity: Q.popupOpacity(), wheelFine: Q.progFine() }[key]);
  const setUser = (key, v) => {
    if (key === 'cmdChips') Q.setCmdChipsOn(v);
    else if (key === 'cmdPanel') Q.setCmdPanelOn(v);
    else if (key === 'chipPrefix') Q.setCmdChipsPrefix(v);
    else if (key === 'popupOpacity') Q.setPopupOpacity(v);
    else if (key === 'wheelFine') { Q.store.set('qlx.prog.fine', v ? '1' : '0'); Q.feedback(`LEVEL WHEEL STEP · ${v ? 'FINE 1' : 'COARSE 5'}`); }
    draw();
  };
  const setApp = async (key, v) => {
    const r = await Q.call('POST', '/api/settings', { set: { [key]: v } });
    Q.actionResult('APP SETTINGS', r);
    if (!r.ok) { Q.toast(r.message || 'NOT SAVED', true); draw(true); return; }
    Q.appSettings = { ...Q.appSettings, ...r.settings };
    Q.applyCmdChipStyle();
    document.dispatchEvent(new Event('qlx-cmdchips'));
    draw(true);
  };

  // One control: ON/OFF segment, or a slider with its value. A slider previews popup opacity while it moves.
  function control(row, value, commit, disabled) {
    if (row.kind === 'bool') {
      return h('div', { class: 'seg' }, [[true, row.on], [false, row.off]].map(([v, l]) => h('button', {
        class: value === v ? 'sel' : '', 'aria-pressed': String(value === v), disabled,
        onclick: () => { if (value !== v) commit(v); },
      }, l)));
    }
    const { min, max } = rangeOf(row);
    const readout = h('b', { class: 'm setval' }, `${value}%`);
    const slider = h('input', { type: 'range', min, max, step: 1, value, disabled, 'aria-label': row.label });
    slider.addEventListener('input', () => {
      readout.textContent = `${slider.value}%`;
      if (row.key === 'popupOpacity') document.documentElement.style.setProperty('--pop', `${slider.value}%`);
    });
    slider.addEventListener('change', () => commit(Number(slider.value)));
    return h('div', { class: 'setrange' }, slider, readout);
  }

  function userPanel() {
    return h('div', { class: 'panel setpanel' },
      h('div', { class: 'hd' }, 'USER', h('span', { class: 'r dim m' }, 'THIS BROWSER')),
      h('p', { class: 'dim m' }, 'Wins on this tablet. Anything not set here follows APP.'),
      ...ROWS.map(row => {
        const own = Q.userPrefSet(row.key);
        return h('div', { class: 'setrow' },
          h('div', { class: 'setlab' }, h('b', {}, row.label), h('span', { class: 'dim' }, row.hint)),
          control(row, userValue(row.key), v => setUser(row.key, v), false),
          h('div', { class: 'setsrc' },
            own ? h('button', { class: 'mini', title: `Follow the APP value (${sayValue(row, Q.appSettings[row.key])})`, onclick: () => { Q.resetUserPref(row.key); Q.feedback(`${row.label} · FOLLOWS APP`); draw(true); } }, 'USE APP')
              : h('span', { class: 'tag dim', title: 'Follows the APP setting' }, 'APP')));
      }),
      operatorRow());
  }

  // This tablet only: no APP value, so it never follows one.
  function operatorRow() {
    const input = h('input', { type: 'text', class: 'm', maxlength: 40, autocomplete: 'off', placeholder: 'e.g. LX1 or a name', value: Q.operator(), 'aria-label': 'Operator name' });
    const save = () => { if (input.value.trim() !== Q.operator()) { Q.setOperator(input.value); draw(true); } };
    input.addEventListener('change', save);
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
    return h('div', { class: 'setrow' },
      h('div', { class: 'setlab' }, h('b', {}, 'OPERATOR NAME'), h('span', { class: 'dim' }, 'Who this tablet is in DIAGNOSTICS > TRIGGER LOG')),
      input,
      h('div', { class: 'setsrc' }, h('span', { class: 'tag dim', title: 'Set on this tablet only' }, 'TABLET')));
  }

  function appPanel() {
    const locked = !Q.setupOk;
    const pin = h('input', { type: 'password', class: 'm', inputmode: 'numeric', autocomplete: 'off', placeholder: 'SETUP PIN', 'aria-label': 'Setup PIN' });
    const go = async () => {
      const r = await Q.unlock(pin.value);
      if (!r.ok) { pin.value = ''; Q.toast(r.message || 'WRONG PIN', true); pin.focus(); }
    };
    pin.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    return h('div', { class: 'panel setpanel' },
      h('div', { class: 'hd' }, 'APP', h('span', { class: 'r dim m' }, 'EVERY TABLET')),
      h('p', { class: 'dim m' }, 'Saved on the QLX server. A tablet\'s own USER settings win over these.'),
      locked ? h('div', { class: 'row setlock' }, pin, h('button', { class: 'on', onclick: go }, 'UNLOCK SETUP')) : null,
      ...ROWS.map(row => {
        const value = Q.appSettings[row.key], def = Q.appSettingDefs?.[row.key]?.default;
        return h('div', { class: 'setrow' },
          h('div', { class: 'setlab' }, h('b', {}, row.label), h('span', { class: 'dim' }, row.hint)),
          control(row, value, v => setApp(row.key, v), locked),
          h('div', { class: 'setsrc' },
            !locked && def != null && value !== def
              ? h('button', { class: 'mini', title: `Back to ${sayValue(row, def)}`, onclick: () => setApp(row.key, null) }, 'DEFAULT')
              : h('span', { class: 'tag dim', title: 'The built-in value' }, 'DEFAULT')));
      }));
  }

  let rootEl = null, sig = '';
  // Draw only when something it shows changed, and never under a slider being dragged.
  function draw(force = false) {
    if (!rootEl) return;
    const next = JSON.stringify([Q.setupOk, Q.appSettings, Q.appSettingDefs, ROWS.map(r => [userValue(r.key), Q.userPrefSet(r.key)]), Q.operator()]);
    if (!force && next === sig) return;
    if (!force && rootEl.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    sig = next;
    rootEl.replaceChildren(h('div', { class: 'pad setpage' },
      h('div', { class: 'setgrid' }, userPanel(), appPanel())));
  }

  Q.addPage('settings', {
    mount(root) {
      rootEl = root; sig = '';
      draw(true);
      Q.loadAppSettings().then(() => draw());
    },
    leave() { rootEl = null; },
    render() { draw(); },
  });
})();
