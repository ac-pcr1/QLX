#!/usr/bin/env node
// QLX look server (milestone 4): the look engine with its web UI. One show file; RossTalk, closures and OSC in;
// sACN and TSL tally out; the panel over HTTP and a WebSocket live feed.
//
//   node src/look/server.js --show=examples/sample-show.qlx.json [--port=8080]
//   node src/look/server.js                      shows/show.qlx.json (empty the first time; the web UI offers the demos)
//   node src/look/server.js --show=demo:film-set   a fresh copy of examples/film-set.qlx.json in shows/
//   node src/look/server.js --station=<id>       stations/<id>/show.qlx.json, made from station.json the first time
//   node src/look/server.js --data=/data/kgo     <dir>/show.qlx.json (Docker): the station is --station, else LX_STATION
//
// Every button on the panel sends one of the typed commands in commands.js (POST /api/command), and the command
// line sends text through the same parser as the terminal CLI (POST /api/cmd), so a button, a typed line, a
// RossTalk verb and an OSC message all land as the same command in the same trigger log.
//
// Options: --port=8080 --host=, --rosstalk=7788 --closures=7789 --osc=8000 (0 = off), --no-sacn, --unicast=ip[,ip@1+2,ip@3-6] (one or more receivers, each all universes or only those after @), --iface=,
// --no-tsl, --no-sacn-monitor (or --sacn-monitor with --no-sacn), --no-viewer, --viewer-pack=dir, --state=file, --log=file, --setup-pin=nnnn (or QLX_SETUP_PIN), --setup-timeout=30 (minutes),
// --https-port=8443, --no-https, --cert=file --key=file (own certificate), --tls-dir=dir (default ~/QLX/tls), --version.
//
// The Setup PIN guards the Setup pages only (AC, Dec 6): config, triggers, TSL, universes and patch. Looks,
// overlays, FX, groups, palettes, playback and typing levels never ask for it. With no --setup-pin, the first
// unlock sets one and it is kept hashed beside the show (<show>.access.json, not in the show file).
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { loadShowFile, writeJsonAtomic, readJson } from './showfile.js';
import { loadShow } from './show.js';
import { LookEngine } from './engine.js';
import { allFrames, SacnOutput } from './output.js';
import { handleRossTalkLine, handleClosureInput, execAll } from './triggers.js';
import { startRossTalk, startClosureUdp } from '../inputs.js';
import { CommandLine } from './cli/commandline.js';
import { printCommand } from './cli/print.js';
import { parse } from './cli/parse.js';
import { cheatSheetHtml, commandCatalog, commandCatalogCsv, helpFor, TOPICS, KEYS, SHORT } from './cli/help.js';
import { PLAYBACK_OPS, needsSetup, FIELD_KINDS, SECTION } from './commands.js';
import { spaceSwatches, swatch } from './swatch.js';
import { gamut } from './profile.js';
import { decodeOsc, oscRequest } from './osc.js';
import { WsHub } from '../ws.js';
import { SacnMonitor } from '../sacn-monitor.js';
import { viewerPackDir, viewerPackInfo, VIEWER_PACK_FILES } from './viewer-pack.js';
import { liveFixtures } from './live.js';
import { boxTls, fileTls } from '../tls.js';
import { TslOut, umdFor } from '../tsl.js';
import { stationFile, stationDir, defaultStation } from '../stations.js';
import { showFromStation } from './import-station.js';
import { readImport, mergeShow, review, SECTIONS } from './importers.js';
import { keyCommand, companionSheet } from './deck.js';
import { VERSION, buildInfo, updateWatcher } from '../version.js';
import { rawValues } from './program.js';
import { PARAMS, classOf, rangeOf } from './params.js';
import { entryValue, resolveSpace } from './resolve.js';
import { listDemos, readDemo, emptyShow, isEmptyShow, prepareDemoShow, wizardShow, SHOW_KINDS } from './demos.js';
import { inspectShowMode, profileCatalog, resolveQlxProfileBin } from './qlx-profile.js';
import { applyPatch, resolveQlxPatchBin, reviewPatch } from './qlx-patch.js';
import { APP_SETTINGS, appSettingsFrom, appSettingsEdit } from './app-settings.js';
import { openTriggerLog, logCsv } from './log-file.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC = path.join(ROOT, 'public');
// Download names carry the date and the time (this computer's clock), so a new copy doesn't land on an old one.
const stamp = (d = new Date()) => { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; };

export function parseArgs(argv) {
  return Object.fromEntries(argv.map(a => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [a, true]; }));
}

// The show file for a station profile: stations/<id>/show.qlx.json, imported from its station.json the first time.
// With dir (--data, as in Docker), it lives there instead: <dir>/show.qlx.json, with its state, log and PIN beside it,
// so the image stays read-only and a redeploy keeps the show.
export function stationShow(id, { log = console.log, dir = null } = {}) {
  const file = path.join(dir || stationDir(ROOT, id), 'show.qlx.json');
  if (fs.existsSync(file)) return file;
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const config = JSON.parse(fs.readFileSync(stationFile(ROOT, id), 'utf8'));
  const { show, report } = showFromStation(config);
  const r = loadShow(show);
  if (r.errors.length) throw new Error(`Station ${id} doesn't import cleanly:\n${r.errors.join('\n')}`);
  report.forEach(l => log(`import note: ${l}`));
  writeJsonAtomic(file, show);
  log(`Made ${path.relative(ROOT, file)} from station ${id}`);
  return file;
}

// Start a look server. Returns { server, engine, close(), port } once it is listening. Tests call this directly.
export async function startLookServer(opts = {}) {
  const log = opts.quiet ? () => {} : console.log;
  const warn = opts.quiet ? () => {} : console.warn;
  const station = opts.station ?? (opts.data ? defaultStation(ROOT) : null);
  // --show=demo:<name> runs a fresh copy of a demo. With no show at all, QLX starts on shows/show.qlx.json, made empty
  // the first time; the web UI then offers the demos or an empty show (firstStart).
  const shows = opts.shows || path.join(ROOT, 'shows');
  const demoArg = typeof opts.show === 'string' && /^demo:/i.test(opts.show) ? opts.show.slice(5) : null;
  const noShowArg = !opts.show && station == null;
  let showPath = demoArg != null ? prepareDemoShow(demoArg, { into: opts.data || shows, dir: opts.examples, log })
    : opts.show || (station != null ? stationShow(String(station), { log, dir: opts.data || null }) : null);
  if (noShowArg) {
    showPath = path.join(shows, 'show.qlx.json');
    if (!fs.existsSync(showPath)) { fs.mkdirSync(shows, { recursive: true }); writeJsonAtomic(showPath, emptyShow({ firstStart: true })); log(`No show given: started an empty show at ${showPath}`); }
  }
  const loaded = loadShowFile(showPath);
  loaded.warnings.forEach(w => warn(`warning: ${w}`));
  let warnings = loaded.warnings;
  const base = showPath.replace(/(\.qlx)?\.json$/i, '');
  const stateFile = opts.state || `${base}.state.json`;
  const logFile = opts.log || `${base}.log.jsonl`;
  const accessFile = `${base}.access.json`;
  const settingsFile = `${base}.settings.json`;
  let appSettings = appSettingsFrom(readJson(settingsFile));
  const triggerLog = opts.log === false ? null : openTriggerLog(logFile, { onError: e => warn(`Trigger log: ${e.message}`) });
  // Who sent the request a command came in on (DIAGNOSTICS > TRIGGER LOG > DETAIL). Inputs (OSC, RossTalk) have none.
  const requestWho = new AsyncLocalStorage();
  let hub = null, showSeq = 1;
  const instance = crypto.randomUUID();
  const libraryRevision = () => `${instance}:${showSeq}`;
  let tlsInfo = null, secure = null, tlsError = null;   // HTTPS (opts.https)
  // Show history: the show as it was before an edit (at most one copy a minute) and before every IMPORT and RESTORE,
  // in <show>.history/, newest 100 kept. RESTORE puts one back, keeping a copy of what it replaces.
  const histDir = `${base}.history`;
  // Show chip: vN is the revision at the last SAVE. Edits since then are pending, shown as +N (amber text).
  const revPath = `${base}.rev.json`;
  const loadedRev = readJson(revPath);
  let revInfo = loadedRev && Number.isInteger(loadedRev.rev) && Number.isInteger(loadedRev.saved) && loadedRev.rev >= loadedRev.saved ? loadedRev : { rev: 1, saved: 1 };
  const writeRev = () => { try { writeJsonAtomic(revPath, revInfo); } catch (e) { warn(`rev: ${e.message}`); } };
  const revFields = () => ({ rev: revInfo.saved, pending: Math.max(0, revInfo.rev - revInfo.saved) });
  let lastDoc = loaded.doc, lastSnap = 0;
  // A named version (SAVE AS) ends .named.qlx.json and is never pruned; the rest keep the newest 100.
  const snapshot = (doc, why = 'auto', named = false) => {
    if (!doc) return null;
    try {
      fs.mkdirSync(histDir, { recursive: true });
      const f = `${new Date().toISOString().replace(/[:.]/g, '-')}__${String(why).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'copy'}${named ? '.named' : ''}.qlx.json`;
      writeJsonAtomic(path.join(histDir, f), doc);
      lastSnap = Date.now();
      const all = fs.readdirSync(histDir).filter(x => x.endsWith('.qlx.json') && !x.endsWith('.named.qlx.json')).sort();
      for (const old of all.slice(0, Math.max(0, all.length - 100))) fs.unlinkSync(path.join(histDir, old));
      return f;
    } catch (e) { warn(`History copy not saved: ${e.message}`); return null; }
  };
  const histFile = f => (typeof f === 'string' && /^[\w.-]+\.qlx\.json$/.test(f) && fs.existsSync(path.join(histDir, f)) ? f : null);
  const listHistory = () => {
    let all = [];
    try { all = fs.readdirSync(histDir).filter(x => x.endsWith('.qlx.json')).sort().reverse(); } catch {}
    return all.map(f => {
      const named = f.endsWith('.named.qlx.json');
      const [stamp, why = ''] = f.replace(/(\.named)?\.qlx\.json$/, '').split('__');
      const iso = stamp.replace(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d+)Z$/, '$1T$2:$3:$4.$5Z');
      let size = 0; try { size = fs.statSync(path.join(histDir, f)).size; } catch {}
      return { file: f, at: Date.parse(iso) || null, why: why.replace(/-/g, ' '), size, ...(named ? { named: true } : {}) };
    });
  };
  // IMPORT: a file read and waiting for review (by id), kept 30 minutes, five at most.
  const imports = new Map();
  // Stream Deck dials: where each one points (deck:dial -> look index), until it is turned again.
  const dialPos = new Map();

  // Every change is written to the show file as it happens. ABOUT and SETUP > SHOW say when, and say so if it failed.
  let saveInfo = { at: (() => { try { return fs.statSync(showPath).mtime.toISOString(); } catch { return null; } })(), ok: true, message: null, ...revFields() };
  const engine = new LookEngine(loaded.show, {
    doc: loaded.doc,
    logContext: () => requestWho.getStore(),
    onLog: e => {
      triggerLog?.write(e);
      hub?.broadcast({ type: 'event', event: logEntry(e) }, c => c.opts.events);
    },
    onShowChange: (d, w) => {
      warnings = w;
      if (lastDoc && lastDoc !== d && Date.now() - lastSnap > 60_000) snapshot(lastDoc, 'auto');
      lastDoc = d;
      revInfo.rev++; writeRev();
      try { writeJsonAtomic(showPath, d); saveInfo = { at: new Date().toISOString(), ok: true, message: null, ...revFields() }; }
      catch (e) { warn(`Show not saved: ${e.message}`); saveInfo = { ...saveInfo, ok: false, message: `NOT SAVED: ${e.code || e.message}` }; }
      showChanged();
    },
  });
  if (triggerLog) engine.log.push(...triggerLog.tail(engine.logSize));
  const saved = readJson(stateFile);
  const resumed = !!(saved && engine.loadState(saved));
  if (resumed) log(`Resumed state from ${stateFile}`);
  engine._log({ at: engine.now(), input: 'SYSTEM', by: 'system', cmd: null, ok: true, message: `QLX ${VERSION} STARTED${resumed ? ' · STATE RESUMED' : ''}` });
  let savedSeq = engine.runtime.seq;
  const saveState = () => { if (engine.runtime.seq !== savedSeq) { savedSeq = engine.runtime.seq; try { writeJsonAtomic(stateFile, engine.state()); } catch (e) { warn(`state: ${e.message}`); } } };

  // ---- sACN and TSL out ----
  const health = { started: Date.now(), version: VERSION };
  // sACN monitor (the SACN page): listens on 5568 for every source on the show's universes, the discovery group
  // and any universe a page asks to watch. On by default with sACN out; --no-sacn-monitor turns it off,
  // --sacn-monitor turns it on with sACN out off (watching another console).
  const showUniverses = () => [...new Set(Object.values(engine.show.spaces).flatMap(S => Object.keys(S.universes).map(Number)))];
  const monOn = opts.sacnMonitor ?? (opts.sacn !== false);
  const mon = monOn ? new SacnMonitor({ universes: showUniverses(), iface: opts.iface, onError: e => { health.sacnMonitor = { error: e.message }; } }) : null;
  const out = opts.sacn === false ? null : new SacnOutput({ show: engine.show, frame: () => { const now = engine.now(); engine.tick(now); return allFrames(engine.show, engine.resolved(now)); },
    unicast: opts.unicast || null, iface: opts.iface, onError: e => { health.sacnError = e.message; }, onPacket: mon ? buf => mon.ingest(buf, {}, { tap: true }) : null });
  if (mon && out) mon.ownCid = out.cid.toString('hex');
  if (out?.targets) {
    health.unicast = out.unicast;
    log(`sACN unicast to ${out.targets.map(t => t.universes ? `${t.ip} (universes ${[...t.universes].join(', ')})` : `${t.ip} (all universes)`).join('; ')}`);
    const miss = out.unsent();
    if (miss.length) { health.sacnMulticast = miss; log(`sACN multicast (no unicast target): universe ${miss.join(', ')}`); }
  }
  out?.start();
  // Studio viewer: an optional add-on. Nothing in the engine or the panel depends on it; it is a page that reads the
  // same level feed as any client. Off with --no-viewer, or when public/viewer is not installed (a build without it).
  // Viewer pack: --viewer-pack=dir, QLX_VIEWER_PACK, <--data>/viewer, ~/QLX/viewer/<station>, or ~/QLX/viewer.
  // Packs may stamp station / showName so e.g. the KGO Studio pack only applies on the KGO station.
  const viewerOn = opts.viewer !== false && fs.existsSync(path.join(PUBLIC, 'viewer', 'index.html'));
  const packCtx = () => ({ station, showName: engine.show?.name });
  const resolvePackDir = () => (viewerOn ? viewerPackDir({ ...opts, station }, packCtx()) : null);
  let packDir = resolvePackDir();
  const tsl = opts.tsl === false ? null : new TslOut();
  let tslForce = 0;
  const tslTargets = () => {
    const st = engine.status();
    return Object.values(engine.show.spaces).filter(S => S.tsl).map(S => {
      const s = st[S.id], L = s.look ? engine.show.looks[s.look] : null, X = s.fx[0] ? engine.show.fx[s.fx[0].fx] : null;
      const umd = umdFor({ name: S.name, look: s.look, lookLabel: L?.name, onAir: s.onAir, panic: s.safe, chase: X ? { label: X.name } : null }, S.tsl);
      return { space: S.id, protocol: 'udp', version: 3.1, screen: 0, ...S.tsl, umd };
    });
  };

  // ---- the Setup PIN ----
  const PIN_ITER = 100000;
  const timeoutMs = Math.max(1, Number(opts.setupTimeout || 30)) * 60000;
  const pinHash = (pin, salt, iter) => crypto.pbkdf2Sync(String(pin), salt, iter, 20, 'sha1').toString('hex');
  const fixedPin = opts.setupPin != null && opts.setupPin !== true && String(opts.setupPin) !== '' ? String(opts.setupPin) : null;
  let access = readJson(accessFile);
  const pinSet = () => !!fixedPin || !!access?.hash;
  const pinOk = pin => {
    if (typeof pin !== 'string') return false;
    if (fixedPin) { const a = Buffer.from(pin), b = Buffer.from(fixedPin); return a.length === b.length && crypto.timingSafeEqual(a, b); }
    if (!access?.hash) return false;
    return crypto.timingSafeEqual(Buffer.from(pinHash(pin, access.salt, access.iter), 'hex'), Buffer.from(access.hash, 'hex'));
  };
  // ---- kiosks: a key per kiosk (in the access file, never in the show), checked on every call ----
  const kioskHash = key => crypto.createHash('sha256').update(String(key)).digest('hex');
  const kioskFor = (id, key) => {
    const K = engine.show.kiosks?.[id], h = access?.kiosks?.[id]?.hash;
    if (!K || !h || typeof key !== 'string' || !key) return null;
    const a = Buffer.from(kioskHash(key), 'hex'), b = Buffer.from(h, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? K : null;
  };
  // What a kiosk page shows: its items with names and what is up, and whether the space is on air.
  const kioskState = K => {
    const st = engine.status()[K.space] || {}, S = engine.show.spaces[K.space] || {};
    const sect = { look: 'looks', overlay: 'overlays', fx: 'fx' };
    // On: running and not released, from the tap on (a fade-in at 0 % is already on, so a second tap turns it off).
    const rt = engine.runtime.spaces[K.space] || {}, now = Date.now(), live = i => i.rel == null || i.rel > now;
    const on = it => (it.kind === 'look' ? st.look === it.id : it.kind === 'overlay' ? !!rt.overlays?.some(i => i.overlay === it.id && live(i)) : !!rt.fx?.some(i => i.fx === it.id && live(i)));
    const label = it => K.style?.labels?.[`${it.kind}:${it.id}`];
    // A fade still running ({ ms, left }), for the fill on the tile that started it.
    const run = it => (it.kind === 'look' ? (st.fade && st.fade.look === it.id && st.fade.via !== 'release' ? st.fade : undefined)
      : it.kind === 'overlay' ? st.overlays?.find(o => o.overlay === it.id)?.run : st.fx?.find(o => o.fx === it.id)?.run);
    const pick = r => r && { ms: r.ms, left: r.left, ...(r.dir ? { dir: r.dir } : {}) };
    return { ok: true, id: K.id, name: K.name, space: { id: K.space, name: S.name || K.space }, onAir: !!st.onAir, release: K.release, style: K.style || {},
      ...(K.release && st.fade?.via === 'release' ? { releaseRun: pick(st.fade) } : {}),
      items: K.items.map(it => ({ ...it, name: label(it) || engine.show[sect[it.kind]][it.id]?.name || it.id, on: on(it), ...(run(it) ? { run: pick(run(it)) } : {}) })) };
  };
  // A kiosk fires only what is on its list, in its space, never on air (the lockout has no override here).
  const kioskFire = (K, b) => {
    const st = engine.status()[K.space] || {};
    if (st.onAir) return { ok: false, message: 'ON AIR' };
    let cmd;
    if (b.release) { if (!K.release) return { ok: false, message: 'NOT ON THIS KIOSK' }; cmd = { op: 'release', space: K.space }; }
    else {
      const it = K.items.find(x => x.kind === b.kind && x.id === b.id);
      if (!it) return { ok: false, message: 'NOT ON THIS KIOSK' };
      const live = kioskState(K).items.find(x => x.kind === it.kind && x.id === it.id)?.on;
      cmd = it.kind === 'look' ? { op: 'fire', space: K.space, look: it.id }
        : it.kind === 'overlay' ? { op: 'overlay', space: K.space, overlay: it.id, on: !live } : { op: 'fx', space: K.space, fx: it.id, on: !live };
    }
    const r = engine.exec(cmd, { input: `KIOSK ${K.name}`, by: `kiosk ${K.id}` });
    return { ...r, state: kioskState(K) };
  };
  const sessions = new Map();
  const isSetup = (req, touch = false) => {
    const t = req.headers['x-qlx-setup'], exp = t && sessions.get(t);
    if (!exp) return false;
    if (exp < Date.now()) { sessions.delete(t); return false; }
    if (touch) sessions.set(t, Date.now() + timeoutMs);
    return true;
  };
  const badPins = new Map();

  // ---- command lines: one bar per panel tab (selection, open object, history), plus RossTalk and OSC ----
  const bars = new Map();
  const barFor = (client, by = 'panel') => {
    let b = bars.get(client);
    if (!b) {
      if (bars.size > 200) bars.delete(bars.keys().next().value);
      b = new CommandLine({ engine, mode: 'edit', by });
      bars.set(client, b);
    }
    if (!engine.show.spaces[b.space]) b.space = Object.keys(engine.show.spaces)[0];
    return b;
  };
  const runLine = (bar, line, options) => {
    const r = bar.enter(line, options);
    return { ...r, bar: bar.bar(), mode: bar.mode };
  };
  // RossTalk "CMD <line>" and OSC /qlx/cmd: a typed line from a control-room box, in RUN unless it says EDIT.
  const remoteLine = (by, line, { space = null, mode = 'run' } = {}) => {
    const bar = barFor(`${by}:${mode}`, by);
    bar.setMode(mode);
    if (space) { if (!engine.show.spaces[space]) return { ok: false, message: `NO SPACE ${String(space).toUpperCase()}` }; bar.space = space; }
    return runLine(bar, line);
  };

  // ---- inputs ----
  const onError = (what, e) => { health[what] = { ...(health[what] || {}), error: e.message }; };
  const rtPort = opts.rosstalk === undefined ? 7788 : +opts.rosstalk;
  const ccPort = opts.closures === undefined ? 7789 : +opts.closures;
  const oscPort = opts.osc === undefined ? 8000 : +opts.osc;
  const rossTalk = cmd => {
    const m = String(cmd.text).match(/^CMD\s+(.+)$/i);
    if (m) return remoteLine('rosstalk', m[1]);
    return handleRossTalkLine(engine, cmd.text, cmd.by);
  };
  const rt = rtPort ? startRossTalk(rossTalk, onError, rtPort, health) : null;
  const cc = ccPort ? startClosureUdp(cmd => handleClosureInput(engine, cmd.n, cmd.state, cmd.by), onError, ccPort, health) : null;
  let osc = null;
  const handleOsc = (buf, by = 'osc') => {
    let msgs;
    try { msgs = decodeOsc(buf); } catch (e) { engine._log({ at: engine.now(), input: 'OSC (bad packet)', by, cmd: null, ok: false, message: String(e.message).toUpperCase() }); return [{ ok: false, message: e.message }]; }
    return msgs.map(m => {
      const q = oscRequest(m);
      const input = `OSC ${m.address}${m.args.length ? ' ' + m.args.map(a => JSON.stringify(a)).join(' ') : ''}`.slice(0, 120);
      if (q.error) { engine._log({ at: engine.now(), input, by, cmd: null, ok: false, message: q.error }); return { ok: false, message: q.error }; }
      if (q.line) return remoteLine('osc', q.line, q);
      return engine.exec(q.cmd, { input, by });
    });
  };
  if (oscPort) {
    health.osc = { port: oscPort, last: null, listening: false };
    osc = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    osc.on('message', (buf, rinfo) => { health.osc.last = Date.now(); handleOsc(buf, `osc ${rinfo.address}`); });
    osc.on('error', e => { health.osc.error = e.message; });
    osc.bind(oscPort, () => { health.osc.listening = true; });
  }

  // ---- what the panel reads ----
  const order = {};
  // First start: QLX was started with no show and the show is still the empty one. The web UI offers the demos.
  const firstStart = () => noShowArg && !!engine.doc?._firstStart && isEmptyShow(engine.doc);
  const showSummary = () => {
    const s = engine.show;
    for (const S of Object.values(s.spaces)) order[S.id] = S.fixtures;
    // A colour palette's display colour: the first fixture in it that has one (for the PALETTES list).
    const presetColour = P => { if (P.palette !== 'color') return null; for (const v of Object.values(P.values || {})) { try { const c = swatch(v)[1]; if (c) return c; } catch {} } return null; };
    const pick = (o, f) => Object.fromEntries(Object.entries(o).map(([id, v]) => [id, f(v)]));
    const live = liveFixtures(engine.doc);
    return {
      name: s.name, seq: showSeq, warnings, firstStart: firstStart(), strobe: s.output.strobe,
      spaces: Object.values(s.spaces).map(S => ({ id: S.id, name: S.name, universes: S.universes, sync: S.sync, fade: S.fade,
        manualOnTake: S.manualOnTake, tsl: S.tsl, fixtures: S.fixtures, homePalette: S.homePalette, hasSafe: S.safe.length > 0,
        ...(S.talentPositions ? { talentPositions: S.talentPositions } : {}) })),
      fixtures: pick(s.fixtures, F => ({ label: F.label, space: F.space, universe: F.universe, address: F.address, footprint: F.mode.footprint,
        profile: F.profile, type: engine.doc?.profiles?.[F.profile]?.name || F.profile, params: [...F.params], ...(live.has(F.id) ? { live: true } : {}), ...(F.map ? { map: F.map } : {}), ...(Object.keys(F.trim).length ? { trim: F.trim } : {}),
        ranges: Object.fromEntries([...F.params].flatMap(p => {
          const slots = F.mode.slots.filter(slot => slot.param === p && slot.fixed == null);
          const ranges = slots.map(slot => [slot.min, slot.max]);
          if (p === 'cct' && F.mode.bicolour) ranges.push([F.mode.bicolour.warm, F.mode.bicolour.cool].sort((a, b) => a - b));
          if (!ranges.length) return [];
          const [min, max] = rangeOf(p);
          return [[p, [Math.max(min, ...ranges.map(r => r[0])), Math.min(max, ...ranges.map(r => r[1]))]]];
        })),
      })),
      groups: pick(s.groups, G => ({ name: G.name, number: G.number, members: G.members })),
      presets: pick(s.presets, P => ({ name: P.name, number: P.number ?? null, palette: P.palette ?? null, ...(P.gel ? { gel: P.gel } : {}), ...(presetColour(P) ? { colour: presetColour(P) } : {}) })),
      looks: pick(s.looks, L => ({ name: L.name, space: L.space, tags: L.tags || [], number: L.number })),
      overlays: pick(s.overlays, O => ({ name: O.name, space: O.space, number: O.number, hit: O.hit || null, exclusive: O.exclusive || null, merge: O.merge, priority: O.priority })),
      fx: pick(s.fx, X => ({ name: X.name, space: X.space, number: X.number, type: X.type, exclusive: X.exclusive || null, stopOnTake: !!X.stopOnTake, param: X.param || null })),
      effectsBus: {
        recipes: pick(s.effectsBus?.recipes || {}, R => ({
          name: R.name, space: R.space, kind: R.kind, type: R.type, exclusive: R.exclusive || null, param: R.param || null,
        })),
      },
      talent: pick(s.talent || {}, P => ({ name: P.name, short: P.short, tags: P.tags || [], archived: !!P.archived, rundown: P.rundown, cct: P.cct, trims: P.trims || {}, overrides: P.overrides || {}, more: P.more })),
      // Lightweight deck list so RUN can offer a multi-deck selector without a full show-doc fetch.
      decks: pick(s.decks || {}, D => ({ name: D.name, model: D.model, pages: (D.pages || []).length })),
      triggers: s.triggers,
      // What colour each fixture type can make (profile -> { kind: hs|cct|rgb|null, cct: [lo, hi], tint }): the colour picker.
      gamuts: Object.fromEntries(Object.values(s.fixtures).map(F => [F.profile, F.mode]).filter(([, m]) => m).map(([p, m]) => [p, { ...gamut(m), name: engine.doc?.profiles?.[p]?.name || p }])),
    };
  };
  let summaryCache = null;
  const summary = () => (summaryCache ||= showSummary());
  const runtimeState = () => {
    const st = engine.status();
    for (const [id, rt] of Object.entries(engine.runtime.spaces)) st[id].back = rt.prev ? rt.prev.look : undefined;
    return { seq: engine.runtime.seq, showSeq, spaces: st, saved: saveInfo };
  };
  function showChanged() {
    showSeq++; summaryCache = null;
    packDir = resolvePackDir();
    if (out) out.show = engine.show;
    if (mon) for (const u of showUniverses()) mon.watch(u);
    hub?.broadcast({ type: 'show', show: summary() });
    lastState = -1;
  }
  const logEntry = e => ({ at: e.at, input: e.input, by: e.by, ok: e.ok, message: e.message || '', line: e.cmd ? safePrint(e.cmd) : '',
    space: typeof e.cmd?.space === 'string' ? e.cmd.space : null, ...(e.who ? { who: e.who } : {}) });
  const logEntries = () => (triggerLog ? triggerLog.all() : engine.log).map(logEntry);
  const safePrint = (cmd, ctx = {}) => { try { return printCommand(engine.show, cmd, ctx); } catch { return cmd.op || ''; } };
  const levels = (spaces, preview) => {
    const now = engine.now(), r = engine.resolved(now, preview ? { preview: true } : undefined), o = {};
    for (const id of spaces) if (engine.show.spaces[id]) o[id] = spaceSwatches(engine.show.spaces[id].fixtures, r[id]);
    return o;
  };
  // An Edit readout, not the live DMX or the Stage view. Untouched fields come from the base/overlays;
  // Programmer entries can show even when tally holds that layer off stage.
  const programmerLevels = spaces => {
    const now = engine.now(), { show } = engine;
    return Object.fromEntries(spaces.filter(id => Object.hasOwn(show.spaces, id)).map(id => {
      const S = show.spaces[id], rt = engine.rt(id);
      const values = resolveSpace(show, S, { ...rt, manual: [], safe: false, gm: null, blackout: false }, now, { preview: true, fx: false });
      return [id, values];
    }));
  };

  // ---- HTTP ----
  const send = (res, code, body, type = 'application/json') => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };
  // Import options from the review screen: replace only for a whole show; sections and spaces from what was read.
  const importOpts = (imp, b) => ({
    mode: b.mode === 'replace' && imp.whole ? 'replace' : b.mode === 'new' && !imp.whole && (imp.spaces || []).length ? 'new' : b.mode === 'sync' ? 'sync' : 'merge',
    sections: Array.isArray(b.sections) ? b.sections.filter(s => SECTIONS.includes(s)) : SECTIONS,
    spaces: imp.spaces || [],
    showName: String(b.showName || '').trim().slice(0, 80), spaceName: String(b.spaceName || '').trim().slice(0, 60),
  });
  const readBody = (req, max = 2e6) => new Promise((ok, bad) => {
    let s = '';
    req.on('data', d => { s += d; if (s.length > max) { bad(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { bad(new Error('bad JSON')); } });
  });
  // Panel live-check (check.js) imports show.js and its graph; keep this list in sync with those relative imports.
  const BROWSER_MODULES = new Set(['show.js', 'params.js', 'profile.js', 'commands.js', 'library-numbers.js', 'targets.js', 'fx.js', 'bus.js', 'resolve.js', 'swatch.js', 'colour.js', 'gels.js', 'deck.js', 'talent.js',
    'cli/parse.js', 'cli/print.js', 'cli/help.js', 'cli/aliases.js', 'cli/preview.js']);
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
  const serveFile = (res, rel) => {
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'not found', 'text/plain');
    fs.readFile(file, (e, data) => {
      if (e) return send(res, 404, 'not found', 'text/plain');
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(data);
    });
  };

  // Run commands from the panel. Setup edits (op config) need the unlocked Setup session; nothing else does.
  const runCommands = (cmds, req, by, ctx) => {
    const setup = isSetup(req, cmds.some(needsSetup));
    if (cmds.some(needsSetup) && !setup) return { ok: false, setup: false, message: 'SETUP PIN' };
    const echo = cmds.map(c => safePrint(c, ctx)).join(' ; ');
    const batch = cmds.find(c => c?.op === 'lookchannel' && c.changes !== undefined);
    if (batch) {
      if (cmds.length !== 1) return { ok: false, message: 'RE-RECORD MUST BE A SINGLE BATCH', echo };
      if (batch.revision !== libraryRevision()) return { ok: false, conflict: 'revision', message: 'SHOW CHANGED · REVIEW DRAFT AGAINST CURRENT VALUES', echo };
      const state = Object.hasOwn(engine.show.spaces, batch.space) && engine.rt(batch.space);
      // Include overlays fading out; the rounded display level can reach zero before the instance is finished.
      const active = batch.kind === 'look' ? state?.base?.look === batch.id : state?.overlays?.some(o => o.overlay === batch.id);
      if (state?.onAir && active && batch.confirmedOnAir !== true) return { ok: false, conflict: 'onAir', message: 'TARGET IS ON AIR · REVIEW AGAIN TO CONFIRM', echo };
    }
    let r = { ok: true };
    for (const c of cmds) {
      r = engine.exec(c, { input: `PANEL "${echo.slice(0, 100)}"`, by, setup });
      if (!r.ok) break;
    }
    return { ...r, echo };
  };

  // Release check: off unless asked for (the command line turns it on; --no-update-check turns it off).
  const updates = updateWatcher({ enabled: !!opts.updateCheck, log });
  const build = buildInfo();
  const about = () => ({
    product: 'QLX', version: VERSION, build, node: process.version, platform: `${os.platform()} ${os.arch()}`, host: os.hostname(),
    started: new Date(health.started).toISOString(), uptime: Math.round((Date.now() - health.started) / 1000),
    show: { name: engine.show.name, file: showPath || null, station: station ?? null },
    ports: { http: server.address()?.port ?? null, https: secure?.address()?.port ?? null, rosstalk: rtPort || null, closures: ccPort || null, osc: oscPort || null },
    sacn: !!out, tsl: !!tsl, viewer: viewerOn, update: updates.status(),
    https: tlsInfo && { port: secure?.address()?.port ?? null, ca: tlsInfo.caName, fingerprint: tlsInfo.caFingerprint, own: !tlsInfo.caDer, expires: tlsInfo.expires,
      names: [...tlsInfo.names.dns, ...tlsInfo.names.ips], outside: tlsInfo.outside, error: tlsError },
  });
  // The web app manifest. A kiosk's own (?kiosk=id&key=…) opens that kiosk, with its key in the start address
  // only when the key is right, because an iPad home-screen app doesn't share Safari's storage.
  const manifest = q => {
    const id = q.get('kiosk'), K = id && kioskFor(id, q.get('key'));
    const start = id && /^[a-z0-9_-]+$/i.test(id) ? `/kiosk/${id}${K ? `?key=${encodeURIComponent(q.get('key'))}` : ''}` : '/';
    const label = id ? `QLX ${(engine.show.kiosks?.[id]?.name || id).toUpperCase()}` : 'QLX';
    return {
      name: label, short_name: label.slice(0, 12), id: id ? `/kiosk/${id}` : '/', start_url: start, scope: '/',
      display: 'fullscreen', display_override: ['fullscreen', 'standalone'], orientation: 'any',
      background_color: '#07090b', theme_color: '#07090b',
      icons: [
        { src: '/look/icons/qlx-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/look/icons/qlx-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
      ],
    };
  };
  const routes = {
    'GET /api/look': () => ({ show: summary(), state: runtimeState(), version: VERSION }),
    'GET /api/show': () => engine.doc,
    'GET /api/library': q => {
      const { show } = engine, kind = q.get('kind'), id = q.get('id');
      const section = FIELD_KINDS.includes(kind) && show[SECTION[kind]];
      if (!section || !Object.hasOwn(section, id)) return { ok: false, message: 'NO SUCH LIBRARY ITEM' };
      const item = section[id];
      const channels = (entries, htp = false) => {
        const byFixture = new Map();
        for (const e of entries) {
          if (!byFixture.has(e.f)) byFixture.set(e.f, new Map());
          const params = byFixture.get(e.f), value = entryValue(show, e);
          const previous = params.get(e.p)?.value;
          if (previous != null && (value == null || (htp && e.p === 'intensity' && value < previous))) continue;
          const palette = e.v?.preset && show.presets[e.v.preset];
          params.set(e.p, { name: e.p, value: value ?? null, source: e.source,
            ...(palette ? { palette: palette.name, paletteRef: {
              id: palette.id, number: palette.number, kind: palette.palette ?? 'all', gel: palette.gel,
            } } : {}) });
        }
        return [...byFixture].map(([fixture, params]) => ({ fixture, params: [...params.values()] }))
          .sort((a, b) => a.fixture.localeCompare(b.fixture, undefined, { numeric: true }));
      };
      const info = { ok: true, seq: showSeq, revision: libraryRevision() };
      if (kind !== 'fx') return { ...info, channels: channels(item.entries, item.merge === 'htp') };
      if (item.type === 'chase') return { ...info, steps: item.steps.map(step => channels(step.entries)) };
      const [min, max] = rangeOf(item.param);
      return { ...info, targets: item.fixtures, param: item.param, min, max, ...(item.mode === 'rel' ? { size: item.size } : { low: item.low, high: item.high }) };
    },
    'GET /api/state': () => runtimeState(),
    'GET /api/log': (q) => engine.log.slice(-Math.min(500, +(q.get('n') || 200))).map(logEntry),
    // DIAGNOSTICS > TRIGGER LOG > EXPORT: every entry still on disk (the rolled files too), as CSV or JSON.
    'GET /api/log/export': (q) => {
      const csv = q.get('format') === 'csv', rows = logEntries();
      return { download: { name: `qlx-trigger-log-${stamp()}.${csv ? 'csv' : 'json'}`, type: csv ? 'text/csv; charset=utf-8' : undefined,
        body: csv ? logCsv(rows) : JSON.stringify(rows, null, 1) } };
    },
    // DIAGNOSTICS > EXPORT: a report to keep or send. part: overview (health, spaces, warnings), sacn, or all (with the log).
    'GET /api/diagnostics/export': (q) => {
      const part = ['overview', 'sacn'].includes(q.get('part')) ? q.get('part') : 'all';
      const report = { product: 'QLX', report: part, exportedAt: new Date().toISOString(), about: about(), health: routes['GET /api/health']() };
      if (part !== 'sacn') Object.assign(report, { state: runtimeState(), warnings });
      if (part !== 'overview') report.sacn = mon ? mon.snapshot({ universe: null }) : { disabled: true };
      if (part === 'all') report.log = logEntries();
      return { download: { name: `qlx-diagnostics-${part}-${stamp()}.json`, body: JSON.stringify(report, null, 1) } };
    },
    'GET /api/levels': (q) => ({ spaces: levels((q.get('space') || Object.keys(engine.show.spaces).join(',')).split(','), q.get('stage') === '1') }),
    'GET /api/preview': (q) => {
      const sp = q.get('space'), look = q.get('look') || null;
      const now = engine.now(), r = engine.preview(sp, look, now);
      if (!r) return { ok: false, message: 'NO SUCH SPACE OR LOOK' };
      const fixtures = engine.show.spaces[sp].fixtures;
      // Use the same timestamp so unrelated FX/fades cannot move between comparison frames.
      return { ok: true, space: sp, look, ...spaceSwatches(fixtures, r), program: spaceSwatches(fixtures, engine.space(sp, now)) };
    },
    // A space's PROGRAMMER and MANUAL, entry by entry, with the value each shows now (the PROGRAMMER page).
    'GET /api/layers': (q) => {
      const sp = q.get('space'), rt = engine.rt(sp);
      if (!rt) return { ok: false, message: 'NO SUCH SPACE' };
      const row = e => {
        const value = engine.layerValue(e);
        return { f: e.f, p: e.p, v: Number.isFinite(value) ? Math.round(value * 10) / 10 : null, ...(e.v?.preset ? { preset: e.v.preset } : {}) };
      };
      const kept = e => !e.out;
      return { ok: true, space: sp, programmer: rt.programmer.filter(kept).map(row), manual: rt.manual.filter(kept).map(row) };
    },
    // A line to commands without running it: the trigger editor types a trigger the way the command line does.
    'POST /api/parse': (q, b) => {
      const sp = engine.show.spaces[b.space] ? b.space : Object.keys(engine.show.spaces)[0];
      const p = parse(String(b.line || ''), { space: sp, mode: 'run', selection: [], open: null }, engine.show);
      if (!p.ok) return { ok: false, message: p.message, echo: p.echo, incomplete: !!p.incomplete, at: p.at };
      const cmds = p.commands.map(c => ({ ...c, ...(c.space == null && ['release', 'back', 'panic', 'gm', 'blackout', 'onair'].includes(c.op) ? { space: sp } : {}) }));
      if (b.playback && cmds.some(c => !PLAYBACK_OPS.has(c.op))) return { ok: false, message: 'TRIGGERS CARRY PLAYBACK COMMANDS ONLY', echo: p.echo };
      if (!cmds.length) return { ok: false, message: 'NOTHING TO RUN', echo: p.echo };
      return { ok: true, echo: p.echo, commands: cmds };
    },
    // A trigger's stored commands as the line that types them (the TRIGGERS page shows lines, not JSON).
    'POST /api/print': (q, b) => ({ ok: true, lines: (Array.isArray(b.cmds) ? b.cmds.slice(0, 500) : []).map(c => (Array.isArray(c) ? c.map(x => safePrint(x)).join(' ; ') : safePrint(c))) }),
    'GET /api/health': () => ({ ...health, now: Date.now(), sacn: out ? { ...out.stats, universes: Object.values(engine.show.spaces).flatMap(S => Object.keys(S.universes).map(Number)), rateHz: engine.show.output.rateHz } : { disabled: true },
      tsl: tsl ? { destinations: tsl.status, spaces: Object.values(engine.show.spaces).filter(S => S.tsl).map(S => S.id) } : { disabled: true }, clients: hub?.clients.size ?? 0, showFile: path.relative(ROOT, path.resolve(showPath)), warnings: warnings.length }),
    // Companion (generic HTTP / JSON): flat variables, one per thing a button wants to light up.
    // ---- Stream Decks (deck.js): a key press from Companion or RUN > DECK, the dials, the Companion build sheet ----
    'GET /api/deck/press': q => {
      const d = engine.show.decks?.[q.get('deck')], pg = d?.pages[Number(q.get('page'))], k = Number(q.get('key')), key = pg?.keys[k];
      if (!key) return { ok: false, message: 'NO SUCH KEY' };
      if (key.do === 'page') return { ok: true, page: key.page, message: `PAGE ${key.page + 1}` };
      const by = String(q.get('by') || `deck ${d.id}`).slice(0, 60);
      if (key.do === 'line') return runLine(barFor(`deck:${d.id}`, by), key.line);
      const cmd = keyCommand(engine.show, engine.status(), key);
      if (!cmd) return { ok: false, message: 'NOTHING TO DO' };
      const echo = safePrint(cmd, { mode: 'run', space: q.get('space') });
      return { ...engine.exec(cmd, { input: `DECK ${d.name} ${pg.name || `PAGE ${Number(q.get('page')) + 1}`} KEY ${k + 1}`, by }), echo };
    },
    // A dial walks a space's looks (turn moves the pointer, nothing changes on stage) and takes the one shown (push).
    'GET /api/deck/dial': q => {
      const d = engine.show.decks?.[q.get('deck')], i = Number(q.get('dial')), sp = d?.dials?.[i];
      if (!sp || !engine.show.spaces[sp]) return { ok: false, message: 'NO SUCH DIAL' };
      const looks = Object.entries(engine.show.looks).filter(([, L]) => L.space === sp).map(([id]) => id);
      if (!looks.length) return { ok: false, message: 'NO LOOKS' };
      const key = `${d.id}:${i}`, live = engine.status()[sp]?.look;
      let pos = dialPos.has(key) ? dialPos.get(key) : Math.max(0, looks.indexOf(live));
      if (q.get('step')) pos = (((pos + Math.trunc(Number(q.get('step')) || 0)) % looks.length) + looks.length) % looks.length;
      dialPos.set(key, pos);
      const id = looks[pos], text = `${engine.show.looks[id].name}${id === live ? ' · LIVE' : ''}`;
      if (q.get('push')) {
        const cmd = { op: 'fire', space: sp, look: id };
        const echo = safePrint(cmd, { mode: 'run', space: q.get('space') });
        const r = engine.exec(cmd, { input: `DECK ${d.name} DIAL ${i + 1}`, by: `deck ${d.id}` });
        return { ...r, text, echo };
      }
      return { ok: true, text, look: id };
    },
    'GET /api/deck/companion': (q, b, req) => {
      const d = engine.show.decks?.[q.get('deck')]; if (!d) return { ok: false, message: 'NO SUCH DECK' };
      const base = (q.get('base') || `http://${req.headers.host || 'CONTROLLER:8080'}`).replace(/\/$/, '');
      return { download: { name: `companion-${d.id}.md`, type: 'text/markdown; charset=utf-8', body: companionSheet(engine.show, d.id, d, base) } };
    },
    'GET /api/companion': () => {
      const st = engine.status(), v = {};
      for (const [id, s] of Object.entries(st)) {
        v[`${id}_look`] = s.look || ''; v[`${id}_look_name`] = s.look ? engine.show.looks[s.look]?.name || s.look : 'HOME';
        v[`${id}_onair`] = s.onAir ? 1 : 0; v[`${id}_safe`] = s.safe ? 1 : 0; v[`${id}_blackout`] = s.blackout ? 1 : 0; v[`${id}_gm`] = s.gm;
        v[`${id}_programmer`] = s.programmer; v[`${id}_manual`] = s.manual;
        v[`${id}_overlays`] = s.overlays.map(o => o.overlay).join(' '); v[`${id}_fx`] = s.fx.map(o => o.fx).join(' ');
        v[`${id}_bus`] = (s.bus || []).map(o => o.recipe).join(' '); v[`${id}_fxgm`] = s.fxgm ?? 100;
      }
      for (const [id, L] of Object.entries(engine.show.looks)) v[`look_${id}`] = st[L.space].look === id ? 1 : 0;
      for (const [id, O] of Object.entries(engine.show.overlays)) v[`overlay_${id}`] = st[O.space].overlays.some(o => o.overlay === id) ? 1 : 0;
      for (const [id, X] of Object.entries(engine.show.fx)) v[`fx_${id}`] = st[X.space].fx.some(o => o.fx === id) ? 1 : 0;
      for (const [id, R] of Object.entries(engine.show.effectsBus?.recipes || {})) {
        v[`bus_${id}`] = st[R.space].bus?.some(o => o.recipe === id) ? 1 : 0;
      }
      return v;
    },
    'POST /api/command': (q, b, req) => {
      const cmds = Array.isArray(b.cmds) ? b.cmds : b.cmd ? [b.cmd] : [];
      if (!cmds.length) return { ok: false, message: 'NO COMMAND' };
      if (cmds.some(cmd => cmd?.op === 'lookchannels')) return { ok: false, message: 'BATCH CHANNEL EDITS NEED AN OPEN LIBRARY ITEM' };
      return runCommands(cmds, req, String(b.by || 'panel').slice(0, 40), {
        mode: b.mode === 'run' ? 'run' : 'edit',
        space: typeof b.space === 'string' && Object.hasOwn(engine.show.spaces, b.space) ? b.space : undefined,
      });
    },
    // The command line. client: a tab's id; line, or answer: n, or mode: edit|run, or space.
    'POST /api/cmd': (q, b, req) => {
      const client = String(b.client || '').slice(0, 64);
      if (!client) return { ok: false, message: 'NO CLIENT' };
      const bar = barFor(client, String(b.by || 'panel').slice(0, 40));
      if (b.fixturePick !== undefined && b.expectedShow !== showSeq) return { ok: false, message: 'CHANNEL SELECTION TARGET CHANGED' };
      if (b.libraryChannels !== undefined || b.librarySelection !== undefined) {
        const selecting = b.librarySelection !== undefined;
        const payload = selecting ? b.librarySelection : b.libraryChannels;
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, message: 'INVALID LIBRARY CHANNEL REQUEST' };
        const scope = { expectedOpen: b.expectedOpen, showMatches: b.expectedShow === showSeq };
        const r = selecting ? bar.selectLibraryChannels(payload, scope) : bar.editChannels(payload, scope);
        return { ...r, bar: bar.bar(), mode: bar.mode };
      }
      if (b.mode) bar.setMode(b.mode);
      if (b.space) { if (!engine.show.spaces[b.space]) return { ok: false, message: `NO SPACE ${String(b.space).toUpperCase()}` }; bar.space = b.space; }
      if (b.fixturePick !== undefined) {
        const pick = b.fixturePick;
        const result = pick && typeof pick === 'object' && !Array.isArray(pick) ? bar.pickFixtures(pick) : { ok: false, message: 'INVALID FIXTURE SELECTION' };
        return { ...result, bar: bar.bar(), mode: bar.mode };
      }
      if (b.clear === 'selection') bar.clearSelection();
      if (b.clear === 'open') bar.setOpen(null);
      if (b.answer != null) return { ...bar.answer(+b.answer), bar: bar.bar(), mode: bar.mode };
      if (b.line == null) return { ok: true, bar: bar.bar(), mode: bar.mode, history: bar.history.slice(0, 20) };
      const expectedOpen = b.expectedShow !== undefined && b.expectedShow !== showSeq ? null : b.expectedOpen;
      return runLine(bar, String(b.line).slice(0, 500), { expectedOpen, expectedItem: b.expectedItem });
    },
    // ---- show files: export, history, restore, import ----
    // What a palette holds, fixture by fixture (PALETTES > preset detail). Edits go back as { op: 'palvalue' }.
    'GET /api/preset': q => {
      const CLS = { intensity: 0, color: 1, other: 2 };
      const id = q.get('id'), P = engine.doc?.presets?.[id];
      if (!P || !engine.show.presets[id]) return { ok: false, message: 'NO SUCH PRESET' };
      const per = {};
      for (const [k, v] of rawValues(engine.show, P.values)) { const [f, p] = k.split('\u0000'); (per[f] ||= {})[p] = v; }
      // By fixture type: values every fixture of that type gets unless it has its own (shown greyed, marked TYPE).
      const byTypeOf = f => { const F = engine.show.fixtures[f], tv = P.profiles?.[F.profile]; return tv ? Object.fromEntries(Object.entries(tv).filter(([p]) => F.params.has(p))) : {}; };
      for (const F of Object.values(engine.show.fixtures)) if (P.profiles?.[F.profile] && Object.keys(byTypeOf(F.id)).length) per[F.id] ||= {};
      const order = new Map(Object.values(engine.show.spaces).flatMap(S => S.fixtures).map((f, i) => [f, i]));
      const fixtures = Object.keys(per).filter(f => engine.show.fixtures[f]).sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));
      const used = new Set(fixtures.flatMap(f => [...Object.keys(per[f]), ...Object.keys(byTypeOf(f))]));
      const mentions = (node, pid) => {
        if (!node || typeof node !== 'object') return false;
        if (node.preset === pid) return true;
        return (Array.isArray(node) ? node : Object.values(node)).some(v => mentions(v, pid));
      };
      const named = (bag, only) => Object.entries(bag || {}).filter(([, v]) => mentions(only ? v?.[only] : v, id)).map(([, v]) => v.name).filter(Boolean);
      const doc = engine.doc || {};
      return { ok: true, id, name: P.name ?? id, number: P.number ?? null, palette: P.palette ?? 'all', gel: P.gel ?? null,
        usedBy: { looks: named(doc.looks, 'set'), overlays: named(doc.overlays, 'set'), fx: named(doc.fx) },
        // Columns grouped INTENSITY, COLOUR, OTHER (zoom, strobe, raw slots…), each in a set order.
        params: [...used].sort((a, b) => CLS[classOf(a)] - CLS[classOf(b)] || (PARAMS.indexOf(a) + 1 || 99) - (PARAMS.indexOf(b) + 1 || 99) || a.localeCompare(b)),
        classes: Object.fromEntries([...used].map(p => [p, classOf(p)])),
        rows: fixtures.map(f => { const F = engine.show.fixtures[f]; return { f, label: F.label, space: F.space, profile: F.profile, params: [...F.params], values: per[f], type: byTypeOf(f) }; }),
        byType: Object.entries(P.profiles || {}).map(([profile, values]) => ({ profile, name: engine.doc.profiles?.[profile]?.name || profile, values })),
        groups: Object.keys(P.values || {}).filter(t => engine.show.groups[t]).map(t => engine.show.groups[t].number != null ? `GROUP ${engine.show.groups[t].number}` : `GROUP ${engine.show.groups[t].name}`) };
    },
    'GET /api/show/export': () => ({ download: { name: `${String(engine.doc?.name || 'show').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'show'}-${stamp()}.qlx.json`, body: JSON.stringify(engine.doc, null, 1) } }),
    'GET /api/show/history': () => ({ ok: true, items: listHistory() }),
    // SAVE: write the show file again and keep a copy in HISTORY. No PIN: it changes nothing.
    'GET /api/show/saved': () => ({ ok: true, file: showPath, ...saveInfo }),
    'POST /api/show/save': () => {
      try { writeJsonAtomic(showPath, engine.doc); revInfo.saved = revInfo.rev; writeRev(); saveInfo = { at: new Date().toISOString(), ok: true, message: null, ...revFields() }; }
      catch (e) { saveInfo = { ...saveInfo, ok: false, message: `NOT SAVED: ${e.code || e.message}` }; lastState = -1; return { ok: false, message: saveInfo.message }; }
      const kept = snapshot(engine.doc, 'saved');
      lastState = -1;
      return { ok: true, message: 'SAVED', file: showPath, ...saveInfo, kept };
    },
    // SAVE AS: save, then keep a named version in HISTORY (never pruned). OPEN THIS VERSION brings it back as the show.
    'POST /api/show/saveas': (q, b) => {
      const name = String(b.name ?? '').trim().slice(0, 48);
      if (!/[a-z0-9]/i.test(name)) return { ok: false, message: 'NAME REQUIRED' };
      try { writeJsonAtomic(showPath, engine.doc); revInfo.saved = revInfo.rev; writeRev(); saveInfo = { at: new Date().toISOString(), ok: true, message: null, ...revFields() }; }
      catch (e) { saveInfo = { ...saveInfo, ok: false, message: `NOT SAVED: ${e.code || e.message}` }; lastState = -1; return { ok: false, message: saveInfo.message }; }
      const kept = snapshot(engine.doc, name, true);
      lastState = -1;
      return kept ? { ok: true, message: `SAVED AS ${name.toUpperCase()}`, ...saveInfo, kept } : { ok: false, message: 'VERSION NOT SAVED' };
    },
    'GET /api/show/copy': q => { const f = histFile(q.get('file')); return f ? { download: { name: f, body: fs.readFileSync(path.join(histDir, f), 'utf8') } } : { ok: false, message: 'NO SUCH COPY' }; },
    // ---- demos (examples/), and a new empty show. Opening one replaces the show with a copy; the current show goes
    // to HISTORY first. The Setup PIN is asked as for OPEN SHOW, except on a first start (nothing there to lose).
    'GET /api/demos': () => ({ ok: true, firstStart: firstStart(), kinds: SHOW_KINDS, items: listDemos(opts.examples).map(({ file, ...d }) => d) }),
    'POST /api/show/demo': (q, b, req) => {
      if (!firstStart() && !isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const r0 = readDemo(b.id, opts.examples); if (!r0) return { ok: false, message: 'NO SUCH DEMO' };
      const kept = isEmptyShow(engine.doc) ? null : snapshot(engine.doc, `before demo ${r0.demo.id}`);
      const r = engine.replaceDoc(r0.doc, `OPENED DEMO ${r0.demo.name.toUpperCase()}`);
      return r.ok ? { ...r, kept } : r;
    },
    'POST /api/show/new': (q, b, req) => {
      if (!firstStart() && !isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const space = String(b.space || '').trim().slice(0, 40), name = String(b.name || '').trim().slice(0, 80);
      if (!space) return { ok: false, message: 'NAME THE SPACE FIRST (FOR EXAMPLE STUDIO, CHAPEL, STAGE)' };
      const showKind = String(b.showKind || '').trim().slice(0, 40);
      const venue = String(b.venue || b.location?.venue || '').trim().slice(0, 80);
      const site = String(b.site || b.location?.site || '').trim().slice(0, 80);
      const location = venue || site ? { ...(venue ? { venue } : {}), ...(site ? { site } : {}) } : (typeof b.location === 'string' ? b.location.trim().slice(0, 120) : (b.location && typeof b.location === 'object' ? b.location : null));
      const kept = isEmptyShow(engine.doc) ? null : snapshot(engine.doc, 'before new show');
      const r = engine.replaceDoc(emptyShow({ showName: name || 'New show', spaceName: space, showKind, location }), 'NEW SHOW');
      return r.ok ? { ...r, kept } : r;
    },
    // Show wizard: guided new show (kind, location, universe allocation, optional demo presets).
    'POST /api/show/wizard': (q, b, req) => {
      if (!firstStart() && !isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const name = String(b.name || '').trim().slice(0, 80);
      if (!name) return { ok: false, message: 'NAME THE SHOW' };
      const showKind = String(b.showKind || '').trim().slice(0, 40);
      const venue = String(b.venue || b.location?.venue || '').trim().slice(0, 80);
      const site = String(b.site || b.location?.site || '').trim().slice(0, 80);
      const note = String(b.note || b.location?.note || '').trim().slice(0, 200);
      const location = venue || site || note ? { ...(venue ? { venue } : {}), ...(site ? { site } : {}), ...(note ? { note } : {}) } : null;
      const fromDemo = b.fromDemo ? String(b.fromDemo).trim().slice(0, 80) : null;
      const spaces = Array.isArray(b.spaces) ? b.spaces.map(s => ({
        name: String(s?.name || '').trim().slice(0, 60),
        from: Math.max(1, Math.min(63999, Number(s?.from) || 1)),
        to: Math.max(1, Math.min(63999, Number(s?.to) || Number(s?.from) || 1)),
      })).filter(s => s.name) : null;
      const built = wizardShow({ name, showKind, location, fromDemo, spaces: fromDemo ? null : spaces, dir: opts.examples });
      if (!built.ok) return { ok: false, message: built.message };
      const kept = isEmptyShow(engine.doc) ? null : snapshot(engine.doc, 'before wizard');
      const r = engine.replaceDoc(built.doc, built.message || (fromDemo ? `WIZARD · DEMO ${String(built.fromDemo?.name || fromDemo).toUpperCase()}` : 'WIZARD · NEW SHOW'));
      return r.ok ? { ...r, kept, fromDemo: built.fromDemo?.id || null, message: built.message || r.message } : r;
    },
    'POST /api/show/restore': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const f = histFile(b.file); if (!f) return { ok: false, message: 'NO SUCH COPY' };
      const doc = readJson(path.join(histDir, f)); if (!doc) return { ok: false, message: 'THAT COPY CAN\'T BE READ' };
      const kept = snapshot(engine.doc, 'before restore');
      const r = engine.replaceDoc(doc, 'RESTORED');
      return r.ok ? { ...r, kept } : r;
    },
    'POST /api/import/read': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const name = String(b.name || 'file').slice(0, 200), buf = Buffer.from(String(b.data || ''), 'base64');
      if (!buf.length) return { ok: false, message: 'EMPTY FILE' };
      let imp;
      try { imp = readImport({ name, buf, options: b.options || {}, current: engine.doc }); } catch (e) { return { ok: false, message: String(e.message).toUpperCase() }; }
      for (const [k, v] of imports) if (Date.now() - v.at > 30 * 60_000) imports.delete(k);
      while (imports.size >= 5) imports.delete(imports.keys().next().value);
      const id = crypto.randomUUID();
      imports.set(id, { ...imp, name, at: Date.now() });
      const mode = imp.whole ? 'replace' : 'merge';
      const sections = SECTIONS.filter(s => imp.show[s] && typeof imp.show[s] === 'object' && Object.keys(imp.show[s]).length);
      return { ok: true, id, name, format: imp.format, label: imp.label, report: imp.report, options: imp.options || {}, whole: !!imp.whole, spaces: imp.spaces || [], sections, mode,
        review: review(engine.doc, mergeShow(engine.doc, imp, { mode, sections, spaces: imp.spaces || [] })) };
    },
    'POST /api/import/review': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const imp = imports.get(b.id); if (!imp) return { ok: false, message: 'IMPORT EXPIRED: READ THE FILE AGAIN' };
      return { ok: true, review: review(engine.doc, mergeShow(engine.doc, imp, importOpts(imp, b))) };
    },
    'POST /api/import/apply': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const imp = imports.get(b.id); if (!imp) return { ok: false, message: 'IMPORT EXPIRED: READ THE FILE AGAIN' };
      const o = importOpts(imp, b);
      // A new show is named by the person: installs don't all call the room STUDIO.
      if (o.mode === 'new' && !o.spaceName) return { ok: false, message: 'NAME THE SPACE FIRST (FOR EXAMPLE STUDIO, CHAPEL, STAGE)' };
      const kept = snapshot(engine.doc, `before import ${imp.name}`);
      const r = engine.replaceDoc(mergeShow(engine.doc, imp, o), `IMPORTED ${imp.label.toUpperCase()}`, { keepUndo: o.mode === 'merge' || o.mode === 'sync' });
      if (r.ok) imports.delete(b.id);
      return r.ok ? { ...r, kept } : r;
    },
    // ---- kiosks: keys (Setup PIN) ----
    'GET /api/kiosk/keys': (q, b, req) => (isSetup(req) ? { ok: true, keys: Object.fromEntries(Object.keys(access?.kiosks || {}).map(id => [id, true])) } : { ok: false, setup: false, message: 'SETUP LOCKED' }),
    'POST /api/kiosk/key': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      if (!engine.show.kiosks?.[b.id]) return { ok: false, message: `NO KIOSK ${String(b.id).toUpperCase()}` };
      const key = crypto.randomBytes(18).toString('base64url');
      access = { ...(access || {}), kiosks: { ...(access?.kiosks || {}), [b.id]: { hash: kioskHash(key) } } };
      writeJsonAtomic(accessFile, access);
      return { ok: true, key, path: `/kiosk/${b.id}?key=${key}`, message: `NEW KEY FOR KIOSK ${String(b.id).toUpperCase()}: THE OLD LINK STOPS WORKING` };
    },
    'POST /api/kiosk/revoke': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      if (!access?.kiosks?.[b.id]) return { ok: false, message: 'NO KEY TO REVOKE' };
      const k = { ...access.kiosks }; delete k[b.id];
      access = { ...access, kiosks: k }; writeJsonAtomic(accessFile, access);
      return { ok: true, message: `KIOSK ${String(b.id).toUpperCase()} LOCKED OUT` };
    },
    'GET /api/help': q => { const t = q.get('topic') || ''; const text = helpFor(t); return text == null ? { ok: false, message: `NO HELP FOR ${t.toUpperCase()}` } : { ok: true, text, topics: TOPICS, keys: KEYS, short: SHORT, catalog: commandCatalog() }; },
    // ABOUT: which build is running, where, and whether a newer release is on the git remote. Read-only, no PIN.
    'GET /api/about': () => ({ ok: true, ...about() }),
    // Native qlx-profile (read-only fixture-mode inspection). No show mutation, no Patch apply, no sACN write.
    'GET /api/native/profile': (q) => {
      const bin = resolveQlxProfileBin({ bin: opts.qlxProfile });
      const profiles = profileCatalog(engine.doc);
      return {
        ok: true,
        available: !!bin,
        bin,
        showFile: showPath ? path.relative(ROOT, path.resolve(showPath)) : null,
        profiles,
        readOnly: true,
      };
    },
    'GET /api/native/profile/inspect': async (q) => {
      const profile = q.get('profile'), mode = q.get('mode');
      if (!profile || !mode) return { ok: false, message: 'PROFILE AND MODE REQUIRED' };
      const catalog = profileCatalog(engine.doc);
      const entry = catalog.find(p => p.id === profile);
      if (!entry) return { ok: false, message: `NO PROFILE ${String(profile).toUpperCase()}` };
      if (!entry.modes.includes(mode)) return { ok: false, message: `NO MODE ${String(profile).toUpperCase()}/${String(mode).toUpperCase()}` };
      return inspectShowMode({ showPath, profileId: profile, modeId: mode, bin: opts.qlxProfile });
    },
    // Native qlx-patch (Setup PIN): Design Book impact table → review → confirm → atomic apply. No sACN write.
    'GET /api/native/patch': (q, b, req) => {
      if (!isSetup(req)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const bin = resolveQlxPatchBin({ bin: opts.qlxPatch });
      return {
        ok: true,
        available: !!bin,
        bin,
        showFile: showPath ? path.relative(ROOT, path.resolve(showPath)) : null,
        profiles: profileCatalog(engine.doc),
        confirmRequired: true,
      };
    },
    'POST /api/native/patch/review': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      if (!showPath) return { ok: false, message: 'NO SHOW FILE' };
      const profile = String(b.profile || '').trim();
      const mode = String(b.mode || '').trim();
      if (!profile || !mode) return { ok: false, message: 'PROFILE AND MODE REQUIRED' };
      const draft = b.draft_mode ?? b.draftMode;
      if (draft == null || typeof draft !== 'object' || Array.isArray(draft)) {
        return { ok: false, message: 'DRAFT_MODE REQUIRED' };
      }
      // Disk must match the live document so qlx-patch fingerprints the same show the panel is editing.
      try { writeJsonAtomic(showPath, engine.doc); }
      catch (e) { return { ok: false, message: `SHOW NOT WRITABLE: ${String(e.message || e).toUpperCase()}` }; }
      const request = {
        profile,
        mode,
        draft_mode: draft,
        ...(b.revision != null ? { revision: String(b.revision) } : {}),
        ...(b.mode_base != null || b.modeBase != null ? { mode_base: String(b.mode_base ?? b.modeBase) } : {}),
        ...(b.candidate && typeof b.candidate === 'object' ? { candidate: b.candidate } : {}),
        moves: Array.isArray(b.moves) ? b.moves : [],
      };
      return reviewPatch({
        showPath,
        request,
        session: String(b.session || 'setup'),
        bin: opts.qlxPatch,
      });
    },
    'POST /api/native/patch/apply': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      if (!showPath) return { ok: false, message: 'NO SHOW FILE' };
      if (!b.confirm) return { ok: false, message: 'CONFIRMATION REQUIRED', problems: [{ code: 'confirmation-required', message: 'Apply needs confirm: true' }] };
      const token = String(b.token || '').trim();
      if (!token) return { ok: false, message: 'TOKEN REQUIRED' };
      const applied = await applyPatch({
        showPath,
        token,
        confirm: true,
        session: String(b.session || 'setup'),
        bin: opts.qlxPatch,
      });
      if (!applied.ok) return applied;
      // CLI wrote the show atomically; load it into the engine like IMPORT / RESTORE.
      let next;
      try { next = loadShowFile(showPath); }
      catch (e) { return { ok: false, message: `APPLIED ON DISK BUT RELOAD FAILED: ${String(e.message || e).toUpperCase()}` }; }
      if (next.errors?.length) {
        return { ok: false, message: `APPLIED ON DISK BUT RELOAD REFUSED: ${String(next.errors[0]).toUpperCase()}` };
      }
      const r = engine.replaceDoc(next.doc, 'NATIVE PATCH APPLY', { keepUndo: true });
      if (!r.ok) return r;
      return {
        ok: true,
        message: r.message || 'NATIVE PATCH APPLIED',
        fingerprint: applied.fingerprint,
        problems: applied.problems || [],
        showFile: path.relative(ROOT, path.resolve(showPath)),
      };
    },
    // sACN monitor: sources, universes, sync, and one universe's merged slots (?universe=n). Read-only, no PIN.
    'GET /api/sacn': q => (mon ? { ok: true, ...mon.snapshot({ universe: q.get('universe') ? +q.get('universe') : null }) } : { ok: false, message: 'SACN MONITOR OFF' }),
    'POST /api/sacn/watch': (q, b) => {
      if (!mon) return { ok: false, message: 'SACN MONITOR OFF' };
      const u = +b.universe;
      if (b.off) { if (showUniverses().includes(u)) return { ok: false, message: `UNIVERSE ${u} IS IN THE SHOW` }; mon.unwatch(u); return { ok: true }; }
      if (mon.watched.size >= 64 && !mon.watched.has(u)) return { ok: false, message: 'WATCH LIMIT 64 UNIVERSES' };
      return mon.watch(u) ? { ok: true } : { ok: false, message: 'UNIVERSE 1-63999' };
    },
    'GET /api/viewer': () => {
      if (!viewerOn) return { ok: false, message: 'VIEWER OFF' };
      packDir = resolvePackDir();
      return { ok: true, pack: viewerPackInfo(packDir), station: station != null ? String(station) : null, plain: true };
    },
    // STAGE plan placement on the show file: map { x, y } plus optional trim (ft, head height) and aim (degrees).
    // Setup PIN required. 3D drag in the viewer is deferred; this is the supported edit path.
    'POST /api/viewer/map': (q, b, req) => {
      if (!viewerOn) return { ok: false, message: 'VIEWER OFF' };
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP PIN' };
      const maps = b?.fixtures && typeof b.fixtures === 'object' && !Array.isArray(b.fixtures) ? b.fixtures
        : (b?.id != null && b.map ? { [b.id]: b.map } : null);
      if (!maps || !Object.keys(maps).length) return { ok: false, message: 'fixtures: { <id>: { x, y, trim?, aim? } }' };
      const doc = structuredClone(engine.doc);
      for (const [id, raw] of Object.entries(maps)) {
        if (!doc.fixtures?.[id]) return { ok: false, message: `NO FIXTURE ${String(id).toUpperCase()}` };
        if (raw == null) { delete doc.fixtures[id].map; continue; }
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: `FIXTURE ${String(id).toUpperCase()}: map must be { x, y, trim?, aim? }` };
        const cur = doc.fixtures[id].map || {};
        doc.fixtures[id].map = {
          x: raw.x != null ? raw.x : cur.x,
          y: raw.y != null ? raw.y : cur.y,
          ...(raw.trim != null || cur.trim != null ? { trim: raw.trim != null ? raw.trim : cur.trim } : {}),
          ...(raw.aim != null || cur.aim != null ? { aim: raw.aim != null ? raw.aim : cur.aim } : {}),
        };
        if (raw.trim === null) delete doc.fixtures[id].map.trim;
        if (raw.aim === null) delete doc.fixtures[id].map.aim;
      }
      const r = engine.replaceDoc(doc, 'VIEWER MAP', { keepUndo: true });
      if (!r.ok) return r;
      return { ok: true, message: r.message || 'MAP SAVED', fixtures: Object.fromEntries(Object.keys(maps).map(id => [id, engine.show.fixtures[id]?.map || null])) };
    },
    'POST /api/about/check': async () => { await updates.check(); return { ok: true, ...about() }; },
    'GET /api/setup/whoami': (q, b, req) => ({ setup: isSetup(req), pinSet: pinSet() }),
    'POST /api/setup/unlock': (q, b, req) => {
      const addr = req.socket.remoteAddress, now = Date.now();
      const tries = (badPins.get(addr) || []).filter(t => now - t < 60000);
      if (tries.length >= 5) return { ok: false, message: 'TOO MANY TRIES, WAIT A MINUTE' };
      if (!pinSet()) {
        if (!(typeof b.pin === 'string' && /^\S{4,12}$/.test(b.pin))) return { ok: false, needPin: true, message: 'SET A SETUP PIN: 4 TO 12 CHARACTERS' };
        const salt = crypto.randomBytes(16).toString('hex');
        access = { ...(access || {}), salt, iter: PIN_ITER, hash: pinHash(b.pin, salt, PIN_ITER) };   // kiosk keys stay
        writeJsonAtomic(accessFile, access);
      } else if (!pinOk(b.pin)) { tries.push(now); badPins.set(addr, tries); return { ok: false, message: 'WRONG PIN' }; }
      const key = crypto.randomBytes(24).toString('hex');
      sessions.set(key, now + timeoutMs);
      return { ok: true, key, message: 'SETUP UNLOCKED' };
    },
    'POST /api/setup/lock': (q, b, req) => { sessions.delete(req.headers['x-qlx-setup']); return { ok: true, message: 'LOCKED' }; },
    // TOOLS > SETTINGS > APP: anyone reads them (every tablet uses them), only Setup changes them.
    'GET /api/settings': () => ({ ok: true, settings: appSettings, defs: APP_SETTINGS }),
    'POST /api/settings': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP PIN' };
      const r = appSettingsEdit(appSettings, b?.set);
      if (!r.ok) return r;
      try { writeJsonAtomic(settingsFile, r.settings); }
      catch (e) { return { ok: false, message: `NOT SAVED: ${e.code || e.message}` }; }
      appSettings = r.settings;
      hub?.broadcast({ type: 'settings', settings: appSettings });
      return { ok: true, settings: appSettings, message: r.message };
    },
  };

  // The socket's address, not X-Forwarded-For: a header anyone can write would let a tablet sign as another.
  // Operator and mode are what the panel says about itself (x-qlx-operator, x-qlx-mode); a label, not a login.
  const MODES = new Set(['run', 'edit', 'setup']);
  const headerText = (req, name, max) => {
    const raw = req.headers[name];
    if (typeof raw !== 'string' || !raw) return null;
    let s = raw;
    try { s = decodeURIComponent(raw); } catch {}
    return s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) || null;
  };
  const whoFor = req => ({
    ip: String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '') || null,
    operator: headerText(req, 'x-qlx-operator', 40),
    device: headerText(req, 'user-agent', 200),
    mode: MODES.has(req.headers['x-qlx-mode']) ? req.headers['x-qlx-mode'] : null,
    setup: isSetup(req),
  });
  const handler = (req, res) => requestWho.run(whoFor(req), () => handle(req, res));
  const handle = async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const key = `${req.method} ${url.pathname}`;
    try {
      if (routes[key]) {
        // An import upload (a whole show, an MVR with its models) may be tens of MB as base64.
        const body = req.method === 'POST' ? await readBody(req, url.pathname === '/api/import/read' ? 80e6 : 2e6) : {};
        const r = await routes[key](url.searchParams, body, req);
        if (r?.download) {
          res.writeHead(200, { 'content-type': r.download.type || 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${r.download.name.replace(/[^\w.-]/g, '_')}"`, 'cache-control': 'no-store' });
          return res.end(r.download.body);
        }
        return send(res, r && r.setup === false ? 403 : 200, r);
      }
      // A kiosk's own two calls: its state (GET) and a fire (POST .../fire), each with the kiosk's key.
      const km = url.pathname.match(/^\/api\/k\/([a-z0-9_-]+)(\/fire)?$/i);
      if (km) {
        const body = req.method === 'POST' ? await readBody(req) : {};
        const K = kioskFor(km[1], body.key ?? url.searchParams.get('key') ?? req.headers['x-qlx-kiosk']);
        // SETUP > KIOSKS previews a kiosk with the Setup session: what it shows, never a fire.
        const pv = url.searchParams.get('preview'), pvExp = pv && sessions.get(pv);
        if (!K && pvExp && pvExp > Date.now() && engine.show.kiosks?.[km[1]] && !km[2]) return send(res, 200, { ...kioskState(engine.show.kiosks[km[1]]), preview: true });
        if (!K && pv) return send(res, 403, { ok: false, message: 'PREVIEW: UNLOCK SETUP AGAIN (THE SETUP SESSION ENDED)' });
        if (!K) return send(res, 403, { ok: false, message: 'THIS KIOSK IS NOT SET UP: ASK FOR A NEW LINK' });
        if (km[2]) return req.method === 'POST' ? send(res, 200, kioskFire(K, body)) : send(res, 405, { ok: false, message: 'POST' });
        return send(res, 200, kioskState(K));
      }
      if (req.method !== 'GET') return send(res, 404, { ok: false, message: 'NOT FOUND' });
      if (url.pathname === '/' || url.pathname === '/setup' || url.pathname === '/setup/') return serveFile(res, 'look/index.html');
      if (url.pathname === '/status') return serveFile(res, 'look/status.html');
      if (url.pathname === '/sacn' || url.pathname === '/sacn/') return serveFile(res, 'sacn/index.html');
      if (!viewerOn && /^\/viewer(\/|$)/.test(url.pathname)) return send(res, 404, 'not found', 'text/plain');
      if (url.pathname === '/viewer' || url.pathname === '/viewer/') return serveFile(res, 'viewer/index.html');
      // The viewer pack: two fixed file names from the pack folder, nothing else from it.
      const pk = url.pathname.match(/^\/viewer\/pack\/([a-z.]+)$/);
      if (pk) {
        const f = packDir && VIEWER_PACK_FILES[pk[1]];
        if (!f) return send(res, 404, 'not found', 'text/plain');
        return fs.readFile(path.join(packDir, pk[1]), (e, data) => {
          if (e) return send(res, 404, 'not found', 'text/plain');
          res.writeHead(200, { 'content-type': f, 'cache-control': 'no-cache' }); res.end(data);
        });
      }
      // Installable panel (PWA): the manifest, and a service worker that keeps the app files for a reload with
      // the engine away. Live state, the API and the WebSocket are never cached.
      if (url.pathname === '/manifest.webmanifest') return send(res, 200, JSON.stringify(manifest(url.searchParams)), 'application/manifest+json; charset=utf-8');
      if (url.pathname === '/sw.js') return fs.readFile(path.join(PUBLIC, 'look/sw.js'), 'utf8', (e, data) => {
        if (e) return send(res, 404, 'not found', 'text/plain');
        res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-cache', 'service-worker-allowed': '/' });
        res.end(data.replace('__QLX_VERSION__', `${VERSION}-${build.commit || ''}`));
      });
      // This box's CA certificate, for a tablet to trust once (docs/INSTALL.md). Served on HTTP too, since that's
      // how a tablet gets it before it trusts HTTPS. The public certificate only: the key never leaves the box.
      if (url.pathname === '/qlx-ca.crt') {
        if (!tlsInfo?.caDer) return send(res, 404, 'not found', 'text/plain');
        res.writeHead(200, { 'content-type': 'application/x-x509-ca-cert', 'content-disposition': 'attachment; filename="qlx-ca.crt"', 'cache-control': 'no-store' });
        return res.end(tlsInfo.caDer);
      }
      if (/^\/kiosk\/[a-z0-9_-]+\/?$/i.test(url.pathname)) return serveFile(res, 'look/kiosk.html');
      if (/^\/(look|v2|viewer|sacn)\//.test(url.pathname)) return serveFile(res, decodeURIComponent(url.pathname.slice(1)));
      if (url.pathname === '/help') return send(res, 200, cheatSheetHtml({ title: `QLX command line · ${engine.show.name || 'show'}` }), 'text/html; charset=utf-8');
      if (url.pathname === '/help.csv') {
        res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="qlx-commands.csv"', 'cache-control': 'no-cache' });
        return res.end(commandCatalogCsv());
      }
      // The panel runs the same parser and show compiler as the server (live check of the command line), so the
      // pure modules they need are served as ES modules. Nothing that touches Node, files or the network.
      if (url.pathname.startsWith('/qlx-src/')) {
        const rel = url.pathname.slice('/qlx-src/'.length);
        if (!BROWSER_MODULES.has(rel)) return send(res, 404, 'not found', 'text/plain');
        return fs.readFile(path.join(HERE, rel), (e, data) => {
          if (e) return send(res, 404, 'not found', 'text/plain');
          res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-cache' }); res.end(data);
        });
      }
      return send(res, 404, 'not found', 'text/plain');
    } catch (e) { send(res, 400, { ok: false, message: String(e.message).toUpperCase() }); }
  };
  const server = http.createServer(handler);
  // WebSocket: state on every change, the show on every edit, the trigger log, and levels for the spaces a page
  // asks for ({ type: 'levels', spaces: [...], stage: true } to subscribe; stage = the stage map's view).
  hub = new WsHub({
    path: '/ws',
    onOpen: c => { c.opts = { events: true, levels: null }; hub.send(c, { type: 'hello', version: VERSION }); },
    onMessage: (c, m) => {
      if (m?.type === 'levels') c.opts.levels = Array.isArray(m.spaces) && m.spaces.length
        ? { spaces: m.spaces.map(String).slice(0, 50), stage: !!m.stage, programmer: m.programmer === true } : null;
      // { type: 'sacn', on: true, universe: n|null } to get the monitor's snapshot four times a second.
      if (m?.type === 'sacn') c.opts.sacn = m.on === false || !mon ? null : { universe: Number.isInteger(+m.universe) && +m.universe > 0 ? +m.universe : null };
      // { type: 'show' }: the show summary and state now, for a client that cannot fetch /api/look (another origin).
      if (m?.type === 'show') { hub.send(c, { type: 'show', show: summary() }); hub.send(c, { type: 'state', state: runtimeState() }); }
      // { type: 'render', space, look }: a look's swatches without taking it (/api/preview over the socket). Read only.
      if (m?.type === 'render') {
        const sp = String(m.space ?? ''), look = m.look == null ? null : String(m.look);
        const r = engine.show.spaces[sp] ? engine.preview(sp, look) : null;
        hub.send(c, r ? { type: 'render', space: sp, look, label: look ? (engine.show.looks[look]?.name ?? look) : 'HOME', ...spaceSwatches(engine.show.spaces[sp].fixtures, r) }
          : { type: 'render', space: sp, look, error: 'NO SUCH SPACE OR LOOK' });
      }
    },
  });
  hub.attach(server);
  let lastState = -1, lastStateAt = 0, lastLevels = 0, lastSacn = 0;
  const pump = setInterval(() => {
    const now = Date.now();
    if (!out) engine.tick();
    if (engine.runtime.seq !== lastState || now - lastStateAt >= 500) {
      lastState = engine.runtime.seq; lastStateAt = now;
      hub.broadcast({ type: 'state', state: runtimeState() });
    }
    if (mon && now - lastSacn >= 250) {
      lastSacn = now;
      const subs = [...hub.clients].filter(c => c.opts?.sacn);
      const snaps = new Map();
      for (const c of subs) { const u = c.opts.sacn.universe; if (!snaps.has(u)) snaps.set(u, { type: 'sacn', ...mon.snapshot({ universe: u }) }); hub.send(c, snaps.get(u)); }
    }
    if (now - lastLevels >= 100) {
      lastLevels = now;
      const previews = new Map();
      for (const c of hub.clients) {
        const sub = c.opts?.levels;
        if (!sub) continue;
        if (sub.programmer) {
          const key = JSON.stringify(sub.spaces);
          if (!previews.has(key)) previews.set(key, programmerLevels(sub.spaces));
          hub.send(c, { type: 'programmerLevels', seq: showSeq, spaces: previews.get(key) });
        } else hub.send(c, { type: 'levels', stage: sub.stage, spaces: levels(sub.spaces, sub.stage) });
      }
    }
    if (tsl) { const force = now - tslForce > 2000; if (force) tslForce = now; try { tsl.send(tslTargets(), { force }); } catch (e) { health.tsl = { error: e.message }; } }
  }, 100);
  const housekeeping = setInterval(saveState, 500);

  const reload = () => {
    try {
      const r = loadShowFile(showPath);
      warnings = r.warnings;
      engine.setShow(r.show); engine.doc = r.doc;
      showChanged();
      log(`Reloaded ${showPath}`);
      return true;
    } catch (e) { warn(`Reload refused, still running the old show:\n${e.message}`); return false; }
  };

  await new Promise((ok, bad) => { server.once('error', bad); server.listen(opts.port ?? 8080, opts.host || undefined, ok); });
  const port = server.address().port;
  // HTTPS beside HTTP (opts.https): this box's own CA and engine certificate, or --cert/--key. A failure here
  // (port taken, bad files) is logged and shown on ABOUT; plain HTTP keeps running.
  if (opts.https) {
    try {
      tlsInfo = opts.cert && opts.key ? fileTls(opts.cert, opts.key) : boxTls(opts.tlsDir || path.join(opts.data || path.join(os.homedir(), 'QLX'), 'tls'), { log });
      if (tlsInfo.outside.length) warn(`HTTPS: the CA can't vouch for ${tlsInfo.outside.join(', ')}. Delete ${tlsInfo.dir} to make a new CA, then trust it on each tablet again.`);
      secure = https.createServer({ key: tlsInfo.key, cert: tlsInfo.cert }, handler);
      hub.attach(secure);
      await new Promise((ok, bad) => { secure.once('error', bad); secure.listen(opts.httpsPort ?? 8443, opts.host || undefined, ok); });
    } catch (e) { tlsError = e.message; secure = null; warn(`HTTPS off: ${e.message}`); }
  }
  const close = () => new Promise(ok => {
    clearInterval(pump); clearInterval(housekeeping); updates.stop(); saveState();
    rt?.close(); cc?.close(); osc?.close(); out?.close(); mon?.close(); tsl?.close();
    for (const c of hub.clients) c.socket.destroy();
    secure?.closeAllConnections?.(); secure?.close();
    server.close(() => ok());
  });
  log(`QLX look server ${VERSION}: ${engine.show.name} on http://localhost:${port}/${secure ? ` and https://localhost:${secure.address().port}/` : ''}`);
  log(`  RossTalk TCP ${rtPort || 'off'}, closures UDP ${ccPort || 'off'}, OSC UDP ${oscPort || 'off'}, sACN ${out ? 'on' : 'off'}, sACN monitor ${mon ? 'on' : 'off'}, TSL ${tsl ? 'on' : 'off'}`);
  log(viewerOn ? `  Viewer /viewer (pack: ${packDir || 'none, rig from show map · plain toggle in HUD'}), sACN view /sacn` : '  Viewer off, sACN view /sacn');
  return { server, secure, httpsPort: secure?.address()?.port ?? null, engine, port, close, reload, handleOsc, remoteLine };
}

// ---- command line entry (also the Windows / Mac single-file build: tools/sea/) ----
export function main(argv) {
  const a = parseArgs(argv);
  if (a.version) { console.log(`QLX ${VERSION}`); return null; }
  const num = v => (v === undefined ? undefined : +v);
  return startLookServer({
    show: a.show, station: a.station, data: a.data, shows: a.shows ?? process.env.QLX_SHOWS, port: num(a.port), host: a.host, rosstalk: num(a.rosstalk), closures: num(a.closures), osc: num(a.osc),
    sacn: a['no-sacn'] ? false : undefined, sacnMonitor: a['no-sacn-monitor'] ? false : a['sacn-monitor'] ? true : undefined, viewer: a['no-viewer'] ? false : undefined, viewerPack: a['viewer-pack'] ?? process.env.QLX_VIEWER_PACK, tsl: a['no-tsl'] ? false : undefined, unicast: a.unicast, iface: a.iface, state: a.state, log: a.log,
    setupPin: a['setup-pin'] ?? process.env.QLX_SETUP_PIN, setupTimeout: a['setup-timeout'], updateCheck: !a['no-update-check'],
    // HTTPS on by default beside HTTP: --no-https, --https-port=8443, --cert=… --key=… (own certificate), --tls-dir=…
    https: !a['no-https'] && process.env.QLX_HTTPS !== '0', httpsPort: num(a['https-port']), cert: a.cert, key: a.key, tlsDir: a['tls-dir'] ?? process.env.QLX_TLS_DIR,
  }).then(s => {
    process.on('SIGHUP', () => s.reload());
    const stop = () => s.close().then(() => process.exit(0));
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
    return s;
  }).catch(e => { console.error(e.message); process.exit(2); });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
