// Elevation profile chart (SVG). Touch or hover to read a point; optional "you are here".
const NS = 'http://www.w3.org/2000/svg';
const el = (n, a = {}) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };

export class Profile {
  constructor(host, { onPoint } = {}) {
    this.host = host; this.onPoint = onPoint;
    this.svg = el('svg', { class: 'prof', role: 'img', 'aria-label': 'Elevation profile' });
    this.tip = document.createElement('div'); this.tip.className = 'prof-tip'; this.tip.hidden = true;
    host.replaceChildren(this.svg, this.tip);
    const move = e => this.hover(e);
    this.svg.addEventListener('pointermove', move);
    this.svg.addEventListener('pointerdown', move);
    this.svg.addEventListener('pointerleave', () => { this.tip.hidden = true; this.cross?.setAttribute('visibility', 'hidden'); this.onPoint?.(null); });
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(host);
  }
  set(prof, you = null) { this.prof = prof; this.you = you; this.draw(); }
  setYou(along) { this.you = along; this.drawYou(); }
  draw() {
    const p = this.prof; if (!p || p.d.length < 2) { this.svg.replaceChildren(); return; }
    const W = this.host.clientWidth || 320, H = this.host.clientHeight || 140;
    this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const pad = { l: 44, r: 8, t: 10, b: 22 };
    let lo = Math.min(...p.e), hi = Math.max(...p.e);
    const span = Math.max(hi - lo, 50); lo -= span * 0.08; hi += span * 0.08;
    const tot = p.d[p.d.length - 1];
    const X = d => pad.l + (W - pad.l - pad.r) * d / tot, Y = e => pad.t + (H - pad.t - pad.b) * (1 - (e - lo) / (hi - lo));
    Object.assign(this, { X, Y, W, H, pad, tot });
    const pts = p.d.map((d, i) => `${X(d).toFixed(1)},${Y(p.e[i]).toFixed(1)}`);
    const nodes = [];
    // grid + labels
    const ticks = niceTicks(lo, hi, 3);
    for (const t of ticks) {
      nodes.push(el('line', { x1: pad.l, x2: W - pad.r, y1: Y(t), y2: Y(t), class: 'grid' }));
      const tx = el('text', { x: pad.l - 6, y: Y(t) + 4, 'text-anchor': 'end', class: 'lbl' }); tx.textContent = Math.round(t) + ' m'; nodes.push(tx);
    }
    const kt = niceTicks(0, tot / 1000, 4);
    for (const t of kt) {
      if (t * 1000 > tot) continue;
      const tx = el('text', { x: X(t * 1000), y: H - 6, 'text-anchor': 'middle', class: 'lbl' }); tx.textContent = t + ' km'; nodes.push(tx);
    }
    nodes.push(el('path', { d: `M${X(0)},${H - pad.b} L${pts.join(' L')} L${X(tot)},${H - pad.b} Z`, class: 'area' }));
    nodes.push(el('polyline', { points: pts.join(' '), class: 'line' }));
    this.cross = el('line', { y1: pad.t, y2: H - pad.b, class: 'cross', visibility: 'hidden' });
    this.youDot = el('circle', { r: 6, class: 'you', visibility: 'hidden' });
    nodes.push(this.cross, this.youDot);
    this.svg.replaceChildren(...nodes);
    this.drawYou();
  }
  drawYou() {
    if (!this.youDot || !this.prof) return;
    if (this.you == null) { this.youDot.setAttribute('visibility', 'hidden'); return; }
    const i = idxAt(this.prof.d, this.you);
    this.youDot.setAttribute('cx', this.X(this.prof.d[i])); this.youDot.setAttribute('cy', this.Y(this.prof.e[i]));
    this.youDot.setAttribute('visibility', 'visible');
  }
  hover(e) {
    if (!this.prof || !this.X) return;
    const r = this.svg.getBoundingClientRect(), x = (e.clientX - r.left) * (this.W / r.width);
    const d = Math.max(0, Math.min(this.tot, (x - this.pad.l) / (this.W - this.pad.l - this.pad.r) * this.tot));
    const i = idxAt(this.prof.d, d);
    this.cross.setAttribute('x1', this.X(this.prof.d[i])); this.cross.setAttribute('x2', this.X(this.prof.d[i])); this.cross.setAttribute('visibility', 'visible');
    this.tip.hidden = false;
    this.tip.textContent = `${(this.prof.d[i] / 1000).toFixed(2)} km · ${Math.round(this.prof.e[i]).toLocaleString()} m`;
    const left = Math.min(Math.max(this.X(this.prof.d[i]) / this.W * r.width - 50, 0), r.width - 120);
    this.tip.style.left = left + 'px';
    this.onPoint?.(this.prof.pts[i]);
  }
}
export function idxAt(d, s) { let lo = 0, hi = d.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (d[m] < s) lo = m + 1; else hi = m; } return lo; }
function niceTicks(a, b, n) {
  const span = b - a, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw || 1));
  const step = [1, 2, 5, 10].map(m => m * mag).find(s => span / s <= n) || mag * 10;
  const out = []; for (let t = Math.ceil(a / step) * step; t <= b + 1e-9; t += step) out.push(+t.toFixed(6));
  return out;
}
