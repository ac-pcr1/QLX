// QLX viewer: the studio rig in 3D, following the look server's live levels. Taken from the KGO 3D studios viewer
// (src/studios/build/viewer_app.js there): the fixture heads, lens glow and soft additive beam, the perceptual
// brightness curve (level^0.55) with a per-type gain. The set is lit by real spot lights: lit fixtures are banked by
// where they aim and where from, and each bank becomes one shadowed spot light (see light()). Everything else
// in that viewer (building, cable, cameras, jib, green screen, cue player) stays in KGO 3D.
//
// Where the rig hangs: a viewer pack (/viewer/pack/…) when the server has one that matches the station/show;
// otherwise (or with PLAIN) from the show fixtures.<id>.map on a floor/grid. map.trim / map.aim set head height
// and aim on that path. Pack stays on disk — PLAIN does not rename ~/QLX/viewer. 3D drag is deferred.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const qs = new URLSearchParams(location.search);
const FT = 1;                          // scene units are feet (the KGO 3D models are in feet); metre packs are scaled
const TRIM = 15, TALENT = 5.2, LIGHTS = 24, SHADOWS = 4, CELL = 6;   // CELL: bank size at the target, ft

// ---- renderer, scene, camera ----
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
$('#c').append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x07090b);
const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 4000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
const hemi = new THREE.HemisphereLight(0xdfe7f0, 0x1a1c20, 0.6); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 0.4); sun.position.set(40, 120, 60); scene.add(sun);
const world = new THREE.Group(); scene.add(world);   // model + floor
const rigG = new THREE.Group(); scene.add(rigG);
function resize() { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); }
addEventListener('resize', resize); resize();

// ---- fixture models (from the KGO 3D studios viewer) ----
const bodyM = new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.55, metalness: 0.4, emissive: 0x2b2f36, emissiveIntensity: 0.3 });
const yokeM = new THREE.MeshStandardMaterial({ color: 0x1b1e23, roughness: 0.6, metalness: 0.5 });
const GEO = {
  clamp: new THREE.CylinderGeometry(0.08, 0.08, 0.6, 6),
  panel: new THREE.BoxGeometry(2.1, 1.2, 0.35), panelLens: new THREE.PlaneGeometry(1.9, 1.0),
  spot: new THREE.CylinderGeometry(0.32 * 0.85, 0.32, 1.7, 12), spotLens: new THREE.CircleGeometry(0.32 * 0.8, 16),
  fresnel: new THREE.CylinderGeometry(0.55 * 0.85, 0.55, 1.3, 12), fresnelLens: new THREE.CircleGeometry(0.55 * 0.8, 16),
};
const BEAM = { spot: [11, 2.2], fresnel: [9, 3.2], panel: [8, 3.6] };   // length, end radius (ft)
const beamGeo = {};
for (const [k, [len, r]] of Object.entries(BEAM)) { const g = new THREE.CylinderGeometry(0.05, r, len, 16, 1, true); g.translate(0, -len / 2, 0); g.rotateX(-Math.PI / 2); beamGeo[k] = g; }
const beamShader = {
  vertexShader: 'varying vec3 vN;varying vec3 vV;varying float vT;uniform float L;void main(){vec4 mv=modelViewMatrix*vec4(position,1.);vN=normalMatrix*normal;vV=-mv.xyz;vT=position.z/L;gl_Position=projectionMatrix*mv;}',
  fragmentShader: 'uniform vec3 c;uniform float k;uniform float p;varying vec3 vN;varying vec3 vV;varying float vT;void main(){float d=abs(dot(normalize(vN),normalize(vV)));float a=pow(d,p)*pow(clamp(1.-vT,0.,1.),1.7)*smoothstep(0.,.06,vT);gl_FragColor=vec4(c*k*a,1.);}',
};
// Big LED engines read brighter than their level; KGO 3D's gains by type, matched on the profile or type name.
const gainOf = t => (/mav|maverick/i.test(t) ? 1.5 : /force/i.test(t) ? 1.35 : /cineo/i.test(t) ? 1.1 : 1);
const kindOf = t => (/cineo|area|miro|skypanel|nova|panel|1x1|tube|litemat|batten/i.test(t || '') ? 'panel' : /fresnel|force|pl_?1|ls[-_ ]?\d|cob|storm|par/i.test(t || '') ? 'fresnel' : 'spot');

function makeFixture(id, { pos, target, kind, type }) {
  const g = new THREE.Group(); g.position.copy(pos);
  const stem = new THREE.Mesh(GEO.clamp, yokeM); stem.position.y = 0.8; g.add(stem);
  const head = new THREE.Group(); g.add(head);
  head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), target.clone().sub(pos).normalize());
  const lensM = new THREE.MeshBasicMaterial({ color: 0x111111 });
  let lens;
  if (kind === 'panel') { head.add(new THREE.Mesh(GEO.panel, bodyM)); lens = new THREE.Mesh(GEO.panelLens, lensM); lens.position.z = 0.18; }
  else { const c = new THREE.Mesh(GEO[kind], bodyM); c.rotation.x = Math.PI / 2; head.add(c); lens = new THREE.Mesh(GEO[kind + 'Lens'], lensM); lens.position.z = (kind === 'fresnel' ? 1.3 : 1.7) / 2 + 0.01; }
  head.add(lens);
  const [len] = BEAM[kind];
  const bm = new THREE.ShaderMaterial({ ...beamShader, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { c: { value: new THREE.Color(1, 1, 1) }, k: { value: 0 }, p: { value: 2.4 }, L: { value: len } } });
  const beam = new THREE.Mesh(beamGeo[kind], bm); beam.position.z = lens.position.z; beam.visible = false; head.add(beam);
  g.userData.fx = id;
  for (const o of [stem, lens]) o.userData.fx = id;
  head.traverse(o => { o.userData.fx = id; });
  rigG.add(g);
  return { id, g, lens, beam, pos: pos.clone(), target: target.clone(), gain: gainOf(type), level: 0, colour: '#ffffff', k: 0 };
}

// Set light: a fixed set of spot lights (a changing light count recompiles every material). The first SHADOWS
// cast shadows and take the strongest banks. Intensity is level x throw^2, so a fixture at full gives the same
// light on its target whatever its trim; EXP sets the exposure.
const pools = [];
for (let n = 0; n < LIGHTS; n++) {
  const L = new THREE.SpotLight(0xffffff, 0, 0, 0.5, 0.5, 2);
  if (n < SHADOWS) { L.castShadow = true; L.shadow.mapSize.set(1024, 1024); L.shadow.bias = -0.0005; L.shadow.normalBias = 0.05; L.shadow.radius = 3; L.shadow.camera.near = 3; L.shadow.camera.far = 200; }
  scene.add(L, L.target); pools.push(L);
}
const HALF = { spot: 0.2, fresnel: 0.38, panel: 0.6 };   // beam half angle by kind, rad
const LUX = 15;                                          // light on the target from one fixture at full

// ---- state ----
const session = { get: k => { try { return sessionStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch {} } };
const S = { show: null, space: null, pack: null, packOk: false, rig: null, packRig: null, fx: new Map(), order: [], unplaced: 0, linked: false,
  src: store.get('qlx.viewer.src') || 'live', mode: store.get('qlx.viewer.mode') || 'pack',
  beams: store.get('qlx.viewer.beams') !== '0', pools: store.get('qlx.viewer.light') !== '0', fps: 0, levelsAt: 0, model: null, sel: null, plan: null };

const usePack = () => !!(S.packOk && S.mode !== 'plain' && S.packRig);

function info() {
  const placed = S.fx.size, n = S.order.length;
  const lit = [...S.fx.values()].filter(f => f.level > 0).length;
  const lines = [
    S.packOk
      ? (usePack() ? `PACK ${S.pack.name}${S.pack.model ? '' : ' (NO MODEL)'}` : `PLAIN · PACK ${S.pack.name} AVAILABLE`)
      : 'NO PACK · RIG FROM SHOW',
    `${placed}/${n} PLACED${S.unplaced ? ` · ${S.unplaced} UNPLACED` : ''} · ${lit} LIT`,
    S.levelsAt ? `LEVELS ${Math.max(0, Date.now() - S.levelsAt)} MS` : 'LEVELS —',
    ...(S.pack?.problems || []).slice(0, 3).map(p => `! ${p}`),
  ];
  $('#info').textContent = lines.join('\n');
}

// ---- build the rig for one space ----
function clearRig() { for (const f of S.fx.values()) rigG.remove(f.g); S.fx.clear(); }
function setModelVisible(on) {
  if (S.model) S.model.visible = !!on;
  if (on) for (const o of [...world.children]) if (o.userData.floor) world.remove(o);
}
function floorFor(box) {
  for (const o of [...world.children]) if (o.userData.floor) world.remove(o);
  if (usePack() && S.model?.visible) return;
  const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const w = Math.max(40, size.x + 20), d = Math.max(30, size.z + 20);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.9 })); floor.receiveShadow = true;
  floor.rotation.x = -Math.PI / 2; floor.position.set(c.x, 0, c.z); floor.userData.floor = true; world.add(floor);
  const grid = new THREE.GridHelper(Math.max(w, d), Math.round(Math.max(w, d) / 4), 0x3a404a, 0x2e333b); grid.position.set(c.x, 0.02, c.z); grid.userData.floor = true; world.add(grid);
  // Pipe grid near default trim (16 ft, as the KGO studio rigging grid).
  const pipes = new THREE.Group(); pipes.userData.floor = true;
  const pm = new THREE.LineBasicMaterial({ color: 0x505866 });
  const x0 = c.x - w / 2 + 10, x1 = c.x + w / 2 - 10, z0 = c.z - d / 2 + 10, z1 = c.z + d / 2 - 10, y = TRIM + 0.9;
  for (let z = z0; z <= z1 + 0.1; z += 16) pipes.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x0, y, z), new THREE.Vector3(x1, y, z)]), pm));
  for (let x = x0; x <= x1 + 0.1; x += 16) pipes.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x, y, z0), new THREE.Vector3(x, y, z1)]), pm));
  world.add(pipes);
}
function buildRig() {
  clearRig();
  const sp = S.show.spaces.find(x => x.id === S.space); if (!sp) return;
  S.order = sp.fixtures; S.unplaced = 0;
  S.rig = usePack() ? S.packRig : null;
  setModelVisible(!!usePack() && !!S.model);
  const F = S.show.fixtures, scale = S.rig?.units === 'm' ? 3.28084 : 1, v = a => new THREE.Vector3(a[0] * scale, a[1] * scale, a[2] * scale);
  S.plan = null;
  if (S.rig) {
    for (const id of sp.fixtures) {
      const r = S.rig.fixtures?.[id];
      if (!r?.pos) { S.unplaced++; continue; }
      const pos = v(r.pos), target = r.target ? v(r.target) : pos.clone().setY(TALENT);
      if (target.distanceTo(pos) < 0.01) target.y -= 1;
      S.fx.set(id, makeFixture(id, { pos, target, kind: r.kind || kindOf(r.type || F[id]?.profile), type: r.type || F[id]?.profile || '' }));
    }
  } else {
    // From the show: map {x, y} in % of the plan; optional map.trim (head ft) and map.aim (plan degrees).
    const n = sp.fixtures.length, W = Math.max(40, Math.sqrt(n) * 9), D = W * 0.75;
    S.plan = { W, D };
    const free = sp.fixtures.filter(id => !F[id]?.map), cols = Math.max(4, Math.ceil(Math.sqrt(free.length * 1.8))), rows = Math.ceil(free.length / cols);
    for (const id of sp.fixtures) {
      let m = F[id]?.map;
      if (!m) { const k = free.indexOf(id); m = { x: 6 + (88 * ((k % cols) + 0.5)) / cols, y: 8 + (84 * (Math.floor(k / cols) + 0.5)) / Math.max(rows, 1) }; }
      const headY = typeof m.trim === 'number' && Number.isFinite(m.trim) ? m.trim : TRIM - 1;
      const pos = new THREE.Vector3((m.x / 100 - 0.5) * W, headY, (m.y / 100 - 0.5) * D);
      let target;
      if (typeof m.aim === 'number' && Number.isFinite(m.aim)) {
        const a = m.aim * Math.PI / 180;
        target = new THREE.Vector3(pos.x + 8 * Math.cos(a), TALENT, pos.z - 8 * Math.sin(a));
      } else target = new THREE.Vector3(pos.x * 0.45, TALENT, pos.z * 0.45 + D * 0.08);
      S.fx.set(id, makeFixture(id, { pos, target, kind: kindOf(F[id]?.profile || F[id]?.label), type: F[id]?.profile || '' }));
    }
  }
  const box = new THREE.Box3(); for (const f of S.fx.values()) { box.expandByPoint(f.pos); box.expandByPoint(f.target); }
  if (box.isEmpty() && S.rig?.clip) { const k = S.rig.units === 'm' ? 3.28084 : 1; box.set(new THREE.Vector3().fromArray(S.rig.clip.min).multiplyScalar(k), new THREE.Vector3().fromArray(S.rig.clip.max).multiplyScalar(k)); }
  if (box.isEmpty()) box.set(new THREE.Vector3(-20, 0, -15), new THREE.Vector3(20, TRIM, 15));
  floorFor(box);
  S.box = box;
  $('#layers').hidden = !usePack();
  frame(!!S.framed); S.framed = true;
  subscribe(); info(); syncEdit();
}
function frame(keep) {
  if (keep) return;
  const cam = usePack() ? S.rig?.camera : null, scale = S.rig?.units === 'm' ? 3.28084 : 1;
  if (cam) { camera.position.fromArray(cam.pos.map(n => n * scale)); controls.target.fromArray(cam.target.map(n => n * scale)); }
  else {
    const c = S.box.getCenter(new THREE.Vector3()), size = S.box.getSize(new THREE.Vector3()), r = Math.max(size.x, size.z, 30);
    controls.target.set(c.x, TALENT, c.z); camera.position.set(c.x + r * 0.15, r * 0.75 + 10, c.z + r * 1.0);
  }
  controls.update();
}

// ---- levels ----
const tmpC = new THREE.Color();
function applyLevels(sw) {
  if (!sw) return;
  S.order.forEach((id, k) => {
    const f = S.fx.get(id); if (!f) return;
    f.level = sw.i[k] ?? 0; f.colour = sw.c[k] || '#ffffff';
    f.k = Math.pow(f.level / 100, 0.55) * f.gain;
    tmpC.set(f.colour);
    f.lens.material.color.copy(f.level > 0 ? tmpC.clone().multiplyScalar(0.18 + 0.82 * Math.min(1, f.k)) : new THREE.Color(0x111111));
    f.beam.material.uniforms.c.value.copy(tmpC);
    f.beam.material.uniforms.k.value = Math.min(1.4, f.k) * 0.55;
    f.beam.visible = S.beams && f.level > 0;
  });
  light();
  S.levelsAt = Date.now();
}
// Bank the lit fixtures: same CELL at the target and the same side it comes from (or straight down), weighted by
// linear level. The strongest LIGHTS banks become lights; the rest add their level to the nearest of those.
const lin = new THREE.Color();
function light() {
  const banks = new Map();
  if (S.pools) for (const f of S.fx.values()) {
    if (!(f.level > 0)) continue;
    const w = (f.level / 100) * f.gain, dx = f.pos.x - f.target.x, dz = f.pos.z - f.target.z, h = Math.hypot(dx, dz);
    const side = h < Math.abs(f.pos.y - f.target.y) * 0.35 ? 'T' : Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'E' : 'W') : (dz > 0 ? 'S' : 'N');
    const key = `${Math.floor(f.target.x / CELL)},${Math.floor(f.target.z / CELL)},${side}`;
    let b = banks.get(key);
    if (!b) banks.set(key, b = { w: 0, p: new THREE.Vector3(), t: new THREE.Vector3(), c: new THREE.Color(0, 0, 0), half: 0, lo: f.target.clone(), hi: f.target.clone() });
    lin.set(f.colour);
    b.w += w; b.p.addScaledVector(f.pos, w); b.t.addScaledVector(f.target, w); b.c.add(lin.multiplyScalar(w)); b.half += HALF[f.kind] * w;
    b.lo.min(f.target); b.hi.max(f.target);
  }
  const all = [...banks.values()].sort((a, b) => b.w - a.w), top = all.slice(0, LIGHTS);
  for (const b of top) { b.e = b.w; b.p.divideScalar(b.w); b.t.divideScalar(b.w); }
  for (const b of all.slice(LIGHTS)) { const t = b.t.clone().divideScalar(b.w); let n = top[0], d = Infinity; for (const x of top) { const dd = x.t.distanceTo(t); if (dd < d) { d = dd; n = x; } } n.e += b.w; }
  pools.forEach((L, n) => {
    const b = top[n];
    if (!b) { L.intensity = 0; return; }
    const d = Math.max(4, b.p.distanceTo(b.t)), r = b.hi.distanceTo(b.lo) / 2;
    L.position.copy(b.p); L.target.position.copy(b.t);
    L.color.copy(b.c.multiplyScalar(1 / b.w)); const m = Math.max(L.color.r, L.color.g, L.color.b); if (m > 0) L.color.multiplyScalar(1 / m);
    L.angle = Math.min(1.25, b.half / b.w + Math.atan(r / d)); L.penumbra = 0.55;
    L.intensity = LUX * b.e * d * d;
  });
}

// ---- feed ----
let ws = null;
function subscribe() { if (ws?.readyState === 1 && S.space) ws.send(JSON.stringify({ type: 'levels', spaces: [S.space], stage: S.src === 'stage' })); }
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { S.linked = true; $('#link').innerHTML = '<span class="ok">LINKED</span>'; subscribe(); };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.type === 'levels') applyLevels(m.spaces?.[S.space]);
    else if (m.type === 'show') { S.show = m.show; spaces(); buildRig(); }
  };
  ws.onclose = () => { S.linked = false; $('#link').innerHTML = '<span class="bad">NO SERVER</span>'; setTimeout(connect, 1500); };
}

// ---- HUD ----
function spaces() {
  const sel = $('#space');
  sel.innerHTML = S.show.spaces.map(x => `<option value="${esc(x.id)}">${esc(String(x.name).toUpperCase())} · ${x.fixtures.length}</option>`).join('');
  if (!S.show.spaces.some(x => x.id === S.space)) S.space = S.show.spaces[0]?.id || null;
  sel.value = S.space || '';
}
$('#space').onchange = e => { S.space = e.target.value; store.set('qlx.viewer.space', S.space); S.framed = false; buildRig(); };
function seg() { for (const b of $('#src').children) b.classList.toggle('sel', b.dataset.v === S.src); }
for (const b of $('#src').children) b.onclick = () => { S.src = b.dataset.v; store.set('qlx.viewer.src', S.src); seg(); subscribe(); };
function modeSeg() {
  $('#viewmode').hidden = !S.packOk;
  for (const b of $('#mode').children) b.classList.toggle('sel', b.dataset.v === (S.packOk ? S.mode : 'plain'));
}
for (const b of $('#mode').children) b.onclick = () => {
  if (!S.packOk) return;
  S.mode = b.dataset.v; store.set('qlx.viewer.mode', S.mode); modeSeg(); S.framed = false; buildRig();
};
const toggles = () => { $('#beams').classList.toggle('on', S.beams); $('#pools').classList.toggle('on', S.pools); for (const f of S.fx.values()) f.beam.visible = S.beams && f.level > 0; light(); };
$('#beams').onclick = () => { S.beams = !S.beams; store.set('qlx.viewer.beams', S.beams ? '1' : '0'); toggles(); };
$('#pools').onclick = () => { S.pools = !S.pools; store.set('qlx.viewer.light', S.pools ? '1' : '0'); toggles(); };
$('#frame').onclick = () => frame(false);
const amb = () => { const a = +$('#amb').value / 100; hemi.intensity = 0.05 + 1.4 * a; sun.intensity = 0.05 + 1.0 * a; store.set('qlx.viewer.amb', $('#amb').value); };
$('#amb').value = store.get('qlx.viewer.amb') || 35; $('#amb').oninput = amb; amb();
const exp = () => { renderer.toneMappingExposure = Math.pow(2, (+$('#exp').value - 50) / 20); store.set('qlx.viewer.exp', $('#exp').value); };
$('#exp').value = store.get('qlx.viewer.exp') || 50; $('#exp').oninput = exp; exp();
// ---- model layers: rig.layers toggles (KGO pack: WALLS, GRID), X-RAY makes rig.xray nodes see-through ----
S.off = new Set((() => { try { return JSON.parse(store.get('qlx.viewer.off') || '[]'); } catch { return []; } })());
S.xray = store.get('qlx.viewer.xray') === '1';
const startsAny = (name, list) => (list || []).some(p => name.startsWith(p));
const topOf = o => { while (o.parent && o.parent !== S.model) o = o.parent; return o; };
function modelVis() {
  if (!S.model) return;
  const L = Object.entries(S.packRig?.layers || {});
  for (const o of S.model.children) o.visible = o.userData.base !== false && !L.some(([k, ps]) => S.off.has(k) && startsAny(o.name, ps));
  for (const b of $('#layers').querySelectorAll('[data-layer]')) b.classList.toggle('on', !S.off.has(b.dataset.layer));
}
function xray() {
  $('#xray').classList.toggle('on', S.xray);
  if (!S.model) return;
  const list = S.packRig?.xray;
  S.model.traverse(o => {
    if (!o.isMesh) return;
    const on = S.xray && (!list || startsAny(topOf(o).name, list));
    if (on && !o.userData.xmat) {
      o.userData.xmat = o.material;
      const see = m => { const c = m.clone(); c.transparent = true; c.opacity = 0.12; c.depthWrite = false; return c; };
      o.material = Array.isArray(o.material) ? o.material.map(see) : see(o.material);
    } else if (!on && o.userData.xmat) {
      [].concat(o.material).forEach(m => m.dispose()); o.material = o.userData.xmat; delete o.userData.xmat;
    }
  });
}
function layerButtons() {
  const row = $('#layers'); row.hidden = !usePack();
  for (const b of row.querySelectorAll('[data-layer]')) b.remove();
  for (const k of Object.keys(S.packRig?.layers || {})) {
    const b = document.createElement('button'); b.dataset.layer = k; b.textContent = k.toUpperCase(); b.title = `Show or hide ${k.toLowerCase()}`;
    b.onclick = () => { S.off.has(k) ? S.off.delete(k) : S.off.add(k); store.set('qlx.viewer.off', JSON.stringify([...S.off])); modelVis(); };
    row.insertBefore(b, $('#xray'));
  }
}
$('#xray').onclick = () => { S.xray = !S.xray; store.set('qlx.viewer.xray', S.xray ? '1' : '0'); xray(); };

addEventListener('keydown', e => {
  if (e.target.closest('input,select')) return;
  if (e.key === 'x' || e.key === 'X') { $('#xray').click(); return; }
  if (e.key === 'm' || e.key === 'M') {
    if (!S.packOk) return;
    S.mode = S.mode === 'plain' ? 'pack' : 'plain'; store.set('qlx.viewer.mode', S.mode); modeSeg(); S.framed = false; buildRig();
    return;
  }
  if (e.key === 'b' || e.key === 'B') $('#beams').click();
  else if (e.key === 'l' || e.key === 'L' || e.key === 'p' || e.key === 'P') $('#pools').click();
  else if (e.key === 'f' || e.key === 'F') frame(false);
  else if (e.key === 'Escape') { S.sel = null; syncEdit(); }
});

function syncEdit() {
  const el = $('#edit');
  const plain = !usePack();
  if (!plain || !S.sel || !S.fx.has(S.sel)) { el.hidden = true; return; }
  const F = S.show.fixtures[S.sel] || {}, f = S.fx.get(S.sel), m = F.map || {};
  el.hidden = false;
  $('#editid').textContent = `${S.sel} · ${F.label || ''}`.trim().toUpperCase();
  $('#trim').value = typeof m.trim === 'number' ? m.trim : (f?.pos.y ?? TRIM - 1);
  $('#aim').value = typeof m.aim === 'number' ? m.aim : '';
  $('#editsay').textContent = '';
}
async function setupKey() {
  let key = session.get('qlx.setup');
  if (key) {
    const w = await fetch('/api/setup/whoami', { headers: { 'x-qlx-setup': key } }).then(r => r.json()).catch(() => ({}));
    if (w.setup) return key;
    session.set('qlx.setup', null); key = null;
  }
  const pin = prompt('Setup PIN to save map trim/aim');
  if (pin == null || pin === '') return null;
  const r = await fetch('/api/setup/unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin }) }).then(x => x.json()).catch(e => ({ ok: false, message: e.message }));
  if (!r.ok) { $('#editsay').textContent = (r.message || 'SETUP').toUpperCase(); return null; }
  session.set('qlx.setup', r.key); return r.key;
}
$('#savepos').onclick = async () => {
  if (!S.sel || usePack()) return;
  const F = S.show.fixtures[S.sel]; if (!F) return;
  const f = S.fx.get(S.sel), plan = S.plan || { W: 40, D: 30 };
  const trim = +$('#trim').value, aimRaw = $('#aim').value, aim = aimRaw === '' ? null : +aimRaw;
  if (!(trim > 0 && trim < 200)) { $('#editsay').textContent = 'TRIM FT'; return; }
  if (aim != null && !Number.isFinite(aim)) { $('#editsay').textContent = 'AIM °'; return; }
  const m = F.map || {};
  const x = typeof m.x === 'number' ? m.x : (f.pos.x / plan.W + 0.5) * 100;
  const y = typeof m.y === 'number' ? m.y : (f.pos.z / plan.D + 0.5) * 100;
  const map = { x, y, trim, ...(aim != null ? { aim } : { aim: null }) };
  const key = await setupKey(); if (!key) return;
  $('#editsay').textContent = '…';
  const r = await fetch('/api/viewer/map', { method: 'POST', headers: { 'content-type': 'application/json', 'x-qlx-setup': key },
    body: JSON.stringify({ id: S.sel, map }) }).then(x => x.json()).catch(e => ({ ok: false, message: e.message }));
  if (!r.ok) { $('#editsay').textContent = (r.message || 'FAILED').toUpperCase(); return; }
  if (r.fixtures?.[S.sel]) F.map = r.fixtures[S.sel];
  else F.map = { x, y, trim, ...(aim != null ? { aim } : {}) };
  $('#editsay').textContent = 'SAVED';
  S.framed = true; buildRig();
};
// Live preview of trim/aim without save.
function previewAim() {
  if (!S.sel || usePack()) return;
  const f = S.fx.get(S.sel); if (!f) return;
  const trim = +$('#trim').value; if (trim > 0) { f.pos.y = trim; f.g.position.y = trim; }
  const aimRaw = $('#aim').value;
  if (aimRaw !== '' && Number.isFinite(+aimRaw)) {
    const a = (+aimRaw) * Math.PI / 180;
    f.target.set(f.pos.x + 8 * Math.cos(a), TALENT, f.pos.z - 8 * Math.sin(a));
  }
  const head = f.g.children.find(c => c.isGroup || c.type === 'Group');
  if (head) head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), f.target.clone().sub(f.pos).normalize());
}
$('#trim').oninput = previewAim; $('#aim').oninput = previewAim;

// Hover: fixture id, label, level and colour. Click (plain): select for trim/aim.
const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
function pickFx(e) {
  ptr.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ptr, camera);
  const hit = ray.intersectObjects(rigG.children, true).find(h => h.object.userData.fx != null && !(h.object.material instanceof THREE.ShaderMaterial));
  return hit?.object.userData.fx ?? null;
}
renderer.domElement.addEventListener('pointermove', e => {
  const id = pickFx(e), tip = $('#tip');
  if (id == null) { tip.hidden = true; return; }
  const f = S.fx.get(id), F = S.show.fixtures[id] || {}, r = S.rig?.fixtures?.[id] || {};
  tip.innerHTML = `<span class="sw" style="background:${esc(f.colour)}"></span>${esc(id)} · ${esc(r.label || F.label || '')} · ${f.level}% · U${F.universe}/${F.address}`;
  tip.style.left = `${e.clientX + 14}px`; tip.style.top = `${e.clientY + 12}px`; tip.hidden = false;
});
renderer.domElement.addEventListener('pointerdown', e => {
  if (e.button !== 0 || usePack()) return;
  const id = pickFx(e);
  if (id == null) return;
  S.sel = id; syncEdit();
});

// ---- start ----
async function start() {
  const [look, vw] = await Promise.all([fetch('/api/look').then(r => r.json()), fetch('/api/viewer').then(r => r.json()).catch(() => ({}))]);
  S.show = look.show; S.pack = vw.pack || null;
  S.packOk = !!(S.pack && !(S.pack.problems || []).length);
  if (!S.packOk) S.mode = 'plain';
  else if (S.mode !== 'pack' && S.mode !== 'plain') S.mode = 'pack';
  if (S.packOk) {
    S.packRig = await fetch('/viewer/pack/rig.json').then(r => r.json()).catch(() => null);
    if (!S.packRig) S.packOk = false;
    if (S.packOk && S.pack.model) {
      new GLTFLoader().load('/viewer/pack/model.glb', g => {
        const scale = S.packRig?.units === 'm' ? 3.28084 : 1; g.scene.scale.setScalar(scale);
        // show: name prefixes of the top-level nodes to keep (a building model holds far more than the studio);
        // hide: node names to drop; clip: the box the model is cut to.
        const keep = Array.isArray(S.packRig?.show) && S.packRig.show.length ? S.packRig.show : null, hide = new Set(S.packRig?.hide || []);
        for (const o of g.scene.children) o.userData.base = (!keep || keep.some(p => o.name.startsWith(p))) && !hide.has(o.name);
        g.scene.traverse(o => { if (o.parent !== g.scene && hide.has(o.name)) o.visible = false; });
        const cl = S.packRig?.clip;
        if (cl) {
          const mn = new THREE.Vector3().fromArray(cl.min).multiplyScalar(scale), mx = new THREE.Vector3().fromArray(cl.max).multiplyScalar(scale);
          const planes = [[1, 0, 0, -mn.x], [-1, 0, 0, mx.x], [0, 1, 0, -mn.y], [0, -1, 0, mx.y], [0, 0, 1, -mn.z], [0, 0, -1, mx.z]].map(([x, y, z, c]) => new THREE.Plane(new THREE.Vector3(x, y, z), c));
          renderer.localClippingEnabled = true;
          g.scene.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material)) { m.clippingPlanes = planes; m.clipShadows = true; } });
        }
        g.scene.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
        S.model = g.scene; world.add(g.scene);
        layerButtons(); modelVis(); xray();
        setModelVisible(!!usePack());
        if (usePack()) { for (const o of [...world.children]) if (o.userData.floor) world.remove(o); }
        else if (S.box) floorFor(S.box);
        $('#layers').hidden = !usePack();
      }, undefined, err => { S.pack.problems = [...(S.pack.problems || []), `model.glb: ${err.message || err}`]; info(); });
    }
  }
  S.space = qs.get('space') || store.get('qlx.viewer.space') || null;
  spaces(); seg(); modeSeg(); toggles(); buildRig(); connect();
}
start().catch(e => { $('#info').textContent = `! ${e.message}`; });

setInterval(info, 500);
(function loop() { requestAnimationFrame(loop); controls.update(); renderer.render(scene, camera); })();
