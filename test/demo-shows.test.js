// Demo shows in examples/: each loads clean, every look, overlay, FX and trigger runs, and the DMX they make is
// the rig they describe. The film set's Aputure profiles stay in step with config/fixtures/aputure.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadShowFile } from '../src/look/showfile.js';
import { LookEngine } from '../src/look/engine.js';
import { allFrames } from '../src/look/output.js';

// examples/demos.json lists the demos (id, file, name, description) for the demo picker.
const MANIFEST = JSON.parse(fs.readFileSync('examples/demos.json', 'utf8')).demos;
const DEMOS = MANIFEST.map(d => `examples/${d.file}`);

test('examples/demos.json: lists every demo file once, with counts that match', () => {
  // sample-show.qlx.json is the test fixture, not one of the four demos in the picker.
  const files = fs.readdirSync('examples').filter(f => f.endsWith('.qlx.json') && f !== 'sample-show.qlx.json').sort();
  assert.deepEqual(MANIFEST.map(d => d.file).sort(), files);
  assert.deepEqual(MANIFEST.map(d => d.name), ['TV studio', 'Small remote', 'Film set', 'Corporate install']);
  assert.equal(new Set(MANIFEST.map(d => d.id)).size, MANIFEST.length);
  for (const d of MANIFEST) {
    assert.match(d.id, /^[a-z0-9-]+$/);
    assert.ok(d.name && d.description, d.id);
    const { show } = loadShowFile(`examples/${d.file}`);
    const fx = Object.values(show.fixtures);
    assert.equal(fx.length, d.fixtures, d.id);
    assert.deepEqual([...new Set(fx.map(f => f.universe))].sort((a, b) => a - b), d.universes, d.id);
  }
});

function rig(file) {
  const { show } = loadShowFile(file);
  let t = 1_000_000;
  const e = new LookEngine(show, { now: () => t });
  return { show, e, at: ms => { t = 1_000_000 + ms; e.tick(t); }, dmx: (space, u) => allFrames(e.show, e.resolved())[space][u] };
}
const ok = r => assert.ok(r.ok, r.message);
// DMX bytes of one fixture's footprint.
const bytes = (r, id) => { const F = r.show.fixtures[id]; return [...r.dmx(F.space, F.universe).slice(F.address - 1, F.address - 1 + F.mode.footprint)]; };
const w16 = (b, ch) => (b[ch - 1] << 8) | b[ch];

for (const file of DEMOS) {
  test(`${file}: loads with no errors or warnings`, () => {
    const r = loadShowFile(file);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.warnings, []);
  });

  test(`${file}: every look, overlay, FX and trigger runs`, () => {
    const { show, e, at } = rig(file);
    let ms = 0;
    for (const L of Object.values(show.looks)) { ok(e.exec({ op: 'fire', look: L.id })); at(ms += 20_000); }
    for (const O of Object.values(show.overlays)) { ok(e.exec({ op: 'overlay', overlay: O.id, on: true })); at(ms += 5_000); if (!O.hit) ok(e.exec({ op: 'overlay', overlay: O.id, on: false })); }
    for (const X of Object.values(show.fx)) { ok(e.exec({ op: 'fx', fx: X.id, on: true })); at(ms += 3_000); }
    for (const [sect, list] of Object.entries(show.triggers)) for (const [k, cmd] of Object.entries(list)) {
      for (const c of [cmd].flat()) ok(e.exec(c, { input: `${sect} ${k}` }));
      at(ms += 1_000);
    }
  });
}

test('remote demo: stand-up is a daylight key at 80 % on a 16-bit dimmer, brand blue on the tubes', () => {
  const r = rig('examples/remote-show.qlx.json');
  ok(r.e.exec({ op: 'fire', look: 'standup' })); r.at(10_000);
  const key = bytes(r, 'key');
  assert.ok(Math.abs(w16(key, 1) - Math.round(0.8 * 65535)) <= 1);
  assert.equal(key[2], Math.round((5600 - 2700) / 3800 * 255));
  const [dim, red, , blue] = bytes(r, 'tube-1');
  assert.equal(dim, Math.round(0.4 * 255));
  assert.ok(blue > red, `tube blue ${blue} over red ${red}`);
  // the breaking hit takes the tubes to full and lets go by itself
  ok(r.e.exec({ op: 'overlay', overlay: 'breaking', on: true })); r.at(10_100);
  assert.equal(bytes(r, 'tube-1')[0], 255);
  r.at(20_000);
  assert.equal(bytes(r, 'tube-1')[0], Math.round(0.4 * 255));
  // SAFE: talent to full at 5600 K
  ok(r.e.exec({ op: 'panic', space: 'remote' })); r.at(21_000);
  assert.equal(w16(bytes(r, 'fill'), 1), 65535);
});

test('film demo: Aputure profiles match config/fixtures/aputure.json', () => {
  const lib = JSON.parse(fs.readFileSync('config/fixtures/aputure.json', 'utf8')).types;
  const doc = JSON.parse(fs.readFileSync('examples/film-set.qlx.json', 'utf8'));
  const ids = Object.keys(doc.profiles).filter(id => id.startsWith('aputure_'));
  assert.ok(ids.length >= 6);
  for (const id of ids) {
    const t = lib[id], m = Object.values(doc.profiles[id].modes)[0];
    assert.ok(t, `${id} is in the library`);
    assert.equal(doc.profiles[id].name, t.model, id);
    assert.deepEqual({ footprint: m.footprint, params: m.params, cct: m.cct, ranges: m.ranges }, { footprint: t.footprint, params: t.params, cct: t.cct, ranges: t.ranges }, id);
  }
  const aputure = Object.values(doc.fixtures).filter(f => f.profile.startsWith('aputure_'));
  assert.equal(aputure.length, 15);
});

test('film demo: night EXT puts the 600c on its HSI side and the key on neutral-minus G/M', () => {
  const r = rig('examples/film-set.qlx.json');
  ok(r.e.exec({ op: 'fire', look: 'night-ext' })); r.at(20_000);
  const moon = bytes(r, 'moon'); // LS 600c CCT & HSI 16-bit: crossfade on ch 7
  assert.equal(moon[6], 255, 'crossfade 100 = HSI');
  const key = bytes(r, 'key');   // STORM 700x CCT+ 16-bit: G/M on ch 5-6
  const gm = w16(key, 5);
  assert.ok(gm < 30146 && gm > 5244, `tint -10 sits on the minus-green ramp (${gm})`);
  // day INT: windows full, moon off, everything on the CCT side
  ok(r.e.exec({ op: 'fire', look: 'day-int' })); r.at(40_000);
  assert.deepEqual(bytes(r, 'win-1'), [255, 0, 0, 0, 0]);
  assert.equal(w16(bytes(r, 'moon'), 1), 0);
  assert.equal(bytes(r, 'soft-1')[3], 0, 'Nova crossfade 0 = CCT');
});

test('film demo: lightning flashes the windows and lets go; police chases the bars red and blue', () => {
  const r = rig('examples/film-set.qlx.json');
  ok(r.e.exec({ op: 'fire', look: 'night-int' })); r.at(20_000);
  assert.equal(bytes(r, 'win-1')[0], 0);
  ok(r.e.exec({ op: 'overlay', overlay: 'lightning', on: true })); r.at(20_050);
  assert.equal(bytes(r, 'win-1')[0], 255);
  r.at(25_000);
  assert.equal(bytes(r, 'win-1')[0], 0);
  ok(r.e.exec({ op: 'fx', fx: 'police', on: true }));
  const seen = new Set();
  for (let ms = 26_000; ms < 30_000; ms += 50) { r.at(ms); const b = bytes(r, 'bar-1'); if (b[3] === 255) seen.add(b[4] < 20 ? 'red' : b[4] > 140 ? 'blue' : 'mid'); }
  assert.ok(seen.has('red') && seen.has('blue'), `bar 1 hues seen: ${[...seen]}`);
});

test('news studio demo: the full studio rig, three universes, operator looks and hits on RossTalk', () => {
  const r = rig('examples/news-studio.qlx.json');
  assert.equal(Object.keys(r.show.fixtures).length, 716);
  assert.deepEqual(Object.keys(r.show.spaces.studio.universes), ['1', '2', '3']);
  assert.ok(!JSON.stringify(JSON.parse(fs.readFileSync('examples/news-studio.qlx.json', 'utf8'))).includes('"source"'), 'no import source notes');
  // the morning macro brings up the base look and its set overlay
  for (const c of r.show.triggers.rosstalk['macro on STUDIO-AM']) ok(r.e.exec(c));
  r.at(10_000);
  const st = r.e.status().studio;
  assert.equal(st.look, 'morning');
  assert.deepEqual(st.overlays.map(o => o.overlay ?? o.id ?? o), ['set-morning']);
  const lit = [1, 2, 3].reduce((n, u) => n + r.dmx('studio', u).filter(v => v > 0).length, 0);
  assert.ok(lit > 100, `${lit} slots up`);
  // a hit runs over it and stops on HITSTOP
  for (const c of r.show.triggers.rosstalk['macro on STUDIO-HIT3']) ok(r.e.exec(c));
  r.at(11_000);
  assert.equal(r.e.status().studio.fx.length, 1);
  ok(r.e.exec(r.show.triggers.rosstalk['macro on STUDIO-HITSTOP']));
});

test('news studio demo: anonymized talent on the desk chairs, weather and interactive positions', () => {
  const r = rig('examples/news-studio.qlx.json');
  const people = Object.values(r.show.talent);
  assert.ok(people.length >= 6, `${people.length} talent`);
  assert.ok(people.every(p => /^(Anchor [A-Z]|Weather \d|Sports \d|Guest|Fill-in anchor)$/.test(p.name)), 'placeholder names only');
  assert.deepEqual(Object.keys(r.show.spaces.studio.talentPositions), ['chair_1', 'chair_2', 'chair_3', 'chair_4', 'weather', 'interactive']);
  // Anchor A in chair 1 brings the chair 1 key (Lustr 699, intensity on ch 4) from 18 to 8
  ok(r.e.exec({ op: 'fire', look: 'mid-morning' })); r.at(10_000);
  const before = bytes(r, '699');
  assert.equal(before[3], Math.round(0.18 * 255));
  ok(r.e.exec({ op: 'talent', space: 'studio', position: 'chair_1', person: 'anchor-a' })); r.at(20_000);
  assert.equal(bytes(r, '699')[3], Math.round(0.08 * 255));
  ok(r.e.exec({ op: 'talent', space: 'studio', position: 'chair_1', person: 'NONE' })); r.at(30_000);
  assert.deepEqual(bytes(r, '699'), before);
});
