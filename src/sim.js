// Gestures and physics. No DOM and no drawing, so it runs in Node for tests.
// A hand is { id, lm } where lm is MediaPipe's 21 landmarks in world units on the z = 0 plane (x right, y up).
import { Vector3, Quaternion, Matrix4 } from 'three';

export const CAM = 10; // camera distance from the z = 0 plane
const V = (x = 0, y = 0, z = 0) => new Vector3(x, y, z), clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const mid = (a, b) => V((a.x + b.x) / 2, (a.y + b.y) / 2, 0), d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));

// ---- smoothing: One Euro filter, steady when still and quick when moving
export class OneEuro {
  constructor(minCut = 1.6, beta = 0.35) { this.minCut = minCut; this.beta = beta; this.x = null; this.dx = 0; }
  next(v, dt) {
    if (this.x === null) { this.x = v; return v; }
    const a = c => 1 / (1 + 1 / (2 * Math.PI * c * dt)); const d = (v - this.x) / dt; this.dx += (d - this.dx) * a(1);
    return this.x += (v - this.x) * a(this.minCut + this.beta * Math.abs(this.dx));
  }
}

// ---- shape of a single hand
export function readHand(lm) {
  const palm = Math.max(1e-4, d3(lm[0], lm[9]), d3(lm[5], lm[17]) * 1.25);
  const bend = (tip, pip) => d3(lm[tip], lm[0]) / Math.max(1e-4, d3(lm[pip], lm[0]));
  const b = [bend(8, 6), bend(12, 10), bend(16, 14), bend(20, 18)];
  const curled = b.map(v => v < 1.0), straight = b.map(v => v > 1.12);
  const fist = curled.every(Boolean), pinch = d3(lm[4], lm[8]) / palm;
  const open = straight.every(Boolean) && pinch > 0.55, point = straight[0] && curled[1] && curled[2] && curled[3] && pinch > 0.5;
  const up = V(lm[9].x - lm[0].x, lm[9].y - lm[0].y, (lm[9].z || 0) - (lm[0].z || 0)).normalize();
  const side = V(lm[17].x - lm[5].x, lm[17].y - lm[5].y, (lm[17].z || 0) - (lm[5].z || 0)); side.addScaledVector(up, -side.dot(up)).normalize();
  const q = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(side, up, V().crossVectors(side, up)));
  return { palm, pinch, fist, open, point, q, grip: mid(lm[4], lm[8]), center: mid(lm[0], lm[9]), tip: V(lm[8].x, lm[8].y, 0) };
}

const PINCH_ON = 0.32, PINCH_OFF = 0.5, FIST_TIME = 0.12, LOST_GRACE = 0.3;

export class World {
  constructor(kinds, view = { hw: 8, hh: 4.6 }) {
    this.view = view; this.time = 0; this.events = []; this.hands = new Map();
    this.objs = kinds.map((k, i) => ({ id: i, name: k.name, r: k.r, pos: V(), vel: V(), q: new Quaternion().setFromAxisAngle(V(0.3, 1, 0).normalize(), i), ang: V(0.1, 0.35, 0.05), scale: 1, held: [], hover: 0, free: 9, base: null }));
    this.arrange();
  }
  arrange() { // resting places on an oval that fits the screen
    const n = this.objs.length, { hw, hh } = this.view, tall = hh > hw;
    this.objs.forEach((o, i) => { const a = i / n * Math.PI * 2 + (tall ? Math.PI / 6 : 0); o.home = V(Math.cos(a) * hw * 0.6, Math.sin(a) * hh * 0.56, Math.sin(a * 2) * 0.5); o.fit = clamp(Math.min(hw, hh) / 4.6, 0.55, 1.1); if (!o.placed) { o.pos.copy(o.home); o.placed = true; } });
  }
  setView(hw, hh) { if (Math.abs(hw - this.view.hw) + Math.abs(hh - this.view.hh) > 0.01) { this.view = { hw, hh }; this.arrange(); } }
  size(o) { return o.r * o.scale * o.fit; }
  screen(p) { const k = CAM / (CAM - p.z); return { x: p.x * k, y: p.y * k, k }; }
  nearest(p, reach) { let best = null, bd = reach; for (const o of this.objs) { const s = this.screen(o.pos), d = Math.hypot(s.x - p.x, s.y - p.y) - this.size(o) * s.k; if (d < bd) { bd = d; best = o; } } return best; }
  emit(type, data) { this.events.push({ type, ...data }); }

  updateHands(list, dt) {
    const seen = new Set();
    for (const { id, lm } of list) {
      seen.add(id); const f = readHand(lm); let h = this.hands.get(id);
      if (!h) { h = { id, pinching: false, fistT: 0, charge: 0, charging: false, obj: null, track: [], lost: 0, pointT: 0, pointing: false, openT: 0 }; this.hands.set(id, h); }
      Object.assign(h, f, { lm, lost: 0 });
      h.fistT = f.fist ? h.fistT + dt : 0; h.pointT = f.point && !h.obj ? h.pointT + dt : 0; h.pointing = h.pointT > 0.1;
      h.track.push({ t: this.time, p: f.grip.clone() }); while (h.track.length > 2 && h.track[0].t < this.time - 0.12) h.track.shift();
      // a closed fist is not a pinch, but closing the hand further while holding does not drop the object
      const was = h.pinching; h.pinching = was ? f.pinch < PINCH_OFF || (h.obj && f.fist) : f.pinch < PINCH_ON && !f.fist && !h.charging;
      if (h.pinching && !was) this.grab(h); if (!h.pinching && was) this.release(h, true);
      if (!h.obj) {
        if (h.fistT > FIST_TIME) { if (!h.charging) this.emit('charge', { at: f.center.clone(), hand: id }); h.charging = true; h.charge = Math.min(1, h.charge + dt / 1.1); }
        else if (h.charging && !f.fist) { h.openT += dt; if (f.open || h.openT > 0.25) { if (f.open && h.charge > 0.2) this.blast(f.center, h.charge); h.charging = false; h.charge = 0; h.openT = 0; } }
        if (f.fist) h.openT = 0;
      } else { h.charging = false; h.charge = 0; }
    }
    for (const h of this.hands.values()) if (!seen.has(h.id)) { h.lost += dt; h.pointing = false; if (h.lost > LOST_GRACE) { if (h.obj) this.release(h, false); this.hands.delete(h.id); } }
  }
  grab(h) {
    const other = [...this.hands.values()].find(o => o !== h && o.obj); let o = this.nearest(h.grip, 0.75);
    if (!o && other && other.obj.held.length === 1) o = other.obj; // second hand pinching thin air stretches what the first one holds
    if (!o || o.held.length > 1) return;
    h.obj = o; o.held.push(h.id); this.rebase(o); this.emit(o.held.length === 2 ? 'stretch' : 'grab', { obj: o, at: h.grip.clone() });
  }
  release(h, thrown) {
    const o = h.obj; h.obj = null; if (!o) return; o.held = o.held.filter(i => i !== h.id); o.free = 0;
    if (o.held.length) { this.rebase(o); return; }
    const a = h.track[0], b = h.track[h.track.length - 1], t = b.t - a.t; o.vel.set(0, 0, 0);
    if (thrown && t > 0.02) o.vel.copy(b.p).sub(a.p).multiplyScalar(1.15 / t).clampLength(0, 26);
    const s = o.vel.length(); if (s > 3) { o.ang.set(-o.vel.y, o.vel.x, 0).multiplyScalar(0.35); this.emit('throw', { obj: o, speed: s }); } else this.emit('drop', { obj: o });
  }
  rebase(o) { // remember how the hands were placed, so movement is relative and nothing jumps
    const hs = o.held.map(i => this.hands.get(i)); const s = this.screen(o.pos), g = hs.length > 1 ? mid(hs[0].grip, hs[1].grip) : hs[0].grip;
    o.base = { q: o.q.clone(), scale: o.scale, z: o.pos.z, off: V(s.x - g.x, s.y - g.y, 0), hq: hs[0].q.clone(), palm: hs[0].palm, t: this.time };
    if (hs.length > 1) { const d = hs[1].grip.clone().sub(hs[0].grip); o.base.len = Math.max(0.5, d.length()); o.base.angle = Math.atan2(d.y, d.x); }
  }
  blast(at, power) {
    this.emit('blast', { at: at.clone(), power });
    for (const o of this.objs) { if (o.held.length) continue; const s = this.screen(o.pos), d = V(s.x - at.x, s.y - at.y, (o.pos.z + 0.4) * 0.6), l = d.length() || 1; const f = (7 + 17 * power) / (1 + l * 0.16); o.vel.addScaledVector(d.divideScalar(l), f); o.ang.set(-d.y, d.x, 0.4).multiplyScalar(f * 0.5); o.free = 0; }
  }
  resize(o, k) { o.scale = clamp(o.scale * k, 0.4, 3); if (o.held.length) this.rebase(o); }

  step(dt) {
    this.time += dt; const { hw, hh } = this.view, near = new Set();
    for (const h of this.hands.values()) if (!h.obj && !h.charging && h.lost === 0) { const o = this.nearest(h.grip, 0.75); if (o) near.add(o); }
    for (const o of this.objs) {
      o.hover += ((o.held.length ? 1 : near.has(o) ? 0.6 : 0) - o.hover) * Math.min(1, dt * 12);
      if (o.held.length) {
        const hs = o.held.map(i => this.hands.get(i)), b = o.base, two = hs.length > 1, ease = Math.exp(-(this.time - b.t) * 5);
        const g = two ? mid(hs[0].grip, hs[1].grip) : hs[0].grip.clone(); let z = b.z; const target = b.q.clone();
        if (two) { const d = hs[1].grip.clone().sub(hs[0].grip); o.scale = clamp(b.scale * d.length() / b.len, 0.4, 3); target.premultiply(new Quaternion().setFromAxisAngle(V(0, 0, 1), Math.atan2(d.y, d.x) - b.angle)); }
        else { z = clamp(b.z + 4 * Math.log2(hs[0].palm / b.palm), -5, 2.5); target.premultiply(hs[0].q.clone().multiply(b.hq.clone().invert())); }
        const k = (CAM - o.pos.z) / CAM, want = V((g.x + b.off.x * ease) * k, (g.y + b.off.y * ease) * k, z), was = o.pos.clone();
        o.pos.lerp(want, 1 - Math.exp(-dt * 26)); o.vel.copy(o.pos).sub(was).divideScalar(dt); o.q.slerp(target, 1 - Math.exp(-dt * 16)); o.ang.set(0, 0, 0); continue;
      }
      o.free += dt;
      for (const h of this.hands.values()) if (h.charging && h.lost === 0) { // a fist pulls things into orbit
        const s = this.screen(o.pos), d = V(h.center.x - s.x, h.center.y - s.y, -o.pos.z), l = d.length() || 1; d.divideScalar(l); const f = 16 * h.charge * clamp((l - 1.7) / 1.5, -1, 1);
        o.vel.addScaledVector(d, f * dt).addScaledVector(V(-d.y, d.x, 0), 7 * h.charge * dt); o.vel.multiplyScalar(Math.exp(-dt * 1.6 * h.charge)); o.free = Math.min(o.free, 1.5); }
      if (o.free > 1.2) { const w = clamp((o.free - 1.2) / 3, 0, 1); o.vel.addScaledVector(V().copy(o.home).sub(o.pos), 1.1 * w * dt); o.vel.multiplyScalar(Math.exp(-dt * 0.9 * w)); }
      o.vel.multiplyScalar(Math.exp(-dt * 0.55)).clampLength(0, 30); o.pos.addScaledVector(o.vel, dt);
      const spin = o.ang.length(); if (spin > 1e-4) o.q.premultiply(new Quaternion().setFromAxisAngle(o.ang.clone().divideScalar(spin), spin * dt)).normalize();
      if (spin > 0.4) o.ang.multiplyScalar(Math.exp(-dt * 0.7));
      if (o.free > 6 && o.scale !== 1) o.scale += (1 - o.scale) * (1 - Math.exp(-dt * 0.8));
      const k = CAM / (CAM - o.pos.z), R = Math.min(this.size(o), hw / k * 0.8, hh / k * 0.8);
      for (const [ax, lim] of [['x', hw / k - R], ['y', hh / k - R]]) if (Math.abs(o.pos[ax]) > lim) { const s = Math.sign(o.pos[ax]); o.pos[ax] = s * lim; if (o.vel[ax] * s > 0) { if (Math.abs(o.vel[ax]) > 3) this.emit('bounce', { obj: o, speed: Math.abs(o.vel[ax]) }); o.vel[ax] *= -0.72; } }
      if (o.pos.z > 2.5 || o.pos.z < -6) { o.pos.z = clamp(o.pos.z, -6, 2.5); o.vel.z *= -0.6; }
    }
    for (let i = 0; i < this.objs.length; i++) for (let j = i + 1; j < this.objs.length; j++) { // collisions, heavier when bigger
      const a = this.objs[i], b = this.objs[j], d = b.pos.clone().sub(a.pos), l = d.length() || 1e-3, o = (this.size(a) + this.size(b)) * 0.92 - l; if (o <= 0) continue; d.divideScalar(l);
      const ma = a.held.length ? 0 : 1 / a.scale ** 3, mb = b.held.length ? 0 : 1 / b.scale ** 3, m = ma + mb; if (!m) continue;
      a.pos.addScaledVector(d, -o * ma / m * 0.5); b.pos.addScaledVector(d, o * mb / m * 0.5); const v = b.vel.clone().sub(a.vel).dot(d); if (v < 0) { const imp = -1.7 * v / m; a.vel.addScaledVector(d, -imp * ma); b.vel.addScaledVector(d, imp * mb); if (v < -3) this.emit('bounce', { obj: a, speed: -v }); } }
  }
}

// ---- a synthetic hand, for mouse/touch control and tests
const P = {
  open: [[0, 0], [-.3, .15], [-.55, .4], [-.75, .65], [-.95, .85], [-.3, .95], [-.38, 1.4], [-.42, 1.7], [-.45, 1.95], [0, 1], [0, 1.5], [0, 1.82], [0, 2.1], [.22, .93], [.28, 1.38], [.31, 1.68], [.34, 1.92], [.42, .8], [.52, 1.12], [.58, 1.34], [.63, 1.53]],
  pinch: [[0, 0], [-.28, .18], [-.45, .5], [-.55, .88], [-.58, 1.2], [-.3, .95], [-.46, 1.4], [-.6, 1.46], [-.6, 1.28], [0, 1], [.02, 1.48], [.0, 1.75], [-.04, 1.98], [.22, .93], [.32, 1.36], [.34, 1.64], [.34, 1.86], [.42, .8], [.56, 1.1], [.63, 1.31], [.69, 1.49]],
  fist: [[0, 0], [-.25, .2], [-.42, .5], [-.32, .78], [-.05, .82], [-.3, .95], [-.33, 1.3], [-.3, 1.02], [-.26, .72], [0, 1], [0, 1.36], [0, 1.05], [0, .72], [.22, .93], [.25, 1.26], [.23, .98], [.2, .68], [.42, .8], [.47, 1.08], [.42, .85], [.38, .6]],
};
P.point = P.fist.slice(); [[-.3, .95], [-.34, 1.42], [-.36, 1.74], [-.38, 2.02]].forEach((p, i) => { P.point[5 + i] = p; });
export function poseHand(pose, x, y, size = 1.1, roll = 0) { // (x, y) is where the fingertips meet
  const c = Math.cos(roll), s = Math.sin(roll); return P[pose].map(([a, b]) => { const u = (a + 0.59) * size, v = (b - 1.24) * size; return { x: x + u * c - v * s, y: y + u * s + v * c, z: 0 }; });
}
