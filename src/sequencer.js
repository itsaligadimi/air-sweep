/**
 * sequencer.js - the pure logic of the sweeping playhead (no DOM, unit-tested).
 *
 * Positions are normalized: x and the playhead position are 0..1 across the
 * screen width, y is 0 (top) .. 1 (bottom).
 */

/** Move the playhead forward and wrap at the end of the loop. */
export function advancePlayhead(pos, dtMs, loopMs) {
  const next = pos + dtMs / loopMs;
  return next - Math.floor(next);
}

/**
 * The x ranges the playhead swept between two frames. Normally one range
 * (prev, cur]; when the playhead wrapped past the right edge in between it is
 * two: (prev, 1] and [0, cur]. Why handle this explicitly: a line sitting
 * right at the loop seam must still sound exactly once per pass, not be
 * skipped (or doubled) on the frame where the sweep restarts.
 * @returns {{lo:number, hi:number, loClosed:boolean}[]}
 */
export function sweepRanges(prev, cur) {
  if (cur >= prev) return [{ lo: prev, hi: cur, loClosed: false }];
  return [
    { lo: prev, hi: 1, loClosed: false },
    { lo: 0, hi: cur, loClosed: true },
  ];
}

const inRange = (x, r) => (x > r.lo || (r.loClosed && x === r.lo)) && x <= r.hi;

/**
 * Note events a polyline produces while the playhead sweeps `ranges`.
 *
 * An event fires when the playhead first touches a segment, i.e. at the
 * segment's leftmost x, and its pitch comes from the height of the line at
 * that point. A straight line therefore sounds once per pass; a freehand
 * stroke sounds along its shape (callers thin the repeats, see
 * `acceptEvents`). A vertical segment sounds at its middle height.
 * @param {{x:number,y:number}[]} pts polyline in normalized coords
 * @returns {{x:number, y:number}[]} sorted left to right
 */
export function lineEvents(pts, ranges) {
  const out = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const left = a.x <= b.x ? a : b;
    const x = left.x;
    if (!ranges.some((r) => inRange(x, r))) continue;
    out.push({ x, y: a.x === b.x ? (a.y + b.y) / 2 : left.y });
  }
  // A one-point "line" (a dot) is treated as a short vertical segment.
  if (pts.length === 1 && ranges.some((r) => inRange(pts[0].x, r))) out.push({ x: pts[0].x, y: pts[0].y });
  return out.sort((p, q) => p.x - q.x);
}

/**
 * How long after a trigger the same line is muted. It is a small slice of the
 * loop (4%) so a freehand stroke plays a melody at a steady spatial density
 * whatever the tempo, and a wiggle can't machine-gun notes.
 */
export const retriggerWindow = (loopMs) => Math.min(280, Math.max(80, loopMs * 0.04));

/** Estimated clock time (ms) at which the playhead was at `x`, given it is at `curPos` at `now`. */
export const eventTime = (now, curPos, x, loopMs) => now - (((curPos - x) % 1) + 1) % 1 * loopMs;

/**
 * Drop events that fall inside the retrigger window of the previous accepted
 * one on the same line.
 * @returns {{accepted: object[], lastTrigger: number}} lastTrigger is the time of the newest accepted event
 */
export function acceptEvents(events, lastTrigger, now, curPos, loopMs) {
  const win = retriggerWindow(loopMs);
  const accepted = [];
  let last = lastTrigger;
  for (const e of events) {
    const t = eventTime(now, curPos, e.x, loopMs);
    if (t - last >= win) {
      accepted.push(e);
      last = t;
    }
  }
  return { accepted, lastTrigger: last };
}

/** Tempo helpers: the loop is 4 beats long, so 4 * 60 / BPM seconds. */
export const bpmToLoopMs = (bpm) => (240 / bpm) * 1000;
export const loopMsToBpm = (ms) => Math.round(240000 / ms);

/**
 * Append a point to a freehand stroke, skipping points closer than `minStep`
 * to the last one (hand-tracking jitter would otherwise add hundreds of tiny
 * segments, each of which can trigger a note).
 * @returns {boolean} whether the point was added
 */
export function addStrokePoint(buf, p, minStep = 8, maxPoints = 240) {
  const last = buf[buf.length - 1];
  if (last && Math.hypot(p.x - last.x, p.y - last.y) < minStep) return false;
  if (buf.length >= maxPoints) return false;
  buf.push({ x: p.x, y: p.y });
  return true;
}

/** Total length of a polyline. */
export function polylineLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return len;
}
