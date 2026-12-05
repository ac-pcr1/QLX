// Every change to the lighting goes through one command shape, so it can be run here or handed to
// the peer copy as data. Pure JavaScript with no Node imports.
import { handleRossTalk, handleClosure } from './triggers.js';

// cmd = { op, ...args, source, by, broadcast? }
//   broadcast: true marks an input that reaches both copies at once (RossTalk over TCP, closures over
//   UDP). Those are matched between the copies instead of being forwarded.
// Commands that come from a trigger (a switcher, a closure, Companion, a panel button) go in the trigger-to-look log
// with the input that sent them and what they did.
const TRIGGER_OPS = new Set(['fire', 'onair', 'panic', 'release', 'chase', 'stopChase', 'rundownGo', 'rundownCue', 'rosstalk', 'closure', 'list']);
export function describeInput(cmd) {
  const src = cmd.source || 'api';
  const input = cmd.op === 'rosstalk' ? `RossTalk "${String(cmd.text || '').slice(0, 80)}"`
    : cmd.op === 'closure' ? `Closure ${cmd.n} ${cmd.state === 'open' ? 'open' : 'close'}`
    : `${{ companion: 'Companion', panel: 'Panel', rundown: 'Rundown', api: 'API', system: 'System' }[src] || src} ${cmd.op}${cmd.op === 'list' ? ` ${String(cmd.verb || 'go').toUpperCase()} ${cmd.list}${cmd.q != null ? `/${cmd.q}` : ''}` : cmd.look ? ` ${cmd.look}` : cmd.chase ? ` ${cmd.chase}` : cmd.op === 'onair' ? (cmd.on ? ' on' : ' off') : ''}${cmd.space ? ` (${cmd.space})` : ''}`;
  return { source: cmd.op === 'rosstalk' || cmd.op === 'closure' ? cmd.op : src, input, by: String(cmd.by || src).slice(0, 60) };
}
export function execCommand(engine, triggers, cmd, ctx = {}) {
  if (!TRIGGER_OPS.has(cmd.op) || !engine.beginTrigger) return runCommand(engine, triggers, cmd, ctx);
  const prev = engine.beginTrigger();
  let r, err;
  try { r = runCommand(engine, triggers, cmd, ctx); } catch (e) { err = e; }
  engine.endTrigger(prev, describeInput(cmd), r, err);
  if (err) throw err;
  return r;
}
function runCommand(engine, station, cmd, ctx) {
  const triggers = engine.triggerMap ? engine.triggerMap(station) : station;
  const o = { source: cmd.source || 'api', by: cmd.by || cmd.source || 'api', override: !!cmd.override };
  switch (cmd.op) {
    case 'fire': return engine.fire(cmd.space, cmd.look, { ...o, fade: cmd.fade });
    case 'onair': return engine.setOnAir(cmd.space, !!cmd.on, o);
    case 'panic': return engine.panic(cmd.space || 'all', o);
    case 'release': return engine.release(cmd.space || 'all', o);
    case 'trim': return engine.setTrim(cmd.space, cmd.group, cmd.value, o);
    case 'trimStep': {
      const S = engine.space(cmd.space);
      return engine.setTrim(S.id, cmd.group, (S.trims[cmd.group] ?? 0) + Number(cmd.step || 0), o);
    }
    case 'cct': return engine.setCct(cmd.space, cmd.kelvin, o);
    case 'cctAll': return engine.setCctAll(cmd.kelvin, o);
    case 'sensor': { const r = engine.sensorReading(cmd.space, cmd.lux); ctx.onSensor?.(cmd); return r; }
    case 'sensorMode': return engine.setSensorMode(cmd.space, cmd.mode || {}, o);
    case 'keepOn': return engine.touch(cmd.space, o);
    case 'link': return engine.setLink(cmd.space, cmd.to || null, o);
    case 'lookPlayback': return engine.setLookPlayback(cmd.space, cmd.look, { priority: cmd.priority, intensity: cmd.intensity }, { by: o.by });
    case 'subSave': return engine.saveSub(cmd.space, { id: cmd.id, label: cmd.label, channels: cmd.channels, fixtures: cmd.fixtures, groups: cmd.groups, priority: cmd.priority, intensity: cmd.intensity, inhibit: cmd.inhibit }, { ...o, by: o.by });
    case 'subDelete': return engine.deleteSub(cmd.space, cmd.id, o);
    case 'subLevel': return engine.setSubLevel(cmd.space, cmd.id, cmd.level, { ...o, time: cmd.time ?? null });
    case 'manual': return engine.setManual(cmd.space, { channels: cmd.channels, release: cmd.release, clear: !!cmd.clear }, o);
    case 'park': return engine.setPark(cmd.space, { channels: cmd.channels, release: cmd.release, clear: !!cmd.clear }, o);
    case 'saveLook': return engine.saveLook(cmd.space, cmd.look, cmd.def, { by: o.by, note: cmd.note || '' });
    case 'cueSave': return engine.saveCueLooks(cmd.space, cmd.cues, { by: o.by, note: cmd.note || '' });
    case 'saveCurrent': return engine.saveCurrentAsLook(cmd.space, cmd.look, { by: o.by, label: cmd.label, note: cmd.note || 'Saved from current output' });
    case 'capture': {
      // frames travel with the command (base64), so whichever copy leads saves what this copy saw
      const frames = Object.fromEntries(Object.entries(cmd.frames || {}).map(([u, b64]) => [u, decodeB64(b64)]));
      return engine.captureLook(cmd.space, cmd.look, frames, { by: o.by, label: cmd.label });
    }
    case 'preview': return engine.setPreview(cmd.space, cmd.def || null, { ...o, fade: cmd.fade });
    case 'deleteLook': return engine.deleteLook(cmd.space, cmd.look, { by: o.by });
    case 'rollback': return engine.rollback(cmd.space, cmd.look, cmd.version, { by: o.by });
    case 'universePriority': return engine.setUniversePriority(cmd.universe, cmd.priority ?? null, { by: o.by });
    case 'tsl': return engine.setTsl(cmd.space, cmd.tsl ?? null, { by: o.by });
    case 'triggers': return engine.setTriggers(cmd.triggers ?? null, { by: o.by });
    case 'programmerPin': return engine.setProgrammerPin(cmd.access || null, { by: o.by });
    case 'rig': return engine.editRig(cmd.space, cmd.action, cmd.args || {}, { by: o.by, override: o.override });
    case 'chase': return engine.fireChase(cmd.space, cmd.chase, { ...o, loop: cmd.loop });
    case 'rundown': return engine.setRundown(cmd.rows ?? null, o);
    case 'rundownCue': return engine.rundownCue({ row: cmd.row, step: cmd.step, by: o.by });
    case 'rundownGo': return engine.rundownGo({ ...o, row: cmd.row });
    case 'stopChase': return engine.stopChase(cmd.space, o);
    case 'rosstalk': return handleRossTalk(engine, triggers, String(cmd.text || ''), o.by) || { ok: false, message: 'Empty RossTalk line' };
    // cue lists: playback, then edits (programmer only at the server)
    case 'list': return engine.listCommand(cmd.space || null, cmd.list, cmd.verb, { ...o, q: cmd.q ?? null, time: cmd.time ?? null });
    case 'listSave': return engine.saveList(cmd.space, cmd.list, cmd.data || {}, { by: o.by });
    case 'listDelete': return engine.deleteList(cmd.space, cmd.list, { by: o.by });
    case 'listOptions': return engine.setListOptions(cmd.space, cmd.list, cmd.options || {}, { by: o.by });
    case 'cueRecord': return engine.recordCue(cmd.space, cmd.list, cmd.q ?? null, { values: cmd.values ?? undefined, mode: cmd.mode, label: cmd.label, time: cmd.time, by: o.by });
    case 'cueUpdate': return engine.updateCue(cmd.space, cmd.list, { q: cmd.q ?? null, values: cmd.values ?? undefined, mode: cmd.mode, by: o.by });
    case 'cueDelete': return engine.deleteCue(cmd.space, cmd.list, cmd.q, { mode: cmd.mode || 'cue-only', by: o.by });
    case 'cueEdit': return engine.editCue(cmd.space, cmd.list, cmd.q, cmd.patch || {}, { by: o.by });
    case 'closure': return handleClosure(engine, triggers, Number(cmd.n), cmd.state === 'open' ? 'open' : 'close', o.by);
    default: throw new Error(`Unknown command: ${cmd.op}`);
  }
}

// The identity of a broadcast input, for matching the same press seen by both copies.
export function inputKey(cmd) {
  if (cmd.op === 'rosstalk') return `rosstalk|${cmd.text}`;
  if (cmd.op === 'closure') return `closure|${cmd.n}|${cmd.state}`;
  return `${cmd.op}|${JSON.stringify(cmd)}`;
}

export function encodeB64(u8) {
  if (typeof Buffer !== 'undefined') return Buffer.from(u8).toString('base64');
  let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s);
}
function decodeB64(b64) {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}
