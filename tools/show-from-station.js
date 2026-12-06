#!/usr/bin/env node
// Make a QLX look-engine show file from a station file, so a space can run headless today.
//   node tools/show-from-station.js --station=<id> [--space=a,b] [--out=show.qlx.json]
// Prints what it could not carry over, then checks the result the same way the headless runner does.
import fs from 'node:fs';
import { loadStations } from '../src/stations.js';
import { showFromStation } from '../src/look/import-station.js';
import { loadShow } from '../src/look/show.js';
import { writeJsonAtomic } from '../src/look/showfile.js';

const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [a, true]; }));
const config = args.config ? JSON.parse(fs.readFileSync(args.config, 'utf8')) : loadStations(process.cwd(), args.station || null)[0]?.config;
if (!config) { console.error('Usage: node tools/show-from-station.js --station=<id> | --config=<station.json> [--space=a,b] [--out=file]'); process.exit(2); }
const { show, report } = showFromStation(config, { spaces: args.space ? String(args.space).split(',') : null });
const r = loadShow(show);
for (const l of report) console.error(`note: ${l}`);
for (const w of r.warnings) console.error(`warning: ${w}`);
for (const e of r.errors) console.error(`error: ${e}`);
console.error(`${Object.keys(show.spaces).length} spaces, ${Object.keys(show.fixtures).length} fixtures, ${Object.keys(show.looks).length} looks, ${Object.keys(show.overlays).length} overlays; ${r.errors.length} errors, ${r.warnings.length} warnings`);
if (args.out) { writeJsonAtomic(args.out, show); console.error(`Wrote ${args.out}`); }
else process.stdout.write(JSON.stringify(show, null, 2) + '\n');
process.exit(r.errors.length ? 1 : 0);
