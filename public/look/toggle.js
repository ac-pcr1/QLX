/* Slide toggles: marks every on/off checkbox (anything not class "pick") role=switch, now and as the page redraws.
   The look is pure CSS (look.css); the input stays a real checkbox, so Space, labels and change handlers are unchanged. */
(() => {
  const mark = root => {
    const list = root.nodeType === 1 && root.matches('input[type=checkbox]') ? [root] : [];
    if (root.querySelectorAll) list.push(...root.querySelectorAll('input[type=checkbox]'));
    for (const el of list) if (!el.classList.contains('pick') && el.getAttribute('role') !== 'switch') el.setAttribute('role', 'switch');
  };
  const start = () => {
    mark(document);
    new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) mark(n); })
      .observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
