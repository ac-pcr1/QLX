// Execute the original Phase 2 modules, not a copied implementation or Rust goldens.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [reference, temporaryRoot, readRust] = process.argv.slice(2);
const original = name => import(pathToFileURL(resolve(reference, 'src/look', name)));
const { profileDraftIssues, editableSlots } = await original('profile-drafts.js');
const { profileRevisions, profileBase } = await original('profile-revisions.js');
if (readRust) {
  process.stdout.write(JSON.stringify(profileRevisions(resolve(temporaryRoot, 'rust.profile-drafts.json')).get(readRust)));
  process.exit(0);
}
const examples = new URL('../../examples/', import.meta.url);
const shows = readdirSync(examples).filter(file => file.endsWith('.qlx.json')).sort()
  .map(file => JSON.parse(readFileSync(new URL(file, examples), 'utf8')));
const film = JSON.parse(readFileSync(new URL('film-set.qlx.json', examples), 'utf8'));
const active = film.profiles;
const { profile: filmId, mode } = film.fixtures.key;
const edit = structuredClone(active[filmId]);
edit.name += ' · editor draft';
editableSlots(edit.modes[mode])[1].home = 4200;

const native = { name: 'New desk', modes: { standard: { footprint: 3, slots: [
  { param: 'intensity', ch: 1, bits: 16 },
  { param: 'cct', ch: 3, min: 2700, max: 6500, home: 4400 },
] } } };
const invalid = structuredClone(native);
invalid.modes.standard.slots[0].fine = 3;
const legacy = { name: '', modes: { '!legacy': { footprint: 1, slots: [{ param: 'zoom', ch: 1, min: 10, home: 4 }] } } };
const legacyChanged = structuredClone(legacy);
legacyChanged.modes['!legacy'].slots[0].home = 5;

const validations = shows.flatMap(show =>
  Object.entries(show.profiles).filter(([id]) => !id.startsWith('_'))
    .map(([id, profile]) => ({ id, profile, active: profile })));
validations.push(
  { id: 'legacy+id', profile: legacy, active: legacy },
  { id: 'legacy+id', profile: legacyChanged, active: legacy },
  { id: 'Constructor', profile: native, active: null },
  { id: 'desk', profile: { ...native, name: '🎬'.repeat(61) }, active: null },
  { id: 'desk', profile: { name: 'New', modes: [] }, active: null },
  { id: 'desk', profile: { name: 'New', modes: { '': null, prototype: { slots: [] } } }, active: null },
  { id: 'desk', profile: null, active: null },
  { id: 'desk', profile: invalid, active: null },
);
for (const item of validations) item.expected = profileDraftIssues(item.id, item.profile, item.active);

const file = resolve(temporaryRoot, 'js.profile-drafts.json');
const store = () => profileRevisions(file);
const base = profileBase(active[filmId]);
const requests = [
  { profile: native, base: null, expected: null },
  { id: 'desk+new', profile: native, base: null, expected: null },
  { id: 'desk.new', profile: native, base: null },
  { id: 'desk.new', profile: native, base: null, expected: null },
  { id: 'desk.new', profile: native, base: null, expected: null },
  { id: 'desk.new', profile: invalid, base: null, expected: null },
  { id: filmId, profile: edit, base: null, expected: null },
  { id: filmId, profile: edit, base, expected: null },
];
const stable = data => {
  const omit = ({ revision, at, ...rest }) => rest;
  if (data.draft) return { ...data, draft: omit(data.draft) };
  if (data.drafts) return { ...data, drafts: Object.fromEntries(Object.entries(data.drafts)
    .map(([id, draft]) => [id, omit(draft)])) };
  return data;
};
const before = stable(store().list(active));
const results = requests.map(request => stable(store().save(active, request)));
const after = stable(store().list(active));
writeFileSync(resolve(temporaryRoot, 'bad.profile-drafts.json'), '"corrupt"');
const bad = profileRevisions(resolve(temporaryRoot, 'bad.profile-drafts.json'));
const hashCases = [null, { a: 1, b: -0 }, JSON.parse('{"later":1e21,"2":3,"1":1e-7,"01":1e-6,"4294967295":"K"}')];
process.stdout.write(JSON.stringify({
  active, validations, filmId, mode, edit, requests, results, before, after,
  badList: bad.list(active), badSave: bad.save(active, requests.at(-1)),
  hashes: hashCases.map(value => [value, profileBase(value)]),
}));
