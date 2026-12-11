// The trigger log on disk: <show>.log.jsonl, one entry a line, rolled to .1, .2 … when it passes maxBytes, so it
// never grows without end. The server reads the newest entries back at start (the Trigger Log survives a restart)
// and DIAGNOSTICS > EXPORT reads every file. Only the newest maxBytes of any one file is read, so a log written
// before rolling existed cannot stall a start.
import fs from 'node:fs';
import assert from 'node:assert/strict';

export const LOG_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_KEEP = 3;

const toLine = e => JSON.stringify({ ...e, at: new Date(e.at).toISOString() }) + '\n';
const fromLine = line => {
  try {
    const e = JSON.parse(line), at = Date.parse(e?.at);
    return Number.isFinite(at) ? { ...e, at } : null;
  } catch { return null; }
};

function readEntries(file, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size, start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift();   // a partial first line
    return lines.filter(Boolean).map(fromLine).filter(Boolean);
  } catch { return []; } finally { if (fd != null) fs.closeSync(fd); }
}

export function openTriggerLog(file, { maxBytes = LOG_MAX_BYTES, keep = LOG_KEEP, onError = () => {} } = {}) {
  assert.ok(typeof file === 'string' && file, 'log file path');
  assert.ok(maxBytes > 0 && Number.isInteger(keep) && keep >= 1, 'maxBytes > 0 and keep >= 1');
  const rolled = n => `${file}.${n}`;
  let size = 0;
  try { size = fs.statSync(file).size; } catch {}
  // A failed roll (a file held open elsewhere) still resets the count: keep appending, try again a file later.
  const roll = () => {
    size = 0;
    try {
      fs.rmSync(rolled(keep), { force: true });
      for (let n = keep - 1; n >= 1; n--) if (fs.existsSync(rolled(n))) fs.renameSync(rolled(n), rolled(n + 1));
      fs.renameSync(file, rolled(1));
    } catch (e) { onError(e); }
  };
  if (size > maxBytes) roll();
  return {
    file,
    write(e) {
      const line = toLine(e), bytes = Buffer.byteLength(line);
      if (size > 0 && size + bytes > maxBytes) roll();
      try { fs.appendFileSync(file, line); size += bytes; } catch (err) { onError(err); }
    },
    // Oldest first: the rolled files, then the live one.
    all() { return [...Array.from({ length: keep }, (_, i) => rolled(keep - i)), file].flatMap(f => readEntries(f, maxBytes)); },
    tail(n) {
      const out = readEntries(file, maxBytes);
      for (let k = 1; out.length < n && k <= keep; k++) out.unshift(...readEntries(rolled(k), maxBytes));
      return out.slice(-n);
    },
  };
}

// Trigger log rows as CSV for a spreadsheet. A cell that starts like a formula is quoted so it cannot run.
export const LOG_CSV_COLUMNS = ['time', 'input', 'from', 'command', 'result', 'ok', 'space', 'operator', 'ip', 'mode', 'setup', 'device'];
const csvCell = v => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function logCsv(rows) {
  const line = r => [new Date(r.at).toISOString(), r.input, r.by, r.line, r.message, r.ok ? 'yes' : 'no', r.space,
    r.who?.operator, r.who?.ip, r.who?.mode, r.who ? (r.who.setup ? 'yes' : 'no') : '', r.who?.device].map(csvCell).join(',');
  return '\ufeff' + [LOG_CSV_COLUMNS.join(','), ...rows.map(line)].join('\r\n') + '\r\n';
}
