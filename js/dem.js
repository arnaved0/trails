// Elevation from AWS Terrain Tiles (terrarium PNGs), with offline storage, and a Leaflet
// layer that draws our own topo map from it: shaded relief, colour by height, contour lines.
import * as store from './store.js';

const URL_ = (z, x, y) => `https://elevation-tiles-prod.s3.amazonaws.com/terrarium/${z}/${x}/${y}.png`;
export const MAXZ = 15;
const mem = new Map();             // "z/x/y" -> Promise<Float32Array|null>
const MEM_MAX = 400;

async function decode(buf) {
  const bmp = await createImageBitmap(new Blob([buf], { type: 'image/png' }));
  const cv = new OffscreenCanvas(256, 256), cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(bmp, 0, 0);
  const d = cx.getImageData(0, 0, 256, 256).data, h = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) h[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
  return h;
}

// raw tile bytes: offline copy first, then network
export async function tileBytes(z, x, y, signal) {
  const k = `${z}/${x}/${y}`;
  const saved = await store.get('tiles', k).catch(() => null);
  if (saved) return saved;
  const r = await fetch(URL_(z, x, y), { signal });
  if (!r.ok) throw new Error('terrain tile ' + r.status);
  return await r.arrayBuffer();
}

export function demTile(z, x, y) {
  const n = 2 ** z; x = ((x % n) + n) % n;
  if (y < 0 || y >= n) return Promise.resolve(null);
  const k = `${z}/${x}/${y}`;
  if (mem.has(k)) { const p = mem.get(k); mem.delete(k); mem.set(k, p); return p; }
  const p = tileBytes(z, x, y).then(decode).catch(() => null);
  mem.set(k, p);
  if (mem.size > MEM_MAX) mem.delete(mem.keys().next().value);
  return p;
}

const tx = (lon, z) => (lon + 180) / 360 * 2 ** z;
const ty = (lat, z) => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z; };

// elevation at a point (metres), bilinear within one tile
export async function elevAt(lat, lon, z = 14) {
  const fx = tx(lon, z), fy = ty(lat, z), x = Math.floor(fx), y = Math.floor(fy);
  const h = await demTile(z, x, y); if (!h) return null;
  const px = Math.min((fx - x) * 256, 254.999), py = Math.min((fy - y) * 256, 254.999);
  const i = (py | 0) * 256 + (px | 0), a = px % 1, b = py % 1;
  return h[i] * (1 - a) * (1 - b) + h[i + 1] * a * (1 - b) + h[i + 256] * (1 - a) * b + h[i + 257] * a * b;
}

// tiles covering a box at zoom z
export function tilesFor(b, z) {
  const out = [];
  for (let x = Math.floor(tx(b.W, z)); x <= Math.floor(tx(b.E, z)); x++)
    for (let y = Math.floor(ty(b.N, z)); y <= Math.floor(ty(b.S, z)); y++) out.push([z, x, y]);
  return out;
}

/* ---------- topo layer ---------- */
const TINT = [[0, [168, 200, 140]], [300, [190, 210, 150]], [800, [222, 214, 165]], [1400, [205, 180, 145]], [2000, [190, 175, 160]], [2600, [235, 235, 235]], [4000, [255, 255, 255]]];
function tint(h) {
  for (let i = 1; i < TINT.length; i++) if (h <= TINT[i][0]) {
    const [h0, c0] = TINT[i - 1], [h1, c1] = TINT[i], t = (h - h0) / (h1 - h0);
    return [c0[0] + (c1[0] - c0[0]) * t, c0[1] + (c1[1] - c0[1]) * t, c0[2] + (c1[2] - c0[2]) * t];
  }
  return TINT[TINT.length - 1][1];
}
const contourStep = z => z >= 15 ? [10, 50] : z >= 14 ? [20, 100] : z >= 13 ? [40, 200] : z >= 12 ? [100, 500] : z >= 10 ? [200, 1000] : [500, 2500];

export const TopoLayer = L.GridLayer.extend({
  options: { maxNativeZoom: 18, maxZoom: 18, attribution: 'Topo drawn from AWS Terrain Tiles' },
  createTile(c, done) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 256;
    drawTopo(cv, c.x, c.y, c.z).then(() => done(null, cv), e => done(e, cv));
    return cv;
  }
});

async function drawTopo(cv, x, y, z) {
  const sz = Math.min(z, MAXZ), f = 2 ** (z - sz);              // source zoom, upsampling factor
  const sx = Math.floor(x / f), sy = Math.floor(y / f);        // source tile
  // 3x3 neighbourhood so shading and contours run across tile edges
  const nb = await Promise.all([-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => demTile(sz, sx + dx, sy + dy))));
  if (!nb[4]) throw new Error('no terrain');
  const S = 256 * 3;
  const at = (gx, gy) => {               // gx,gy in source pixels relative to neighbourhood origin
    gx = Math.max(0, Math.min(S - 1.001, gx)); gy = Math.max(0, Math.min(S - 1.001, gy));
    const tx_ = (gx / 256) | 0, ty_ = (gy / 256) | 0, t = nb[ty_ * 3 + tx_] || nb[4];
    const lx = gx - tx_ * 256, ly = gy - ty_ * 256, ix = Math.min(lx | 0, 254), iy = Math.min(ly | 0, 254), a = lx - ix, b = ly - iy, i = iy * 256 + ix;
    return t[i] * (1 - a) * (1 - b) + t[i + 1] * a * (1 - b) + t[i + 256] * (1 - a) * b + t[i + 257] * a * b;
  };
  const ox = 256 + (x - sx * f) * 256 / f, oy = 256 + (y - sy * f) * 256 / f, st = 1 / f;
  const N = 258, H = new Float32Array(N * N);                    // 1px border
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) H[j * N + i] = at(ox + (i - 1) * st, oy + (j - 1) * st);
  // metres per output pixel
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / 2 ** z))) ;
  const mpp = 156543.03 * Math.cos(lat) / 2 ** z;
  const [minor, major] = contourStep(z);
  const ctx = cv.getContext('2d'), img = ctx.createImageData(256, 256), D = img.data;
  const zf = 1.6;                                                   // shading strength
  for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
    const k = (j + 1) * N + i + 1, h = H[k];
    const dzdx = (H[k + 1] - H[k - 1]) / (2 * mpp), dzdy = (H[k + N] - H[k - N]) / (2 * mpp);
    // light from the north-west
    const nx = -dzdx * zf, ny = -dzdy * zf, len = Math.hypot(nx, ny, 1);
    let shade = (nx * -0.5 + ny * -0.5 + 0.7071) / len;          // light vector (-.5,-.5,.707)
    shade = Math.max(0, Math.min(1, shade));
    let [r, g, b] = h <= 0.5 ? [170, 205, 230] : tint(h);
    const sh = h <= 0.5 ? 1 : 0.55 + 0.6 * shade;
    r *= sh; g *= sh; b *= sh;
    if (h > 0.5) {
      const cm = Math.floor(h / minor), cr = Math.floor(H[k + 1] / minor), cb = Math.floor(H[k + N] / minor);
      if (cm !== cr || cm !== cb) {
        const top = Math.max(h, H[k + 1], H[k + N]), isMajor = Math.floor(top / major) !== Math.floor(Math.min(h, H[k + 1], H[k + N]) / major);
        const a = isMajor ? 0.55 : 0.28;
        r = r * (1 - a) + 110 * a; g = g * (1 - a) + 80 * a; b = b * (1 - a) + 50 * a;
      }
    }
    const o = (j * 256 + i) * 4; D[o] = r; D[o + 1] = g; D[o + 2] = b; D[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}
