// QLX look engine: OSC in (milestone 4). One address carries the command line, so OSC speaks the same typed
// commands as the CLI and the web UI:
//   /qlx/cmd  "TAKE LOOK DAY"            a command line, run as RUN (MANUAL) in the show's first space
//   /qlx/cmd  "interview" "GM 50"        the same, in that space
//   /qlx/cmd/edit ...                    typed into the PROGRAMMER instead
//   /qlx/fire "day"   /qlx/overlay "goal" 1|0   /qlx/fx "win" 1|0   /qlx/release "interview"|"all"
//   /qlx/bus "cyc-pulse" 1|0   /qlx/fxgm "interview" 50   /qlx/busoff "interview"|"all"
//   /qlx/back "interview"   /qlx/safe "interview" 1|0   /qlx/gm "interview" 50   /qlx/onair "interview" 1|0
// A bundle is unpacked and each message run in order. Pure JavaScript: Buffer only (Node's global).

const pad4 = n => (n + 3) & ~3;

function readString(buf, at) {
  let end = at;
  while (end < buf.length && buf[end] !== 0) end++;
  if (end >= buf.length) throw new Error('OSC string not terminated');
  return [buf.toString('utf8', at, end), pad4(end + 1)];
}

// Decode a packet into a list of { address, args }.
export function decodeOsc(buf) {
  if (!buf.length) return [];
  if (buf.toString('latin1', 0, 8) === '#bundle\0') {
    const out = [];
    let at = 16;
    while (at + 4 <= buf.length) {
      const n = buf.readInt32BE(at); at += 4;
      if (n <= 0 || at + n > buf.length) throw new Error('bad OSC bundle element');
      out.push(...decodeOsc(buf.subarray(at, at + n)));
      at += n;
    }
    return out;
  }
  let [address, at] = readString(buf, 0);
  if (!address.startsWith('/')) throw new Error('not an OSC message');
  const args = [];
  if (at < buf.length) {
    let tags; [tags, at] = readString(buf, at);
    for (const t of tags.slice(1)) {
      if (t === 's') { let s; [s, at] = readString(buf, at); args.push(s); }
      else if (t === 'i') { args.push(buf.readInt32BE(at)); at += 4; }
      else if (t === 'f') { args.push(buf.readFloatBE(at)); at += 4; }
      else if (t === 'd') { args.push(buf.readDoubleBE(at)); at += 8; }
      else if (t === 'T') args.push(true);
      else if (t === 'F') args.push(false);
      else if (t === 'N') args.push(null);
      else throw new Error(`OSC type "${t}" not supported`);
    }
  }
  return [{ address, args }];
}

// Encode one message (tests, and a reply if ever wanted). Strings, integers and floats.
export function encodeOsc(address, args = []) {
  const str = s => { const b = Buffer.from(String(s) + '\0', 'utf8'); return Buffer.concat([b, Buffer.alloc(pad4(b.length) - b.length)]); };
  const parts = [str(address), str(',' + args.map(a => (typeof a === 'string' ? 's' : Number.isInteger(a) ? 'i' : 'f')).join(''))];
  for (const a of args) {
    if (typeof a === 'string') parts.push(str(a));
    else { const b = Buffer.alloc(4); Number.isInteger(a) ? b.writeInt32BE(a) : b.writeFloatBE(a); parts.push(b); }
  }
  return Buffer.concat(parts);
}

const truthy = v => (v == null ? true : typeof v === 'string' ? !/^(0|off|false|no)$/i.test(v) : !!v);

// One OSC message to what it asks for: { line, space?, mode } for a command line, { cmd } for a direct command,
// or { error }.
export function oscRequest(msg) {
  const a = msg.args;
  const parts = msg.address.toLowerCase().split('/').filter(Boolean);
  if (parts[0] !== 'qlx') return { error: `NOT A QLX ADDRESS ${msg.address}` };
  const verb = parts[1];
  if (verb === 'cmd') {
    const mode = parts[2] === 'edit' ? 'edit' : 'run';
    const strs = a.map(String);
    if (!strs.length) return { error: 'NO COMMAND LINE' };
    return strs.length > 1 ? { line: strs.slice(1).join(' '), space: strs[0], mode } : { line: strs[0], mode };
  }
  const s0 = a[0] != null ? String(a[0]) : null;
  switch (verb) {
    case 'fire': return s0 ? { cmd: { op: 'fire', look: s0, ...(a[1] != null ? { fade: +a[1] } : {}) } } : { error: 'WHICH LOOK?' };
    case 'overlay': return s0 ? { cmd: { op: 'overlay', overlay: s0, on: truthy(a[1]) } } : { error: 'WHICH OVERLAY?' };
    case 'fx': return s0 ? { cmd: { op: 'fx', fx: s0, on: truthy(a[1]) } } : { error: 'WHICH FX?' };
    case 'bus': return s0 ? { cmd: { op: 'bus', recipe: s0, on: truthy(a[1]) } } : { error: 'WHICH BUS RECIPE?' };
    case 'busoff': return { cmd: { op: 'bus', space: s0 || 'all', recipe: 'all', on: false } };
    case 'fxgm': return a.length >= 2 ? { cmd: { op: 'fxgm', space: s0, level: +a[1] } } : { error: 'FXGM NEEDS SPACE AND LEVEL' };
    case 'release': return { cmd: { op: 'release', space: s0 || 'all' } };
    case 'back': return { cmd: { op: 'back', space: s0 || 'all' } };
    case 'safe': return { cmd: { op: 'panic', space: s0 || 'all', on: truthy(a[1]) } };
    case 'onair': return { cmd: { op: 'onair', space: s0 || 'all', on: truthy(a[1]) } };
    case 'gm': return a.length >= 2 ? { cmd: { op: 'gm', space: s0, level: +a[1] } } : { error: 'GM NEEDS SPACE AND LEVEL' };
  }
  return { error: `UNKNOWN OSC ${msg.address}` };
}
