// QLX command help: the one source for CLI `HELP <topic>`, the web help panel (F1), the keyboard map and the
// printable cheat sheet (GET /help on the look server, or `node src/look/cli/help.js > cheat.html`).
// Pure JavaScript, no Node or DOM imports, so the panel imports this same file.
//
// Each topic: title, words (what `HELP <word>` finds it by), syntax lines, examples [line, what it does], notes.

import { shortList, KEY_MAP } from './aliases.js';

export const TOPICS = [
  {
    id: 'select', title: 'Select', words: ['SELECT', 'CH', 'GROUP', 'FIX', 'THRU', '+', '-', 'SELECTION'],
    syntax: ['CH n [THRU n]   or just n, n-n', 'CH n THRU THRU   or n TT   (n through the highest channel)', 'GROUP n | GROUP name', 'FIX id', 'u/a   (universe/address)', 'item + item - item'],
    examples: [['GROUP keys', 'select the keys group'], ['101 THRU 110', 'channels 101 to 110'], ['1 TT', 'channel 1 through the highest channel in the show'], ['+ FIX fill', 'add the fill to the selection'],
      ['- 105', 'take 105 out of the selection'], ['2/33', 'whatever is patched at universe 2 address 33']],
    notes: 'THRU THRU, or TT, runs from the channel you named to the highest channel number recorded in the show. Numbers with no fixture are skipped. The selection stays until CLEAR or a new selection. A line that starts with + or - edits it. On a grid: click selects one, Ctrl+click toggles, Shift+click selects from the last click through this one. ONE, ADD and THRU do the same on a touch screen.',
  },
  {
    id: 'set', title: 'Set levels and colour', words: ['SET', 'AT', 'FULL', 'OUT', 'LEVEL', 'TIME', 'CCT', 'TINT', 'HUE', 'SAT', 'XY', 'PARAM', 'PARAMS'],
    syntax: ['[selection] AT level | FULL | OUT', '[selection] AT [TIME t]   (no level: take it out of the layer)', 'level: 0-100 (absolute), +n/-n (percentage points), +n%/-n% (proportional), AT / n (scale to n% of each fixture’s current level)', '[selection] param value   (CCT TINT HUE SAT RED GREEN BLUE WHITE AMBER LIME STROBE)', '[selection] XY x y   (CIE 1931; each fixture makes the nearest it can)', '... TIME t'],
    examples: [['GROUP keys AT 70', 'keys to 70%'], ['1 TT AT 50!', 'over 50 channels asks first; ! answers yes'], ['AT +10', 'add 10 percentage points: 40% becomes 50%'],
      ['AT / 50', 'scale each fixture to 50% of its own level (Eos AT /)'], ['CH 101 A /50', 'channel 101 to half its current level (A keypad, slash glued)'],
      ['AT +10%', 'raise each fixture by 10% of its own level: 40% becomes 44%'], ['AT -10%', 'lower each fixture by 10% of its own level: 40% becomes 36%'],
      ['101 FULL', 'channel 101 to full'], ['CCT 5600', 'selection to 5600 K'],
      ['GROUP keys AT 80 CCT 3200 TIME 3', 'level and colour in 3 seconds'], ['GROUP keys XY 0.3127 0.329', 'D65 white as CIE xy'],
      ['GROUP keys AT', 'take the keys out of the layer (Eos AT ENTER); the panel asks for Enter twice'],
      ['GROUP keys AT TIME 3', 'the keys fade to what is underneath in 3 seconds, then leave the layer']],
    notes: 'EDIT types into the PROGRAMMER (reaches stage only while the space is off air). RUN types into MANUAL (live). Proportional intensity uses each fixture’s current level in that layer, before masters and FX; zero stays zero and results clamp to 0–100%. In Library, AT changes the programmer, not stored levels.',
  },
  {
    id: 'palette', title: 'Palettes', words: ['PALETTE', 'PALETTES', 'CP', 'IP', 'PR', 'PRESET'],
    syntax: ['[selection] CP n | IP n | PRESET n (PR n)', '[selection] PALETTE name', 'param CP n   (just that parameter)'],
    examples: [['GROUP keys CP 5', 'colour palette 5 on the keys'], ['PALETTE key-day', 'a named palette'], ['HUE CP 3', 'only the hue from CP 3']],
    notes: 'CP = colour, IP = intensity, PRESET (PR) = all parameters. Looks keep the reference, so updating a palette updates every look that uses it.',
  },
  {
    id: 'record', title: 'Record and update', words: ['RECORD', 'UPDATE', 'REPLACE', 'STAGE', 'ONLY'],
    syntax: ['RECORD LOOK name [STAGE] [REPLACE]', 'RECORD OVERLAY name | FX name [WAVE|CHASE|RANDOM] [param]', 'RECORD CP n | IP n | PR n | PALETTE name | GROUP n|name',
      'UPDATE [object] [PALETTE | ONLY]', 'RECORD SAFE [REPLACE] | UPDATE SAFE'],
    examples: [['RECORD LOOK day', 'the programmer into look DAY'], ['RECORD LOOK day STAGE', 'what is on stage now, programmer included'],
      ['RECORD GROUP keys', 'the selection as group KEYS'], ['RECORD GROUP 999 LABEL Test groups', 'record and name it in one line (LABEL goes last)'], ['RECORD GROUP 1!', 'replace group 1 without asking'], ['UPDATE', 'the open look from the programmer'],
      ['UPDATE!', 'over a palette: change the palette without asking'], ['RECORD FX pulse WAVE', 'an intensity wave on the selection'],
      ['RECORD SAFE', 'the programmer as this space\'s work lights (WORK LIGHTS button)'], ['UPDATE SAFE', 'add the programmer to the work lights']],
    notes: 'Looks, overlays and FX recorded by name get an available number in their space. Record by number to pick one. Recording over something that exists asks REPLACE? first; UPDATE over palette values asks PALETTE or THIS LOOK ONLY. End the line with ! to skip the question and take the first answer (REPLACE, PALETTE), or tap an answer on the bar.',
  },
  {
    id: 'take', title: 'Looks: take, back, release', words: ['TAKE', 'LOOK', 'BACK', 'RELEASE', 'HOME', 'GO'],
    syntax: ['TAKE [LOOK] name [TIME t]', 'BACK [ALL] [TIME t]', 'RELEASE [ALL]   (back to HOME)'],
    examples: [['TAKE LOOK day', 'take look DAY by name'], ['TAKE LOOK 12', 'take look 12 in the bar\'s space'], ['TAKE night TIME 5', 'in 5 seconds'], ['BACK', 'undo the last TAKE'], ['RELEASE', 'release to HOME']],
    notes: 'A TAKE clears MANUAL unless the space keeps it. Effects keep running unless set ONTAKE STOP.',
  },
  {
    id: 'overlay', title: 'Overlays and hits', words: ['OVERLAY', 'OVERLAYS', 'HIT', 'RETRIGGER'],
    syntax: ['TAKE OVERLAY name', 'RELEASE OVERLAY name', 'OVERLAY name field...'],
    examples: [['TAKE OVERLAY bg-red', 'bring an overlay in'], ['RELEASE OVERLAY bg-red', 'take it out'], ['OVERLAY goal HIT 2 RETRIGGER STACK', 'make GOAL a 2 s hit that stacks']],
    notes: 'Overlay fields: PRIORITY n, LTP, HTP, IN t, OUT t, EXCLUSIVE [name], HIT [hold], RETRIGGER RESTART|IGNORE|STACK, LABEL text.',
  },
  {
    id: 'fx', title: 'Effects', words: ['FX', 'EFFECT', 'EFFECTS', 'RATE', 'BPM', 'WAVE', 'CHASE', 'RANDOM', 'STOP'],
    syntax: ['TAKE FX name', 'RELEASE FX', 'RELEASE FX name', 'STOP ALL FX', 'STOP FX', 'STOP FX name', 'STOP ALL FX!   (cut home space now)', 'STOP ALL FX!!  (cut every space now)', 'RATE FX name n | BPM n | PERIOD t | RESET   (n = Hz)', 'FX name field...'],
    examples: [['TAKE FX pulse', 'start PULSE'], ['RATE FX pulse BPM 90', 'run it at 90 BPM'], ['RELEASE FX', 'stop every effect in the space (uses each FX OUT time)'],
      ['STOP ALL FX!', 'cut every FX in this studio now'], ['STOP ALL FX!!', 'cut FX in every studio now'], ['FX pulse SHAPE SQUARE SPREAD 50', 'change its shape and spread']],
    notes: 'RELEASE FX / STOP FX / STOP ALL FX stop effects in the home space (OUT fade). ! cuts that space immediately (no fade). !! cuts every space. The panel STOP ALL FX button cuts the board’s space. EFFECT/EFFECTS are accepted as FX. FX fields: WAVE CHASE RANDOM, PARAM p, SHAPE SINE|TRIANGLE|SQUARE|RAMP|SAW, LOW n, HIGH n, SIZE n, RATE n, BPM n, PERIOD t, SPREAD n, ORDER, DIRECTION, FADE n, SMOOTH n, SEED n, IN t, OUT t, PRIORITY n, DURATION t, LOOP, ONTAKE STOP|KEEP, EXCLUSIVE, STEPS ..., LABEL text.',
  },
  {
    id: 'page', title: 'Pages: TAB n, PAGE name', words: ['TAB', 'PAGE', 'PAGES'],
    syntax: ['TAB n   (n = the number shown on the tab)', 'TAB   (nothing after: the last page)', 'PAGE name   |   PAGE [SETTINGS] [SHOW | SYSTEM | USER] name', 'name   (a whole page name alone: FAILOVER, GROUPS; TALENT and FX need PAGE)'],
    examples: [['TAB 43', 'SETTINGS > SYSTEM > FAILOVER'], ['TAB 4', 'SETTINGS > SYSTEM, the last tab used there'], ['TAB', 'back to the page before this one'], ['PAGE FAIL', 'FAILOVER (a start of the name is enough)'], ['PAGE SETTINGS SYSTEM SETUP', 'the full path'], ['GROUPS', 'EDIT > GROUPS']],
    notes: 'Numbers: 1 RUN (11 PLAYBACK, 12 STAGE), 2 EDIT (21 PROGRAMMER, 22 PLAYBACK, 23 STAGE, 24 TALENT, 25 GROUPS, 26 PALETTES, 27 FX), 3 SHOW (31-37: SHOW FILE, CONFIG, TRIGGERS, TSL, PATCH, KIOSKS, DECKS), 4 SYSTEM (41 SETUP, 42 OUTPUTS, 43 FAILOVER, 44 STORAGE, 45 PATHS), 5 USER (51 PREFERENCES). While TAB or PAGE is on the line, each page it could mean is a chip with its number: Tab or Up / Down highlight one, Enter puts it on the line, Enter again jumps. A start of a name that fits more than one page lists them when Enter is pressed too: pick with TAB n. A page name in the mode you are in wins. A page jump keeps the selection and the open look. BACK is the cue command; the last page is TAB alone.',
  },
  {
    id: 'safe', title: 'SAFE, GM, blackout, on air', words: ['SAFE', 'PANIC', 'GM', 'BLACKOUT', 'ONAIR', 'AIR'],
    syntax: ['SAFE [ALL] [OFF]   (PANIC = SAFE)', 'GM [ALL] level [TIME t]', 'BLACKOUT [ALL] [OFF]', 'ONAIR [ALL] [OFF]'],
    examples: [['SAFE', 'the work look on this space'], ['SAFE ALL OFF', 'SAFE off everywhere'], ['GM 80 TIME 2', 'grand master to 80% in 2 s'], ['ONAIR', 'mark the space on air']],
    notes: 'SAFE wins only where the work look has values: set them with RECORD SAFE, or in Setup > Config. While a space is on air the PROGRAMMER stays off stage.',
  },
  {
    id: 'house', title: 'Clear, delete, copy, move, label', words: ['CLEAR', 'RESTORE', 'DISCARD', 'RESET', 'STATE', 'TEST', 'FAILOVER', 'DELETE', 'COPY', 'MOVE', 'LABEL', 'TO'],
    syntax: ['CLEAR [PROGRAMMER | MANUAL] [ALL]', 'RESTORE PROGRAMMER [ALL] | DISCARD PROGRAMMER [ALL]   (parked at start)', 'RESET STATE   (Setup PIN; asks first)', 'TEST FAILOVER [seconds]   (paired; Setup PIN; asks first; not while ON AIR)', 'DELETE object', 'COPY object TO name | n [REPLACE]', 'MOVE object TO n [REPLACE]', 'LABEL object text', 'GROUP n LABEL text', 'LABEL text   (the selected group, or the open look)',
      'DELETE CHANNEL ref   (from the open look or overlay, not patch)', 'LOOK or OVERLAY ref CHANNEL id AT level | REMOVE'],
    examples: [['CLEAR', 'clear the layer you are typing into, this space'], ['CLEAR MANUAL', 'drop MANUAL'], ['CLEAR PROGRAMMER ALL', 'empty the programmer in every space'], ['RESTORE PROGRAMMER ALL', 'parked programmer back on, every space'], ['DISCARD PROGRAMMER ALL', 'drop the parked programmer'], ['RESET STATE', 'all spaces to home; old state copied to <show>.state-history'], ['TEST FAILOVER 10', 'the other copy leads for 10 s with real output, then hands back'], ['COPY LOOK day TO day2', 'copy a look'], ['C CP200 TO 210', 'copy CP 200 to CP 210'],
      ['MV CP200 TO 205', 'renumber CP 200 as CP 205'], ['MOVE G5 TO 6 REPLACE', 'renumber, overwriting group 6'], ['LABEL LOOK day Day interview', 'rename it'],
      ['GROUP 999 LABEL Test groups', 'name group 999'], ['G999 L Test groups', 'the same, Eos keypad style (L = LABEL)']],
    notes: 'LOOK, OVERLAY and FX accept a name or number; numbers are scoped to one kind and space. Quote a name with spaces. The LABEL text is the rest of the line, as typed. MOVE keeps the item ID; a taken number needs REPLACE.',
  },
  {
    id: 'place', title: 'Place on the STAGE plan (EDIT)', words: ['PLACE'],
    syntax: ['[selection] PLACE x y   (one fixture, x y 0-100 % of the plan)', '[selection] PLACE OFF   (off the plan)'],
    examples: [['CH 101 PLACE 40 60', 'put channel 101 at 40 % across, 60 % down'], ['CH 101 THRU 110 PLACE OFF', 'take 101-110 off the plan'], ['CH 5 PLACE 50 50', 'channel 5 to the middle of the plan']],
    notes: 'Same edit as STAGE > PLACE. 0 0 is the top left; the camera side is at the bottom. EDIT only.',
  },
  {
    id: 'undo', title: 'Undo and redo', words: ['UNDO', 'REDO'],
    syntax: ['UNDO   (Z, Ctrl+Z)', 'REDO   (Y, Ctrl+Y, Ctrl+Shift+Z)'],
    examples: [['UNDO', 'undo the last show edit'], ['Z', 'the same'], ['REDO', 'put it back']],
    notes: 'Show edits only: RECORD, UPDATE, DELETE, COPY, MOVE, LABEL, preset cells, patch, groups, palettes. Playback, SAFE and GM are not undone; BACK undoes a TAKE. 50 steps. Opening another show clears the history. A Setup edit needs the PIN to undo.',
  },
  {
    id: 'look', title: 'Look fields', words: ['FIELDS', 'DELAY', 'TAG', 'ARCHIVE', 'UNARCHIVE', 'AS'],
    syntax: ['LOOK name TIME t | DELAY t | TAG word... | ARCHIVE | UNARCHIVE | LABEL text', 't: 3, 3/5 (up/down), 3/, /5', 'LOOK name AS OVERLAY   OVERLAY name AS LOOK'],
    examples: [['LOOK day TIME 3/5', '3 s up, 5 s down'], ['LOOK day TAG news am', 'tag it'], ['LOOK day ARCHIVE', 'off PLAYBACK buttons'], ['LOOK day LABEL Day interview', 'rename it (LABEL goes last)'],
      ['LOOK couch AS OVERLAY', 'same id, name and levels, now an overlay'], ['OVERLAY couch AS LOOK', 'back again']],
    notes: 'ARCHIVED: off PLAYBACK look buttons, deck auto fill and dials. Still runs by command, deck key, Companion, RossTalk, closures and triggers. AS: triggers, deck keys and kiosk items follow it (TAKE <-> IN). Not while up or in. A trigger that takes the overlay OUT blocks AS LOOK. Fields of the other type are kept for the move back. A look plays absolute; an overlay moves only what it holds.',
  },
  {
    id: 'space', title: 'Spaces and layers', words: ['SPACE', 'PROGRAMMER', 'MANUAL'],
    syntax: ['SPACE name   (switch the bar)', 'SPACE name line   (one line in another space)', 'PROGRAMMER line | MANUAL line'],
    examples: [['SPACE interview', 'the bar now types into INTERVIEW'], ['SPACE greenscreen TAKE LOOK standard', 'take a look in GREEN SCREEN without switching'], ['MANUAL GROUP 1 AT 50', 'straight into MANUAL from EDIT']],
    notes: 'A channel number finds that fixture in any space. The space menu is the home for TAKE, RELEASE, SAFE and a new look, and it is not shown on Patch. SPACE name still switches it, or aims one line.',
  },
];

// Short forms and keys: one table, in aliases.js.
export const SHORT = [...shortList(), ['101T110A80', 'glued keypad string'], ['? ', 'HELP']];

export const KEYS = [['F1 or ?', 'help (this panel)'], ['command ?  or  command HELP', 'help for that command'],
  ['Up / Down', 'move the highlight in the suggestion list when it is open; otherwise command history (last 100 lines)'],
  ['Tab / Shift+Tab', 'move the highlight down / up the suggestion list; on an empty line types TAB (then a page number, Enter)'],
  ['Enter on a highlighted suggestion', 'put it on the line without running it; Enter again runs the line'],
  ['Escape', 'clear the line, then close help'],
  ['Shift+Backspace', 'clear the command line (same as Escape / CLEAR)'],
  ['Click / Ctrl+click / Shift+click', 'select one, toggle one, select the range'], ['ONE / ADD / THRU', 'the same three, for a touch screen'],
  ['Ctrl+Alt+F', 'FULL SCREEN playback on / off (Escape leaves)'],
  ['Ctrl+Alt+= / Ctrl+Alt+-', 'SIZE larger / smaller: SMALL, NORMAL, LARGE (CONTROL ROOM) (panel only, this browser)'],
  ['Ctrl+Alt+0', 'SIZE back to DEFAULT (NORMAL in the desktop app, SMALL in a browser)'],
  ['Enter', 'run the line (an invalid line does not send)'], ['Enter on an empty line', 'recall the last line'], ['Any letter or number', 'typing from anywhere goes to the command line'],
  ...KEY_MAP];

const norm = s => String(s ?? '').trim().toUpperCase();

// The topic HELP <word> means, or null.
export function findTopic(word) {
  const w = norm(word);
  if (!w) return null;
  return TOPICS.find(t => t.id.toUpperCase() === w) || TOPICS.find(t => t.words.includes(w))
    || TOPICS.find(t => t.title.toUpperCase().split(/[^A-Z]+/).includes(w)) || null;
}

// Plain text for the terminal and the bar.
export function topicText(t) {
  const lines = [t.title.toUpperCase(), ...t.syntax.map(s => `  ${s}`), 'Examples:', ...t.examples.map(([l, d]) => `  ${l.padEnd(34)} ${d}`)];
  if (t.notes) lines.push(t.notes);
  return lines.join('\n');
}
export function helpIndex() {
  return ['HELP <topic>: ' + TOPICS.map(t => t.id.toUpperCase()).join(' '), 'Keys: ' + KEYS.map(([k, d]) => `${k} = ${d}`).join('; ')].join('\n');
}
// HELP with no word gives the index; HELP <word> the topic, or null when nothing matches.
export function helpFor(word) {
  if (!norm(word)) return helpIndex();
  const t = findTopic(word);
  return t ? topicText(t) : null;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const csvCell = s => {
  const t = String(s ?? '');
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

// Flat spreadsheet rows: one per syntax line (+ short forms + keys). Used by F1, /help and /help.csv.
export function commandCatalog() {
  const rows = [];
  for (const t of TOPICS) {
    const example = t.examples?.[0] ? t.examples[0][0] : '';
    const meaning = t.examples?.[0] ? t.examples[0][1] : (t.notes || '');
    for (const syntax of t.syntax) {
      rows.push({ kind: 'command', topic: t.title, id: t.id, command: syntax, example, meaning });
    }
  }
  for (const [short, word] of SHORT) rows.push({ kind: 'short', topic: 'Short forms', id: 'short', command: short, example: word, meaning: `short for ${word}` });
  for (const [key, meaning] of KEYS) rows.push({ kind: 'key', topic: 'Keys', id: 'keys', command: key, example: '', meaning });
  return rows;
}

export function commandCatalogCsv() {
  const header = ['kind', 'topic', 'command', 'example', 'meaning'];
  const lines = [header.join(',')];
  for (const r of commandCatalog()) {
    lines.push([r.kind, r.topic, r.command, r.example, r.meaning].map(csvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

// The printable cheat sheet: spreadsheet index first, then topic detail, prints in black on white.
export function cheatSheetHtml({ title = 'QLX command line' } = {}) {
  const catalog = commandCatalog().filter(r => r.kind === 'command');
  const catalogTable = `<table class="sheet"><thead><tr><th>Command</th><th>Topic</th><th>Example</th><th>Meaning</th></tr></thead><tbody>${
    catalog.map(r => `<tr><td><code>${esc(r.command)}</code></td><td>${esc(r.topic)}</td><td><code>${esc(r.example)}</code></td><td>${esc(r.meaning)}</td></tr>`).join('')
  }</tbody></table>`;
  const topic = t => `<section><h2>${esc(t.title)}</h2><pre>${t.syntax.map(esc).join('\n')}</pre><table>${t.examples.map(([l, d]) => `<tr><td><code>${esc(l)}</code></td><td>${esc(d)}</td></tr>`).join('')}</table>${t.notes ? `<p>${esc(t.notes)}</p>` : ''}</section>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
body{font:12px/1.35 system-ui,sans-serif;margin:16px;color:#000;background:#fff}h1{font-size:18px;margin:0 0 8px}p.lead{margin:0 0 10px;color:#333}
.sheet{width:100%;border-collapse:collapse;margin:0 0 16px;font-size:11px}.sheet th,.sheet td{border:1px solid #bbb;padding:3px 6px;text-align:left;vertical-align:top}.sheet th{background:#eee}
main{columns:2;column-gap:24px}section{break-inside:avoid;margin:0 0 12px}h2{font-size:13px;margin:0 0 4px;border-bottom:1px solid #000}
pre{margin:0 0 4px;font:11px/1.3 ui-monospace,monospace}table{border-collapse:collapse}td{padding:1px 8px 1px 0;vertical-align:top}code{font:11px ui-monospace,monospace;white-space:nowrap}
p{margin:2px 0;color:#333}@media print{body{margin:0}.sheet{font-size:10px}}</style></head><body><h1>${esc(title)}</h1>
<p class="lead">All commands (spreadsheet). Detail by topic below. CSV: <a href="/help.csv">/help.csv</a></p>
${catalogTable}
<main>
${TOPICS.map(topic).join('\n')}
<section><h2>Short forms</h2><table>${SHORT.map(([a, b]) => `<tr><td><code>${esc(a)}</code></td><td>${esc(b)}</td></tr>`).join('')}</table></section>
<section><h2>Keys</h2><table>${KEYS.map(([a, b]) => `<tr><td><b>${esc(a)}</b></td><td>${esc(b)}</td></tr>`).join('')}</table></section>
</main></body></html>`;
}

// `node src/look/cli/help.js` writes the cheat sheet; `node src/look/cli/help.js take` prints one topic.
if (typeof process !== 'undefined' && process.argv?.[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const w = process.argv[2];
  process.stdout.write(w ? `${helpFor(w) ?? `NO HELP FOR ${norm(w)}`}\n` : cheatSheetHtml());
}
