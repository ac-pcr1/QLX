// QLX help (one source for CLI HELP, the web panel and the cheat sheet) and the live check on the command line:
// an unfinished line is told apart from a wrong one, and the bad word is located.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadShowFile } from '../src/look/showfile.js';
import { parse } from '../src/look/cli/parse.js';
import { TOPICS, KEYS, findTopic, helpFor, cheatSheetHtml } from '../src/look/cli/help.js';

const { show } = loadShowFile('examples/sample-show.qlx.json');
const ctx = { space: 'interview', mode: 'edit', selection: ['group:keys'], open: { kind: 'look', id: 'day' } };
const p = line => parse(line, ctx, show);

test('HELP and HELP <topic> come from help.js', () => {
  assert.equal(p('HELP').help, helpFor(''));
  assert.match(p('HELP').help, /HELP <topic>/);
  assert.match(p('HELP take').help, /^LOOKS: TAKE, BACK, RELEASE/);
  assert.match(p('? FX').help, /^EFFECTS/);
  assert.equal(p('HELP AT').help, helpFor('set'));
  assert.equal(p('TAKE ?').help, helpFor('TAKE'), 'a command then ? is help for that command');
  assert.equal(p('TAKE ?').topic, 'TAKE');
  assert.equal(p('GROUP HELP').help, helpFor('GROUP'));
  assert.equal(p('TK ?').help, helpFor('TAKE'), 'a short form then ? uses the command it stands for');
  assert.equal(p('RECORD LOOK ?').help, helpFor('RECORD'));
  assert.equal(p('HELP PANIC').help, helpFor('safe'));
  const bad = p('HELP zzz');
  assert.equal(bad.ok, false);
  assert.equal(bad.message, 'NO HELP FOR ZZZ');
  for (const t of TOPICS) assert.equal(findTopic(t.id), t);
  assert.ok(KEYS.some(([k]) => k.startsWith('F1')));
});

test('every example in the help is real grammar (it parses, or only names a thing this show lacks)', () => {
  for (const t of TOPICS) for (const [line] of t.examples) {
    const r = p(line);
    assert.ok(r.ok || /^NO (LOOK|OVERLAY|FX|SPACE|GROUP|FIX|FIXTURE|CH|CHANNELS|PALETTE|CP|IP|PR)\b/.test(r.message), `${t.id}: ${line} -> ${r.message}`);
  }
});

test('the cheat sheet lists every topic', () => {
  const html = cheatSheetHtml();
  for (const t of TOPICS) assert.ok(html.includes(`<h2>${t.title}</h2>`), t.title);
  assert.ok(html.includes('Short forms') && html.includes('Keys'));
});

test('live check: unfinished lines stay neutral, wrong lines name the bad word', () => {
  const cases = [
    // [line, ok, incomplete, marked word]
    ['GROUP keys AT 70', true],
    ['GROUP keys AT', true], // AT on its own releases the selection from the layer (Eos AT ENTER)
    ['GROUP keys AT 120', false, false, '120'],
    ['TAKE LOOK', false, true],
    ['TAKE LOOK da', false, true, 'da'], // still typing DAY
    ['TAKE LOOK zzz', false, false, 'zzz'],
    ['TAKE LOOK zzz ', false, false, 'zzz'], // a space after it: done typing, so it's wrong
    ['COPY LOOK day', false, true],
    ['GROUP keys CCT', false, true],
    ['GROUP keys CCT 99999', false, false, '99999'],
    ['GRUP 5', false, false, 'GRUP'],
    ['GRO', false, true],
    ['HOME FIX key-l CCT', false, true],
    ['RATE FX', false, true],
  ];
  for (const [line, ok, incomplete, word] of cases) {
    const r = p(line);
    assert.equal(r.ok, ok, `${line}: ${r.message}`);
    if (ok) continue;
    assert.equal(!!r.incomplete, incomplete, `${line}: incomplete (${r.message})`);
    if (word) assert.equal(line.slice(...r.at), word, `${line}: marks ${JSON.stringify(line.slice(...(r.at || [0, 0])))}`);
  }
});

test('live check: positions follow the typed text (@ glued to a level, extra spaces)', () => {
  const r = p('  GROUP   keys   AT   150');
  assert.equal(r.ok, false);
  assert.equal('  GROUP   keys   AT   150'.slice(...r.at), '150');
  const g = p('GROUP keys @180');
  assert.equal(g.ok, false);
  assert.equal('GROUP keys @180'.slice(...g.at), '180');
});
