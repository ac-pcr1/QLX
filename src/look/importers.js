// QLX IMPORT: every format becomes a QLX show (or the sections of one it carries), then one review (what is new,
// changed, removed, and what the show checker says) before anything is applied. Node only (Buffer, zlib).
//
//   qlx      a QLX show file (.qlx.json): the whole show
//   station  a station profile (station.json): the whole show, through the station importer
//   eos      an Eos / USITT ASCII export (.asc): patch, fixture types, groups (Eos numbers), palettes, and the cue lists
//            picked as looks, into one space
//   ma2      a grandMA2 XML export (.xml / .gma when XML): patch/layer, fixture types, groups, presets, sequences
//   ma3      a grandMA3 XML export (.xml): patch, fixture types, groups, presets, sequences
//   csv      a patch list: channel, label, universe, address, type, mode, groups, x, y
//   gdtf     a GDTF fixture type (.gdtf): one profile, every DMX mode
//   mvr      an MVR scene (.mvr): fixtures, addresses and plan positions, and the GDTF types inside it
//   ofl      an Open Fixture Library fixture (.json): one profile, every mode
//
// Fixture attributes QLX doesn't drive (pan, tilt, zoom, gobos, fans, modes) import as control channels held at their
// default value, so the footprint and the patch stay right. Proprietary grandMA binary showfiles (.show.gz, .show, .ma)
// are refused — export XML (or MVR for fixtures/positions) instead.
import { parseShow, buildSpace } from '../eos-ascii.js';
import { showFromStation } from './import-station.js';
import { loadShow } from './show.js';
import { LIBRARY_SECTIONS } from './library-numbers.js';
import { unzip, zipEntry, parseXml, kid, kids, find, findAll } from './zipxml.js';
import { detectMa, parseMaXml, maToShow } from './ma-xml.js';

export const SECTIONS = ['spaces', 'profiles', 'fixtures', 'groups', 'presets', 'looks', 'overlays', 'fx', 'triggers', 'kiosks', 'decks'];
export const FORMATS = { qlx: 'QLX show', station: 'Station file', eos: 'Eos ASCII', ma2: 'grandMA2 XML', ma3: 'grandMA3 XML', csv: 'CSV patch', gdtf: 'GDTF fixture type', mvr: 'MVR scene', ofl: 'Open Fixture Library' };
const slug = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'x';
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

// ---------------------------------------------------------------- which format
export function detect(name, buf) {
  const ext = String(name).toLowerCase().replace(/^.*\./, '');
  if (ext === 'gdtf') return 'gdtf';
  if (ext === 'mvr') return 'mvr';
  if (ext === 'csv' || ext === 'tsv') return 'csv';
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const files = unzip(buf);
    if (zipEntry(files, 'GeneralSceneDescription.xml')) return 'mvr';
    if (zipEntry(files, 'description.xml')) return 'gdtf';
    if ([...files.keys()].some(n => /\.(esf|dat)$/i.test(n) || n === 'showdat.dat')) throw new Error('an Eos native show file: export ASCII on the console (File > Export > ASCII) and import that');
    return null;
  }
  const head = buf.subarray(0, 4096).toString('latin1');
  if (/^\s*\{/.test(head)) {
    let j; try { j = JSON.parse(buf.toString('utf8')); } catch { throw new Error('not valid JSON'); }
    if (j.qlx != null) return 'qlx';
    if (Array.isArray(j.spaces)) return 'station';
    if (j.availableChannels && Array.isArray(j.modes)) return 'ofl';
    return null;
  }
  if (/^\s*Ident\s/m.test(head) || /\$Patch|\$ParamType|^Cue\s/m.test(head) || ext === 'asc') return 'eos';
  const ma = detectMa(name, buf);
  if (ma) return ma;
  if (/[,;\t]/.test(head.split(/\r?\n/)[0] || '')) return 'csv';
  return null;
}

// ---------------------------------------------------------------- read one file
// Returns { format, show (a QLX doc, possibly partial), report: [lines], options: { what the review can offer } }.
export function readImport({ name, buf, options = {}, current }) {
  const format = options.format || detect(name, buf);
  if (!format) throw new Error(`can't tell what ${name} is: QLX show, station file, Eos ASCII, grandMA2/3 XML, CSV, GDTF, MVR or Open Fixture Library`);
  const reader = { qlx: readQlx, station: readStation, eos: readEos, ma2: readMa, ma3: readMa, csv: readCsv, gdtf: readGdtf, mvr: readMvr, ofl: readOfl }[format];
  if (!reader) throw new Error(`unknown format ${format}`);
  const out = reader(buf, options, current, name, format);
  return { format, label: FORMATS[format], ...out };
}

function readQlx(buf) {
  const show = JSON.parse(buf.toString('utf8'));
  return { show, report: [`QLX show "${show.name || ''}"`], whole: true };
}

function readStation(buf) {
  const config = JSON.parse(buf.toString('utf8'));
  const { show, report } = showFromStation(config);
  return { show, report, whole: true };
}

// The target space: the one asked for, else the first space of the current show, else "main".
const targetSpace = (options, current) => {
  const ids = Object.keys(current?.spaces || {}).filter(id => !id.startsWith('_'));
  return options.space && /^[a-z0-9][a-z0-9_-]*$/i.test(options.space) ? options.space : ids[0] || 'main';
};

function readEos(buf, options, current) {
  const eos = parseShow(buf.toString('latin1'));
  const sid = targetSpace(options, current);
  const lists = Object.values(eos.lists).map(l => ({ id: String(l.id), label: l.label || '', cues: l.cues.length, labelled: l.cues.filter(c => c.label).length }));
  const pick = new Set((options.lists || []).map(String));
  // Looks: every labelled cue of the lists picked, named after its label (unique within the space).
  const map = { looks: {}, universes: {}, _with: 'QLX IMPORT' };
  const taken = new Set();
  for (const l of Object.values(eos.lists)) {
    if (!pick.has(String(l.id))) continue;
    for (const c of l.cues) {
      if (!c.label) continue;
      let id = slug(c.label);
      if (taken.has(id)) id = `${id}_${slug(`${l.id}_${c.num}`)}`;
      taken.add(id);
      map.looks[id] = { cue: `${l.id}/${c.num}`, label: c.label };
    }
  }
  const prev = { id: sid, name: current?.spaces?.[sid]?.name || options.spaceName || sid };
  const { space, report: r } = buildSpace(eos, map, prev);
  space.id = sid;
  const { show, report } = showFromStation({ station: { name: eos.title || 'Eos import' }, spaces: [space], triggers: {} });
  show.name = current?.name || show.name;
  const lines = [
    `Eos show "${eos.title || ''}" (${eos.software || 'Eos'}): ${Object.keys(eos.patch).length} channels, ${lists.length} cue lists, ${Object.keys(eos.effects).length} effects`,
    `Into space ${sid.toUpperCase()}: ${r.fixtures?.fixtures ?? 0} fixtures of ${r.fixtures?.types ?? 0} types, ${r.groups.length} groups, ${Object.keys(map.looks).length} looks from ${pick.size} cue list${pick.size === 1 ? '' : 's'}`,
    ...(Object.keys(eos.effects).length ? [`Effects are not imported as FX yet (${Object.keys(eos.effects).length}); build them in EDIT > LIBRARY`] : []),
    ...r.skipped, ...r.notes, ...(r.warnings || []), ...report,
  ];
  return { show, report: lines, spaces: [sid], title: eos.title || '', options: { space: sid, lists, picked: [...pick] } };
}

function readMa(buf, options, current, _name, format) {
  const model = parseMaXml(buf, format);
  const out = maToShow(model, { ...options, space: targetSpace(options, current) }, current);
  if (current?.name) out.show.name = current.name;
  return out;
}

// ---------------------------------------------------------------- CSV patch
export function parseCsv(text) {
  const first = text.split(/\r?\n/, 1)[0] || '';
  const delim = (first.match(/\t/g) || []).length > (first.match(/,/g) || []).length ? '\t' : (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); if (row.some(x => x.trim())) rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  return rows.map(r => r.map(x => x.trim()));
}
const COLS = { id: ['channel', 'chan', 'ch', 'id', 'fixture', 'fixture id', 'unit'], label: ['label', 'name', 'text', 'purpose', 'description'],
  universe: ['universe', 'univ', 'u'], address: ['address', 'addr', 'dmx', 'start', 'start address', 'dmx address'],
  type: ['type', 'profile', 'fixture type', 'personality', 'model', 'instrument type'], mode: ['mode', 'dmx mode'],
  groups: ['group', 'groups'], x: ['x', 'pos x', 'position x'], y: ['y', 'pos y', 'position y'] };

function readCsv(buf, options, current) {
  const rows = parseCsv(buf.toString('utf8').replace(/^﻿/, ''));
  if (rows.length < 2) throw new Error('the CSV needs a header row and at least one fixture');
  const head = rows[0].map(h => h.toLowerCase());
  const col = Object.fromEntries(Object.entries(COLS).map(([k, names]) => [k, head.findIndex(h => names.includes(h))]));
  if (col.address < 0) throw new Error(`no address column (one of: ${COLS.address.join(', ')})`);
  const sid = targetSpace(options, current);
  const profiles = { ...(current?.profiles || {}) };
  const findProfile = t => {
    if (!t) return null;
    const lo = String(t).toLowerCase();
    return Object.keys(profiles).find(id => id.toLowerCase() === lo || String(profiles[id].name || '').toLowerCase() === lo || id.toLowerCase().endsWith(`.${lo}`)) || null;
  };
  const dflt = options.profile && profiles[options.profile] ? options.profile : profiles.dimmer ? 'dimmer' : null;
  const show = { spaces: {}, fixtures: {}, groups: {}, profiles: {} };
  if (!profiles.dimmer) show.profiles.dimmer = { name: 'Dimmer', modes: { std: { footprint: 1, slots: [{ param: 'intensity', ch: 1 }] } } };
  const space = { ...(current?.spaces?.[sid] || { name: options.spaceName || sid }), universes: { ...(current?.spaces?.[sid]?.universes || {}) } };
  const report = [], unknownTypes = new Map(), pos = [];
  rows.slice(1).forEach((r, k) => {
    const get = c => (col[c] >= 0 ? r[col[c]] ?? '' : '');
    let u = Number(get('universe')), a = get('address');
    if (/^\d+[./:]\d+$/.test(a)) [u, a] = a.split(/[./:]/).map(Number); else a = Number(a);
    if (!u && a > 512) { u = Math.floor((a - 1) / 512) + 1; a = ((a - 1) % 512) + 1; }
    if (!u) u = 1;
    if (!Number.isInteger(a) || a < 1 || a > 512) { report.push(`Row ${k + 2}: address "${get('address')}" is not 1..512; left out`); return; }
    const t = get('type');
    let pid = findProfile(t);
    if (!pid) { if (t) unknownTypes.set(t, (unknownTypes.get(t) || 0) + 1); pid = dflt || 'dimmer'; }
    const modes = Object.keys((profiles[pid] || show.profiles[pid])?.modes || { std: 1 });
    const want = slug(get('mode'));
    const mode = modes.find(m => m === want) || modes[0];
    const id = String(get('id') || slug(get('label')) || `f${k + 1}`).trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)) { report.push(`Row ${k + 2}: id "${id}" can't be used (letters, digits, . _ -); left out`); return; }
    if (show.fixtures[id]) { report.push(`Row ${k + 2}: id ${id} appears twice; the first is kept`); return; }
    if (!space.universes[u]) space.universes[u] = { priority: 150 };
    const F = { label: get('label') || id, profile: pid, mode, space: sid, universe: u, address: a };
    const x = parseFloat(get('x')), y = parseFloat(get('y'));
    if (Number.isFinite(x) && Number.isFinite(y)) pos.push([id, x, y]);
    show.fixtures[id] = F;
    for (const g of get('groups').split(/[;|,]/).map(s => s.trim()).filter(Boolean)) {
      const gid = `${sid}.${slug(g)}`;
      (show.groups[gid] ||= { ...(current?.groups?.[gid] || { name: g }), members: [] }).members.push(id);
    }
  });
  // Plan positions: as given if they look like percent, else scaled into the plan.
  if (pos.length) placeOnPlan(pos, show.fixtures);
  for (const [t, n] of unknownTypes) report.push(`Type "${t}" (${n} fixture${n > 1 ? 's' : ''}) is not in the show's fixture types: patched as ${(dflt || 'dimmer').toUpperCase()}. Import its GDTF or OFL file first, then the CSV again.`);
  show.spaces[sid] = space;
  report.unshift(`CSV patch: ${Object.keys(show.fixtures).length} fixtures into space ${sid.toUpperCase()}, ${Object.keys(show.groups).length} groups`);
  return { show, report, spaces: [sid], options: { space: sid, profiles: Object.keys(profiles) } };
}

// Positions in any unit (mm, feet, percent) into 4..96 % of the plan, keeping the aspect.
function placeOnPlan(pos, fixtures) {
  const xs = pos.map(p => p[1]), ys = pos.map(p => p[2]);
  const inPct = xs.every(v => v >= 0 && v <= 100) && ys.every(v => v >= 0 && v <= 100);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const span = Math.max(x1 - x0, y1 - y0) || 1;
  for (const [id, x, y] of pos) {
    fixtures[id].map = inPct ? { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 }
      : { x: Math.round((4 + 92 * (x - x0) / span) * 10) / 10, y: Math.round((4 + 92 * (y1 - y) / span) * 10) / 10 };
  }
}

// ---------------------------------------------------------------- fixture types: GDTF, OFL
const GDTF_PARAM = {
  dimmer: 'intensity', coloradd_r: 'red', colorrgb_red: 'red', coloradd_g: 'green', colorrgb_green: 'green', coloradd_b: 'blue', colorrgb_blue: 'blue',
  coloradd_w: 'white', coloradd_ww: 'white', coloradd_cw: 'white', coloradd_a: 'amber', coloradd_ry: 'amber', coloradd_gy: 'lime', coloradd_l: 'lime',
  ctc: 'cct', cto: 'cct', colortemperature: 'cct', tint: 'tint', hsb_hue: 'hue', hsb_saturation: 'sat', shutter1strobe: 'strobe', strobefrequency: 'strobe',
};
const gdtfParam = attr => GDTF_PARAM[String(attr || '').toLowerCase()] || null;
const dmxDefault = d => { const [v, b] = String(d ?? '0/1').split('/').map(Number); const x = b === 2 ? v >> 8 : b === 3 ? v >> 16 : b === 4 ? v >> 24 : v; return Number.isFinite(x) ? Math.max(0, Math.min(255, x)) : 0; };

export function gdtfProfile(xmlText) {
  const ft = find(parseXml(xmlText), 'FixtureType');
  if (!ft) throw new Error('no FixtureType in description.xml');
  const manuf = ft.attrs.Manufacturer || 'Unknown', name = ft.attrs.LongName || ft.attrs.Name || ft.attrs.ShortName || 'Fixture';
  const id = `gdtf.${slug(manuf)}.${slug(ft.attrs.ShortName || ft.attrs.Name || name)}`;
  const modes = {}, notes = [];
  findAll(find(ft, 'DMXModes'), 'DMXMode').forEach((m, n) => {
    const slots = [];
    let footprint = 0;
    for (const ch of findAll(m, 'DMXChannel')) {
      if ((ch.attrs.DMXBreak || '1') !== '1') { notes.push(`${m.attrs.Name}: channels on a second DMX break left out`); continue; }
      const offs = String(ch.attrs.Offset || '').split(',').map(Number).filter(x => x > 0);
      if (!offs.length) continue; // a virtual channel: nothing on the wire
      footprint = Math.max(footprint, ...offs);
      const lc = find(ch, 'LogicalChannel'), cf = find(lc || ch, 'ChannelFunction');
      const attr = lc?.attrs.Attribute || cf?.attrs.Attribute || '';
      const p = gdtfParam(attr);
      const wide = offs.length >= 2 ? { bits: 16, fine: offs[1] } : {};
      if (p && !slots.some(s => s.param === p)) {
        const s = { param: p, ch: offs[0], ...wide };
        if (p === 'cct') {
          const a = Number(cf?.attrs.PhysicalFrom), b = Number(cf?.attrs.PhysicalTo);
          if (a > 500 && b > 500) { s.min = Math.min(a, b); s.max = Math.max(a, b); if (a > b) s.invert = true; } else { s.min = 2700; s.max = 6500; }
        }
        slots.push(s);
      } else {
        const def = dmxDefault(ch.attrs.Default ?? lc?.attrs.Default ?? cf?.attrs.Default);
        slots.push({ param: `x_${slug(attr || 'ch')}_${offs[0]}`, ch: offs[0], fixed: def });
        if (offs[1]) slots.push({ param: `x_${slug(attr || 'ch')}_${offs[1]}`, ch: offs[1], fixed: 0 });
      }
    }
    if (slots.length) modes[slug(m.attrs.Name || `mode${n + 1}`)] = { footprint, slots, label: m.attrs.Name || `Mode ${n + 1}` };
  });
  if (!Object.keys(modes).length) throw new Error(`${name}: no DMX modes with channels`);
  return { id, profile: { name: `${manuf} ${name}`.trim(), modes }, notes: [...new Set(notes)] };
}

function readGdtf(buf) {
  const read = zipEntry(unzip(buf), 'description.xml');
  if (!read) throw new Error('no description.xml in the GDTF file');
  const { id, profile, notes } = gdtfProfile(read().toString('utf8'));
  return { show: { profiles: { [id]: profile } }, report: [`GDTF ${profile.name}: ${Object.keys(profile.modes).length} mode(s): ${Object.values(profile.modes).map(m => `${m.label} (${m.footprint} ch)`).join(', ')}`, ...notes], spaces: [] };
}

const OFL_COLOR = { red: 'red', green: 'green', blue: 'blue', white: 'white', 'warm white': 'white', 'cold white': 'white', amber: 'amber', lime: 'lime' };
const kelvin = v => { const m = /([\d.]+)\s*k/i.exec(String(v ?? '')); return m ? Number(m[1]) : null; };
export function oflProfile(j, file = '') {
  const name = j.name || file.replace(/\.json$/i, '');
  const manuf = j.manufacturerKey || j.manufacturer || (/^(.*?)[/\\]/.exec(file)?.[1]) || 'ofl';
  const id = `ofl.${slug(manuf)}.${slug(j.shortName || name)}`;
  const chans = j.availableChannels || {};
  const fineOf = new Map();
  for (const [k, c] of Object.entries(chans)) for (const f of c.fineChannelAliases || []) fineOf.set(f, k);
  const modes = {};
  (j.modes || []).forEach((m, n) => {
    const slots = [], at = new Map();
    (m.channels || []).forEach((key, k) => {
      const ch = k + 1;
      if (key == null || typeof key !== 'string') { slots.push({ param: `x_ch_${ch}`, ch, fixed: 0 }); return; }
      if (fineOf.has(key)) { const s = at.get(fineOf.get(key)); if (s && !s.fine) { s.bits = 16; s.fine = ch; return; } slots.push({ param: `x_${slug(key)}_${ch}`, ch, fixed: 0 }); return; }
      const c = chans[key] || {};
      const cap = c.capability || c.capabilities?.[0] || {};
      let p = null;
      if (cap.type === 'Intensity') p = 'intensity';
      else if (cap.type === 'ColorIntensity') p = OFL_COLOR[String(cap.color || '').toLowerCase()] || null;
      else if (cap.type === 'ColorTemperature') p = 'cct';
      else if (cap.type === 'ShutterStrobe' && /strobe/i.test(cap.shutterEffect || '')) p = 'strobe';
      if (p && !slots.some(s => s.param === p)) {
        const s = { param: p, ch };
        if (p === 'cct') { const a = kelvin(cap.colorTemperatureStart), b = kelvin(cap.colorTemperatureEnd); s.min = a && b ? Math.min(a, b) : 2700; s.max = a && b ? Math.max(a, b) : 6500; if (a && b && a > b) s.invert = true; }
        slots.push(s); at.set(key, s);
      } else slots.push({ param: `x_${slug(key)}_${ch}`, ch, fixed: Math.max(0, Math.min(255, Number(c.defaultValue) || 0)) });
    });
    if (slots.length) modes[slug(m.shortName || m.name || `mode${n + 1}`)] = { footprint: (m.channels || []).length, slots, label: m.name || `Mode ${n + 1}` };
  });
  if (!Object.keys(modes).length) throw new Error(`${name}: no modes`);
  return { id, profile: { name: `${j.manufacturer || ''} ${name}`.trim(), modes } };
}

function readOfl(buf, options, current, file) {
  const { id, profile } = oflProfile(JSON.parse(buf.toString('utf8')), file);
  return { show: { profiles: { [id]: profile } }, report: [`Open Fixture Library ${profile.name}: ${Object.keys(profile.modes).length} mode(s): ${Object.values(profile.modes).map(m => `${m.label} (${m.footprint} ch)`).join(', ')}`], spaces: [] };
}

// ---------------------------------------------------------------- MVR scene
function readMvr(buf, options, current) {
  const files = unzip(buf);
  const read = zipEntry(files, 'GeneralSceneDescription.xml');
  if (!read) throw new Error('no GeneralSceneDescription.xml in the MVR file');
  const scene = parseXml(read().toString('utf8'));
  const sid = targetSpace(options, current);
  const show = { spaces: {}, profiles: {}, fixtures: {} };
  const report = [], byFile = new Map(), pos = [];
  const profileFor = file => {
    if (byFile.has(file)) return byFile.get(file);
    let r = null;
    const g = zipEntry(files, file) || zipEntry(files, `${file}.gdtf`);
    if (g) { try { const inner = zipEntry(unzip(g()), 'description.xml'); if (inner) { r = gdtfProfile(inner().toString('utf8')); show.profiles[r.id] = r.profile; } } catch (e) { report.push(`${file}: ${e.message}`); } }
    else report.push(`${file}: not inside the MVR; its fixtures are patched as dimmers`);
    byFile.set(file, r);
    return r;
  };
  const space = { ...(current?.spaces?.[sid] || { name: options.spaceName || sid }), universes: { ...(current?.spaces?.[sid]?.universes || {}) } };
  let n = 0;
  for (const f of findAll(scene, 'Fixture')) {
    n++;
    const spec = kid(f, 'GDTFSpec')?.text.trim() || '';
    const prof = spec ? profileFor(spec) : null;
    const modeName = kid(f, 'GDTFMode')?.text.trim() || '';
    const modes = prof ? Object.keys(prof.profile.modes) : ['std'];
    const mode = modes.find(m => m === slug(modeName)) || modes[0];
    const abs = Number(kids(kid(f, 'Addresses'), 'Address').find(a => (a.attrs.break || '0') === '0')?.text);
    const fid = (kid(f, 'FixtureID')?.text.trim() || kid(f, 'UnitNumber')?.text.trim() || '');
    const id = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(fid) && !show.fixtures[fid] ? fid : `${slug(f.attrs.name || 'fixture')}_${n}`;
    if (!Number.isFinite(abs) || abs < 1) { report.push(`${f.attrs.name || id}: no DMX address; left out`); continue; }
    const u = Math.floor((abs - 1) / 512) + 1, a = ((abs - 1) % 512) + 1;
    if (!space.universes[u]) space.universes[u] = { priority: 150 };
    if (!prof && !show.profiles.dimmer && !current?.profiles?.dimmer) show.profiles.dimmer = { name: 'Dimmer', modes: { std: { footprint: 1, slots: [{ param: 'intensity', ch: 1 }] } } };
    show.fixtures[id] = { label: f.attrs.name || id, profile: prof ? prof.id : 'dimmer', mode, space: sid, universe: u, address: a };
    // Matrix "{a,b,c}{d,e,f}{g,h,i}{x,y,z}": the last row is the position (mm).
    const m = /\{([^}]*)\}\s*$/.exec(kid(f, 'Matrix')?.text || '');
    if (m) { const [x, y] = m[1].split(',').map(Number); if (Number.isFinite(x) && Number.isFinite(y)) pos.push([id, x, y]); }
  }
  if (pos.length) placeOnPlan(pos, show.fixtures);
  show.spaces[sid] = space;
  report.unshift(`MVR scene: ${Object.keys(show.fixtures).length} fixtures into space ${sid.toUpperCase()}, ${Object.keys(show.profiles).length} fixture types${pos.length ? `, ${pos.length} placed on the plan` : ''}`);
  return { show, report, spaces: [sid], options: { space: sid } };
}

// ---------------------------------------------------------------- merge and review
// Which space an entry belongs to, for UPDATE SPACE (remove what the import no longer has, in the spaces it covers).
const spaceOf = (sect, id, o) => (['fixtures', 'looks', 'overlays', 'fx'].includes(sect) ? o?.space : ['groups', 'presets'].includes(sect) ? String(id).split('.')[0] : null);

// mode: replace (the whole show is the import's), merge (add and update the sections picked), sync (merge, then remove
// from the imported spaces whatever the import doesn't have, in the sections picked).
// new: a new show made of the import alone (Eos, CSV, MVR): every section the file carries, nothing of the show now.
// conflict, on merge and sync: 'theirs' replaces an id the current show already has; 'mine' leaves it and only adds
// ids that are missing. Sections left out of the merge stay as they are in the current show.
// showName / spaceName: what the person called them (NEW SHOW asks both; a new space asks its name), never assumed.
export function mergeShow(cur, imp, { mode = 'merge', sections = SECTIONS, spaces = [], showName = '', spaceName = '', conflict = 'theirs' } = {}) {
  if (mode === 'replace') return structuredClone(imp.show);
  const named = next => {
    if (spaceName && spaces.length === 1 && next.spaces?.[spaces[0]] && (mode === 'new' || !cur.spaces?.[spaces[0]])) next.spaces[spaces[0]].name = spaceName;
    return next;
  };
  if (mode === 'new') {
    const empty = { qlx: 1, name: showName || imp.title || imp.show.name || 'New show', output: structuredClone(imp.show.output || cur.output || { rateHz: 40, sourceName: 'QLX', priority: 150 }),
      spaces: {}, profiles: {}, fixtures: {}, groups: {}, presets: {}, looks: {}, overlays: {}, fx: {}, triggers: { gpi: {}, rosstalk: {}, closures: {} } };
    if (!imp.show.profiles?.dimmer && cur.profiles?.dimmer) empty.profiles.dimmer = structuredClone(cur.profiles.dimmer);
    return named(mergeShow(empty, imp, { mode: 'merge', sections: SECTIONS, spaces }));
  }
  const next = structuredClone(cur);
  const src = imp.show;
  for (const sect of sections) {
    const add = src[sect];
    if (!isObj(add)) continue;
    next[sect] = isObj(next[sect]) ? next[sect] : {};
    const mine = conflict === 'mine';
    if (sect === 'spaces') {
      for (const [id, S] of Object.entries(add)) {
        if (mine && next.spaces[id]) continue;
        next.spaces[id] = { ...(next.spaces[id] || {}), ...S, universes: { ...(next.spaces[id]?.universes || {}), ...(S.universes || {}) } };
      }
    } else if (sect === 'triggers') {
      for (const [kind, t] of Object.entries(add)) {
        next.triggers[kind] = { ...(next.triggers[kind] || {}) };
        for (const [n, v] of Object.entries(t || {})) if (!(mine && n in (cur.triggers?.[kind] || {}))) next.triggers[kind][n] = structuredClone(v);
      }
    } else {
      for (const [id, v] of Object.entries(add)) {
        const previous = cur[sect]?.[id];
        if (mine && Object.hasOwn(cur[sect] || {}, id)) continue;
        const imported = structuredClone(v);
        if (LIBRARY_SECTIONS.includes(sect) && isObj(imported) && imported.number == null && previous?.number != null && previous.space === imported.space) {
          imported.number = previous.number;
        }
        next[sect][id] = imported;
      }
      if (mode === 'sync' && spaces.length) {
        for (const [id, v] of Object.entries(cur[sect] || {})) if (!(id in add) && spaces.includes(spaceOf(sect, id, v))) delete next[sect][id];
      }
    }
  }
  return named(next);
}

// What applying would do: per section, new / changed / removed (ids, first 200 of each) and how many stay the same,
// then the show checker's verdict on the result.
export function review(cur, next) {
  const sections = {};
  for (const sect of SECTIONS) {
    const a = isObj(cur[sect]) ? cur[sect] : {}, b = isObj(next[sect]) ? next[sect] : {};
    const flat = o => (sect === 'triggers' ? Object.fromEntries(Object.entries(o).flatMap(([k, t]) => Object.entries(t || {}).map(([n, v]) => [`${k} ${n}`, v]))) : o);
    const A = flat(a), B = flat(b);
    const added = [], changed = [], removed = [];
    let same = 0;
    for (const id of Object.keys(B)) { if (id.startsWith('_')) continue; if (!(id in A)) added.push(id); else if (JSON.stringify(A[id]) !== JSON.stringify(B[id])) changed.push(id); else same++; }
    for (const id of Object.keys(A)) if (!id.startsWith('_') && !(id in B)) removed.push(id);
    if (added.length || changed.length || removed.length || same) sections[sect] = { added: added.slice(0, 200), changed: changed.slice(0, 200), removed: removed.slice(0, 200), counts: { added: added.length, changed: changed.length, removed: removed.length, same } };
  }
  // Fixture ids are show-wide (Eos channel numbers): an import into one space can take a fixture from another.
  const moved = Object.entries(next.fixtures || {}).filter(([id, F]) => cur.fixtures?.[id] && cur.fixtures[id].space !== F.space)
    .map(([id, F]) => `${id} (${String(cur.fixtures[id].space).toUpperCase()} → ${String(F.space).toUpperCase()})`);
  const r = loadShow(next);
  return { sections, moved: moved.slice(0, 200), movedCount: moved.length, errors: r.errors.slice(0, 30), errorCount: r.errors.length, warnings: r.warnings.slice(0, 30), warningCount: r.warnings.length };
}
