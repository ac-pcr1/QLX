// The trigger log on disk: rolling, reading back the newest entries, and CSV for a spreadsheet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTriggerLog, logCsv, LOG_CSV_COLUMNS } from '../src/look/log-file.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-logfile-'));
const entry = n => ({ at: 1_700_000_000_000 + n, input: `IN ${n}`, by: 'panel', cmd: null, ok: true, message: `M ${n}` });

test('rolls past maxBytes, keeps `keep` old files, and reads oldest first', () => {
  const file = path.join(tmp, 'roll.log.jsonl');
  const log = openTriggerLog(file, { maxBytes: 400, keep: 2 });
  for (let n = 0; n < 40; n++) log.write(entry(n));
  assert.ok(fs.existsSync(`${file}.1`) && fs.existsSync(`${file}.2`));
  assert.equal(fs.existsSync(`${file}.3`), false);
  for (const f of [file, `${file}.1`, `${file}.2`]) assert.ok(fs.statSync(f).size <= 400, f);
  const all = log.all();
  assert.equal(all.at(-1).input, 'IN 39');
  assert.deepEqual(all.map(e => e.at), [...all.map(e => e.at)].sort((a, b) => a - b));
  assert.equal(typeof all[0].at, 'number');
});

test('tail reaches into rolled files and survives a reopen', () => {
  const file = path.join(tmp, 'tail.log.jsonl');
  const log = openTriggerLog(file, { maxBytes: 300, keep: 3 });
  for (let n = 0; n < 12; n++) log.write(entry(n));
  const again = openTriggerLog(file, { maxBytes: 300, keep: 3 });
  assert.deepEqual(again.tail(5).map(e => e.input), ['IN 7', 'IN 8', 'IN 9', 'IN 10', 'IN 11']);
});

test('a log bigger than maxBytes (written before rolling) is rolled at open and read from its end only', () => {
  const file = path.join(tmp, 'big.log.jsonl');
  fs.writeFileSync(file, Array.from({ length: 200 }, (_, n) => JSON.stringify({ ...entry(n), at: new Date(entry(n).at).toISOString() })).join('\n') + '\nnot json\n');
  const log = openTriggerLog(file, { maxBytes: 1000, keep: 1 });
  assert.equal(fs.existsSync(file), false);
  const tail = log.tail(500);
  assert.ok(tail.length > 0 && tail.length < 200);
  assert.equal(tail.at(-1).input, 'IN 199');
});

test('CSV: header, who fields, quoting and formula cells made inert', () => {
  const csv = logCsv([
    { at: 0, input: 'PANEL "TAKE"', by: 'panel', line: 'TAKE LOOK day', message: 'OK, done', ok: true, space: 'interview',
      who: { operator: 'LX1', ip: '10.0.0.5', mode: 'run', setup: true, device: 'Mozilla' } },
    { at: 0, input: '=HYPERLINK("x")', by: 'osc', line: '', message: '-1', ok: false, space: null },
  ]);
  const lines = csv.replace(/^\ufeff/, '').trim().split('\r\n');
  assert.equal(lines[0], LOG_CSV_COLUMNS.join(','));
  assert.equal(lines[1], '1970-01-01T00:00:00.000Z,"PANEL ""TAKE""",panel,TAKE LOOK day,"OK, done",yes,interview,LX1,10.0.0.5,run,yes,Mozilla');
  assert.ok(lines[2].startsWith(`1970-01-01T00:00:00.000Z,"'=HYPERLINK(""x"")",osc,,'-1,no,`));
});
