// Builds data/hikes.json: full hikes (parking -> destination -> back) from OpenStreetMap.
// Run: NODE_USE_ENV_PROXY=1 node tools/build-hikes.mjs [id ...]
import fs from 'fs';
import { buildGraph, hikeTo, hikeAlong, findNamed, simplify, dist, normName, orderLines, chainLines } from '../js/router.js';
import { HIKES } from './hike-list.mjs';
const CACHE = process.env.OSM_CACHE || '/home/claude/data/osmcache';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchBox(b, depth = 0) {
  const k = `${CACHE}/${[b.W, b.S, b.E, b.N].map(v => v.toFixed(4)).join('_')}.json`;
  if (fs.existsSync(k)) return JSON.parse(fs.readFileSync(k));
  for (let a = 0; a < 5; a++) {
    const r = await fetch(`https://api.openstreetmap.org/api/0.6/map.json?bbox=${b.W},${b.S},${b.E},${b.N}`, { headers: { 'User-Agent': 'arnaved0-trails-builder/1.0' } });
    if (r.status === 429 || r.status === 509 || r.status === 503) { const w = (+r.headers.get('retry-after') || 10 * (a + 1)); console.log(`  rate limited, waiting ${w}s`); await sleep(w * 1000); continue; }
    if (r.status === 400 && depth < 4) {
      const mLa = (b.S + b.N) / 2, mLo = (b.W + b.E) / 2, parts = [];
      for (const q of [{ S: b.S, N: mLa, W: b.W, E: mLo }, { S: b.S, N: mLa, W: mLo, E: b.E }, { S: mLa, N: b.N, W: b.W, E: mLo }, { S: mLa, N: b.N, W: mLo, E: b.E }]) for (const e of await fetchBox(q, depth + 1)) parts.push(e);
      return parts;
    }
    if (!r.ok) throw new Error('OSM API ' + r.status + ' ' + (await r.text()).slice(0, 100));
    const els = (await r.json()).elements;
    fs.writeFileSync(k, JSON.stringify(els)); await sleep(1500);
    return els;
  }
  throw new Error('rate limited');
}
// split big areas into <= 0.1 x 0.15 degree pieces (API limit is 0.25 sq deg)
async function fetchArea(b) {
  const els = new Map(), ny = Math.ceil((b.N - b.S) / 0.1), nx = Math.ceil((b.E - b.W) / 0.15);
  for (let i = 0; i < ny; i++) for (let j = 0; j < nx; j++) {
    const q = { S: b.S + i * (b.N - b.S) / ny, N: b.S + (i + 1) * (b.N - b.S) / ny, W: b.W + j * (b.E - b.W) / nx, E: b.W + (j + 1) * (b.E - b.W) / nx };
    for (const e of await fetchBox(q)) els.set(e.type + e.id, e);
  }
  return [...els.values()];
}
const around = ([la, lo], km) => ({ S: la - km / 111.32, N: la + km / 111.32, W: lo - km / (111.32 * Math.cos(la * Math.PI / 180)), E: lo + km / (111.32 * Math.cos(la * Math.PI / 180)) });

const only = process.argv.slice(2);
const outFile = new URL('../data/hikes.json', import.meta.url);
const db = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile)) : [];
for (const h of HIKES) {
  if (only.length && !only.includes(h.id)) continue;
  try {
    const els = await fetchArea(around(h.near, h.radiusKm || 7));
    const G = buildGraph(els);
    let res, dest = null;
    const wayPts = w => (w.nodes || []).map(id => G.nodeLL.get(id) || nodeLL.get(id)).filter(Boolean);
    const nodeLL = new Map(els.filter(e => e.type === 'node').map(e => [e.id, [e.lat, e.lon]]));
    const wayById = new Map(els.filter(e => e.type === 'way').map(w => [w.id, w]));
    if (h.trail) {
      const n = normName(h.trail);
      const rel = els.filter(e => e.type === 'relation' && e.tags?.route && /hiking|foot|walking/.test(e.tags.route) && normName(e.tags.name || '').includes(n));
      let lines;
      if (rel.length) lines = rel[0].members.filter(m => m.type === 'way' && wayById.has(m.ref)).map(m => wayPts(wayById.get(m.ref)));
      else lines = els.filter(e => e.type === 'way' && e.tags?.highway && normName(e.tags.name || '').includes(n)).map(wayPts);
      lines = lines.filter(l => l.length > 1);
      if (!lines.length) throw new Error('trail not found: ' + h.trail);
      const route = orderLines(chainLines(lines));
      // walk it from the bottom: the end nearer to `near`
      const r = dist(route[0], h.near) <= dist(route[route.length - 1], h.near) ? route : route.slice().reverse();
      res = hikeAlong(G, r, { orient: h.orient || 'given' });
      dest = { name: h.top || h.trail, ll: r[r.length - 1] };
      console.log(`    trail ${rel.length ? 'route "' + rel[0].tags.name + '"' : 'ways'}: ${(r.reduce((s, p, i) => i ? s + dist(r[i - 1], p) : 0, 0) / 1000).toFixed(1)} km`);
    } else {
      let d = findNamed(G, h.dest, h.near, (h.radiusKm || 7) * 1000);
      if (!d) {   // any named feature (shelters, buildings, areas…)
        const n = normName(h.dest);
        const c = els.filter(e => e.tags?.name && normName(e.tags.name).includes(n)).map(e => {
          const pts = e.type === 'node' ? [[e.lat, e.lon]] : e.type === 'way' ? wayPts(e) : (e.members || []).filter(m => m.type === 'way' && wayById.has(m.ref)).flatMap(m => wayPts(wayById.get(m.ref)));
          let dd = Infinity; for (const p of pts) dd = Math.min(dd, dist(p, h.near));
          return { name: e.tags.name, kind: Object.keys(e.tags).filter(k => k !== 'name').slice(0, 2).join('/'), pts, d: dd };
        }).filter(x => x.pts.length).sort((a, b) => a.d - b.d);
        d = c[0];
        if (!d) throw new Error('destination not found: ' + h.dest);
      }
      console.log(`    destination "${d.name}" (${d.kind}) ${Math.round(d.d)} m from the rough location`);
      const pts = d.pts.length > 60 ? d.pts.filter((_, i) => i % Math.ceil(d.pts.length / 60) === 0) : d.pts;
      const via = h.via ? new Set(els.filter(e => e.type === 'way' && e.tags?.name && normName(e.tags.name).includes(normName(h.via))).map(e => e.id)) : null;
      res = hikeTo(G, pts, via ? { boost: w => via.has(w) ? 0.4 : 1 } : {});
      dest = { name: d.name, ll: d.pts[0], ele: d.ele };
    }
    if (res.error) throw new Error(res.error);
    const path = simplify(res.path, 3).map(([a, b]) => [+a.toFixed(6), +b.toFixed(6)]);
    const rec = { id: h.id, name: h.name, region: h.region, type: h.type || 'Out & back', note: h.note || '', start: { name: res.start.name, ll: res.start.ll.map(v => +v.toFixed(6)) }, dest: { name: dest.name, ll: dest.ll.map(v => +v.toFixed(6)), ele: dest.ele ?? null }, oneWayKm: +res.km.toFixed(2), gapM: Math.round(res.gapM), path };
    const i = db.findIndex(x => x.id === h.id); if (i >= 0) db[i] = rec; else db.push(rec);
    console.log(`OK  ${h.id.padEnd(18)} ${res.km.toFixed(1).padStart(5)} km one way from "${res.start.name}" (${res.start.kind}) gap ${Math.round(res.gapM)} m${res.alternatives?.length ? ' | alt: ' + res.alternatives.map(a => `${a.start.name} ${a.km.toFixed(1)}km`).join(', ') : ''}`);
  } catch (e) { console.log(`ERR ${h.id.padEnd(18)} ${e.message}`); }
  fs.writeFileSync(outFile, JSON.stringify(db));
}
