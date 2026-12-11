// QLX app settings (TOOLS > SETTINGS > APP): defaults, reading the file, and edits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { APP_SETTINGS, appSettingDefaults, appSettingsFrom, appSettingsEdit } from '../src/look/app-settings.js';

test('every setting has a default that passes its own check', () => {
  const defaults = appSettingDefaults();
  assert.deepEqual(Object.keys(defaults), Object.keys(APP_SETTINGS));
  assert.deepEqual(appSettingsFrom(defaults), defaults);
});

test('reading the file keeps good values and drops unknown or out-of-range ones', () => {
  const defaults = appSettingDefaults();
  assert.deepEqual(appSettingsFrom(null), defaults);
  assert.deepEqual(appSettingsFrom([1, 2]), defaults);
  assert.deepEqual(appSettingsFrom({ cmdChips: false, chipPrefix: 22.6, popupOpacity: 10, wheelFine: 'yes', extra: 1 }),
    { ...defaults, cmdChips: false, chipPrefix: 23 });
});

test('an edit is all or nothing, null resets, and the message names what changed', () => {
  const start = appSettingDefaults();
  const r = appSettingsEdit(start, { popupOpacity: 85, cmdChips: false });
  assert.equal(r.ok, true);
  assert.equal(r.settings.popupOpacity, 85);
  assert.equal(r.settings.cmdChips, false);
  assert.equal(r.message, 'APP SETTINGS · POPUP OPACITY, COMMAND CHIPS');
  assert.equal(appSettingsEdit(r.settings, { popupOpacity: null }).settings.popupOpacity, 100);
  for (const [patch, message] of [
    [{}, 'NOTHING TO SET'],
    [null, 'NOTHING TO SET'],
    [{ nope: 1 }, 'NO SETTING NOPE'],
    [{ popupOpacity: 40 }, 'POPUP OPACITY 50–100'],
    [{ chipPrefix: 'abc' }, 'CHIP PREFIX FADE MUST BE A NUMBER'],
    [{ chipPrefix: true }, 'CHIP PREFIX FADE MUST BE A NUMBER'],
    [{ cmdChips: 1 }, 'COMMAND CHIPS MUST BE ON OR OFF'],
    [{ popupOpacity: 80, cmdChips: 'no' }, 'COMMAND CHIPS MUST BE ON OR OFF'],
  ]) {
    const bad = appSettingsEdit(start, patch);
    assert.equal(bad.ok, false, JSON.stringify(patch));
    assert.equal(bad.message, message);
  }
});
