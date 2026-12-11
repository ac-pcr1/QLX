// QLX Stream Decks: layouts in the show (checked), AUTO FILL, key presses as Companion sends them, live tally,
// dials, and the Companion build sheet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MODELS, autoFill, keyLive, keyCommand, keyLabel, companionSheet } from '../src/look/deck.js';
import { loadShow } from '../src/look/show.js';
import { startLookServer } from '../src/look/server.js';

const sample = () => JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));

test('show file: decks are checked (model, keys on the deck, what each key names)', () => {
  const doc = sample();
  doc.decks = { pcr: { name: 'PCR', model: 'mk2', pages: [{ name: 'A', keys: { 0: { do: 'look', id: 'day' }, 1: { do: 'overlay', id: 'bg-red' }, 2: { do: 'page', page: 0 }, 14: { do: 'onair', space: 'interview' } } }] } };
  assert.deepEqual(loadShow(doc).errors, []);
  doc.decks.pcr.pages[0].keys[15] = { do: 'look', id: 'day' };
  doc.decks.pcr.pages[0].keys[3] = { do: 'look', id: 'nope' };
  doc.decks.pcr.pages[0].keys[4] = { do: 'page', page: 3 };
  doc.decks.pcr.pages[0].keys[5] = { do: 'fly' };
  doc.decks.bad = { model: 'huge' };
  const errs = loadShow(doc).errors.join('\n');
  for (const want of [/key 16: no such key/, /no look "nope"/, /no page 4/, /"do" must be one of/, /Deck bad: model/]) assert.match(errs, want);
});

test('AUTO FILL: a space laid out like the Dec 5 deck, paging when it does not fit', () => {
  const show = loadShow(sample()).show;
  const studio = autoFill(show, 'interview', 'studio');
  assert.equal(studio.length, 1);
  const keys = studio[0].keys, n = MODELS.studio.cols * MODELS.studio.rows;
  assert.deepEqual([keys[n - 3].do, keys[n - 2].do, keys[n - 1].do], ['release', 'onair', 'blackout']);
  assert.equal(keys[0].do, 'look');
  const mini = autoFill(show, 'interview', 'mini');
  assert.ok(mini.length > 1, 'a Mini needs more pages');
  assert.equal(mini[0].keys[4].do, 'page');
  assert.deepEqual(loadShow({ ...sample(), decks: { m: { model: 'mini', pages: mini } } }).errors, []);
});

test('keys: lit from what is live; toggles read it; labels', () => {
  const show = loadShow(sample()).show;
  const status = { interview: { look: 'day', overlays: [{ overlay: 'bg-red' }], fx: [], onAir: false } };
  assert.equal(keyLive(show, status, { do: 'look', id: 'day' }), true);
  assert.equal(keyLive(show, status, { do: 'look', id: 'night' }), false);
  assert.deepEqual(keyCommand(show, status, { do: 'overlay', id: 'bg-red' }), { op: 'overlay', space: 'interview', overlay: 'bg-red', on: false });
  assert.deepEqual(keyCommand(show, status, { do: 'onair', space: 'interview' }), { op: 'onair', space: 'interview', on: true });
  assert.equal(keyLabel(show, { do: 'look', id: 'day', label: 'Daytime' }), 'Daytime');
  const sheet = companionSheet(show, 'pcr', { name: 'PCR', model: 'mk2', pages: [{ name: 'A', keys: { 0: { do: 'look', id: 'day' } } }] }, 'http://10.0.0.20:8080');
  assert.match(sheet, /\/api\/deck\/press\?deck=pcr&page=0&key=0/);
  assert.match(sheet, /\$\(generic:look_day\)/);
});

test('server: presses (look, toggle, page, command line), dials, the Companion sheet', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-deck-'));
  const doc = sample();
  doc.decks = { pcr: { name: 'PCR', model: 'plus', dials: ['interview'], pages: [
    { name: 'A', keys: { 0: { do: 'look', id: 'night' }, 1: { do: 'overlay', id: 'bg-red' }, 2: { do: 'page', page: 1 }, 3: { do: 'line', line: 'TAKE LOOK day' } } },
    { name: 'B', keys: { 0: { do: 'release', space: 'interview' } } }] } };
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.writeFileSync(showFile, JSON.stringify(doc));
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  try {
    const get = async p => { const r = await fetch(`http://127.0.0.1:${s.port}${p}`); return r.headers.get('content-type')?.includes('json') ? r.json() : r.text(); };
    const take = await get('/api/deck/press?deck=pcr&page=0&key=0');
    assert.equal(take.ok, true);
    assert.equal(take.echo, 'TAKE LOOK night');
    assert.equal(s.engine.status().interview.look, 'night');
    assert.equal((await get('/api/deck/press?deck=pcr&page=0&key=1')).echo, 'TAKE OVERLAY bg-red');
    assert.ok(s.engine.runtime.spaces.interview.overlays.some(i => i.overlay === 'bg-red' && i.rel == null), 'overlay on');
    const page = await get('/api/deck/press?deck=pcr&page=0&key=2');
    assert.equal(page.page, 1);
    assert.equal(page.echo, undefined, 'a page switch is not a playback command');
    assert.equal((await get('/api/deck/press?deck=pcr&page=0&key=3')).ok, true);
    assert.equal(s.engine.status().interview.look, 'day', 'the command line key ran');
    assert.equal((await get('/api/deck/press?deck=pcr&page=0&key=9')).ok, false);
    // dial: turn shows, push takes
    const t = await get('/api/deck/dial?deck=pcr&dial=0&step=1');
    assert.equal(t.ok, true);
    assert.notEqual(t.look, 'day');
    assert.equal(t.echo, undefined, 'turning a dial only selects a look');
    assert.equal(s.engine.status().interview.look, 'day');
    const push = await get('/api/deck/dial?deck=pcr&dial=0&push=1');
    assert.equal(push.echo, `TAKE LOOK ${t.look}`);
    assert.equal(s.engine.status().interview.look, t.look);
    const md = await get('/api/deck/companion?deck=pcr&base=http://10.0.0.20:8080');
    assert.match(md, /# Companion: PCR \(Stream Deck \+/);
    assert.match(md, /api\/deck\/dial\?deck=pcr&dial=0&push=1/);
  } finally { await s.close(); }
});
