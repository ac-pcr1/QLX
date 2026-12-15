// QLX UI size (SETUP > USER > PREFERENCES > SIZE). One --ui-scale on <html> scales the chrome, the PLAYBACK
// boards and the small action buttons on every page. Kept per browser in localStorage qlx.ui.density.
// Shown as a plain scale: SMALL ×1, NORMAL ×1.5, LARGE ×2 (CONTROL ROOM). Ids stay compact / standard /
// control-room so stored picks keep working. Default: NORMAL in the desktop shell, SMALL in a browser.
// Loaded before app.js; node tests read it too.
(root => {
  const KEY = 'qlx.ui.density';
  const PRESETS = {
    // label: the button. name: feedback, ABOUT and hints (says which one is CONTROL ROOM).
    compact: { label: 'SMALL', name: 'SMALL', scale: 1 },
    standard: { label: 'NORMAL', name: 'NORMAL', scale: 1.5 },
    'control-room': { label: 'LARGE', name: 'LARGE · CONTROL ROOM', scale: 2 },
  };
  const ORDER = Object.keys(PRESETS);
  const valid = id => Object.prototype.hasOwnProperty.call(PRESETS, id);
  const fallback = desktopShell => (desktopShell ? 'standard' : 'compact');
  // Stored value if valid, else the default for this shell.
  const resolve = (stored, desktopShell) => (valid(stored) ? stored : fallback(desktopShell));
  const scaleOf = id => PRESETS[valid(id) ? id : 'compact'].scale;
  // <html data-density="…" style="--ui-scale:…">
  const apply = (el, id) => {
    const d = valid(id) ? id : 'compact';
    el.dataset.density = d;
    el.style.setProperty('--ui-scale', String(PRESETS[d].scale));
    return d;
  };
  // Next preset up (dir 1) or down (dir -1), held at the ends.
  const step = (id, dir) => ORDER[Math.max(0, Math.min(ORDER.length - 1, ORDER.indexOf(valid(id) ? id : 'compact') + Math.sign(dir)))];
  // PLAYBACK minimum viewport (CSS px). Below it RUN > PLAYBACK shows a non-blocking banner and the page scrolls.
  const PLAY_MIN = Object.freeze({ w: 1024, h: 600 });
  const undersize = (w, h) => w < PLAY_MIN.w || h < PLAY_MIN.h;
  // Banner text, or '' when the window is big enough.
  const undersizeText = (w, h, { full = false, density = 'compact' } = {}) => {
    if (!undersize(w, h)) return '';
    const fixes = ['WIDEN', ...(full ? [] : ['FULL SCREEN']), ...(density !== 'compact' ? ['SMALLER SIZE'] : [])];
    return `WINDOW ${Math.round(w)}×${Math.round(h)} · PLAYBACK MIN ${PLAY_MIN.w}×${PLAY_MIN.h} · ${fixes.join(' / ')}`;
  };
  root.QLXDensity = Object.freeze({ KEY, PRESETS, ORDER, valid, fallback, resolve, scaleOf, apply, step, PLAY_MIN, undersize, undersizeText });
})(typeof window !== 'undefined' ? window : globalThis);
