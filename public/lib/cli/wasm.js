// The command line's parser, printer, help and page table: the Rust crate qlx-cli compiled to WebAssembly
// (tools/build-wasm.sh makes qlx_cli.wasm). The server runs the same code natively, so a line means the same
// thing in the bar's live check and when it is sent.
//
//   import { cli } from '/lib/cli/wasm.js';   // top-level await: ready when the import resolves
//   cli.setShow(compiledShow);                // once per show revision; keystrokes then send only the line
//   cli.check(line, ctx) -> { p, preview, confirm }     cli.parse(line, ctx) -> p
//   cli.normalizeTargetExpression(text)  cli.pageChoices(words, ui)  cli.findTopic(word)  cli.commandCatalog()
//   cli.TOPICS / KEYS / SHORT / ALIAS / PAGES / GROUPS  (the tables), cli.numberOf(pageId, mode)
// ctx = { space, mode, selection, open: { kind, id } | null, ui }.

const plain = (k, v) => (v instanceof Set ? [...v] : v instanceof Map ? Object.fromEntries(v) : v);

export async function loadCli(url = '/lib/cli/qlx_cli.wasm') {
  const { instance } = await WebAssembly.instantiate(await (await fetch(url)).arrayBuffer(), {});
  const w = instance.exports;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const call = req => {
    const bytes = enc.encode(typeof req === 'string' ? req : JSON.stringify(req, plain));
    const p = w.qlx_alloc(bytes.length);
    new Uint8Array(w.memory.buffer, p, bytes.length).set(bytes);
    const r = w.qlx_call(p, bytes.length);
    const n = new DataView(w.memory.buffer).getUint32(r, true);
    const out = JSON.parse(dec.decode(new Uint8Array(w.memory.buffer, r + 4, n)));
    w.qlx_free(r, 4 + n);
    return out;
  };
  const d = call({ op: 'data' });
  return {
    call,
    TOPICS: d.topics, SHORT: d.short, KEYS: d.keys, ALIAS: d.alias, PAGES: d.pages, GROUPS: d.groups,
    numberOf: (id, mode) => d.pages.find(p => p.id === id && p.num && (!mode || p.mode === mode))?.num ?? null,
    setShow: show => call({ op: 'set_show', show }),
    parse: (line, ctx) => call({ op: 'parse', line, ctx }),
    check: (line, ctx) => call({ op: 'check', line, ctx }),
    normalizeTargetExpression: text => call({ op: 'normalize', text }),
    pageChoices: (words, { ui = null } = {}) => call({ op: 'page_choices', words, ui }),
    findTopic: word => call({ op: 'find_topic', word }),
    commandCatalog: () => call({ op: 'catalog' }),
  };
}

export const cli = await loadCli();
