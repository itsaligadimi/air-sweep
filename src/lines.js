/**
 * lines.js - the drawn lines (straight or freehand), hit state and drawing.
 * Points are stored normalized (0..1 of the canvas) so they survive resizes.
 */
import { pointPolylineDistance } from './geometry.js';
import { polylineLength } from './sequencer.js';

export class LineStore {
  constructor() {
    this.lines = [];
    this.nextId = 1;
  }

  /** Add a line from pixel points. */
  add(pxPts, W, H) {
    const line = {
      id: this.nextId++,
      pts: pxPts.map((p) => ({ x: p.x / W, y: p.y / H })),
      lastTrigger: -1e9,
      hitAt: -1e9, hitX: 0, hitY: 0, amp: 0,
    };
    this.lines.push(line);
    return line;
  }

  undo() { return this.lines.pop(); }
  clear() { this.lines.length = 0; }
  remove(line) { this.lines = this.lines.filter((l) => l !== line); }

  /** Pixel points of a line for the current canvas size. */
  px(line, W, H) { return line.pts.map((p) => ({ x: p.x * W, y: p.y * H })); }

  /** Line length as a fraction of the screen diagonal (longer lines ring longer). */
  lengthNorm(line, W, H) { return polylineLength(this.px(line, W, H)) / Math.hypot(W, H); }

  /** The line nearest to a pixel point within `radius`, or null. */
  nearest(p, radius, W, H) {
    let best = null;
    let bestD = radius;
    for (const l of this.lines) {
      const d = pointPolylineDistance(p, this.px(l, W, H));
      if (d < bestD) { bestD = d; best = l; }
    }
    return best;
  }

  /** Start the flash + vibration at the point where the playhead hit the line. */
  hit(line, x, y, now) {
    line.hitAt = now;
    line.hitX = x;
    line.hitY = y;
    line.amp = 1;
  }
}

// Neon palette from low pitch (bottom of the screen) to high pitch (top).
const PALETTE = [
  [0.0, [92, 64, 255]],   // deep violet-blue
  [0.35, [40, 140, 255]], // blue
  [0.65, [255, 70, 190]], // pink
  [1.0, [255, 176, 64]],  // amber
];

/** Colour [r, g, b] for a pitch height t (0 = lowest, 1 = highest). */
export function pitchColor(t) {
  t = Math.min(1, Math.max(0, t));
  for (let i = 1; i < PALETTE.length; i++) {
    const [t1, c1] = PALETTE[i];
    if (t <= t1) {
      const [t0, c0] = PALETTE[i - 1];
      const k = (t - t0) / (t1 - t0);
      return c0.map((v, n) => Math.round(v + (c1[n] - v) * k));
    }
  }
  return PALETTE[PALETTE.length - 1][1];
}

const rgba = ([r, g, b], a) => `rgba(${r},${g},${b},${a})`;
const lighten = ([r, g, b], k) => [r, g, b].map((v) => Math.round(v + (255 - v) * k));

/**
 * Draw one line: a thick neon stroke in a colour set by its pitch height
 * (average height of its points), with matching end handles. The glow is a
 * wide translucent pass plus a soft shadow under a bright core, and it gets
 * stronger while the line is sounding or was just hit.
 */
export function drawLine(ctx, line, pts, now, highlight = false) {
  const t = Math.max(0, (now - line.hitAt) / 1000);
  const env = line.amp * Math.exp(-5 * t);
  const sounding = line.sounding ? 1 : 0;
  const glow = highlight ? 1 : Math.max(sounding, Math.min(1, env * 1.3));
  const scale = ctx.canvas.height / (ctx.getTransform().a || 1) / 720; // thickness scales with canvas height
  const base = Math.max(3, 6 * scale); // ~6 px at 720p

  const avgY = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  const H = ctx.canvas.height / (ctx.getTransform().a || 1);
  const color = pitchColor(1 - avgY / H);

  // Wobble: vertical displacement that swings at ~9 Hz and fades with distance
  // from the hit point, like a plucked section of string.
  const hx = line.hitX;
  const shown = env > 0.01
    ? pts.map((p) => ({
      x: p.x,
      y: p.y + env * 18 * Math.cos(2 * Math.PI * 9 * t) * Math.exp(-(((p.x - hx) / 130) ** 2)),
    }))
    : pts;

  const trace = () => {
    ctx.beginPath();
    shown.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  };

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Wide halo.
  ctx.strokeStyle = rgba(color, 0.12 + 0.18 * glow);
  ctx.lineWidth = base * (2.6 + 1.2 * glow);
  trace();
  ctx.stroke();

  // Coloured body with a glow.
  ctx.shadowColor = rgba(color, 0.6 + 0.4 * glow);
  ctx.shadowBlur = (10 + 22 * glow) * scale;
  ctx.strokeStyle = rgba(color, 0.95);
  ctx.lineWidth = base * (1 + 0.15 * glow);
  trace();
  ctx.stroke();

  // Bright core, lighter than the body so it reads as a lit tube.
  ctx.shadowBlur = 0;
  ctx.strokeStyle = rgba(lighten(color, 0.55 + 0.3 * glow), 0.9);
  ctx.lineWidth = base * 0.38;
  trace();
  ctx.stroke();

  // End handles, styled to match the line's colour.
  const r = base * (1.15 + 0.2 * glow);
  for (const p of [shown[0], shown[shown.length - 1]]) {
    ctx.fillStyle = rgba(color, 0.25);
    ctx.strokeStyle = rgba(lighten(color, 0.35), 0.95);
    ctx.lineWidth = Math.max(1.5, base * 0.35);
    ctx.shadowColor = rgba(color, 0.8);
    ctx.shadowBlur = (8 + 16 * glow) * scale;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw the glowing vertical playhead bar and a soft trail behind it. */
export function drawPlayhead(ctx, x, W, H, playing) {
  ctx.save();
  const trail = ctx.createLinearGradient(x - 90, 0, x, 0);
  trail.addColorStop(0, 'rgba(255,60,170,0)');
  trail.addColorStop(1, `rgba(255,60,170,${playing ? 0.16 : 0.07})`);
  ctx.fillStyle = trail;
  ctx.fillRect(x - 90, 0, 90, H);

  const bar = ctx.createLinearGradient(0, 0, 0, H);
  bar.addColorStop(0, 'rgba(255,120,200,0.25)');
  bar.addColorStop(0.5, 'rgba(255,255,255,0.95)');
  bar.addColorStop(1, 'rgba(255,120,200,0.25)');
  ctx.shadowColor = 'rgba(255, 60, 170, 0.95)';
  ctx.shadowBlur = 26;
  ctx.fillStyle = bar;
  ctx.fillRect(x - 1.5, 0, 3, H);
  ctx.restore();
}

/** Draw a fading note label where the playhead hit a line. */
export function drawNoteLabel(ctx, label, now) {
  const age = (now - label.t) / 1000;
  if (age > 1) return;
  ctx.save();
  ctx.globalAlpha = Math.max(0, 1 - age) * 0.95;
  ctx.font = '600 13px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff';
  ctx.shadowColor = 'rgba(0,0,0,0.85)';
  ctx.shadowBlur = 4;
  ctx.fillText(label.name, label.x, label.y - 16 - age * 10);
  ctx.restore();
}
