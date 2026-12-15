// Runs a corpus of command lines through the Node parser (qlx-dev checkout) and writes the expected results:
//   node tools/cli-parity-gen.mjs /path/to/qlx-dev show.qlx.json lines.txt out.json
// out.json = { show: <compiled show as JSON>, cases: [{ line, ctx, result }] }; `cargo run -p qlx-cli --example parity out.json`
// checks the Rust parser against it. Lines in lines.txt are `ctx-json<TAB>line`; a bare line uses the default ctx.
import { pathToFileURL } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const [root, showFile, linesFile, outFile] = process.argv.slice(2);
const imp = f => import(pathToFileURL(path.join(path.resolve(root), 'src/look', f)).href);
const { migrateShow, compileShow } = await imp('show.js');
const { parse } = await imp('cli/parse.js');
const { show } = compileShow(migrateShow(JSON.parse(readFileSync(showFile, 'utf8'))).doc);
const plain = JSON.parse(JSON.stringify(show, (k, v) => (v instanceof Set ? [...v] : v instanceof Map ? Object.fromEntries(v) : v)));
const first = Object.keys(show.spaces)[0];
const base = { space: first, mode: 'edit', selection: [], open: null };
const cases = [];
for (const raw of readFileSync(linesFile, 'utf8').split('\n')) {
  if (!raw.trim() && raw !== '') continue;
  let ctx = base, line = raw;
  if (raw.startsWith('{')) { const t = raw.indexOf('\t'); ctx = { ...base, ...JSON.parse(raw.slice(0, t)) }; line = raw.slice(t + 1); }
  if (raw === '') line = '';
  let result;
  try { result = JSON.parse(JSON.stringify(parse(line, ctx, show))); } catch (e) { result = { threw: String(e.message) }; }
  cases.push({ line, ctx, result });
}
writeFileSync(outFile, JSON.stringify({ show: plain, cases }));
console.log(cases.length, 'cases,', cases.filter(c => c.result.ok).length, 'ok');
