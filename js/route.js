// Routes: one ordered path from a trail's pieces, elevation profile and stats,
// estimated time, and "where am I along this route".
import { haversine } from './geo.js';
import { elevAt } from './dem.js';

// Greedily join pieces into one path, starting from the longest, flipping pieces as needed.
export function orderLines(lines) {
  const L = lines.filter(l => l.length > 1).map(l => l.slice());
  if (!L.length) return [];
  L.sort((a, b) => len(b) - len(a));
  let route = L.shift();
  while (L.length) {
    let best = null;
    L.forEach((l, i) => {
      for (const [end, rev] of [[0, false], [0, true], [1, false], [1, true]]) {
        const p = end ? route[route.length - 1] : route[0];
        const q = rev ? l[l.length - 1] : l[0];
        const d = haversine(p, q);
        if (!best || d < best.d) best = { d, i, end, rev };
      }
    });
    if (best.d > 1500) break;                       // too far away: separate trail
    let l = L.splice(best.i, 1)[0];
    if (best.end) route = route.concat((best.rev ? l.slice().reverse() : l));
    else route = (best.rev ? l : l.slice().reverse()).concat(route);
  }
  return route;
}
const len = l => { let s = 0; for (let i = 1; i < l.length; i++) s += haversine(l[i - 1], l[i]); return s; };
export const lengthM = len;

// cumulative distance along a path (metres)
export function cumulative(path) {
  const c = new Float64Array(path.length);
  for (let i = 1; i < path.length; i++) c[i] = c[i - 1] + haversine(path[i - 1], path[i]);
  return c;
}

// Elevation profile sampled every `step` metres. Returns {d:[], e:[], pts:[[lat,lon]]}
export async function profile(path, step = 25, z = 14) {
  if (path.length < 2) return { d: [], e: [], pts: [] };
  const c = cumulative(path), total = c[c.length - 1];
  step = Math.max(step, total / 800);
  const d = [], pts = [];
  let j = 0;
  for (let s = 0; s <= total + 1e-6; s += step) {
    while (j < c.length - 2 && c[j + 1] < s) j++;
    const t = (s - c[j]) / ((c[j + 1] - c[j]) || 1);
    pts.push([path[j][0] + (path[j + 1][0] - path[j][0]) * t, path[j][1] + (path[j + 1][1] - path[j][1]) * t]);
    d.push(s);
  }
  if (d[d.length - 1] < total) { d.push(total); pts.push(path[path.length - 1]); }
  const e = await Promise.all(pts.map(([la, lo]) => elevAt(la, lo, z)));
  for (let i = 0; i < e.length; i++) if (e[i] == null) e[i] = i ? e[i - 1] : 0;
  return { d, e, pts };
}

// gain/loss with a small threshold so noise doesn't add up
export function climb(e, from = 0, to = e.length - 1, thr = 3) {
  let gain = 0, loss = 0, ref = e[from];
  for (let i = from + 1; i <= to; i++) {
    const diff = e[i] - ref;
    if (diff >= thr) { gain += diff; ref = e[i]; } else if (diff <= -thr) { loss -= diff; ref = e[i]; }
  }
  return { gain, loss };
}

// Naismith's rule with Tranter-ish descent: 5 km/h, +1 h per 600 m up, +10 min per 300 m steep down
export const hikeHours = (km, gain, loss = 0) => km / 5 + gain / 600 + loss / 1800;
export function fmtDur(h) {
  const m = Math.round(h * 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
export const fmtKm = m => m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;

export async function stats(path) {
  const prof = await profile(path);
  const { gain, loss } = climb(prof.e);
  const km = (prof.d[prof.d.length - 1] || 0) / 1000;
  return { prof, km, gain, loss, maxE: Math.max(...prof.e), minE: Math.min(...prof.e), hours: hikeHours(km, gain, loss) };
}

// Nearest point on the path: {along: metres from start, off: metres away, i: segment}
export function locate(path, cum, p) {
  const k = Math.cos(p[0] * Math.PI / 180) * 111320, m = 110540;
  let best = { off: Infinity, along: 0, i: 0 };
  for (let i = 0; i < path.length - 1; i++) {
    const ax = (path[i][1] - p[1]) * k, ay = (path[i][0] - p[0]) * m;
    const bx = (path[i + 1][1] - p[1]) * k, by = (path[i + 1][0] - p[0]) * m;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
    let t = -(ax * dx + ay * dy) / L2; t = Math.max(0, Math.min(1, t));
    const off = Math.hypot(ax + dx * t, ay + dy * t);
    if (off < best.off) best = { off, along: cum[i] + (cum[i + 1] - cum[i]) * t, i };
  }
  return best;
}

export const difficultyOf = (sac, km, gain) => {
  if (/alpine|demanding_mountain/.test(sac || '')) return 'Hard';
  const score = km + gain / 100;
  return score < 8 ? 'Easy' : score < 18 ? 'Moderate' : 'Hard';
};
