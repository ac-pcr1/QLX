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
  assert.ok(!report.questions.some(q => /repatch/.test(q.key)), 'AC: each address belongs to one channel, so no question');
  assert.ok(report.notes.some(n => /channel 1 is now unpatched/.test(n)));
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
  assert.ok(loadShow(doc).errors.some(e => /overlaps .* at 1\/3: a fixture can have several addresses, but each address belongs to one fixture/.test(e)));
  doc.fixtures['2'].also = ['1/2'];
  assert.ok(loadShow(doc).errors.some(e => /overlaps its own other address at 1\/2/.test(e)), 'the same address twice');
  doc.fixtures['2'].also = ['1/40', '1/41'];
  assert.deepEqual(loadShow(doc).errors, [], 'several addresses on one fixture are fine');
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
  assert.ok(report.unmapped.some(u => /no look, overlay or FX "nope"/.test(u)));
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

// ---------------------------------------------------------------- the USITT ASCII side (src/look/eos/ascii.js)
import { asciiLayouts, hitsToFx } from '../src/look/eos/ascii.js';
import { parseShow } from '../tools/eos-import.js';

// A made-up ASCII export: one RGB personality with a CCT slot (2725..6450 K on DMX 2..253), a step effect and a
// cue that runs it on channels 10 and 11.
const ASC = `Ident 3:0
$ParamType 1 0 Intens
$ParamType 12 3 Red
$ParamType 13 3 Green
$ParamType 14 3 Blue
$ParamType 1719 3 Color_Temperature
$Personality 52518
   $$Manuf Custom
   $$Model LED_RGB_8B
   $$Footprint 3
   $$PersChan    12     1     1     0     0
   $$PersChan    13     1     2     0     0
   $$PersChan    14     1     3     0     0
$Personality 777
   $$Manuf Test
   $$Model CCT_Panel
   $$Footprint 2
   $$PersChan     1     1     1     0     0
   $$PersChan  1719     1     2     0    35
    $$PersSlot     2   253    35  2725.000000  6450.000000 Temp +
$Patch 10 52518 522 0 1
$Patch 11 52518 525 0 1
$Patch 12 777 900 0 1
$Effect 9
   Text Hit
   $$Type 4 ! Absolute
   $$StepTimes   1  1000 0
   $$StepTimes   2   500 500
   $$StepTimes   3   500 0
   $$Action   1  1 0 CP 1
   $$Action   2  0.5 0.5 Bkgrd
   $$Action   3  0.5 0 50
$CueList 1
Cue 7 1
   $$EffectChan  9  10  1
   $$EffectChan  9  11  1
`;

test('ASCII: layouts by Eos model, with the CCT range stretched over DMX 0..255', () => {
  const L = asciiLayouts(parseShow(ASC), 'test');
  assert.deepEqual(L.LED_RGB_8B.params, [['Red', 1, 1], ['Green', 2, 1], ['Blue', 3, 1]]);
  assert.equal(L.CCT_Panel.footprint, 2);
  const [lo, hi] = L.CCT_Panel.cct;
  const per = (6450 - 2725) / 251;
  assert.equal(lo, Math.round(2725 - 2 * per));
  assert.equal(hi, Math.round(6450 + 2 * per));
});

test('ASCII: an Eos step effect becomes a chase FX; Bkgrd is a rest that shows what is under it', () => {
  const show = parseShow(ASC);
  const { doc, report } = build({ workInLooks: 'keep' });
  doc.presets.cp1 ||= { name: 'red', values: { 10: { red: 100, green: 0, blue: 0 }, 11: { red: 100, green: 0, blue: 0 } } };
  hitsToFx(doc, report, show, { hit: { name: 'Hit', effect: 9, cue: '1/7' } });
  assert.deepEqual(doc.fx.hit.targets, ['10', '11']);
  assert.deepEqual(doc.fx.hit.steps, [{ preset: 'cp1', weight: 1 }, { under: true, weight: 1, fade: 50 }, { intensity: 50, weight: 0.5 }]);
  assert.equal(doc.fx.hit.period, 2.5);
  assert.deepEqual(loadShow(doc).errors, []);
});

test('FX: a chase step { under: true } shows what is under the FX', () => {
  const { doc } = build({ workInLooks: 'keep' });
  doc.fx.blink = { name: 'Blink', space: 'main', type: 'chase', targets: ['1'], steps: [{ intensity: 0 }, { under: true }], period: 2 };
  const r = loadShow(doc);
  assert.deepEqual(r.errors, []);
  let t = 0;
  const e = new LookEngine(r.show, { now: () => t });
  e.exec({ op: 'fire', space: 'main', look: 'c1-1' });
  t = 10000; e.exec({ op: 'fx', space: 'main', fx: 'blink', on: true });
  const at = ms => { t = ms; return e.space('main').fixtures?.['1']?.intensity ?? e.space('main')['1']?.intensity; };
  assert.equal(at(10500), 0, 'step 1: off');
  assert.equal(at(11500), 50, 'step 2: the look under it (50 %)');
  doc.fx.blink.steps[1] = { under: true, intensity: 5 };
  assert.ok(loadShow(doc).errors.some(x => /an "under" step holds no values/.test(x)));
});

test('convert: map groups, home levels and SAFE', () => {
  const { doc, report } = build({ workGroup: undefined, groups: { aisle: { name: 'Aisle lights', chans: [1, 2, 99] } },
    home: { 2: { intensity: 30 } }, safe: { aisle: { intensity: 100 } }, safeNote: 'a proposal' });
  assert.deepEqual(doc.groups.aisle, { name: 'Aisle lights', members: ['1', '2'] });
  assert.deepEqual(doc.spaces.main.home, { 2: { intensity: 30 } });
  assert.deepEqual(doc.spaces.main.safe, { aisle: { intensity: 100 } });
  assert.ok(report.notes.some(n => /SAFE \(from the map file, a proposal\)/.test(n)));
  assert.ok(doc.looks['c1-1'].set['3'], 'no work group: work lights play as the cues have them');
  assert.deepEqual(loadShow(doc).errors, []);
});

test('convert: a colour temperature shown as a percentage maps onto the kelvin range, DMX unchanged', () => {
  const pct = text.replaceAll('Color_Temperature,5000.0000', 'Color_Temperature,50.0000');
  const { doc, report } = eosToQlx(readEosCsv(pct), { layouts: BICOLOUR, workGroup: 5 });
  assert.equal(doc.presets.cp1.values['20'].cct, 4600); // 2700 + 50 % of 2700..6500
  assert.ok(report.notes.some(n => /percentage in Eos.*2700-6500 K/.test(n)));
  // Kelvin exports are left as they are.
  assert.equal(build().doc.presets.cp1.values['20'].cct, 5000);
});

test('named looks from palettes and presets, kept to a group', () => {
  const { doc, report } = build({
    looks: {
      warm: { name: 'Warm', palettes: ['CP 1'], chans: { 20: 70 }, fade: 3 },
      front: { name: 'Front', palettes: ['CP 1'], group: 1, chans: { 2: 40 }, kind: 'overlay' },
      bad: { name: 'Bad', palettes: ['IP 9'] },
    },
  });
  assert.deepEqual(doc.looks.warm.set, { 20: { intensity: 70 } }); // CP 1 is the home white, so it rests there
  assert.match(doc.looks.warm.source, /CP 1/);
  assert.deepEqual(doc.looks.warm.timing, { intensity: 3, color: 3, other: 3 });
  assert.deepEqual(doc.overlays.front.set, { 2: { intensity: 40 } }); // channel 20 is not in group 1
  assert.ok(report.unmapped.some(u => /Named look bad: no IP 9/.test(u)));
});
