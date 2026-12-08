// QLX web UI: live check of the command line and the help panel (F1).
//
// The check runs the same parser as the server (src/look/cli/parse.js, served as an ES module) on a copy of the show
// compiled with the same compiler, so the bar knows a line is wrong before it is sent (AC, Dec 6):
//   - a wrong line (GROUP KEYS AT 120 -> BAD LEVEL 120) turns the bar red, marks the bad word and Enter won't send it;
//   - an unfinished line (TAKE LOOK, COPY LOOK DAY, or a name still being typed) stays neutral and Enter won't send
//     it; what it still needs shows only when Enter is pressed (AC, Dec 6: no running suggestions while typing);
//   - the empty line shows one faint example for the page (app.js), and F1 opens help.
// The server parses again on Enter, so a stale copy of the show can never run a wrong command, only miss a warning.
//
// Help comes from src/look/cli/help.js, the same text as the terminal's HELP <topic> and the printed cheat sheet (/help).
import { migrateShow, compileShow } from '/qlx-src/show.js';
import { parse } from '/qlx-src/cli/parse.js';
import { TOPICS, KEYS, SHORT, findTopic } from '/qlx-src/cli/help.js';

const Q = window.QLX;
const { h, $ } = Q;
let compiled = null, compiledSeq = null, loading = null;

async function showFor() {
  const seq = Q.show?.seq;
  if (compiled && compiledSeq === seq) return compiled;
  if (!loading) loading = (async () => {
    try {
      const doc = await Q.call('GET', '/api/show');
      const { show } = compileShow(migrateShow(doc).doc);
      compiled = show; compiledSeq = seq;
    } catch { compiled = null; }
    finally { loading = null; }
    return compiled;
  })();
  return loading;
}

// Check one line as the server would parse it on this tab's command line. Returns
// { state: 'empty' | 'ok' | 'incomplete' | 'error', message, echo, at }.
Q.check = line => {
  if (!String(line).trim()) return { state: 'empty' };
  if (!compiled || compiledSeq !== Q.show?.seq) { showFor(); if (!compiled) return { state: 'unknown' }; }
  const ctx = { space: Q.bar?.space || Q.space, mode: Q.mode === 'run' ? 'run' : 'edit', selection: Q.bar?.targets || [], open: Q.bar?.open || null };
  let p;
  try { p = parse(line, ctx, compiled); } catch { return { state: 'unknown' }; }
  if (p.ok) return { state: 'ok', echo: p.echo, help: p.help };
  return { state: p.incomplete ? 'incomplete' : 'error', message: p.message, at: p.at };
};
showFor();

// ---------- the bar ----------
function wire() {
  const inp = $('#cmdline');
  if (!inp || inp.dataset.checked) return;
  inp.dataset.checked = '1';
  const wrap = inp.parentElement;
  const mark = h('div', { id: 'cmdmark', 'aria-hidden': 'true' });
  const hint = h('span', { id: 'cmdhint', class: 'm' });
  // The live check sits in the bar's info row (full width) when it has one, so it never squeezes the line.
  inp.before(mark);
  const slot = $('#cmdhintslot'); if (slot) slot.replaceWith(hint); else wrap.after(hint);
  let held = false; // a blocked Enter: keep its message up until the line changes
  const paint = () => {
    const line = inp.value;
    const r = Q.check(line);
    inp.dataset.state = r.state;
    (inp.closest('#cmd') || wrap.parentElement).dataset.state = r.state;
    mark.replaceChildren();
    if (r.at && r.state === 'error') {
      mark.append(h('span', { class: 'pre' }, line.slice(0, r.at[0])), h('span', { class: 'bad' }, line.slice(r.at[0], r.at[1])));
    }
    hint.className = 'm ' + r.state;
    hint.textContent = r.state === 'error' ? r.message : '';
    hint.title = r.state === 'error' ? r.message : '';
    const echo = $('#cmdecho');
    if (echo && document.activeElement === inp) {
      if (r.state === 'error') { echo.textContent = r.message || ''; echo.className = 'bad'; }
      else if (r.state === 'ok') {
        const n = Q.selCount?.() || 0;
        const bits = [r.echo, n ? `${n} CH` : '', Q.destWord?.()].filter(Boolean);
        echo.textContent = bits.length ? `→ ${bits.join(' · ')}` : '';
        echo.className = '';
      } else if (!line.trim()) { echo.textContent = Q.lastEcho || ''; echo.className = Q.lastEchoBad ? 'bad' : ''; }
      else { echo.textContent = ''; echo.className = ''; }
    }
    mark.scrollLeft = inp.scrollLeft;
    fillAc();
  };
  const ac = $('#cmdac');
  const suggestions = line => {
    const q = String(line || '').trim().toUpperCase();
    const page = Q.hints?.(line) || [];
    const syn = [];
    if (q) for (const t of TOPICS) for (const s of t.syntax) {
      const one = String(s).split('\n')[0].trim();
      if (one.toUpperCase().startsWith(q)) syn.push(one);
    }
    const seen = new Set(), out = [];
    for (const s of [...page, ...syn]) {
      const k = s.toUpperCase();
      if (seen.has(k) || (q && k === q)) continue;
      seen.add(k); out.push(s);
      if (out.length >= 6) break;
    }
    return out;
  };
  const fillAc = () => {
    if (!ac) return;
    const items = document.activeElement === inp ? suggestions(inp.value) : [];
    ac.hidden = !items.length;
    ac.replaceChildren(...items.map(s => h('button', { type: 'button', onmousedown: e => {
      e.preventDefault(); inp.value = s; inp.dispatchEvent(new Event('input')); inp.focus();
    } }, s)));
  };
  inp.addEventListener('focus', fillAc);
  inp.addEventListener('blur', () => { if (ac) ac.hidden = true; });
  inp.addEventListener('input', paint);
  inp.addEventListener('scroll', () => { mark.scrollLeft = inp.scrollLeft; });
  // Runs before app.js's Enter handler (capture): a wrong or unfinished line doesn't send.
  inp.addEventListener('keydown', e => {
    if (e.key === 'F1' || (e.key === '?' && !inp.value.trim())) { e.preventDefault(); e.stopImmediatePropagation(); openHelp(); return; }
    if (e.key !== 'Enter') return;
    const r = Q.check(inp.value);
    if (r.state === 'error' || r.state === 'incomplete') {
      e.preventDefault(); e.stopImmediatePropagation();
      inp.classList.remove('shake'); void inp.offsetWidth; inp.classList.add('shake');
      held = true;
      if (r.state === 'incomplete') {
        hint.className = 'm incomplete'; hint.textContent = `… ${r.message}`; hint.title = r.message;
        const echo = $('#cmdecho'); if (echo) { echo.textContent = r.message || ''; echo.className = ''; }
      }
      return;
    }
    if (r.state === 'ok' && r.help != null) { e.preventDefault(); e.stopImmediatePropagation(); openHelp(inp.value.replace(/^\s*(HELP|\?)\s*/i, '')); inp.value = ''; paint(); }
  }, true);
  // After app.js clears or recalls the line.
  inp.addEventListener('keyup', e => { if (e.key === 'Enter' && held) { held = false; return; } if (['Enter', 'ArrowUp', 'ArrowDown', 'Escape'].includes(e.key)) paint(); });
  paint();
}
new MutationObserver(wire).observe(document.body, { childList: true });
wire();

// Typing from anywhere on a page goes to the command line (v2 panel rule).
document.addEventListener('keydown', e => {
  if (e.key === 'F1') { e.preventDefault(); openHelp(); return; }
  if (e.defaultPrevented) return;
  const t = e.target;
  const inField = t && t.closest?.('input, textarea, select, [contenteditable], dialog');
  // Ctrl+Z undo, Ctrl+Y / Ctrl+Shift+Z redo (show edits only). Fields keep their own undo.
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !inField) {
    const k = e.key.toLowerCase();
    if (k === 'z' || k === 'y') { e.preventDefault(); Q.send({ op: k === 'y' || e.shiftKey ? 'redo' : 'undo' }); }
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey || inField) return;
  if (e.key === 'Delete') { const pg = Q.pages[Q.page]; if (pg?.del) { e.preventDefault(); pg.del(); } return; }
  if (e.key === 'Escape') { closeHelp(); return; }
  if (e.key.length !== 1 || e.key === ' ') return;
  const inp = $('#cmdline');
  if (!inp) return;
  if (e.key === '?' && !inp.value) { e.preventDefault(); openHelp(); return; }
  inp.focus();
});

// ---------- help panel ----------
let panel = null;
function closeHelp() { panel?.close(); }
function openHelp(word = '') {
  if (!panel) {
    panel = h('dialog', { id: 'help' });
    panel.addEventListener('click', e => { if (e.target === panel) panel.close(); });
    document.body.append(panel);
  }
  const find = h('input', { class: 'm', placeholder: 'TOPIC OR WORD: TAKE, FX, AT, SAFE…', value: word, autocomplete: 'off', spellcheck: 'false' });
  const body = h('div', { class: 'helpbody' });
  const topic = t => h('section', { 'data-t': t.id },
    h('h3', {}, t.title.toUpperCase()),
    h('pre', { class: 'm' }, t.syntax.join('\n')),
    h('table', { class: 't' }, t.examples.map(([l, d]) => h('tr', {},
      h('td', {}, h('button', { class: 'ex m', title: 'Copy to command line', onclick: () => { const i = $('#cmdline'); panel.close(); if (i) { i.value = l; i.dispatchEvent(new Event('input')); i.focus(); } } }, l)),
      h('td', { class: 'dim' }, d)))),
    t.notes ? h('p', { class: 'dim' }, t.notes) : null);
  const show = () => {
    const w = find.value.trim();
    const hit = w ? findTopic(w) : null;
    const list = hit ? [hit] : w ? TOPICS.filter(t => (t.title + ' ' + t.words.join(' ') + ' ' + t.syntax.join(' ')).toUpperCase().includes(w.toUpperCase())) : TOPICS;
    body.replaceChildren(...(list.length ? list.map(topic) : [h('p', { class: 'dim m' }, `NO HELP FOR ${w.toUpperCase()}`)]),
      !w ? h('section', {}, h('h3', {}, 'SHORT FORMS'), h('table', { class: 't' }, SHORT.map(([a, b]) => h('tr', {}, h('td', { class: 'm' }, a), h('td', { class: 'dim' }, b))))) : null,
      !w ? h('section', {}, h('h3', {}, 'KEYS'), h('table', { class: 't' }, KEYS.map(([a, b]) => h('tr', {}, h('td', { class: 'm' }, a), h('td', { class: 'dim' }, b))))) : null);
  };
  find.addEventListener('input', show);
  find.addEventListener('keydown', e => { if (e.key === 'Escape' && find.value) { e.preventDefault(); find.value = ''; show(); } });
  panel.replaceChildren(
    h('div', { class: 'helphd' }, h('b', {}, 'HELP'), find,
      h('a', { href: '/help', target: '_blank', class: 'navlink' }, 'PRINT CHEAT SHEET'),
      h('button', { onclick: () => panel.close() }, 'CLOSE')),
    body);
  show();
  if (!panel.open) panel.showModal();
  if (!Q.touch) find.focus();   // on a tablet the keyboard would cover the help; tap the box to search
}
Q.help = openHelp;
