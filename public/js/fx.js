// Particle effects over the board: gold sparks for a best score, confetti for the medals.
// One canvas over the whole page, drawn only while something is flying.

let canvas = null;
let ctx = null;
let parts = [];
let raf = 0;
let last = 0;
let rainUntil = 0;
let rainColors = [];
let rainCarry = 0;

function ensure() {
  if (canvas) return;
  canvas = document.createElement('canvas');
  canvas.className = 'fx';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.appendChild(canvas);
  ctx = canvas.getContext('2d');
  const size = () => {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  size();
  addEventListener('resize', size);
}

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const quiet = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function start() {
  if (raf) return;
  last = performance.now();
  raf = requestAnimationFrame(frame);
}

function confettiPiece(x, y, vx, vy, colors) {
  return {
    kind: 'paper', x, y, vx, vy, color: pick(colors),
    w: rand(7, 13), h: rand(4, 8), rot: rand(0, Math.PI * 2), vr: rand(-6, 6),
    flip: rand(0, Math.PI * 2), vflip: rand(5, 12),
    gravity: 520, drag: 1.6, sway: rand(20, 60), life: 0, ttl: rand(3.5, 6),
  };
}

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (rainUntil > now) {
    // Rain from above the screen, a steady fall across its width.
    rainCarry += dt * 70;
    for (; rainCarry >= 1; rainCarry--) {
      parts.push(confettiPiece(rand(0, innerWidth), rand(-40, -10), rand(-30, 30), rand(60, 160), rainColors));
    }
  }
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  const keep = [];
  for (const p of parts) {
    p.life += dt;
    if (p.life > p.ttl || p.y > innerHeight + 60) continue;
    const drag = Math.exp(-p.drag * dt);
    p.vx *= drag; p.vy = p.vy * drag + p.gravity * dt;
    p.x += (p.vx + (p.sway ? Math.sin(p.life * 3 + p.flip) * p.sway : 0)) * dt;
    p.y += p.vy * dt;
    const fade = Math.min(1, (p.ttl - p.life) / 0.6);
    ctx.globalAlpha = fade;
    if (p.kind === 'paper') {
      p.rot += p.vr * dt; p.flip += p.vflip * dt;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.scale(1, Math.cos(p.flip));
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    } else {
      // A spark: a bright streak along its flight, fading to its colour.
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = p.color;
      ctx.lineWidth = p.size * fade;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035);
      ctx.stroke();
      ctx.globalCompositeOperation = 'source-over';
    }
    keep.push(p);
  }
  ctx.globalAlpha = 1;
  parts = keep;
  if (parts.length || rainUntil > now) raf = requestAnimationFrame(frame);
  else { raf = 0; ctx.clearRect(0, 0, innerWidth, innerHeight); }
}

/** Sparks bursting out of a point, as when a best score lands on its cell. */
export function sparks(x, y, { count = 60, colors = ['#fff3c4', '#fbbf24', '#f59e0b', '#ffffff'], speed = 520 } = {}) {
  if (quiet()) return;
  ensure();
  for (let i = 0; i < count; i++) {
    const a = rand(0, Math.PI * 2);
    const v = rand(0.25, 1) * speed;
    parts.push({
      kind: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - speed * 0.25,
      color: pick(colors), size: rand(1.8, 3.6), gravity: 700, drag: 2.4, sway: 0, life: 0, ttl: rand(0.5, 1.1),
    });
  }
  start();
}

/** Confetti fired up from a point, fanning out around `angle` (radians, 0 is to the right). */
export function cannon(x, y, angle, { count = 120, colors, speed = 1100 } = {}) {
  if (quiet()) return;
  ensure();
  for (let i = 0; i < count; i++) {
    const a = angle + rand(-0.35, 0.35);
    const v = rand(0.45, 1) * speed;
    parts.push(confettiPiece(x, y, Math.cos(a) * v, Math.sin(a) * v, colors));
  }
  start();
}

/** Confetti falling from the top of the screen for `ms`. */
export function rain(ms, colors) {
  if (quiet()) return;
  ensure();
  rainColors = colors;
  rainUntil = performance.now() + ms;
  start();
}

/** Whether anything is still on screen or still to come: sparks, confetti, or rain still falling. */
export function active() {
  return raf !== 0;
}

/** Stops everything at once (undo, restart). */
export function clear() {
  parts = [];
  rainUntil = 0;
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  if (ctx) ctx.clearRect(0, 0, innerWidth, innerHeight);
}
