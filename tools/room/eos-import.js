#!/usr/bin/env node
// Eos ASCII show export (File > Export > ASCII) into room-builder material: magic sheets as reference drawings and
// a starting room spec from the Augment3d positions.
//
//   node tools/room/eos-import.js <show.asc> --list
//   node tools/room/eos-import.js <show.asc> --svg=<dir> [--sheet=N]
//   node tools/room/eos-import.js <show.asc> --room=<out.room.json> [--sheet=N] [--name=..] [--space=id] [--units=ft|m]
//
//   --list      each magic sheet: number, label, item count, what its buttons target, channel symbols
//   --svg       one SVG per sheet (or just --sheet) and an index.html to look through them
//   --room      room spec: vertical pipes and runs from Augment3d positions, marks from focus. --sheet picks the
//               magic sheet that goes with it as the editor underlay, fitted to the rig (default: the sheet with
//               the most channel symbols; --sheet=none for no underlay). Channels only the sheet shows are placed
//               from it, height guessed.
//
// Show files hold site data: write the output outside the QLX repo.
// Exit: 0 written, 1 nothing usable in the file, 2 usage.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readEos, sheetSvg, sheetList, roomFromEos } from './eos.js';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// UTF-8 when it decodes cleanly, else Windows-1252-ish (latin1).
export function readShowText(buf) {
  const t = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  return t.includes('�') ? Buffer.from(buf).toString('latin1') : t;
}

const describe = s => {
  const t = Object.entries(s.targets).map(([k, n]) => `${k} ${n}`).join(', ');
  return `${String(s.number).padEnd(7)} ${(s.label || '-').padEnd(24)} ${String(s.items).padStart(4)} items  ${String(s.symbols).padStart(3)} ch symbols  ${t}`;
};

// Sheets that look like copies of another (same label once a trailing "v2" / "copy" / number is taken off).
export function likelyCopies(list) {
  const key = l => String(l || '').toLowerCase().replace(/\b(v\d+|copy|old|bak|backup)\b/g, '').replace(/[\s._-]*\d*$/, '').trim();
  const seen = new Map(), out = {};
  for (const s of list) {
    const k = key(s.label); if (!k) continue;
    if (seen.has(k)) out[s.number] = seen.get(k); else seen.set(k, s.number);
  }
  return out;
}

export function indexHtml(title, list, files) {
  const copies = likelyCopies(list);
  const rows = list.map(s => `<figure><a href="${esc(files[s.number])}"><img src="${esc(files[s.number])}" loading="lazy" alt=""></a>`
    + `<figcaption><b>MS ${esc(s.number)}</b> ${esc(s.label || '')}${copies[s.number] ? ` <i>like MS ${esc(copies[s.number])}</i>` : ''}<br>`
    + `${s.items} items, ${s.symbols} ch symbols${Object.keys(s.targets).length ? `, ${esc(Object.entries(s.targets).map(([k, n]) => `${k} ${n}`).join(', '))}` : ''}</figcaption></figure>`).join('\n');
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)} magic sheets</title>
<style>body{background:#111317;color:#d6dae1;font:12px system-ui,sans-serif;margin:12px}h1{font-size:14px;letter-spacing:.06em}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px}figure{margin:0;background:#1a1d23;border:1px solid #2c313a;padding:6px}
img{width:100%;aspect-ratio:4/3;object-fit:contain;background:#0b0e12}figcaption{margin-top:4px;color:#8a919c}b{color:#d6dae1}i{color:#f0a030;font-style:normal}</style>
<h1>${esc(title)}: ${list.length} MAGIC SHEETS</h1><main>
${rows}
</main>`;
}

function main(argv) {
  const a = Object.fromEntries(argv.filter(s => s.startsWith('--')).map(s => { const m = s.match(/^--([^=]+)(?:=(.*))?$/); return [m[1], m[2] ?? true]; }));
  const file = argv.find(s => !s.startsWith('--'));
  if (!file || !(a.list || (a.svg && a.svg !== true) || (a.room && a.room !== true))) {
    console.error('usage: node tools/room/eos-import.js <show.asc> --list | --svg=<dir> [--sheet=N] | --room=<out.room.json> [--sheet=N|none] [--name=..] [--space=id] [--units=ft|m]');
    process.exit(2);
  }
  const eos = readEos(readShowText(fs.readFileSync(file)));
  const list = sheetList(eos);
  const sheetArg = a.sheet && a.sheet !== true ? String(a.sheet) : null;
  if (sheetArg && sheetArg !== 'none' && !eos.sheets.some(s => String(s.number) === sheetArg)) { console.error(`magic sheet ${sheetArg}: not in ${path.basename(file)}`); process.exit(1); }
  let wrote = false;
  if (a.list) {
    const copies = likelyCopies(list);
    console.log(`${eos.title || path.basename(file)}: ${Object.keys(eos.channels).length} channels, ${Object.values(eos.channels).filter(c => c.pos).length} with Augment3d positions, ${list.length} magic sheets`);
    for (const s of list) console.log(describe(s) + (copies[s.number] ? `  (like MS ${copies[s.number]})` : ''));
    wrote = true;
  }
  if (a.svg && a.svg !== true) {
    const out = path.resolve(a.svg), files = {};
    fs.mkdirSync(out, { recursive: true });
    for (const s of eos.sheets) {
      if (sheetArg && sheetArg !== 'none' && String(s.number) !== sheetArg) continue;
      const name = `ms-${String(s.number).replace(/[^0-9a-z.]+/gi, '_')}.svg`;
      fs.writeFileSync(path.join(out, name), sheetSvg(s, eos.names));
      files[s.number] = name;
    }
    const shown = list.filter(s => files[s.number]);
    fs.writeFileSync(path.join(out, 'index.html'), indexHtml(eos.title || path.basename(file), shown, files));
    console.log(`${out}\n  ${shown.length} sheets + index.html`);
    wrote = wrote || shown.length > 0;
  }
  if (a.room && a.room !== true) {
    if (!Object.values(eos.channels).some(c => c.pos)) { console.error('no Augment3d positions in this show: nothing to place'); process.exit(1); }
    const best = [...list].sort((x, y) => y.symbols - x.symbols)[0];
    const sheet = sheetArg === 'none' ? null : sheetArg ?? (best?.symbols ? best.number : null);
    const r = roomFromEos(eos, { units: a.units === 'm' ? 'm' : 'ft', name: a.name && a.name !== true ? a.name : null, spaceId: a.space && a.space !== true ? a.space : 'space-1', sheet });
    const out = path.resolve(a.room);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(r.spec, null, 1));
    const sp = r.spec.spaces[0];
    console.log(`${out}\n  ${sp.id} ${sp.width} x ${sp.depth} x ${sp.height} ${r.spec.units}, ${sp.positions.length} positions, ${sp.areas.length} marks, ${r.spec.fixtures.length} fixtures${sp.underlay ? `, underlay MS ${sp.underlay.sheet}` : ''}`);
    for (const n of r.notes) console.log(`  NOTE ${n}`);
    wrote = true;
  }
  process.exit(wrote ? 0 : 1);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
