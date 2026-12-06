// QLX importers: a small zip reader and XML reader, enough for GDTF (a zip holding description.xml) and MVR (a zip
// holding GeneralSceneDescription.xml and the GDTF files). Node only (zlib); no dependencies.
import zlib from 'node:zlib';

const MAX_FILE = 200 * 1024 * 1024; // a single unpacked file: GDTF models are big, a zip bomb is bigger

// Map of name -> () => Buffer, read from the zip's central directory. Stored (0) and deflate (8) only.
export function unzip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip file');
  const n = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  const files = new Map();
  for (let k = 0; k < n; k++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('damaged zip directory');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commLen = buf.readUInt16LE(p + 32), lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    files.set(name, () => {
      if (usize > MAX_FILE) throw new Error(`${name} is too big to unpack`);
      const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
      const raw = buf.subarray(start, start + csize);
      if (method === 0) return raw;
      if (method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: MAX_FILE });
      throw new Error(`${name}: zip compression ${method} not supported`);
    });
    p += 46 + nameLen + extraLen + commLen;
  }
  return files;
}
// The file whose name ends with want (case-insensitive), or null.
export const zipEntry = (files, want) => {
  const w = want.toLowerCase();
  for (const [name, read] of files) if (name.toLowerCase() === w || name.toLowerCase().endsWith('/' + w)) return read;
  return null;
};

// A tree of { name, attrs, children, text }. Handles the XML that fixture and scene files use: declarations,
// comments, CDATA, self-closing tags, quoted attributes and the standard entities. No DTDs, no namespaces resolved.
export function parseXml(s) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const ent = t => t.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) => (e[0] === '#'
    ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
    : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()]));
  const tagEnd = from => { let q = null; for (let k = from; k < s.length; k++) { const c = s[k]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') return k; } return -1; };
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) break;
    if (lt > i) stack[stack.length - 1].text += ent(s.slice(i, lt));
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt); if (e < 0) break; i = e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt); if (e < 0) break; stack[stack.length - 1].text += s.slice(lt + 9, e); i = e + 3; continue; }
    const gt = tagEnd(lt + 1);
    if (gt < 0) break;
    const body = s.slice(lt + 1, gt);
    i = gt + 1;
    if (body[0] === '?' || body[0] === '!') continue;
    if (body[0] === '/') { if (stack.length > 1) stack.pop(); continue; }
    const name = /^[^\s/>]+/.exec(body)?.[0];
    if (!name) continue;
    const attrs = {};
    for (const a of body.slice(name.length).matchAll(/([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = ent(a[2] ?? a[3]);
    const node = { name, attrs, children: [], text: '' };
    stack[stack.length - 1].children.push(node);
    if (!body.endsWith('/')) stack.push(node);
  }
  return root;
}
const local = n => n.replace(/^.*:/, '');
export const kids = (node, name) => (node?.children || []).filter(c => local(c.name) === name);
export const kid = (node, name) => kids(node, name)[0] || null;
export function findAll(node, name, out = []) {
  for (const c of node?.children || []) { if (local(c.name) === name) out.push(c); findAll(c, name, out); }
  return out;
}
export const find = (node, name) => findAll(node, name)[0] || null;
