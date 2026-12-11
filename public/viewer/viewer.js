// QLX viewer: the studio rig in 3D, following the look server's live levels. Taken from the KGO 3D studios viewer
// (src/studios/build/viewer_app.js there): the fixture heads, lens glow and soft additive beam, the perceptual
// brightness curve (level^0.55) with a per-type gain. The set is lit by real spot lights: lit fixtures are banked by
// where they aim and where from, and each bank becomes one shadowed spot light (see light()). Everything else
// in that viewer (building, cable, cameras, jib, green screen, cue player) stays in KGO 3D.
//
// Where the rig hangs: a label-driven room sketch (fixture labels.pos/orient → box GLB) when the show has those
// tags; else a viewer pack (/viewer/pack/…) such as the KGO3D studio GLB; else fixtures.<id>.map on a floor.
// Levels stay read-only on /ws. Coordinate-only label overrides POST to /api/viewer/labels (Setup).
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
const S = { show: null, space: null, pack: null, rig: null, fx: new Map(), order: [], unplaced: 0, linked: false, src: store.get('qlx.viewer.src') || 'live',
  beams: store.get('qlx.viewer.beams') !== '0', pools: store.get('qlx.viewer.light') !== '0', fps: 0, levelsAt: 0, model: null,
  mode: 'none', labels: [], sel: null, setupKey: store.get('qlx.setup') || '' };

function info() {
  const placed = S.fx.size, n = S.order.length;
  const lit = [...S.fx.values()].filter(f => f.level > 0).length;
  const lines = [
    S.mode === 'sketch' ? `SKETCH ${S.pack?.name || ''}${S.labels.length ? ` · ${S.labels.length} LABELS` : ''}`
      : S.pack ? `PACK ${S.pack.name}${S.pack.model ? '' : ' (NO MODEL)'}` : 'NO PACK · RIG FROM SHOW',
    `${placed}/${n} PLACED${S.unplaced ? ` · ${S.unplaced} UNPLACED` : ''} · ${lit} LIT`,
    S.levelsAt ? `LEVELS ${Math.max(0, Date.now() - S.levelsAt)} MS` : 'LEVELS —',
    ...(S.pack?.problems || []).slice(0, 3).map(p => `! ${p}`),
  ];
  $('#info').textContent = lines.join('\n');
}

function labelOf(id) {
  return S.labels.find(l => l.id === id) || (S.rig?.fixtures?.[id]?.pos ? {
    id, pos: S.rig.fixtures[id].pos, aim: S.rig.fixtures[id].target, label: S.rig.fixtures[id].label,
  } : null);
}
function selectFx(id) {
  S.sel = id || null;
  for (const f of S.fx.values()) {
    f.g.traverse(o => {
      if (!o.isMesh || o.material instanceof THREE.ShaderMaterial) return;
      if (!o.userData._baseEmissive && o.material.emissive) o.userData._baseEmissive = o.material.emissive.clone();
      if (o.material.emissive) o.material.emissive.copy(id && f.id === id ? new THREE.Color(0x3a6ea5) : (o.userData._baseEmissive || new THREE.Color(0x2b2f36)));
    });
  }
  const box = $('#sel'), L = id ? labelOf(id) : null;
  if (!id || !L) { box.hidden = true; drawPlan(); return; }
  box.hidden = false;
  $('#sel-id').textContent = `${id} · ${L.label || S.show?.fixtures?.[id]?.label || ''}`.trim().toUpperCase();
  $('#pos-x').value = L.pos[0]; $('#pos-y').value = L.pos[1]; $('#pos-z').value = L.pos[2];
  $('#sel-msg').textContent = '';
  drawPlan();
}
function planBounds() {
  const pts = S.labels.length ? S.labels : [...S.fx.values()].map(f => ({ pos: [f.pos.x, f.pos.y, f.pos.z] }));
  if (!pts.length) return { minX: -20, maxX: 20, minZ: -15, maxZ: 15 };
  const xs = pts.map(p => p.pos[0]), zs = pts.map(p => p.pos[2]);
  const pad = 6;
  return { minX: Math.min(...xs) - pad, maxX: Math.max(...xs) + pad, minZ: Math.min(...zs) - pad, maxZ: Math.max(...zs) + pad };
}
function drawPlan() {
  const svg = $('#plan'), sk = $('#sketch');
  const showPlan = S.mode === 'sketch' || S.labels.length || (S.rig && Object.keys(S.rig.fixtures || {}).length);
  sk.hidden = !showPlan;
  $('#sk-mode').textContent = S.mode === 'sketch' ? 'LABELS' : S.mode === 'studio' ? 'STUDIO PACK' : 'RIG';
  if (!showPlan) return;
  const b = planBounds(), W = 200, H = 140;
  const sx = x => ((x - b.minX) / Math.max(1e-6, b.maxX - b.minX)) * (W - 16) + 8;
  const sz = z => ((z - b.minZ) / Math.max(1e-6, b.maxZ - b.minZ)) * (H - 16) + 8;
  const marks = S.labels.length ? S.labels : [...S.fx.entries()].map(([id, f]) => ({ id, pos: [f.pos.x, f.pos.y, f.pos.z], label: S.show?.fixtures?.[id]?.label }));
  svg.replaceChildren();
  const floor = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  floor.setAttribute('class', 'floor'); floor.setAttribute('x', '4'); floor.setAttribute('y', '4'); floor.setAttribute('width', String(W - 8)); floor.setAttribute('height', String(H - 8));
  svg.append(floor);
  for (const m of marks) {
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('class', 'fx' + (S.sel === m.id ? ' on' : ''));
    c.setAttribute('cx', String(sx(m.pos[0]))); c.setAttribute('cy', String(sz(m.pos[2]))); c.setAttribute('r', '5');
    c.dataset.id = m.id; c.style.cursor = 'pointer';
    svg.append(c);
  }
  svg._map = { sx, sz, invX: px => b.minX + ((px - 8) / (W - 16)) * (b.maxX - b.minX), invZ: py => b.minZ + ((py - 8) / (H - 16)) * (b.maxZ - b.minZ) };
}

// ---- build the rig for one space ----
function clearRig() { for (const f of S.fx.values()) rigG.remove(f.g); S.fx.clear(); }
function floorFor(box) {
  for (const o of [...world.children]) if (o.userData.floor) world.remove(o);
  if (S.model) return;
  const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const w = Math.max(40, size.x + 20), d = Math.max(30, size.z + 20);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.9 })); floor.receiveShadow = true;
  floor.rotation.x = -Math.PI / 2; floor.position.set(c.x, 0, c.z); floor.userData.floor = true; world.add(floor);
  const grid = new THREE.GridHelper(Math.max(w, d), Math.round(Math.max(w, d) / 4), 0x3a404a, 0x2e333b); grid.position.set(c.x, 0.02, c.z); grid.userData.floor = true; world.add(grid);
  // Pipe grid at trim (16 ft, as the KGO studio rigging grid).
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
  const F = S.show.fixtures, scale = S.rig?.units === 'm' ? 3.28084 : 1, v = a => new THREE.Vector3(a[0] * scale, a[1] * scale, a[2] * scale);
  if (S.rig) {
    for (const id of sp.fixtures) {
      const r = S.rig.fixtures?.[id];
      if (!r?.pos) { S.unplaced++; continue; }
      const pos = v(r.pos), target = r.target ? v(r.target) : pos.clone().setY(TALENT);
      if (target.distanceTo(pos) < 0.01) target.y -= 1;
      S.fx.set(id, makeFixture(id, { pos, target, kind: r.kind || kindOf(r.type || F[id]?.profile), type: r.type || F[id]?.profile || '' }));
    }
  } else {
    // From the show: map {x, y} in % of the plan; the rest in rows, as the STAGE page lays them out.
    const n = sp.fixtures.length, W = Math.max(40, Math.sqrt(n) * 9), D = W * 0.75;
    const free = sp.fixtures.filter(id => !F[id]?.map), cols = Math.max(4, Math.ceil(Math.sqrt(free.length * 1.8))), rows = Math.ceil(free.length / cols);
    for (const id of sp.fixtures) {
      let m = F[id]?.map;
      if (!m) { const k = free.indexOf(id); m = { x: 6 + (88 * ((k % cols) + 0.5)) / cols, y: 8 + (84 * (Math.floor(k / cols) + 0.5)) / Math.max(rows, 1) }; }
      const pos = new THREE.Vector3((m.x / 100 - 0.5) * W, TRIM - 1, (m.y / 100 - 0.5) * D);
      const target = new THREE.Vector3(pos.x * 0.45, TALENT, pos.z * 0.45 + D * 0.08);
      S.fx.set(id, makeFixture(id, { pos, target, kind: kindOf(F[id]?.profile || F[id]?.label), type: F[id]?.profile || '' }));
    }
  }
  const box = new THREE.Box3(); for (const f of S.fx.values()) { box.expandByPoint(f.pos); box.expandByPoint(f.target); }
  if (box.isEmpty() && S.rig?.clip) { const k = S.rig.units === 'm' ? 3.28084 : 1; box.set(new THREE.Vector3().fromArray(S.rig.clip.min).multiplyScalar(k), new THREE.Vector3().fromArray(S.rig.clip.max).multiplyScalar(k)); }
  if (box.isEmpty()) box.set(new THREE.Vector3(-20, 0, -15), new THREE.Vector3(20, TRIM, 15));
  floorFor(box);
  S.box = box;
  frame(!!S.framed); S.framed = true;
  subscribe(); info(); drawPlan();
}
function frame(keep) {
  if (keep) return;
  const cam = S.rig?.camera, scale = S.rig?.units === 'm' ? 3.28084 : 1;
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
  const L = Object.entries(S.rig?.layers || {});
  for (const o of S.model.children) o.visible = o.userData.base !== false && !L.some(([k, ps]) => S.off.has(k) && startsAny(o.name, ps));
  for (const b of $('#layers').querySelectorAll('[data-layer]')) b.classList.toggle('on', !S.off.has(b.dataset.layer));
}
function xray() {
  $('#xray').classList.toggle('on', S.xray);
  if (!S.model) return;
  const list = S.rig?.xray;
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
  const row = $('#layers'); row.hidden = false;
  for (const b of row.querySelectorAll('[data-layer]')) b.remove();
  for (const k of Object.keys(S.rig?.layers || {})) {
    const b = document.createElement('button'); b.dataset.layer = k; b.textContent = k.toUpperCase(); b.title = `Show or hide ${k.toLowerCase()}`;
    b.onclick = () => { S.off.has(k) ? S.off.delete(k) : S.off.add(k); store.set('qlx.viewer.off', JSON.stringify([...S.off])); modelVis(); };
    row.insertBefore(b, $('#xray'));
  }
}
$('#xray').onclick = () => { S.xray = !S.xray; store.set('qlx.viewer.xray', S.xray ? '1' : '0'); xray(); };

addEventListener('keydown', e => {
  if (e.target.closest('input,select')) return;
  if (e.key === 'x' || e.key === 'X') { $('#xray').click(); return; }
  if (e.key === 'b' || e.key === 'B') $('#beams').click();
  else if (e.key === 'l' || e.key === 'L' || e.key === 'p' || e.key === 'P') $('#pools').click();
  else if (e.key === 'f' || e.key === 'F') frame(false);
});

// Hover / click: fixture tip and selection for sketch label overrides.
const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
function hitFx(e) {
  ptr.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  ray.setFromCamera(ptr, camera);
  return ray.intersectObjects(rigG.children, true).find(h => h.object.userData.fx != null && !(h.object.material instanceof THREE.ShaderMaterial));
}
renderer.domElement.addEventListener('pointermove', e => {
  const hit = hitFx(e);
  const tip = $('#tip');
  if (!hit) { tip.hidden = true; return; }
  const id = hit.object.userData.fx, f = S.fx.get(id), F = S.show.fixtures[id] || {}, r = S.rig?.fixtures?.[id] || {};
  tip.innerHTML = `<span class="sw" style="background:${esc(f.colour)}"></span>${esc(id)} · ${esc(r.label || F.label || '')} · ${f.level}% · U${F.universe}/${F.address}`;
  tip.style.left = `${e.clientX + 14}px`; tip.style.top = `${e.clientY + 12}px`; tip.hidden = false;
});
renderer.domElement.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  const hit = hitFx(e);
  if (hit) { e.stopPropagation(); selectFx(hit.object.userData.fx); }
});

// Plan: click selects; drag moves X/Z of the selection (coordinates only).
let drag = null;
$('#plan').addEventListener('pointerdown', e => {
  const t = e.target.closest('[data-id]');
  if (!t) return;
  selectFx(t.dataset.id);
  drag = { id: t.dataset.id, pid: e.pointerId };
  $('#plan').setPointerCapture(e.pointerId);
});
$('#plan').addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.pid || !svgMap()) return;
  const rect = $('#plan').getBoundingClientRect();
  const x = svgMap().invX(e.clientX - rect.left), z = svgMap().invZ(e.clientY - rect.top);
  const L = labelOf(drag.id); if (!L) return;
  L.pos = [Math.round(x * 10) / 10, L.pos[1], Math.round(z * 10) / 10];
  const row = S.labels.find(l => l.id === drag.id); if (row) row.pos = L.pos;
  $('#pos-x').value = L.pos[0]; $('#pos-z').value = L.pos[2];
  const f = S.fx.get(drag.id);
  if (f) { f.pos.set(L.pos[0], L.pos[1], L.pos[2]); f.g.position.copy(f.pos); }
  drawPlan();
});
$('#plan').addEventListener('pointerup', e => { if (drag && e.pointerId === drag.pid) drag = null; });
$('#plan').addEventListener('pointercancel', () => { drag = null; });
function svgMap() { return $('#plan')._map; }
$('#sel-clear').onclick = () => selectFx(null);
$('#sel-save').onclick = async () => {
  if (!S.sel) return;
  const pos = [+$('#pos-x').value, +$('#pos-y').value, +$('#pos-z').value];
  if (!pos.every(Number.isFinite)) { $('#sel-msg').textContent = 'BAD POS'; return; }
  $('#sel-msg').textContent = '…';
  const r = await fetch('/api/viewer/labels', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(S.setupKey ? { 'x-qlx-setup': S.setupKey } : {}) },
    body: JSON.stringify({ fixture: S.sel, pos }),
  }).then(res => res.json()).catch(e => ({ ok: false, message: e.message }));
  $('#sel-msg').textContent = r.ok ? 'SAVED' : (r.message || 'FAIL');
  if (r.setup === false) $('#sel-msg').textContent = 'SETUP PIN';
  if (r.ok) await reloadPack(r);
};

async function loadModel() {
  if (S.model) { world.remove(S.model); S.model = null; }
  if (!(S.pack?.model)) return;
  await new Promise((resolve, reject) => {
    new GLTFLoader().load('/viewer/pack/model.glb?t=' + Date.now(), g => {
      const scale = S.rig?.units === 'm' ? 3.28084 : 1; g.scene.scale.setScalar(scale);
      const keep = Array.isArray(S.rig?.show) && S.rig.show.length ? S.rig.show : null, hide = new Set(S.rig?.hide || []);
      for (const o of g.scene.children) o.userData.base = (!keep || keep.some(p => o.name.startsWith(p))) && !hide.has(o.name);
      g.scene.traverse(o => { if (o.parent !== g.scene && hide.has(o.name)) o.visible = false; });
      const cl = S.rig?.clip;
      if (cl) {
        const mn = new THREE.Vector3().fromArray(cl.min).multiplyScalar(scale), mx = new THREE.Vector3().fromArray(cl.max).multiplyScalar(scale);
        const planes = [[1, 0, 0, -mn.x], [-1, 0, 0, mx.x], [0, 1, 0, -mn.y], [0, -1, 0, mx.y], [0, 0, 1, -mn.z], [0, 0, -1, mx.z]].map(([x, y, z, c]) => new THREE.Plane(new THREE.Vector3(x, y, z), c));
        renderer.localClippingEnabled = true;
        g.scene.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material)) { m.clippingPlanes = planes; m.clipShadows = true; } });
      }
      g.scene.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      S.model = g.scene; world.add(g.scene);
      layerButtons(); modelVis(); xray();
      for (const o of [...world.children]) if (o.userData.floor) world.remove(o);
      resolve();
    }, undefined, err => { S.pack.problems = [...(S.pack.problems || []), `model.glb: ${err.message || err}`]; info(); reject(err); });
  }).catch(() => {});
}
async function reloadPack(vw) {
  if (vw?.pack) S.pack = vw.pack;
  if (vw?.mode) S.mode = vw.mode;
  if (vw?.labels) S.labels = vw.labels;
  else {
    const fresh = await fetch('/api/viewer').then(r => r.json()).catch(() => ({}));
    S.pack = fresh.pack || S.pack; S.mode = fresh.mode || S.mode; S.labels = fresh.labels || [];
  }
  if (S.pack && !(S.pack.problems || []).length) {
    S.rig = await fetch('/viewer/pack/rig.json?t=' + Date.now()).then(r => r.json()).catch(() => null);
    await loadModel();
  } else { S.rig = null; if (S.model) { world.remove(S.model); S.model = null; } }
  S.framed = false; buildRig(); drawPlan(); if (S.sel) selectFx(S.sel);
}

// ---- start ----
async function start() {
  const [look, vw] = await Promise.all([fetch('/api/look').then(r => r.json()), fetch('/api/viewer').then(r => r.json()).catch(() => ({}))]);
  S.show = look.show; S.pack = vw.pack || null; S.mode = vw.mode || (vw.pack ? 'studio' : 'none'); S.labels = vw.labels || [];
  if (S.pack && !(S.pack.problems || []).length) {
    S.rig = await fetch('/viewer/pack/rig.json').then(r => r.json()).catch(() => null);
    await loadModel();
  }
  S.space = qs.get('space') || store.get('qlx.viewer.space') || null;
  spaces(); seg(); toggles(); buildRig(); drawPlan(); connect();
}
start().catch(e => { $('#info').textContent = `! ${e.message}`; });

setInterval(info, 500);
(function loop() { requestAnimationFrame(loop); controls.update(); renderer.render(scene, camera); })();
