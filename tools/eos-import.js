#!/usr/bin/env node
// Eos ASCII show importer.
//
// Reads an ETC Eos "USITT ASCII" export (File > Export > ASCII on the console) and a small map file that
// says which cue becomes which controller look and which effect becomes which hit, then rewrites one space of a
// station file with the real patch, groups, looks and chases. Rerun it whenever the show changes:
//
//   node tools/eos-import.js <show.asc>                    dry run: prints what it would change
//   node tools/eos-import.js <show.asc> --write            writes the station file and the report
//   node tools/eos-import.js <show.asc> --map stations/<id>/eos.map.json --write
//
// The map file (config/eos/<station>.map.json) is the part people edit. The report
// (config/eos/<station>.report.md) lists every labelled cue, the cues whose label doesn't say which
// look it is, and anything the importer had to skip.
//
// How a cue becomes a look: intensity comes from the cue's tracked levels (Eos writes every channel's
// level in every cue). Other parameters track through the cue list in cue order, starting from each
// fixture's home value, and palette or preset references are looked up. Each fixture is then rendered
// to DMX through its personality, so a look is a plain list of DMX addresses and levels. Fixtures with
// virtual intensity get their colour emitters scaled by the intensity, as the console does.
// Not carried over: dimmer curves, fan curves, and effects inside looks (effects become hits instead).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stationFile, stationDir, defaultStation } from '../src/stations.js';
import { parseShow, buildSpace, reportMarkdown } from '../src/eos-ascii.js';
// The reader itself lives in src/eos-ascii.js (the look server's IMPORT uses it too); re-exported for the tests.
export { parseShow, makeRenderer, buildSpace, spec, toChannels, reportMarkdown } from '../src/eos-ascii.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------- command line

export function importShow({ showPath, mapPath, stationPath }) {
  const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
  stationPath ||= stationFile(ROOT, map.station);
  // The station profile names its map relative to its own folder, so a station folder can move or be forked.
  map._path = path.relative(path.dirname(stationPath), mapPath).split(path.sep).join('/');
  const station = JSON.parse(fs.readFileSync(stationPath, 'utf8'));
  const show = parseShow(fs.readFileSync(showPath, 'utf8'));
  const idx = station.spaces.findIndex(s => s.id === map.space);
  if (idx < 0) throw new Error(`No space "${map.space}" in the station file`);
  const { space, report } = buildSpace(show, map, station.spaces[idx]);
  station.spaces[idx] = space;
  // Triggers and starting looks follow the map, so the switcher macros keep working.
  if (map.triggers) for (const [kind, t] of Object.entries(map.triggers)) station.triggers[kind] = { ...station.triggers[kind], ...t };
  for (const [kind, names] of Object.entries(map.removeTriggers || {})) for (const n of names) delete station.triggers[kind]?.[n];
  if (map.simulationLook && station.simulation?.looks) station.simulation.looks[map.space] = map.simulationLook;
  // Any input still pointing at a look or hit the import removed is reported, so nothing fails silently.
  for (const [kind, table] of Object.entries(station.triggers || {})) {
    if (!table || typeof table !== 'object') continue;
    for (const [k, t] of Object.entries(table)) {
      for (const a of [t, t?.onOpen]) if (a?.space === map.space && ((a.look && !space.looks[a.look]) || (a.chase && !space.chases[a.chase]))) report.skipped.push(`Trigger ${kind} "${k}" points at ${a.look ? `look "${a.look}"` : `hit "${a.chase}"`}, which the import doesn't make. Fix it in the map's triggers.`);
    }
  }
  return { station, show, space, report, map };
}

function main(argv) {
  const args = argv.slice(2);
  const showPath = args.find(a => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.match(/^--(map|station)$/));
  const opt = n => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : null; };
  if (!showPath) {
    console.error('Usage: node tools/eos-import.js <show.asc> [--map stations/<id>/eos.map.json] [--station stations/<id>/station.json] [--write]');
    return 2;
  }
  const dflt = defaultStation(ROOT);
  const mapPath = path.resolve(opt('map') || (dflt ? path.join(stationDir(ROOT, dflt), 'eos.map.json') : 'eos.map.json'));
  const { station, show, space, report, map } = importShow({ showPath, mapPath, stationPath: opt('station') });
  const stationPath = opt('station') || stationFile(ROOT, map.station);
  // The report lists the show's patch and cue labels, so it stays beside the map and out of git.
  const reportPath = path.join(path.dirname(mapPath), 'eos.report.md');
  console.log(`${show.title}: ${Object.keys(show.patch).length} patched channels, ${Object.keys(show.lists).length} cue lists, ${Object.values(show.lists).reduce((n, l) => n + l.cues.length, 0)} cues, ${Object.keys(show.effects).length} effects.`);
  console.log(`Space "${map.space}": universes ${Object.keys(space.universes).join(', ')}; ${Object.keys(space.groups).length} groups; looks ${Object.keys(space.looks).join(', ')}; hits ${space.hits.join(', ')}.`);
  console.log(`${report.unclear.length} labelled cues not mapped (see the report).`);
  if (report.palettes && Object.keys(report.palettes).length) console.log(`Palettes: ${Object.entries(report.palettes).map(([k, n]) => `${n} ${k.toUpperCase()}`).join(', ')} (focus and beam palettes left out).`);
  if (report.workLights.length) console.log(`Work lights up in ${report.workLights.length} cue${report.workLights.length > 1 ? 's' : ''} (held off by the controller, levels kept; see the report): ${report.workLights.map(w => w.name).join(', ')}.`);
  if (report.warnings.length) console.log(`Warnings: ${report.warnings.join('; ')}`);
  if (args.includes('--write')) {
    fs.writeFileSync(stationPath, JSON.stringify(station, null, 2) + '\n');
    fs.writeFileSync(reportPath, reportMarkdown(show, report, map));
    console.log(`Wrote ${path.relative(ROOT, stationPath)} and ${path.relative(ROOT, reportPath)}.`);
  } else console.log('Dry run. Add --write to save.');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv);
