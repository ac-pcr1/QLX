// QLX app settings: the panel defaults every tablet shares (TOOLS > SETTINGS > APP). Kept beside the show as
// <show>.settings.json and changed only behind the Setup PIN. A tablet's own USER settings win over these.
// Pure JavaScript, no Node imports.
export const APP_SETTINGS = {
  cmdChips: { type: 'bool', default: true, label: 'COMMAND CHIPS' },
  chipPrefix: { type: 'int', min: 15, max: 100, default: 40, label: 'CHIP PREFIX FADE' },
  popupOpacity: { type: 'int', min: 50, max: 100, default: 100, label: 'POPUP OPACITY' },
  wheelFine: { type: 'bool', default: false, label: 'LEVEL WHEEL FINE' },
  cmdPanel: { type: 'bool', default: false, label: 'COMMAND DETAILS' },
};

export const appSettingDefaults = () => Object.fromEntries(Object.entries(APP_SETTINGS).map(([k, d]) => [k, d.default]));

// One value checked against its definition: { ok, value } or { ok: false, message }.
function checkValue(key, value) {
  const d = APP_SETTINGS[key];
  if (!d) return { ok: false, message: `NO SETTING ${String(key).toUpperCase()}` };
  if (d.type === 'bool') return typeof value === 'boolean' ? { ok: true, value } : { ok: false, message: `${d.label} MUST BE ON OR OFF` };
  const n = Number(value);
  if (typeof value === 'boolean' || value === '' || !Number.isFinite(n)) return { ok: false, message: `${d.label} MUST BE A NUMBER` };
  const rounded = Math.round(n);
  if (rounded < d.min || rounded > d.max) return { ok: false, message: `${d.label} ${d.min}–${d.max}` };
  return { ok: true, value: rounded };
}

// The settings file as read from disk: anything unknown or out of range falls back to the default.
export function appSettingsFrom(raw) {
  const out = appSettingDefaults();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of Object.keys(APP_SETTINGS)) {
    if (!Object.hasOwn(raw, key)) continue;
    const r = checkValue(key, raw[key]);
    if (r.ok) out[key] = r.value;
  }
  return out;
}

// A change from SETTINGS > APP: { key: value } entries, null puts a key back to its default. All or nothing.
export function appSettingsEdit(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length) return { ok: false, message: 'NOTHING TO SET' };
  const next = { ...appSettingsFrom(current) };
  const changed = [];
  for (const [key, value] of Object.entries(patch)) {
    if (!APP_SETTINGS[key]) return { ok: false, message: `NO SETTING ${String(key).toUpperCase()}` };
    if (value === null) { next[key] = APP_SETTINGS[key].default; changed.push(APP_SETTINGS[key].label); continue; }
    const r = checkValue(key, value);
    if (!r.ok) return r;
    next[key] = r.value;
    changed.push(APP_SETTINGS[key].label);
  }
  return { ok: true, settings: next, message: `APP SETTINGS · ${changed.join(', ')}` };
}
