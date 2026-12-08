// The command line's short forms, in one table (AC, Dec 6: every command gets a short form, every target type takes
// a glued number). The parser, the live check in the browser, HELP and the cheat sheet all read this.
//
// word:  what the short form means (a command word, or several words for AF).
// glue:  true where it may be glued to a number and other keypad letters with no space (G5, CP200, LK12, 101T110A80).
// eos:   the Eos keyboard uses the same key.
//
// gluedOnly: only inside a glued string. C alone is COPY (as on Eos); glued to a number it is a channel (C101A7).
// Where a key would collide it is left out: F is FULL, so FIX has none; L is LABEL, so LOOK is LK or Q (the Eos cue
// habit). = is read as + (unshifted on the keyboard).
export const SHORT_FORMS = [
  // selection and levels
  { short: '@', word: 'AT', eos: true }, { short: 'A', word: 'AT', glue: true, eos: true },
  { short: 'T', word: 'THRU', glue: true, eos: true }, { short: 'TT', word: ['THRU', 'THRU'], glue: true, eos: true },
  { short: 'F', word: 'FULL', glue: true, eos: true }, { short: 'FL', word: 'FULL', glue: true },
  { short: 'O', word: 'OUT', glue: true, eos: true },
  { short: 'AF', word: ['AT', 'FULL'], glue: true }, { short: 'AFL', word: ['AT', 'FULL'], glue: true }, { short: 'AO', word: ['AT', 'OUT'], glue: true },
  { short: 'EXCEPT', word: '-' }, { short: '=', word: '+' },
  // targets (each takes a glued number)
  { short: 'CH', word: 'CH', glue: true }, { short: 'C', word: 'CH', glue: true, gluedOnly: true }, { short: 'CHAN', word: 'CH', glue: true }, { short: 'CHANNEL', word: 'CH' },
  { short: 'G', word: 'GROUP', glue: true, eos: true }, { short: 'GR', word: 'GROUP', glue: true },
  { short: 'FIXTURE', word: 'FIX' },
  { short: 'LK', word: 'LOOK', glue: true }, { short: 'Q', word: 'LOOK', glue: true },
  { short: 'OV', word: 'OVERLAY', glue: true },
  { short: 'FX', word: 'FX', glue: true },
  { short: 'CP', word: 'CP', glue: true }, { short: 'IP', word: 'IP', glue: true }, { short: 'PR', word: 'PR', glue: true },
  { short: 'PRESET', word: 'PALETTE' },
  // commands
  { short: 'R', word: 'RECORD', eos: true }, { short: 'REC', word: 'RECORD' },
  { short: 'U', word: 'UPDATE', eos: true }, { short: 'UPD', word: 'UPDATE' },
  { short: 'DEL', word: 'DELETE' },
  { short: 'C', word: 'COPY', eos: true }, { short: 'CPY', word: 'COPY' },
  { short: 'MV', word: 'MOVE' },
  { short: 'L', word: 'LABEL', eos: true },
  { short: 'CLR', word: 'CLEAR' },
  { short: 'Z', word: 'UNDO' }, { short: 'Y', word: 'REDO' },
  { short: 'GO', word: 'TAKE' }, { short: 'TK', word: 'TAKE' },
  { short: 'BK', word: 'BACK' },
  { short: 'REL', word: 'RELEASE' },
  { short: 'BO', word: 'BLACKOUT' },
  { short: 'PANIC', word: 'SAFE' },
  { short: 'REP', word: 'REPLACE' },
  // parameters
  { short: 'INT', word: 'INTENSITY' }, { short: 'COLOR', word: 'COLOUR' },
];

// Keys in the web UI (the command line and the pages). Eos where it fits.
export const KEY_MAP = [
  ['Ctrl+Z', 'UNDO the last show edit (Eos: Undo)'], ['Ctrl+Y or Ctrl+Shift+Z', 'REDO'],
  ['Delete', 'DELETE the palette, group or look open on the page (asks first)'],
  ['Ctrl+S', 'SAVE'], ['Ctrl+Shift+S', 'SAVE AS'],
];

const one = w => (Array.isArray(w) ? null : w);
// Short form -> word, for the parser (words only: AF and the like are keypad strings).
export const ALIAS = Object.fromEntries(SHORT_FORMS.filter(s => one(s.word) && s.short !== s.word && !s.gluedOnly).map(s => [s.short, s.word]));
// Letters a glued keypad string may hold, and what each becomes (true: kept as typed, the aliases read it).
export const KEYPAD = Object.fromEntries(SHORT_FORMS.filter(s => s.glue && s.short !== '@').map(s => [s.short,
  Array.isArray(s.word) ? s.word : ['A', 'T'].includes(s.short) ? true : s.word]));
// For HELP and the cheat sheet: [short forms, word], grouped by word, in table order.
export function shortList() {
  const by = new Map();
  for (const s of SHORT_FORMS) {
    if (s.short === s.word) continue;
    const w = Array.isArray(s.word) ? s.word.join(' ') : s.word;
    by.set(w, [...(by.get(w) || []), s.gluedOnly ? `${s.short}n (glued)` : s.short]);
  }
  return [...by].map(([w, shorts]) => [shorts.join(', '), w]);
}
