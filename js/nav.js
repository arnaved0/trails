// GPS, navigation sessions and recording.
import { haversine } from './geo.js';
import { cumulative, locate, climb, hikeHours } from './route.js';
import { idxAt } from './profile.js';

/* ---------- GPS ---------- */
export class Locator {
  constructor(onFix, onError) { this.onFix = onFix; this.onError = onError; this.id = null; this.last = null; }
  get on() { return this.id != null; }
  start() {
    if (this.on) return;
    if (!('geolocation' in navigator)) { this.onError?.('This browser can’t share your location.'); return; }
    this.id = navigator.geolocation.watchPosition(p => {
      const c = p.coords;
      this.last = { lat: c.latitude, lon: c.longitude, acc: c.accuracy, alt: c.altitude, heading: c.heading, speed: c.speed, t: p.timestamp };
      this.onFix?.(this.last);
    }, e => this.onError?.(e.code === 1 ? 'Location is blocked. Allow location for this site in your browser settings.' : e.code === 3 ? 'Still looking for a GPS signal…' : 'Couldn’t get your location.'),
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
  }
  stop() { if (this.on) navigator.geolocation.clearWatch(this.id); this.id = null; }
}

/* ---------- keep the screen on while navigating ---------- */
let lock = null, wantLock = false;
export async function keepAwake(on) {
  wantLock = on;
  try {
    if (on && !lock && 'wakeLock' in navigator) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); }
    if (!on && lock) { await lock.release(); lock = null; }
  } catch { /* not allowed right now; retried when the page is visible again */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && wantLock) keepAwake(true); });

/* ---------- a hike in progress (navigating a trail, or just recording) ---------- */
export class Session {
  constructor({ trail = null, id = 'cur-' + Date.now(), points = [], started = Date.now(), pausedMs = 0 } = {}) {
    Object.assign(this, { trail, id, points, started, pausedMs, paused: false, pauseAt: 0, offSince: 0, arrived: false });
    if (trail) { this.cum = cumulative(trail.route); this.total = this.cum[this.cum.length - 1]; }
  }
  // fix: {lat,lon,acc,alt,t}; elev: map elevation at the point (more reliable than GPS altitude)
  add(fix, elev) {
    if (this.paused) return this.state(fix);
    if (fix.acc > 60) return this.state(fix);                     // too rough to record
    const p = [fix.lat, fix.lon, elev ?? fix.alt ?? null, fix.t];
    const last = this.points[this.points.length - 1];
    if (!last || haversine(last, p) >= 4) this.points.push(p);
    return this.state(fix);
  }
  pause() { if (!this.paused) { this.paused = true; this.pauseAt = Date.now(); } }
  resume() { if (this.paused) { this.paused = false; this.pausedMs += Date.now() - this.pauseAt; } }
  elapsed() { return (this.paused ? this.pauseAt : Date.now()) - this.started - this.pausedMs; }
  distance() { let s = 0; for (let i = 1; i < this.points.length; i++) s += haversine(this.points[i - 1], this.points[i]); return s; }
  gained() { const e = this.points.map(p => p[2]).filter(v => v != null); return e.length > 1 ? climb(e) : { gain: 0, loss: 0 }; }
  state(fix) {
    const s = { elapsed: this.elapsed(), dist: this.distance(), ...this.gained() };
    if (!this.trail || !fix) return s;
    // follow the route in order: look just around where you were first, so the way back
    // of an out-and-back route isn't mistaken for the way there
    const r = this.trail.route, me = [fix.lat, fix.lon];
    // look ahead of where you were first: on the way back of an out-and-back route the path you
    // came up is just as close, so prefer the part of the route you haven't done yet
    let at = this.lastAlong != null ? locate(r, this.cum, me, this.lastAlong - 60, this.lastAlong + 1500) : null;
    if (!at || at.off > 60) { const ahead = this.lastAlong != null ? locate(r, this.cum, me, this.lastAlong - 60) : null; at = ahead && ahead.off < 80 ? ahead : locate(r, this.cum, me); }
    if (!this.paused && at.off < 80) this.lastAlong = at.along;
    s.along = at.along; s.off = at.off; s.left = Math.max(0, this.total - at.along);
    const prof = this.trail.prof, i = idxAt(prof.d, at.along);
    const up = climb(prof.e, i);
    s.upLeft = up.gain; s.downLeft = up.loss;
    s.etaH = hikeHours(s.left / 1000, up.gain, up.loss);
    // off route: more than 60 m away (and the fix is good enough to tell) for 15 seconds
    const isOff = at.off > Math.max(60, fix.acc * 1.2);
    if (isOff && !this.offSince) this.offSince = Date.now();
    if (!isOff) this.offSince = 0;
    s.offRoute = this.offSince && Date.now() - this.offSince > 15000;
    if (!this.arrived && s.left < 60 && at.off < 80) { this.arrived = true; s.justArrived = true; }
    s.arrived = this.arrived;
    return s;
  }
  toRecord(name) {
    const { gain, loss } = this.gained();
    return { id: this.id, name, trailId: this.trail?.id || null, trailName: this.trail?.name || null, points: this.points, started: this.started, elapsed: this.elapsed(), dist: this.distance(), gain, loss, pausedMs: this.pausedMs };
  }
}
