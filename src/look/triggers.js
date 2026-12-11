// QLX look engine: control-room inputs to commands. RossTalk lines (TCP 7788) and contact closures.
// Pure JavaScript, no Node imports.
//
// RossTalk, first match wins:
//   exact text mapped in show.triggers.rosstalk        "macro on STUDIO_A-NIGHT"
//   GPI nn                                             mapped in show.triggers.gpi (RossTalk's own GPI verb)
//   LOOK <space> <look>         TAKE <look>            base look
//   OVERLAY <space> <overlay> ON|OFF                   overlay (a hit needs only ON)
//   HIT <space> <overlay>                              same as OVERLAY ... ON
//   RELEASE <space>|ALL
//   FX <space> <fx> [ON|OFF]    FX <space> ALL OFF    FX start / stop
//   FXRATE <space> <fx> <hz> | BPM <n> | PERIOD <s> | RESET   live rate; the phase carries on
//   BUS <space> <recipe> [ON|OFF]   BUS <space> ALL OFF   live effects bus (not show FX)
//   FXGM <space>|ALL <0-100> [TIME t]                 effects grand master (bus only)
//   BACK <space>|ALL                                  un-take: the look before the last TAKE or RELEASE
//   SAFE <space>|ALL [OFF]      PANIC <space>|ALL      work light
//   GM <space>|ALL <0-100> [TIME t]
//   BLACKOUT <space>|ALL [OFF]
//   ONAIR <space>|ALL [OFF]                           tally: on air keeps the programmer off stage
// RossTalk is case sensitive for mapped text (as the switcher sends it); the built-in verbs are not.

const lc = s => s.toLowerCase();

// Run one command or a list of them; the result is the first failure, else the last result.
export function execAll(engine, cmds, opts) {
  if (!Array.isArray(cmds)) return engine.exec(cmds, opts);
  let last = { ok: true };
  for (const c of cmds) { const r = engine.exec(c, opts); if (!r.ok) return r; last = r; }
  return last;
}
const spaceArg = s => (lc(s) === 'all' ? 'all' : s);

export function rossTalkCommand(show, line) {
  const text = String(line).replace(/[\r\n]+$/, '');
  if (!text.trim()) return null;
  if (show.triggers.rosstalk[text]) return { cmd: show.triggers.rosstalk[text], input: `RossTalk "${text}"` };
  let m;
  if ((m = text.match(/^GPI\s+(\d+)$/i))) {
    const n = String(+m[1]);
    const cmd = show.triggers.gpi[n] ?? show.triggers.gpi[m[1]];
    return cmd ? { cmd, input: `GPI ${n}` } : { error: `GPI ${n} NOT MAPPED`, input: `GPI ${n}` };
  }
  const input = `RossTalk "${text.slice(0, 80)}"`;
  if ((m = text.match(/^LOOK\s+(\S+)\s+(\S+)$/i))) return { cmd: { op: 'fire', space: m[1], look: m[2] }, input };
  if ((m = text.match(/^TAKE\s+(\S+)$/i))) return { cmd: { op: 'fire', look: m[1] }, input };
  if ((m = text.match(/^OVERLAY\s+(\S+)\s+(\S+)\s+(ON|OFF)$/i))) return { cmd: { op: 'overlay', space: m[1], overlay: m[2], on: lc(m[3]) === 'on' }, input };
  if ((m = text.match(/^HIT\s+(\S+)\s+(\S+)$/i))) return { cmd: { op: 'overlay', space: m[1], overlay: m[2], on: true }, input };
  if ((m = text.match(/^FX\s+(\S+)\s+ALL\s+OFF$/i))) return { cmd: { op: 'fx', space: m[1], fx: 'all', on: false }, input };
  if ((m = text.match(/^FX\s+(\S+)\s+(\S+)(?:\s+(ON|OFF))?$/i))) return { cmd: { op: 'fx', space: m[1], fx: m[2], on: lc(m[3] || 'on') === 'on' }, input };
  if ((m = text.match(/^FXRATE\s+(\S+)\s+(\S+)\s+(?:(RESET)|(BPM|PERIOD)\s+(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?))$/i))) {
    const rate = m[3] ? null : m[4] ? { [lc(m[4])]: +m[5] } : { hz: +m[6] };
    return { cmd: { op: 'fxrate', space: m[1], fx: m[2], rate }, input };
  }
  if ((m = text.match(/^BUS\s+(\S+)\s+ALL\s+OFF$/i))) return { cmd: { op: 'bus', space: m[1], recipe: 'all', on: false }, input };
  if ((m = text.match(/^BUS\s+(\S+)\s+(\S+)(?:\s+(ON|OFF))?$/i))) return { cmd: { op: 'bus', space: m[1], recipe: m[2], on: lc(m[3] || 'on') === 'on' }, input };
  if ((m = text.match(/^FXGM\s+(\S+)\s+(\d+(?:\.\d+)?)(?:\s+TIME\s+(\d+(?:\.\d+)?))?$/i))) return { cmd: { op: 'fxgm', space: spaceArg(m[1]), level: +m[2], ...(m[3] != null ? { time: +m[3] } : {}) }, input };
  if ((m = text.match(/^RELEASE\s+(\S+)$/i))) return { cmd: { op: 'release', space: spaceArg(m[1]) }, input };
  if ((m = text.match(/^BACK\s+(\S+)$/i))) return { cmd: { op: 'back', space: spaceArg(m[1]) }, input };
  if ((m = text.match(/^(?:SAFE|PANIC)\s+(\S+)(?:\s+(OFF|ON))?$/i))) return { cmd: { op: 'panic', space: spaceArg(m[1]), on: lc(m[2] || 'on') === 'on' }, input };
  if ((m = text.match(/^GM\s+(\S+)\s+(\d+(?:\.\d+)?)(?:\s+TIME\s+(\d+(?:\.\d+)?))?$/i))) return { cmd: { op: 'gm', space: spaceArg(m[1]), level: +m[2], ...(m[3] != null ? { time: +m[3] } : {}) }, input };
  if ((m = text.match(/^BLACKOUT\s+(\S+)(?:\s+(OFF|ON))?$/i))) return { cmd: { op: 'blackout', space: spaceArg(m[1]), on: lc(m[2] || 'on') === 'on' }, input };
  if ((m = text.match(/^ONAIR\s+(\S+)(?:\s+(OFF|ON))?$/i))) return { cmd: { op: 'onair', space: spaceArg(m[1]), on: lc(m[2] || 'on') === 'on' }, input };
  return { error: 'UNMAPPED', input };
}

// Run a RossTalk line on the engine. Unmapped lines are logged too, so "the switcher sent something" is visible.
export function handleRossTalkLine(engine, line, by = 'rosstalk') {
  const r = rossTalkCommand(engine.show, line);
  if (!r) return null;
  if (r.error) { engine._log({ at: engine.now(), input: r.input, by, cmd: null, ok: false, message: r.error }); return { ok: false, message: r.error }; }
  return execAll(engine, r.cmd, { input: r.input, by });
}

// A contact closure: "CLOSE n" fires the mapped command; "OPEN n" fires its onOpen if it has one.
export function handleClosureInput(engine, n, state, by = 'closure') {
  const map = engine.show.triggers.closures[String(n)];
  const input = `Closure ${n} ${state}`;
  if (!map) { engine._log({ at: engine.now(), input, by, cmd: null, ok: false, message: 'NOT MAPPED' }); return { ok: false, message: 'NOT MAPPED' }; }
  if (state === 'open') return map.onOpen ? execAll(engine, map.onOpen, { input, by }) : { ok: true, ignored: true };
  return execAll(engine, map, { input, by });
}
