// QLX command line: one line of text to commands. Pure JavaScript, no Node or DOM imports, so the same file runs
// in the panel (instant echo and errors), on the server and in tests.
//
// The grammar is a thin skin over the command set in ../commands.js (CLI plan §2.3, reference: "select, set,
// record, run, housekeeping"). Every line becomes zero or more { op, ... } commands with explicit targets; the
// sticky selection, the bar's space and the open look are context, never stored in a command.
//
//   line      := [SPACE name] [PROGRAMMER | MANUAL] body ['!']
//   body      := selection [set] | [selection] set | [selection] record | run | house | object field*
//   selection := item (('+' | '-') item)*          '-' removes; a line that starts with + or - edits the selection
//   item      := CH n [THRU n | THRU THRU] | n [THRU n | TT] | 101-110 | FIX id | GROUP n|name | u/a
//   set       := (AT level | FULL | OUT | AT | param value | [AT] pal)+ [TIME t]
//   level     := n [%] | +n | -n | / n | +n% | -n% | FULL | OUT   optional % after n is cosmetic (Eos AT 80 %)
//                / n = scale to n% of current (Eos AT /)
//                param := CCT TINT HUE SAT RED GREEN BLUE WHITE AMBER LIME STROBE
//   pal       := CP n | IP n | PR n | PRESET n | PALETTE name (PRESET = PALETTE; a number = PR n); a param can take one too: HUE CP 3
//   record    := (RECORD | UPDATE) [object] [REPLACE] [STAGE] [PALETTE | ONLY] [WAVE | CHASE | RANDOM] [param]
//              | (RECORD | UPDATE) SAFE [REPLACE]
//   object    := LOOK name | OVERLAY name | FX name | CP n | IP n | PR n | PALETTE name | GROUP n|name
//   run       := TAKE [LOOK] name [TIME t] | TAKE OVERLAY name | RELEASE [ALL | OVERLAY name] | BACK [ALL] [TIME t]
//              | TAKE FX name | RELEASE FX [name] | RATE FX name (n | BPM n | PERIOD t | RESET)   (n = Hz)
//              | BUS recipe [ON|OFF] | BUS ALL OFF | BUS OFF | FXGM [ALL] level [TIME t] | KILL BUS id
//              | SAFE [ALL] [OFF] | GM [ALL] level [TIME t] | BLACKOUT [ALL] [OFF] | ONAIR [ALL] [OFF]
//   house     := CLEAR [MANUAL | PROGRAMMER] | DELETE object | DELETE CHANNEL ref | COPY object TO name | LABEL object text | HELP [topic]
//              | HOME (PROFILE type | FIX id) param (value | DEFAULT)      the home palette's setpoints
//              | [selection] PLACE x y | [selection] PLACE OFF                STAGE plan position (EDIT), x y 0-100 %
//   field     := LOOK: TIME t | DELAY t | TAG word... | ARCHIVE | UNARCHIVE | LABEL text (last)
//   convert   := LOOK n AS OVERLAY | OVERLAY n AS LOOK
//                OVERLAY: PRIORITY n | LTP | HTP | IN t | OUT t | EXCLUSIVE [name] | HIT [hold]
//                         | RETRIGGER RESTART|IGNORE|STACK | LABEL text (last)
//                FX: WAVE | CHASE | RANDOM | PARAM p | SHAPE SINE|TRIANGLE|SQUARE|RAMP|SAW | LOW n | HIGH n | SIZE n
//                    | RATE n | BPM n | PERIOD t | SPREAD n | ORDER FORWARD|REVERSE|OUT|IN
//                    | DIRECTION FORWARD|REVERSE|BOUNCE|RANDOM | FADE n | SMOOTH n | SEED n | IN t | OUT t | PRIORITY n
//                    | DURATION t | LOOP | ONTAKE STOP|KEEP | EXCLUSIVE [name] | STEPS (CP n|IP n|PR n|PALETTE x|FULL|OUT)... up to the next field word
//                    | LABEL text (last)
//   page      := TAB [n] | PAGE [BACK | [SETTINGS] [SHOW|SYSTEM|USER] name] | a whole page name alone (src/look/cli/pages.js);
//                result.go tells the panel where to go; no command runs
//   t         := 3 | 3/5 (up/down) | 3/ | /5
// Shorthand as on the keypad: @ or A = AT, T = THRU, F/FL = FULL, O = OUT, G/GR = GROUP, AF = AT FULL, EXCEPT = -,
// glued keypad strings (101T110A80).
//
// parse(line, ctx, show) -> { ok, message?, echo, commands, selection?, open?, space?, force, help? }
//   ctx = { space, mode: 'edit' | 'run', selection: [targets], open: { kind, id } | null }
import { PARAMS, rangeOf } from '../params.js';
import { printCommand, printTargets, objectText } from './print.js';
import { expandTargets } from '../targets.js';
import { helpFor, findTopic } from './help.js';
import { ALIAS, KEYPAD } from './aliases.js';
import { NUMBERED } from '../commands.js';
import { libraryNumberOk, libraryNumberText } from '../library-numbers.js';
import { resolvePage, PAGE_VERBS } from './pages.js';

// Short forms: one table, in aliases.js (also HELP, the cheat sheet and the live check).
// x and y are typed together as XY x y (Y alone is REDO).
const PARAM_WORDS = new Set(PARAMS.filter(p => p !== 'intensity' && p !== 'x' && p !== 'y').map(p => p.toUpperCase()));
const NUM = /^(\d+(\.\d*)?|\.\d+)$/;
const SIGNED = /^[+-](\d+(\.\d*)?|\.\d+)$/;
const SIGNED_PERCENT = /^[+-](\d+(\.\d*)?|\.\d+)%$/;
const RANGE = /^(\d+)-(\d+)$/;
const ADDR = /^(\d+)\/(\d+)$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export const HELP = 'CH GROUP FIX THRU + - | AT FULL OUT AT / (scale %) CCT TINT HUE SAT CP IP PR PALETTE TIME | RECORD UPDATE REPLACE STAGE | '
  + 'TAKE BACK RELEASE SAFE GM FXGM BUS BLACKOUT | CLEAR DELETE COPY LABEL PLACE | LOOK OVERLAY fields | FX TAKE RELEASE RATE fields | SPACE';

// Union selections glued with + (1-5+23-30+G3), and natural-language spellings before tokenize.
const UNION_SEG = /^(\d+-\d+|\d+(?:\.\d+)?|[Gg]\d+(?:\.\d+)?|g[A-Za-z0-9][A-Za-z0-9_.-]*)$/;

export function normalizeTargetExpression(text) {
  let s = String(text).trim();
  if (!s) return s;
  s = s.replace(/^channels?\s+/i, '');
  s = s.replace(/\b(\d+(?:\.\d+)?)\s+(?:through|thru)\s+(\d+(?:\.\d+)?)/gi, '$1-$2');
  s = s.replace(/\b(\d+(?:\.\d+)?)\s+to\s+(\d+(?:\.\d+)?)/gi, '$1-$2');
  s = s.replace(/\bgroup\s+(\d+(?:\.\d+)?|[A-Za-z0-9][A-Za-z0-9_.-]*)/gi, (_, g) => `G${g}`);
  s = s.replace(/\bplus\b/gi, '+');
  s = s.replace(/\s*\+\s*/g, '+');
  return s.replace(/\s+/g, ' ').trim();
}

function isUnionSelection(w) {
  if (!w.includes('+')) return false;
  const parts = w.split('+').filter(Boolean);
  return parts.length > 1 && parts.every(seg => UNION_SEG.test(seg));
}

function pushUnionSegment(seg, a, push) {
  const b = a + seg.length;
  if (RANGE.test(seg)) { push(seg, a, b); return; }
  if (NUM.test(seg)) { push(seg, a, b); return; }
  const gm = seg.match(/^[Gg](\d+(?:\.\d+)?)$/);
  if (gm) { push('GROUP', a, a + 1); push(gm[1], a + gm[1].length); return; }
  if (/^g[A-Za-z0-9]/.test(seg)) { push('GROUP', a, a + 1); push(seg, a, b); return; }
  push(seg, a, b);
}

function pushUnionWord(w, a, push) {
  const parts = w.split('+').filter(Boolean);
  let at = a;
  for (let i = 0; i < parts.length; i++) {
    if (i) { push('+', at, at + 1); at += 1; }
    pushUnionSegment(parts[i], at, push);
    at += parts[i].length;
  }
}

// ---- tokens ----
export function tokenize(line) {
  const out = [];
  const spans = []; // [start, end) of the typed word each token came from, for pointing at a bad token
  let force = false, bangs = 0;
  let text = String(line);
  const t = text.trimEnd();
  // Trailing ! / !!: force asks; bang count steers FX cut scope (! = home, !! = every space).
  const bang = t.match(/!+$/);
  if (bang) { bangs = bang[0].length; force = true; text = t.slice(0, -bangs); }
  const push = (tok, a, b) => { out.push(tok); spans.push([a, b]); };
  let names = false; // after LABEL the rest is text: nothing is read as shorthand
  for (const m of text.matchAll(/"[^"]*"|\S+/g)) {
    let w = m[0];
    let a = m.index;
    const b = a + w.length;
    const prev = String(out[out.length - 1] ?? '').toUpperCase();
    const prev2 = String(out[out.length - 2] ?? '').toUpperCase();
    if (!names && prev2 === 'TALENT') { push(w, a, b); continue; } // TALENT <position> <person>: both are names
    if (!names && /^(LOOK|OVERLAY|FX|TAKE)$/.test(prev) && w.startsWith('"') && w.endsWith('"')) { push(w.slice(1, -1), a, b); continue; }
    if (names || NAME_BEFORE.test(prev)) { if (/^(LABEL|L)$/i.test(w)) names = true; push(w, a, b); continue; }
    if (/^(LABEL|L)$/i.test(w)) names = true;   // L is LABEL, as on the Eos keypad; the rest is text
    w = w.replace(/=/g, '+');                      // = is + (no Shift), as Eos users type it
    if (!names && isUnionSelection(w)) { pushUnionWord(w, a, push); continue; }
    // Glued Eos keypad strings: 101T110A80, 1@50, G5A5, GR60.1@FL, C101A7, 101AF, CP200, G5CP3.
    // "+" joins items inside one (c143+c122, 101+105a5), and "-" before a letter takes one out (-g85, g1-c101).
    // A sign before a digit keeps its meaning: AT +10 / -10 nudges by points, 101-110 is a range.
    // It may end with the Label key and the label glued on (G999LTEST, 101L): that tail stays one word, for the parser.
    const all = [...w.matchAll(/\d+(?:\.\d+)?|[A-Za-z]+|@|\+|-(?=[A-Za-z])/g)];
    const last = all[all.length - 1]?.[0] ?? '';
    const tail = all.length > 1 && /^l/i.test(last) && !KEYPAD[last.toUpperCase()] && /\d$/.test(all[all.length - 2][0]) ? all[all.length - 1] : null;
    const parts = tail ? all.slice(0, -1) : all;
    const glued = (parts.length > 1 || (tail && parts.length)) && /\d/.test(w) && !/^[+-]\d/.test(w) && all.map(p => p[0]).join('') === w
      && parts.every(p => /^[\d@+-]/.test(p[0]) || KEYPAD[p[0].toUpperCase()]);
    if (glued) {
      for (const p of parts) {
        const k = KEYPAD[p[0].toUpperCase()], at = a + p.index, to = at + p[0].length;
        if (Array.isArray(k)) for (const x of k) push(x, at, to); else push(k && k !== true ? k : p[0], at, to);
      }
      if (tail) { push(tail[0], a + tail.index, b); if (/^l$/i.test(tail[0])) names = true; }
      continue;
    }
    if (/^@./.test(w) || (/^a/i.test(w) && SIGNED_PERCENT.test(w.slice(1)))) {
      push(w[0], a, a + 1); w = w.slice(1); a += 1;
    }
    if (/^AF$/i.test(w)) { push('AT', a, b); push('FULL', a, b); continue; }
    if (/^TT$/i.test(w)) { push('THRU', a, b); push('THRU', a, b); continue; }
    const slashLevelTail = w.match(/^((?:@|a)|AT)\/((?:\d+(?:\.\d*)?|\.\d+))$/i);
    if (slashLevelTail) {
      push('AT', a, a + 2);
      push('/', a + slashLevelTail[1].length, a + slashLevelTail[1].length + 1);
      push(slashLevelTail[2], a + slashLevelTail[1].length + 1, b);
      continue;
    }
    push(w, a, b);
  }
  // Eos keypad levels: after the @ or A key, one digit is tens (A5 = 50, @0 = 0, A05 = 5). The word AT is literal.
  for (let k = 0; k < out.length - 1; k++) if (/^(@|A)$/i.test(out[k]) && /^\d$/.test(out[k + 1])) out[k + 1] = String(+out[k + 1] * 10);
  return { tokens: out, force, bangs, spans, text };
}
// The letters a glued keypad string may hold, and what each becomes (true: kept as typed, the aliases read it).
// The letters a glued keypad string may hold come from aliases.js (KEYPAD): G5, CP200, LK12, OV3, FX2, 101T110A80.
// A word after these is a name (LOOK a5, TO g1), so it is never read as keypad shorthand.
const NAME_BEFORE = /^(LOOK|OVERLAY|FX|PALETTE|PRESET|TO|TAG|SPACE|CHANNEL|TALENT)$/;

const word = tok => { if (tok == null) return null; const u = tok.toUpperCase(); return ALIAS[u] ?? u; };
const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '');

// ---- finding things by what was typed ----
function findIn(section, ref, { byNumber, extra } = {}) {
  if (ref == null) return null;
  const list = Object.values(section || {});
  if (byNumber && NUM.test(ref)) { const n = +ref; const hit = list.find(o => byNumber(o) && o.number === n); if (hit) return hit.id; }
  if (section && Object.hasOwn(section, ref)) return ref;
  const lo = String(ref).toLowerCase();
  const byId = list.find(o => o.id.toLowerCase() === lo);
  if (byId) return byId.id;
  const byName = list.find(o => norm(o.name) === norm(ref) || (extra && norm(extra(o)) === norm(ref)));
  return byName ? byName.id : null;
}
const findSpace = (show, ref) => findIn(show.spaces, ref);
// A new numbered palette or group gets id cp5, g5...; if one moved away still has that id, the next free one.
const freeId = (sect, base) => { if (!sect?.[base]) return base; let n = 2; while (sect[`${base}-${n}`]) n++; return `${base}-${n}`; };
const SECT = { look: 'looks', overlay: 'overlays', fx: 'fx' };
const findLibrary = (section, ref, space) => NUM.test(ref)
  ? Object.values(section).find(o => o.space === space && o.number === +ref)?.id ?? null
  : findIn(section, ref);
const FX_TYPE_WORDS = ['WAVE', 'CHASE', 'RANDOM'];
const findGroup = (show, ref) => findIn(show.groups, ref, { byNumber: () => true });
const findFixture = (show, ref) => findIn(show.fixtures, ref, { extra: F => F.label });
// THRU THRU (Eos, also TT): from the channel given through the highest channel number recorded in the show.
const maxChannel = show => Object.keys(show.fixtures || {}).reduce((m, id) => (/^\d+$/.test(id) && +id > m ? +id : m), 0);
// A fixture without a channel number shows its patch address as its number, so a typed number that no fixture has
// as its id means the fixture at that address: the home space first, then the whole show.
const addressed = (show, space, keep) => {
  const all = Object.values(show.fixtures || {}).filter(F => !/^\d+$/.test(F.id) && Number.isFinite(F.address) && keep(F.address));
  const local = all.filter(F => F.space === space);
  return local.length ? local : all;
};
const maxAddress = (show, space) => addressed(show, space, () => true).reduce((m, F) => Math.max(m, F.address), 0);
const findPalette = (show, kind, n) => Object.values(show.presets).find(P => P.number === n && (P.palette ?? 'all') === kind)?.id ?? null;
const PAL_KIND = { CP: 'color', IP: 'intensity', PR: 'all' };
// Talent positions and people by id, name or short name, with spaces and punctuation ignored (Chair1 = Chair 1 = chair_1).
const findTalentPosition = (S, ref) => Object.entries(S?.talentPositions || {}).find(([id, p]) => norm(id) === norm(ref) || norm(p.name) === norm(ref))?.[0] ?? null;
const findTalentPerson = (show, ref) => Object.entries(show.talent || {}).find(([id, p]) => [id, p.name, p.short].some(x => x && norm(x) === norm(ref)))?.[0] ?? null;

class Fail extends Error {}
const fail = m => { throw new Fail(m); };

// ---- the parser ----
export function parse(line, ctx, show) {
  const { tokens, force, bangs = 0, spans, text } = tokenize(line);
  let i = 0;
  // The Eos Label key with no space after it: LTEST GROUP is L TEST GROUP. Only where a label may come (line start,
  // after a selection, among RECORD's words) and only for a word that is no command word or the start of one (LO on
  // the way to LOOK stays). The label is the rest of the line as typed.
  const gluedLabel = () => {
    const t = peek();
    if (!t || !/^l\S/i.test(t) || !spans[i]) return false;
    const u = t.toUpperCase();
    if (known().has(u) || [...known()].some(k => k.startsWith(u))) return false;
    const at = spans[i][0] + 1, raw = text.slice(at).trim().split(/\s+/).filter(Boolean);
    tokens.splice(i, tokens.length - i, 'LABEL', ...raw);
    spans.splice(i, spans.length - i, [at - 1, at], ...raw.map(() => [at, text.length]));
    return true;
  };
  let pastEnd = false; // the parser asked for a token the line doesn't have yet
  const peek = (k = 0) => tokens[i + k];
  const pw = (k = 0) => word(peek(k));
  const next = () => { if (i >= tokens.length) pastEnd = true; return tokens[i++]; };
  const end = () => i >= tokens.length;
  const rest = () => tokens.slice(i).join(' ');
  let space = ctx.space;
  let layer = ctx.mode === 'run' ? 'manual' : 'programmer';
  const pctx = { ...ctx };

  // Trailing !: FX offs cut now (no OUT fade). ! = home space; !! = every space. Also answers REPLACE/PALETTE.
  const out = c => {
    const commands = force
      ? c.map(cmd => {
        if (cmd.op !== 'fx' || cmd.on !== false) return cmd;
        const next = { ...cmd, cut: true };
        // !! → every space; mark stopAll so print echoes STOP ALL FX!! (round-trips with STOP).
        if (bangs >= 2 && cmd.fx === 'all') { next.space = 'all'; next.stopAll = true; }
        return next;
      })
      : c;
    return { ok: true, force, commands, echo: commands.map(x => printCommand(show, x, pctx)).join('; ') };
  };
  try {
    if (!tokens.length) return { ok: true, force, commands: [], echo: '' };
    if (pw() === 'HELP' || pw() === '?') {
      next();
      const topic = rest();
      const text = helpFor(topic);
      if (text == null) fail(`NO HELP FOR ${topic.toUpperCase()}`);
      return { ok: true, force, commands: [], echo: topic ? `HELP ${topic.toUpperCase()}` : 'HELP', help: text, topic };
    }
    // TAKE ?  or  GROUP HELP: help for that command, not a line that runs it.
    if (tokens.length > 1 && (word(tokens[tokens.length - 1]) === '?' || word(tokens[tokens.length - 1]) === 'HELP')) {
      const words = tokens.slice(0, -1).map(t => word(t)).filter(Boolean);
      const topic = words.find(w => findTopic(w)) || words[0];
      const text = helpFor(topic);
      if (text == null) fail(`NO HELP FOR ${String(topic).toUpperCase()}`);
      return { ok: true, force, commands: [], echo: `HELP ${String(topic).toUpperCase()}`, help: text, topic };
    }
    // Page jump: TAB n, PAGE name, or a bare page name. The panel does the jump (result.go); the line runs no command,
    // so a selection and an open look stay as they are.
    {
      const words = tokens.map(t => word(t));
      const verb = PAGE_VERBS.has(words[0]);
      const hit = resolvePage(verb ? words.slice(1) : words, { ui: ctx.ui, exactOnly: !verb });
      if (hit) {
        if (!hit.ok) fail(hit.message);
        if (hit.back) return { ok: true, force, commands: [], echo: 'PAGE BACK', go: { back: true } };
        const echo = hit.go.num != null ? `TAB ${hit.go.num}` : `PAGE ${hit.go.text}`;
        return { ok: true, force, commands: [], echo, go: hit.go };
      }
      if (verb) fail(`NO PAGE ${words.slice(1).join(' ')}`);
    }
    if (pw() === 'SPACE') {
      next();
      const sp = findSpace(show, next());
      if (!sp) fail(`NO SPACE ${(tokens[i - 1] ?? '').toUpperCase()}`);
      if (end()) return { ok: true, force, commands: [], echo: `SPACE ${sp}`, space: sp };
      space = sp;
    }
    pctx.space = ctx.space;
    if (pw() === 'PROGRAMMER' || pw() === 'MANUAL') { layer = pw().toLowerCase(); next(); }
    const S = show.spaces[space];
    if (!S) fail(`NO SPACE ${String(space).toUpperCase()}`);

    // ---- run and housekeeping words ----
    gluedLabel();
    const w = pw();
    const SLASH_SCALE = /^\/(\d+(?:\.\d*)?|\.\d+)$/;
    const scaleOfCurrent = tok => {
      if (tok == null || !NUM.test(tok)) fail('AT / NEEDS A MULTIPLIER');
      const scale = +tok;
      if (!Number.isFinite(scale)) fail(`BAD LEVEL / ${String(tok).toUpperCase()}`);
      return { relPercent: scale - 100, scaleOf: true };
    };
    const swallowOptionalPercentSuffix = v => {
      if ((typeof v === 'number' || (v && typeof v === 'object' && v.relPercent != null)) && pw() === '%') next();
      return v;
    };
    const levelAfterAt = () => {
      const glued = peek();
      if (glued != null && SLASH_SCALE.test(glued)) {
        next();
        return swallowOptionalPercentSuffix(scaleOfCurrent(glued.slice(1)));
      }
      return swallowOptionalPercentSuffix(
        pw() === '/' ? (next(), scaleOfCurrent(next())) : level(next()));
    };
    const level = (tok, allowRel = true) => {
      const u = word(tok);
      if (u === 'FULL') return 100;
      if (u === 'OUT') return 0;
      if (tok != null && /^(\d+(?:\.\d*)?|\.\d+)%$/.test(tok)) {
        const v = +tok.slice(0, -1);
        if (v > 100) fail(`BAD LEVEL ${tok}`);
        return v;
      }
      if (tok != null && NUM.test(tok)) { const v = +tok; if (v > 100) fail(`BAD LEVEL ${tok}`); return v; }
      if (allowRel && tok != null && SIGNED.test(tok)) return { rel: +tok };
      if (allowRel && SIGNED_PERCENT.test(tok)) {
        const percent = Number(tok.slice(0, -1));
        if (Number.isFinite(percent)) return { relPercent: percent || 0 };
      }
      fail(`BAD LEVEL ${tok == null ? '' : tok.toUpperCase()}`.trim());
    };
    const time = tok => {
      if (tok == null) fail('TIME NEEDS SECONDS');
      if (NUM.test(tok)) return +tok;
      const m = tok.match(/^((?:\d+(?:\.\d*)?|\.\d+)?)\/((?:\d+(?:\.\d*)?|\.\d+)?)$/);
      if (!m || (m[1] === '' && m[2] === '')) fail(`BAD TIME ${tok.toUpperCase()}`);
      return { ...(m[1] !== '' ? { up: +m[1] } : {}), ...(m[2] !== '' ? { down: +m[2] } : {}) };
    };
    const seconds = tok => { const t = time(tok); if (typeof t !== 'number') fail(`BAD TIME ${tok.toUpperCase()}`); return t; };
    const allOr = () => (pw() === 'ALL' ? (next(), 'all') : space);
    const onOff = () => { if (pw() === 'OFF') { next(); return false; } if (pw() === 'ON') next(); return true; };
    const done = () => { if (!end()) fail(`UNRECOGNIZED ${peek().toUpperCase()}`); };
    const channelIn = (sp, ref, scopedDelete = false) => {
      if (ref == null) fail('CHANNEL NEEDS A NUMBER OR NAME');
      const fixtures = show.spaces[sp].fixtures;
      if (Object.hasOwn(show.fixtures, ref) && show.fixtures[ref].space !== sp) fail(`NO CHANNEL ${ref} IN ${sp.toUpperCase()}`);
      const byId = fixtures.find(id => id.toLowerCase() === ref.toLowerCase());
      if (byId) return byId;
      const named = fixtures.filter(id => norm(show.fixtures[id].label) === norm(ref));
      if (!scopedDelete && named.length) return named[0]; // Preserve explicit commands' name resolution.
      // Fixtures imported without a channel number display their patch address. Never guess if it is shared.
      const byAddress = NUM.test(ref) ? fixtures.filter(id => !NUM.test(id) && show.fixtures[id].address === +ref) : [];
      const matches = byAddress.length ? byAddress : named;
      if (matches.length > 1) fail(`AMBIGUOUS CHANNEL ${ref} · USE FIXTURE ID`);
      if (matches.length) return matches[0];
      fail(`NO CHANNEL ${ref} IN ${sp.toUpperCase()}`);
    };

    // An object: LOOK x, OVERLAY x, CP n, IP n, PR n, PALETTE x, GROUP n|x. `create` lets a new one through.
    const object = (create = false) => {
      const k = pw();
      if (k === 'LOOK' || k === 'OVERLAY' || k === 'FX') {
        next();
        const ref = next();
        if (ref == null) fail(`${k} NEEDS A NUMBER OR NAME`);
        const kind = k.toLowerCase(), section = show[SECT[kind]];
        const id = findLibrary(section, ref, space);
        if (id) return { kind, id };
        if (!create) fail(`NO ${k} ${ref.toUpperCase()}`);
        if (NUM.test(ref)) {
          if (!libraryNumberOk(+ref)) fail(`BAD ${k} NUMBER ${ref}`);
          return { kind, id: freeId(section, `${kind}${libraryNumberText(+ref)}`), number: +ref, isNew: true };
        }
        if (!ID.test(ref)) fail(`BAD NAME ${ref.toUpperCase()}`);
        return { kind, id: ref, isNew: true };
      }
      if (PAL_KIND[k]) {
        next();
        const n = next();
        if (n == null || !/^\d+$/.test(n) || +n < 1) fail(`BAD ${k} ${(n ?? '').toUpperCase()}`.trim());
        const id = findPalette(show, PAL_KIND[k], +n);
        if (id) return { kind: 'preset', id };
        if (!create) fail(`NO ${k} ${n}`);
        return { kind: 'preset', id: freeId(show.presets, `${k.toLowerCase()}${+n}`), number: +n, palette: PAL_KIND[k], isNew: true };
      }
      if (k === 'PALETTE') {
        next();
        const ref = next();
        if (ref == null) fail('PALETTE NEEDS A NAME');
        // PRESET 5 (as on Eos) is PR 5: a number after PRESET or PALETTE is a preset number, not a name.
        if (/^\d+$/.test(ref)) {
          if (+ref < 1) fail(`BAD PRESET ${ref}`);
          const n = +ref, pid = findPalette(show, 'all', n);
          if (pid) return { kind: 'preset', id: pid };
          if (!create) fail(`NO PRESET ${n}`);
          return { kind: 'preset', id: freeId(show.presets, `pr${n}`), number: n, palette: 'all', isNew: true };
        }
        const id = findIn(show.presets, ref);
        if (id) return { kind: 'preset', id };
        if (!create) fail(`NO PALETTE ${ref.toUpperCase()}`);
        if (!ID.test(ref)) fail(`BAD NAME ${ref.toUpperCase()}`);
        return { kind: 'preset', id: ref, isNew: true };
      }
      if (k === 'GROUP') {
        next();
        const ref = next();
        if (ref == null) fail('GROUP NEEDS A NUMBER OR NAME');
        const id = findGroup(show, ref);
        if (id) return { kind: 'group', id };
        if (!create) fail(`NO GROUP ${ref.toUpperCase()}`);
        // A new group by number; decimals (RECORD GROUP 60.1) slot into a sequence, as on Eos.
        if (/^\d+(\.\d+)?$/.test(ref)) { if (!(+ref > 0)) fail(`BAD GROUP NUMBER ${ref}`); return { kind: 'group', id: freeId(show.groups, `g${+ref}`), number: +ref, isNew: true }; }
        if (!ID.test(ref)) fail(`BAD NAME ${ref.toUpperCase()}`);
        return { kind: 'group', id: ref, isNew: true };
      }
      return null;
    };

    if (w === 'TAKE') {
      next();
      if (pw() === 'OVERLAY') { const o = object(); done(); const O = show.overlays[o.id]; return out([{ op: 'overlay', space: O.space, overlay: o.id, on: true }]); }
      if (pw() === 'FX') { const o = object(); done(); return out([{ op: 'fx', space: show.fx[o.id].space, fx: o.id, on: true }]); }
      if (pw() === 'LOOK') next();
      const ref = next();
      if (ref == null) fail('TAKE WHAT');
      const id = findLibrary(show.looks, ref, space);
      if (!id) fail(`NO LOOK ${ref.toUpperCase()}`);
      let fade;
      if (pw() === 'TIME') { next(); fade = seconds(next()); }
      done();
      return out([{ op: 'fire', space: show.looks[id].space, look: id, ...(fade != null ? { fade } : {}) }]);
    }
    const isFxWord = tok => ['FX', 'EFFECT', 'EFFECTS'].includes(String(tok || '').toUpperCase());
    if (w === 'RELEASE') {
      next();
      if (pw() === 'OVERLAY') { const o = object(); done(); return out([{ op: 'overlay', space: show.overlays[o.id].space, overlay: o.id, on: false }]); }
      if (isFxWord(pw())) {
        if (peek(1) == null) { next(); return out([{ op: 'fx', space, fx: 'all', on: false }]); }
        tokens[i] = 'FX'; // EFFECT(S) → FX for object()
        const o = object(); done(); return out([{ op: 'fx', space: show.fx[o.id].space, fx: o.id, on: false }]);
      }
      const sp = allOr(); done();
      return out([{ op: 'release', space: sp }]);
    }
    // STOP ALL FX: all FX in the home space (OUT fade). ! cuts home; !! cuts every space.
    if (w === 'STOP') {
      next();
      if (pw() === 'ALL' && isFxWord(peek(1))) {
        next(); next(); done();
        return out([{ op: 'fx', space, fx: 'all', on: false, stopAll: true }]);
      }
      if (isFxWord(pw())) {
        if (peek(1) == null) { next(); return out([{ op: 'fx', space, fx: 'all', on: false }]); }
        tokens[i] = 'FX';
        const o = object(); done(); return out([{ op: 'fx', space: show.fx[o.id].space, fx: o.id, on: false }]);
      }
      fail('SAY RELEASE FX — OR STOP ALL FX');
    }
    if (w === 'BACK') {
      next(); const sp = allOr();
      let fade;
      if (pw() === 'TIME') { next(); fade = seconds(next()); }
      done();
      return out([{ op: 'back', space: sp, ...(fade != null ? { fade } : {}) }]);
    }
    if (w === 'SAFE' || w === 'BLACKOUT' || w === 'ONAIR') {
      next(); const sp = allOr(); const on = onOff(); done();
      return out([{ op: { SAFE: 'panic', BLACKOUT: 'blackout', ONAIR: 'onair' }[w], space: sp, on }]);
    }
    if (w === 'GM') {
      next(); const sp = allOr();
      const lv = level(next(), false);
      let t;
      if (pw() === 'TIME') { next(); t = seconds(next()); }
      done();
      return out([{ op: 'gm', space: sp, level: lv, ...(t != null ? { time: t } : {}) }]);
    }
    if (w === 'FXGM') {
      next(); const sp = allOr();
      const lv = level(next(), false);
      let t;
      if (pw() === 'TIME') { next(); t = seconds(next()); }
      done();
      return out([{ op: 'fxgm', space: sp, level: lv, ...(t != null ? { time: t } : {}) }]);
    }
    if (w === 'BUS') {
      next();
      if (pw() === 'OFF' || (pw() === 'ALL' && String(peek(1) || '').toUpperCase() === 'OFF')) {
        if (pw() === 'ALL') next();
        next(); done();
        return out([{ op: 'bus', space, recipe: 'all', on: false }]);
      }
      const ref = next();
      if (ref == null) fail('BUS WHAT');
      const recipes = show.effectsBus?.recipes || {};
      const id = Object.keys(recipes).find(k => k.toLowerCase() === ref.toLowerCase() || recipes[k].name.toLowerCase() === ref.toLowerCase());
      if (!id) fail(`NO BUS RECIPE ${ref.toUpperCase()}`);
      if (recipes[id].space !== space) fail(`BUS ${ref.toUpperCase()} IS IN ${recipes[id].space.toUpperCase()}`);
      const on = onOff();
      done();
      return out([{ op: 'bus', space: recipes[id].space, recipe: id, on }]);
    }
    if (w === 'KILL' && String(peek(1) || '').toUpperCase() === 'BUS') {
      next(); next();
      const id = next();
      if (id == null) fail('KILL BUS WHAT');
      done();
      return out([{ op: 'buskill', space, id }]);
    }
    // TALENT <position> <person | NONE>: who sits on a talent position (as the Talent page and RossTalk do).
    if (w === 'TALENT') {
      next();
      const posRef = next();
      if (posRef == null) fail('TALENT NEEDS A POSITION');
      const position = findTalentPosition(S, posRef);
      if (!position) fail(`NO POSITION ${posRef.toUpperCase()}`);
      const whoRef = next();
      if (whoRef == null) fail('TALENT NEEDS A PERSON OR NONE');
      const person = whoRef.toUpperCase() === 'NONE' ? 'NONE' : findTalentPerson(show, whoRef);
      if (!person) fail(`NO TALENT ${whoRef.toUpperCase()}`);
      done();
      return out([{ op: 'talent', space, position, person }]);
    }
    // HOME PROFILE bicolour-panel CCT 5600 | HOME FIX key-r CCT 5520 | ... CCT DEFAULT (the home palette, AC Dec 6)
    if (w === 'HOME') {
      next();
      const k = pw();
      if (k !== 'PROFILE' && k !== 'FIX') fail('HOME PROFILE OR HOME FIX');
      next();
      const ref = next();
      if (ref == null) fail(`HOME ${k} WHAT`);
      const cmd = { op: 'home', space };
      if (k === 'FIX') { const id = findFixture(show, ref); if (!id || show.fixtures[id].space !== space) fail(`NO FIX ${ref.toUpperCase()}`); cmd.fixture = id; }
      else {
        const lo = ref.toLowerCase();
        const pid = S.fixtures.map(f => show.fixtures[f].profile).find(p => p.toLowerCase() === lo);
        if (!pid) fail(`NO PROFILE ${ref.toUpperCase()}`);
        cmd.profile = pid;
      }
      const pk = word(next());
      if (pk == null) fail('HOME NEEDS A PARAMETER');
      if (pk !== 'INTENSITY' && !PARAM_WORDS.has(pk)) fail(`BAD PARAM ${pk}`);
      cmd.param = pk.toLowerCase();
      const v = next();
      if (v == null) fail(`${pk} NEEDS A VALUE`);
      const vw = word(v);
      if (vw === 'DEFAULT' || vw === 'OFF') cmd.value = null;
      else if (NUM.test(v)) { const [lo, hi] = rangeOf(cmd.param); if (+v < lo || +v > hi) fail(`BAD ${pk} ${v}`); cmd.value = +v; }
      else fail(`BAD ${pk} ${v.toUpperCase()}`);
      done();
      return out([cmd]);
    }
    if (w === 'CLEAR') {
      next();
      let l = layer;
      if (pw() === 'MANUAL' || pw() === 'PROGRAMMER') l = next().toLowerCase();
      const all = pw() === 'ALL' ? (next(), true) : false;
      done();
      return out([{ op: 'clear', space: all ? 'all' : space, layer: l }]);
    }
    // A programmer parked at start (it came back with the saved state): RESTORE PROGRAMMER / DISCARD PROGRAMMER [ALL].
    if ((w === 'RESTORE' || w === 'DISCARD') && String(peek(1) || '').toUpperCase() === 'PROGRAMMER') {
      next(); next();
      const all = pw() === 'ALL' ? (next(), true) : false;
      done();
      return out([{ op: 'parked', space: all ? 'all' : space, action: w.toLowerCase() }]);
    }
    // TEST FAILOVER [seconds]: a real handover to the other copy of a pair and back (Setup PIN; asks first).
    if (w === 'TEST' && String(peek(1) || '').toUpperCase() === 'FAILOVER') {
      next(); next();
      let holdMs = null;
      if (peek() != null && NUM.test(peek())) holdMs = Math.round(Number(next()) * 1000);
      done();
      return out([{ op: 'pairtest', ...(holdMs != null ? { holdMs } : {}) }]);
    }
    if (w === 'RESET' && String(peek(1) || '').toUpperCase() === 'STATE') {
      next(); next(); done();
      return out([{ op: 'reset' }]);
    }
    if (w === 'DELETE') {
      next();
      if (pw() === 'CH') {
        next();
        const { kind, id } = ctx.open || {};
        const item = (kind === 'look' || kind === 'overlay') && show[SECT[kind]][id];
        if (ctx.mode !== 'edit' || !item || item.space !== space || space !== ctx.space) fail('OPEN A LOOK OR OVERLAY IN THIS SPACE FIRST');
        const fixture = channelIn(space, next(), true);
        done();
        return { ...out([{ op: 'lookchannel', kind, id, space, fixture, level: null }]), contextualDelete: true };
      }
      const o = object(); if (!o) fail('DELETE WHAT'); done();
      return out([{ op: 'delete', kind: o.kind, id: o.id }]);
    }
    // COPY x TO name | n, MOVE x TO n (a palette, group or look to another number; REPLACE overwrites one there).
    if (w === 'COPY' || w === 'MOVE') {
      next(); const o = object(); if (!o) fail(`${w} WHAT`);
      if (pw() !== 'TO') fail(`${w} NEEDS TO`);
      next();
      const to = next();
      const numbered = NUMBERED.includes(o.kind);
      const isNum = to != null && NUM.test(to);
      let replace = false;
      while (!end()) { if (pw() === 'REPLACE') { next(); replace = true; } else fail(`UNRECOGNIZED ${peek().toUpperCase()}`); }
      if (w === 'MOVE') {
        if (!numbered) fail('MOVE CHANGES A NUMBER (LABEL RENAMES)');
        if (!isNum || !(+to > 0)) fail(`MOVE ${objectText(show, o.kind, o.id).toUpperCase()} TO WHAT NUMBER`);
        return out([{ op: 'move', kind: o.kind, id: o.id, number: +to, ...(replace ? { replace } : {}) }]);
      }
      if (isNum && numbered) {
        const P = show.presets[o.id];
        const prefix = o.kind === 'preset' ? ({ color: 'cp', intensity: 'ip' }[P?.palette] ?? 'pr') : o.kind === 'group' ? 'g' : o.kind;
        return out([{ op: 'copy', kind: o.kind, id: o.id, to: `${prefix}${libraryNumberText(+to)}`, number: +to, ...(replace ? { replace } : {}) }]);
      }
      if (to == null || !ID.test(to)) fail(`BAD NAME ${(to ?? '').toUpperCase()}`.trim());
      return out([{ op: 'copy', kind: o.kind, id: o.id, to }]);
    }
    if (w === 'UNDO' || w === 'REDO') { next(); done(); return out([{ op: w.toLowerCase() }]); }
    if (w === 'LABEL') {
      // LABEL object text, or (as on Eos) LABEL text for what the bar holds: the one selected group, else the open
      // look or overlay.
      next();
      let o = object();
      if (!o) {
        const sel = ctx.selection || [];
        const grp = sel.length === 1 && sel[0].startsWith('group:') ? { kind: 'group', id: sel[0].slice(6) } : null;
        const opn = ctx.open ? { kind: ctx.open.kind, id: ctx.open.id } : null;
        // One group selected and a look open: say which, rather than guess.
        if (grp && opn) fail(`LABEL WHAT: LABEL ${objectText(show, grp.kind, grp.id).toUpperCase()} TEXT, OR LABEL ${objectText(show, opn.kind, opn.id).toUpperCase()} TEXT`);
        if (grp || opn) o = grp || opn;
        else fail(sel.length ? 'LABEL WHAT: SELECT ONE GROUP, OR SAY LABEL GROUP n TEXT' : 'LABEL WHAT: SELECT A GROUP OR OPEN A LOOK');
      }
      const name = rest();
      if (!name) fail('LABEL NEEDS TEXT');
      return out([{ op: 'label', kind: o.kind, id: o.id, name }]);
    }
    if (w === 'RATE') {
      next();
      if (pw() !== 'FX') fail('RATE FX WHAT');
      const o = object();
      const k = pw();
      let rate;
      if (k === 'RESET') { next(); rate = null; }
      else if (k === 'BPM' || k === 'PERIOD') { next(); const v = next(); if (v == null || !NUM.test(v) || +v <= 0) fail(`BAD ${k} ${(v ?? '').toUpperCase()}`.trim()); rate = { [k.toLowerCase()]: +v }; }
      else { const v = next(); if (v == null || !NUM.test(v) || +v <= 0) fail(`BAD RATE ${(v ?? '').toUpperCase()}`.trim()); rate = { hz: +v }; }
      done();
      return out([{ op: 'fxrate', space: show.fx[o.id].space, fx: o.id, rate }]);
    }
    if (w === 'LOOK' || w === 'OVERLAY' || w === 'FX') {
      const o = object();
      const sp = show[SECT[o.kind]][o.id].space;
      if (end()) {
        return { ok: true, force, commands: [], echo: objectText(show, o.kind, o.id), open: { kind: o.kind, id: o.id }, ...(sp !== ctx.space ? { space: sp } : {}) };
      }
      if (w !== 'FX' && peek()?.toUpperCase() === 'CHANNEL') {
        next();
        const fixture = channelIn(sp, next());
        const action = pw();
        if (action !== 'AT' && action !== 'REMOVE') fail('CHANNEL NEEDS AT OR REMOVE');
        next();
        const value = action === 'REMOVE' ? null : level(next(), false);
        done();
        return out([{ op: 'lookchannel', kind: o.kind, id: o.id, space: sp, fixture, level: value }]);
      }
      // LOOK n AS OVERLAY / OVERLAY n AS LOOK: the same object, the other type (AC, Dec 13).
      if (w !== 'FX' && pw() === 'AS') {
        next();
        const to = pw();
        if (to !== 'LOOK' && to !== 'OVERLAY') fail('AS LOOK OR AS OVERLAY');
        next(); done();
        if (to.toLowerCase() === o.kind) fail(`ALREADY ${to === 'LOOK' ? 'A LOOK' : 'AN OVERLAY'}`);
        return out([{ op: 'convert', kind: o.kind, id: o.id, to: to.toLowerCase() }]);
      }
      const set = fields(o.kind);
      return out([{ op: 'fields', kind: o.kind, id: o.id, set }]);
    }

    function fields(kind) {
      if (kind === 'fx') return fxFields();
      const set = {};
      const L = kind === 'look';
      const isField = k => (L ? ['TIME', 'DELAY', 'TAG', 'ARCHIVE', 'UNARCHIVE', 'LABEL'] : ['PRIORITY', 'LTP', 'HTP', 'IN', 'OUT', 'EXCLUSIVE', 'HIT', 'RETRIGGER', 'LABEL']).includes(k);
      const opt = () => (!end() && !isField(pw()) ? next() : null);
      while (!end()) {
        const k = pw();
        if (!isField(k)) fail(`UNRECOGNIZED ${peek().toUpperCase()}`);
        next();
        if (k === 'LABEL') { set.name = rest(); i = tokens.length; if (!set.name) fail('LABEL NEEDS TEXT'); break; }
        if (k === 'TIME') {
          const v = opt();
          if (v == null) { set.timing = null; continue; }
          const t = time(v);
          const upT = typeof t === 'number' ? t : t.up ?? t.down;
          set.timing = { ...(set.timing || {}), intensity: t, color: upT, other: upT };
        } else if (k === 'DELAY') { const v = opt(); set.timing = { ...(set.timing || {}), delay: v == null ? 0 : seconds(v) }; }
        else if (k === 'ARCHIVE' || k === 'UNARCHIVE') set.archived = k === 'ARCHIVE';
        else if (k === 'TAG') { const tags = []; while (!end() && !isField(pw())) tags.push(next().toLowerCase()); set.tags = tags; }
        else if (k === 'PRIORITY') { const v = next(); if (v == null || !/^-?\d+$/.test(v)) fail(`BAD PRIORITY ${(v ?? '').toUpperCase()}`.trim()); set.priority = +v; }
        else if (k === 'LTP' || k === 'HTP') set.merge = k.toLowerCase();
        else if (k === 'IN' || k === 'OUT') set[k.toLowerCase()] = seconds(next());
        else if (k === 'EXCLUSIVE') { const v = opt(); if (v != null && !ID.test(v)) fail(`BAD NAME ${v.toUpperCase()}`); set.exclusive = v; }
        else if (k === 'HIT') { const v = opt(); set.hit = v == null ? null : { hold: seconds(v) }; }
        else if (k === 'RETRIGGER') {
          const v = word(next());
          if (!['RESTART', 'IGNORE', 'STACK'].includes(v)) fail(`BAD RETRIGGER ${v ?? ''}`.trim());
          set.retrigger = v.toLowerCase();
        }
      }
      if (!Object.keys(set).length) fail('NOTHING TO SET');
      return set;
    }

    function fxFields() {
      const set = {};
      const WORDS = ['WAVE', 'CHASE', 'RANDOM', 'PARAM', 'SHAPE', 'LOW', 'HIGH', 'SIZE', 'RATE', 'BPM', 'PERIOD', 'SPREAD', 'ORDER',
        'DIRECTION', 'FADE', 'SMOOTH', 'SEED', 'IN', 'OUT', 'PRIORITY', 'DURATION', 'LOOP', 'ONTAKE', 'EXCLUSIVE', 'STEPS', 'LABEL'];
      const val = k => { const v = next(); if (v == null || !(NUM.test(v) || SIGNED.test(v))) fail(`BAD ${k} ${(v ?? '').toUpperCase()}`.trim()); return +v; };
      const pos = k => { const v = val(k); if (!(v > 0)) fail(`BAD ${k} ${v}`); return v; };
      const pct = k => { const v = val(k); if (v < 0 || v > 100) fail(`BAD ${k} ${v}`); return v; };
      const pick = (k, list) => { const v = word(next()); if (!list.includes(v)) fail(`BAD ${k} ${v ?? ''}`.trim()); return v.toLowerCase(); };
      while (!end()) {
        const k = pw();
        if (!WORDS.includes(k)) fail(`UNRECOGNIZED ${peek().toUpperCase()}`);
        next();
        if (k === 'LABEL') { set.name = rest(); i = tokens.length; if (!set.name) fail('LABEL NEEDS TEXT'); break; }
        if (FX_TYPE_WORDS.includes(k)) set.type = k.toLowerCase();
        else if (k === 'PARAM') { const v = word(next()); if (v !== 'INTENSITY' && !PARAM_WORDS.has(v)) fail(`BAD PARAM ${v ?? ''}`.trim()); set.param = v.toLowerCase(); }
        else if (k === 'SHAPE') set.shape = pick(k, ['SINE', 'TRIANGLE', 'SQUARE', 'RAMP', 'SAW']);
        else if (k === 'LOW' || k === 'HIGH') set[k.toLowerCase()] = val(k);
        else if (k === 'SIZE') { const v = val(k); if (v < 0) fail(`BAD SIZE ${v}`); set.size = v; }
        else if (k === 'RATE') set.rate = { hz: pos(k) };
        else if (k === 'BPM') set.rate = { bpm: pos(k) };
        else if (k === 'PERIOD') set.rate = { period: pos(k) };
        else if (k === 'SPREAD' || k === 'FADE' || k === 'SMOOTH') set[k.toLowerCase()] = pct(k);
        else if (k === 'ORDER') set.order = pick(k, ['FORWARD', 'REVERSE', 'OUT', 'IN']);
        else if (k === 'DIRECTION') set.direction = pick(k, ['FORWARD', 'REVERSE', 'BOUNCE', 'RANDOM']);
        else if (k === 'SEED') { const v = next(); if (v == null || !/^\d+$/.test(v)) fail(`BAD SEED ${(v ?? '').toUpperCase()}`.trim()); set.seed = +v; }
        else if (k === 'IN' || k === 'OUT') set[k.toLowerCase()] = seconds(next());
        else if (k === 'PRIORITY') { const v = next(); if (v == null || !/^-?\d+$/.test(v)) fail(`BAD PRIORITY ${(v ?? '').toUpperCase()}`.trim()); set.priority = +v; }
        else if (k === 'DURATION') { const t = seconds(next()); if (!(t > 0)) fail('BAD DURATION'); set.duration = t; }
        else if (k === 'LOOP') set.duration = null;
        else if (k === 'ONTAKE') set.stopOnTake = pick(k, ['STOP', 'KEEP']) === 'stop';
        else if (k === 'EXCLUSIVE') { const v = !end() && !WORDS.includes(pw()) ? next() : null; if (v != null && !ID.test(v)) fail(`BAD NAME ${v.toUpperCase()}`); set.exclusive = v; }
        else if (k === 'STEPS') {
          const steps = [];
          // STEPS runs until the next field word. OUT with a time after it is the OUT field, not a step.
          const stepEnd = () => end() || (WORDS.includes(pw()) && !(pw() === 'OUT' && !(tokens[i + 1] != null && NUM.test(tokens[i + 1]))));
          while (!stepEnd()) {
            const s2 = pw();
            if (s2 === 'FULL' || s2 === 'OUT') { next(); steps.push({ intensity: s2 === 'FULL' ? 100 : 0 }); }
            else if (PAL_KIND[s2] || s2 === 'PALETTE') steps.push({ preset: object().id });
            else fail(`BAD STEP ${peek().toUpperCase()}`);
          }
          if (!steps.length) fail('STEPS NEEDS PALETTES');
          set.steps = steps;
        }
      }
      if (!Object.keys(set).length) fail('NOTHING TO SET');
      return set;
    }

    // ---- selection ----
    const items = [];
    let edits = false;
    let lastType = 'ch';
    let sign = '';
    const itemStart = () => {
      const k = pw(), t = peek();
      return k === 'CH' || k === 'FIX' || k === 'GROUP' || NUM.test(t) || RANGE.test(t) || ADDR.test(t) || SIGNED.test(t) || k === '+' || k === '-';
    };
    const chItem = (a, b) => {
      if (!/^\d+$/.test(a)) fail(`BAD CH ${a.toUpperCase()}`);
      if (b != null) {
        if (!/^\d+$/.test(b)) fail(`BAD CH ${b.toUpperCase()}`);
        const lo = Math.min(+a, +b), hi = Math.max(+a, +b);
        const numbered = Object.keys(show.fixtures).some(id => /^\d+$/.test(id) && +id >= lo && +id <= hi);
        const byAddress = numbered ? [] : addressed(show, space, n => n >= lo && n <= hi);
        if (byAddress.length) return byAddress.sort((x, y) => x.address - y.address).map(F => `fix:${F.id}`);
        return `range:${+a}-${+b}`;
      }
      if (!Object.hasOwn(show.fixtures, String(+a))) {
        const byAddress = addressed(show, space, n => n === +a);
        if (byAddress.length > 1) fail(`AMBIGUOUS CH ${+a} · USE FIX NAME OR U/A`);
        if (byAddress.length) return `fix:${byAddress[0].id}`;
      }
      return `fix:${+a}`;
    };
    const numberItem = n => {
      if (lastType === 'group') { const id = findGroup(show, n); if (!id) fail(`NO GROUP ${n}`); return `group:${id}`; }
      if (pw() === 'THRU') {
        next();
        if (pw() === 'THRU') {
          next();
          const hi = maxChannel(show) || maxAddress(show, space);
          if (!hi) fail('NO CHANNELS');
          return chItem(n, String(hi));
        }
        return chItem(n, next());
      }
      return chItem(n);
    };
    if (pw() === '+' || pw() === '-' || SIGNED.test(peek() ?? '')) edits = true;
    while (!end() && itemStart()) {
      const k = pw(), t = peek();
      if (k === '+' || k === '-') { next(); sign = k === '-' ? '-' : ''; if (end() || !itemStart()) fail(`${k} WHAT`); continue; }
      let item;
      if (SIGNED.test(t)) { next(); sign = t[0] === '-' ? '-' : ''; item = numberItem(t.slice(1)); }
      else if (k === 'CH') { next(); lastType = 'ch'; const a = next(); if (a == null) fail('CH WHAT'); const r = a.match(RANGE); item = r ? chItem(r[1], r[2]) : numberItem(a); }
      else if (k === 'FIX') {
        next(); lastType = 'ch';
        const a = next();
        if (a == null) fail('FIX WHAT');
        if (/^\d+$/.test(a)) item = pw() !== 'THRU' && Object.hasOwn(show.fixtures, a) ? `fix:${a}` : numberItem(a);
        else { const id = findFixture(show, a); if (!id) fail(`NO FIX ${a.toUpperCase()}`); item = `fix:${id}`; }
      } else if (k === 'GROUP') {
        next(); lastType = 'group';
        const a = next();
        if (a == null) fail('GROUP WHAT');
        const id = findGroup(show, a);
        if (!id) fail(`NO GROUP ${a.toUpperCase()}`);
        item = `group:${id}`;
      } else if (RANGE.test(t)) { next(); const r = t.match(RANGE); item = chItem(r[1], r[2]); }
      else if (ADDR.test(t)) { next(); const r = t.match(ADDR); item = `addr:${+r[1]}/${+r[2]}`; }
      else { next(); item = numberItem(t); }
      for (const one of [item].flat()) items.push(sign + one);
      sign = '';
    }
    let selection;
    if (items.length) {
      selection = edits ? [...(ctx.selection || []), ...items] : items;
      if (edits && !(ctx.selection || []).length && items[0].startsWith('-')) fail('NOTHING SELECTED');
      // Name what isn't there before anything runs: NO CH 999, CH 5 NOT IN MAIN.
      const { errors } = expandTargets(show, null, items.map(x => x.replace(/^-/, '')));
      if (errors.length) fail(errors[0]);
    }
    const lineTargets = selection; // what this line names, if anything
    const targets = selection ?? ctx.selection ?? [];
    const withSel = r => (selection ? { ...r, selection } : r);
    if (end()) {
      if (!selection) fail(`UNRECOGNIZED ${String(tokens[0]).toUpperCase()}`);
      return { ok: true, force, commands: [], echo: printTargets(show, selection), selection };
    }

    // GROUP 999 LABEL text (as on Eos): names the one group the line selects.
    if (lineTargets) gluedLabel();
    if (pw() === 'LABEL' && lineTargets) {
      next();
      if (!(lineTargets.length === 1 && lineTargets[0].startsWith('group:'))) fail('LABEL NAMES ONE GROUP: GROUP n LABEL TEXT');
      const name = rest(); i = tokens.length;
      if (!name) fail('LABEL NEEDS TEXT');
      return withSel(out([{ op: 'label', kind: 'group', id: lineTargets[0].slice(6), name }]));
    }

    // ---- place: STAGE > PLACE in EDIT. x y in % of the plan (0 0 top left, camera side at the bottom). ----
    //   CH 101 PLACE 40 60 · CH 101 THRU 110 PLACE OFF (off the plan) · PLACE 40 60 (the selection)
    if (pw() === 'PLACE') {
      next();
      if (ctx.mode !== 'edit') fail('PLACE IS EDIT ONLY');
      if (!targets.length) fail('NOTHING SELECTED');
      const { fixtures, errors } = expandTargets(show, space, targets);
      if (errors.length) fail(errors[0]);
      if (!fixtures.length) fail('NOTHING SELECTED');
      let pos = null;
      if (pw() === 'OFF') next();
      else {
        const xs = next(), ys = next();
        if (xs == null || ys == null) fail('PLACE NEEDS X Y OR OFF');
        for (const v of [xs, ys]) if (!NUM.test(v) || +v > 100) fail(`BAD PLACE ${v.toUpperCase()} · 0 TO 100`);
        if (fixtures.length > 1) fail('PLACE X Y TAKES ONE FIXTURE');
        pos = { x: +xs, y: +ys };
      }
      done();
      return withSel(out([{ op: 'place', positions: Object.fromEntries(fixtures.map(f => [f, pos])) }]));
    }

    // ---- record / update ----
    if (pw() === 'RECORD' || pw() === 'UPDATE') {
      const mode = word(next()) === 'UPDATE' ? 'update' : 'record';
      // RECORD SAFE / UPDATE SAFE: the programmer becomes (or joins) this space's work-light values.
      if (pw() === 'SAFE') {
        next();
        const cmd = { op: 'record', space, kind: 'safe', mode };
        while (!end()) { const k = word(next()); if (k === 'REPLACE' && mode === 'record') cmd.replace = true; else fail(`UNRECOGNIZED ${k}`); }
        if (lineTargets?.length) cmd.targets = lineTargets;
        return withSel(out([cmd]));
      }
      let o = object(true);
      if (!o) {
        const op = ctx.open;
        if (!op) fail(`${mode === 'update' ? 'UPDATE' : 'RECORD'} WHAT`);
        o = { kind: op.kind, id: op.id };
      }
      if (mode === 'update' && o.isNew) fail(`NO ${objectText(show, o.kind, o.id, o).toUpperCase()}`);
      const cmd = { op: 'record', space, kind: o.kind, id: o.id, mode };
      if (o.number != null) cmd.number = o.number;
      if (o.palette) cmd.palette = o.palette;
      while (!end()) {
        gluedLabel();
        const k = word(next());
        if (k === 'REPLACE') cmd.replace = true;
        else if (k === 'LABEL') { const t = rest(); i = tokens.length; if (!t) fail('LABEL NEEDS TEXT'); cmd.name = t; }   // last: the rest is the label
        else if (k === 'STAGE') cmd.stage = true;
        else if (k === 'PALETTE' && mode === 'update') cmd.presets = 'preset';
        else if (k === 'ONLY' && mode === 'update') cmd.presets = 'look';
        else if (o.kind === 'fx' && FX_TYPE_WORDS.includes(k)) cmd.type = k.toLowerCase();
        else if (o.kind === 'fx' && (k === 'INTENSITY' || PARAM_WORDS.has(k))) cmd.param = k.toLowerCase();
        else if (o.kind === 'fx' && k === 'PARAM') {
          const v = word(next()); if (v !== 'INTENSITY' && !PARAM_WORDS.has(v)) fail(`BAD PARAM ${v ?? ''}`.trim()); cmd.param = v.toLowerCase();
        }
        else fail(`UNRECOGNIZED ${k}`);
      }
      const T = o.kind === 'preset' || o.kind === 'group' || (o.kind === 'fx' && mode === 'record') ? targets : lineTargets;
      if (T?.length) cmd.targets = T;
      if ((o.kind === 'group' || (o.kind === 'fx' && mode === 'record')) && !T?.length) fail('NOTHING SELECTED');
      // RECORD LOOK x while a look or overlay is open: the new one starts from it (CLI plan §2.6, open target).
      if (mode === 'record' && !cmd.stage && (o.kind === 'look' || o.kind === 'overlay') && ctx.open
        && (ctx.open.kind === 'look' || ctx.open.kind === 'overlay') && ctx.open.id !== o.id
        && show[SECT[ctx.open.kind]][ctx.open.id]?.space === space) cmd.base = ctx.open.id;
      if (SECT[o.kind] && !o.isNew && show[SECT[o.kind]][o.id].space !== space) {
        fail(`${objectText(show, o.kind, o.id).toUpperCase()} IS IN ${show[SECT[o.kind]][o.id].space.toUpperCase()}`);
      }
      return withSel(out([cmd]));
    }

    // ---- set ----
    // A profile's own parameter (ZOOM 40, GOBO 3, FAN 20), where a fixture in this space has one and the word isn't
    // a command word: the OTHER section types these.
    const otherParam = k => { const p = k.toLowerCase(); return /^[a-z][a-z0-9_]*$/.test(p) && !known().has(k) && !!show?.spaces?.[space]?.fixtures?.some(f => show.fixtures[f]?.params?.has(p)); };
    const values = {}, presets = [];
    let t, outOf = false;
    const pal = () => {
      const k = pw();
      if (PAL_KIND[k]) { const o = object(); return o.id; }
      if (k === 'PALETTE') { const o = object(); return o.id; }
      return null;
    };
    const isPal = () => !!PAL_KIND[pw()] || pw() === 'PALETTE';
    let any = false;
    while (!end()) {
      const k = pw();
      if (k === 'AT') {
        next();
        if (end()) { outOf = true; break; }
        if (isPal()) { presets.push(pal()); any = true; continue; }
        if (pw() === 'TIME') { outOf = true; continue; }
        values.intensity = levelAfterAt(); any = true;
      } else if (k === 'FULL' || k === 'OUT') { next(); values.intensity = k === 'FULL' ? 100 : 0; any = true; }
      else if (k === 'XY') {
        next();
        const a = next(), b = next();
        if (a == null || b == null) fail('XY NEEDS x AND y');
        if (!NUM.test(a) || +a > 0.8) fail(`BAD XY ${a}`);
        if (!NUM.test(b) || +b > 0.9) fail(`BAD XY ${b}`);
        values.x = +a; values.y = +b; any = true;
      }
      else if (k === 'INTENSITY' || PARAM_WORDS.has(k) || otherParam(k)) {
        next();
        const p = k.toLowerCase();
        if (isPal()) { values[p] = { preset: pal() }; any = true; continue; }
        const v = next();
        if (v == null) fail(`${k} NEEDS A VALUE`);
        if (p === 'intensity') values[p] = swallowOptionalPercentSuffix(level(v));
        else if (SIGNED.test(v) && rangeOf(p)[0] >= 0) values[p] = { rel: +v }; // TINT -10 is a value, not a nudge
        else if (NUM.test(v) || SIGNED.test(v)) { const [lo, hi] = rangeOf(p); if (+v < lo || +v > hi) fail(`BAD ${k} ${v}`); values[p] = +v; }
        else fail(`BAD ${k} ${v.toUpperCase()}`);
        any = true;
      } else if (isPal()) { presets.push(pal()); any = true; }
      else if (k === 'TIME') { next(); t = time(next()); }
      else fail(`UNRECOGNIZED ${peek().toUpperCase()}`);
    }
    if (!targets.length) fail('NOTHING SELECTED');
    if (outOf) {
      if (any) fail('AT NEEDS A LEVEL');
      return withSel(out([{ op: 'clear', space, layer, targets, ...(t != null ? { time: t } : {}) }]));
    }
    if (!any) fail('NOTHING TO SET');
    const cmd = { op: 'set', space, layer, targets };
    if (Object.keys(values).length) cmd.values = values;
    if (presets.length) cmd.presets = presets;
    if (t != null) cmd.time = t;
    return withSel(out([cmd]));
  } catch (e) {
    if (!(e instanceof Fail)) throw e;
    return { ok: false, force, commands: [], message: e.message, echo: tokens.join(' ').toUpperCase(),
      ...blame(line, tokens, spans, i, pastEnd, e.message, show) };
  }
}

// Where a failed line went wrong, for the bar (AC, Dec 6: flag a bad line before it is sent, but don't go red while
// the operator is still typing). Returns { incomplete, at: [start, end) | null }.
//   incomplete: the line stops short (TAKE LOOK, COPY LOOK day, GROUP keys CCT) or its last word, still being
//               typed, starts a word or a name the show knows (TAKE LOOK da). Enter still doesn't send it.
//   at:         the typed word to mark: the token the error names, else the one the parser stopped on.
// Every command word, alias and parameter name: what a glued L-word must not be, or start (gluedLabel).
let KNOWN = null;
const known = () => (KNOWN ||= new Set([...KEYWORDS, ...Object.keys(ALIAS), ...PARAM_WORDS, 'INTENSITY', ...FX_TYPE_WORDS].map(s => s.toUpperCase())));
const KEYWORDS = ['CH', 'GROUP', 'FIX', 'THRU', 'AT', 'FULL', 'OUT', 'TIME', 'XY', 'CP', 'IP', 'PR', 'PALETTE', 'RECORD', 'UPDATE', 'REPLACE', 'STAGE', 'ONLY',
  'LOOK', 'OVERLAY', 'FX', 'TAKE', 'BACK', 'RELEASE', 'ALL', 'SAFE', 'GM', 'FXGM', 'BUS', 'KILL', 'BLACKOUT', 'ONAIR', 'OFF', 'CLEAR', 'DELETE', 'COPY', 'MOVE', 'UNDO', 'REDO', 'TO', 'LABEL',
  'RATE', 'BPM', 'PERIOD', 'RESET', 'SPACE', 'PROGRAMMER', 'MANUAL', 'HELP', 'DELAY', 'TAG', 'ARCHIVE', 'UNARCHIVE', 'AS', 'PRIORITY', 'LTP', 'HTP', 'IN', 'EXCLUSIVE', 'HIT',
  'RETRIGGER', 'RESTART', 'IGNORE', 'STACK', 'WAVE', 'CHASE', 'RANDOM', 'PARAM', 'SHAPE', 'SINE', 'TRIANGLE', 'SQUARE', 'RAMP', 'SAW', 'LOW', 'HIGH',
  'SIZE', 'SPREAD', 'ORDER', 'FORWARD', 'REVERSE', 'DIRECTION', 'BOUNCE', 'FADE', 'SMOOTH', 'SEED', 'DURATION', 'LOOP', 'ONTAKE', 'STOP', 'KEEP',
  'STEPS', 'INTENSITY', 'HOME', 'PROFILE', 'DEFAULT', 'TALENT', 'NONE', 'PLACE', 'RESTORE', 'DISCARD', 'STATE', ...PARAM_WORDS];
function blame(line, tokens, spans, i, pastEnd, message, show) {
  const words = new Set(String(message).toUpperCase().split(/\s+/));
  let k = -1;
  for (let j = Math.min(i, tokens.length - 1); j >= 0; j--) if (words.has(String(tokens[j]).toUpperCase())) { k = j; break; }
  const last = tokens.length - 1;
  const typingLast = k === last && !/\s$/.test(String(line)) && startsKnown(tokens[k], show);
  const incomplete = pastEnd || typingLast || (i >= tokens.length && k !== last);
  if (k < 0 && !incomplete) k = Math.min(i, last);
  return { incomplete, at: k >= 0 ? spans[k] : null };
}
function startsKnown(tok, show) {
  const t = String(tok).toUpperCase();
  if (!t) return false;
  if (KEYWORDS.some(w => w.startsWith(t) && w !== t)) return true;
  for (const sec of ['looks', 'overlays', 'fx', 'groups', 'fixtures', 'presets', 'spaces'])
    for (const o of Object.values(show?.[sec] || {}))
      if (String(o.id).toUpperCase().startsWith(t) && String(o.id).toUpperCase() !== t) return true;
  return false;
}
