import * as store from './store.js';
import { TopoLayer, tilesFor, tileBytes, elevAt } from './dem.js';
import { search, trailsInRegion, trailForResult, SAC, hooks } from './osm.js';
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

/* ================= explore ================= */
function viewExplore() {
  app.view = 'explore'; app.trail = null; routeLayer.clearLayers(); hoverMark = null;
  if (!app.area) {
    render(`<h2>Find a hike</h2>
      <p class="muted">Search above, or move the map to where you want to hike and look for trails there.</p>
      <div class="row"><button class="btn primary" id="here">Trails in this map view</button><button class="btn" id="near">Near me</button></div>
      <div class="row"><button class="btn" id="imp">Open a GPX file</button></div>
      <div class="note">Tip: download a trail before you go. Your location works with no cell signal, and downloaded trails show on the Terrain map offline.</div>`);
  } else {
    render(`<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px"><h2>Trails here</h2><button class="back" id="here">Search this view again</button></div>
      <p class="muted small" id="areaNote"></p><ul class="list" id="tlist"></ul>`);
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
  // the visible map area, not under the panel, capped at about 16 km
  const b = map.getBounds(), c = map.getCenter();
  let r = { S: b.getSouth(), N: b.getNorth(), W: b.getWest(), E: b.getEast() };
  const km = haversine([r.S, c.lng], [r.N, c.lng]) / 1000, kmw = haversine([c.lat, r.W], [c.lat, r.E]) / 1000;
  if (km > 16 || kmw > 16) r = regionAround(c.lat, c.lng, 16);
  return r;
}

let findId = 0;
async function findTrails(r) {
  const id = ++findId;
  app.area = { r, loading: true, trails: [] };
  showTab('explore');
  render(`<h2>Trails here</h2><div class="wait"><span class="spin"></span><span id="findMsg">Looking for trails…</span></div><p class="muted small">This can take up to a minute when the free trail servers are busy.</p>`);
  if (!desktop() && sheetSize() === 'peek') setSheet('half');
  hooks.onRetry = m => { if (m && $('findMsg')) $('findMsg').textContent = m; };
  try {
    const d = await trailsInRegion(r);
    if (id !== findId) return;
    const c = map.getCenter();
    const named = d.trails.filter(t => t.id !== 'unnamed');
    app.area = { r, trails: named.map(t => ({ ...t, route: orderLines(t.lines) })), backup: d.backup };
    app.area.trails.forEach(t => { t.dist = Math.min(...t.lines.map(l => Math.min(...l.map(p => haversine(p, [c.lat, c.lng]))))); });
    app.area.trails.sort((a, b) => a.dist - b.dist);
    areaData = areaData.filter(a => !a.temp);
    areaData.push({ temp: true, water: d.water, peaks: d.peaks, paths: (d.trails.find(t => t.id === 'unnamed')?.lines) || [] });
    drawVectors(); drawOthers();
    viewExplore();
  } catch (e) {
    if (id !== findId) return;
    app.area = null;
    render(`<h2>Trails here</h2><p class="err">Couldn’t load trails. The free trail servers are busy right now.</p><p class="muted small">${esc(e.message)}</p><div class="row"><button class="btn primary" id="again">Try again</button></div>`);
    $('again').onclick = () => findTrails(r);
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
  const ul = $('tlist'); if (!ul) return;
  const ts = app.area.trails;
  $('areaNote').textContent = ts.length ? `${ts.length} trail${ts.length > 1 ? 's' : ''}, closest to the map centre first${app.area.backup ? ' (from the backup server)' : ''}.` : 'No mapped trails in this view. Try zooming out or moving the map.';
  ul.innerHTML = ts.map((t, i) => {
    const q = t.quick;
    const diff = q ? difficultyOf(t.difficulty, q.km, q.gain) : '';
    return `<li><button class="card" data-i="${i}"><b>${esc(t.name)}</b><div class="meta">${diff ? `<span class="chip ${diff}">${diff}</span>` : ''}${q ? `${q.km.toFixed(1)} km · ${fmtE(q.gain)} up · ${fmtDur(q.hours)}` : `${t.km.toFixed(1)} km · …`}${SAC[t.difficulty] ? ' · ' + SAC[t.difficulty] : ''}</div></button></li>`;
  }).join('');
  ul.querySelectorAll('.card').forEach(b => {
    const t = ts[+b.dataset.i];
    b.onclick = () => openTrail(t);
    b.onmouseenter = () => { routeLayer.clearLayers(); L.polyline(t.lines, { color: '#f2b705', weight: 6 }).addTo(routeLayer); };
    b.onmouseleave = () => routeLayer.clearLayers();
  });
  quickStats();
}
// fill in climb and time for list cards, a few at a time, with coarse terrain
let quickRunning = false;
async function quickStats() {
  if (quickRunning) return; quickRunning = true;
  try {
    for (const t of app.area?.trails || []) {
      if (t.quick) continue;
      const p = await profile(t.route, 40, 14);
      const { gain, loss } = climb(p.e);
      const km = (p.d[p.d.length - 1] || 0) / 1000;
      t.quick = { km, gain, loss, hours: hikeHours(km, gain, loss) };
      if (app.view === 'explore') renderListSoon();
    }
  } finally { quickRunning = false; }
}
let listT = 0; const renderListSoon = () => { clearTimeout(listT); listT = setTimeout(() => app.view === 'explore' && renderList(), 150); };

/* ================= a trail ================= */
async function openTrail(t) {
  app.trail = t; showTab('explore');
}
async function viewTrail(t) {
  app.view = 'trail'; app.trail = t;
  drawRoute(t); drawOthers(); fitTo(t.route.length ? t.route : t.lines.flat());
  const saved = await store.get('trails', t.id).catch(() => null);
  render(`<button class="back" id="back">‹ ${t.fromSaved ? 'Saved' : 'Trails'}</button>
    <h2>${esc(t.name)}</h2>
    <p class="muted small" id="tsub">${esc([t.kind, SAC[t.difficulty]].filter(Boolean).join(' · '))}</p>
    <div class="stats" id="tstats"><div><b>${(t.km || 0).toFixed(1)} km</b><span>Length</span></div><div><b>…</b><span>Elevation gain</span></div><div><b>…</b><span>Est. time</span></div><div><b>…</b><span>Highest point</span></div></div>
    <div class="profbox" id="prof"><div class="wait"><span class="spin"></span>Loading elevation…</div></div>
    <div class="row"><button class="btn primary" id="go">Start</button><button class="btn" id="dlb">${saved?.downloaded ? 'Downloaded ✓' : 'Download'}</button></div>
    <div id="dlmsg" class="muted small"></div>
    <div class="row"><button class="btn" id="rev">Reverse direction</button><button class="btn" id="gpx">Export GPX</button></div>
    <div class="row"><a class="btn" id="dir" target="_blank" rel="noopener">Directions to start</a>${saved ? '<button class="btn danger" id="rm">Remove</button>' : ''}</div>`);
  $('back').onclick = () => { app.trail = null; t.fromSaved ? showTab('saved') : viewExplore(); };
  const start = t.route[0];
  if (start) $('dir').href = `https://www.google.com/maps/dir/?api=1&destination=${start[0]},${start[1]}`;
  $('go').onclick = () => startSession(t);
  $('rev').onclick = () => { t.route = t.route.slice().reverse(); t.st = null; t.dirSet = true; viewTrail(t); };
  $('gpx').onclick = () => download(fileName(t.name) + '.gpx', toGPX(t.name, t.route.map(p => [p[0], p[1]])));
  $('dlb').onclick = () => saved?.downloaded ? null : downloadTrail(t);
  if ($('rm')) $('rm').onclick = async () => { await removeSaved(t.id); app.trail = null; showTab('saved'); };
  // stats with full-detail elevation (works offline if downloaded)
  try {
    t.st ||= saved?.st || await stats(t.route);
    if (app.trail !== t) return;
    if (!t.dirSet) {                     // most hikes start at the bottom: begin at the lower end
      t.dirSet = true;
      const e = t.st.prof.e;
      if (e[0] > e[e.length - 1] + 30) { t.route = t.route.slice().reverse(); t.st = await stats(t.route); drawRoute(t); if (app.trail !== t) return; }
    }
    const s = t.st, diff = difficultyOf(t.difficulty, s.km, s.gain);
    $('tsub').innerHTML = `<span class="chip ${diff}">${diff}</span>${esc([t.kind, SAC[t.difficulty]].filter(Boolean).join(' · '))}`;
    $('tstats').innerHTML = `<div><b>${s.km.toFixed(1)} km</b><span>Length</span></div><div><b>${fmtE(s.gain)}</b><span>Elevation gain</span></div><div><b>${fmtDur(s.hours)}</b><span>Est. time</span></div><div><b>${fmtE(s.maxE)}</b><span>Highest point</span></div>`;
    const pr = new Profile($('prof'), { onPoint: p => showHover(p) });
    pr.set(s.prof);
  } catch (e) { $('prof').innerHTML = `<p class="err small">Couldn’t load elevation: ${esc(e.message)}</p>`; }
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
  if (t.route.length) {
    const pin = c => L.divIcon({ className: '', html: `<div class="pin ${c}"></div>`, iconSize: [14, 14], iconAnchor: [7, 7] });
    L.marker(t.route[0], { icon: pin('start'), title: 'Start' }).addTo(routeLayer);
    L.marker(t.route[t.route.length - 1], { icon: pin('end'), title: 'End' }).addTo(routeLayer);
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
    const rec = { id: t.id, name: t.name, kind: t.kind, difficulty: t.difficulty, lines: t.lines, route: t.route, km: t.km, st: t.st, downloaded: Date.now(), bytes, tiles: tiles.length, zmax };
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
  app.view = 'saved';
  render(`<h2>Saved</h2><div class="wait"><span class="spin"></span>Loading…</div>`);
  const [trails, acts, use] = await Promise.all([store.all('trails').catch(() => []), store.all('acts').catch(() => []), store.usage()]);
  if (app.view !== 'saved') return;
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
  app.view = 'activity'; showTabButtons('saved');
  const pts = a.points.map(p => [p[0], p[1]]);
  trackLayer.clearLayers(); routeLayer.clearLayers();
  if (pts.length > 1) { L.polyline(pts, { color: '#1a73e8', weight: 4 }).addTo(trackLayer); fitTo(pts); }
  render(`<button class="back" id="back">‹ Saved</button><h2>${esc(a.name)}</h2>
    <p class="muted small">${new Date(a.started).toLocaleString()}${a.trailName ? ' · ' + esc(a.trailName) : ''}</p>
    <div class="stats"><div><b>${fmtKm(a.dist)}</b><span>Distance</span></div><div><b>${fmtDur(a.elapsed / 3.6e6)}</b><span>Time</span></div><div><b>${fmtE(a.gain)}</b><span>Climbed</span></div><div><b>${a.dist > 50 ? ((a.dist / 1000) / (a.elapsed / 3.6e6)).toFixed(1) + ' km/h' : '—'}</b><span>Avg speed</span></div></div>
    <div class="profbox" id="aprof"></div>
    <div class="row"><button class="btn" id="gpx">Export GPX</button><button class="btn" id="follow">Follow this route</button></div>
    <div class="row"><button class="btn danger" id="del">Delete</button></div>`);
  $('back').onclick = () => { trackLayer.clearLayers(); showTab('saved'); };
  $('gpx').onclick = () => download(fileName(a.name) + '.gpx', toGPX(a.name, a.points));
  $('follow').onclick = () => { if (pts.length < 2) return; openTrail({ id: 'act-route-' + a.id, name: a.name, kind: 'Your track', lines: [pts], route: pts, km: a.dist / 1000 }); };
  $('del').onclick = async () => { await store.del('acts', a.id); trackLayer.clearLayers(); showTab('saved'); };
  if (pts.length > 1) { try { const p = await profile(pts); new Profile($('aprof'), { onPoint: showHover }).set(p); } catch {} }
}
function showTabButtons(t) { app.tab = t; document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === t)); }

/* ================= search ================= */
$('searchForm').onsubmit = async e => {
  e.preventDefault();
  const q = $('q').value.trim(); if (!q) return;
  $('q').blur();
  const box = $('results'); box.hidden = false; box.innerHTML = '<div class="wait" style="padding:10px 14px"><span class="spin"></span>Searching…</div>';
  try {
    const res = await search(q);
    if (!res.length) { box.innerHTML = '<p class="muted" style="padding:12px 14px;margin:0">Nothing found. Try adding a region, like “Black Tusk BC”.</p>'; return; }
    const K = { mountain: 'Peak', trail: 'Trail', park: 'Park', place: 'Place' };
    box.innerHTML = '';
    for (const r of res) {
      const b = document.createElement('button'); b.className = 'res';
      b.innerHTML = `<i>${K[r.kind]}</i><div><b>${esc(r.name)}${r.ele ? ' · ' + r.ele.toLocaleString() + ' m' : ''}</b><span>${esc(r.label)}</span></div>`;
      b.onclick = () => { box.hidden = true; pick(r); };
      box.append(b);
    }
  } catch (err) { box.innerHTML = `<p class="err" style="padding:12px 14px;margin:0">${esc(err.message)}</p>`; }
};
async function pick(r) {
  if (r.kind === 'trail') {
    showTab('explore');
    render(`<h2>${esc(r.name)}</h2><div class="wait"><span class="spin"></span><span id="findMsg">Finding the whole trail…</span></div>`);
    hooks.onRetry = m => { if (m && $('findMsg')) $('findMsg').textContent = m; };
    try {
      const t = await trailForResult(r);
      if (!t?.lines?.length) throw new Error('no route');
      openTrail({ ...t, route: orderLines(t.lines) });
    } catch { map.setView([r.lat, r.lon], 14); findTrails(regionAround(r.lat, r.lon, 5)); }
  } else {
    if (r.bbox && r.kind !== 'mountain') map.fitBounds([[r.bbox.S, r.bbox.W], [r.bbox.N, r.bbox.E]], { ...sheetPad(), maxZoom: 14 });
    else map.setView([r.lat, r.lon], 13);
    findTrails(regionAround(r.lat, r.lon, r.kind === 'mountain' ? 8 : 10));
  }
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
