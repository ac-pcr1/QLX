// Trigger map: what a RossTalk line or a contact closure does. Pure JavaScript, no Node imports.

// Run one trigger action from config.triggers against the engine.
export function runAction(engine, action, source, by) {
  if (!action) return { ok: false, message: 'No action mapped' };
  const opts = { source, by: by || source };
  // Rundown actions, for whatever the PCR sends playlist cues with: {"rundown": "go"|"next"|"back"}, optional "row".
  if (action.rundown) {
    const k = String(action.rundown).toLowerCase();
    if (k === 'go') return engine.rundownGo({ ...opts, row: action.row });
    if (k === 'next' || k === 'back') return engine.rundownCue({ step: k === 'next' ? 1 : -1, by: opts.by });
    if (k === 'cue') return engine.rundownCue({ row: action.row, by: opts.by });
    return { ok: false, message: 'Rundown action is go, next, back or cue' };
  }
  // Cue lists: {"list": "2", "space"?: "main", "verb"?: "go"|"back"|"hold"|"release", "cue"?: "14", "time"?: 2}. A cue means GOTO.
  if (action.list != null) return engine.listCommand(action.space || null, String(action.list), action.cue != null ? 'goto' : action.verb || 'go', { ...opts, q: action.cue ?? null, time: action.time ?? null });
  if (action.panic) return engine.panic(action.panic, opts);
  if (action.release) return engine.release(action.release, opts);
  if ('onair' in action) return engine.setOnAir(action.space, action.onair, opts);
  if (action.space && action.chase) return engine.fireChase(action.space, action.chase, opts);
  if (action.space && action.stopChase) return engine.stopChase(action.space, opts);
  if (action.space && action.look) return engine.fire(action.space, action.look, opts);
  return { ok: false, message: 'Action not understood' };
}

// Parse one RossTalk line. Mapped strings win; then the built-in commands.
export function handleRossTalk(engine, triggers, line, by = 'rosstalk') {
  const text = line.replace(/[\r\n]+$/, '');
  if (!text.trim()) return null;
  const mapped = triggers.rosstalk?.[text];
  if (mapped) return runAction(engine, mapped, 'rosstalk', by);
  let m;
  if ((m = text.match(/^GPI\s+(\d+)$/))) return runAction(engine, triggers.gpi?.[m[1]], 'gpi', by);
  if ((m = text.match(/^CC\s+(\d+\/\d+\/\d+)$/))) return runAction(engine, triggers.cc?.[m[1]], 'cc', by);
  if ((m = text.match(/^RUNDOWN\s+GO(?:\s+(\d+))?$/i))) return engine.rundownGo({ source: 'rundown', by, row: m[1] == null ? undefined : +m[1] });
  if ((m = text.match(/^RUNDOWN\s+(NEXT|BACK)$/i))) return engine.rundownCue({ step: m[1].toUpperCase() === 'NEXT' ? 1 : -1, by });
  if ((m = text.match(/^RUNDOWN\s+CUE\s+(\d+)$/i))) return engine.rundownCue({ row: +m[1], by });
  // Cue lists: GO LIST [space] 2, BACK LIST [space] 2, HOLD LIST [space] 2, RELEASE LIST [space] 2 [TIME t], GOTO [space] 2/14 [TIME t]
  if ((m = text.match(/^(GO|BACK|HOLD|RELEASE)\s+LIST\s+(\S+)(?:\s+(\S+))?(?:\s+TIME\s+(\d+(?:\.\d+)?))?$/i))) {
    const [space, list] = m[3] != null ? [m[2], m[3]] : [null, m[2]];
    return engine.listCommand(space, list, m[1], { source: 'rosstalk', by, time: m[4] != null ? +m[4] : null });
  }
  if ((m = text.match(/^GOTO\s+(?:(\S+)\s+)?(?:CUE\s+)?([\w.-]+)\/(\d+(?:\.\d+)?)(?:\s+TIME\s+(\d+(?:\.\d+)?))?$/i)))
    return engine.listCommand(m[1] || null, m[2], 'goto', { source: 'rosstalk', by, q: m[3], time: m[4] != null ? +m[4] : null });
  if ((m = text.match(/^LOOK\s+(\S+)\s+(\S+)$/))) return engine.fire(m[1], m[2], { source: 'rosstalk', by });
  if ((m = text.match(/^CHASE\s+(\S+)\s+(\S+)$/))) return engine.fireChase(m[1], m[2], { source: 'rosstalk', by });
  if ((m = text.match(/^STOPCHASE\s+(\S+)$/))) return engine.stopChase(m[1], { source: 'rosstalk', by });
  if ((m = text.match(/^ONAIR\s+(\S+)\s+([01])$/))) return engine.setOnAir(m[1], m[2] === '1', { source: 'rosstalk', by });
  if ((m = text.match(/^PANIC\s+(\S+)$/))) return engine.panic(m[1].toLowerCase() === 'all' ? 'all' : m[1], { source: 'rosstalk', by });
  if ((m = text.match(/^RELEASE\s+(\S+)$/))) return engine.release(m[1].toLowerCase() === 'all' ? 'all' : m[1], { source: 'rosstalk', by });
  engine.log('unmapped', { source: 'rosstalk', text: text.slice(0, 120) });
  return { ok: false, message: 'Unmapped RossTalk command' };
}

// Contact closures. A GPI-to-network box (or the simulator) sends "CLOSE n" / "OPEN n" over UDP.
export function handleClosure(engine, triggers, n, state, by = 'closure') {
  const map = triggers.closures?.[String(n)];
  if (!map) { engine.log('unmapped', { source: 'closure', input: n, state }); return { ok: false, message: `Closure ${n} not mapped` }; }
  if (state === 'open') return map.onOpen ? runAction(engine, map.onOpen, 'closure', by) : { ok: true, ignored: true };
  return runAction(engine, map, 'closure', by);
}

