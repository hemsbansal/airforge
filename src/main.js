import { World, poseHand } from './sim.js';
import { Stage, kinds } from './scene.js';
import { Tracker } from './tracker.js';
import { Sound } from './sound.js';
const $ = id => document.getElementById(id), canvas = $('stage'), video = $('cam'), world = new World(kinds), stage = new Stage(canvas, world), tracker = new Tracker();
let mode = 'intro', last = 0, frames = 0, hands = [], idle = 0, loading = null, simAcc = 0;
const set = m => { mode = m; document.body.dataset.mode = m; };
const fit = () => stage.resize(innerWidth, innerHeight); addEventListener('resize', fit); fit(); video.addEventListener('resize', () => stage.setCrop());

// ---- camera
const why = { NotAllowedError: 'The camera is blocked. Allow it from the camera icon in the address bar, then try again.', NotFoundError: 'No camera was found on this device.', NotReadableError: 'Another app is using the camera. Close it, then try again.', InsecureError: 'This browser only allows the camera on https pages or files opened in desktop Chrome or Edge.' };
async function camera() {
  Sound.init(); $('error').textContent = ''; $('go').disabled = true; $('go').textContent = 'Allow the camera…';
  try { const track = await tracker.open(video); $('go').textContent = 'Loading hand tracking…'; await (loading = loading || tracker.load()); track.onended = () => { stop(); $('error').textContent = 'The camera was disconnected.'; }; stage.setVideo(video); hands = []; idle = 0; set('camera'); }
  catch (e) { tracker.close(); if (!why[e.name]) { console.warn(e); } $('error').textContent = why[e.name] || 'Hand tracking could not start in this browser. Try desktop Chrome or Edge, or use the mouse.'; }
  $('go').disabled = false; $('go').textContent = 'Turn on camera';
}
function stop() { tracker.close(); stage.setVideo(null); hands = []; set('intro'); }
$('go').onclick = camera; $('mouse').onclick = () => { Sound.init(); set('mouse'); }; $('exit').onclick = stop; $('mute').onclick = () => { $('mute').textContent = Sound.toggle() ? 'Sound off' : 'Sound on'; }; $('boom').onclick = () => world.blast({ x: 0, y: 0, clone() { return { x: 0, y: 0 }; } }, 1);

// ---- mouse and touch stand in for hands
const ptr = new Map(); let fist = false, draw = false, handSize = 1; const at = e => { const { hw, hh } = world.view; return { x: (e.clientX / innerWidth * 2 - 1) * hw, y: -(e.clientY / innerHeight * 2 - 1) * hh }; };
canvas.addEventListener('pointerdown', e => { if (mode !== 'mouse') return; e.preventDefault(); canvas.setPointerCapture(e.pointerId); if (e.button === 2) fist = true; ptr.set(e.pointerId, { ...ptr.get(e.pointerId), ...at(e), down: e.button === 0, touch: e.pointerType === 'touch' }); if (e.pointerType === 'touch') document.body.classList.add('touch'); });
canvas.addEventListener('pointermove', e => { if (mode === 'mouse' && (e.pointerType !== 'touch' || ptr.has(e.pointerId))) ptr.set(e.pointerId, { touch: e.pointerType === 'touch', down: false, ...ptr.get(e.pointerId), ...at(e) }); });
for (const n of ['pointerup', 'pointercancel']) canvas.addEventListener(n, e => { const p = ptr.get(e.pointerId); if (e.button === 2) fist = false; if (!p) return; p.down = false; if (p.touch) { p.up = 0.12; } });
canvas.addEventListener('contextmenu', e => e.preventDefault()); addEventListener('blur', () => { fist = draw = false; for (const p of ptr.values()) p.down = false; });
addEventListener('keydown', e => { if (e.code === 'Space' && mode === 'mouse') { fist = true; e.preventDefault(); } if (e.code === 'KeyD') draw = true; if (e.code === 'Escape' && mode !== 'intro') stop(); }); addEventListener('keyup', e => { if (e.code === 'Space') fist = false; if (e.code === 'KeyD') draw = false; });
canvas.addEventListener('wheel', e => { if (mode !== 'mouse') return; e.preventDefault(); const h = [...world.hands.values()][0], o = h && (h.obj || world.nearest(h.grip, 0.75)); if (o) { world.resize(o, Math.exp(-e.deltaY * 0.0012)); o.free = 0; if (o.scale > 1.4) did('stretch'); } }, { passive: false });
function fromPointers(dt) { const l = []; for (const [id, p] of ptr) { if (p.up !== undefined && (p.up -= dt) <= 0) { ptr.delete(id); continue; } if (l.length < 2) l.push({ id: 'p' + id, lm: poseHand(p.down ? 'pinch' : fist ? 'fist' : draw ? 'point' : 'open', p.x, p.y, handSize) }); } return l; }

// ---- short tutorial that ticks itself off
const steps = ['grab', 'throw', 'stretch', 'blast'], done = new Set();
function did(s) { if (!steps.includes(s) || done.has(s) || mode === 'intro') return; done.add(s); $('s-' + s).classList.add('done'); if (done.size === steps.length) setTimeout(() => $('guide').classList.add('gone'), 2500); }
$('help').onclick = () => { $('guide').classList.toggle('gone'); };
const tags = world.objs.map(o => { const d = document.createElement('div'); d.className = 'tag'; d.innerHTML = `<b>${o.name}</b><span></span>`; $('tags').append(d); return d; });

function frame(now) {
  requestAnimationFrame(frame); const real = (now - last) / 1000 || 0.016, dt = Math.min(0.05, Math.max(0.001, real)); last = now; frames++;
  if (mode === 'camera') { const r = tracker.read(p => stage.toWorld(p)); if (r) { hands = r; } idle = hands.length ? 0 : idle + dt; } else if (mode === 'mouse') { hands = fromPointers(dt); idle = 0; } else hands = [];
  $('nohands').hidden = !(mode === 'camera' && idle > 1.5);
  world.updateHands(hands, dt); world.step(dt);
  for (const e of world.events) { stage.event(e); Sound.event(e); did(e.type); } world.events.length = 0;
  Sound.charging(Math.max(0, ...[...world.hands.values()].map(h => h.charging ? h.charge : 0)));
  // drop resolution on slow machines instead of stuttering
  if (document.visibilityState === 'visible' && mode !== 'intro') { stage.slow = stage.slow * 0.97 + (real > 0.03 ? 0.03 : 0); if (stage.slow > 0.7 && stage.quality > 0.5) { stage.quality -= 0.25; stage.slow = 0; fit(); } }
  stage.draw(dt);
  world.objs.forEach((o, i) => { const t = tags[i], on = o.held.length > 0; t.classList.toggle('on', on); if (!on) return; const s = world.screen(o.pos), { hw, hh } = world.view, R = world.size(o) * s.k, x = (s.x + R * 0.8) / hw * 0.5 + 0.5; t.style.transform = `translate(${Math.min(innerWidth - 130, Math.max(8, x * innerWidth))}px,${Math.max(60, Math.min(innerHeight - 60, (0.5 - (s.y + R * 0.75) / hh * 0.5) * innerHeight))}px)`; t.lastChild.textContent = `${Math.round(o.scale * 100)}%`; });
}
requestAnimationFrame(frame); window.__air = { world, stage, tracker, get mode() { return mode; }, get frames() { return frames; }, get hands() { return hands; }, done };
