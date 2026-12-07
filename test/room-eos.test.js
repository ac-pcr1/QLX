// Eos ASCII import (tools/room/eos.js, eos-import.js) and the room editor underlay. Synthetic show only: real show
// files hold site data and stay out of this repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  readEos, sheetSymbols, sheetSvg, sheetList, targetOf, beamDir, augmentFixtures, roomFromEos, fitSheet, applyFit, symbolPairs, sheetUnderlay,
} from '../tools/room/eos.js';
import {
  normalize, placed, packFiles, eosSheets, roomFromEosText, setUnderlay, underlayFromEos, underlayFromSvg, fitUnderlay, clearUnderlay,
} from '../tools/room/editor/model.js';
import { roomProblems } from '../tools/room/room.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const FT = 1 / 0.3048;
const near = (a, b, tol = 0.05) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);

// Two vertical pipes, two fixtures each, 6 m apart; channel 9 patched with no position. Magic sheet 7 draws the pipes
// as columns of symbols (x -300 / +300, y -50 / +50), channel 9 at (0, 200), channel 1 a second time far off, and a
// group holding a pipe and another symbol for channel 3.
const sym = (chan, cx, cy, w = 60, h = 100) => [
  '   $$MSItem Symbol', `   $$Data Pos ${cx - w / 2} ${cy - h / 2}`, `   $$Data Rect 0 0 ${w} ${h}`, `   $$Data Target 20 -1 ${chan} ! Manual`,
  '     $$MSField ', '     $$Data Mode 1 ! Target Id', ''];
const patch = (ch, label, pos, orient) => [`$Patch ${ch} 19122 ${ch}1 0 1`, '   $$Pers Test_Spot', `   Text ${label}`,
  ...(pos ? [`   $$Position ${pos.join(' ')}`, `   $$Orientation ${orient.join(' ')}`, '   $$Data BeamAngle 26'] : []), ''];
const ASC = [
  'Ident 3:0', 'Manufacturer ETC', 'Console Eos', '$$Format 3.20', '$$Title Test Hall', 'Clear All', '',
  ...patch(1, 'Front Left', [-3, -2, 5], [30, 0, 0]), ...patch(2, 'Front Left', [-3, -2, 6], [35, 0, 0]),
  ...patch(3, 'Front Right', [3, -2, 5], [30, 0, 0]), ...patch(4, 'Front Right', [3, -2, 6], [35, 0, 0]),
  ...patch(9, 'Organ', null, null),
  '$Group 1', '   Text Front', '   $$ChanList 1 2 3 4', '',
  '$MacroDef 5', '   Text Go Dark', '',
  '! Magic Sheet Definitions', '$MagicSheet 7', '   Text Plan', '   $$Data Pen #ff484452 3 1 0', '',
  ...sym(1, -300, -50), ...sym(2, -300, 50), ...sym(3, 300, -50), ...sym(4, 300, 50), ...sym(9, 0, 200), ...sym(1, -300, 900),
  '   $$MSItem RoundRect', '   $$Data Pos -100 -400', '   $$Data Rect 0 0 200 100', '   $$Data Brush #ff0053af 1 0', '   $$Data Target 3 -1 1 ! Group',
  '     $$MSField ', '     $$Data Mode 4 ! Label', '',
  '   $$MSItem MacroButton', '   $$Data Text M', '   $$Data Pos 500 -400', '   $$Data Rect 0 0 200 100', '   $$Data FontAttr 30 0 0 0 36 ! HC T',
  '   $$Data Target 4 -1 5 ! Macro', '     $$MSField ', '     $$Data Mode 4 ! Label', '     $$Data FontAttr 40 0 0 0 132 ! HC VC', '',
  '   $$MSItem Group', '   $$Data Pos 100 400', '   $$Data Rect 0 0 300 50', '   $$MSChildren ',
  '     $$MSChild Pipe', '     $$Data Pos 0 30', '     $$Data Rect 0 0 300 0', '     $$Data Pen #ff484452 3 1 0', '     $$Data Vert 0 0', '     $$Data Vert 300 0',
  '     $$MSChild Symbol', '     $$Data Pos 0 0', '     $$Data Rect 0 0 20 20', '     $$Data Target 20 -1 3 ! Manual', '   $$MSEndChildren ', '',
  '$MagicSheet 8', '   Text Plan v2', '',
  ...sym(1, 0, 0),
].join('\r\n');

test('reads channels, names and magic sheets', () => {
  const e = readEos(ASC);
  assert.equal(e.title, 'Test Hall');
  assert.deepEqual(Object.keys(e.channels).sort(), ['1', '2', '3', '4', '9']);
  assert.deepEqual(e.channels['2'].pos, [-3, -2, 6]);
  assert.equal(e.channels['9'].pos, null);
  assert.equal(e.names.group['1'], 'Front');
  assert.equal(e.names.macro['5'], 'Go Dark');
  assert.equal(e.names.chanLabels['9'], 'Organ');
  assert.deepEqual(e.sheets.map(s => [s.number, s.label]), [['7', 'Plan'], ['8', 'Plan v2']]);
  const ms = e.sheets[0];
  assert.equal(ms.items.length, 9);
  assert.equal(ms.items.at(-1).children.length, 2);
  assert.deepEqual(targetOf(ms.items[6]), { code: 3, id: '1', kind: 'group' });
  assert.deepEqual(targetOf({ data: { Target: '2 6 6/1 ! Cue' } }), { code: 2, id: '6/1', kind: 'cue' });
});

test('symbols carry their group offset; the sheet draws as SVG with target names', () => {
  const e = readEos(ASC), ms = e.sheets[0];
  const syms = sheetSymbols(ms);
  assert.equal(syms.length, 7);
  assert.deepEqual(syms.find(s => s.chan === '9'), { chan: '9', x: 0, y: 200, rot: 0 });
  assert.ok(syms.some(s => s.chan === '3' && s.x === 110 && s.y === 410));
  const svg = sheetSvg(ms, e.names);
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="/);
  assert.match(svg, />Front</);
  assert.match(svg, />Go Dark</);
  assert.match(svg, />M</);
  assert.match(svg, /data-chan="9"/);
  assert.ok(!/stroke="[^"]*"[^>]*stroke="/.test(svg.replace(/<g[^>]*>/g, '')), 'one stroke per element');
  assert.ok(!sheetSvg(ms, e.names, { background: false }).includes('fill="#0b0e12"'));
  const list = sheetList(e);
  assert.equal(list[0].symbols, 7);
  assert.deepEqual(list[0].targets, { chan: 7, group: 1, macro: 1 });
});

test('Augment3d beams: zero points straight down, x turns it upstage', () => {
  const d0 = beamDir([0, 0, 0]);
  near(d0[0], 0, 1e-9); near(d0[1], 0, 1e-9); near(d0[2], -1, 1e-9);
  const d = beamDir([30, 0, 0]);
  near(d[1], 0.5, 1e-9); near(d[2], -Math.sqrt(3) / 2, 1e-9);
  const { fixtures, missing } = augmentFixtures(readEos(ASC));
  assert.deepEqual(missing, ['9']);
  const f1 = fixtures.find(f => f.id === '1');
  near(f1.pos[0], -3 * FT, 0.01); near(f1.pos[1], 5 * FT, 0.01); near(f1.pos[2], 2 * FT, 0.01);
  assert.ok(f1.dir[2] < 0, 'aims upstage (-z)');
});

test('a room from Augment3d: vertical pipes, marks from focus, a valid spec', () => {
  const r = roomFromEos(readEos(ASC), { name: 'Hall', spaceId: 'hall' });
  const sp = r.spec.spaces[0];
  assert.deepEqual(sp.positions.map(p => [p.id, p.axis]), [['L1', 'y'], ['R1', 'y']]);
  near(sp.positions[1].x - sp.positions[0].x, 6 * FT, 0.02);
  assert.equal(r.spec.fixtures.length, 4);
  assert.ok(r.spec.fixtures.every(f => f.position && f.aim?.area));
  assert.deepEqual(sp.areas.map(a => a.name).sort(), ['Front Left', 'Front Right']);
  assert.ok(!sp.underlay);
  assert.ok(r.notes.some(n => /1 channels with no Augment3d position/.test(n)));
  assert.deepEqual(roomProblems(r.spec), []);
});

test('fitSheet: recovers scale, turn and move, and drops a stray pair', () => {
  const t = { scale: 0.05, rot: 20, x: 3, z: -4 };
  const pts = [[0, 0], [100, 0], [0, 100], [250, 80], [-60, 140]];
  const pairs = pts.map(p => [p, applyFit(t, p)]);
  const f = fitSheet(pairs);
  near(f.scale, 0.05, 1e-9); near(f.rot, 20, 1e-6); near(f.x, 3, 1e-6); near(f.z, -4, 1e-6); near(f.rms, 0, 1e-9);
  const bad = fitSheet([...pairs, [[50, 50], [40, 40], 'stray']]);
  assert.deepEqual(bad.dropped, ['stray']);
  near(bad.scale, 0.05, 1e-9);
  assert.equal(fitSheet([[[0, 0], [1, 1]]]), null);
  assert.equal(fitSheet([[[0, 0], [1, 1]], [[0, 0], [2, 2]]]), null);
});

test('symbolPairs: a pipe column fits as one point; a channel drawn twice keeps the symbol by its pipe', () => {
  const syms = sheetSymbols(readEos(ASC).sheets[0]);
  const pairs = symbolPairs(syms, { 1: [-10, 5], 2: [-10, 5], 3: [10, 5], 4: [10, 5] });
  assert.deepEqual(pairs.map(p => [p[0], p[1], p[2]]), [[[-300, 0], [-10, 5], '2+1'], [[300, 0], [10, 5], '4+3']]);
});

test('a room with its magic sheet: fitted underlay, channels only the sheet shows placed from it', () => {
  const e = readEos(ASC);
  const r = roomFromEos(e, { spaceId: 'hall', sheet: 7 });
  const sp = r.spec.spaces[0], ul = sp.underlay, P = Object.fromEntries(sp.positions.map(p => [p.id, p]));
  assert.equal(ul.sheet, '7');
  assert.match(ul.svg, /^<svg /);
  assert.equal(ul.symbols.length, 7);
  near(ul.scale, (6 * FT) / 600, 1e-4); near(ul.rot, 0, 0.01);
  const f9 = r.spec.fixtures.find(f => f.id === '9');
  assert.ok(f9 && Array.isArray(f9.pos));
  near(f9.pos[0], (P.L1.x + P.R1.x) / 2, 0.02);
  near(f9.pos[2], P.L1.z + 200 * ul.scale, 0.02);
  assert.ok(r.notes.some(n => /placed from magic sheet 7, height guessed \(9\)/.test(n)));
  assert.ok(!r.notes.some(n => /no Augment3d position/.test(n)));
  assert.deepEqual(roomProblems(r.spec), []);
  // The pack ignores the underlay.
  const p = packFiles(r.spec);
  assert.ok(p.rig && !JSON.stringify(JSON.parse(p.rig)).includes('<svg'));
  assert.ok(roomFromEos(e, { sheet: 99 }).notes.some(n => /magic sheet 99: not in the show/.test(n)));
});

test('editor underlay: load, span the space, fit to the rig, SVG files, clear', () => {
  const { sheets, best } = eosSheets(ASC);
  assert.equal(best, '7');
  assert.deepEqual(sheets.map(s => s.symbols), [7, 1]);
  const r = roomFromEosText(ASC);
  assert.equal(r.spec.spaces[0].underlay.sheet, '7');
  const spec = normalize(roomFromEos(readEos(ASC), { spaceId: 'hall' }).spec);
  const ul = underlayFromEos(spec, 'hall', readEos(ASC), '7');
  near(ul.viewBox[2] * ul.scale, spec.spaces[0].width, 1e-6);
  const f = fitUnderlay(spec, 'hall', placed(spec).fixtures);
  assert.equal(typeof f, 'object');
  near(spec.spaces[0].underlay.scale, (6 * FT) / 600, 1e-4);
  assert.equal(fitUnderlay(spec, 'nope', {}), 'no underlay');
  const svgUl = underlayFromSvg(spec, 'hall', 'plan.svg', '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect/></svg>');
  assert.deepEqual(svgUl.viewBox, [0, 0, 400, 300]);
  assert.equal(fitUnderlay(spec, 'hall', placed(spec).fixtures), 'no channel symbols on this drawing');
  assert.equal(underlayFromSvg(spec, 'hall', 'x.svg', 'not svg'), null);
  // An edited copy of the exported sheet: same extent keeps the fit, data-chan symbols kept for FIT.
  const ul2 = underlayFromEos(spec, 'hall', readEos(ASC), '7');
  fitUnderlay(spec, 'hall', placed(spec).fixtures);
  const fitted = { ...spec.spaces[0].underlay };
  const clean = fitted.svg.replace(/<g data-ms="symbol"(?! data-chan)[\s\S]*?<\/g>/g, '');
  const back = underlayFromSvg(spec, 'hall', 'clean.svg', clean);
  assert.deepEqual([back.scale, back.rot, back.x, back.z], [fitted.scale, fitted.rot, fitted.x, fitted.z]);
  assert.deepEqual(back.symbols.map(s => s[0]).sort(), ul2.symbols.map(s => s[0]).sort());
  assert.deepEqual(back.symbols.slice().sort(), ul2.symbols.slice().sort());
  assert.equal(typeof fitUnderlay(spec, 'hall', placed(spec).fixtures), 'object');
  assert.ok(setUnderlay(spec, 'hall', { svg: '<svg/>', viewBox: [10, 10, 50, 50], scale: 2, rot: 0, x: 0, z: 0 }).scale === 2);
  clearUnderlay(spec, 'hall');
  assert.ok(!spec.spaces[0].underlay);
  assert.equal(sheetUnderlay(readEos(ASC), '42'), null);
});

test('eos.js stays browser-safe', () => {
  const js = fs.readFileSync(path.join(here, '../tools/room/eos.js'), 'utf8');
  for (const m of js.matchAll(/from\s+'([^']+)'/g)) assert.ok(!m[1].startsWith('node:') && !m[1].includes('src/'), `eos.js imports ${m[1]}`);
  assert.ok(!/\bBuffer\b|\brequire\(/.test(js));
});

test('eos-import CLI: list, SVG per sheet with an index, room spec', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-eos-'));
  const asc = path.join(dir, 'show.asc');
  fs.writeFileSync(asc, ASC);
  const cli = path.join(here, '../tools/room/eos-import.js');
  const run = (...a) => spawnSync(process.execPath, [cli, asc, ...a], { encoding: 'utf8' });
  const l = run('--list');
  assert.equal(l.status, 0, l.stderr);
  assert.match(l.stdout, /5 channels, 4 with Augment3d positions, 2 magic sheets/);
  assert.match(l.stdout, /8\s+Plan v2 .*\(like MS 7\)/);
  const s = run(`--svg=${path.join(dir, 'ms')}`);
  assert.equal(s.status, 0, s.stderr);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'ms')).sort(), ['index.html', 'ms-7.svg', 'ms-8.svg']);
  assert.match(fs.readFileSync(path.join(dir, 'ms', 'index.html'), 'utf8'), /MS 8<\/b> Plan v2 <i>like MS 7<\/i>/);
  const out = path.join(dir, 'hall.room.json');
  const r = run(`--room=${out}`, '--name=Hall', '--space=hall');
  assert.equal(r.status, 0, r.stderr);
  const spec = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(spec.spaces[0].underlay.sheet, '7');
  assert.deepEqual(roomProblems(spec), []);
  assert.equal(run('--room=' + out, '--sheet=99').status, 1);
  assert.equal(spawnSync(process.execPath, [cli], { encoding: 'utf8' }).status, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});
