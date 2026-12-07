// Look engine sACN unicast to several receivers: --unicast=ip[,ip@universes]
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SacnOutput, parseUnicast } from '../src/look/output.js';

test('parseUnicast: one IP, a list, universes after @', () => {
  assert.equal(parseUnicast(null), null);
  assert.equal(parseUnicast(''), null);
  assert.deepEqual(parseUnicast('10.0.0.5'), [{ ip: '10.0.0.5', universes: null }]);
  const t = parseUnicast('10.0.0.5, 10.0.0.6@3,10.0.0.7@4-6+9');
  assert.equal(t.length, 3);
  assert.equal(t[1].ip, '10.0.0.6'); assert.deepEqual([...t[1].universes], [3]);
  assert.deepEqual([...t[2].universes], [4, 5, 6, 9]);
});

test('parseUnicast refuses typos', () => {
  for (const bad of ['10.0.0', '10.0.0.256', 'node1', '10.0.0.5@', '10.0.0.5@0', '10.0.0.5@6-4', '10.0.0.5@1@2', '10.0.0.5@x'])
    assert.throws(() => parseUnicast(bad), /--unicast/, bad);
});

function rig(unicast) {
  const show = {
    output: { sourceName: 'test', rateHz: 40 },
    spaces: {
      a: { id: 'a', sync: 7, universes: { 1: { priority: 100 }, 2: { priority: 100 } } },
      b: { id: 'b', universes: { 3: { priority: 100 } } },
    },
  };
  const sent = [];
  const socket = { send: (buf, port, ip, cb) => { sent.push({ ip, universe: buf.length > 120 ? buf.readUInt16BE(113) : null, sync: buf.length <= 120 }); cb?.(); }, close() {} };
  const frame = () => ({ a: { 1: new Uint8Array(512), 2: new Uint8Array(512) }, b: { 3: new Uint8Array(512) } });
  return { out: new SacnOutput({ show, frame, unicast, socket }), sent };
}

test('each universe goes to every target that takes it, sync to targets of that space', () => {
  const { out, sent } = rig('10.0.0.1,10.0.0.2@1+2,10.0.0.3@3');
  out.tick();
  const by = ip => sent.filter(p => p.ip === ip);
  assert.deepEqual(by('10.0.0.1').filter(p => !p.sync).map(p => p.universe).sort(), [1, 2, 3]);
  assert.deepEqual(by('10.0.0.2').filter(p => !p.sync).map(p => p.universe).sort(), [1, 2]);
  assert.deepEqual(by('10.0.0.3').filter(p => !p.sync).map(p => p.universe), [3]);
  assert.equal(by('10.0.0.2').filter(p => p.sync).length, 1, 'space a sync goes to its target');
  assert.equal(by('10.0.0.3').filter(p => p.sync).length, 0, 'no sync to a target without space a');
  assert.deepEqual(out.unsent(), []);
});

test('a universe no unicast target gets stays on multicast', () => {
  const { out, sent } = rig('10.0.0.2@1');
  assert.deepEqual(out.unsent(), [2, 3]);
  out.tick();
  const data = sent.filter(p => !p.sync);
  assert.deepEqual(data.filter(p => p.ip === '10.0.0.2').map(p => p.universe), [1]);
  assert.deepEqual(data.filter(p => p.ip.startsWith('239.255.')).map(p => p.universe).sort(), [2, 3]);
  assert.ok(!data.some(p => p.universe === 1 && p.ip.startsWith('239.')), 'universe 1 is unicast only');
  assert.equal(sent.filter(p => p.sync && p.ip.startsWith('239.')).length, 1, 'space a sync also multicast, for universe 2');
});

test('no --unicast: everything multicast', () => {
  const { out, sent } = rig(null);
  out.tick();
  assert.ok(sent.every(p => p.ip.startsWith('239.255.')));
  assert.deepEqual(out.unsent(), []);
});
