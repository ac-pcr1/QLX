// QLX Eos import: read an Eos CSV export (File > Export > CSV on the console) into its sections.
// Pure JavaScript, no Node imports. The file is a run of sections:
//   START_<NAME>
//   <header row>
//   <data rows>
//   END_<NAME>
// with sections LEVELS, TARGETS, CHANNELS, FIXTURES and SHOWCONTROL. A console can export some of them only
// ("Cues and patch only" leaves out LEVELS), so every section is optional.

// Split CSV text into rows of fields (RFC 4180: quotes, doubled quotes, commas and newlines inside quotes).
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// { LEVELS: [{ HEADER: value, ... }], TARGETS: [...], ... }
export function readSections(text) {
  const out = {};
  let cur = null, hdr = null;
  for (const r of parseCsv(text.replace(/^﻿/, ''))) {
    const k = (r[0] ?? '').trim();
    if (r.length === 1 && k === '') continue;
    if (k.startsWith('START_')) { cur = k.slice(6); hdr = null; out[cur] ??= []; continue; }
    if (k.startsWith('END_')) { cur = null; continue; }
    if (!cur) continue;
    if (!hdr) { hdr = r.map(h => h.trim()); continue; }
    const o = {};
    hdr.forEach((h, i) => { o[h] = (r[i] ?? '').trim(); });
    out[cur].push(o);
  }
  return out;
}
