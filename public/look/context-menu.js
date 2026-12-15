// Context menus (AC, Dec 13): right-click, the keyboard's menu key (or Shift+F10), or a long press on touch opens
// an object's menu. A shortcut only: every item must also be on a visible button or the command line, because
// operators also work over a KVM, where right-click and hover are not dependable.
// Off: <body data-context-menu="off"> or Q.contextMenuOff = true. The kiosk page (kiosk.html) does not load this
// file and keeps the browser menu disabled on its own.
//
// Use: h('button', { onclick, ...Q.contextMenu(() => [{ label, run, danger?, title? }, ...]) }, ...).
// The list is built when the menu opens; an empty list (or null) opens nothing and leaves the browser menu alone.
// Right-click in a text field keeps the browser's menu. A menu opened inside another (a row in a table that also has
// one) is the innermost: the first handler stops the event.
(() => {
  const Q = window.QLX;
  const LONG_PRESS_MS = 550, SLOP = 10;
  let swallowClick = false;
  const off = () => !!Q.contextMenuOff || document.body?.dataset.contextMenu === 'off';
  // Text fields keep the browser's own menu (cut, copy, paste) and their own long press.
  const typing = t => !!t?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
  // The click that ends a long press is not a tap. Any new press clears the flag, so a menu pick still lands.
  document.addEventListener('pointerdown', () => { swallowClick = false; }, true);
  document.addEventListener('click', e => {
    if (!swallowClick) return;
    swallowClick = false;
    e.stopPropagation(); e.preventDefault();
  }, true);
  // Where the pointer was: right-click and long press open the menu there, not at the far edge of a wide row (AC,
  // Dec 13: a right-click by BIND opened the menu at the row's right end). An event at 0,0 (some keyboard menu keys)
  // has no point: the menu opens by the element as before.
  const pointAt = e => (Number.isFinite(e?.clientX) && Number.isFinite(e?.clientY) && (e.clientX || e.clientY) ? { x: e.clientX, y: e.clientY } : null);
  const openMenu = (el, items, at = null) => {
    // Read the place first: building the list may redraw the page (a pick that selects) and detach el.
    const rect = el.getBoundingClientRect();
    const list = (typeof items === 'function' ? items() : items)?.filter(Boolean) || [];
    if (!list.length) return false;
    Q.menu({ getBoundingClientRect: () => rect, at }, list);
    const menu = [...document.querySelectorAll('.rowmenu')].pop();
    // Up/Down/Home/End move through the items; Escape (in Q.menu) closes.
    menu?.addEventListener('keydown', e => {
      const btns = [...menu.querySelectorAll('button')], i = btns.indexOf(document.activeElement);
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: btns.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      btns[(to + btns.length) % btns.length]?.focus();
    });
    return true;
  };
  Q.contextMenu = items => {
    let timer = null, x = 0, y = 0;
    const stop = () => { clearTimeout(timer); timer = null; };
    return {
      oncontextmenu: e => {
        if (off() || typing(e.target)) return;
        if (swallowClick) { e.preventDefault(); return; } // the long press already opened it
        if (openMenu(e.currentTarget, items, pointAt(e))) { e.preventDefault(); e.stopPropagation(); }
      },
      onpointerdown: e => {
        stop();
        e.qlxMenu = true; // this element's own menu wins over its row's
        if (off() || e.pointerType === 'mouse' || !e.isPrimary || typing(e.target)) return;
        x = e.clientX; y = e.clientY;
        const el = e.currentTarget;
        timer = setTimeout(() => { timer = null; if (openMenu(el, items, { x, y })) swallowClick = true; }, LONG_PRESS_MS);
      },
      onpointermove: e => { if (timer && Math.hypot(e.clientX - x, e.clientY - y) > SLOP) stop(); },
      onpointerup: stop, onpointercancel: stop, onpointerleave: stop,
    };
  };
  // Every row with a ⋯ button (Q.more) gets the same items on right-click / long press, with no code in the page:
  // the ⋯ button stays the visible way in. A row is a <tr>, a .rowtap or a [data-menu-row] element.
  const more = Q.more;
  Q.more = (label, items) => { const b = more(label, items); b.qlxMenu = items; return b; };
  const ROW = 'tr, .rowtap, [data-menu-row]';
  const rowMenu = t => {
    const row = t?.closest?.(ROW); if (!row) return null;
    const b = [...row.querySelectorAll('button.more')].find(x => x.qlxMenu && x.closest(ROW) === row && !x.disabled);
    return b ? { row, items: b.qlxMenu } : null;
  };
  document.addEventListener('contextmenu', e => {
    if (e.defaultPrevented || off() || typing(e.target)) return;
    if (swallowClick) { e.preventDefault(); return; }
    const m = rowMenu(e.target);
    if (m && openMenu(m.row, m.items, pointAt(e))) e.preventDefault();
  });
  let rowTimer = null, rx = 0, ry = 0;
  const rowStop = () => { clearTimeout(rowTimer); rowTimer = null; };
  document.addEventListener('pointerdown', e => {
    rowStop();
    if (e.qlxMenu || off() || e.pointerType === 'mouse' || !e.isPrimary || typing(e.target)) return;
    const m = rowMenu(e.target); if (!m) return;
    rx = e.clientX; ry = e.clientY;
    rowTimer = setTimeout(() => { rowTimer = null; if (openMenu(m.row, m.items, { x: rx, y: ry })) swallowClick = true; }, LONG_PRESS_MS);
  });
  document.addEventListener('pointermove', e => { if (rowTimer && Math.hypot(e.clientX - rx, e.clientY - ry) > SLOP) rowStop(); });
  for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, rowStop);
  Q.contextMenu.open = openMenu;
  Q.contextMenu.pointAt = pointAt;
  Q.contextMenu.LONG_PRESS_MS = LONG_PRESS_MS;
})();
