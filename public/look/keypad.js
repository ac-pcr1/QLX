// QLX web UI: the command keypad, for tablets (AC, Dec 13: "Tablet needs full functionality").
// KEYPAD in the command bar opens a console-style key block above the bar. Each key types its word or digit into the
// command line, so every action is still the typed command (the same line, parser and check). While it is open the
// command line asks the browser for no on-screen keyboard (inputmode=none). The key block is on any screen; the
// button is there for a mouse too. No keys on a phone (no command bar there).
(() => {
  const Q = window.QLX, { h } = Q;
  const KEY = 'qlx.keypad';
  let open = localStorage.getItem(KEY) === '1';

  const COMMON = [
    ['CH', 'GROUP', 'THRU', 'AT', 'FULL', 'OUT'],
    ['7', '8', '9', '+', '-', 'TIME'],
    ['4', '5', '6', 'CP', 'IP', 'PR'],
    ['1', '2', '3', 'LOOK', 'OVERLAY', 'FX'],
    ['0', '.', '/', '⌫', 'CLEAR', 'ENTER'],
  ];
  const BY_MODE = {
    run: ['TAKE', 'BACK', 'RELEASE', 'SAFE', 'GM', 'BLACKOUT'],
    edit: ['RECORD', 'UPDATE', 'LABEL', 'DELETE', 'COPY', 'UNDO'],
  };
  const GLUE = /^[0-9.]$/;

  // Type one key into the line: digits and '.' join the number before them (and AT +n / AT -n), '/' joins u/a,
  // words get spaces. ⌫ takes off the last word or character.
  const type = (value, k) => {
    const v = value.replace(/\s+$/, '');
    if (k === '⌫') return (/[A-Z]+$/i.test(v) ? v.replace(/[A-Z]+$/i, '') : v.slice(0, -1)).replace(/\s+$/, '');
    if (GLUE.test(k)) return /[0-9./]$/.test(v) || /\bAT [+-]$/i.test(v) ? v + k : (v ? `${v} ${k}` : k);
    if (k === '/') return /[0-9]$/.test(v) ? `${v}/` : (v ? `${v} /` : '/');
    return v ? `${v} ${k}` : k;
  };

  const press = k => {
    const inp = document.getElementById('cmdline'); if (!inp) return;
    if (k === 'ENTER') {
      inp.focus({ preventScroll: true });
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      return;
    }
    if (k === 'CLEAR') {
      if (!inp.value) { Q.clearSelection?.(); return; }
      inp.value = '';
    } else inp.value = type(inp.value, k);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    Q.cmdEngaged = true;
  };

  const keyClass = k => (k === 'ENTER' ? 'on' : /^[0-9.]$/.test(k) ? 'num' : k === '⌫' || k === 'CLEAR' ? 'cmdsub' : '');
  const panel = () => {
    const rows = [...COMMON, BY_MODE[Q.mode] || BY_MODE.edit];
    return h('div', { id: 'keypad', class: 'keypad', role: 'group', 'aria-label': 'Command keypad', 'data-mode': Q.mode },
      rows.flat().map(k => h('button', { type: 'button', class: keyClass(k), 'data-key': k,
        // keep focus (and the on-screen keyboard) where it is: a tap on a key must not move it to the button
        onpointerdown: e => e.preventDefault(),
        onclick: () => press(k) }, k)));
  };

  const sync = () => {
    const cmd = document.getElementById('cmd');
    const inp = document.getElementById('cmdline');
    let btn = document.getElementById('cmdkeys');
    if (cmd && !btn) {
      btn = h('button', { id: 'cmdkeys', type: 'button', class: 'cmdsub', 'aria-controls': 'keypad', title: 'Command keypad', onclick: () => {
        open = !open; localStorage.setItem(KEY, open ? '1' : '0'); sync();
        Q.feedback?.(`KEYPAD · ${open ? 'ON' : 'OFF'}`);
      } }, 'KEYPAD');
      const help = document.getElementById('cmdhelp');
      if (help) help.before(btn); else cmd.querySelector('.cmdrow')?.append(btn);
    }
    const on = open && !!cmd && !Q.phone;
    if (btn) { btn.setAttribute('aria-pressed', String(on)); btn.classList.toggle('sel', on); }
    if (inp) { if (on) inp.setAttribute('inputmode', 'none'); else inp.removeAttribute('inputmode'); }
    document.body.classList.toggle('keypad-on', on);
    let pad = document.getElementById('keypad');
    if (!on) { pad?.remove(); return; }
    if (!pad || pad.dataset.mode !== Q.mode) { pad?.remove(); document.body.append(pad = panel()); }
  };

  // app.js rebuilds the whole body when the mode or the screen size changes: add the button again each time.
  new MutationObserver(sync).observe(document.body, { childList: true });
  Q.keypad = { toggle: () => document.getElementById('cmdkeys')?.click(), type };
})();
