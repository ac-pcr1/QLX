// Use the checked-in implementation as the oracle: no copied output or show schema.
import { readdirSync, readFileSync } from 'node:fs';
import { describeMode, profileAttributes } from '../../src/look/profile.js';

const authored = [
  ['native', { footprint: 7, slots: [
    { param: 'cct', ch: 5, min: 2700, max: 6500, home: 4400 },
    { param: 'intensity', ch: 1, bits: 16, fine: 4 },
    { param: 'fan', ch: 3, fixed: 42 },
  ] }],
  ['inferred', { slots: [
    { param: 'zoom', ch: 3, min: 20, max: 55 },
    { param: 'red', ch: 4, bits: 16, invert: true, points: [[0, 0], [100, 65535]] },
  ] }],
  ['bicolour', { bicolour: { warm: 3100, cool: 6000 }, slots: [{ param: 'warm', ch: 1 }, { param: 'cool', ch: 2 }] }],
  ['mixed', { slots: [{ param: 'hue', ch: 2 }, { param: 'hue', ch: 1, min: 15, max: 300, home: 50 }] }],
  ['eos', { footprint: '6', params: [['Dimmer', '01', '2'], ['Color_Temperature', '0x3', 2], ['Gobo Index', 5, 1, 100]],
    cct: { min: 2400, max: 9000 }, ranges: { Color_Temperature: { max: 8200 }, 'Gobo Index': { min: 1, max: 20, home: 8 } } }],
  ['diagnostics', { footprint: 5, slots: [
    { param: 'hue', ch: 1, bits: 16, fine: 7 },
    { param: 'zoom', ch: 2, min: 70, max: 80, home: 40 },
    { param: 'tint', ch: 2, points: [[0, 0], [0, 50]] },
    { param: 'fan', ch: 4, fixed: 300 },
  ] }],
  ['invalid-mapping', { footprint: 5, slots: [
    { param: 'custom', ch: '1', min: '0', max: 10, home: '9' },
    { param: 'warm', ch: 3, points: [[0, -1]] },
    { param: 'cool', ch: 4, bits: 16, fine: 5, fixed: 0 },
    { param: 'blue', ch: 5 },
  ], bicolour: { warm: 'hot', cool: 5000 } }],
  ['oversize', { footprint: 5_000_000, slots: [] }],
  ['explicit-zero', { footprint: 0, slots: [{ param: 'intensity', ch: 1 }] }],
  ['missing', null],
  ['missing-slot-list', {}],
];

const examples = new URL('../../examples/', import.meta.url);
const cases = authored.map(([id, raw]) => ({ id, raw }));
for (const name of readdirSync(examples).filter(file => file.endsWith('.qlx.json')).sort()) {
  const { profiles } = JSON.parse(readFileSync(new URL(name, examples), 'utf8'));
  for (const [profile, { modes }] of Object.entries(profiles)) {
    if (profile.startsWith('_')) continue;
    for (const [mode, raw] of Object.entries(modes)) cases.push({ id: `${name}/${profile}/${mode}`, raw });
  }
}
process.stdout.write(JSON.stringify({
  attributes: profileAttributes(),
  cases: cases.map(({ id, raw }) => ({ id, raw, expected: describeMode(raw, id) })),
}));
