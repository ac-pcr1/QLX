// The VIEWER's footcandle maths (public/viewer/fc.js): published points reproduce, dimming laws, cosine, type match.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typeFor, prepare, fcAt, rampRGB, TYPES } from '../public/viewer/fc.js';

const V = (x, y, z) => ({ x, y, z });
const one = (type, level = 100, extra = {}) => prepare([{ id: 'a', pos: V(0, 10, 0), target: V(0, 0, 0), type, level, colour: '#ffffff', ...extra }], extra);

test('fc: on-axis readings match the published figures', () => {
  // Cineo Quantum Studio: 146 fc at 10 ft. Area 48 Soft: 36 fc at 10 ft. Force V+ 36 deg: 2589 lx at 3 m.
  assert.equal(Math.round(fcAt(one('Cineo_Quantum_Studio_RGBK+-G'), 0, 0, 0, 0, 1, 0)), 146);
  assert.equal(Math.round(fcAt(one('Area_48_Soft_8B'), 0, 0, 0, 0, 1, 0)), 36);
  const fv = prepare([{ id: 'f', pos: V(0, 3 * 3.28084, 0), target: V(0, 0, 0), type: 'Force_V_8B', level: 100, colour: '#ffffff' }]);
  assert.ok(Math.abs(fcAt(fv, 0, 0, 0, 0, 1, 0) * 10.764 - 2589) < 30);
});

test('fc: dimming law, colour, cosine and the back of the surface', () => {
  const full = fcAt(one('Area_48_Soft_8B'), 0, 0, 0, 0, 1, 0);
  assert.ok(Math.abs(fcAt(one('Area_48_Soft_8B', 20), 0, 0, 0, 0, 1, 0) - full * 0.2) < 1e-9);
  assert.ok(Math.abs(fcAt(one('Area_48_Soft_8B', 20, { curve: 'square' }), 0, 0, 0, 0, 1, 0) - full * 0.04) < 1e-9);
  assert.ok(Math.abs(fcAt(one('Area_48_Soft_8B', 100, { cal: 2 }), 0, 0, 0, 0, 1, 0) - full * 2) < 1e-9);
  assert.ok(fcAt(one('Area_48_Soft_8B', 100, { colour: '#0000ff' }), 0, 0, 0, 0, 1, 0) < full * 0.1);
  // a vertical plane under the fixture gets nothing; one facing away gets nothing
  assert.equal(fcAt(one('Area_48_Soft_8B'), 0, 0, 0, 1, 0, 0), 0);
  assert.equal(fcAt(one('Area_48_Soft_8B'), 0, 0, 0, 0, -1, 0), 0);
  // 45 deg tilt of the surface: cos 45
  const t = fcAt(one('Area_48_Soft_8B'), 0, 0, 0, Math.SQRT1_2, Math.SQRT1_2, 0);
  assert.ok(Math.abs(t - full * Math.SQRT1_2) < 1e-6);
  // off: nothing lit
  assert.equal(one('Area_48_Soft_8B', 0).length, 0);
});

test('fc: a spot falls to half at half the beam angle and to a tenth at half the field angle', () => {
  const lit = one('ColorSrc_SPOT_RGB'), t = typeFor('ColorSrc_SPOT_RGB');
  const at = deg => { const r = deg * Math.PI / 180, d = 10 / Math.cos(r), x = 10 * Math.tan(r);
    // a surface facing the fixture, so only the beam shape and the distance count
    return fcAt(lit, x, 0, 0, -Math.sin(r), Math.cos(r), 0) * d * d; };
  assert.ok(Math.abs(at(t.beam / 2) / at(0) - 0.5) < 0.01);
  assert.ok(Math.abs(at(t.field / 2) / at(0) - 0.1) < 0.01);
});

test('fc: every Studio 1 fixture type has an entry; ramp ends', () => {
  for (const n of ['Area_48_Soft_8B', 'Cineo_Quantum_Studio_RGBK+-G', 'Force_V_8B', 'PL_1_8B', 'S4_LED_Lustr+_HSIC', 'MavX', '_1X1_Bicolor',
    'ColorSrc_SPOT_RGB', 'Miro_Cube_4C_8B', 'Dimmer', 'Source_4_LED_Series_3_DLght_HDR_Studio', 'eos.cineo_quantum_studio_rgbk_g', 'eos.dimmer'])
    assert.notEqual(typeFor(n).key, 'unknown', n);
  assert.equal(typeFor('Source_4_LED_Series_3_DLght_HDR_Studio').key, 'etc-s4-led-s3-daylight');
  assert.equal(typeFor('S4_LED_Lustr+_HSIC').key, 'etc-s4-led-lustr');
  assert.equal(typeFor('nothing').key, 'unknown');
  assert.equal(new Set(TYPES.map(t => t.key)).size, TYPES.length);
  for (const t of TYPES) if (t.src) assert.match(t.src, /^https:\/\//);
  assert.deepEqual(rampRGB(-1), [10, 14, 40]); assert.deepEqual(rampRGB(500), [255, 255, 255]);
});
