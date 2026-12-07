// Eos macros from a USITT ASCII export, and the looks they stand for. A show run from macros that recall palettes
// on a group ("Group 1 Color_Palette 1 Sneak Intensity_Palette 2 Time 3") becomes a named look per macro; the
// named-look builder in convert.js lays the palettes on in order. No Node imports.
//
//   eosMacros(text)          -> [{ id, label, text }]   text: the macro's command line, one string
//   macroLooks(macros, opts) -> [{ name, palettes: ["CP 1", "IP 2"], group?, fade?, from: "macro 5" }]
//     opts.groups: keep the macro's group (true, as the console does) or the whole palette (false)

export function eosMacros(text) {
  const out = [];
  let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    const head = /^\$(\w+)\s*(.*)$/.exec(line);
    if (head) {
      cur = null;
      if (head[1] === 'MacroDef') { cur = { id: head[2].trim(), label: '', text: '' }; out.push(cur); }
      continue;
    }
    if (!cur) continue;
    const t = /^\s+Text\s+(.*)$/.exec(line);
    if (t) { cur.label = t[1].trim(); continue; }
    const c = /^\s+\$\$MacroContents\s+(.*)$/.exec(line);
    if (c) cur.text = `${cur.text} ${c[1].trim()}`.trim();
  }
  return out;
}

const PAL = { Color_Palette: 'CP', Intensity_Palette: 'IP', Focus_Palette: 'FP', Beam_Palette: 'BP', Preset: 'PR' };
// Commands that make a macro more than a palette recall: it is left to the person.
const NOT_A_LOOK = /\b(Go_To_Cue|Cue|Sub|Macro|Record|Update|Delete|Copy_To|Save_Show|Effect|Park|Release|Shutdown)\b|@|\bFull\b|\bOut\b/;

export function macroLooks(macros, { groups = true } = {}) {
  const looks = [];
  for (const M of macros) {
    if (!M.text || NOT_A_LOOK.test(M.text)) continue;
    const tok = M.text.replace(/<Enter>/g, ' ').split(/\s+/).filter(Boolean);
    const palettes = [];
    let group = null, fade = null;
    for (let i = 0; i < tok.length; i++) {
      const n = tok[i + 1];
      if (PAL[tok[i]] && /^\d+(\.\d+)?$/.test(n || '')) { palettes.push(`${PAL[tok[i]]} ${n}`); i++; }
      else if (tok[i] === 'Group' && /^\d+(\.\d+)?$/.test(n || '')) { group ??= n; i++; }
      else if (tok[i] === 'Time' && /^\d+(\.\d+)?$/.test(n || '')) { fade = Number(n); i++; }
    }
    if (!palettes.length) continue;
    looks.push({ name: M.label || `Macro ${M.id}`, palettes, ...(groups && group != null ? { group } : {}), ...(fade != null ? { fade } : {}), from: `macro ${M.id}` });
  }
  return looks;
}
