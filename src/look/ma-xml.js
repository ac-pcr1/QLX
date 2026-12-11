// grandMA2 / grandMA3 XML export reader for QLX IMPORT.
// Parses common console/onPC XML exports (patch/layer, fixture types, groups, presets, sequences/cues)
// into a QLX show fragment, parallel to Eos ASCII. Does not read proprietary binary show files
// (.show.gz, .show, packed .xmlp beyond a plain gzip+header unwrap).
// Pure enough for Node Buffer only (zlib for optional MA DATA / gzip shells).
import zlib from 'node:zlib';
import { parseXml, kid, kids, find, findAll } from './zipxml.js';

const slug = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'x';
const local = n => String(n || '').replace(/^.*:/, '');
const textOf = n => (n?.text || '').trim();
const num = (v, d = NaN) => { const x = Number(v); return Number.isFinite(x) ? x : d; };
const round1 = x => Math.round(x * 10) / 10;

// MA attribute library names / GDTF-style names -> QLX params. Unknown attributes become fixed control slots
// on fixture types, or are left out of cue/preset values (reported).
const ATTR = {
  dim: 'intensity', dimmer: 'intensity', dim1: 'intensity',
  colorrgb1: 'red', coloradd_r: 'red', colorrgb_r: 'red', colorrgb_red: 'red',
  colorrgb2: 'green', coloradd_g: 'green', colorrgb_g: 'green', colorrgb_green: 'green',
  colorrgb3: 'blue', coloradd_b: 'blue', colorrgb_b: 'blue', colorrgb_blue: 'blue',
  colorrgb4: 'white', coloradd_w: 'white', coloradd_ww: 'white', coloradd_cw: 'white', colorrgb_white: 'white',
  colorrgb5: 'amber', coloradd_a: 'amber', coloradd_ry: 'amber',
  colorrgb6: 'lime', coloradd_l: 'lime', coloradd_gy: 'lime',
  cto: 'cct', ctc: 'cct', colortemperature: 'cct',
  tint: 'tint',
  hsb_hue: 'hue', hue: 'hue',
  hsb_saturation: 'sat', saturation: 'sat',
  shutter1strobe: 'strobe', strobefrequency: 'strobe', shutter: 'strobe',
};
export const maParam = attr => ATTR[String(attr || '').toLowerCase().replace(/[\s-]+/g, '_')] || null;

const MA_DATA = Buffer.from('MA DATA');

// ---------------------------------------------------------------- detect / unwrap
export function unwrapMaBuffer(buf) {
  let b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  // UTF-8 BOM
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
  // Packed grandMA2 XMLP: "MA DATA" header then gzip of XML (optional support for common export shell).
  if (b.length > 19 && b.subarray(0, 7).equals(MA_DATA)) {
    const rest = b.subarray(19);
    try { b = zlib.gunzipSync(rest); } catch {
      try { b = zlib.inflateSync(rest); } catch {
        throw new Error('a packed grandMA XMLP (.xmlp): export plain XML on the console (Export …) and import that');
      }
    }
    if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) b = b.subarray(3);
  }
  // gzip of plain XML
  if (b.length > 2 && b[0] === 0x1f && b[1] === 0x8b) {
    try { b = zlib.gunzipSync(b); } catch { /* leave as-is; detect will fail */ }
  }
  return b;
}

function looksLikeXml(head) {
  const t = head.replace(/^\uFEFF/, '').trimStart();
  return t.startsWith('<?xml') || t.startsWith('<MA') || t.startsWith('<GMA3') || t.startsWith('<ma') || t.startsWith('<gma3');
}

export function detectMa(name, buf) {
  const ext = String(name).toLowerCase().replace(/^.*\./, '');
  const raw = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  // Proprietary showfiles: refuse with what to do (parallel to Eos .esf).
  if (ext === 'show' || ext === 'gz' || /\.show\.gz$/i.test(name) || /\.backup$/i.test(name)) {
    const head = raw.subarray(0, 8).toString('latin1');
    if (head.startsWith('GMA3') || head.startsWith('MA') || ext === 'show' || /\.show\.gz$/i.test(name)) {
      throw new Error('a grandMA binary show file: export XML on the console (Export Layer / Sequence / Preset / Patch) and import that; MVR stays available for fixtures and positions');
    }
  }
  if (ext === 'ma' && !looksLikeXml(raw.subarray(0, 256).toString('utf8'))) {
    throw new Error('a proprietary .ma binary: export grandMA2/3 XML (or MVR for patch/positions) and import that');
  }
  let body;
  try { body = unwrapMaBuffer(raw); } catch (e) { if (/packed grandMA|binary show|proprietary/.test(e.message)) throw e; return null; }
  const head = body.subarray(0, Math.min(4096, body.length)).toString('utf8');
  if (!looksLikeXml(head) && ext !== 'xml' && ext !== 'gma') return null;
  if (/<GMA3[\s>]/i.test(head) || /<\/GMA3>/i.test(head)) return 'ma3';
  if (/<MA[\s>]/i.test(head) || /schemas\.malighting\.de\/grandma2/i.test(head) || /<\/MA>/i.test(head)) return 'ma2';
  if ((ext === 'xml' || ext === 'gma') && looksLikeXml(head)) {
    // Ambiguous XML: peek the root tag via parse.
    try {
      const root = parseXml(body.toString('utf8'));
      const top = root.children.find(c => c.name && c.name[0] !== '#');
      const n = local(top?.name);
      if (n === 'GMA3') return 'ma3';
      if (n === 'MA') return 'ma2';
    } catch { /* fall through */ }
  }
  return null;
}

// ---------------------------------------------------------------- attribute / value helpers
function absoluteAddress(abs) {
  const a = Math.trunc(Number(abs));
  if (!Number.isFinite(a) || a < 1) return null;
  return { universe: Math.floor((a - 1) / 512) + 1, address: ((a - 1) % 512) + 1 };
}

function parseMa3Patch(patch) {
  const s = String(patch || '').trim();
  if (!s) return null;
  const m = /^(\d+)\.(\d+)$/.exec(s) || /^(\d+)[/:](\d+)$/.exec(s);
  if (m) return { universe: Number(m[1]), address: Number(m[2]) };
  const n = Number(s);
  if (Number.isFinite(n) && n >= 1) return absoluteAddress(n);
  return null;
}

function valueToPhysical(param, raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s || /^release$/i.test(s) || /^remove$/i.test(s)) return null;
  if (/^default$/i.test(s)) return null;
  const n = Number(s.replace(/%$/, ''));
  if (!Number.isFinite(n)) return null;
  if (param === 'cct') {
    // MA often stores CTO as 0..100 encoder; keep Kelvin only when it looks like Kelvin.
    if (n >= 1000 && n <= 20000) return Math.round(n);
    return null; // leave CCT from 0..100 encoder out rather than invent a range
  }
  if (param === 'tint') return round1(Math.max(-100, Math.min(100, n > 100 ? (n / 255) * 200 - 100 : n)));
  if (param === 'hue') return round1(((n % 360) + 360) % 360);
  // Dimmer / emitters / sat / strobe: MA Absolute is 0..100 %.
  return round1(Math.max(0, Math.min(100, n > 100 && n <= 255 ? n / 2.55 : n)));
}

function paletteOfAttrs(attrs) {
  const keys = Object.keys(attrs || {});
  if (!keys.length) return 'all';
  if (keys.every(k => k === 'intensity')) return 'intensity';
  if (keys.every(k => ['red', 'green', 'blue', 'white', 'amber', 'lime', 'cct', 'tint', 'hue', 'sat'].includes(k))) return 'color';
  return 'all';
}

function ensureDimmer(show, current) {
  if (!show.profiles.dimmer && !current?.profiles?.dimmer) {
    show.profiles.dimmer = { name: 'Dimmer', modes: { std: { footprint: 1, slots: [{ param: 'intensity', ch: 1 }] } } };
  }
}

function slotsFromMa2Module(mod) {
  const slots = [];
  let footprint = 0;
  for (const ct of kids(mod, 'ChannelType')) {
    const coarse = num(ct.attrs.coarse);
    const fine = num(ct.attrs.fine);
    if (!Number.isFinite(coarse) || coarse < 1) continue;
    footprint = Math.max(footprint, coarse, Number.isFinite(fine) ? fine : 0);
    const attr = ct.attrs.attribute || '';
    const p = maParam(attr);
    const wide = Number.isFinite(fine) && fine > 0 ? { bits: 16, fine } : {};
    if (p && !slots.some(s => s.param === p)) {
      const s = { param: p, ch: coarse, ...wide };
      if (p === 'cct') { s.min = 2700; s.max = 6500; }
      slots.push(s);
    } else {
      // Undriven attrs: one fixed 8-bit slot per DMX byte (same as GDTF), not a 16-bit pair that double-claims fine.
      const def = num(ct.attrs.default, 0);
      const fixed = Math.max(0, Math.min(255, def > 255 ? Math.round(def / 256) : Math.round(def)));
      slots.push({ param: `x_${slug(attr || 'ch')}_${coarse}`, ch: coarse, fixed });
      if (Number.isFinite(fine) && fine > 0) slots.push({ param: `x_${slug(attr || 'ch')}_${fine}`, ch: fine, fixed: 0 });
    }
  }
  return { footprint: footprint || slots.reduce((m, s) => Math.max(m, s.ch, s.fine || 0), 0), slots };
}

function slotsFromMa3Mode(mode) {
  const slots = [];
  let footprint = 0;
  for (const ch of findAll(mode, 'DMXChannel')) {
    const coarse = num(ch.attrs.Coarse ?? ch.attrs.coarse);
    const fine = num(ch.attrs.Fine ?? ch.attrs.fine);
    if (!Number.isFinite(coarse) || coarse < 1) continue;
    footprint = Math.max(footprint, coarse, Number.isFinite(fine) ? fine : 0);
    const lc = kid(ch, 'LogicalChannel') || find(ch, 'LogicalChannel');
    const attr = lc?.attrs.Attribute || lc?.attrs.attribute || kid(lc || ch, 'ChannelFunction')?.attrs.Attribute || '';
    const p = maParam(attr);
    const wide = Number.isFinite(fine) && fine > 0 ? { bits: 16, fine } : {};
    if (p && !slots.some(s => s.param === p)) {
      const s = { param: p, ch: coarse, ...wide };
      if (p === 'cct') { s.min = 2700; s.max = 6500; }
      slots.push(s);
    } else {
      const defHex = ch.attrs.Default || ch.attrs.default || '0';
      const def = parseInt(String(defHex).replace(/^0x/i, ''), 16);
      const fixed = Number.isFinite(def) ? Math.max(0, Math.min(255, def > 255 ? (def >> 16) & 255 : def)) : 0;
      slots.push({ param: `x_${slug(attr || 'ch')}_${coarse}`, ch: coarse, fixed });
      if (Number.isFinite(fine) && fine > 0) slots.push({ param: `x_${slug(attr || 'ch')}_${fine}`, ch: fine, fixed: 0 });
    }
  }
  return { footprint: footprint || slots.reduce((m, s) => Math.max(m, s.ch, s.fine || 0), 0), slots };
}

// ---------------------------------------------------------------- parse MA2
function parseMa2(root, notes) {
  const ma = root.children.find(c => local(c.name) === 'MA') || find(root, 'MA');
  if (!ma) throw new Error('no <MA> root in grandMA2 XML');
  const info = kid(ma, 'Info');
  const model = {
    kind: 'ma2',
    title: info?.attrs.showfile || '',
    version: [ma.attrs.major_vers, ma.attrs.minor_vers, ma.attrs.stream_vers].filter(Boolean).join('.') || '',
    fixtureTypes: {},
    fixtures: {},
    groups: {},
    sequences: {},
    presets: {},
    notes,
  };

  for (const ft of findAll(ma, 'FixtureType')) {
    // Skip nested FixtureType references inside Layer/Fixture (name + No only).
    if (!kid(ft, 'Modules') && !find(ft, 'Module')) {
      if (ft.attrs.name && !model.fixtureTypes[`ref.${slug(ft.attrs.name)}`]) {
        // Remember name for layer fixtures that only cite the type.
        model.fixtureTypes[`ref.${slug(ft.attrs.name)}`] = {
          name: ft.attrs.name.replace(/^\d+\s+/, ''),
          manuf: null,
          modes: {},
          stub: true,
        };
      }
      continue;
    }
    const manuf = textOf(kid(ft, 'manufacturer')) || ft.attrs.manufacturer || 'MA';
    const name = ft.attrs.name || textOf(kid(ft, 'short_name')) || 'Fixture';
    const modeName = slug(ft.attrs.mode || 'std');
    const id = `ma2.${slug(manuf)}.${slug(name)}.${modeName}`;
    const modes = {};
    for (const mod of findAll(ft, 'Module')) {
      const { footprint, slots } = slotsFromMa2Module(mod);
      if (slots.length) modes[modeName] = { footprint, slots, label: ft.attrs.mode || mod.attrs.name || 'std' };
    }
    if (!Object.keys(modes).length) {
      modes.std = { footprint: 1, slots: [{ param: 'intensity', ch: 1 }], label: 'std' };
      notes.push(`Fixture type "${name}": no ChannelType layout; treated as 1ch dimmer`);
    }
    model.fixtureTypes[id] = { name: `${manuf} ${name}`.trim(), manuf, modes, index: ft.attrs.index };
  }

  for (const layer of findAll(ma, 'Layer')) {
    for (const fix of kids(layer, 'Fixture')) {
      const fid = fix.attrs.fixture_id || fix.attrs.channel_id || '';
      const id = String(fid || `${slug(fix.attrs.name || 'fixture')}_${fix.attrs.index || ''}`);
      const typeNode = kid(fix, 'FixtureType');
      const typeName = typeNode?.attrs.name || '';
      const cleanType = typeName.replace(/^\d+\s+/, '');
      const typeKey = slug(cleanType);
      let typeId = Object.keys(model.fixtureTypes).find(k => {
        const t = model.fixtureTypes[k];
        if (t.stub) return false;
        const tn = t.name.toLowerCase();
        const ct = cleanType.toLowerCase();
        return tn === ct || tn.endsWith(` ${ct}`) || tn.includes(ct.split(/\s+/)[0])
          || k.includes(typeKey) || k.includes(slug(ct.split(/\s+/)[0]));
      });
      const subs = kids(fix, 'SubFixture');
      const first = subs[0];
      const addrText = textOf(kid(kid(first, 'Patch'), 'Address')) || textOf(find(fix, 'Address'));
      const patch = absoluteAddress(addrText);
      if (!patch) { notes.push(`Fixture ${id} "${fix.attrs.name || ''}": no DMX address; left out`); continue; }
      const chCount = first ? kids(first, 'Channel').length : 0;
      if (!typeId || model.fixtureTypes[typeId]?.stub) {
        const foot = Math.max(1, chCount);
        typeId = `ma2.${slug(cleanType || 'fixture')}`;
        if (!model.fixtureTypes[typeId] || model.fixtureTypes[typeId].stub) {
          const slots = foot === 1
            ? [{ param: 'intensity', ch: 1 }]
            : [{ param: 'intensity', ch: 1 }, ...Array.from({ length: foot - 1 }, (_, i) => ({ param: `x_ch_${i + 2}`, ch: i + 2, fixed: 0 }))];
          model.fixtureTypes[typeId] = { name: cleanType || 'Fixture', manuf: null, modes: { std: { footprint: foot, slots, label: 'std' } } };
          if (foot > 1) notes.push(`Type "${cleanType || id}": no ChannelType in this file; ${foot}ch stub (intensity + held channels)`);
        }
      }
      const modes = Object.keys(model.fixtureTypes[typeId].modes);
      const mode = modes[0];
      const loc = kid(kid(first, 'AbsolutePosition') || find(fix, 'AbsolutePosition'), 'Location');
      const F = {
        label: fix.attrs.name || id,
        typeId,
        mode,
        universe: patch.universe,
        address: patch.address,
        number: num(fid),
      };
      if (loc) {
        const x = num(loc.attrs.x), y = num(loc.attrs.y);
        if (Number.isFinite(x) && Number.isFinite(y)) F.map = { x, y, raw: true };
      }
      if (model.fixtures[id]) { notes.push(`Fixture id ${id} appears twice; the first is kept`); continue; }
      model.fixtures[id] = F;
    }
  }

  for (const g of findAll(ma, 'Group')) {
    // Layout exports also use <Group> with LayoutData — skip those for membership.
    if (find(g, 'LayoutData')) continue;
    const members = [];
    for (const sf of findAll(g, 'Subfixture')) {
      const id = sf.attrs.fix_id || sf.attrs.fixId;
      if (id) members.push(String(id));
    }
    for (const sf of findAll(g, 'SubFixture')) {
      const id = sf.attrs.fix_id || sf.attrs.fixId;
      if (id) members.push(String(id));
    }
    const gid = String(g.attrs.index ?? slug(g.attrs.name || 'group'));
    if (!members.length && !g.attrs.name) continue;
    model.groups[gid] = { name: g.attrs.name || `Group ${gid}`, number: num(g.attrs.index), members: [...new Set(members)] };
  }

  for (const pr of findAll(ma, 'Preset')) {
    const values = {};
    const unknown = new Set();
    for (const pv of findAll(pr, 'PresetValue')) {
      const ch = kid(pv, 'Channel') || find(pv, 'Channel');
      if (!ch) continue; // attribute-wide / channel-type: skip (no fixture id)
      const fid = String(ch.attrs.fixture_id || '');
      if (!fid) continue;
      const attr = ch.attrs.attribute_name || '';
      const p = maParam(attr);
      if (!p) { unknown.add(attr); continue; }
      const v = valueToPhysical(p, pv.attrs.Value ?? textOf(pv));
      if (v == null) continue;
      (values[fid] ||= {})[p] = v;
    }
    if (unknown.size) notes.push(`Preset "${pr.attrs.name || pr.attrs.index}": attributes not mapped (${[...unknown].slice(0, 8).join(', ')})`);
    if (!Object.keys(values).length) {
      if (find(pr, 'Fades')) notes.push(`Preset "${pr.attrs.name || pr.attrs.index}": timing-only; left out`);
      continue;
    }
    const flat = Object.values(values).reduce((a, o) => ({ ...a, ...o }), {});
    const id = String(pr.attrs.index ?? slug(pr.attrs.name || 'preset'));
    model.presets[id] = { name: pr.attrs.name || `Preset ${id}`, number: num(pr.attrs.index), palette: paletteOfAttrs(flat), values };
  }

  const sequNodes = [...findAll(ma, 'Sequ'), ...findAll(ma, 'Sequence')];
  for (const seq of sequNodes) {
    const sid = String(seq.attrs.index ?? slug(seq.attrs.name || 'seq'));
    const cues = [];
    for (const cue of kids(seq, 'Cue')) {
      if (cue.attrs['xsi:nil'] === 'true' || cue.attrs.nil === 'true') continue; // cue zero placeholder
      const numNode = kid(cue, 'Number');
      const n = numNode ? `${numNode.attrs.number || '0'}${num(numNode.attrs.sub_number) > 0 ? `.${String(num(numNode.attrs.sub_number)).padStart(3, '0').replace(/0+$/, '') || '0'}` : ''}` : String(cue.attrs.index || cues.length + 1);
      const part0 = kids(cue, 'CuePart').find(p => (p.attrs.index || '0') === '0') || kids(cue, 'CuePart')[0];
      const label = part0?.attrs.name || cue.attrs.name || '';
      const fade = num(part0?.attrs.basic_fade, num(part0?.attrs.fade, NaN));
      const values = {};
      const unknown = new Set();
      for (const cd of findAll(cue, 'CueData')) {
        const ch = kid(cd, 'Channel') || find(cd, 'Channel');
        const valNode = kid(cd, 'Value') || find(cd, 'Value');
        if (!ch) continue;
        const fid = String(ch.attrs.fixture_id || '');
        const attr = ch.attrs.attribute_name || '';
        const raw = textOf(valNode) || cd.attrs.Value;
        if (/^release$/i.test(String(raw || ''))) {
          (values[fid] ||= {}).__release = [...((values[fid] || {}).__release || []), attr];
          continue;
        }
        const p = maParam(attr);
        if (!p) { unknown.add(attr); continue; }
        const v = valueToPhysical(p, raw);
        if (v == null) continue;
        (values[fid] ||= {})[p] = v;
      }
      if (unknown.size) notes.push(`Sequence ${sid} cue ${n}: attributes not mapped (${[...unknown].slice(0, 6).join(', ')})`);
      cues.push({ num: n, label, fade: Number.isFinite(fade) ? fade : null, values });
    }
    model.sequences[sid] = { name: seq.attrs.name || `Sequence ${sid}`, cues };
  }

  return model;
}

// ---------------------------------------------------------------- parse MA3
function parseMa3(root, notes) {
  const gma = root.children.find(c => local(c.name) === 'GMA3') || find(root, 'GMA3');
  if (!gma) throw new Error('no <GMA3> root in grandMA3 XML');
  const model = {
    kind: 'ma3',
    title: '',
    version: gma.attrs.DataVersion || gma.attrs.dataversion || '',
    fixtureTypes: {},
    fixtures: {},
    groups: {},
    sequences: {},
    presets: {},
    notes,
  };

  const typeIndex = new Map(); // "1 Spot 18" / "Generic@Dimmer" -> id
  for (const ft of findAll(gma, 'FixtureType')) {
    // Skip if this FixtureType is only a name pointer without DMXModes (unusual).
    const manuf = ft.attrs.Manufacturer || ft.attrs.manufacturer || 'MA';
    const name = ft.attrs.Name || ft.attrs.name || ft.attrs.ShortName || 'Fixture';
    const id = `ma3.${slug(manuf)}.${slug(ft.attrs.ShortName || name)}`;
    const modes = {};
    for (const m of findAll(ft, 'DMXMode')) {
      const { footprint, slots } = slotsFromMa3Mode(m);
      if (!slots.length) continue;
      modes[slug(m.attrs.Name || m.attrs.name || 'std')] = { footprint, slots, label: m.attrs.Name || m.attrs.name || 'std' };
    }
    if (!Object.keys(modes).length) {
      modes.std = { footprint: 1, slots: [{ param: 'intensity', ch: 1 }], label: 'std' };
      notes.push(`Fixture type "${name}": no DMX channels; treated as 1ch dimmer`);
    }
    model.fixtureTypes[id] = { name: `${manuf} ${name}`.trim(), manuf, modes };
    typeIndex.set(name, id);
    typeIndex.set(`${manuf}@${name}`, id);
    typeIndex.set(ft.attrs.ShortName || '', id);
  }

  const resolveType = ref => {
    const s = String(ref || '').trim();
    if (!s) return null;
    if (typeIndex.has(s)) return typeIndex.get(s);
    // "1 Spot 18" / "Generic@Dimmer"
    const stripped = s.replace(/^\d+\s+/, '');
    if (typeIndex.has(stripped)) return typeIndex.get(stripped);
    for (const [k, id] of typeIndex) if (k && (s.endsWith(k) || s.includes(k))) return id;
    const id = `ma3.${slug(stripped || s)}`;
    if (!model.fixtureTypes[id]) {
      model.fixtureTypes[id] = { name: stripped || s, manuf: null, modes: { std: { footprint: 1, slots: [{ param: 'intensity', ch: 1 }], label: 'std' } }, stub: true };
      notes.push(`Fixture type "${s}" not defined in this file; patched as dimmer stub`);
    }
    return id;
  };

  for (const fix of findAll(gma, 'Fixture')) {
    // Only stage fixtures (have Patch / FID / CID), not nested noise.
    const fid = fix.attrs.FID || fix.attrs.CID || fix.attrs.fid || fix.attrs.cid;
    if (fid == null && !fix.attrs.Patch && fix.attrs.Patch !== '') continue;
    if (!fix.attrs.Name && !fix.attrs.Patch && fid == null) continue;
    // Skip FixtureType children mistakenly matched — Fixture under Stages only.
    if (local(fix.name) !== 'Fixture') continue;
    const id = String(fid || slug(fix.attrs.Name || 'fixture'));
    const patch = parseMa3Patch(fix.attrs.Patch);
    if (!patch) { notes.push(`Fixture ${id} "${fix.attrs.Name || ''}": no DMX address; left out`); continue; }
    const typeId = resolveType(fix.attrs.FixtureType);
    const modeWant = slug(fix.attrs.Mode || 'std');
    const modes = Object.keys(model.fixtureTypes[typeId]?.modes || { std: 1 });
    const mode = modes.find(m => m === modeWant) || modes[0];
    const F = { label: fix.attrs.Name || id, typeId, mode, universe: patch.universe, address: patch.address, number: num(fid) };
    const x = num(fix.attrs.PosX), y = num(fix.attrs.PosY);
    if (Number.isFinite(x) && Number.isFinite(y)) F.map = { x, y, raw: true };
    if (model.fixtures[id]) { notes.push(`Fixture id ${id} appears twice; the first is kept`); continue; }
    model.fixtures[id] = F;
    if (!model.title) model.title = 'grandMA3 patch';
  }

  for (const g of findAll(gma, 'Group')) {
    const members = [];
    for (const item of findAll(g, 'Item')) {
      if (item.attrs.ID != null) members.push(String(item.attrs.ID));
    }
    const name = g.attrs.Name || g.attrs.name || 'Group';
    const gid = slug(name);
    model.groups[gid] = { name, number: num(g.attrs.No), members: [...new Set(members)] };
  }

  const readPhasers = (parent, into, unknown) => {
    for (const ph of kids(parent, 'Phaser').length ? kids(parent, 'Phaser') : findAll(parent, 'Phaser')) {
      // Only direct-ish: if parent is Part/PresetData, findAll is fine; avoid double-counting by requiring Attribute.
      const attr = ph.attrs.Attribute || ph.attrs.attribute;
      if (!attr) continue;
      const idType = String(ph.attrs.IDType ?? '0');
      const id = String(ph.attrs.ID ?? '');
      if (!id) continue;
      // IDType 2 = universal fixture — apply later across all fixtures of matching types; skip for selective values.
      if (idType === '2') {
        notes.push(`Universal preset/cue value on ${attr} (IDType 2): apply after patch is in the show`);
        continue;
      }
      const step = kid(ph, 'Step') || kids(ph, 'Step')[0];
      if (!step) continue;
      if (step.attrs.Relative != null && step.attrs.Absolute == null && step.attrs.AbsolutePhys == null) {
        notes.push(`Relative ${attr} on fixture ${id}: left out`);
        continue;
      }
      const p = maParam(attr);
      if (!p) { unknown.add(attr); continue; }
      const raw = step.attrs.Absolute ?? step.attrs.AbsolutePhys ?? textOf(step);
      const v = valueToPhysical(p, raw);
      if (v == null) continue;
      // AbsolutePhys for pan/tilt etc. — only keep if mapped to a driven param (hue/cct/tint already handled).
      if (step.attrs.AbsolutePhys != null && !['cct', 'tint', 'hue'].includes(p) && maParam(attr) && !['intensity', 'red', 'green', 'blue', 'white', 'amber', 'lime', 'sat', 'strobe'].includes(p)) {
        // pan/tilt physical: not a QLX look param
        continue;
      }
      (into[id] ||= {})[p] = v;
    }
  };

  for (const pr of findAll(gma, 'Preset')) {
    if (!pr.attrs.Name && !pr.attrs.No) continue;
    const values = {};
    const unknown = new Set();
    const data = kid(pr, 'PresetData') || pr;
    readPhasers(data, values, unknown);
    if (unknown.size) notes.push(`Preset "${pr.attrs.Name || pr.attrs.No}": attributes not mapped (${[...unknown].slice(0, 8).join(', ')})`);
    if (!Object.keys(values).length) continue;
    const flat = Object.values(values).reduce((a, o) => ({ ...a, ...o }), {});
    const no = String(pr.attrs.No || '').trim();
    const id = no ? no.replace(/\s+/g, '') : slug(pr.attrs.Name || 'preset');
    model.presets[id] = { name: pr.attrs.Name || `Preset ${id}`, number: num(no), palette: paletteOfAttrs(flat), values };
  }

  for (const seq of findAll(gma, 'Sequence')) {
    const name = seq.attrs.Name || seq.attrs.name || 'Sequence';
    const sid = slug(name);
    const cues = [];
    for (const cue of kids(seq, 'Cue')) {
      const rawNo = String(cue.attrs.No ?? '').trim();
      const cueName = cue.attrs.Name || cue.attrs.name || '';
      if (/^OffCue$/i.test(cueName) || /^CueZero$/i.test(cueName) || rawNo === '0') continue;
      const n = rawNo || String(cues.length + 1);
      const parts = kids(cue, 'Part');
      const part0 = parts.find(p => String(p.attrs.Part || '0') === '0') || parts[0];
      const fade = num(part0?.attrs.CueInFade ?? part0?.attrs.CueFade, NaN);
      const values = {};
      const unknown = new Set();
      for (const part of parts) readPhasers(part, values, unknown);
      if (unknown.size) notes.push(`Sequence "${name}" cue ${n}: attributes not mapped (${[...unknown].slice(0, 6).join(', ')})`);
      cues.push({ num: n, label: cueName && !/^CueZero$/i.test(cueName) ? cueName : '', fade: Number.isFinite(fade) ? fade : null, values });
    }
    model.sequences[sid] = { name, cues };
    if (!model.title) model.title = name;
  }

  return model;
}

// ---------------------------------------------------------------- public parse
export function parseMaXml(buf, format) {
  const body = unwrapMaBuffer(buf);
  const text = body.toString('utf8');
  const root = parseXml(text);
  const notes = [];
  const fmt = format || detectMa('file.xml', body);
  if (fmt === 'ma3') return parseMa3(root, notes);
  if (fmt === 'ma2') return parseMa2(root, notes);
  throw new Error("can't tell whether this is grandMA2 or grandMA3 XML");
}

// ---------------------------------------------------------------- model -> QLX show
function placeRaw(pos, fixtures) {
  const xs = pos.map(p => p[1]), ys = pos.map(p => p[2]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const span = Math.max(x1 - x0, y1 - y0, 1e-6);
  for (const [id, x, y] of pos) {
    fixtures[id].map = {
      x: Math.round((4 + 92 * (x - x0) / span) * 10) / 10,
      y: Math.round((4 + 92 * (y1 - y) / span) * 10) / 10,
    };
  }
}

function trackSequence(cues) {
  // Tracking: later cues inherit prior attribute values; Release clears listed attributes.
  const out = [];
  const state = {};
  for (const c of cues) {
    for (const [fid, vals] of Object.entries(c.values || {})) {
      const releases = vals.__release || [];
      const next = { ...(state[fid] || {}) };
      for (const attr of releases) {
        const p = maParam(attr);
        if (p) delete next[p];
        else delete next[attr];
      }
      for (const [k, v] of Object.entries(vals)) {
        if (k === '__release') continue;
        next[k] = v;
      }
      state[fid] = next;
    }
    const snap = {};
    for (const [fid, vals] of Object.entries(state)) {
      if (Object.keys(vals).length) snap[fid] = { ...vals };
    }
    out.push({ ...c, tracked: snap });
  }
  return out;
}

export function maToShow(model, options = {}, current = null) {
  const sid = options.space && /^[a-z0-9][a-z0-9_-]*$/i.test(options.space)
    ? options.space
    : (Object.keys(current?.spaces || {}).filter(id => !id.startsWith('_'))[0] || 'main');
  const show = { spaces: {}, profiles: {}, fixtures: {}, groups: {}, presets: {}, looks: {} };
  const report = [...(model.notes || [])];
  const space = { ...(current?.spaces?.[sid] || { name: options.spaceName || sid }), universes: { ...(current?.spaces?.[sid]?.universes || {}) } };
  ensureDimmer(show, current);

  for (const [id, t] of Object.entries(model.fixtureTypes || {})) {
    if (t.stub && !Object.keys(t.modes || {}).length) continue;
    if (t.stub && Object.keys(model.fixtures).every(fid => model.fixtures[fid].typeId !== id)) continue;
    show.profiles[id] = { name: t.name, modes: t.modes };
  }

  const pos = [];
  for (const [id, f] of Object.entries(model.fixtures || {})) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id)) {
      report.push(`Fixture id "${id}" can't be used (letters, digits, . _ -); left out`);
      continue;
    }
    if (!space.universes[f.universe]) space.universes[f.universe] = { priority: 150 };
    const pid = show.profiles[f.typeId] ? f.typeId : (show.profiles.dimmer || current?.profiles?.dimmer ? 'dimmer' : f.typeId);
    if (pid === 'dimmer') ensureDimmer(show, current);
    const modes = Object.keys((show.profiles[pid] || current?.profiles?.[pid])?.modes || { std: 1 });
    const mode = modes.find(m => m === f.mode) || modes[0];
    show.fixtures[id] = { label: f.label || id, profile: pid, mode, space: sid, universe: f.universe, address: f.address };
    if (f.map?.raw) pos.push([id, f.map.x, f.map.y]);
  }
  if (pos.length) placeRaw(pos, show.fixtures);

  for (const [gid, g] of Object.entries(model.groups || {})) {
    const members = (g.members || []).filter(m => show.fixtures[m] || current?.fixtures?.[m]);
    if (!members.length) {
      if ((g.members || []).length) report.push(`Group "${g.name}": members not in this patch; left out`);
      continue;
    }
    const id = `${sid}.${slug(g.name || gid)}`;
    show.groups[id] = { name: g.name || gid, ...(Number.isFinite(g.number) ? { number: g.number } : {}), members };
  }

  for (const [pid, p] of Object.entries(model.presets || {})) {
    const values = {};
    for (const [fid, vals] of Object.entries(p.values || {})) {
      if (show.fixtures[fid] || current?.fixtures?.[fid]) values[fid] = { ...vals };
    }
    if (!Object.keys(values).length) {
      report.push(`Preset "${p.name}": no fixtures from this patch; left out`);
      continue;
    }
    const id = `${sid}.${slug(p.name || pid)}`;
    show.presets[id] = {
      name: p.name,
      palette: p.palette || 'all',
      ...(Number.isFinite(p.number) && p.number > 0 && Number.isInteger(p.number) ? { number: p.number } : {}),
      values,
    };
  }

  const lists = Object.entries(model.sequences || {}).map(([id, s]) => ({
    id: String(id),
    label: s.name || '',
    cues: s.cues.length,
    labelled: s.cues.filter(c => c.label).length,
  }));
  const pick = new Set((options.lists || []).map(String));
  const taken = new Set();
  let lookCount = 0;
  for (const [sidSeq, seq] of Object.entries(model.sequences || {})) {
    if (!pick.has(String(sidSeq))) continue;
    const tracked = trackSequence(seq.cues);
    for (const c of tracked) {
      if (!c.label) continue;
      let lid = slug(c.label);
      if (taken.has(lid)) lid = `${lid}_${slug(`${sidSeq}_${c.num}`)}`;
      taken.add(lid);
      const set = {};
      for (const [fid, vals] of Object.entries(c.tracked || {})) {
        if (!(show.fixtures[fid] || current?.fixtures?.[fid])) continue;
        const cleaned = { ...vals };
        delete cleaned.__release;
        if (Object.keys(cleaned).length) set[fid] = cleaned;
      }
      if (!Object.keys(set).length) {
        report.push(`Look "${c.label}": no values for fixtures in the show; left out`);
        continue;
      }
      const fade = c.fade != null ? c.fade : 3;
      show.looks[`${sid}.${lid}`] = {
        name: c.label,
        space: sid,
        timing: { intensity: fade, color: fade, other: fade },
        set,
        ...(model.kind === 'ma2' ? { ma2: `${sidSeq}/${c.num}` } : { ma3: `${seq.name}/${c.num}` }),
      };
      lookCount++;
    }
  }

  show.spaces[sid] = space;
  const label = model.kind === 'ma3' ? 'grandMA3' : 'grandMA2';
  const title = model.title || `${label} import`;
  report.unshift(
    `${label} XML${model.version ? ` (${model.version})` : ''}: ${Object.keys(show.fixtures).length} fixtures, `
    + `${Object.keys(show.profiles).length} fixture types, ${Object.keys(show.groups).length} groups, `
    + `${Object.keys(show.presets).length} presets, ${lookCount} looks from ${pick.size} sequence${pick.size === 1 ? '' : 's'} into space ${sid.toUpperCase()}`,
  );
  if (lists.length && !pick.size) report.push('No sequences picked as looks yet; tick cue lists and READ AGAIN (labelled cues only)');
  report.push('Macros, effects/phasers, timecode, layouts, worlds, executors and binary .show files are not imported');
  report.push('MVR remains the path for fixture positions with embedded GDTF from Vectorworks/grandMA3');

  return {
    show,
    report,
    spaces: Object.keys(show.fixtures).length || Object.keys(show.looks).length || Object.keys(show.groups).length || Object.keys(show.presets).length
      ? [sid] : (Object.keys(show.profiles).length ? [] : [sid]),
    title,
    options: { space: sid, lists, picked: [...pick] },
  };
}
