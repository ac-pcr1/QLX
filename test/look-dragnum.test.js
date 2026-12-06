// Drag-to-adjust number fields (AC, Dec 6): a drag stays inside the parameter's range ("intensity draws values that
// are -480 to 277 ... scale from 0 to 100"), and about 200 px covers the whole range.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync('public/look/app.js', 'utf8');
const body = src.slice(src.indexOf('  Q.dragNum = '), src.indexOf('  // Selections post to the command line'));
const Q = {};
globalThis.window ??= {}; globalThis.Event ??= class { constructor(t) { this.type = t; } };
new Function('Q', body)(Q);
const drag = (val, opts, dy) => {
  const L = {}, inp = { value: val, placeholder: '', disabled: false, classList: { add() {}, remove() {} }, blur() {}, setPointerCapture() {},
    addEventListener: (t, f) => { L[t] = f; }, dispatchEvent() {} };
  Q.dragNum(inp, opts);
  L.pointerdown({ clientY: 500, pointerId: 1, button: 0 });
  L.pointermove({ clientY: 500 - dy, pointerId: 1, preventDefault() {} });
  L.pointerup({ pointerId: 1 });
  return Number(inp.value);
};

test('intensity stays 0-100 however far the drag goes', () => {
  assert.equal(drag('50', { p: 'intensity' }, 600), 100);
  assert.equal(drag('50', { p: 'intensity' }, -600), 0);
  assert.equal(drag('', { p: 'intensity', start: 65 }, 10), 67, 'fine steps near the start');
});

test('each parameter uses its own range, and about 200 px covers it', () => {
  assert.equal(drag('1000', { p: 'cct' }, 205), 20000);
  assert.equal(drag('0', { p: 'tint' }, -205), -100);
  assert.equal(drag('180', { p: 'hue' }, 900), 360);
  assert.ok(drag('0.3', { p: 'x' }, 50) <= 0.8);
  assert.equal(drag('500', { p: 'intensity' }, 6), 100, 'an out-of-range start is pulled in');
});
