// QLX look server (milestone 4): the panel's HTTP and WebSocket API, the Setup PIN, OSC, RossTalk CMD lines,
// Companion variables, help and the browser modules for the live command-line check.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';
import { encodeOsc, decodeOsc, oscRequest } from '../src/look/osc.js';
import { swatch, spaceSwatches } from '../src/look/swatch.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-m4-'));
const showFile = path.join(tmp, 'show.qlx.json');
fs.copyFileSync('examples/sample-show.qlx.json', showFile);
const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false, setupPin: '1234' });
const base = `http://127.0.0.1:${s.port}`;
test.after(() => s.close());

const get = async (p, headers = {}) => { const r = await fetch(base + p, { headers }); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }; };
const post = async (p, body, headers = {}) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };

test('panel pages and the show summary', async () => {
  for (const p of ['/', '/setup', '/status', '/look/app.js', '/look/look.css', '/look/check.js', '/v2/core.css']) assert.equal((await get(p)).status, 200, p);
  const { body } = await get('/api/look');
  assert.deepEqual(body.show.spaces.map(S => S.id), ['interview', 'flash1']);
  assert.ok(body.show.looks.day && body.state.spaces.interview);
});

test('shared top bar: tab pack assumes VIEWS visible; link diagnostics tucks when cramped', async () => {
  const app = (await get('/look/app.js')).body;
  assert.match(app, /const packChrome = \(\) => \{[\s\S]*?if \(viewsBtn\) viewsBtn\.hidden = false;\s*packPrefix\(\)/,
    'pack chrome with VIEWS shown so nav width is not measured too wide');
  assert.match(app, /const tabsFullyVisible = \(slack = 0\) =>/, 'reject partially clipped tab labels');
  assert.match(app, /LINK_BAR_HIDE_TOP|TAB_PACK_SLACK/, 'hysteresis avoids tuck/pack oscillation at width thresholds');
  assert.match(app, /const linkDiagnosticsTucked = \(\) => !linkChipInBar/, 'LINK · DIAGNOSTICS tucks when the bar needs space');
  assert.match(app, /\.\.\.\(linkDiagnosticsTucked\(\) \? \[linkDiagnosticsMenuItem\(\)\] : \[\]\)/,
    'TOOLS lists diagnostics when tucked');
});

test('Library exposes numbered items and readable programmed channels and FX steps', async () => {
  assert.equal((await get('/qlx-src/library-numbers.js')).status, 200);
  const { body: { show } } = await get('/api/look');
  for (const section of ['looks', 'overlays', 'fx']) for (const item of Object.values(show[section])) assert.ok(item.number > 0);
  const { body: detail } = await get('/api/library?kind=look&id=day');
  assert.equal(detail.seq, show.seq);
  assert.deepEqual(detail.channels.find(o => o.fixture === 'fill').params, [
    { name: 'intensity', value: 40, source: { kind: 'fixture', id: 'fill' } },
    { name: 'cct', value: 5600, source: { kind: 'fixture', id: 'fill' } },
  ]);
  const cct = detail.channels.find(o => o.fixture === 'key-l').params.find(p => p.name === 'cct');
  assert.deepEqual(cct, { name: 'cct', value: 5600, source: { kind: 'group', id: 'keys' }, palette: 'Key day',
    paletteRef: { id: 'key-day', number: null, kind: 'all' } });
  assert.ok((await get('/api/library?kind=fx&id=bg-wipe')).body.steps.length);
  assert.equal((await get('/api/library?kind=look&id=constructor')).body.ok, false);
});

test('Library reports the actual winning source per attribute, including palette misses and HTP', async t => {
  const sourceFile = path.join(tmp, 'sources.qlx.json');
  const raw = JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
  raw.presets['key-day'].number = 18;
  raw.presets['key-day'].gel = 'Test gel';
  raw.looks.day.set.talent = { intensity: 83 };
  raw.looks.day.set['key-l'] = { intensity: 0, cct: { preset: 'bg-blue' } }; // No CCT in this palette: keys still wins.
  raw.overlays.goal.set['bg-1'] = { intensity: 10, hue: 5 };
  raw.overlays.goal.set.bg.hue = 40;
  fs.writeFileSync(sourceFile, JSON.stringify(raw));
  const isolated = await startLookServer({ show: sourceFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0,
    sacn: false, tsl: false, quiet: true, log: false });
  t.after(() => isolated.close());
  const attrs = async (item, fixture) => {
    const body = await (await fetch(`http://127.0.0.1:${isolated.port}/api/library?${item}`)).json();
    return Object.fromEntries(body.channels.find(c => c.fixture === fixture).params.map(p => [p.name, p]));
  };
  const left = await attrs('kind=look&id=day', 'key-l');
  assert.deepEqual(left.intensity, { name: 'intensity', value: 0, source: { kind: 'fixture', id: 'key-l' } });
  assert.deepEqual(left.cct, { name: 'cct', value: 5600, source: { kind: 'group', id: 'keys' }, palette: 'Key day',
    paletteRef: { id: 'key-day', number: 18, kind: 'all', gel: 'Test gel' } });
  const right = await attrs('kind=look&id=day', 'key-r');
  assert.deepEqual(right.intensity, { name: 'intensity', value: 83, source: { kind: 'group', id: 'talent' } });
  const overlay = await attrs('kind=overlay&id=goal', 'bg-1');
  assert.deepEqual(overlay.intensity, { name: 'intensity', value: 100, source: { kind: 'group', id: 'bg' } });
  assert.deepEqual(overlay.hue, { name: 'hue', value: 5, source: { kind: 'fixture', id: 'bg-1' } });
  isolated.engine.exec({ op: 'overlay', space: 'interview', overlay: 'goal', on: true });
  assert.equal(isolated.engine.resolved().interview['bg-1'].intensity, 100, 'the Library reports the compiled HTP winner without changing output');
});

test('the panel command bar refuses stale contextual deletion and asks for on-air edits', async t => {
  const commandFile = path.join(tmp, 'channel-commands.qlx.json');
  fs.copyFileSync('examples/sample-show.qlx.json', commandFile);
  const isolated = await startLookServer({ show: commandFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0,
    sacn: false, tsl: false, quiet: true, log: false });
  t.after(() => isolated.close());
  const origin = `http://127.0.0.1:${isolated.port}`;
  const command = async fields => (await fetch(`${origin}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client: 'library', space: 'interview', mode: 'edit', ...fields }) })).json();
  const picked = await command({ line: 'LOOK day' });
  const snapshot = { expectedOpen: picked.bar.openRevision, expectedShow: (await (await fetch(`${origin}/api/look`)).json()).show.seq };
  await command({ line: 'LOOK night' });
  assert.match((await command({ line: 'DELETE CHANNEL 1', ...snapshot })).message, /TARGET CHANGED/);
  assert.equal((await command({ line: 'TAKE LOOK day' })).ok, true);
  assert.equal((await command({ line: 'ONAIR' })).ok, true);
  const fresh = await command({ line: 'LOOK day' });
  const current = { ...snapshot, expectedOpen: fresh.bar.openRevision };
  const removal = await command({ line: 'DELETE CHANNEL 1', ...current });
  assert.equal(removal.ask.answers[0].label, 'SAVE ON AIR');
  assert.ok(isolated.engine.show.looks.day.entries.some(p => p.f === 'key-l'));
  await command({ clear: 'open' });
  assert.match((await command({ answer: 0 })).message, /TARGET CHANGED/);
  const explicit = await command({ line: 'LOOK day CHANNEL key-l REMOVE' });
  assert.equal(explicit.ask.answers[0].label, 'SAVE ON AIR');
  assert.equal((await command({ answer: 0 })).ok, true);
  assert.ok(!isolated.engine.show.looks.day.entries.some(p => p.f === 'key-l'));
  assert.ok(isolated.engine.show.fixtures['key-l']);
});

test('Library Grid posts noun-only targets and saves selected stored intensities separately', async t => {
  const commandFile = path.join(tmp, 'library-grid-commands.qlx.json');
  fs.copyFileSync('examples/sample-show.qlx.json', commandFile);
  const isolated = await startLookServer({ show: commandFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0,
    sacn: false, tsl: false, quiet: true, log: false });
  t.after(() => isolated.close());
  const origin = `http://127.0.0.1:${isolated.port}`;
  const send = async (path, body) => (await fetch(`${origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body) })).json();
  const command = fields => send('/api/cmd', { client: 'library-grid', ...fields });
  const scope = async () => ({ expectedOpen: (await command({})).bar.openRevision,
    expectedShow: (await (await fetch(`${origin}/api/look`)).json()).show.seq });
  const selected = { kind: 'look', id: 'day', space: 'interview', fixtures: ['key-r', 'fill'] };
  const before = isolated.engine.doc;
  assert.equal((await command({ line: 'LOOK day' })).ok, true);
  const initial = await scope();
  assert.match((await command({ ...initial, expectedShow: -1, librarySelection: selected })).message, /TARGET CHANGED/);
  assert.match((await command({ ...initial, librarySelection: { ...selected, fixtures: ['key-r', 'work'] } })).message, /INVALID/);
  const posted = await command({ ...initial, librarySelection: selected });
  assert.deepEqual(posted.bar.targets, ['fix:key-r', 'fix:fill']);
  assert.equal(posted.bar.selection, 'FIX key-r + FIX fill');
  assert.equal(isolated.engine.doc, before);
  assert.deepEqual(isolated.engine.rt('interview').programmer, []);
  assert.equal((await command({ line: 'AT 37' })).ok, true);
  const programmer = isolated.engine.rt('interview').programmer.map(({ f, p, v }) => [f, p, v]);
  assert.deepEqual(programmer, [['key-r', 'intensity', 37], ['fill', 'intensity', 37]]);
  assert.equal(isolated.engine.doc, before);
  assert.equal(await send('/api/command', { cmd: { ...selected, op: 'lookchannels', level: 0, confirmOnAir: true } }).then(r => r.ok), false);
  await command({ line: 'TAKE LOOK day' });
  await command({ line: 'ONAIR' });
  const libraryChannels = { ...selected, level: 0, confirmOnAir: true };
  const ask = await command({ ...initial, libraryChannels });
  assert.equal(ask.ask.answers[0].label, 'SAVE ON AIR');
  await command({ clear: 'open' });
  assert.match((await command({ answer: 0 })).message, /TARGET CHANGED/);
  assert.equal(isolated.engine.doc, before);
  assert.match((await command({ ...initial, librarySelection: selected })).message, /TARGET CHANGED/);
  await command({ line: 'LOOK day' });
  assert.ok((await command({ ...await scope(), libraryChannels })).ask);
  assert.equal((await command({ answer: 0 })).ok, true);
  for (const fixture of selected.fixtures) assert.equal(isolated.engine.doc.looks.day.set[fixture].intensity, 0);
  assert.deepEqual(isolated.engine.rt('interview').programmer.map(({ f, p, v }) => [f, p, v]), programmer);
  assert.equal(isolated.engine.undoInfo().steps, 1);
  assert.equal((await command({ line: 'UNDO' })).ok, true);
  assert.deepEqual(isolated.engine.doc, before);
  assert.deepEqual((await command({ ...await scope(), librarySelection: { ...selected, fixtures: [] } })).bar.targets, []);
});

test('playback uses labeled purple FX and gold overlays without recoloring main looks', async () => {
  const run = (await get('/look/run.js')).body, css = (await get('/look/look.css')).body;
  assert.match(run, /sub overlay-controls[\s\S]*?'OVERLAYS '/);
  assert.match(run, /sub fx-controls[\s\S]*?'FX '/);
  assert.match(css, /\.board \.overlay-controls\{--layer-color:#e3ca72\}/);
  assert.match(css, /\.board \.fx-controls\{--layer-color:#c5aafb\}/);
  assert.match(css, /\.board \.sub \.run-layer\.on\{box-shadow:inset 4px 0 var\(--layer-color\)/);
  assert.match(css, /\.board \.fx-controls \.run-layer\.on \.fx-name::after\{content:' · LIVE'/, 'running FX marked LIVE at a glance');
  assert.match(run, /class: 'mini stop-fx'/);
  assert.match(run, /fx: 'all', on: false, cut: true/, 'panel STOP ALL FX cuts immediately');
  assert.match(css, /\.board \.fx-controls \.stop-fx\.armed\{/, 'STOP ALL FX arms when FX are live');
});

test('CLI says UNRECOGNIZED instead of BAD WORD for unknown tokens', async () => {
  const parse = (await get('/qlx-src/cli/parse.js')).body;
  assert.match(parse, /UNRECOGNIZED/);
  assert.doesNotMatch(parse, /BAD WORD/);
});

test('tablets and phones: the panel loads the touch styles and the phone view', async () => {
  for (const p of ['/look/touch.css', '/look/phone.js']) assert.equal((await get(p)).status, 200, p);
  const html = (await get('/')).body;
  assert.match(html, /interactive-widget=resizes-content/, 'Android shrinks the page for the on-screen keyboard');
  assert.ok(html.indexOf('/look/touch.css') > html.indexOf('/look/look.css'), 'touch.css after look.css');
  assert.ok(html.includes('/look/phone.js'));
  const css = (await get('/look/touch.css')).body;
  assert.match(css, /@media \(pointer:coarse\)\{\s*button,select,input[^{]*\{min-height:44px\}/, '44 px touch targets');
  assert.match(css, /#cmd\{bottom:var\(--kb,0px\)\}/, 'the command bar rides above the keyboard');
});

test('playback prioritizes shots over the compact status, channel preview and secondary controls', async () => {
  const css = (await get('/look/look.css')).body, run = (await get('/look/run.js')).body, app = (await get('/look/app.js')).body;
  assert.match(css, /\.boards\{display:grid;grid-template-columns:repeat\(auto-fit,/, 'auto-fit: one space fills the width');
  assert.match(css, /body\.full #(?:chrome|top),body\.full #cmd\{display:none\}/);
  assert.match(run, /FULL SCREEN/);
  assert.match(app, /Q\.setFull = /);
  assert.match(run, /parts\.bh, parts\.status, parts\.lk, parts\.go, channelPreview\(S\),\s*h\('div', \{ class: 'play-secondary' }, parts\.gm, parts\.ov, parts\.fx, parts\.bus, parts\.foot\)/);
  assert.match(run, /class: 'shot-status'[\s\S]*?'PROGRAM'[\s\S]*?'NEXT'/);
  assert.match(run, /'aria-current': onProgram[\s\S]*?'aria-pressed': String\(isQueued\)/);
  assert.match(run, /onProgram \? h\('span', \{ class: 'shot-badge program' \}, 'PGM'\)[\s\S]*?isQueued \? h\('span', \{ class: 'shot-badge next' \}, 'NEXT'\)/);
  assert.match(run, /class: 'channel-map'[\s\S]*?space\.fixtures\.map/);
  assert.match(run, /dataset\.intensityMisses/, 'hold UP/DOWN markers across equal level ticks');
  assert.match(css, /animation:intensity-pulse/, 'channel cells pulse instead of flicker');
  assert.match(css, /\.board \.gm input\{[^}]*max-width:min\(28rem,100%\)/, 'GM slider capped on widescreen');
  assert.match(css, /body\.full \.board \.lk\{grid-template-columns:repeat\(auto-fit,/);
  assert.match(css, /\.playpage \.board \[data-run\]\.running::before\{opacity:\.08\}/, 'subtle fade wash');
  assert.doesNotMatch(css, /body\.full \.board \.(bright|bleft)/, 'no boxed full-screen preview column');
});

test('playback blackout waits for confirmation before sending to the selected space', async () => {
  const run = (await get('/look/run.js')).body, css = (await get('/look/look.css')).body;
  assert.match(run, /if \(on && !await Q\.confirm\([^;\n]*'CONFIRM BLACKOUT'[^;\n]*\)\) return;[\s\S]*?Q\.send\(\{ op: 'blackout', space: space\.id, on \}\)/);
  assert.match(run, /Work lights stay on while WORK LIGHTS is active/);
  assert.match(run, /if \(boardPointer !== null\) \{ redrawAfterPress = true; return; \}/);
  assert.match(run, /beginBoardPress/);
  assert.match(run, /function paintBoard\(/);
  assert.match(run, /data-shot/);
  assert.match(run, /canPaint/);
  assert.match(run, /st\.blackout \? ' blackout' : ''/, 'board gets blackout class while active');
  assert.match(run, /!Q\.spaceState\(sid\)\.blackout/, 'BLACKOUT toggle reads live state (paintBoard does not rebuild)');
  assert.match(run, /BLACKOUT OFF/, 'armed blackout says OFF (tap to clear)');
  assert.match(css, /\.board\.blackout\{[^}]*repeating-linear-gradient/, 'BLACKOUT uses SAFE-style stripes, not a blocking veil');
  assert.doesNotMatch(css, /\.board\.blackout::after/, 'no full-board BLACKOUT watermark');
});

test('SETUP > SHOW: show-file bar groups OPEN SHOW and DOWNLOAD, and action bars stay on screen', async () => {
  const css = (await get('/look/look.css')).body, setup = (await get('/look/setup.js')).body, deck = (await get('/look/deck.js')).body;
  assert.match(setup, /showfile showfile-pinned/);
  assert.match(setup, /show-firstrun/);
  assert.match(setup, /class: 'panel showhelp/);
  assert.doesNotMatch(setup, /showfile-actions[\s\S]*Q\.demos\(\)/);
  assert.match(setup, /IMPORT · EXPORT/);
  assert.match(setup, /class: 'show-io'/);
  assert.match(setup, /'OPEN SHOW…'/);
  assert.match(setup, /'DOWNLOAD'/);
  assert.doesNotMatch(setup, /'DOWNLOAD A COPY'/);
  assert.doesNotMatch(setup, /'DOWNLOAD SHOW'/, 'no button that reads like it loads a show');
  assert.match(css, /\.actbar\{position:sticky;bottom:0/);
  assert.match(setup, /impgo actbar/);
  assert.equal((setup.match(/actbar/g) || []).length >= 5, true, 'CONFIG, OUTPUT, PATCH, KIOSK and IMPORT bars');
  assert.match(deck, /row actbar/);
  assert.match(css, /#prog\{[^}]*background:var\(--warn\);color:#000/, 'SETUP pill: dark text on amber');
  assert.match(css, /#nav button,#nav \.navlink,#nav \.lock\{font:600 12px var\(--mono\)/, 'one font across the top bar');
  assert.doesNotMatch(setup, /AT MOST ONE A MINUTE|for example/i, 'terse helper text');
  const ex = await fetch(`${base}/api/show/export`);
  assert.match(ex.headers.get('content-disposition'), /-\d{4}-\d{2}-\d{2}-\d{4}\.qlx\.json"/, 'the download name has the time, so it does not land on an older copy');
  await ex.arrayBuffer();
});

test('PROGRAMMER: RECORD first, a drag level wheel, CCT typed once, palettes in one dropdown, groups fold away', async () => {
  const edit = (await get('/look/edit.js')).body, css = (await get('/look/look.css')).body;
  assert.ok(edit.indexOf('recordBar(),') < edit.indexOf('levelBox(),') && edit.indexOf('levelBox(),') < edit.indexOf("class: 'pgroups'"), 'RECORD, then level, then the folded groups');
  assert.match(edit, /AT \$\{d > 0 \? '\+' : '-'\}/, 'the wheel sends AT +n / AT -n');
  assert.match(edit, /id: 'ppal'/);
  assert.doesNotMatch(edit, /\[3200, 4300, 5600\]/, 'no row of CCT buttons');
  assert.match(css, /\.precord\{[^}]*position:sticky/);
});

test('Programmer and Edit Playback mount the shared channel grid', async () => {
  const html = (await get('/')).body, edit = (await get('/look/edit.js')).body, grid = await get('/look/channel-grid.js');
  assert.equal(grid.status, 200);
  assert.ok(html.indexOf('/look/channel-grid.js') < html.indexOf('/look/edit.js'));
  assert.match(edit, /programmerGrid = Q\.channelGrid/);
  assert.match(edit, /function storedChannels[\s\S]*const grid = Q\.channelGrid/);
  assert.doesNotMatch(edit, /lib-channel-table/);
});

test('command line: one faint example per page, no running suggestions while typing', async () => {
  const app = (await get('/look/app.js')).body, check = (await get('/look/check.js')).body, css = (await get('/look/look.css')).body;
  const help = (await get('/qlx-src/cli/help.js')).body;
  assert.match(app, /groups: 'GROUP · RECORD GROUP'/);
  assert.match(app, /placeholder: Q\.pageHint\(\)/);
  assert.match(check, /hint\.textContent = r\.state === 'error' \? r\.message : r\.armed \? 'ENTER AGAIN TO SEND' : '';/,
    'only a wrong line shows a message while typing (an armed take-out only after Enter)');
  assert.match(check, /r\.confirm && armed !== inp\.value[\s\S]*?armed = inp\.value/, 'GROUP keys AT: the first Enter only arms it');
  assert.match(check, /if \(armed !== line\) armed = null;/, 'changing the line disarms it');
  assert.match(app, /r\.armed \? `ENTER AGAIN: \$\{r\.preview\}`/, 'DOES says what the second Enter does');
  assert.match(app, /id: 'cmdmore'[\s\S]*?Q\.setCmdPanelOn\(!Q\.cmdPanelOn\(\)\)/, 'the ‹ on the bar toggles the details');
  assert.match(app, /id: 'cmdhelp', class: 'cmdsub', title: 'Help \(F1\)'/, 'help is a small ? that names its key in the tooltip');
  assert.match(check, /arrow && !Q\.cmdEngaged[\s\S]*?Q\.levelNudge\?\.\(arrow\)/, 'Up/Down change the level until the operator is in the line');
  assert.match(check, /addEventListener\('pointerdown', \(\) => \{ Q\.cmdEngaged = true; \}\)/, 'a click in the line makes the arrows history');
  assert.match(app, /Q\.postSelection = [\s\S]*?Q\.cmdEngaged = false;/, 'a tile click focuses the line without engaging it');
  const editJs = (await get('/look/edit.js')).body;
  assert.match(editJs, /Q\.levelNudge = n =>/, 'the programmer nudges the selected level');
  const appJs = (await get('/look/app.js')).body;
  for (const [, method] of appJs.matchAll(/Q\.pages\.library\?\.(\w+)\(/g)) {
    assert.match(editJs, new RegExp(`^    (async )?${method}\\(`, 'm'), `the library page has ${method}(), which app.js calls`);
  }
  const gridJs = (await get('/look/channel-grid.js')).body;
  for (const source of ['show.groups[g].name', 'F.type, F.profile, ...(F.tags', 'S.talentPositions', '`${F.universe}/${F.address}`']) {
    assert.ok(gridJs.includes(source), `the channel search reads ${source}`);
  }
  assert.match(gridJs, /`\$\{paramLabel\(param\)\} \*`/, 'a multi-selection marks differing values Eos style (INTENSITY *)');
  assert.match(gridJs, /onclick: e => \{ if \(!e\.target\.closest\('\.ch-val, input'\)\) select\(e, id\); \}/, 'the whole tile selects except the value text');
  assert.match(css, /\.chgrid \.ch button\.ch-val\{display:block;width:auto;/, 'an editable value is only as wide as its text');
  assert.match(css, /\.ssec \.hd \.sum::after\{content:'24 LIT · AVG 100%';display:block;height:0;/, 'a stage section summary reserves its widest text');
  const stageJs = (await get('/look/stage.js')).body;
  assert.match(stageJs, /width = `min\(\$\{FIXTURE_WIDTH_PX\}px, \$\{\(88 \/ cols\)\.toFixed\(3\)\}%\)`/, 'a stage fixture is no wider than its column');
  assert.match(stageJs, /onclick: e => \{ if \(!placing\) Q\.pick\(e, nearestFixture\(e, id\), order\); \}/, 'a stage click picks the nearest fixture, not the button drawn on top');
  assert.match(stageJs, /if \(!e\.detail\) return fallbackId;/, 'a keyboard click keeps the focused fixture');
  assert.match(css, /\.smap \.fx span\{max-width:100%;/, 'a stage label stays inside its fixture');
  assert.match(stageJs, /layoutPick \|\| \(placedIn\(S\)\.length \|\| S\.fixtures\.length <= DENSE_FIXTURES \? 'plan' : 'groups'\)/, 'a big rig with nothing placed opens on GROUPS');
  assert.match(stageJs, /\['plan', 'PLAN', [^\]]+\], \['groups', 'GROUPS', [^\]]+\], \['types', 'TYPES', [^\]]+\]/, 'PLAN / GROUPS / TYPES on the STAGE bar');
  assert.match(stageJs, /Q\.send\(\{ op: 'place', positions \}\)/, 'placing saves with one place edit');
  assert.match(stageJs, /layout === 'plan' && Q\.mode === 'edit' \? h\('button'/, 'PLACE only in EDIT');
  assert.match(css, /\.smap\[hidden\],\.stiles\[hidden\]\{display:none\}/);
  const summary = (await get('/api/look')).body;
  assert.ok(Object.values(summary.show.fixtures).every(F => typeof F.type === 'string' && F.type), 'every fixture carries its type name for STAGE > TYPES');
  assert.match(css, /html\[data-cmdpanel=on\] #cmdpanel\{display:grid/, 'the details panel shows only when switched on');
  assert.doesNotMatch(css, /@media \(min-width:1100px\)\{\s*#cmd \.cmdmain/, 'the simple bar is the default on wide screens');
  assert.match(css, /#cmdline::placeholder\{[^}]*opacity:\.22/);
  assert.match(app, /Q\.nameHints = line =>/, 'show-name completions');
  assert.match(app, /Q\.cliName = name =>/, 'multi-word look names collapse to CLI realnames');
  assert.match(app, /replace\(\/\[\^a-zA-Z0-9\]\+\/g, ''\)/, 'Afternoon 2 → Afternoon2 for the parser');
  assert.match(app, /last === 'CP'[\s\S]*?presetNames\('color'\)/);
  assert.match(app, /last === 'TALENT'/);
  assert.match(app, /const lookCtx = /, 'TAKE LOOK MO offers look names');
  assert.match(app, /Q\.bar\?\.space \|\| Q\.space/, 'hints follow the STUDIO select / bar space');
  assert.match(app, /e\.key === 'Backspace' && e\.shiftKey/, 'Shift+Backspace clears the line');
  assert.match(app, /label: 'SETTINGS'/, 'Tools menu opens SETTINGS');
  const settingsPage = (await get('/look/settings.js')).body;
  for (const label of ['COMMAND CHIPS', 'CHIP PREFIX FADE', 'POPUP OPACITY', 'LEVEL WHEEL STEP']) assert.ok(settingsPage.includes(label), `SETTINGS shows ${label}`);
  assert.match(css, /dialog\{background:color-mix\(in srgb,var\(--p2\) var\(--pop\)/, 'popups follow POPUP OPACITY');
  assert.match(app, /spaceCommitted/, 'STUDIO select pending until a command runs');
  assert.match(app, /paintSpacePending/, 'space change lights the select');
  assert.match(app, /Q\.spaceCommitted = Q\.space/, 'Enter clears the pending space highlight');
  assert.match(app, /Q\.cmdHistNav/, 'Up/Down history browse flag');
  assert.match(app, /FX \$\{Q\.cliName\(name\)\}/, 'RELEASE FX chips offer show FX names, not [name]');
  assert.match(check, /chipsOpen && e\.key === 'Tab'/, 'Tab accepts a chip when the list is open');
  assert.match(check, /ArrowDown|ArrowUp/);
  assert.match(check, /cmdHistNav \|\| !String\(inp\.value/, 'empty line Up/Down stay on history');
  assert.match(check, /if \(!q\) return \[\];/, 'empty command line opens no chips');
  assert.match(check, /pointerdown[\s\S]*#cmdac[\s\S]*hidden = true/, 'board press dismisses chips over WORK LIGHTS');
  assert.match(check, /const acEl = \(\) =>/, 'chip host is re-resolved after shell rebuilds');
  assert.match(check, /data-line/, 'accept fills CLI realname, not the spaced display label');
  assert.match(check, /ac-prefix/, 'command words are marked for faded styling');
  assert.match(check, /syntaxChip/, 'help grammar is sanitized before becoming a chip');
  assert.match(check, /\/\[\\\[\\\]\]\//, 'chips reject bracket placeholders');
  assert.match(help, /Shift\+Backspace/);
  assert.match(help, /'RELEASE FX'/, 'bare RELEASE FX is a syntax form (no [name] on the line)');
  assert.doesNotMatch(help, /RELEASE FX \[name\]/, 'RELEASE FX no longer advertises [name] as fillable text');
  assert.match(css, /#cmdac button\[aria-selected=true\]/);
  assert.match(css, /#cmdac\{[^}]*z-index:210/, 'chips sit above PLAYBACK / BLACKOUT boards');
  assert.match(css, /#cmdac\[hidden\]\{[^}]*pointer-events:none/, 'hidden chips never eat board clicks');
  assert.match(css, /#cmdac \.ac-prefix\{[^}]*opacity:var\(--cmdac-prefix\)/, 'prefix uses Tools fade');
  assert.match(css, /#cmdac \.ac-sug\{[^}]*font-weight:700/, 'suggestion name is bold');
  assert.match(css, /#cmdac\{[^}]*max-height:min\(28vh/, 'chip list stays compact');
  assert.match(css, /#cmd #cmdspace\.pending/, 'pending home-space change is amber on the STUDIO select');
  assert.match(css, /#cmd\{position:fixed;[^}]*z-index:200;overflow:visible/);
  assert.match(check, /document\.body\.append\(el\)/, 'chip host is on body, not clipped by #cmd');
});

test('PALETTES: colour-coded by kind, tap a row to apply, row actions in the toolbar', async () => {
  const edit = (await get('/look/edit.js')).body, css = (await get('/look/look.css')).body;
  assert.match(edit, /class: `rowtap pk-\$\{/, 'each row carries its kind');
  assert.match(edit, /id: 'palacts'/, 'UPDATE, LABEL and DELETE sit in the toolbar');
  assert.equal((edit.match(/'PREVIEW TO STAGE'/g) || []).length, 1, 'one preview action, on the open palette');
  assert.match(css, /\.paltab tr\.pk-color\{--pk:/);
  assert.match(edit, /`PRESET \$\{P\.number\}`/, 'presets show as PRESET n');
  assert.match(edit, /'HOME PALETTE…'/, 'the home palette opens from the toolbar, not under the list');
  assert.match(css, /\.paltab tr\[class\*=pk-\]:nth-child\(odd\) td/, 'alternating rows');
  assert.doesNotMatch(css, /\.paltab td\.pref\{font:700 2/, 'no oversized REF');
  const { body } = await get('/api/look');
  assert.ok(Object.values(body.show.presets).every(P => !('colour' in P) || P.palette === 'color'), 'a dot only for colour palettes');
});

test('ABOUT: version, build, ports and the update check (off unless the command line turns it on)', async () => {
  const { body } = await get('/api/about');
  assert.equal(body.version, JSON.parse(fs.readFileSync('package.json', 'utf8')).version);
  assert.equal(body.ports.http, s.port);
  assert.equal(body.show.name, s.engine.show.name);
  assert.equal(body.update.message, 'UPDATE CHECK OFF');
  assert.equal((await post('/api/about/check', {})).body.update.message, 'UPDATE CHECK OFF');
  const app = (await get('/look/app.js')).body, css = (await get('/look/look.css')).body;
  assert.match(app, /Q\.addPage\('about'/);
  assert.match(app, /id: 'aboutnav'/);
  assert.match(app, /Q\.desktopShell = !!\(window\.__TAURI_INTERNALS__ \|\| window\.__TAURI__\)/);
  assert.match(app, /DESKTOP SHELL/);
  assert.match(css, /#aboutnav\.upd::after/);
});

test('SAFE: a quiet WORK LIGHTS button, only where the space has work-light values', async () => {
  const { body } = await get('/api/look');
  assert.ok(body.show.spaces.every(S => typeof S.hasSafe === 'boolean'));
  const run = (await get('/look/run.js')).body;
  assert.match(run, /S\.hasSafe \|\| st\.safe \? h\('button', \{ class: 'safebtn'/);
  assert.match(run, /'WORK LIGHTS'/);
  assert.match(run, /!Q\.spaceState\(sid\)\.safe/, 'WORK LIGHTS toggle reads live state');
  assert.match(run, /WORK LIGHTS OFF/, 'armed work lights say OFF (tap to release)');
});

test('SETUP > SHOW: says when the show was last saved, SAVE writes it and keeps a copy, DOWNLOAD is separate', async () => {
  const before = (await get('/api/show/saved')).body;
  assert.equal(before.ok, true);
  assert.equal(before.file, showFile);
  const r = await post('/api/show/save', {});
  assert.equal(r.body.ok, true);
  assert.ok(Date.parse(r.body.at) >= Date.parse(before.at || 0));
  assert.match(r.body.kept, /__saved\.qlx\.json$/, 'SAVE NOW keeps a copy in HISTORY');
  assert.ok((await get('/api/look')).body.state.saved.ok, 'the live state carries the save time');
  const v = await post('/api/show/saveas', { name: 'Before rehearsal' });
  assert.equal(v.body.ok, true);
  assert.match(v.body.kept, /__before-rehearsal\.named\.qlx\.json$/);
  const hist = (await get('/api/show/history')).body.items;
  assert.ok(hist.some(x => x.named && x.why === 'before rehearsal'), 'a SAVE AS version is listed by name');
  assert.equal((await post('/api/show/saveas', { name: '  ' })).body.ok, false);
  const setup = (await get('/look/setup.js')).body;
  assert.match(setup, /showfile-meta/);
  assert.match(setup, /SAVE AS/);
  assert.match(setup, /onclick: \(\) => Q\.saveShow\(\) \}, 'SAVE'\)/);
  const app = (await get('/look/app.js')).body;
  assert.match(app, /id: 'savebtn'/, 'SAVE is on the show chip');
  assert.match(app, /id: 'showchip'/, 'the show name and version replace the SAVE button');
  const edited = await post('/api/cmd', { client: 'sv', mode: 'edit', line: 'LABEL LOOK day DAY TWO' });
  assert.equal(edited.body.ok, true);
  const mid = (await get('/api/look')).body.state.saved;
  assert.equal(mid.rev, 1);
  assert.ok(mid.pending >= 1, 'edits since SAVE show as a pending count');
  const saved = await post('/api/show/save', {});
  assert.equal(saved.body.pending, 0);
  assert.ok(saved.body.rev >= 2);
  assert.match(app, /if \(e\.shiftKey\) Q\.saveShowAs\(\); else Q\.saveShow\(\);/, 'Ctrl+S saves, Ctrl+Shift+S saves as');
  assert.doesNotMatch(setup, /'SAVE A COPY'/, 'a copy is a download, not a save');
});

test('typed lines go through the same parser as the CLI; EDIT types into the PROGRAMMER, RUN into MANUAL', async () => {
  let r = await post('/api/cmd', { client: 't1', mode: 'edit', space: 'interview', line: 'GROUP keys AT 70' });
  assert.equal(r.body.ok, true);
  assert.equal(r.body.bar.layer, 'PROGRAMMER');
  assert.deepEqual(r.body.bar.targets, ['group:keys']);
  r = await post('/api/cmd', { client: 't1', mode: 'run', line: 'GROUP keys AT 50' });
  assert.equal(r.body.bar.layer, 'MANUAL');
  assert.equal(s.engine.status().interview.manual > 0, true);
  r = await post('/api/cmd', { client: 't1', line: 'TAKE LOOK day' });
  assert.equal(r.body.ok, true);
  assert.equal(s.engine.status().interview.look, 'day');
  assert.equal(s.engine.status().interview.manual, 0, 'MANUAL clears on TAKE');
  r = await post('/api/cmd', { client: 't1', line: 'GROUP keys AT 120' });
  assert.equal(r.body.ok, false);
  assert.equal(r.body.message, 'BAD LEVEL 120');
  assert.equal(r.body.incomplete, false);
  r = await post('/api/cmd', { client: 't1', line: 'HELP fx' });
  assert.match(r.body.message, /^EFFECTS/);
});

test('buttons send typed commands and get back the line they stand for', async () => {
  const r = await post('/api/command', { cmds: [{ op: 'overlay', space: 'interview', overlay: 'bg-red', on: true }] });
  assert.equal(r.body.ok, true);
  assert.equal(r.body.echo, 'TAKE OVERLAY bg-red');
  assert.ok(s.engine.status().interview.overlays.length || s.engine.runtime.spaces.interview.overlays.length);
  const back = await post('/api/command', { cmd: { op: 'back', space: 'interview' } });
  assert.equal(back.status, 200);
});

test('panel echo names a different space without dispatching the command again', async () => {
  const before = s.engine.log.length;
  const { body } = await post('/api/command', {
    cmd: { op: 'gm', space: 'flash1', level: 93 }, mode: 'run', space: 'interview',
  });
  assert.equal(body.ok, true);
  assert.equal(body.echo, 'SPACE flash1 GM 93');
  assert.equal(s.engine.status().flash1.gm, 93);
  assert.equal(s.engine.log.length, before + 1);
});

test('Setup PIN: config needs it; groups, palettes, looks and playback never do', async () => {
  const cfg = { op: 'config', section: 'output', key: 'sourceName', value: 'QLX TEST' };
  let r = await post('/api/command', { cmd: cfg });
  assert.equal(r.status, 403);
  assert.equal(r.body.message, 'SETUP PIN');
  // Groups and palettes: no PIN (AC, Dec 6).
  r = await post('/api/cmd', { client: 't2', mode: 'edit', space: 'interview', line: 'FIX key-l + FIX key-r' });
  r = await post('/api/cmd', { client: 't2', line: 'RECORD GROUP pair' });
  assert.equal(r.body.ok, true, r.body.message);
  assert.ok(s.engine.show.groups.pair);
  // Unlock, then config works and is saved to the show file.
  assert.equal((await post('/api/setup/unlock', { pin: '0000' })).body.ok, false);
  const u = await post('/api/setup/unlock', { pin: '1234' });
  assert.equal(u.body.ok, true);
  const key = { 'x-qlx-setup': u.body.key };
  assert.equal((await get('/api/setup/whoami', key)).body.setup, true);
  r = await post('/api/command', { cmd: cfg }, key);
  assert.equal(r.body.ok, true, r.body.message);
  assert.equal(s.engine.show.output.sourceName, 'QLX TEST');
  assert.equal(JSON.parse(fs.readFileSync(showFile, 'utf8')).output.sourceName, 'QLX TEST');
  // A bad patch is refused whole: key-r on top of key-l.
  const kl = s.engine.doc.fixtures['key-l'];
  r = await post('/api/command', { cmd: { op: 'config', section: 'fixtures', key: 'key-r', value: { ...s.engine.doc.fixtures['key-r'], universe: kl.universe, address: kl.address } } }, key);
  assert.equal(r.body.ok, false);
  assert.match(r.body.message, /overlaps/i);
  // A trigger typed as a line on the TRIGGERS page: parse (playback only), then save.
  const p = await post('/api/parse', { line: 'TAKE LOOK night', playback: true, space: 'interview' });
  assert.equal(p.body.ok, true);
  r = await post('/api/command', { cmd: { op: 'config', section: 'triggers', key: ['gpi', '9'], value: p.body.commands[0] } }, key);
  assert.equal(r.body.ok, true, r.body.message);
  assert.deepEqual(s.engine.show.triggers.gpi['9'], { op: 'fire', space: 'interview', look: 'night' });
  assert.equal((await post('/api/parse', { line: 'RECORD LOOK x', playback: true })).body.ok, false);
  assert.deepEqual((await post('/api/print', { cmds: [p.body.commands[0]] })).body.lines, ['TAKE LOOK night']);
  await post('/api/setup/lock', {}, key);
  assert.equal((await get('/api/setup/whoami', key)).body.setup, false);
});

test('app settings: every tablet reads them, only Setup changes them, and they are kept beside the show', async () => {
  const settingsFile = path.join(tmp, 'show.settings.json');
  const first = await get('/api/settings');
  assert.equal(first.body.ok, true);
  assert.equal(first.body.settings.popupOpacity, 100);
  assert.ok(first.body.defs.popupOpacity);
  let r = await post('/api/settings', { set: { popupOpacity: 80 } });
  assert.equal(r.status, 403);
  assert.equal(r.body.message, 'SETUP PIN');
  const key = { 'x-qlx-setup': (await post('/api/setup/unlock', { pin: '1234' })).body.key };
  r = await post('/api/settings', { set: { popupOpacity: 30 } }, key);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.message, 'POPUP OPACITY 50–100');
  r = await post('/api/settings', { set: { popupOpacity: 80, cmdChips: false } }, key);
  assert.equal(r.body.ok, true, r.body.message);
  assert.equal((await get('/api/settings')).body.settings.popupOpacity, 80);
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, 'utf8')), r.body.settings);
  r = await post('/api/settings', { set: { popupOpacity: null, cmdChips: null } }, key);
  assert.equal(r.body.settings.popupOpacity, 100);
  assert.equal(r.body.settings.cmdChips, true);
  await post('/api/setup/lock', {}, key);
});

test('preview returns Program and the proposed look at the same instant, without taking it', async t => {
  const live = s.engine.status().interview.look;
  const preview = t.mock.method(s.engine, 'preview');
  const program = t.mock.method(s.engine, 'space');
  const r = await get('/api/preview?space=interview&look=night');
  assert.equal(r.body.ok, true);
  const fixtures = s.engine.show.spaces.interview.fixtures;
  const [, , now] = preview.mock.calls[0].arguments;
  assert.deepEqual(program.mock.calls[0].arguments, ['interview', now]);
  assert.deepEqual(r.body.program, spaceSwatches(fixtures, program.mock.calls[0].result));
  assert.deepEqual({ i: r.body.i, c: r.body.c }, spaceSwatches(fixtures, preview.mock.calls[0].result));
  assert.equal(s.engine.status().interview.look, live);
});

test('Companion variables', async () => {
  await post('/api/command', { cmd: { op: 'fire', look: 'day' } });
  const { body } = await get('/api/companion');
  assert.equal(body.interview_look, 'day');
  assert.equal(body.look_day, 1);
  assert.equal(body.look_night, 0);
  assert.ok('interview_onair' in body && 'interview_safe' in body);
});

test('OSC and RossTalk CMD lines land as the same commands', async () => {
  const [m] = decodeOsc(encodeOsc('/qlx/fire', ['interview', 'night']));
  assert.deepEqual(m, { address: '/qlx/fire', args: ['interview', 'night'] });
  assert.equal(oscRequest(m).cmd.op, 'fire');
  s.handleOsc(encodeOsc('/qlx/fire', ['night']));
  assert.equal(s.engine.status().interview.look, 'night');
  s.handleOsc(encodeOsc('/qlx/cmd', ['interview', 'TAKE LOOK day']));
  assert.equal(s.engine.status().interview.look, 'day');
  s.handleOsc(encodeOsc('/qlx/safe', ['interview', 1]));
  assert.equal(s.engine.status().interview.safe, true);
  s.remoteLine('rosstalk', 'SAFE OFF', { space: 'interview' });
  assert.equal(s.engine.status().interview.safe, false);
  const { body } = await get('/api/log?n=20');
  assert.ok(body.some(e => e.input.startsWith('OSC /qlx/fire')));
});

test('WebSocket: hello, state and levels for the spaces a page asks for', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}/ws`);
  const seen = new Set();
  await new Promise((ok, bad) => {
    const t = setTimeout(() => bad(new Error(`only ${[...seen]}`)), 3000);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'levels', spaces: ['interview'] }));
    ws.onmessage = e => { const m = JSON.parse(e.data); seen.add(m.type); if (m.type === 'levels') assert.ok(m.spaces.interview.i.length); if (seen.has('hello') && seen.has('state') && seen.has('levels')) { clearTimeout(t); ok(); } };
  });
  ws.close();
});

test('help: cheat sheet, help API and the browser modules for the live check', async () => {
  const sheet = await get('/help');
  assert.match(sheet.body, /<h2>Effects<\/h2>/);
  assert.match(sheet.body, /All commands \(spreadsheet\)/, 'printable sheet opens with a flat command table');
  assert.match(sheet.body, /<table class="sheet">/);
  const csv = await get('/help.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.body, /^kind,topic,command,example,meaning\n/);
  assert.match(csv.body, /TAKE \[LOOK\] name/);
  const help = await get('/api/help?topic=take');
  assert.equal(help.body.ok, true);
  assert.ok(Array.isArray(help.body.catalog) && help.body.catalog.length > 10, 'API returns the full command catalog');
  assert.equal((await get('/api/help?topic=zzz')).body.ok, false);
  const check = (await get('/look/check.js')).body;
  assert.match(check, /commandCatalog/, 'F1 help builds the spreadsheet from the same catalog');
  assert.match(check, /DOWNLOAD CSV/);
  assert.match(check, /helpcatalog/);
  for (const m of ['show.js', 'cli/parse.js', 'cli/help.js', 'cli/print.js', 'targets.js', 'params.js', 'profile.js', 'commands.js', 'fx.js', 'deck.js', 'library-numbers.js', 'talent.js'])
    assert.equal((await get(`/qlx-src/${m}`)).status, 200, m);
  for (const m of ['server.js', 'engine.js', '../server.js', 'showfile.js']) assert.equal((await get(`/qlx-src/${m}`)).status, 404, m);
});

test('home palette: a setpoint per fixture type and per-fixture tweaks, typed, no Setup PIN', async () => {
  const type = s.engine.show.fixtures['key-l'].profile;
  let r = await post('/api/cmd', { client: 't3', mode: 'edit', space: 'interview', line: `HOME PROFILE ${type} CCT 5400` });
  assert.equal(r.body.ok, true, r.body.message);
  r = await post('/api/cmd', { client: 't3', line: 'HOME FIX key-l CCT 5480' });
  assert.equal(r.body.ok, true, r.body.message);
  const pal = s.engine.show.presets[s.engine.show.spaces.interview.homePalette].values;
  assert.equal(pal['key-l'].cct, 5480);
  r = await post('/api/cmd', { client: 't3', line: 'HOME FIX key-l CCT DEFAULT' });
  assert.equal(r.body.ok, true);
  assert.equal(s.engine.show.presets[s.engine.show.spaces.interview.homePalette].values['key-l'].cct, 5400);
  r = await post('/api/cmd', { client: 't3', line: 'HOME PROFILE dimmer CCT 3200' });
  assert.equal(r.body.ok, false);
});

test('swatch: level and colour for the stage map', () => {
  const [i, c] = swatch({ intensity: 80, cct: 3200 });
  assert.equal(i, 80);
  assert.match(c, /^#[0-9a-f]{6}$/);
  assert.deepEqual(swatch({}), [0, '']);
  assert.equal(spaceSwatches(['a'], { a: { intensity: 50 } }).i[0], 50);
});
