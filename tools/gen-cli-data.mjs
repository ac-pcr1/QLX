// Writes crates/qlx-cli/data/cli.json from the Node command line sources in a qlx-dev checkout:
//   node tools/gen-cli-data.mjs /path/to/qlx-dev
// The text of HELP, the short forms, the keys and the page table are data, not logic; they come from Node verbatim
// so the Rust parser prints exactly what Node does. Re-run only when qlx-dev's tables change.
import { pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
const root = path.resolve(process.argv[2] || '../KGOLX');
const imp = f => import(pathToFileURL(path.join(root, 'src/look/cli', f)).href);
const [help, al, pages] = await Promise.all([imp('help.js'), imp('aliases.js'), imp('pages.js')]);
const out = { topics: help.TOPICS, short: help.SHORT, keys: help.KEYS, shortForms: al.SHORT_FORMS, pages: pages.PAGES, groups: pages.GROUPS };
writeFileSync(new URL('../crates/qlx-cli/data/cli.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
console.log('topics', out.topics.length, 'short forms', out.shortForms.length, 'pages', out.pages.length);
