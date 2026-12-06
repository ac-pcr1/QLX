// UNDO / REDO for show edits, COPY / MOVE by number, and the short forms (AC, Dec 6).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadShowFile } from '../src/look/showfile.js';
import { LookEngine } from '../src/look/engine.js';
import { parse } from '../src/look/cli/parse.js';
import { SHORT_FORMS, ALIAS, KEYPAD, KEY_MAP } from '../src/look/cli/aliases.js';
import { SHORT, KEYS, findTopic } from '../src/look/cli/help.js';

// The sample show with numbers: CP 1 key-day, CP 2 key-night, GROUP 1 keys, GROUP 2 talent, LOOK 1 day, LOOK 2 night.
function engine() {
  const { doc } = loadShowFile('examples/sample-show.qlx.json');
  const d = structuredClone(doc);
  d.presets['key-day'].number = 1; d.presets['key-night'].number = 2;
  for (const id of ['key-day', 'key-night']) d.presets[id].palette = 'color';
  d.groups.keys.number = 1; d.groups.talent.number = 2;
  d.looks.day.number = 1; d.looks.night.number = 2;
  return d;
}
import { loadShow } from '../src/look/show.js';
function make() {
  const loaded = loadShow(engine());
  assert.deepEqual(loaded.errors, []);
  let t = 1000;
  const saved = [];
  const e = new LookEngine(loaded.show, { now: () => t, doc: loaded.doc, onShowChange: d => saved.push(d) });
  const line = (l, ctx = {}) => {
    const p = parse(l, { space: 'interview', mode: 'edit', selection: [], open: null, ...ctx }, e.show);
    if (!p.ok) return p;
    let r = { ok: true };
    for (const c of p.commands) { r = e.exec(c, { setup: ctx.setup }); if (!r.ok) break; }
    return r;
  };
  return { e, line, saved };
}

test('UNDO steps back through show edits, REDO forward; a new edit clears REDO', () => {
  const { e, line } = make();
  assert.equal(line('Z').message, 'NOTHING TO UNDO');
  { const _r = line('LABEL LOOK day Morning'); assert.equal(_r.ok, true, 'LABEL LOOK day Morning' + ': ' + _r.message); };
  { const _r = line('DEL GROUP talent'); assert.equal(_r.ok, true, 'DEL GROUP talent' + ': ' + _r.message); };
  assert.equal(e.show.groups.talent, undefined);
  const u = line('UNDO');
  assert.equal(u.ok, true); assert.match(u.message, /^UNDONE: /);
  assert.ok(e.show.groups.talent, 'the deleted group is back');
  assert.equal(e.show.looks.day.name, 'Morning');
  { const _r = line('Z'); assert.equal(_r.ok, true, 'Z' + ': ' + _r.message); };
  assert.notEqual(e.show.looks.day.name, 'Morning', 'two steps back');
  { const _r = line('Y'); assert.equal(_r.ok, true, 'Y' + ': ' + _r.message); };
  assert.equal(e.show.looks.day.name, 'Morning');
  { const _r = line('LABEL LOOK night Late'); assert.equal(_r.ok, true, 'LABEL LOOK night Late' + ': ' + _r.message); };
  assert.equal(line('REDO').message, 'NOTHING TO REDO', 'a new edit clears REDO');
});

test('UNDO never touches playback; another show clears it; a Setup edit needs the PIN to undo', () => {
  const { e, line } = make();
  { const _r = e.exec({ op: 'fire', look: 'day' }); assert.equal(_r.ok, true, _r.message); };
  assert.equal(line('Z').message, 'NOTHING TO UNDO', 'a TAKE is not a show edit (BACK undoes it)');
  assert.equal(e.rt('interview').base?.look, 'day');
  line('LABEL LOOK day X');
  e.replaceDoc(structuredClone(e.doc), 'OPENED');
  assert.equal(line('Z').message, 'NOTHING TO UNDO');
  e.replaceDoc(structuredClone(e.doc), 'IMPORT', { keepUndo: true });
  assert.equal(e.undoInfo().steps, 1, 'an import into this show is one step');
  assert.equal(line('Z').message, 'SETUP PIN');
  { const _r = line('Z', { setup: true }); assert.equal(_r.ok, true, 'Z' + ': ' + _r.message); };
});

test('COPY and MOVE by number; a taken number needs REPLACE', () => {
  const { e, line } = make();
  { const _r = line('C CP1 TO 9'); assert.equal(_r.ok, true, 'C CP1 TO 9' + ': ' + _r.message); };
  const n9 = Object.entries(e.show.presets).find(([, p]) => p.number === 9);
  assert.ok(n9, 'CP 9 made');
  assert.match(line('C CP1 TO 2').message, /EXISTS/);
  { const _r = line('C CP1 TO 2 REPLACE'); assert.equal(_r.ok, true, 'C CP1 TO 2 REPLACE' + ': ' + _r.message); };
  assert.deepEqual(e.show.presets['key-night'].values, e.show.presets['key-day'].values, 'CP 2 overwritten in place');
  { const _r = line('MV CP9 TO 12'); assert.equal(_r.ok, true, 'MV CP9 TO 12' + ': ' + _r.message); };
  assert.equal(e.show.presets[n9[0]].number, 12);
  assert.match(line('MOVE G1 TO 2').message, /EXISTS|TAKEN/);
  { const _r = line('MOVE G1 TO 2 REPLACE'); assert.equal(_r.ok, true, 'MOVE G1 TO 2 REPLACE' + ': ' + _r.message); };
  assert.equal(e.show.groups.keys.number, 2);
  assert.equal(e.show.groups.talent, undefined, 'the holder is gone');
  { const _r = line('MOVE LK1 TO 7'); assert.equal(_r.ok, true, 'MOVE LK1 TO 7' + ': ' + _r.message); };
  assert.equal(e.show.looks.day.number, 7);
  { const _r = line('Z'); assert.equal(_r.ok, true, 'Z' + ': ' + _r.message); };
  assert.equal(e.show.looks.day.number, 1);
});

test('one alias table feeds the parser and HELP; no short form means two things', () => {
  const seen = new Map();
  for (const a of SHORT_FORMS) {
    const k = `${a.short}|${!!a.gluedOnly}`;
    assert.ok(!seen.has(k) || seen.get(k) === a.word, `${a.short} means ${seen.get(k)} and ${a.word}`);
    seen.set(k, a.word);
  }
  assert.equal(ALIAS.R, 'RECORD'); assert.equal(ALIAS.C, 'COPY'); assert.equal(ALIAS.Z, 'UNDO'); assert.equal(ALIAS.Y, 'REDO'); assert.equal(ALIAS.Q, 'LOOK'); assert.equal(ALIAS['='], '+');
  for (const k of ['CP', 'IP', 'PR', 'G', 'CH', 'LK', 'Q', 'OV', 'FX']) assert.ok(k in KEYPAD, `${k} takes a glued number`);
  for (const [s] of SHORT_FORMS.filter(a => !a.gluedOnly && a.short !== a.word).map(a => [a.short])) assert.ok(SHORT.some(([x]) => x.split(/[ ,/]+/).includes(s)), `${s} in HELP`);
  for (const k of KEY_MAP) assert.ok(KEYS.some(x => x[0] === k[0]), `${k[0]} in HELP keys`);
  assert.ok(findTopic('UNDO')); assert.ok(findTopic('MOVE'));
});

test('web: Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z send UNDO and REDO; Delete asks before deleting the open item', async () => {
  const fs = await import('node:fs');
  const check = fs.readFileSync('public/look/check.js', 'utf8'), edit = fs.readFileSync('public/look/edit.js', 'utf8');
  assert.match(check, /op: k === 'y' \|\| e\.shiftKey \? 'redo' : 'undo'/);
  assert.match(check, /e\.key === 'Delete'.*pg\.del\(\)/);
  assert.equal((edit.match(/async del\(\) \{/g) || []).length, 3, 'library, groups, palettes');
  assert.equal((edit.match(/async del\(\) \{[\s\S]*?Q\.confirm\(/g) || []).length, 3, 'each asks first');
});
