#!/usr/bin/env node
// QLX headless look playback: one show file, RossTalk and closures in, sACN out. No panel, no web server.
// This is milestone 1: enough to retire a CueServer for one space.
//
//   node src/look/headless.js --show=examples/sample-show.qlx.json
//   node src/look/headless.js --show=... --check          check the file and exit (0 = runnable)
//
// Options: --rosstalk=7788 (0 = off), --closures=7789 (0 = off), --unicast=10.x.x.x, --iface=10.x.x.x,
// --no-sacn, --state=file (default <show>.state.json; restored at start), --log=file (default <show>.log.jsonl,
// one line per trigger). SIGHUP reloads the show file; looks that are up stay up if they still exist.
//
// --cli: a command line on this terminal (milestone 2). EDIT types into the programmer, RUN into MANUAL; RECORD,
// UPDATE and the other show edits save the show file. Group and palette edits need the shared Setup PIN: give it with
// --setup-pin=nnnn (or QLX_SETUP_PIN), then UNLOCK nnnn on the command line; LOCK locks it again.
import fs from 'node:fs';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { loadShowFile, writeJsonAtomic, readJson } from './showfile.js';
import { LookEngine } from './engine.js';
import { allFrames, SacnOutput } from './output.js';
import { handleRossTalkLine, handleClosureInput } from './triggers.js';
import { startRossTalk, startClosureUdp } from '../inputs.js';
import { CommandLine } from './cli/commandline.js';

const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [a, true]; }));
if (!args.show) { console.error('Usage: node src/look/headless.js --show=path/to/show.qlx.json [--check]'); process.exit(2); }

let loaded;
try { loaded = loadShowFile(args.show); }
catch (e) { console.error(e.message); process.exit(1); }
for (const w of loaded.warnings) console.warn(`warning: ${w}`);
const { show, doc } = loaded;
const counts = ['spaces', 'fixtures', 'groups', 'presets', 'looks', 'overlays'].map(k => `${Object.keys(show[k]).length} ${k}`).join(', ');
if (args.check) { console.log(`${args.show}: OK (${counts})`); process.exit(0); }

const stateFile = args.state || args.show.replace(/(\.qlx)?\.json$/i, '') + '.state.json';
const logFile = args.log || args.show.replace(/(\.qlx)?\.json$/i, '') + '.log.jsonl';
const logStream = fs.createWriteStream(logFile, { flags: 'a' });

const engine = new LookEngine(show, {
  doc,
  onLog: e => {
    logStream.write(JSON.stringify({ ...e, at: new Date(e.at).toISOString() }) + '\n');
    if (!(args.cli && e.by === 'cli')) console.log(`${new Date(e.at).toISOString()} ${e.ok ? 'OK ' : 'NO '} ${e.input} (${e.by}) ${e.message || ''}`);
  },
  // Every accepted edit is saved at once (temp file, then rename), so the file in git is the show.
  onShowChange: (d, warnings) => {
    try { writeJsonAtomic(args.show, d); warnings.forEach(w => console.warn(`warning: ${w}`)); }
    catch (e) { console.error(`Show not saved: ${e.message}`); }
    if (out) out.show = engine.show;
  },
});
const saved = readJson(stateFile);
if (saved && engine.loadState(saved)) console.log(`Resumed state from ${stateFile}`);

let savedSeq = engine.runtime.seq;
const saveState = () => { if (engine.runtime.seq !== savedSeq) { savedSeq = engine.runtime.seq; try { writeJsonAtomic(stateFile, engine.state()); } catch (e) { console.error(`state: ${e.message}`); } } };

const out = args['no-sacn'] ? null : new SacnOutput({ show, frame: () => { const now = engine.now(); engine.tick(now); return allFrames(engine.show, engine.resolved(now)); }, unicast: args.unicast || null, iface: args.iface, onError: e => console.error(`sACN: ${e.message}`) });
out?.start();
const housekeeping = setInterval(() => { if (!out) engine.tick(); saveState(); }, 500);

const health = {};
const onError = (what, e) => console.error(`${what}: ${e.message}`);
const rtPort = args.rosstalk === undefined ? 7788 : +args.rosstalk;
const ccPort = args.closures === undefined ? 7789 : +args.closures;
const rt = rtPort ? startRossTalk(cmd => handleRossTalkLine(engine, cmd.text, cmd.by), onError, rtPort, health) : null;
const cc = ccPort ? startClosureUdp(cmd => handleClosureInput(engine, cmd.n, cmd.state, cmd.by), onError, ccPort, health) : null;

process.on('SIGHUP', () => {
  try {
    const r = loadShowFile(args.show);
    r.warnings.forEach(w => console.warn(`warning: ${w}`));
    engine.setShow(r.show);
    engine.doc = r.doc;
    if (out) out.show = r.show;
    console.log(`Reloaded ${args.show}`);
  } catch (e) { console.error(`Reload refused, still running the old show:\n${e.message}`); }
});
// ---- the terminal command line ----
let rl = null;
if (args.cli) {
  const pin = String(args['setup-pin'] ?? process.env.QLX_SETUP_PIN ?? '');
  let unlocked = false;
  const cl = new CommandLine({ engine, mode: 'edit', by: 'cli', setup: () => unlocked });
  rl = readline.createInterface({ input: process.stdin, output: process.stdout, historySize: 100 });
  const prompt = () => { rl.setPrompt(`${cl.bar().text}${unlocked ? ' \u00b7 SETUP' : ''}> `); rl.prompt(); };
  rl.on('line', line => {
    const w = line.trim().split(/\s+/);
    const u = w[0]?.toUpperCase();
    if (u === 'EDIT' || u === 'RUN') { cl.setMode(u.toLowerCase()); return prompt(); }
    if (u === 'LOCK') { unlocked = false; console.log('LOCKED'); return prompt(); }
    if (u === 'UNLOCK') {
      const a = Buffer.from(String(w[1] ?? '')), b = Buffer.from(pin);
      unlocked = !!pin && a.length === b.length && crypto.timingSafeEqual(a, b);
      console.log(unlocked ? 'SETUP UNLOCKED' : pin ? 'WRONG PIN' : 'NO SETUP PIN SET (--setup-pin)');
      return prompt();
    }
    const r = cl.enter(line);
    if (r.recall != null) { prompt(); if (r.recall) rl.write(r.recall); return; }
    if (r.echo && r.echo.toUpperCase() !== line.trim().toUpperCase() && r.echo !== r.message) console.log(`  ${r.echo}`);
    console.log(`${r.ok ? '' : '! '}${r.message ?? ''}`);
    if (r.ask) for (const a of r.ask.answers) console.log(`    ${a.label}: ${a.line}`);
    prompt();
  });
  rl.on('close', () => stop());
  setTimeout(prompt, 50);
}

const stop = () => { clearInterval(housekeeping); saveState(); rt?.close(); cc?.close(); out?.close(); logStream.end(); setTimeout(() => process.exit(0), 200); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

const unis = Object.values(show.spaces).flatMap(S => Object.keys(S.universes)).join(', ');
console.log(`QLX headless: ${show.name} (${counts})`);
console.log(`  RossTalk TCP ${rtPort || 'off'}, closures UDP ${ccPort || 'off'}, sACN ${out ? `universes ${unis} at ${show.output.rateHz} Hz` : 'off'}`);
console.log(`  state ${stateFile}, trigger log ${logFile}`);
