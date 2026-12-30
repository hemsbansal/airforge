// Webcam in, smoothed hands out. Everything runs on this device; no frame is ever sent anywhere.
import { HandLandmarker } from '@mediapipe/tasks-vision';
import { OneEuro } from './sim.js';
async function unpack(id, type) { // files are packed into the page as gzip + base64
  const el = document.getElementById(id), bin = await (await fetch('data:application/octet-stream;base64,' + el.textContent.trim())).blob(); el.remove();
  return new Response(bin.stream().pipeThrough(new DecompressionStream('gzip')), { headers: { 'content-type': type } });
}
export class Tracker {
  constructor() { this.slots = []; this.next = 1; this.lastT = -1; this.stamp = 0; this.raw = 0; }
  async load() {
    const [js, wasm, model] = await Promise.all([unpack('pk-js', 'text/javascript'), unpack('pk-wasm', 'application/wasm'), unpack('pk-model', 'application/octet-stream')]);
    const files = { wasmLoaderPath: URL.createObjectURL(await js.blob()), wasmBinaryPath: URL.createObjectURL(await wasm.blob()) }, modelAssetBuffer = new Uint8Array(await model.arrayBuffer());
    const make = delegate => HandLandmarker.createFromOptions(files, { baseOptions: { modelAssetBuffer: modelAssetBuffer.slice(), delegate }, runningMode: 'VIDEO', numHands: 2, minHandDetectionConfidence: 0.55, minHandPresenceConfidence: 0.55, minTrackingConfidence: 0.5 });
    if (new URLSearchParams(location.search).has('cpu')) this.lm = await make('CPU'); else try { this.lm = await make('GPU'); } catch (e) { this.lm = await make('CPU'); }
  }
  async open(video) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error('no camera api'), { name: 'InsecureError' });
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 960 }, height: { ideal: 540 }, frameRate: { ideal: 60, min: 15 } } }).catch(e => { if (e.name === 'OverconstrainedError') return navigator.mediaDevices.getUserMedia({ audio: false, video: true }); throw e; });
    video.srcObject = this.stream; await video.play(); this.video = video; return this.stream.getVideoTracks()[0];
  }
  close() { if (this.stream) this.stream.getTracks().forEach(t => t.stop()); this.stream = null; this.video = null; this.slots = []; }
  // returns null when there is no new camera frame yet
  read(toWorld) {
    const v = this.video; if (!v || !this.lm || v.readyState < 2 || v.currentTime === this.lastT) return null;
    const now = performance.now(), dt = this.stamp ? Math.min(0.2, (now - this.stamp) / 1000) : 1 / 30; this.lastT = v.currentTime; this.stamp = now;
    const res = this.lm.detectForVideo(v, now); this.raw = res.landmarks.length;
    const found = res.landmarks.map(l => ({ pts: l.map(toWorld) })), free = new Set(this.slots); const pairs = [];
    found.forEach(f => { f.c = { x: (f.pts[0].x + f.pts[9].x) / 2, y: (f.pts[0].y + f.pts[9].y) / 2 }; this.slots.forEach(s => pairs.push({ f, s, d: Math.hypot(f.c.x - s.c.x, f.c.y - s.c.y) })); });
    for (const { f, s, d } of pairs.sort((a, b) => a.d - b.d)) if (!f.slot && free.has(s) && d < 5) { f.slot = s; free.delete(s); }
    for (const f of found) { if (!f.slot) { f.slot = { id: this.next++, fx: Array.from({ length: 63 }, () => new OneEuro()) }; this.slots.push(f.slot); } const s = f.slot; s.c = f.c; s.gone = 0; s.lm = f.pts.map((p, i) => ({ x: s.fx[i * 3].next(p.x, dt), y: s.fx[i * 3 + 1].next(p.y, dt), z: s.fx[i * 3 + 2].next(p.z, dt) })); }
    for (const s of free) s.gone += dt; this.slots = this.slots.filter(s => s.gone < 0.35); return this.slots.filter(s => !s.gone).map(s => ({ id: s.id, lm: s.lm }));
  }
}
