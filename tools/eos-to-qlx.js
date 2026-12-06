#!/usr/bin/env node
// Make a QLX look-engine show from an Eos CSV export (File > Export > CSV, "full" with levels, or patch only).
//   node tools/eos-to-qlx.js <export.csv> [--ascii=<export.asc>] [--map=stations/<id>/eos-qlx.map.json] [--out=show.qlx.json] [--report=report.md]
// --ascii: the same show's USITT ASCII export (File > Export > ASCII). It gives every fixture type's DMX layout and
// CCT range (taking precedence over the map's layouts) and the effect steps the map's hits are built from.
// The map file holds what the export cannot say: the space and its universes, known DMX layouts (a station's
// fixtureTypes from an earlier USITT ASCII import), CCT ranges, patch changes made since the export, the work-light
// group, per-list base/overlay choices and RossTalk/GPI triggers by Eos cue. Prints the report, then checks the
// show the same way the headless runner does.
import fs from 'node:fs';
import path from 'node:path';
import { readEosCsv } from '../src/look/eos/model.js';
import { eosToQlx } from '../src/look/eos/convert.js';
import { applyTriggers, reportMarkdown } from '../src/look/eos/extras.js';
import { loadShow } from '../src/look/show.js';
import { writeJsonAtomic } from '../src/look/showfile.js';
import { asciiLayouts, hitsToFx } from '../src/look/eos/ascii.js';
import { parseShow } from './eos-import.js';

const argv = process.argv.slice(2);
const args = Object.fromEntries(argv.filter(a => a.startsWith('--')).map(a => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return [m[1], m[2] ?? true]; }));
const file = argv.find(a => !a.startsWith('--'));
if (!file) { console.error('Usage: node tools/eos-to-qlx.js <export.csv> [--ascii=file] [--map=file] [--out=file] [--report=file]'); process.exit(2); }

const map = args.map ? JSON.parse(fs.readFileSync(args.map, 'utf8')) : {};
const rel = p => path.resolve(args.map ? path.dirname(args.map) : '.', p);
// Known layouts: a station file's fixtureTypes (keyed by Eos model name), plus any the map lists itself.
const layouts = { ...(map.layouts || {}) };
for (const ref of [].concat(map.layoutsFrom || [])) {
  const st = JSON.parse(fs.readFileSync(rel(ref.station), 'utf8'));
  const S = (st.spaces || []).find(s => s.id === (ref.space || 'main'));
  for (const t of Object.values(S?.fixtureTypes || {})) layouts[t.model] ||= { footprint: t.footprint, params: t.params, source: `known personality (${path.basename(ref.station)}, ${ref.note || 'earlier ASCII export'})` };
}
const ascii = typeof args.ascii === 'string' ? parseShow(fs.readFileSync(args.ascii, 'utf8')) : null;
if (ascii) Object.assign(layouts, asciiLayouts(ascii, `USITT ASCII export (${path.basename(args.ascii)})`));
const model = readEosCsv(fs.readFileSync(file, 'utf8'));
const { doc, report } = eosToQlx(model, { ...map, layouts, fileName: path.basename(file) });
if (ascii) {
  doc.source.ascii = path.basename(args.ascii);
  hitsToFx(doc, report, ascii, map.hits || {}, { space: map.space || 'main' });
  report.unmapped = report.unmapped.map(u => u
    .replace(/^Effects: the CSV export holds effect names but not their steps or settings, so /, 'Effects inside cues are not carried (only the map\'s hits become FX), so ')
    .replace(/^Macros: (\d+) macros \(labels only in the export, no contents\), not carried/, 'Macros: $1 macros not carried; the map\'s triggers stand in for the ones RossTalk fires (checked against the macro contents in the ASCII export)'));
} else if (map.hits && Object.keys(map.hits).length) report.unmapped.push(`Hits (${Object.keys(map.hits).join(', ')}): need the ASCII export (--ascii) for the effect steps; not carried`);
applyTriggers(doc, report, map.triggers || {});
const r = loadShow(doc);
report.check = { errors: r.errors, warnings: r.warnings };
const md = reportMarkdown(doc, report, { file: path.basename(file), map: args.map || null });
if (args.report) fs.writeFileSync(args.report, md);
else console.error(md);
for (const e of r.errors) console.error(`error: ${e}`);
console.error(`${Object.keys(doc.fixtures).length} fixtures, ${Object.keys(doc.groups).length} groups, ${Object.keys(doc.presets).length} presets, ${Object.keys(doc.looks).length} looks, ${Object.keys(doc.overlays).length} overlays; ${r.errors.length} errors, ${r.warnings.length} warnings`);
if (args.out) { writeJsonAtomic(args.out, doc); console.error(`Wrote ${args.out}`); }
process.exit(r.errors.length ? 1 : 0);
