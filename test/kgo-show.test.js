// The KGO studio show (stations/kgo/main.qlx.json, built from the Eos export with tools/eos-to-qlx.js and
// stations/kgo/eos-qlx.map.json) is kept in the repo: it loads clean, and every look, overlay and trigger runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadShowFile } from '../src/look/showfile.js';
import { LookEngine } from '../src/look/engine.js';

const FILE = 'stations/kgo/main.qlx.json';

test(`${FILE}: loads with no errors or warnings`, () => {
  const r = loadShowFile(FILE);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.ok(Object.keys(r.show.fixtures).length > 700);
});

test(`${FILE}: every look, overlay and trigger runs`, () => {
  const { show } = loadShowFile(FILE);
  let t = 1_000_000;
  const e = new LookEngine(show, { now: () => t });
  const ok = r => assert.ok(r.ok, r.message);
  const at = ms => { t = 1_000_000 + ms; e.tick(t); };
  let ms = 0;
  for (const L of Object.values(show.looks)) { ok(e.exec({ op: 'fire', look: L.id })); at(ms += 5_000); }
  for (const O of Object.values(show.overlays)) { ok(e.exec({ op: 'overlay', overlay: O.id, on: true })); at(ms += 1_000); if (!O.hit) ok(e.exec({ op: 'overlay', overlay: O.id, on: false })); }
  for (const [sect, list] of Object.entries(show.triggers)) for (const [k, cmd] of Object.entries(list)) {
    for (const c of [cmd].flat()) ok(e.exec(c, { input: `${sect} ${k}` }));
    at(ms += 1_000);
  }
});
