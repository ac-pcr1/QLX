// The Rust command parser (crates/qlx-cli) compiled to WebAssembly. `loadParser()` resolves to
// parse(line, { space, mode, selection, open: [kind, id] | null, ui }, compiledShow) -> same result as /api/parse's engine.
// The show must be plain JSON (Sets as arrays, key order as the JS compiler gives it).
export async function loadParser(url = '/lib/cli/qlx_cli.wasm') {
  const { instance } = await WebAssembly.instantiate(await (await fetch(url)).arrayBuffer(), {});
  const w = instance.exports;
  const enc = new TextEncoder(), dec = new TextDecoder();
  return function parse(line, ctx, show) {
    const req = enc.encode(JSON.stringify({ line, ctx, show }));
    const p = w.qlx_alloc(req.length);
    new Uint8Array(w.memory.buffer, p, req.length).set(req);
    const r = w.qlx_parse(p, req.length);
    const n = new DataView(w.memory.buffer).getUint32(r, true);
    const out = JSON.parse(dec.decode(new Uint8Array(w.memory.buffer, r + 4, n)));
    w.qlx_free(r, 4 + n);
    return out;
  };
}
