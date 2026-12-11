// The command line's DOES panel: what a parsed line will do, in one short line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadShowFile } from '../src/look/showfile.js';
import { parse } from '../src/look/cli/parse.js';
import { previewLine, fixtureCount, needsSecondEnter } from '../src/look/cli/preview.js';

const { show } = loadShowFile('examples/sample-show.qlx.json');
const ctx = { space: 'interview', mode: 'edit', selection: [], open: null };
const say = (line, c = ctx) => previewLine(show, parse(line, c, show));

test('levels name the fixture count, the values, the layer and the time', () => {
  assert.equal(say('CH 1 THRU 4 AT 50'), '2 FIXTURES · INTENSITY 50% · PROGRAMMER');
  assert.equal(say('GROUP keys AT +10 TIME 3'), `${fixtureCount(show, ['group:keys'])} FIXTURES · INTENSITY +10 · PROGRAMMER · 3s`);
  assert.equal(say('AT 40', { ...ctx, mode: 'run', selection: ['fix:key-l'] }), '1 FIXTURE · INTENSITY 40% · MANUAL');
});

test('a selection alone, playback and safety say where and what', () => {
  assert.equal(say('CH 1 THRU 4'), 'SELECT 2 FIXTURES');
  assert.match(say('TAKE LOOK day'), /^INTERVIEW → DAY$/);
  assert.match(say('RELEASE'), /^INTERVIEW → HOME/);
  assert.match(say('ONAIR'), /^ON AIR ON · INTERVIEW/);
  assert.match(say('SAFE ALL OFF'), /^SAFE OFF · ALL SPACES$/);
  assert.equal(say('CLEAR'), 'EMPTY PROGRAMMER · INTERVIEW');
  assert.equal(say('RECORD LOOK x'), 'RECORD LOOK X');
});

test('AT with no level takes fixtures out and needs a second Enter on the panel', () => {
  const second = (line, c = ctx) => needsSecondEnter(parse(line, c, show));
  assert.equal(say('GROUP keys AT'), `TAKE ${fixtureCount(show, ['group:keys'])} FIXTURES OUT OF PROGRAMMER`);
  for (const line of ['GROUP keys AT', 'GROUP keys AT TIME 3']) assert.equal(second(line), true, line);
  assert.equal(second('AT', { ...ctx, selection: ['group:keys'] }), true);
  for (const line of ['GROUP keys AT 50', 'GROUP keys FULL', 'CLEAR', 'CLEAR PROGRAMMER', 'GROUP keys', 'GROUP keys AT 120', '']) {
    assert.equal(second(line), false, line);
  }
});

test('nothing to say for an empty, unfinished, wrong or help line', () => {
  for (const line of ['', 'TAKE', 'GROUP keys AT 120', 'HELP']) assert.equal(say(line), '', line);
});
