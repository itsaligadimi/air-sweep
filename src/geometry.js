/**
 * geometry.js - small pure 2D helpers (no DOM), unit-tested in tests/.
 * Points are plain {x, y} objects.
 */

/** Euclidean distance between two points. */
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Signed area of the triangle a-b-c; the sign tells which side c lies on. */
const orient = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/**
 * True when segment p1-p2 properly crosses segment q1-q2.
 * Why a crossing test instead of "is the finger near the string": a fast
 * fingertip can jump over a thin string between two camera frames, so we test
 * the path the finger travelled, not just where it ended up.
 */
export function segmentsIntersect(p1, p2, q1, q2) {
  const o1 = orient(p1, p2, q1);
  const o2 = orient(p1, p2, q2);
  const o3 = orient(q1, q2, p1);
  const o4 = orient(q1, q2, p2);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

/** Shortest distance from point p to segment a-b. */
export function pointSegmentDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

/**
 * Pinch ratio = thumb-tip/index-tip distance divided by hand size
 * (wrist to middle-finger knuckle). Dividing by hand size makes the threshold
 * independent of how far the hand is from the camera.
 */
export function pinchRatio(thumbTip, indexTip, wrist, middleMcp) {
  const size = dist(wrist, middleMcp);
  return size > 0 ? dist(thumbTip, indexTip) / size : Infinity;
}

/**
 * Pinch state with hysteresis: it turns on below `on` and only turns off
 * above `off`. Why: landmark jitter around a single threshold would make the
 * string flicker on and off while the user holds the pinch.
 */
export function updatePinch(wasPinching, ratio, on = 0.3, off = 0.5) {
  return wasPinching ? ratio < off : ratio < on;
}

/** Shortest distance from point p to a polyline (array of {x, y}). */
export function pointPolylineDistance(p, pts) {
  if (pts.length === 1) return dist(p, pts[0]);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) best = Math.min(best, pointSegmentDistance(p, pts[i - 1], pts[i]));
  return best;
}
