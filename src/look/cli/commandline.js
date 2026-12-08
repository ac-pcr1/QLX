// QLX command line: the bar. Holds what a panel's command line remembers between lines (the sticky selection, the
// bar's space, the open look, history, a pending question) and runs parsed lines on a LookEngine.
// Pure JavaScript, no Node or DOM imports: the headless terminal uses it now, the web UI (milestone 4) later.
//
// Rules carried from the CLI plan (AC confirmed 12-06):
//   - EDIT types into the PROGRAMMER, RUN into MANUAL, and the bar says which.
//   - The selection stays until CLEAR, a new selection, or a line that starts with + or - edits it.
//   - Enter on an empty line recalls the last line; it never runs it.
//   - A question (REPLACE LOOK 2SHOT?, UPDATE PALETTE ... / THIS LOOK ONLY?) comes back with the lines that answer
//     it; typing one of them, or answer(n), runs it. A line ending in ! takes the first answer without asking.
import { parse } from './parse.js';
import { printCommand, printTargets, objectText, selectionText } from './print.js';
import { compactFixtureTargets, expandTargets } from '../targets.js';
import { programmerOnStage } from '../resolve.js';
import { SECTION } from '../commands.js';

export class CommandLine {
  // engine: a LookEngine.
  constructor({ engine, space = null, mode = 'edit', by = 'cli', historySize = 100 } = {}) {
    this.engine = engine;
    this._space = space ?? Object.keys(engine.show.spaces)[0];
    this._mode = mode;
    this.by = by;
    this.historySize = historySize;
    this.selection = [];
    this.open = null;
    this.openRevision = 0;
    this.history = [];
    this.pending = null;
  }

  ctx() { return { space: this.space, mode: this.mode, selection: this.selection, open: this.open }; }
  get space() { return this._space; }
  set space(space) { if (space !== this._space) { this._space = space; this.setOpen(null); } }
  get mode() { return this._mode; }
  setMode(mode) {
    const next = mode === 'run' ? 'run' : 'edit';
    if (next !== this._mode) { this._mode = next; this.openRevision++; }
  }
  setOpen(open) {
    if (open?.kind !== this.open?.kind || open?.id !== this.open?.id || !open) this.openRevision++;
    this.open = open;
  }

  // What the bar shows: PROGRAMMER · INTERVIEW · LOOK DAY · ON STAGE, or MANUAL · INTERVIEW.
  bar() {
    const rt = this.engine.rt(this.space);
    const layer = this.mode === 'run' ? 'MANUAL' : 'PROGRAMMER';
    const onStage = this.mode === 'edit' && programmerOnStage(rt);
    const parts = [layer, this.space.toUpperCase()];
    if (this.open && this.mode === 'edit') parts.push(objectText(this.engine.show, this.open.kind, this.open.id).toUpperCase());
    if (this.mode === 'edit' && rt?.onAir) parts.push('ON AIR');
    else if (onStage) parts.push('ON STAGE');
    return { layer, space: this.space, open: this.open, openRevision: this.openRevision, onAir: !!rt?.onAir, onStage,
      ...selectionText(this.engine.show, this.selection), targets: this.selection,
      text: parts.join(' · ') };
  }

  // Run one line. Returns { ok, message, echo, ask?, recall?, help? }.
  enter(line, { expectedOpen, expectedItem } = {}) {
    const text = String(line ?? '').trim();
    if (!text) return { ok: true, recall: this.history[0] ?? '' };
    const batchAnswer = this.pending?.answers.find(a => a.cmd.op === 'lookchannels' && a.line.toUpperCase() === text.toUpperCase());
    if (batchAnswer) { this.pending = null; return this._answer(batchAnswer); }
    const show = this.engine.show;
    const p = parse(line, this.ctx(), show);
    if (!p.ok) return { ok: false, message: p.message, echo: p.echo, incomplete: p.incomplete, at: p.at };
    if (p.contextualDelete && expectedOpen !== undefined && expectedOpen !== this.openRevision) return this._staleChannel();
    const [cmd] = p.commands;
    if (expectedItem && cmd?.op === 'lookchannel' && (cmd.kind !== expectedItem.kind || cmd.id !== expectedItem.id)) return this._staleChannel();
    if (p.help) return { ok: true, echo: p.echo, message: p.help, help: p.help, topic: p.topic || '' };
    // A typed answer to the pending question.
    if (this.pending) {
      const hit = this.pending.answers.find(a => a.line === p.echo);
      this.pending = null;
      if (hit) return this._answer(hit);
    }
    if (p.selection) this.selection = p.selection;
    if (p.open) { if (p.space) this.space = p.space; this.setOpen(p.open); }
    else if (p.space && !p.commands.length) this.space = p.space;
    if (!p.commands.length) { this._remember(p.echo); return { ok: true, echo: p.echo, message: p.echo, ...(p.open ? { opened: p.open } : {}) }; }
    return this._run(p.commands, p.echo, p.force, p.contextualDelete);
  }

  _libraryContext({ kind, id, space }, { expectedOpen, showMatches }) {
    return showMatches && expectedOpen === this.openRevision && this.mode === 'edit'
      && space === this.space && kind === this.open?.kind && id === this.open?.id;
  }

  pickFixtures({ fixtures, action }) {
    const show = this.engine.show;
    if (!Array.isArray(fixtures) || !fixtures.length || fixtures.length > Object.keys(show.fixtures).length
      || new Set(fixtures).size !== fixtures.length || fixtures.some(id => typeof id !== 'string' || !Object.hasOwn(show.fixtures, id))
      || !['replace', 'add', 'toggle'].includes(action) || (action === 'toggle' && fixtures.length !== 1)) {
      return { ok: false, message: 'INVALID FIXTURE SELECTION' };
    }
    let targets = compactFixtureTargets(show, fixtures);
    if (action === 'toggle' && expandTargets(show, this.space, this.selection).fixtures.includes(fixtures[0])) {
      targets = [`-${targets[0]}`];
    }
    this.selection = action === 'replace' ? targets : [...this.selection, ...targets];
    const echo = selectionText(show, this.selection).selection;
    this.pending = null;
    this._remember(printTargets(show, this.selection));
    return { ok: true, echo, message: echo };
  }

  selectLibraryChannels({ kind, id, space, fixtures, step }, scope) {
    if (!this._libraryContext({ kind, id, space }, scope)) return { ok: false, message: 'CHANNEL SELECTION TARGET CHANGED' };
    const item = this.engine.show[SECTION[kind]]?.[id];
    const entries = kind === 'fx' ? Number.isInteger(step) && item?.steps?.[step]?.entries : item?.entries;
    if (!entries || !Array.isArray(fixtures)) return { ok: false, message: 'INVALID LIBRARY CHANNEL SELECTION' };
    const programmed = new Set(entries.map(entry => entry.f));
    if (fixtures.length > programmed.size || new Set(fixtures).size !== fixtures.length
      || fixtures.some(f => typeof f !== 'string' || !programmed.has(f) || this.engine.show.fixtures[f]?.space !== space)) {
      return { ok: false, message: 'INVALID LIBRARY CHANNEL SELECTION' };
    }
    if (fixtures.length) this.selection = compactFixtureTargets(this.engine.show, fixtures);
    else this.clearSelection();
    return { ok: true };
  }

  editChannels({ kind, id, space, fixtures, level }, scope) {
    if (!this._libraryContext({ kind, id, space }, scope) || (kind !== 'look' && kind !== 'overlay')) return this._staleChannel();
    this.pending = null;
    const cmd = { op: 'lookchannels', kind, id, space, fixtures, level };
    return this._run([cmd], printCommand(this.engine.show, cmd, this.ctx()), false, true);
  }

  answer(n) {
    const a = this.pending?.answers[n];
    this.pending = null;
    if (!a) return { ok: false, message: 'NO QUESTION' };
    return this._answer(a);
  }

  _staleChannel() {
    this.pending = null;
    return { ok: false, message: 'CHANNEL EDIT TARGET CHANGED · REVIEW AND RE-ENTER' };
  }

  _answer(a) {
    if ((a.cmd.op === 'lookchannel' || a.cmd.op === 'lookchannels')
      && (a.doc !== this.engine.doc || (a.openRevision != null && a.openRevision !== this.openRevision))) {
      return this._staleChannel();
    }
    return this._run([a.cmd], a.line);
  }

  clearSelection() { this.selection = []; }

  _remember(echo) {
    if (!echo) return;
    if (this.history[0] !== echo) this.history.unshift(echo);
    if (this.history.length > this.historySize) this.history.length = this.historySize;
  }

  // force (a line ending in !): a question is answered with its first choice (REPLACE, PALETTE) and the line goes on.
  _run(cmds, echo, force = false, guardOpen = false) {
    let r = { ok: true };
    const answered = [];
    for (const cmd of cmds) {
      r = this.engine.exec(cmd, { input: `CLI "${echo}"`, by: this.by });
      for (let n = 0; force && r.ask && n < 3; n++) {
        const pick = r.ask.options[0];
        answered.push(pick.label);
        r = this.engine.exec(pick.cmd, { input: `CLI "${echo}" (${pick.label})`, by: this.by });
      }
      if (!r.ok) break;
    }
    if (answered.length && r.ok) r = { ...r, message: `${r.message || 'OK'} (! ${answered.join(', ')})` };
    this._remember(echo);
    if (r.ask) {
      const answers = r.ask.options.map(o => ({ label: o.label, cmd: o.cmd, line: printCommand(this.engine.show, o.cmd, this.ctx()),
        ...(o.cmd.op === 'lookchannel' || o.cmd.op === 'lookchannels'
          ? { doc: this.engine.doc, openRevision: guardOpen ? this.openRevision : null } : {}) }));
      this.pending = { question: r.ask.question, answers };
      return { ok: false, echo, message: r.ask.question, ask: { question: r.ask.question, answers: answers.map(({ label, line }) => ({ label, line })) } };
    }
    // An object deleted from under the bar is no longer open.
    if (this.open && !this.engine.show[SECTION[this.open.kind]]?.[this.open.id]) this.setOpen(null);
    return { ok: r.ok, echo, message: r.message };
  }
}
