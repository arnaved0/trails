import * as store from './store.js';
import { TopoLayer, tilesFor, tileBytes, elevAt } from './dem.js';
import { search, trailsInRegion, trailForResult, routingData, SAC, hooks } from './osm.js';
import { buildGraph, hikeTo, hikeAlong, outAndBack, simplify } from './router.js';
import { decode, linkFor } from './polyline.js';
import { regionAround, regionOfLines, haversine } from './geo.js';
import { orderLines, stats, profile, climb, hikeHours, fmtDur, fmtKm, difficultyOf } from './route.js';
import { Profile } from './profile.js';
import { Locator, Session, keepAwake } from './nav.js';
import { toGPX, parseGPX, download } from './gpx.js';

const $ = id => document.getElementById(id);
const L = window.L;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const desktop = () => matchMedia('(min-width:900px)').matches;
const fmtE = m => Math.round(m).toLocaleString() + ' m';

let areaData = [];          // [{water, peaks, paths}] drawn on the offline terrain map
const app = { tab: 'explore', view: null, area: null, list: [], trail: null, session: null, follow: false, dl: {} };

/* ================= map ================= */
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([49.32, -123.07], 10);
L.control.scale({ imperial: false, position: 'bottomright' }).addTo(map);
const bases = {
  topo: { name: 'Topo', note: 'OpenTopoMap · needs internet', layer: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: '© OpenStreetMap contributors, SRTM | © OpenTopoMap (CC-BY-SA)' }) },
  offline: { name: 'Terrain', note: 'Works offline in downloaded areas', layer: new TopoLayer({ attribution: 'Terrain: AWS Terrain Tiles · Trails © OpenStreetMap contributors' }) },
  sat: { name: 'Satellite', note: 'Esri imagery · needs internet', layer: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' }) }
};
let baseKey = null;
const vec = L.layerGroup().addTo(map);           // lakes, peaks, other paths for the offline map
const others = L.layerGroup().addTo(map);        // trails found in the area
const routeLayer = L.layerGroup().addTo(map);    // the selected trail
const trackLayer = L.layerGroup().addTo(map);    // your recorded track
const meLayer = L.layerGroup().addTo(map);
let hoverMark = null;

function setBase(k, auto) {
  if (baseKey === k) return;
  if (baseKey) map.removeLayer(bases[baseKey].layer);
  baseKey = k; bases[k].layer.addTo(map); bases[k].layer.bringToBack();
  if (!auto) try { localStorage.setItem('base', k); } catch {}
  drawVectors();
  renderLayersMenu();
}
function renderLayersMenu() {
  $('layersMenu').innerHTML = Object.entries(bases).map(([k, b]) => `<button data-k="${k}" aria-pressed="${k === baseKey}">${b.name}<small>${b.note}</small></button>`).join('');
  $('layersMenu').querySelectorAll('button').forEach(b => b.onclick = () => { setBase(b.dataset.k); $('layersMenu').hidden = true; });
}
$('layersBtn').onclick = e => { e.stopPropagation(); $('layersMenu').hidden = !$('layersMenu').hidden; };
document.addEventListener('click', e => { if (!e.target.closest('#fab')) $('layersMenu').hidden = true; if (!e.target.closest('#top')) $('results').hidden = true; });

let savedBase = 'topo'; try { savedBase = localStorage.getItem('base') || 'topo'; } catch {}
setBase(navigator.onLine ? savedBase : 'offline', true);
function onlineChanged() {
  $('offlinePill').hidden = navigator.onLine;
  $('offlinePill').textContent = 'Offline · showing downloaded areas';
  if (!navigator.onLine && baseKey !== 'offline') setBase('offline', true);
}
addEventListener('online', onlineChanged); addEventListener('offline', onlineChanged); onlineChanged();

// area data (lakes, peaks, unnamed paths) drawn under the trails on the offline terrain map
function drawVectors() {
  vec.clearLayers();
  const showWater = baseKey === 'offline';
  for (const a of areaData) {
    if (showWater) for (const ring of a.water || []) L.polygon(ring, { stroke: false, fillColor: '#a9cfe6', fillOpacity: 1, interactive: false }).addTo(vec);
    for (const l of a.paths || []) L.polyline(l, { color: baseKey === 'sat' ? '#fff' : '#8b6f47', weight: 1.5, opacity: .7, dashArray: '4 4', interactive: false }).addTo(vec);
    if (showWater) for (const p of a.peaks || []) L.marker([p.lat, p.lon], { interactive: false, icon: L.divIcon({ className: 'peak', html: `▲ ${esc(p.name)}`, iconSize: [140, 14], iconAnchor: [6, 7] }) }).addTo(vec);
  }
}
async function loadSavedAreas() { try { areaData = (await store.all('areas')) || []; drawVectors(); } catch {} }

function sheetPad() { return desktop() ? { paddingTopLeft: [420, 70], paddingBottomRight: [70, 30] } : { paddingTopLeft: [30, 70], paddingBottomRight: [60, $('sheet').offsetHeight + 20] }; }
function fitTo(latlngs) { const b = L.latLngBounds(latlngs); if (b.isValid()) map.fitBounds(b, { ...sheetPad(), maxZoom: 16 }); }

/* ================= bottom sheet ================= */
const SIZES = ['peek', 'half', 'full'];
function setSheet(s) { const el = $('sheet'); SIZES.forEach(x => el.classList.toggle(x, x === s)); }
const sheetSize = () => SIZES.find(s => $('sheet').classList.contains(s));
$('handle').onclick = () => setSheet(SIZES[(SIZES.indexOf(sheetSize()) + 1) % 3]);
{ // drag the handle
  let y0 = null, h0 = 0;
  $('handle').addEventListener('pointerdown', e => { y0 = e.clientY; h0 = $('sheet').offsetHeight; $('handle').setPointerCapture(e.pointerId); });
  $('handle').addEventListener('pointerup', e => {
    if (y0 == null) return; const dy = e.clientY - y0; y0 = null;
    if (Math.abs(dy) < 8) return;
    const h = h0 - dy, vh = innerHeight;
    setSheet(h < vh * 0.3 ? 'peek' : h < vh * 0.7 ? 'half' : 'full');
  });
}
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => showTab(b.dataset.v));
function showTab(t) {
  app.tab = t;
  document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === t));
  if (t === 'explore') app.trail ? viewTrail(app.trail) : viewExplore();
  if (t === 'record') viewRecord();
  if (t === 'saved') viewSaved();
}
const body = () => $('body');
function render(html) { body().innerHTML = html; body().scrollTop = 0; }

function banner(msg, kind = '', action) {
  const b = $('banner');
  if (!msg) { b.hidden = true; return; }
  b.className = 'banner ' + kind; b.hidden = false; b.innerHTML = `<span>${esc(msg)}</span>`;
  if (action) { const btn = document.createElement('button'); btn.className = 'btn'; btn.textContent = action.label; btn.onclick = action.fn; b.append(btn); }
}

/* ================= my location ================= */
let meMark = null, accCircle = null;
const loc = new Locator(onFix, msg => { if (!loc.last) banner(msg, 'warn'); });
function setLocState(s) { $('locBtn').dataset.state = s; app.follow = s === 'follow'; }
$('locBtn').onclick = () => {
  const s = $('locBtn').dataset.state;
  if (s === 'off') { loc.start(); setLocState('follow'); if (loc.last) followPan([loc.last.lat, loc.last.lon], Math.max(map.getZoom(), 15)); else banner('Finding your location…'); }
  else if (s === 'on') { setLocState('follow'); if (loc.last) followPan([loc.last.lat, loc.last.lon]); }
  else if (!app.session) { loc.stop(); meLayer.clearLayers(); meMark = null; setLocState('off'); }
  else setLocState('on');
};
map.on('dragstart', () => { if (app.follow) setLocState('on'); });
// centre on a point within the part of the map that isn't covered by the panel
function followPan(ll, zoom) {
  const off = desktop() ? L.point(-200, 0) : L.point(0, $('sheet').offsetHeight / 2 - 20);
  const z = zoom ?? map.getZoom();
  map.setView(map.unproject(map.project(ll, z).add(off), z), z, { animate: true });
}

async function onFix(f) {
  if ($('banner').textContent.startsWith('Finding your location')) banner('');
  const ll = [f.lat, f.lon];
  if (!meMark) {
    accCircle = L.circle(ll, { radius: f.acc, color: '#1a73e8', weight: 1, fillOpacity: .12, interactive: false }).addTo(meLayer);
    meMark = L.marker(ll, { interactive: false, zIndexOffset: 1000, icon: L.divIcon({ className: '', iconSize: [18, 18], html: '<div class="me-wrap"><svg class="me-cone" viewBox="0 0 60 60" hidden><path d="M30 30 L18 2 A30 30 0 0 1 42 2 Z" fill="rgba(26,115,232,.35)"/></svg><div class="me"></div></div>' }) }).addTo(meLayer);
    if (app.follow) followPan(ll, Math.max(map.getZoom(), 15));
  } else { meMark.setLatLng(ll); accCircle.setLatLng(ll).setRadius(f.acc); }
  const cone = meMark.getElement()?.querySelector('.me-cone');
  if (cone) { const show = f.heading != null && !isNaN(f.heading) && (f.speed ?? 0) > 0.4; cone.hidden = !show; if (show) cone.style.transform = `rotate(${f.heading}deg)`; }
  if (app.follow) followPan(ll);
  if (app.session) {
    const e = await elevAt(f.lat, f.lon).catch(() => null);
    const s = app.session.add(f, e);
    trackLine?.setLatLngs(app.session.points.map(p => [p[0], p[1]]));
    updateNav(s, f, e);
    saveCurrentSoon();
  }
}

/* ================= cancel stale work ================= */
// A new search or trail cancels slow loads from the previous one (so it starts straight away),
// and every screen checks it is still current before drawing (so old loads never draw over it).
let ac = null, vt = 0;
function fresh() { ac?.abort(); ac = new AbortController(); return ac.signal; }
const isAbort = e => e?.name === 'AbortError';
const HIKE3D = location.hostname.endsWith('github.io') ? '/terrain/' : 'https://arnaved0.github.io/terrain/';

/* ================= popular hikes (data/hikes.json) ================= */
let DB = [];
const dbLayer = L.layerGroup().addTo(map);
async function loadDB() {
  try { DB = await (await fetch('data/hikes.json')).json(); } catch { DB = []; }
  dbLayer.clearLayers();
  for (const h of DB) L.circleMarker(h.dest.ll, { radius: 6, color: '#fff', weight: 2, fillColor: '#2d5a3d', fillOpacity: 1 }).addTo(dbLayer).bindTooltip(h.name).on('click', () => openTrail(dbTrail(h)));
  if (app.view === 'explore' && !app.area) viewExplore();
}
function dbTrail(h) {
  const oneWay = h.type === 'One way';
  return { id: 'db-' + h.id, name: h.name, kind: h.type, region: h.region, note: h.note, start: h.start, db: true, dirSet: true,
    oneWay: h.path, lines: [h.path], route: oneWay ? h.path : outAndBack(h.path), km: (oneWay ? 1 : 2) * h.oneWayKm };
}
const quick = new Map();      // id -> {km, gain, loss, hours}
let quickBusy = false;
async function fillQuick(items, redraw) {
  if (quickBusy) return; quickBusy = true;
  try {
    for (const it of items) {
      if (quick.has(it.id)) continue;
      const p = await profile(it.route, 50, 13);
      const { gain, loss } = climb(p.e); const km = (p.d[p.d.length - 1] || 0) / 1000;
      quick.set(it.id, { km, gain, loss, hours: hikeHours(km, gain, loss) });
      redraw();
    }
  } catch {} finally { quickBusy = false; }
}
function card(t, i, attr) {
  const q = quick.get(t.id), diff = q ? difficultyOf(t.difficulty, q.km, q.gain) : '';
  const bits = t.db ? [t.region, `${(q?.km ?? t.km).toFixed(1)} km`, t.kind] : [`${(q?.km ?? t.km).toFixed(1)} km`, SAC[t.difficulty]];
  if (q) bits.splice(t.db ? 2 : 1, 0, `${fmtE(q.gain)} up`, fmtDur(q.hours));
  return `<li><button class="card" ${attr}="${i}"><b>${esc(t.name)}</b><div class="meta">${diff ? `<span class="chip ${diff}">${diff}</span>` : ''}${esc(bits.filter(Boolean).join(' · '))}</div></button></li>`;
}

/* ================= explore ================= */
function viewExplore() {
  const my = ++vt;
  app.view = 'explore'; app.trail = null; routeLayer.clearLayers(); showHover(null);
  const c = map.getCenter(), here = [c.lat, c.lng];
  const near = DB.map(h => ({ h, d: haversine(h.dest.ll, here) })).sort((a, b) => a.d - b.d);
  if (!app.area) {
    const pop = near.slice(0, app.allPop ? near.length : 10).map(x => dbTrail(x.h));
    render(`<h2>Find a hike</h2>
      <div class="row"><button class="btn primary" id="here">Trails in this map view</button><button class="btn" id="near">Near me</button></div>
      <h3>Popular hikes</h3><p class="muted small">Full routes from the parking lot, closest to the map centre first.</p>
      <ul class="list" id="plist">${pop.map((t, i) => card(t, i, 'data-p')).join('')}</ul>
      ${!app.allPop && near.length > 10 ? `<div class="row"><button class="btn" id="allPop">Show all ${near.length}</button></div>` : ''}
      <div class="row"><button class="btn" id="imp">Open a GPX file</button></div>
      <div class="note">Tip: download a hike before you go. GPS works with no cell signal, and downloaded hikes show on the Terrain map offline.</div>`);
    const bind = () => body().querySelectorAll('[data-p]').forEach(b => b.onclick = () => openTrail(pop[+b.dataset.p]));
    bind();
    fillQuick(pop, () => { if (my !== vt) return; const ul = $('plist'); if (ul) { ul.innerHTML = pop.map((t, i) => card(t, i, 'data-p')).join(''); bind(); } });
    $('allPop') && ($('allPop').onclick = () => { app.allPop = true; viewExplore(); });
  } else {
    const r = app.area.r, inArea = near.filter(x => x.h.dest.ll[0] > r.S && x.h.dest.ll[0] < r.N && x.h.dest.ll[1] > r.W && x.h.dest.ll[1] < r.E).map(x => dbTrail(x.h));
    app.area.pop = inArea;
    render(`<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px"><h2>Trails here</h2><button class="back" id="here">Search this view again</button></div>
      ${inArea.length ? `<h3>Popular hikes here</h3><ul class="list" id="plist">${inArea.map((t, i) => card(t, i, 'data-p')).join('')}</ul><h3>All mapped trails</h3>` : ''}
      <p class="muted small" id="areaNote"></p><ul class="list" id="tlist"></ul>
      <div class="row"><button class="btn" id="clearArea">Back to popular hikes</button></div>`);
    body().querySelectorAll('[data-p]').forEach(b => b.onclick = () => openTrail(inArea[+b.dataset.p]));
    $('clearArea').onclick = () => { app.area = null; others.clearLayers(); viewExplore(); };
    renderList();
  }
  $('here').onclick = () => findTrails(viewBox());
  $('near') && ($('near').onclick = () => {
    if (loc.last) return findTrails(regionAround(loc.last.lat, loc.last.lon, 8));
    banner('Finding your location…'); loc.start(); setLocState('follow');
    const wait = setInterval(() => { if (loc.last) { clearInterval(wait); map.setView([loc.last.lat, loc.last.lon], 13); findTrails(regionAround(loc.last.lat, loc.last.lon, 8)); } }, 500);
  });
  $('imp') && ($('imp').onclick = () => $('gpxFile').click());
}
function viewBox() {
  // the visible map area, capped at about 16 km
  const b = map.getBounds(), c = map.getCenter();
  let r = { S: b.getSouth(), N: b.getNorth(), W: b.getWest(), E: b.getEast() };
  const km = haversine([r.S, c.lng], [r.N, c.lng]) / 1000, kmw = haversine([c.lat, r.W], [c.lat, r.E]) / 1000;
  if (km > 16 || kmw > 16) r = regionAround(c.lat, c.lng, 16);
  return r;
}

let findId = 0;
async function findTrails(r, title = 'Trails here') {
  const id = ++findId, signal = fresh();
  app.trail = null; app.area = { r, trails: [] };
  showTabButtons('explore'); app.view = 'loading'; vt++;
  routeLayer.clearLayers();
  render(`<h2>${esc(title)}</h2><div class="wait"><span class="spin"></span><span id="findMsg">Looking for trails…</span></div><p class="muted small">This can take up to a minute when the free trail servers are busy.</p>`);
  if (!desktop() && sheetSize() === 'peek') setSheet('half');
  hooks.onRetry = m => { if (m && $('findMsg')) $('findMsg').textContent = m; };
  try {
    const d = await trailsInRegion(r, signal);
    if (id !== findId) return;
    const c = map.getCenter();
    const named = d.trails.filter(t => t.id !== 'unnamed');
    app.area = { r, trails: named.map(t => ({ ...t, route: orderLines(t.lines) })), backup: d.backup };
    for (const t of app.area.trails) { let m = Infinity; for (const l of t.lines) for (const p of l) m = Math.min(m, haversine(p, [c.lat, c.lng])); t.dist = m; }
    app.area.trails.sort((a, b) => a.dist - b.dist);
    areaData = areaData.filter(a => !a.temp);
    areaData.push({ temp: true, water: d.water, peaks: d.peaks, paths: (d.trails.find(t => t.id === 'unnamed')?.lines) || [] });
    drawVectors(); drawOthers();
    if (app.tab === 'explore') viewExplore();
  } catch (e) {
    if (isAbort(e) || id !== findId) return;
    app.area = null;
    render(`<h2>${esc(title)}</h2><p class="err">Couldn’t load trails. The free trail servers are busy right now.</p><p class="muted small">${esc(e.message)}</p><div class="row"><button class="btn primary" id="again">Try again</button><button class="btn" id="home">Popular hikes</button></div>`);
    $('again').onclick = () => findTrails(r, title);
    $('home').onclick = () => viewExplore();
  }
}
function drawOthers() {
  others.clearLayers();
  for (const t of app.area?.trails || []) {
    if (app.trail && t.id === app.trail.id) continue;
    L.polyline(t.lines, { color: '#7c4d9e', weight: 3, opacity: .75 }).addTo(others).bindTooltip(t.name, { sticky: true }).on('click', () => openTrail(t));
  }
}
function renderList() {
  const ul = $('tlist'); if (!ul || !app.area) return;
  const ts = app.area.trails, my = vt;
  $('areaNote').textContent = ts.length ? `${ts.length} trail${ts.length > 1 ? 's' : ''} or trail sections, closest to the map centre first${app.area.backup ? ' (from the backup server)' : ''}. Open one and use “Full hike from parking” to get the whole route.` : 'No mapped trails in this view. Try zooming out or moving the map.';
  ul.innerHTML = ts.map((t, i) => card(t, i, 'data-i')).join('');
  ul.querySelectorAll('.card').forEach(b => {
    const t = ts[+b.dataset.i];
    b.onclick = () => openTrail(t);
    b.onmouseenter = () => { routeLayer.clearLayers(); L.polyline(t.lines, { color: '#f2b705', weight: 6 }).addTo(routeLayer); };
    b.onmouseleave = () => routeLayer.clearLayers();
  });
  fillQuick([...(app.area.pop || []), ...ts], () => { if (my === vt) renderListSoon(); });
}
let listT = 0; const renderListSoon = () => { clearTimeout(listT); listT = setTimeout(() => { if (app.view === 'explore') { const y = body().scrollTop; viewExplore(); body().scrollTop = y; } }, 300); };

/* ================= a trail ================= */
function openTrail(t) {
  fresh();
  app.trail = t; showTab('explore');
}
async function viewTrail(t) {
  const my = ++vt;
  app.view = 'trail'; app.trail = t;
  drawRoute(t); drawOthers(); fitTo(t.route.length ? t.route : t.lines.flat());
  const saved = await store.get('trails', t.id).catch(() => null);
  if (my !== vt) return;
  const full = t.db || t.auto;
  render(`<button class="back" id="back">‹ ${t.fromSaved ? 'Saved' : 'Hikes'}</button>
    <h2>${esc(t.name)}</h2>
    <p class="muted small" id="tsub">${esc([t.region, t.kind, SAC[t.difficulty]].filter(Boolean).join(' · '))}</p>
    ${t.start ? `<p class="small">Starts at <b>${esc(t.start.name)}</b>${t.kind ? ' · ' + esc(t.kind) : ''}</p>` : ''}
    ${t.note ? `<div class="note">${esc(t.note)}</div>` : ''}
    <div class="stats" id="tstats"><div><b>${(t.km || 0).toFixed(1)} km</b><span>Length</span></div><div><b>…</b><span>Elevation gain</span></div><div><b>…</b><span>Est. time</span></div><div><b>…</b><span>Highest point</span></div></div>
    <div class="profbox" id="prof"><div class="wait"><span class="spin"></span>Loading elevation…</div></div>
    ${full ? '' : `<div class="row"><button class="btn primary" id="fullb">Full hike from parking</button></div><p class="muted small" id="fullmsg">This is ${t.kind === 'GPX route' || t.kind === 'Your track' || t.kind === 'Shared route' ? 'the route as given' : 'only the mapped trail'}. Add the way from the nearest parking lot and back.</p>`}
    <div class="row"><button class="btn ${full ? 'primary' : ''}" id="go">Start</button><button class="btn" id="dlb">${saved?.downloaded ? 'Downloaded ✓' : 'Download'}</button></div>
    <div id="dlmsg" class="muted small"></div>
    <div class="row"><a class="btn" id="h3d" target="_blank" rel="noopener">Open in Hike3D</a><button class="btn" id="gpx">Export GPX</button></div>
    <div class="row"><a class="btn" id="dir" target="_blank" rel="noopener">Directions to start</a>${full ? '' : '<button class="btn" id="rev">Reverse direction</button>'}${saved ? '<button class="btn danger" id="rm">Remove</button>' : ''}</div>`);
  $('back').onclick = () => { app.trail = null; t.fromSaved ? showTab('saved') : viewExplore(); };
  const start = t.start?.ll || t.route[0];
  if (start) $('dir').href = `https://www.google.com/maps/dir/?api=1&destination=${start[0]},${start[1]}`;
  $('h3d').href = linkFor(HIKE3D, t.name, t.oneWay || t.route);
  $('go').onclick = () => startSession(t);
  $('rev') && ($('rev').onclick = () => { t.route = t.route.slice().reverse(); t.st = null; t.dirSet = true; viewTrail(t); });
  $('gpx').onclick = () => download(fileName(t.name) + '.gpx', toGPX(t.name, t.route.map(p => [p[0], p[1]])));
  $('dlb').onclick = () => saved?.downloaded ? null : downloadTrail(t);
  $('fullb') && ($('fullb').onclick = () => fullHikeFor(t));
  if ($('rm')) $('rm').onclick = async () => { await removeSaved(t.id); app.trail = null; showTab('saved'); };
  try {
    t.st ||= saved?.st || await stats(t.route);
    if (my !== vt) return;
    if (!t.dirSet) {                     // most hikes start at the bottom: begin at the lower end
      t.dirSet = true;
      const e = t.st.prof.e;
      if (e[0] > e[e.length - 1] + 30) { t.route = t.route.slice().reverse(); t.st = await stats(t.route); if (my !== vt) return; drawRoute(t); }
    }
    const s = t.st, diff = difficultyOf(t.difficulty, s.km, s.gain);
    $('tsub').innerHTML = `<span class="chip ${diff}">${diff}</span>${esc([t.region, t.db || t.auto ? '' : t.kind, SAC[t.difficulty]].filter(Boolean).join(' · '))}`;
    $('tstats').innerHTML = `<div><b>${s.km.toFixed(1)} km</b><span>Length${t.kind === 'Out & back' ? ', there and back' : ''}</span></div><div><b>${fmtE(s.gain)}</b><span>Elevation gain</span></div><div><b>${fmtDur(s.hours)}</b><span>Est. time</span></div><div><b>${fmtE(s.maxE)}</b><span>Highest point</span></div>`;
    new Profile($('prof'), { onPoint: p => showHover(p) }).set(s.prof);
  } catch (e) { if (my === vt) $('prof').innerHTML = `<p class="err small">Couldn’t load elevation: ${esc(e.message)}</p>`; }
}

// add the way from the best parking lot (and back) to a trail
async function fullHikeFor(t) {
  const signal = fresh(), my = vt;
  const btn = $('fullb'), msg = $('fullmsg');
  btn.disabled = true; btn.textContent = 'Finding the route…';
  hooks.onRetry = m => { if (m && msg) msg.textContent = m; };
  try {
    const b = regionOfLines([t.route], 0.1, 0);
    const pad = 0.04, area = { S: b.S - pad, N: b.N + pad, W: b.W - pad * 1.5, E: b.E + pad * 1.5 };
    msg.textContent = 'Loading paths, roads and parking lots around the trail…';
    const G = buildGraph(await routingData(area, signal));
    if (my !== vt) return;
    const res = hikeAlong(G, t.route, { orient: 'given', follow: 'boost' });
    if (res.error) throw new Error(res.error);
    const path = simplify(res.path, 3);
    openTrail(autoTrail(t.name, path, res.start, res.loop, t.region));
  } catch (e) {
    if (isAbort(e) || my !== vt) return;
    btn.disabled = false; btn.textContent = 'Full hike from parking';
    msg.textContent = 'Couldn’t work out the full route: ' + e.message;
  }
}
function autoTrail(name, path, start, loop, region) {
  return { id: 'auto-' + Math.round(path[path.length - 1][0] * 1e4) + '-' + Math.round(path[path.length - 1][1] * 1e4), name, kind: loop ? 'Loop' : 'Out & back', region, start: { name: start.name, ll: start.ll },
    auto: true, dirSet: true, oneWay: path, lines: [path], route: loop ? path.concat(path.slice(0, -1).reverse()) : outAndBack(path), km: 0 };
}
// a peak or other spot: the full hike from the best parking lot
async function hikeToSpot(r) {
  const db = DB.find(h => haversine(h.dest.ll, [r.lat, r.lon]) < 600);
  if (db) return openTrail(dbTrail(db));
  const signal = fresh(); app.trail = null; app.area = null; vt++;
  showTabButtons('explore'); app.view = 'loading';
  render(`<h2>${esc(r.name)}</h2><div class="wait"><span class="spin"></span><span id="findMsg">Finding the route from the nearest parking lot…</span></div><p class="muted small">This reads every mapped path and road around it, so it can take a little while.</p>`);
  hooks.onRetry = m => { if (m && $('findMsg')) $('findMsg').textContent = m; };
  try {
    const G = buildGraph(await routingData(regionAround(r.lat, r.lon, 16), signal));
    const res = hikeTo(G, [[r.lat, r.lon]]);
    if (res.error) throw new Error(res.error);
    openTrail(autoTrail(r.name, simplify(res.path, 3), res.start, false, (r.label || '').split(',').slice(1, 2).join('').trim()));
  } catch (e) {
    if (isAbort(e)) return;
    findTrails(regionAround(r.lat, r.lon, 8), `Trails near ${r.name}`);
    setTimeout(() => $('findMsg') && ($('findMsg').textContent = `Couldn’t find a full route (${e.message}). Looking for trails nearby…`), 50);
  }
}
function showHover(p) {
  if (hoverMark) { map.removeLayer(hoverMark); hoverMark = null; }
  if (p) hoverMark = L.circleMarker(p, { radius: 7, color: '#fff', weight: 3, fillColor: '#222', fillOpacity: 1 }).addTo(map);
}
function drawRoute(t) {
  routeLayer.clearLayers();
  if (!t) return;
  const lines = t.lines || [t.route];
  for (const l of lines) L.polyline(l, { color: '#fff', weight: 8, opacity: .9 }).addTo(routeLayer);
  for (const l of lines) L.polyline(l, { color: '#e4572e', weight: 5 }).addTo(routeLayer);
  const a = t.start?.ll || t.route[0], z = (t.oneWay || t.route)[(t.oneWay || t.route).length - 1];
  if (a) {
    const pin = c => L.divIcon({ className: '', html: `<div class="pin ${c}"></div>`, iconSize: [14, 14], iconAnchor: [7, 7] });
    L.marker(a, { icon: pin('start'), title: t.start?.name || 'Start' }).addTo(routeLayer);
    L.marker(z, { icon: pin('end'), title: 'Destination' }).addTo(routeLayer);
  }
}
const fileName = n => String(n).replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'route';

/* ================= downloads ================= */
async function downloadTrail(t) {
  const btn = $('dlb'), msg = $('dlmsg');
  btn.disabled = true; btn.textContent = 'Downloading…';
  store.persist();
  try {
    const all = t.route.length ? t.route : t.lines.flat();
    const b = regionOfLines([all], 0.15, 3);
    // terrain tiles: zoom 10–15, fewer zoom levels for very big areas
    let tiles = []; let zmax = 15;
    do { tiles = []; for (let z = 10; z <= zmax; z++) tiles.push(...tilesFor(b, z)); } while (tiles.length > 900 && --zmax > 12);
    let bytes = 0, done = 0, failed = 0;
    const work = tiles.slice();
    const worker = async () => {
      while (work.length) {
        const [z, x, y] = work.pop();
        try { const k = `${z}/${x}/${y}`; let buf = await store.get('tiles', k); if (!buf) { buf = await tileBytes(z, x, y); await store.put('tiles', k, buf); } bytes += buf.byteLength; }
        catch { failed++; }
        done++; if (msg) msg.textContent = `Map terrain ${done} / ${tiles.length}…`;
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (msg) msg.textContent = 'Trails, lakes and peaks for the area…';
    let area = null;
    try { hooks.onRetry = m => { if (m && msg) msg.textContent = m; }; const d = await trailsInRegion(b); area = { water: d.water, peaks: d.peaks, paths: d.trails.flatMap(x => x.lines) }; }
    catch { area = { water: [], peaks: [], paths: [] }; }
    await store.put('areas', t.id, area);
    t.st ||= await stats(t.route);
    const rec = { id: t.id, name: t.name, kind: t.kind, region: t.region, note: t.note, start: t.start, db: t.db, auto: t.auto, oneWay: t.oneWay, dirSet: true, difficulty: t.difficulty, lines: t.lines, route: t.route, km: t.km, st: t.st, downloaded: Date.now(), bytes, tiles: tiles.length, zmax };
    await store.put('trails', t.id, rec);
    await loadSavedAreas();
    if (app.trail === t) { btn.textContent = 'Downloaded ✓'; msg.textContent = `Saved for offline: ${(bytes / 1e6).toFixed(1)} MB${failed ? `, ${failed} map pieces failed (try again later)` : ''}. Switch to the Terrain map when you have no signal.`; }
  } catch (e) { btn.disabled = false; btn.textContent = 'Download'; if (msg) msg.textContent = 'Download failed: ' + e.message; }
}
async function removeSaved(id) {
  await store.del('trails', id); await store.del('areas', id); await loadSavedAreas();
  // terrain tiles are shared between downloads, so they are kept
}

/* ================= navigate / record ================= */
let trackLine = null, prof = null, tickT = 0;
async function startSession(trail, restore) {
  if (app.session) { banner('Finish the current hike first.', 'warn'); return; }
  if (trail && !restore && !trail.st) { banner('Loading the trail’s elevation…'); trail.st = await stats(trail.route); banner(''); }
  app.session = restore || new Session({ trail: trail ? { id: trail.id, name: trail.name, route: trail.route, prof: trail.st.prof } : null });
  loc.start(); setLocState('follow'); keepAwake(true);
  trackLayer.clearLayers();
  trackLine = L.polyline(app.session.points.map(p => [p[0], p[1]]), { color: '#1a73e8', weight: 4 }).addTo(trackLayer);
  if (trail) drawRoute(trail);
  showTab('record');
  if (loc.last) followPan([loc.last.lat, loc.last.lon], 16); else banner('Finding your location…');
  clearInterval(tickT); tickT = setInterval(() => updateNav(app.session.state(loc.last), loc.last), 1000);
  saveCurrentSoon();
}
function viewRecord() {
  app.view = 'record';
  if (!app.session) {
    render(`<h2>Record a hike</h2>
      <p class="muted">Track any hike, on a trail or off it. You’ll get distance, time, climb and a GPX file at the end.</p>
      <div class="row"><button class="btn primary" id="rec">Start recording</button></div>
      <div class="note">Keep this page open with the screen on while you record. Phones pause location for web pages that are in the background, so recording stops while the screen is off. To follow a trail instead, open it in Explore and press Start.</div>`);
    $('rec').onclick = () => startSession(null);
    return;
  }
  const s = app.session, t = s.trail;
  render(`<h2>${esc(t ? t.name : 'Recording')}</h2>
    <p class="muted small" id="navSub">${s.paused ? 'Paused' : 'Recording'}</p>
    ${t ? `<div class="bar"><i id="navBar" style="width:0%"></i></div>` : ''}
    <div class="big" id="navBig"></div>
    ${t ? '<div class="profbox" id="navProf"></div>' : ''}
    <div class="row"><button class="btn" id="pause">${s.paused ? 'Resume' : 'Pause'}</button><button class="btn" id="center">Centre on me</button></div>
    <div class="row"><button class="btn primary" id="finish">Finish</button></div>
    <div id="finishBox"></div>
    <p class="muted small">Keep the screen on: location pauses when the phone is locked.</p>`);
  if (t) { prof = new Profile($('navProf'), { onPoint: p => showHover(p) }); prof.set(t.prof); } else prof = null;
  $('pause').onclick = () => { s.paused ? s.resume() : s.pause(); viewRecord(); saveCurrentSoon(); };
  $('center').onclick = () => { setLocState('follow'); if (loc.last) followPan([loc.last.lat, loc.last.lon], Math.max(map.getZoom(), 15)); };
  $('finish').onclick = () => finishBox();
  updateNav(s.state(loc.last), loc.last);
}
function updateNav(s, f, elev) {
  if (!app.session || app.view !== 'record' || !$('navBig')) return;
  const t = app.session.trail;
  const cells = t && s.along != null ? [
    [fmtKm(s.left), 'Distance left'], [fmtDur(s.etaH), 'Time left (est.)'],
    [fmtE(s.upLeft), 'Climb left'], [fmtDur(s.elapsed / 3.6e6), 'Time']
  ] : [
    [fmtKm(s.dist), 'Distance'], [fmtDur(s.elapsed / 3.6e6), 'Time'],
    [fmtE(s.gain), 'Climbed'], [elev != null ? fmtE(elev) : f?.alt != null ? fmtE(f.alt) : '—', 'Elevation']
  ];
  $('navBig').innerHTML = cells.map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('');
  if (t && s.along != null) {
    $('navBar').style.width = (100 * s.along / app.session.total).toFixed(1) + '%';
    prof?.setYou(s.along);
    $('navSub').textContent = `${app.session.paused ? 'Paused' : 'Navigating'} · ${fmtKm(s.dist)} walked · ${fmtE(s.gain)} climbed`;
  } else if (t && !f) $('navSub').textContent = 'Waiting for GPS…';
  if (s.offRoute) { if (!app.offWarned) { navigator.vibrate?.([300, 150, 300]); app.offWarned = true; } banner(`Off route: ${Math.round(s.off)} m from the trail`, 'warn'); }
  else if (app.offWarned) { app.offWarned = false; banner(''); }
  if (s.justArrived) { navigator.vibrate?.(200); banner('You’ve reached the end of the trail', 'ok', { label: 'Finish', fn: () => { banner(''); finishBox(); } }); }
}
function finishBox() {
  const s = app.session; if (!s) return;
  const def = s.trail ? s.trail.name : `Hike on ${new Date(s.started).toLocaleDateString()}`;
  $('finishBox').innerHTML = `<div class="note"><label>Name this hike<input class="name" id="actName" value="${esc(def)}"></label>
    <div class="row"><button class="btn primary" id="save">Save</button><button class="btn danger" id="discard">Discard</button><button class="btn" id="keep">Keep going</button></div></div>`;
  $('save').onclick = async () => { const rec = s.toRecord($('actName').value.trim() || def); rec.id = 'act-' + s.started; await store.put('acts', rec.id, rec); endSession(); viewActivity(rec); };
  $('discard').onclick = () => { endSession(); viewRecord(); };
  $('keep').onclick = () => { $('finishBox').innerHTML = ''; };
  $('finishBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function endSession() {
  app.session = null; clearInterval(tickT); keepAwake(false); store.del('acts', 'current').catch(() => {});
  banner(''); app.offWarned = false; setLocState(loc.on ? 'on' : 'off');
}
let saveT = 0;
function saveCurrentSoon() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    const s = app.session; if (!s) return;
    store.put('acts', 'current', { trail: s.trail, id: s.id, points: s.points, started: s.started, pausedMs: s.pausedMs, paused: s.paused, pauseAt: s.pauseAt }).catch(() => {});
  }, 3000);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && app.session) { clearTimeout(saveT); saveT = 0; const s = app.session; store.put('acts', 'current', { trail: s.trail, id: s.id, points: s.points, started: s.started, pausedMs: s.pausedMs, paused: s.paused, pauseAt: s.pauseAt }).catch(() => {}); } });

/* ================= saved ================= */
async function viewSaved() {
  const my = ++vt;
  app.view = 'saved';
  render(`<h2>Saved</h2><div class="wait"><span class="spin"></span>Loading…</div>`);
  const [trails, acts, use] = await Promise.all([store.all('trails').catch(() => []), store.all('acts').catch(() => []), store.usage()]);
  if (my !== vt) return;
  const list = acts.filter(a => a.id !== 'current').sort((a, b) => b.started - a.started);
  render(`<h2>Saved</h2>
    <h3>Downloaded trails</h3>
    ${trails.length ? `<ul class="list">${trails.map((t, i) => `<li><button class="card" data-t="${i}"><b>${esc(t.name)}</b><div class="meta"><span class="chip dl">Offline</span>${t.st ? `${t.st.km.toFixed(1)} km · ${fmtE(t.st.gain)} up` : ''} · ${((t.bytes || 0) / 1e6).toFixed(1)} MB</div></button></li>`).join('')}</ul>` : '<p class="muted small">Nothing downloaded yet. Open a trail and press Download.</p>'}
    <h3>Your hikes</h3>
    ${list.length ? `<ul class="list">${list.map((a, i) => `<li><button class="card" data-a="${i}"><b>${esc(a.name)}</b><div class="meta">${new Date(a.started).toLocaleDateString()} · ${fmtKm(a.dist)} · ${fmtE(a.gain)} up · ${fmtDur(a.elapsed / 3.6e6)}</div></button></li>`).join('')}</ul>` : '<p class="muted small">Recorded hikes appear here.</p>'}
    <div class="row"><button class="btn" id="imp">Open a GPX file</button></div>
    ${use?.usage ? `<p class="muted small">Using ${(use.usage / 1e6).toFixed(0)} MB of storage on this device.</p>` : ''}`);
  body().querySelectorAll('[data-t]').forEach(b => b.onclick = () => { const t = trails[+b.dataset.t]; openTrail({ ...t, fromSaved: true }); });
  body().querySelectorAll('[data-a]').forEach(b => b.onclick = () => viewActivity(list[+b.dataset.a]));
  $('imp').onclick = () => $('gpxFile').click();
}
async function viewActivity(a) {
  const my = ++vt;
  app.view = 'activity'; showTabButtons('saved');
  const pts = a.points.map(p => [p[0], p[1]]);
  trackLayer.clearLayers(); routeLayer.clearLayers();
  if (pts.length > 1) { L.polyline(pts, { color: '#1a73e8', weight: 4 }).addTo(trackLayer); fitTo(pts); }
  render(`<button class="back" id="back">‹ Saved</button><h2>${esc(a.name)}</h2>
    <p class="muted small">${new Date(a.started).toLocaleString()}${a.trailName ? ' · ' + esc(a.trailName) : ''}</p>
    <div class="stats"><div><b>${fmtKm(a.dist)}</b><span>Distance</span></div><div><b>${fmtDur(a.elapsed / 3.6e6)}</b><span>Time</span></div><div><b>${fmtE(a.gain)}</b><span>Climbed</span></div><div><b>${a.dist > 50 ? ((a.dist / 1000) / (a.elapsed / 3.6e6)).toFixed(1) + ' km/h' : '—'}</b><span>Avg speed</span></div></div>
    <div class="profbox" id="aprof"></div>
    <div class="row"><button class="btn" id="gpx">Export GPX</button><button class="btn" id="follow">Follow this route</button></div>
    <div class="row"><a class="btn" id="h3d" target="_blank" rel="noopener">Open in Hike3D</a></div>
    <div class="row"><button class="btn danger" id="del">Delete</button></div>`);
  $('back').onclick = () => { trackLayer.clearLayers(); showTab('saved'); };
  $('gpx').onclick = () => download(fileName(a.name) + '.gpx', toGPX(a.name, a.points));
  $('follow').onclick = () => { if (pts.length < 2) return; openTrail({ id: 'act-route-' + a.id, name: a.name, kind: 'Your track', lines: [pts], route: pts, km: a.dist / 1000 }); };
  $('del').onclick = async () => { await store.del('acts', a.id); trackLayer.clearLayers(); showTab('saved'); };
  if (pts.length > 1) $('h3d').href = linkFor(HIKE3D, a.name, pts); else $('h3d').hidden = true;
  if (pts.length > 1) { try { const p = await profile(pts); if (my === vt) new Profile($('aprof'), { onPoint: showHover }).set(p); } catch {} }
}
function showTabButtons(t) { app.tab = t; document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === t)); }

/* ================= search ================= */
$('searchForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('q').value.trim(); if (!q) return;
  $('q').blur();
  const box = $('results'); box.hidden = false;
  const norm = x => x.toLowerCase().normalize('NFD').replace(/[̀-ͯ’'.]/g, '');
  const local = DB.filter(h => norm(h.name + ' ' + h.region + ' ' + h.dest.name).includes(norm(q)));
  const K = { mountain: 'Peak', trail: 'Trail', park: 'Park', place: 'Place' };
  const show = (res, waiting, err) => {
    box.innerHTML = '';
    for (const h of local) {
      const b = document.createElement('button'); b.className = 'res';
      b.innerHTML = `<i>Popular</i><div><b>${esc(h.name)}</b><span>${esc(h.region)} · full route from ${esc(h.start.name)}</span></div>`;
      b.onclick = () => { box.hidden = true; openTrail(dbTrail(h)); };
      box.append(b);
    }
    for (const r of res) {
      const b = document.createElement('button'); b.className = 'res';
      b.innerHTML = `<i>${K[r.kind]}</i><div><b>${esc(r.name)}${r.ele ? ' · ' + r.ele.toLocaleString() + ' m' : ''}</b><span>${esc(r.label)}</span></div>`;
      b.onclick = () => { box.hidden = true; pick(r); };
      box.append(b);
    }
    if (waiting) box.insertAdjacentHTML('beforeend', '<div class="wait" style="padding:10px 14px"><span class="spin"></span>Searching OpenStreetMap…</div>');
    if (err) box.insertAdjacentHTML('beforeend', `<p class="${local.length ? 'muted' : 'err'} small" style="padding:10px 14px;margin:0">${esc(err)}</p>`);
  };
  show([], true);
  const my = ++app.searchId;
  try {
    const res = await search(q);
    if (my !== app.searchId) return;
    show(res, false, res.length || local.length ? '' : 'Nothing found. Try adding a region, like “Black Tusk BC”.');
  } catch (err) { if (my === app.searchId) show([], false, err.message); }
};
app.searchId = 0;
async function pick(r) {
  if (r.kind === 'mountain') return hikeToSpot(r);
  if (r.kind === 'trail') {
    const signal = fresh(); app.trail = null; app.area = null; vt++;
    showTabButtons('explore'); app.view = 'loading';
    render(`<h2>${esc(r.name)}</h2><div class="wait"><span class="spin"></span><span id="findMsg">Finding the whole trail…</span></div>`);
    hooks.onRetry = m => { if (m && $('findMsg')) $('findMsg').textContent = m; };
    try {
      const t = await trailForResult(r, signal);
      if (!t?.lines?.length) throw new Error('no route');
      openTrail({ ...t, route: orderLines(t.lines) });
    } catch (e) { if (isAbort(e)) return; map.setView([r.lat, r.lon], 14); findTrails(regionAround(r.lat, r.lon, 5), `Trails near ${r.name}`); }
    return;
  }
  if (r.bbox) map.fitBounds([[r.bbox.S, r.bbox.W], [r.bbox.N, r.bbox.E]], { ...sheetPad(), maxZoom: 14 }); else map.setView([r.lat, r.lon], 13);
  findTrails(regionAround(r.lat, r.lon, 10), `Trails near ${r.name}`);
}

/* ================= GPX import ================= */
$('gpxFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const g = parseGPX(await f.text());
    const route = orderLines(g.lines);
    openTrail({ id: 'gpx-' + Date.now(), name: g.name, kind: 'GPX route', lines: g.lines, route, km: g.lines.reduce((s, l) => s + l.reduce((a, p, i) => i ? a + haversine(l[i - 1], p) : 0, 0), 0) / 1000 });
  } catch (err) { banner(err.message, 'warn'); setTimeout(() => banner(''), 5000); }
};

/* ================= start-up ================= */
setSheet(desktop() ? 'full' : 'half');
viewExplore();
loadSavedAreas();
loadDB().then(openFromLink);
// links from Hike3D (or shared): ?name=…&route=<encoded polyline>, or ?bbox=S,W,N,E
function openFromLink() {
  const q = new URLSearchParams(location.search);
  try {
    if (q.get('route')) {
      const pts = decode(q.get('route'));
      if (pts.length > 1) {
        const name = q.get('name') || 'Shared route';
        const db = DB.find(h => haversine(h.path[h.path.length - 1], pts[pts.length - 1]) < 300 && haversine(h.path[0], pts[0]) < 300);
        openTrail(db ? dbTrail(db) : { id: 'link-' + q.get('route').slice(0, 24), name, kind: 'Shared route', lines: [pts], route: pts, km: pts.reduce((s, p, i) => i ? s + haversine(pts[i - 1], p) : 0, 0) / 1000 });
      }
    } else if (q.get('bbox')) {
      const [S, W, N, E] = q.get('bbox').split(',').map(Number);
      if ([S, W, N, E].every(isFinite)) { map.fitBounds([[S, W], [N, E]], sheetPad()); findTrails({ S, W, N, E }, q.get('name') ? `Trails near ${q.get('name')}` : 'Trails here'); }
    }
  } catch {}
  if (q.has('route') || q.has('bbox')) history.replaceState(null, '', location.pathname);
}
store.get('acts', 'current').then(cur => {
  if (!cur || !cur.points) return;
  banner('You have a hike in progress', '', { label: 'Resume', fn: () => {
    banner('');
    const s = new Session({ trail: cur.trail, id: cur.id, points: cur.points, started: cur.started, pausedMs: cur.pausedMs });
    if (cur.paused) { s.paused = true; s.pauseAt = cur.pauseAt; }
    startSession(cur.trail ? { ...cur.trail, st: { prof: cur.trail.prof } } : null, s);
  } });
}).catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
window.trailsApp = { app, map, findTrails, openTrail, loc };
