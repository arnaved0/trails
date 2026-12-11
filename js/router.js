// Route finder over OpenStreetMap paths and roads.
// Finds the full hike: from the best parking lot or trailhead, along mapped trails, to a summit,
// lake, viewpoint or the far end of a trail — then back.
// Pure JS (no DOM) so it runs in the browser and in Node (to build the hike list).

const R = 6371000, rad = Math.PI / 180;
export const dist = (a, b) => {
  const dLa = (b[0] - a[0]) * rad, dLo = (b[1] - a[1]) * rad;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
export const ROUTE_HW = 'path|footway|track|bridleway|steps|service|unclassified|residential|tertiary|secondary|living_street|pedestrian|cycleway|road';
const HW = new RegExp('^(' + ROUTE_HW + ')$');
// cost per metre: trails cheapest, quiet roads ok, busy roads avoided
const FACTOR = { path: 1, footway: 1, bridleway: 1, track: 1.05, steps: 1.1, cycleway: 1.25, pedestrian: 1.25, road: 1.4, service: 1.5, unclassified: 1.5, residential: 1.7, living_street: 1.7, tertiary: 2.2, secondary: 3.5 };
const TRAILISH = /^(path|footway|bridleway|track|steps)$/;

/* ---------- graph from OSM elements (Overpass "out geom" or OSM API JSON) ---------- */
export function buildGraph(elements) {
  const nodeLL = new Map(), adj = new Map(), parkings = [], named = [];
  for (const e of elements) if (e.type === 'node' && e.lat != null) nodeLL.set(e.id, [e.lat, e.lon]);
  const ways = elements.filter(e => e.type === 'way');
  const wayById = new Map(ways.map(w => [w.id, w]));
  for (const w of ways) if (w.geometry && w.nodes) w.nodes.forEach((id, i) => { const g = w.geometry[i]; if (g && !nodeLL.has(id)) nodeLL.set(id, [g.lat, g.lon]); });
  const link = (a, b, c, w) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push([b, c, w]); };
  const trailWays = new Map();     // wayId -> name (for "via" boosts)
  for (const w of ways) {
    const t = w.tags || {}, hw = t.highway;
    if (!hw || !HW.test(hw) || !w.nodes) continue;
    if (t.foot === 'no' || t.access === 'no' && t.foot !== 'yes' && t.foot !== 'designated') continue;
    let f = FACTOR[hw] || 2;
    if (t.access === 'private' && !/yes|designated|permissive/.test(t.foot || '')) f *= 4;
    if (/demanding_alpine|difficult_alpine/.test(t.sac_scale || '')) f *= 1.6;
    if (t.name) trailWays.set(w.id, t.name);
    for (let i = 1; i < w.nodes.length; i++) {
      const a = w.nodes[i - 1], b = w.nodes[i], pa = nodeLL.get(a), pb = nodeLL.get(b);
      if (!pa || !pb) continue;
      const d = dist(pa, pb);
      link(a, b, [d, f], w.id); link(b, a, [d, f], w.id);
    }
  }
  // parking lots and trailheads (nodes, or the middle of parking areas)
  for (const e of elements) {
    const t = e.tags || {};
    const isPark = t.amenity === 'parking' && !/private|customers/.test(t.access || '');
    const isHead = t.highway === 'trailhead';
    if (isPark || isHead) {
      let ll = null;
      if (e.type === 'node') ll = [e.lat, e.lon];
      else if (e.type === 'way') {
        const pts = e.geometry ? e.geometry.filter(Boolean).map(g => [g.lat, g.lon]) : (e.nodes || []).map(id => nodeLL.get(id)).filter(Boolean);
        if (pts.length) ll = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
      } else if (e.center) ll = [e.center.lat, e.center.lon];
      if (ll) parkings.push({ ll, name: t.name || (isHead ? 'Trailhead' : 'Parking'), kind: isHead ? 'trailhead' : 'parking', fee: t.fee });
    }
    if (t.name && (t.natural === 'peak' || t.natural === 'volcano' || t.tourism === 'viewpoint' || t.waterway === 'waterfall' || t.natural === 'water' || t.amenity === 'shelter' || t.tourism === 'alpine_hut' || t.natural === 'saddle')) {
      let pts = null;
      if (e.type === 'node') pts = [[e.lat, e.lon]];
      else if (e.type === 'way') pts = e.geometry ? e.geometry.filter(Boolean).map(g => [g.lat, g.lon]) : (e.nodes || []).map(id => nodeLL.get(id)).filter(Boolean);
      else if (e.type === 'relation') pts = (e.members || []).filter(m => m.type === 'way' && m.role !== 'inner').flatMap(m => m.geometry ? m.geometry.filter(Boolean).map(g => [g.lat, g.lon]) : (wayById.get(m.ref)?.nodes || []).map(id => nodeLL.get(id)).filter(Boolean));
      if (pts?.length) named.push({ name: t.name, kind: t.natural || t.tourism || t.waterway || t.amenity, pts, ele: t.ele ? parseFloat(t.ele) : null });
    }
  }
  // spatial grid of routable nodes for snapping
  const grid = new Map(), cell = 0.002, key = (la, lo) => Math.floor(la / cell) + ',' + Math.floor(lo / cell);
  for (const id of adj.keys()) { const p = nodeLL.get(id); const k = key(p[0], p[1]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(id); }
  return { nodeLL, adj, parkings, named, grid, cell, key, trailWays };
}

// nearest routable nodes to a point (within maxM)
export function snap(G, p, maxM = 300, n = 1) {
  const r = Math.ceil(maxM / 200) + 1, ci = Math.floor(p[0] / G.cell), cj = Math.floor(p[1] / G.cell), found = [];
  for (let i = ci - r; i <= ci + r; i++) for (let j = cj - r; j <= cj + r; j++)
    for (const id of G.grid.get(i + ',' + j) || []) { const d = dist(p, G.nodeLL.get(id)); if (d <= maxM) found.push([id, d]); }
  found.sort((a, b) => a[1] - b[1]);
  return found.slice(0, n);
}

/* ---------- shortest paths from a set of start nodes ---------- */
class Heap {
  constructor() { this.a = []; }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() { const a = this.a, top = a[0], last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } } return top; }
  get size() { return this.a.length; }
}
// boost: (wayId, a, b) => multiplier (e.g. 0.4 for the chosen trail)
export function dijkstra(G, starts, { maxCost = 40000, boost = null } = {}) {
  const D = new Map(), P = new Map(), h = new Heap();
  for (const [id, c] of starts) { D.set(id, c); h.push([c, id]); }
  while (h.size) {
    const [c, u] = h.pop();
    if (c > D.get(u) || c > maxCost) continue;
    for (const [v, [d, f], w] of G.adj.get(u) || []) {
      const nc = c + d * f * (boost ? boost(w, u, v) : 1);
      if (nc < (D.get(v) ?? Infinity)) { D.set(v, nc); P.set(v, u); h.push([nc, v]); }
    }
  }
  return { D, P };
}
// path from node back to a start
const walk = (G, P, from) => { const out = []; let u = from; const seen = new Set(); while (u != null && !seen.has(u)) { seen.add(u); out.push(G.nodeLL.get(u)); u = P.get(u); } return out; };
const pathLen = p => { let s = 0; for (let i = 1; i < p.length; i++) s += dist(p[i - 1], p[i]); return s; };

// best parking/trailhead given distances from the destination
function bestStarts(G, D, k = 4) {
  const out = [];
  for (const pk of G.parkings) {
    const sn = snap(G, pk.ll, 250, 3);
    let best = null;
    for (const [id, d] of sn) { const c = D.get(id); if (c != null && (!best || c + d * 2 < best.cost)) best = { id, cost: c + d * 2, snapM: d }; }
    if (best) out.push({ ...pk, ...best });
  }
  out.sort((a, b) => a.cost - b.cost);
  // drop near-duplicates (several lots at the same trailhead)
  const res = [];
  for (const s of out) if (!res.some(r => dist(r.ll, s.ll) < 400)) { res.push(s); if (res.length >= k) break; }
  return res;
}

/* ---------- full hikes ---------- */
// To a destination point or set of points (peak, lake shore, viewpoint).
// Returns { start, path (start -> destination), gapM, alternatives }
export function hikeTo(G, destPts, { maxCost = 45000, boost = null } = {}) {
  const targets = new Map();
  for (const p of destPts) for (const [id, d] of snap(G, p, 400, 2)) if (!targets.has(id) || targets.get(id) > d) targets.set(id, d * 3);
  if (!targets.size) return { error: 'No mapped path reaches that spot.' };
  const { D, P } = dijkstra(G, [...targets], { maxCost, boost });
  const starts = bestStarts(G, D);
  if (!starts.length) return { error: 'No parking lot or trailhead connects to it on mapped paths.' };
  const mk = s => {
    const path = walk(G, P, s.id);                         // start -> destination
    const end = path[path.length - 1];
    let gapM = Infinity; for (const p of destPts) gapM = Math.min(gapM, dist(p, end));
    return { start: { name: s.name, kind: s.kind, ll: s.ll }, path, km: pathLen(path) / 1000, gapM };
  };
  const main = mk(starts[0]);
  main.alternatives = starts.slice(1).map(mk).filter(a => a.km < main.km * 2.5);
  return main;
}

// Along an existing trail: from the best parking to the trail's start, then the whole trail.
// orient: 'given' = route[0] is the start (e.g. the low end); 'auto' = start at the end with the shorter approach.
// A loop trail is: approach, the loop, then back the same way.
export function hikeAlong(G, route, { orient = 'auto', maxCost = 45000, follow = 'route' } = {}) {
  if (route.length < 2) return { error: 'Trail too short.' };
  const a = route[0], z = route[route.length - 1], loop = dist(a, z) < 150;
  if (follow === 'boost' && !loop) {
    // route from the best parking straight to the far end, strongly preferring the trail's own paths:
    // follows the trail without the jumps between separately mapped pieces
    const onTrail = new Set();
    for (const p of route) for (const [id] of snap(G, p, 15, 3)) onTrail.add(id);
    const boost = (w, u, v) => (onTrail.has(u) && onTrail.has(v) ? 0.3 : 1);
    let res = hikeTo(G, [z], { maxCost, boost });
    if (orient === 'auto') { const other = hikeTo(G, [a], { maxCost, boost }); if (res.error || (!other.error && dist(other.start.ll, z) < dist(res.start.ll, a))) res = other; }
    if (!res.error) return { ...res, loop: false, gapM: 0, alternatives: [] };
  }
  let r = route, appr = hikeTo(G, [a], { maxCost });
  if (orient === 'auto' && !loop) {
    const az = hikeTo(G, [z], { maxCost });
    if (appr.error || (!az.error && az.km < appr.km)) { appr = az; r = route.slice().reverse(); }
  }
  if (appr.error) return appr;
  const path = appr.path.concat(r);
  let km = 0; for (let i = 1; i < path.length; i++) km += dist(path[i - 1], path[i]);
  return { start: appr.start, path, km: km / 1000, gapM: 0, loop, approachKm: appr.km, alternatives: [] };
}

// find a named place (peak, lake, viewpoint…) in the data
export const normName = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’'`.]/g, '').replace(/\bsaint\b/g, 'st').replace(/\b(mount|mt)\b/g, 'mt').replace(/[^a-z0-9]+/g, ' ').trim();
export function findNamed(G, name, near, maxM = 12000) {
  const n = normName(name);
  const hits = G.named.filter(x => { const k = normName(x.name); return k === n || k.includes(n); })
    .map(x => { let d = 0; if (near) { d = Infinity; for (const p of x.pts) d = Math.min(d, dist(p, near)); } return { ...x, d }; }).filter(x => x.d <= maxM).sort((a, b) => a.d - b.d);
  return hits[0] || null;
}

// the full out-and-back path
export const outAndBack = path => path.concat(path.slice(0, -1).reverse());

// thin a path to every ~tol metres of deviation (Douglas–Peucker)
export function simplify(pts, tol = 4) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const k = Math.cos(pts[0][0] * rad) * 111320, m = 110540;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [i, j] = st.pop(); let md = 0, mi = -1;
    const ax = pts[i][1] * k, ay = pts[i][0] * m, bx = pts[j][1] * k, by = pts[j][0] * m, dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
    for (let q = i + 1; q < j; q++) {
      const px = pts[q][1] * k, py = pts[q][0] * m; let t = ((px - ax) * dx + (py - ay) * dy) / L2; t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - ax - dx * t, py - ay - dy * t); if (d > md) { md = d; mi = q; }
    }
    if (md > tol) { keep[mi] = 1; st.push([i, mi], [mi, j]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// Join a trail's pieces into one path, starting from the longest piece and flipping pieces as needed.
export function orderLines(lines) {
  const plen = l => { let s = 0; for (let i = 1; i < l.length; i++) s += dist(l[i - 1], l[i]); return s; };
  const L = lines.filter(l => l.length > 1).map(l => l.slice());
  if (!L.length) return [];
  L.sort((a, b) => plen(b) - plen(a));
  let route = L.shift();
  while (L.length) {
    let best = null;
    L.forEach((l, i) => {
      for (const [end, rev] of [[0, false], [0, true], [1, false], [1, true]]) {
        const p = end ? route[route.length - 1] : route[0], q = rev ? l[l.length - 1] : l[0];
        const d = dist(p, q);
        if (!best || d < best.d) best = { d, i, end, rev };
      }
    });
    if (best.d > 1500) break;
    const l = L.splice(best.i, 1)[0];
    if (best.end) route = route.concat(best.rev ? l.slice().reverse() : l);
    else route = (best.rev ? l : l.slice().reverse()).concat(route);
  }
  return route;
}
// join pieces that share end points
export function chainLines(lines) {
  const key = p => p[0].toFixed(7) + ',' + p[1].toFixed(7);
  const ends = new Map(), used = new Array(lines.length).fill(false);
  const add = (k, i) => { if (!ends.has(k)) ends.set(k, []); ends.get(k).push(i); };
  lines.forEach((l, i) => { add(key(l[0]), i); add(key(l[l.length - 1]), i); });
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue; used[i] = true;
    let cur = lines[i].slice();
    for (const dir of [1, -1]) {
      if (dir === -1) cur.reverse();
      for (;;) { const k = key(cur[cur.length - 1]), j = (ends.get(k) || []).find(x => !used[x]); if (j === undefined) break; used[j] = true; const l = lines[j]; cur = cur.concat((key(l[0]) === k ? l : l.slice().reverse()).slice(1)); }
    }
    out.push(cur);
  }
  return out;
}
