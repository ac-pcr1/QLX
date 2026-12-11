// QLX command line (milestone 2): the golden corpus, print/parse round trip, fuzz, the bar, and lines all the way
// to DMX frames.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadShowFile } from '../src/look/showfile.js';
import { loadShow } from '../src/look/show.js';
import { LookEngine } from '../src/look/engine.js';
import { allFrames } from '../src/look/output.js';
import { parse, tokenize, normalizeTargetExpression } from '../src/look/cli/parse.js';
import { expandTargets, recipeTargetsFromSelection } from '../src/look/targets.js';
import { printCommand } from '../src/look/cli/print.js';
import { CommandLine } from '../src/look/cli/commandline.js';
import { showFromStation } from '../src/look/import-station.js';

const loaded = loadShowFile('examples/sample-show.qlx.json');
const { show } = loaded;
const corpus = JSON.parse(fs.readFileSync('test/cli/look-corpus.json', 'utf8'));
const ctxOf = row => ({ space: 'interview', mode: 'edit', selection: [], open: null, ...(row.ctx || {}) });

// ---------- corpus ----------
test('corpus: every line gives its echo and commands, or its error (sample show)', () => {
  for (const row of corpus) {
    const p = parse(row.line, ctxOf(row), show);
    if (row.error) { assert.equal(p.ok, false, row.line); assert.equal(p.message, row.error, row.line); continue; }
    assert.equal(p.ok, true, `${row.line}: ${p.message}`);
    assert.equal(p.echo, row.echo, row.line);
    assert.deepEqual(p.commands, row.commands, row.line);
    assert.deepEqual(p.selection, row.selection, row.line);
    assert.deepEqual(p.open, row.open, row.line);
  }
  assert.ok(corpus.length >= 90);
});

test('round trip: parse(print(command)) gives the same command back for every corpus command', () => {
  let n = 0;
  for (const row of corpus) for (const cmd of row.commands || []) {
    const ctx = ctxOf(row);
    const text = printCommand(show, cmd, ctx);
    const p = parse(text, ctx, show);
    assert.equal(p.ok, true, `${text}: ${p.message}`);
    assert.deepEqual(p.commands, [cmd], text);
    n++;
  }
  assert.ok(n >= 60, `only ${n} commands`);
});

test('every corpus command passes the engine check (the parser only builds commands the engine accepts)', async () => {
  const { checkCommand } = await import('../src/look/commands.js');
  for (const row of corpus) for (const cmd of row.commands || []) assert.equal(checkCommand(show, cmd), null, row.line);
});

test('DELETE CHANNEL requires an open edit target in the current space; explicit removal stays portable', () => {
  const ctx = ctxOf({ ctx: { open: { kind: 'look', id: 'day' } } });
  const shorthand = parse('DELETE CHANNEL 1', ctx, show);
  assert.equal(shorthand.contextualDelete, true);
  assert.deepEqual(shorthand.commands, parse('LOOK day CHANNEL key-l REMOVE', ctx, show).commands);
  assert.equal(parse('LOOK day CHANNEL key-l REMOVE', { ...ctx, mode: 'run', open: null }, show).ok, true);
  for (const [line, context] of [
    ['DELETE CHANNEL 1', { ...ctx, mode: 'run' }],
    ['DELETE CHANNEL 1', { ...ctx, open: { kind: 'fx', id: 'bg-wipe' } }],
    ['DELETE CHANNEL 1', { ...ctx, open: { kind: 'look', id: 'deleted' } }],
    ['DELETE CHANNEL 1', { ...ctx, space: 'flash1' }],
    ['SPACE flash1 DELETE CHANNEL 1', ctx],
  ]) assert.match(parse(line, context, show).message, /OPEN A LOOK OR OVERLAY/);
  assert.match(parse('DELETE CHANNEL key-l EXTRA', ctx, show).message, /UNRECOGNIZED EXTRA/);
  assert.match(parse('DELETE CHANNEL flash1-key', ctx, show).message, /NO CHANNEL/);
  const raw = structuredClone(loaded.doc);
  raw.spaces.interview.universes['7'] = { priority: 100 };
  raw.fixtures['other-key'] = { ...raw.fixtures['key-l'], universe: 7 };
  const ambiguous = loadShow(raw);
  assert.deepEqual(ambiguous.errors, []);
  assert.match(parse('DELETE CHANNEL 1', ctx, ambiguous.show).message, /AMBIGUOUS CHANNEL/);
  assert.ok(parse('DELETE CHANNEL key-l', ctx, ambiguous.show).ok);
});

test('a number with no fixture of that id selects the fixture at that address, home space first', () => {
  const ctx = ctxOf({});
  const sel = (line, c = ctx, s = show) => { const p = parse(line, c, s); assert.equal(p.ok, true, `${line}: ${p.message}`); return p.selection; };
  assert.deepEqual(sel('1'), ['fix:key-l']);
  assert.deepEqual(sel('CH 7'), ['fix:fill']);
  assert.deepEqual(sel('FIX 7'), ['fix:fill']);
  assert.deepEqual(sel('1', { ...ctx, space: 'flash1' }), ['fix:flash1-key']);
  assert.deepEqual(sel('1 THRU 9'), ['fix:key-l', 'fix:key-r', 'fix:fill', 'fix:back-l']);
  assert.deepEqual(sel('9 THRU 1'), ['fix:key-l', 'fix:key-r', 'fix:fill', 'fix:back-l']);
  assert.deepEqual(sel('21 THRU THRU'), ['fix:bg-1', 'fix:bg-2', 'fix:bg-3', 'fix:work']);
  assert.deepEqual(sel('1 + 4 - 4'), ['fix:key-l', 'fix:key-r', '-fix:key-r']);
  assert.deepEqual(parse('1 AT 50', ctx, show).commands, parse('FIX key-l AT 50', ctx, show).commands);
  assert.equal(parse('CH 999', ctx, show).message, 'NO CH 999');
  assert.equal(parse('500 THRU 600', ctx, show).message, 'NO CH 500 THRU 600');
  const raw = structuredClone(loaded.doc);
  raw.spaces.interview.universes['7'] = { priority: 100 };
  raw.fixtures['other-key'] = { ...raw.fixtures['key-l'], universe: 7 };
  const ambiguous = loadShow(raw).show;
  assert.equal(parse('1', ctx, ambiguous).message, 'AMBIGUOUS CH 1 · USE FIX NAME OR U/A');
  assert.deepEqual(sel('1 THRU 1', ctx, ambiguous), ['fix:key-l', 'fix:other-key']);
});

test('fuzz: random token strings never throw; a failure always names what was wrong', () => {
  const vocab = ['CH', 'GROUP', 'FIX', 'keys', 'bg', 'key-l', 'THRU', '+', '-', '@', 'AT', 'FULL', 'OUT', '50', '+10', '-5', '101', '6/21', '3/5',
    'CCT', '4300', 'HUE', 'CP', '5', 'PALETTE', 'key-day', 'RECORD', 'UPDATE', 'LOOK', 'day', 'OVERLAY', 'goal', 'TAKE', 'RELEASE', 'SAFE', 'GM',
    'TIME', 'DELAY', 'TAG', 'LABEL', 'HIT', 'CLEAR', 'DELETE', 'COPY', 'TO', 'SPACE', 'flash1', 'REPLACE', 'STAGE', '!', 'T', 'A', 'x', ''];
  let seed = 7;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let k = 0; k < 3000; k++) {
    const line = Array.from({ length: 1 + rnd(7) }, () => vocab[rnd(vocab.length)]).join(' ');
    let p;
    assert.doesNotThrow(() => { p = parse(line, { space: 'interview', mode: rnd(2) ? 'edit' : 'run', selection: rnd(2) ? ['group:keys'] : [], open: null }, show); }, line);
    if (!p.ok) assert.ok(p.message && /^[A-Z0-9 .:/?+"'_-]+$/i.test(p.message), `${line} -> ${p.message}`);
  }
});

test('tokens: keypad shorthand and glued strings', () => {
  assert.deepEqual(tokenize('101T110A80').tokens, ['101', 'T', '110', 'A', '80']);
  assert.deepEqual(tokenize('1@50').tokens, ['1', '@', '50']);
  assert.deepEqual(tokenize('@50').tokens, ['@', '50']);
  assert.deepEqual(tokenize('keys AF').tokens, ['keys', 'AT', 'FULL']);
  assert.equal(tokenize('TAKE day!').force, true);
  assert.deepEqual(tokenize('1-5+23-30+G3').tokens, ['1-5', '+', '23-30', '+', 'GROUP', '3']);
  assert.equal(normalizeTargetExpression('channels 1 through 5 plus 23 to 30 plus group 3'), '1-5+23-30+G3');
});

// ---------- channel numbers (an imported station: fixture ids are the Eos channel numbers) ----------
test('channel numbers: THRU skips numbers with no fixture, a single missing one is an error, groups by number', () => {
  const cfg = JSON.parse(fs.readFileSync('stations/kgo/station.json', 'utf8'));
  const { show: doc } = showFromStation(cfg);
  const { show: kgo } = loadShow(doc);
  const nums = Object.keys(kgo.fixtures).filter(id => /^\d+$/.test(id) && kgo.fixtures[id].space === 'main').map(Number).sort((a, b) => a - b);
  assert.ok(nums.length > 3);
  const [a, b] = [nums[0], nums[3]];
  const ctx = { space: 'main', mode: 'edit', selection: [], open: null };
  const p = parse(`${a}T${b}A50`, ctx, kgo);
  assert.equal(p.ok, true, p.message);
  assert.equal(p.echo, `CH ${a} THRU ${b} AT 50`);
  const e = new LookEngine(kgo, { doc, now: () => 1e6 });
  assert.equal(e.exec(p.commands[0]).ok, true);
  assert.equal(new Set(e.rt('main').programmer.map(x => x.f)).size, 4);
  assert.equal(parse('CH 9999 AT 5', ctx, kgo).message, 'NO CH 9999');
  // CH 1 + 3: a bare number after + keeps the item type
  const q = parse(`CH ${a} + ${nums[2]} - ${nums[2]}`, ctx, kgo);
  assert.deepEqual(q.selection, [`fix:${a}`, `fix:${nums[2]}`, `-fix:${nums[2]}`]);
  const r = e.exec(parse(`CH ${a} THRU ${b} RECORD GROUP 12`, ctx, kgo).commands[0]);
  assert.equal(r.ok, true, r.message);
  assert.equal(e.show.groups.g12.number, 12);
  assert.equal(parse('GROUP 12 AT 30', ctx, e.show).echo, 'GROUP 12 AT 30');
  const hi = Math.max(...Object.keys(kgo.fixtures).filter(id => /^\d+$/.test(id)).map(Number));
  for (const line of [`${nums[0]} THRU THRU`, `${nums[0]} TT`, `${nums[0]}TT`, `CH ${nums[0]} THRU THRU`]) {
    const thru = parse(line, ctx, kgo);
    assert.equal(thru.ok, true, `${line}: ${thru.message}`);
    assert.equal(thru.echo, `CH ${nums[0]} THRU ${hi}`);
  }
  assert.equal(parse(`${hi} TT`, ctx, kgo).echo, `CH ${hi} THRU ${hi}`);
  assert.deepEqual(parse('GROUP 12 + 12', ctx, e.show).selection, ['group:g12', 'group:g12']);
  const [ra, rb, rc, rd] = [nums[0], nums[3], nums[10], nums[13]];
  const union = parse(`${ra}-${rb}+${rc}-${rd}+G12`, ctx, e.show);
  assert.equal(union.ok, true, union.message);
  assert.equal(union.selection.at(-1), 'group:g12');
  assert.equal(union.selection.filter(s => s.startsWith('-')).length, 0);
  const targets = recipeTargetsFromSelection(e.show, 'main', union.selection);
  const { fixtures } = expandTargets(e.show, 'main', union.selection);
  assert.equal(fixtures.length, targets.length);
  assert.ok(fixtures.length > 5);
  const numeric = parse('1-5+23-30+G3', { space: 'studio', mode: 'edit', selection: [], open: null }, {
    fixtures: Object.fromEntries([...Array(35)].map((_, i) => [String(i + 1), { space: 'studio', params: ['intensity'], mode: { footprint: 1, slots: [] }, universe: 1, address: i, profile: 'p' }])),
    groups: { g3: { id: 'g3', name: 'G3', number: 3, members: ['1'] } },
    spaces: { studio: {} },
  });
  assert.equal(numeric.ok, true, numeric.message);
  assert.deepEqual(numeric.selection, ['range:1-5', 'range:23-30', 'group:g3']);
});

// ---------- the bar ----------
function bar(opts = {}) {
  let t = 1_000_000;
  const e = new LookEngine(show, { doc: loaded.doc, now: () => t });
  const cl = new CommandLine({ engine: e, ...opts });
  return { e, cl, at: ms => { t = 1_000_000 + ms; } };
}
const dmx = (e, space, u) => allFrames(e.show, e.resolved())[space][u];

test('a channel command finds that fixture in its own space, not the bar space', () => {
  const { e, cl } = bar();
  assert.equal(cl.space, 'interview');
  const r = cl.enter('FIX flash1-key AT 40');
  assert.equal(r.ok, true, r.message);
  assert.equal(e.rt('flash1').programmer.some(x => x.f === 'flash1-key' && x.p === 'intensity' && x.v === 40), true);
  assert.equal(e.rt('interview').programmer.length, 0);
});

test('bar: Enter on an empty line recalls the last line and runs nothing', () => {
  const { e, cl } = bar();
  cl.enter('TAKE day');
  const before = e.log.length;
  const r = cl.enter('   ');
  assert.equal(r.recall, 'TAKE LOOK day');
  assert.equal(e.log.length, before);
});

test('bar: the selection sticks; a line that starts with + or - edits it; the bar says PROGRAMMER or MANUAL', () => {
  const { e, cl } = bar();
  cl.enter('GROUP keys');
  assert.equal(cl.bar().selection, 'GROUP keys');
  assert.equal(cl.enter('AT 60').ok, true);
  cl.enter('+ FIX fill');
  cl.enter('- FIX key-r');
  assert.equal(cl.bar().selection, 'GROUP keys + FIX fill - FIX key-r');
  cl.enter('CCT 3200');
  assert.deepEqual(e.rt('interview').programmer.filter(x => x.p === 'cct').map(x => x.f).sort(), ['fill', 'key-l']);
  assert.equal(cl.bar().text, 'PROGRAMMER · INTERVIEW · ON STAGE');
  e.exec({ op: 'onair', space: 'interview', on: true });
  assert.equal(cl.bar().text, 'PROGRAMMER · INTERVIEW · ON AIR');
  cl.setMode('run');
  assert.equal(cl.bar().text, 'MANUAL · INTERVIEW');
  cl.enter('AT 20');
  assert.equal(e.rt('interview').manual.length, 2);
});

test('bar: REPLACE is asked once; typing the answer line or answer(n) runs it', () => {
  const { e, cl } = bar();
  cl.enter('GROUP keys AT 60');
  assert.equal(cl.enter('RECORD LOOK chat').ok, true);
  const q = cl.enter('RECORD LOOK chat');
  assert.equal(q.ok, false);
  assert.equal(q.message, 'REPLACE LOOK CHAT?');
  assert.deepEqual(q.ask.answers, [{ label: 'REPLACE', line: 'RECORD LOOK chat REPLACE' }]);
  cl.enter('GROUP keys AT 40');
  const again = cl.enter('RECORD LOOK chat');
  assert.equal(again.ask.answers.length, 1);
  assert.equal(cl.answer(0).ok, true);
  assert.equal(e.doc.looks.chat.set.keys.intensity, 40);
});

test('bar: RECORD ... LABEL text names what it records, also through REPLACE and !', () => {
  const { e, cl } = bar();
  cl.enter('GROUP keys AT 60');
  const r = cl.enter('RECORD GROUP 999 LABEL Test groups');
  assert.equal(r.ok, true);
  assert.equal(e.doc.groups.g999.name, 'Test groups');
  assert.equal(e.doc.groups.g999.number, 999);
  assert.equal(cl.enter('RECORD LOOK chat LABEL Chat two shot').ok, true);
  assert.equal(e.doc.looks.chat.name, 'Chat two shot');
  const q = cl.enter('RECORD LOOK chat LABEL Chat wide');
  assert.equal(q.ask.answers[0].line, 'RECORD LOOK chat REPLACE LABEL Chat wide');
  assert.equal(cl.answer(0).ok, true);
  assert.equal(e.doc.looks.chat.name, 'Chat wide');
  assert.equal(cl.enter('RECORD LOOK chat LABEL Chat tight!').ok, true);
  assert.equal(e.doc.looks.chat.name, 'Chat tight');
  assert.equal(parse('RECORD GROUP 5 LABEL', { space: 'interview', mode: 'edit', selection: ['fix:key-l'] }, show).message, 'LABEL NEEDS TEXT');
});

test('bar: GROUP n LABEL text, and LABEL text for the one selected group or the open look', () => {
  const { e, cl } = bar();
  cl.enter('GROUP keys AT 60');
  cl.enter('RECORD GROUP 999');
  assert.equal(cl.enter('GROUP 999 LABEL Test groups').ok, true);
  assert.equal(e.doc.groups.g999.name, 'Test groups');
  cl.enter('GROUP 999');
  assert.equal(cl.enter('LABEL Test group two').ok, true);
  assert.equal(e.doc.groups.g999.name, 'Test group two');
  // a group selected and a look open: it asks which, rather than guess
  cl.enter('LOOK day');
  assert.match(cl.enter('LABEL Day wide').message, /^LABEL WHAT: LABEL GROUP 999 TEXT, OR LABEL LOOK/);
  // the open look alone
  cl.enter('CLEAR');
  const b = bar();
  b.cl.enter('LOOK day');
  assert.equal(b.cl.enter('LABEL Day wide').ok, true);
  assert.equal(b.e.doc.looks.day.name, 'Day wide');
  assert.match(cl.enter('GROUP keys + GROUP 999 LABEL x').message, /^LABEL NAMES ONE GROUP/);
});

test('parse: the Label key with no space after it (LTEST, G999LTEST); command words and their starts stay', () => {
  const ctx = (selection = []) => ({ space: 'interview', mode: 'edit', selection, open: null });
  const { e, cl } = bar();
  cl.enter('GROUP keys AT 60'); cl.enter('RECORD GROUP 999');
  const p = l => parse(l, ctx(['group:g999']), e.show);
  assert.equal(p('LTEST GROUP').echo, 'LABEL GROUP 999 TEST GROUP');
  assert.equal(p('ltest g5a5 keep').echo, 'LABEL GROUP 999 test g5a5 keep');
  assert.equal(parse('G999LTEST GROUP', ctx(), e.show).echo, 'LABEL GROUP 999 TEST GROUP');
  assert.equal(parse('g999l Test group', ctx(), e.show).echo, 'LABEL GROUP 999 Test group');
  assert.equal(parse('GROUP keys RECORD GROUP 998 LNEW ONE', ctx(), e.show).commands[0].name, 'NEW ONE');
  assert.equal(p('LO').ok, false);                 // on the way to LOOK: not a label
  assert.equal(parse('LOOK day', ctx(), e.show).ok, true);
  assert.equal(parse('g1a5', ctx(), e.show).message, 'NO GROUP 1');   // keypad shorthand unchanged
});

test('bar: a line ending in ! takes the first answer without asking (REPLACE, PALETTE)', () => {
  const { e, cl } = bar();
  cl.enter('GROUP keys AT 60');
  assert.equal(cl.enter('RECORD LOOK chat').ok, true);
  cl.enter('GROUP keys AT 40');
  const r = cl.enter('RECORD LOOK chat!');
  assert.equal(r.ok, true);
  assert.equal(r.ask, undefined);
  assert.match(r.message, /\(! REPLACE\)$/);
  assert.equal(e.doc.looks.chat.set.keys.intensity, 40);
  // UPDATE! over a palette reference changes the palette, as the first answer does
  const b = bar();
  b.cl.enter('LOOK day');
  b.cl.enter('GROUP keys AT 50');
  const u = b.cl.enter('UPDATE!');
  assert.equal(u.ok, true);
  assert.deepEqual(b.e.doc.looks.day.set.keys, { preset: 'key-day' });
  assert.equal(b.e.show.presets['key-day'].values['key-l'].intensity, 50);
  // without !, it still asks
  assert.equal(b.cl.enter('RECORD LOOK day').ask.answers[0].label, 'REPLACE');
});

test('bar: UPDATE over a palette reference asks palette or this look only, and each answer does what it says', () => {
  for (const [answer, expectLook, expectPreset] of [[0, { preset: 'key-day' }, 50], [1, { intensity: 50, cct: { preset: 'key-day' } }, 75]]) {
    const { e, cl } = bar();
    cl.enter('LOOK day');
    cl.enter('GROUP keys AT 50');
    const q = cl.enter('UPDATE');
    assert.equal(q.message, 'UPDATE PALETTE KEY-DAY / THIS LOOK ONLY?');
    assert.equal(cl.answer(answer).ok, true);
    const set = e.doc.looks.day.set;
    assert.deepEqual(set.keys, expectLook);
    // the palette: changed for the group by the first answer, as it was for the second
    const P = e.show.presets['key-day'].values['key-l'];
    assert.equal(P.intensity, expectPreset);
  }
});

test('bar: RECORD LOOK x with a look open starts from that look', () => {
  const { e, cl } = bar();
  cl.enter('LOOK night');
  cl.enter('FIX fill AT 90');
  assert.equal(cl.enter('RECORD LOOK night-b').ok, true);
  const L = e.show.looks['night-b'];
  const fill = L.entries.find(x => x.f === 'fill' && x.p === 'intensity');
  assert.equal(fill.v, 90);
  assert.ok(L.entries.some(x => x.f === 'bg-1' && x.p === 'hue' && x.v.preset === 'bg-blue'), 'palette references are kept, not copied');
});

test('bar: no PIN for recording looks, palettes or groups', () => {
  const { e, cl } = bar();
  assert.equal(cl.enter('GROUP bg AT 50 HUE 200 SAT 50').ok, true);
  assert.equal(cl.enter('RECORD LOOK chat').ok, true);
  assert.equal(cl.enter('RECORD CP 3').ok, true);
  assert.equal(cl.enter('FIX fill RECORD GROUP 9').ok, true);
  assert.ok(e.show.looks.chat && e.show.presets.cp3 && e.show.groups.g9);
});

test('bar: deleting the open look closes it; a failed line stays recallable', () => {
  const { cl } = bar();
  cl.enter('COPY LOOK day TO day-b');
  cl.enter('LOOK day-b');
  assert.equal(cl.open.id, 'day-b');
  assert.equal(cl.enter('DELETE LOOK day-b').ok, true);
  assert.equal(cl.open, null);
  assert.equal(cl.enter('TAKE nope').message, 'NO LOOK NOPE');
});

// ---------- lines to DMX ----------
test('frames: off air the programmer reaches the stage as you type; on air it drops to the stage map only', () => {
  const { e, cl } = bar();
  cl.enter('TAKE LOOK day TIME 0');
  const look = dmx(e, 'interview', 6)[0];
  cl.enter('FIX key-l AT 20');
  assert.equal(dmx(e, 'interview', 6)[0], Math.round(0.2 * 65535) >> 8);
  e.exec({ op: 'onair', space: 'interview', on: true });
  assert.equal(dmx(e, 'interview', 6)[0], look, 'on air: back to the look');
  assert.equal(e.resolved(undefined, { preview: true }).interview['key-l'].intensity, 20, 'the stage map still shows it');
  assert.equal(e.rt('interview').programmer.length, 1, 'the programmer stays intact');
  cl.setMode('run');
  cl.enter('FIX key-l AT 30');
  assert.equal(dmx(e, 'interview', 6)[0], Math.round(0.3 * 65535) >> 8, 'MANUAL works on air');
  cl.enter('TAKE night');
  assert.equal(e.rt('interview').manual.length, 0, 'a new look clears MANUAL');
});

test('frames: a recorded look fires to the same DMX the programmer showed', () => {
  const { e, cl, at } = bar();
  cl.enter('GROUP keys AT 70 CCT 4300');
  cl.enter('GROUP bg HUE 30 SAT 60 AT 40');
  const shown = dmx(e, 'interview', 6).slice();
  cl.enter('RECORD LOOK warm');
  cl.enter('CLEAR');
  cl.enter('TAKE LOOK warm TIME 0');
  at(10);
  assert.deepEqual([...dmx(e, 'interview', 6)], [...shown]);
});

test('BACK: parse, print, and the bar', () => {
  const ctx = { space: 'interview', mode: 'edit', selection: [], open: null };
  for (const [line, cmd, echo] of [
    ['BACK', { op: 'back', space: 'interview' }, 'BACK'],
    ['back time 2', { op: 'back', space: 'interview', fade: 2 }, 'BACK TIME 2'],
    ['BACK ALL', { op: 'back', space: 'all' }, 'BACK ALL'],
    ['SPACE flash1 BACK', { op: 'back', space: 'flash1' }, 'SPACE flash1 BACK']]) {
    const p = parse(line, ctx, show);
    assert.equal(p.ok, true, `${line}: ${p.message}`);
    assert.deepEqual(p.commands, [cmd], line);
    assert.equal(p.echo, echo, line);
    assert.deepEqual(parse(printCommand(show, cmd, ctx), ctx, show).commands, [cmd], line);
  }
  assert.equal(parse('BACK TIME x', ctx, show).ok, false);
  const { e, cl } = bar();
  cl.enter('TAKE day'); cl.enter('TAKE night');
  assert.equal(cl.enter('BACK').message, 'BACK TO DAY');
  assert.equal(e.rt('interview').base.look, 'day');
});

test('TALENT <position> <person|NONE>: the line the bar offers parses, echoes and runs (TV studio demo)', () => {
  const tv = loadShowFile('examples/news-studio.qlx.json');
  const ctx = { space: 'studio', mode: 'run', selection: [], open: null };
  for (const [line, cmd, echo] of [
    ['TALENT Chair1 AnchorA', { op: 'talent', space: 'studio', position: 'chair_1', person: 'anchor-a' }, 'TALENT CHAIR1 ANCHORA'],
    ['talent chair_1 anchor-a', { op: 'talent', space: 'studio', position: 'chair_1', person: 'anchor-a' }, 'TALENT CHAIR1 ANCHORA'],
    ['TALENT Weather Wx1', { op: 'talent', space: 'studio', position: 'weather', person: 'weather-1' }, 'TALENT WEATHER WX1'],
    ['TALENT Chair1 NONE', { op: 'talent', space: 'studio', position: 'chair_1', person: 'NONE' }, 'TALENT CHAIR1 NONE']]) {
    const p = parse(line, ctx, tv.show);
    assert.equal(p.ok, true, `${line}: ${p.message}`);
    assert.deepEqual(p.commands, [cmd], line);
    assert.equal(p.echo, echo, line);
    assert.deepEqual(parse(echo, ctx, tv.show).commands, [cmd], `${line}: round trip`);
  }
  // still being typed: not an error yet
  assert.equal(parse('TALENT', ctx, tv.show).incomplete, true);
  assert.equal(parse('TALENT Chair1', ctx, tv.show).incomplete, true);
  assert.equal(parse('TALENT Chair9 AnchorA', ctx, tv.show).message, 'NO POSITION CHAIR9');
  assert.equal(parse('TALENT Chair1 Nobody', ctx, tv.show).message, 'NO TALENT NOBODY');
  assert.equal(parse('TALENT Chair1 AnchorA EXTRA', ctx, tv.show).message, 'UNRECOGNIZED EXTRA');
  // names that look like keypad strings stay names after TALENT
  assert.deepEqual(tokenize('TALENT G1 A5').tokens, ['TALENT', 'G1', 'A5']);
  // through the bar to the engine
  const e = new LookEngine(tv.show, { doc: tv.doc, now: () => 1_000_000 });
  const cl = new CommandLine({ engine: e });
  const r = cl.enter('TALENT Chair1 AnchorA');
  assert.equal(r.ok, true, r.message);
  assert.equal(e.rt('studio').talentAssign.chair_1, 'anchor-a');
  assert.equal(cl.enter('TALENT Chair1 NONE').ok, true);
  assert.equal(e.rt('studio').talentAssign.chair_1, undefined);
});
