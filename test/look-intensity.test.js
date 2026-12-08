import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync('public/look/app.js', 'utf8');
const helpers = source.slice(source.indexOf('  // Swatches may fall back'), source.indexOf('  const connect ='));
const panel = () => {
  const Q = { show: { seq: 1, fixtures: { dimmer: { params: ['intensity'] }, emitter: { params: ['red'] } } } };
  const element = (tag, attrs = {}, text = '') => ({
    tag, attrs, dataset: {}, children: [text],
    replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children); },
  });
  const sent = [];
  return new Function('Q', 'h', 'sent', `${helpers}
    ws = { readyState: 1, send: message => sent.push(JSON.parse(message)) };
    return { Q, receiveLevels, setShow, resetLevels };`)(Q, element, sent);
};
const frame = (stage, spaces) => ({ stage, spaces: Object.fromEntries(Object.entries(spaces).map(([id, i]) => [id, { i }])) });

test('direction requires two distinct numeric intensity values; zero is a value', () => {
  const { Q } = panel();
  for (const [before, now, expected] of [[0, 40, 'up'], [40, 0, 'down'], [40, 40, ''],
    [undefined, 40, ''], [40, null, ''], [NaN, 0, ''], [0, Infinity, ''], ['0', 40, '']]) {
    assert.equal(Q.intensityDirection(before, now), expected);
  }
  assert.ok(Q.hasIntensity('dimmer'));
  assert.equal(Q.hasIntensity('emitter'), false);
});

test('live samples are compared only within the current subscription and show', () => {
  const { Q, receiveLevels, setShow, resetLevels } = panel();
  Q.wantLevels(['studio'], true);
  assert.equal(receiveLevels(frame(false, { studio: [12] })), false, 'ignore a late Program frame on Stage');
  assert.equal(receiveLevels(frame(true, { studio: [20] })), true);
  assert.deepEqual(Q.priorLevels, {});
  Q.wantLevels(['studio'], true);
  receiveLevels(frame(true, { studio: [40] }));
  assert.equal(Q.intensityDirection(Q.priorLevels.studio.i[0], Q.levels.studio.i[0]), 'up');
  receiveLevels(frame(true, { studio: [40] }));
  assert.equal(Q.intensityDirection(Q.priorLevels.studio.i[0], Q.levels.studio.i[0]), '');

  Q.wantLevels(['studio'], false);
  assert.deepEqual(Q.levels, {});
  assert.equal(receiveLevels(frame(true, { studio: [60] })), false);
  receiveLevels(frame(false, { studio: [0] }));
  assert.deepEqual(Q.priorLevels, {});

  Q.wantLevels(['other'], false);
  assert.equal(receiveLevels(frame(false, { studio: [10] })), false, 'ignore an obsolete space');
  receiveLevels(frame(false, { other: [20] }));
  assert.deepEqual(Q.priorLevels, {});
  setShow({ ...Q.show, seq: 2 });
  assert.deepEqual(Q.levels, {}, 'fixture order may change with the show');
  receiveLevels(frame(false, { other: [35] }));
  resetLevels();
  receiveLevels(frame(false, { other: [5] }));
  assert.deepEqual(Q.priorLevels, {}, 'first frame after a disconnect is cold');
});

test('readouts expose an arrow and screen-reader direction, clearing both when neutral', () => {
  const { Q } = panel();
  const readout = { dataset: {}, replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); } };
  Q.paintIntensity(readout, '0%', 'down');
  assert.equal(readout.dataset.intensityDirection, 'down');
  assert.deepEqual(readout.children.map(child => child.children?.[0] ?? child), ['0%', ' ↓', ', Intensity falling']);
  assert.equal(readout.children[1].attrs['aria-hidden'], 'true');
  Q.paintIntensity(readout, '0%', '');
  assert.equal(readout.dataset.intensityDirection, undefined);
  assert.deepEqual(readout.children, ['0%']);
});
