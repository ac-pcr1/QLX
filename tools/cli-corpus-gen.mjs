// Regenerates crates/qlx-cli/tests/corpus/lines.jsonl: the Node command parser's answer for ~17,000 lines (the golden
// corpus, every HELP example, page jumps, and seeded random token strings). Needs a qlx-dev checkout (the Node reference):
//   node tools/cli-corpus-gen.mjs /path/to/qlx-dev
// Re-run only when the grammar changes on purpose; the Rust tests (crates/studio-lx/tests/cli_corpus.rs) and
// tools/wasm-browser-test.mjs hold the Rust parser and the WebAssembly parser to these results.
import { pathToFileURL } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const root = path.resolve(process.argv[2] || '../qlx-dev');
const here = new URL('..', import.meta.url).pathname;
const imp = f => import(pathToFileURL(path.join(root, 'src/look', f)).href);
const { migrateShow, compileShow } = await imp('show.js');
const { parse, normalizeTargetExpression } = await imp('cli/parse.js');
const { previewLine, needsSecondEnter } = await imp('cli/preview.js');
const { pageChoices } = await imp('cli/pages.js');
const { show } = compileShow(migrateShow(JSON.parse(readFileSync(path.join(here, 'test/fixtures/sample-show.qlx.json'), 'utf8'))).doc);
const data = JSON.parse(readFileSync(path.join(here, 'crates/qlx-cli/data/cli.json'), 'utf8'));
const golden = JSON.parse(readFileSync(path.join(here, 'crates/qlx-cli/tests/corpus/golden.json'), 'utf8'));

const base = { space: 'interview', mode: 'edit', selection: [], open: null };
const cases = [];
const add = (line, ctx = {}) => cases.push({ line, ctx: { ...base, ...ctx } });

for (const row of golden) add(row.line, row.ctx);
for (const t of data.topics) { for (const [l] of t.examples) { add(l); add(l, { mode: 'run' }); } for (const s of t.syntax) add(s); add(`HELP ${t.id}`); add(`${t.id} ?`); }
for (const r of data.short) add(String(r[0]));
const pageWords = ['TAB', 'PAGE', ''];
for (const w of pageWords) for (const p of [...data.pages.map(p => String(p.num ?? p.label)), ...data.pages.map(p => p.label), ...data.groups.map(g => g.name), 'SETTINGS', 'SETTINGS SYSTEM', 'SYSTEM OUT', 'SHOW F', 'BACK', '9', '99', '4', '41', 'x']) for (const ui of ['run', 'edit', 'setup']) add(`${w} ${p}`.trim(), { ui });

const vocab = ['CH', 'GROUP', 'FIX', 'keys', 'bg', 'key-l', 'THRU', '+', '-', '@', 'AT', 'FULL', 'OUT', '50', '+10', '-5', '101', '6/21', '3/5',
  'CCT', '4300', 'HUE', 'CP', '5', 'PALETTE', 'key-day', 'RECORD', 'UPDATE', 'LOOK', 'day', 'OVERLAY', 'goal', 'TAKE', 'RELEASE', 'SAFE', 'GM',
  'TIME', 'DELAY', 'TAG', 'LABEL', 'HIT', 'CLEAR', 'DELETE', 'COPY', 'TO', 'SPACE', 'flash1', 'REPLACE', 'STAGE', '!', 'T', 'A', 'x', '',
  'FX', 'back-pulse', 'RATE', 'BPM', 'BACK', 'TAB', 'PAGE', '41', 'TALENT', 'jane', 'NONE', 'BLACKOUT', 'ON', 'OFF', 'UNDO', 'REDO', 'HELP', '?', '1-5', '1-5+7', 'G3', '/', '%', '2.5', '100', '0'];
let seed = 7;
const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
while (cases.length < 17000) {
  const line = Array.from({ length: 1 + rnd(8) }, () => vocab[rnd(vocab.length)]).join(' ');
  add(line, { mode: rnd(2) ? 'edit' : 'run', selection: rnd(3) ? [] : ['group:keys'], open: rnd(6) ? null : { kind: 'look', id: 'day' }, ui: ['run', 'edit', 'setup'][rnd(3)], space: rnd(5) ? 'interview' : 'flash1' });
}
const out = cases.map(c => {
  let r, pv = '', se = false;
  try { const p = parse(c.line, c.ctx, show); r = JSON.parse(JSON.stringify(p)); pv = previewLine(show, p); se = needsSecondEnter(p); } catch (e) { r = { threw: String(e.message) }; }
  return JSON.stringify({ l: c.line, c: c.ctx, r, pv, se });
});
// natural-language target expressions and the page chips
const norms = ['channels 1 through 5 plus 23 to 30 plus group 3', 'channel 4', 'Channels  1  THRU  9', '1 to 5', '1.5 to 2.5', 'group keys plus group bg', 'GROUP 2 + 3', 'plus', 'a plus b', 'groupx 1', 'group', 'group  ', '1 +  2 + 3', '  ', '', '12 through', 'x 1 to 5 y', '1 to 5 to 9', 'to 5', '5 to', 'Group Keys', 'channels', 'channel', 'channels 5', 'GROUP 3.5', '1-5 plus 7', 'grouper keys', 'plus plus', '+ +', 'ünï 1 to 2'];
for (const t of norms) out.push(JSON.stringify({ k: 'norm', t, r: normalizeTargetExpression(t) }));
for (const w of [[], ['4'], ['2'], ['x'], ['S'], ['SET'], ['SETTINGS'], ['SETTINGS', 'SYSTEM'], ['SYSTEM'], ['SYSTEM', 'O'], ['P'], ['PAL'], ['RUN'], ['EDIT', 'P'], ['F'], ['FX'], ['BUS'], ['L'], ['LIB'], ['S', 'F'], ['1'], ['12'], ['9']]) for (const ui of [null, 'run', 'edit', 'setup']) out.push(JSON.stringify({ k: 'choices', w, ui, r: pageChoices(w, { ui }).map(({ key, ...i }) => i) }));
writeFileSync(path.join(here, 'crates/qlx-cli/tests/corpus/lines.jsonl'), out.join('\n') + '\n');
console.log(out.length, 'lines,', cases.filter((c, i) => JSON.parse(out[i]).r.ok).length, 'ok');
