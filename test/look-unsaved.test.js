// QLX web UI: unsaved changes in Setup editors (Q.watchForm). The guard code from app.js runs against fake form
// elements: amber bar and status, SAVE / DISCARD / KEEP EDITING, the held redraw, and the browser's leave warning.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync('public/look/app.js', 'utf8');
const start = src.indexOf('  // ---- Unsaved changes');
const stop = src.indexOf('\n', src.indexOf("addEventListener('beforeunload'", start));
assert.ok(start > 0 && stop > start, 'the unsaved-changes block is in app.js');
const body = src.slice(start, stop);

function harness() {
  const frames = [], listeners = {};
  const Q = { renders: [], answer: 'keep', asked: 0, render: f => Q.renders.push(!!f), feedback: () => {}, choose: async () => { Q.asked++; return Q.answer; } };
  const h = tag => ({ tag, textContent: '' });
  new Function('Q', 'h', 'requestAnimationFrame', 'addEventListener', `${body}\nQ._remount = remount;`)(Q, h, fn => frames.push(fn), (type, fn) => { listeners[type] = fn; });
  const flush = () => { while (frames.length) frames.shift()(); };
  return { Q, flush, listeners };
}
function form(values, extra = []) {
  const inputs = [...values.map(value => ({ type: 'text', value, closest: () => null })), ...extra];
  const on = {}, classes = new Set();
  const node = {
    isConnected: true, inputs, classes,
    querySelectorAll: () => inputs,
    addEventListener: (type, fn) => { on[type] = fn; },
    fire: type => on[type]?.(),
    classList: { add: c => classes.add(c), toggle: (c, yes) => (yes ? classes.add(c) : classes.delete(c)) },
    append: child => { node.status = child; },
  };
  return node;
}
const tick = () => new Promise(r => setTimeout(r, 0));

test('watchForm: the bar turns amber with UNSAVED CHANGES while the form differs, ALL CHANGES SAVED when it matches', () => {
  const { Q, flush } = harness();
  const f = form(['Interview', '3']);
  Q.watchForm({ id: 'space', label: 'SPACE', scope: f, bar: f, save: async () => ({ ok: true }) });
  flush();
  assert.equal(f.status.textContent, 'ALL CHANGES SAVED');
  assert.ok(f.classes.has('guarded') && !f.classes.has('unsaved'));
  f.inputs[0].value = 'Studio'; f.fire('input');
  assert.equal(f.status.textContent, 'UNSAVED CHANGES');
  assert.ok(f.classes.has('unsaved'));
  assert.equal(Q.unsaved().length, 1);
  f.inputs[0].value = 'Interview'; f.fire('input');
  assert.equal(f.status.textContent, 'ALL CHANGES SAVED');
  assert.equal(Q.unsaved().length, 0);
});

test('watchForm: search boxes, file pickers and [data-nosave] fields never count as edits; checkboxes do', () => {
  const { Q, flush } = harness();
  const find = { type: 'search', value: '', closest: () => null };
  const file = { type: 'file', value: '', closest: () => null };
  const scratch = { type: 'text', value: '', closest: sel => (sel === '[data-nosave]' ? {} : null) };
  const box = { type: 'checkbox', checked: false, closest: () => null };
  const f = form(['a'], [find, file, scratch, box]);
  Q.watchForm({ id: 'k', label: 'KIOSK', scope: f, bar: f, save: async () => ({ ok: true }) });
  flush();
  find.value = 'cine'; file.value = 'logo.png'; scratch.value = 'x';
  assert.equal(Q.unsaved().length, 0);
  box.checked = true;
  assert.equal(Q.unsaved().length, 1);
});

test('resolveUnsaved: KEEP EDITING stays, DISCARD drops the draft, SAVE saves; a failed save stays', async () => {
  const { Q, flush } = harness();
  const f = form(['a']);
  let saved = 0, dropped = 0, result = { ok: true };
  Q.watchForm({ id: 'deck', label: 'DECK A', scope: f, bar: f, save: async () => { saved++; return result; }, discard: () => { dropped++; } });
  flush();
  assert.equal(await Q.resolveUnsaved(), true, 'nothing unsaved: go on without asking');
  assert.equal(Q.asked, 0);
  f.inputs[0].value = 'b';
  Q.answer = 'keep';
  assert.equal(await Q.resolveUnsaved(), false);
  assert.equal(Q.unsaved().length, 1);
  result = { ok: false };
  Q.answer = 'save';
  assert.equal(await Q.resolveUnsaved(), false, 'a refused save keeps the editor open');
  assert.equal(Q.unsaved().length, 1);
  result = { ok: true };
  assert.equal(await Q.resolveUnsaved(), true);
  assert.equal(saved, 2);
  assert.equal(Q.unsaved().length, 0, 'a good save is the new baseline');
  f.inputs[0].value = 'c';
  Q.answer = 'discard';
  assert.equal(await Q.resolveUnsaved(), true);
  assert.equal(dropped, 1);
  assert.equal(Q.unsaved().length, 0);
});

test('leaving: runs at once with nothing unsaved; otherwise only after SAVE or DISCARD', async () => {
  const { Q, flush } = harness();
  let ran = 0;
  Q.leaving(() => ran++);
  assert.equal(ran, 1);
  const f = form(['a']);
  Q.watchForm({ id: 'x', label: 'X', scope: f, bar: f, save: async () => ({ ok: true }) });
  flush();
  f.inputs[0].value = 'b';
  Q.answer = 'keep'; Q.leaving(() => ran++); await tick();
  assert.equal(ran, 1, 'KEEP EDITING: not run');
  Q.answer = 'discard'; Q.leaving(() => ran++); await tick();
  assert.equal(ran, 2);
});

test('a show change does not redraw over unsaved edits; the redraw runs once they are saved', async () => {
  const { Q, flush } = harness();
  const f = form(['a']);
  const g = Q.watchForm({ id: 'x', label: 'X', scope: f, bar: f, save: async () => ({ ok: true }) });
  flush();
  Q._remount();
  assert.deepEqual(Q.renders, [true], 'clean: redraws');
  f.inputs[0].value = 'b';
  Q.renders.length = 0;
  Q._remount();
  assert.deepEqual(Q.renders, [false], 'unsaved: live repaint only');
  await g.save(); flush();
  assert.deepEqual(Q.renders, [false, true], 'saved: the held redraw runs');
});

test('custom dirty, a scope that left the page, and the browser leave warning', () => {
  const { Q, flush, listeners } = harness();
  const draft = { keys: 1 }, saved = { keys: 1 };
  const f = form([]);
  Q.watchForm({ id: 'deck', label: 'DECK', scope: f, bar: f, save: async () => ({ ok: true }), dirty: () => JSON.stringify(draft) !== JSON.stringify(saved) });
  flush();
  const ev = () => ({ prevented: false, preventDefault() { this.prevented = true; } });
  let e = ev(); listeners.beforeunload(e);
  assert.equal(e.prevented, false, 'clean: no warning');
  draft.keys = 2;
  e = ev(); listeners.beforeunload(e);
  assert.equal(e.prevented, true, 'unsaved: the browser asks');
  f.isConnected = false;
  assert.equal(Q.unsaved().length, 0, 'an editor no longer on the page is not unsaved');
});

test('Setup editors use the guard, and the deck SAVE bar can pin', () => {
  const setup = fs.readFileSync('public/look/setup.js', 'utf8'), deck = fs.readFileSync('public/look/deck.js', 'utf8');
  const css = fs.readFileSync('public/look/look.css', 'utf8');
  for (const id of ['config:space', 'config:safe', 'config:output', 'patch:fixture', 'show:details', 'show:location', 'kiosk']) {
    assert.match(setup, new RegExp(`id: '${id}'`), id);
  }
  assert.match(setup, /id: `trigger:/);
  assert.match(setup, /id: `tsl:/);
  assert.match(deck, /id: 'deck'/);
  assert.match(setup, /const redrawPatch = \(\) => Q\.leaving\(drawPatch\)/, 'patch picks ask first');
  assert.doesNotMatch(css, /\.pad:has\(\.drack\.studio\)\{overflow/, 'no scroll container between the deck editor and its sticky bar');
  assert.match(css, /\.actbar\.unsaved\{/);
  assert.match(css, /\.actbar \.savestate\{/);
});
