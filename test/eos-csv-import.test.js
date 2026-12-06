// Eos CSV export -> QLX look-engine show (src/look/eos), on a small made-up export.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCsv, readSections } from '../src/look/eos/csv.js';
import { parseAddresses, parseChanList, readEosCsv, trackList } from '../src/look/eos/model.js';
import { eosToQlx } from '../src/look/eos/convert.js';
import { applyTriggers, reportMarkdown } from '../src/look/eos/extras.js';
import { loadShow } from '../src/look/show.js';
import { spaceFrames } from '../src/look/output.js';
import { expandTargets } from '../src/look/targets.js';
import { LookEngine } from '../src/look/engine.js';

const text = fs.readFileSync(new URL('./fixtures/mini-eos.csv', import.meta.url), 'utf8');
const BICOLOUR = { _1X1_Bicolor: { footprint: 2, params: [['Intens', 1, 1, 1], ['Color_Temperature', 2, 1, 3]], source: 'test personality' } };
const build = (extra = {}) => eosToQlx(readEosCsv(text), { layouts: BICOLOUR, workGroup: 5, ...extra });

test('CSV: quoted fields, embedded commas and sections', () => {
  assert.deepEqual(parseCsv('a,"b,c",d\n1,"say ""hi""",3\n'), [['a', 'b,c', 'd'], ['1', 'say "hi"', '3']]);
  const s = readSections(text);
  assert.equal(s.CHANNELS.length, 8);
  assert.equal(s.CHANNELS[3].ADDRESS.trim(), '2/10<12');
});

test('Eos addresses and channel lists', () => {
  assert.deepEqual(parseAddresses('3/191<207'), [{ universe: 3, address: 191, footprint: 17 }]);
  assert.deepEqual(parseAddresses('339'), [{ universe: 1, address: 339, footprint: 1 }]);
  assert.deepEqual(parseAddresses('883<888'), [{ universe: 2, address: 371, footprint: 6 }]);
  // The used slots of one footprint: the second piece stays in universe 2.
  assert.deepEqual(parseAddresses(' 2/100<103,106'), [{ universe: 2, address: 100, footprint: 4 }, { universe: 2, address: 106, footprint: 1 }]);
  assert.deepEqual(parseChanList('101>103 141'), [101, 102, 103, 141]);
  assert.deepEqual(parseChanList('(923>924) (922 925)'), [923, 924, 922, 925]);
});

test('model: patch, groups, cues with tracked state, subs, palettes', () => {
  const m = readEosCsv(text);
  assert.equal(Object.keys(m.channels).length, 8);
  assert.deepEqual(m.channels[40].addresses, [{ universe: 2, address: 88, footprint: 1 }]);
  assert.deepEqual(m.groups[1].chans, [1, 2, 3]);
  assert.equal(m.lists[1].label, 'Base looks');
  assert.equal(m.lists[1].cues.length, 2);
  const st = trackList(m.lists[1]);
  assert.equal(st.get('2').get(10).Intens.level, 100, 'channel 10 tracks into cue 2');
  assert.equal(st.get('2').get(11).Intens.level, 40, 'cue 2 moves channel 11');
  assert.deepEqual(m.lists[1].cues[0].levels.get(20).Color_Temperature.ref, { kind: 'CP', id: '1' });
  assert.equal(m.subs[2].mode, 'Inhibitive');
  assert.equal(m.events.length, 1);
  assert.deepEqual(m.problems, []);
});

test('convert: the show loads, with profiles from known and inferred layouts', () => {
  const { doc, report } = build();
  const r = loadShow(doc);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  assert.equal(doc.profiles['eos.1x1_bicolor'].eos.layout, 'test personality');
  // The export lists Intens and Hue after the emitters; they are Eos's virtual controls, not DMX.
  assert.deepEqual(doc.profiles['eos.led_rgb_8b'].modes.eos.slots.map(s => [s.param, s.ch]), [['red', 1], ['green', 2], ['blue', 3]]);
  assert.equal(doc.fixtures['2'].trim.intensity, 90, 'proportion becomes trim');
  assert.equal(doc.fixtures['40'].universe, 2);
  assert.ok(!doc.fixtures['30'], 'unpatched channel left out');
  assert.equal(report.counts.fixtures, 7);
});

test('convert: full cues are base looks, partial cues overlays exclusive per list, subs HTP overlays', () => {
  const { doc } = build();
  const L = doc.looks['c1-1'];
  assert.equal(L.name, 'Morning');
  assert.deepEqual(L.tags, ['list:1', 'Base looks']);
  assert.ok(!L.set['2'], 'a base look leaves unlit fixtures out (they rest at home)');
  assert.deepEqual(L.set['20'], { intensity: 60, cct: { preset: 'cp1' } }, 'palette reference kept');
  assert.deepEqual(L.set['10'], { intensity: 100, red: 100, green: 0 }, 'blue equals home and is left out; green differs from home');
  assert.equal(doc.looks['c1-2'].set['11'].intensity, 40);
  assert.equal(doc.looks['c1-2'].set['10'].intensity, 100, 'tracked from cue 1');
  const O = doc.overlays['c2-1'];
  assert.equal(O.exclusive, 'list2');
  assert.equal(O.in, 3); assert.equal(O.out, 5);
  assert.deepEqual(O.set, { 2: { intensity: 40 } });
  assert.equal(doc.overlays.sub1.merge, 'htp');
  assert.ok(!doc.overlays.sub2, 'inhibitive sub not carried');
});

test('convert: home palette from a studio white palette and the "home" preset', () => {
  const { doc } = build();
  const H = doc.presets['main.home'];
  assert.deepEqual(H.profiles['eos.1x1_bicolor'], { cct: 5000 });
  assert.deepEqual(H.values['10'], { red: 50, green: 50 });
  assert.equal(doc.homePalette, 'main.home');
});

test('convert: work lights are SAFE only, held out of looks', () => {
  const { doc, report } = build();
  assert.deepEqual(doc.spaces.main.safe, { g5: { intensity: 100 } });
  assert.ok(!doc.looks['c1-1'].set['3']);
  assert.ok(report.notes.some(n => /held out of every look/.test(n)));
  const keep = build({ workInLooks: 'keep' }).doc;
  assert.equal(keep.looks['c1-1'].set['3'].intensity, 100);
});

test('convert: a patch amendment adds a second address and unpatches the channel that had it', () => {
  const { doc, report } = build({ extraAddresses: { 3: ['1/1'] } });
  assert.deepEqual(doc.fixtures['3'].also, [{ universe: 1, address: 1 }]);
  assert.ok(!doc.fixtures['1']);
  assert.deepEqual(doc.groups.g1.members, ['2', '3']);
  assert.equal(report.questions[0].key, 'repatch-1');
  assert.deepEqual(loadShow(doc).errors, []);
});

test('show: a fixture on two addresses sends the same level to both, and an address target finds it', () => {
  const { doc } = build({ extraAddresses: { 3: ['1/1'] }, workInLooks: 'keep' });
  const { show } = loadShow(doc);
  const S = show.spaces.main;
  const f = spaceFrames(show, S, { 3: { intensity: 100 }, 2: { intensity: 50 } });
  assert.equal(f[1][0], 255, '1/1 (second address)');
  assert.equal(f[1][2], 255, '1/3');
  assert.equal(f[1][1], Math.round(255 * 0.45), '1/2 at 50 % with trim 90');
  assert.deepEqual(expandTargets(show, 'main', ['addr:1/1']).fixtures, ['3']);
});

test('show: second addresses are checked for overlaps and universes', () => {
  const { doc } = build();
  doc.fixtures['2'].also = ['1/3'];
  assert.ok(loadShow(doc).errors.some(e => /overlaps .* at 1\/3/.test(e)));
  doc.fixtures['2'].also = ['9/1'];
  assert.ok(loadShow(doc).errors.some(e => /also 9\/1: universe 9 is not one of/.test(e)));
  doc.fixtures['2'].also = '1/50';
  assert.ok(loadShow(doc).errors.some(e => /also must be a list/.test(e)));
});

test('named looks and triggers from the map file', () => {
  const { doc, report } = build({
    looks: {
      am: { name: 'Morning', cues: ['1/1'], kind: 'base' },
      talk: { name: 'Interview', cues: ['2/1'], kind: 'overlay', exclusive: 'talent' },
      couch: { name: 'Couch', sub: 1, chans: { 11: 55 }, kind: 'overlay', exclusive: 'talent' },
      off: { name: 'Blackout', kind: 'base', blackout: true, fade: 5 },
    },
  });
  applyTriggers(doc, report, { rosstalk: { 'macro on AM': ['-talent', 'am'], 'macro on TALK': ['talk'], 'macro on X': ['nope'] }, gpi: { 1: [{ op: 'blackout', space: 'main', on: true }] } });
  assert.deepEqual(doc.triggers.rosstalk['macro on AM'], [
    { op: 'overlay', space: 'main', overlay: 'talk', on: false },
    { op: 'overlay', space: 'main', overlay: 'couch', on: false },
    { op: 'fire', space: 'main', look: 'am' },
  ]);
  assert.deepEqual(doc.triggers.rosstalk['macro on TALK'], { op: 'overlay', space: 'main', overlay: 'talk', on: true });
  assert.ok(!doc.triggers.rosstalk['macro on X']);
  assert.ok(report.unmapped.some(u => /no look or overlay "nope"/.test(u)));
  assert.deepEqual(doc.overlays.couch.set, { 2: { intensity: 30 }, 11: { intensity: 55 } });
  assert.deepEqual(doc.looks.off.set, {});
  assert.deepEqual(doc.looks.off.timing, { intensity: 5, color: 5, other: 5 });
  const r = loadShow(doc);
  assert.deepEqual(r.errors, []);
  // And it plays: the AM trigger fires the base look.
  let t = 1000;
  const E = new LookEngine(r.show, { now: () => t });
  for (const c of [].concat(r.show.triggers.rosstalk['macro on AM'])) assert.ok(E.exec(c).ok);
  t += 10000;
  assert.equal(E.space('main', t)['11'].intensity, 80);
  report.check = { errors: r.errors, warnings: r.warnings };
  assert.match(reportMarkdown(doc, report, { file: 'mini-eos.csv', map: null }), /## Did not carry over/);
});
