// Unit tests for the pure logic: playhead sweep, crossing events, retrigger window, note mapping.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advancePlayhead, sweepRanges, lineEvents, acceptEvents, retriggerWindow, eventTime,
  bpmToLoopMs, loopMsToBpm, addStrokePoint, polylineLength,
  verticalCrossings, bowDecision, verticalBowMs,
} from '../src/sequencer.js';
import { buildNotes, yToIndex } from '../src/music.js';
import { pointPolylineDistance } from '../src/geometry.js';
import { LineStore, pitchColor } from '../src/lines.js';
import { karplusStrong } from '../src/audio.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('advancePlayhead moves and wraps', () => {
  assert.ok(near(advancePlayhead(0.5, 1000, 4000), 0.75));
  assert.ok(near(advancePlayhead(0.9, 800, 4000), 0.1));
});

test('sweepRanges: single range, and two ranges across the loop seam', () => {
  assert.deepEqual(sweepRanges(0.2, 0.3), [{ lo: 0.2, hi: 0.3, loClosed: false }]);
  assert.deepEqual(sweepRanges(0.95, 0.05), [
    { lo: 0.95, hi: 1, loClosed: false },
    { lo: 0, hi: 0.05, loClosed: true },
  ]);
});

test('a line is hit when the playhead passes its left end, once', () => {
  const line = [{ x: 0.4, y: 0.2 }, { x: 0.8, y: 0.6 }];
  assert.equal(lineEvents(line, sweepRanges(0.3, 0.39)).length, 0);
  const hit = lineEvents(line, sweepRanges(0.39, 0.41));
  assert.equal(hit.length, 1);
  assert.deepEqual(hit[0], { x: 0.4, y: 0.2 }); // pitch comes from the height where the playhead meets the line
  assert.equal(lineEvents(line, sweepRanges(0.41, 0.5)).length, 0); // not again this pass
});

test('a line right-to-left drawn plays at its leftmost point', () => {
  const hit = lineEvents([{ x: 0.8, y: 0.6 }, { x: 0.4, y: 0.2 }], sweepRanges(0.39, 0.41));
  assert.deepEqual(hit, [{ x: 0.4, y: 0.2 }]);
});

test('wrap-around: a line near the start is hit once when the playhead wraps, not missed or doubled', () => {
  const line = [{ x: 0.02, y: 0.5 }, { x: 0.3, y: 0.5 }];
  const frameA = lineEvents(line, sweepRanges(0.97, 0.99)); // before the seam
  const frameB = lineEvents(line, sweepRanges(0.99, 0.04)); // crosses the seam
  const frameC = lineEvents(line, sweepRanges(0.04, 0.06)); // after
  assert.equal(frameA.length + frameB.length + frameC.length, 1);
  assert.equal(frameB.length, 1);
});

test('a line at x=1 sounds at the end of the pass; a line at x=0 on the wrap', () => {
  const end = [{ x: 1, y: 0.3 }, { x: 1, y: 0.7 }];
  assert.equal(lineEvents(end, sweepRanges(0.98, 0.999)).length, 0); // the playhead never reaches 1 itself
  assert.equal(lineEvents(end, sweepRanges(0.999, 0.001)).length, 1); // it is hit as the loop wraps
  const start = [{ x: 0, y: 0.3 }, { x: 0, y: 0.7 }];
  assert.equal(lineEvents(start, sweepRanges(0.99, 0.01)).length, 1);
  assert.equal(lineEvents(start, sweepRanges(0.01, 0.02)).length, 0);
});

test('every x is covered by exactly one frame over a full loop (no gaps, no doubles)', () => {
  const line = [{ x: 0.1, y: 0.5 }, { x: 0.2, y: 0.5 }];
  const xs = [0.1, 0.15, 0.333, 0.5, 0.99, 0.0];
  let pos = 0;
  const counts = new Map(xs.map((x) => [x, 0]));
  for (let i = 0; i < 250; i++) {
    const next = advancePlayhead(pos, 16, 4000); // 250*16ms = exactly one loop
    for (const x of xs) {
      const n = lineEvents([{ x, y: 0 }, { x, y: 1 }], sweepRanges(pos, next)).length;
      counts.set(x, counts.get(x) + n);
    }
    pos = next;
  }
  for (const [x, c] of counts) assert.equal(c, 1, `x=${x} hit ${c} times`);
  assert.ok(line.length === 2);
});

test('vertical line sounds at its middle height', () => {
  const hit = lineEvents([{ x: 0.5, y: 0.2 }, { x: 0.5, y: 0.6 }], sweepRanges(0.49, 0.51));
  assert.ok(near(hit[0].y, 0.4));
});

test('freehand stroke gives several events when swept in one go, sorted left to right', () => {
  const stroke = [{ x: 0.1, y: 0.8 }, { x: 0.2, y: 0.3 }, { x: 0.3, y: 0.7 }, { x: 0.4, y: 0.2 }];
  const ev = lineEvents(stroke, sweepRanges(0, 0.5));
  assert.equal(ev.length, 3);
  assert.deepEqual(ev.map((e) => e.x), [0.1, 0.2, 0.3]);
});

test('retrigger window: events on one line closer than the window are dropped', () => {
  const loopMs = 4000; // window = 160 ms = 4% of the loop
  assert.equal(retriggerWindow(loopMs), 160);
  const events = [{ x: 0.5, y: 0.5 }, { x: 0.51, y: 0.4 }, { x: 0.55, y: 0.3 }]; // 40 ms and 200 ms after the first
  const { accepted } = acceptEvents(events, -1e9, 10000, 0.56, loopMs);
  assert.deepEqual(accepted.map((e) => e.x), [0.5, 0.55]);
});

test('retrigger window carries over between frames', () => {
  const loopMs = 4000;
  const first = acceptEvents([{ x: 0.5, y: 0.5 }], -1e9, 10000, 0.5, loopMs);
  assert.equal(first.accepted.length, 1);
  const soon = acceptEvents([{ x: 0.51, y: 0.5 }], first.lastTrigger, 10040, 0.51, loopMs);
  assert.equal(soon.accepted.length, 0);
  const later = acceptEvents([{ x: 0.55, y: 0.5 }], first.lastTrigger, 10200, 0.55, loopMs);
  assert.equal(later.accepted.length, 1);
});

test('retrigger window is clamped for very fast and very slow loops', () => {
  assert.equal(retriggerWindow(1000), 80);
  assert.equal(retriggerWindow(20000), 280);
});

test('eventTime accounts for wrap', () => {
  assert.ok(near(eventTime(1000, 0.5, 0.4, 4000), 1000 - 400));
  assert.ok(near(eventTime(1000, 0.05, 0.95, 4000), 1000 - 400)); // 0.1 of a loop earlier, across the seam
});

test('yToIndex: higher on screen = higher note; clamped at the ends', () => {
  const n = 16;
  assert.equal(yToIndex(0, n), n - 1);
  assert.equal(yToIndex(1, n), 0);
  assert.ok(yToIndex(0.2, n) > yToIndex(0.5, n) && yToIndex(0.5, n) > yToIndex(0.8, n));
  assert.equal(yToIndex(0.5, n), Math.round((n - 1) / 2));
});

test('notes span 3 octaves of pentatonic', () => {
  const notes = buildNotes('pentatonicMinor');
  assert.equal(notes.length, 16);
  assert.ok(notes[15].freq / notes[0].freq > 7.9);
});

test('tempo conversion: 4-beat loop', () => {
  assert.equal(bpmToLoopMs(60), 4000);
  assert.equal(bpmToLoopMs(120), 2000);
  assert.equal(bpmToLoopMs(30), 8000);
  assert.equal(loopMsToBpm(4000), 60);
});

test('addStrokePoint thins jitter and caps the point count', () => {
  const buf = [];
  assert.ok(addStrokePoint(buf, { x: 0, y: 0 }));
  assert.ok(!addStrokePoint(buf, { x: 3, y: 3 }));
  assert.ok(addStrokePoint(buf, { x: 20, y: 0 }));
  assert.equal(buf.length, 2);
  for (let i = 0; i < 400; i++) addStrokePoint(buf, { x: 100 + i * 20, y: 0 });
  assert.equal(buf.length, 240);
  assert.ok(near(polylineLength([{ x: 0, y: 0 }, { x: 3, y: 4 }]), 5));
});

test('pointPolylineDistance and LineStore.nearest', () => {
  const pts = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
  assert.equal(pointPolylineDistance({ x: 12, y: 5 }, pts), 2);
  const st = new LineStore();
  const l = st.add([{ x: 0, y: 100 }, { x: 200, y: 100 }], 200, 200);
  assert.equal(st.nearest({ x: 100, y: 110 }, 30, 200, 200), l);
  assert.equal(st.nearest({ x: 100, y: 180 }, 30, 200, 200), null);
  assert.equal(st.undo(), l);
});

test('Karplus-Strong still renders finite audio', () => {
  const { samples } = karplusStrong(440, 44100, 0.2);
  assert.ok(samples.every(Number.isFinite));
});

test('verticalCrossings: height where the playhead meets a diagonal, and none outside it', () => {
  const line = [{ x: 0.2, y: 0.2 }, { x: 0.6, y: 0.6 }];
  const c = verticalCrossings(line, 0.4);
  assert.equal(c.ys.length, 1);
  assert.ok(Math.abs(c.ys[0] - 0.4) < 1e-9);
  assert.ok(c.inside);
  assert.ok(!verticalCrossings(line, 0.7).inside);
});

test('verticalCrossings: a folded stroke meets the playhead at several heights', () => {
  const zig = [{ x: 0.1, y: 0.8 }, { x: 0.5, y: 0.2 }, { x: 0.2, y: 0.1 }, { x: 0.6, y: 0.9 }];
  assert.ok(verticalCrossings(zig, 0.3).ys.length >= 2);
});

test('bowDecision: start, glide along the line, release after it', () => {
  const line = { pts: [{ x: 0.2, y: 0.2 }, { x: 0.6, y: 0.6 }], bowHeld: false };
  assert.equal(bowDecision(line, 0.1, 0.09, 0, 0.3).action, null);
  const st = bowDecision(line, 0.3, 0.29, 0, 0.3);
  assert.equal(st.action, 'start');
  line.bowHeld = true; line.bowY = st.y;
  const g = bowDecision(line, 0.5, 0.49, 0, 0.3);
  assert.equal(g.action, 'glide');
  assert.ok(g.y > st.y);
  assert.equal(bowDecision(line, 0.65, 0.64, 0, 0.3).action, 'release');
});

test('bowDecision: a vertical line is not started by position (it gets a timed note)', () => {
  const line = { pts: [{ x: 0.5, y: 0.2 }, { x: 0.5, y: 0.8 }], bowHeld: false };
  assert.equal(bowDecision(line, 0.5, 0.49, 0, 0.3).action, null);
  line.bowHeld = true; line.bowUntil = 500;
  assert.equal(bowDecision(line, 0.7, 0.69, 100, 0.3).action, null); // still holding
  assert.equal(bowDecision(line, 0.7, 0.69, 600, 0.3).action, 'release'); // time is up
  assert.ok(verticalBowMs(0.5) > verticalBowMs(0.1));
});

test('pitchColor: low is violet-blue, high is amber, clamped', () => {
  const lo = pitchColor(0), hi = pitchColor(1);
  assert.ok(lo[2] > lo[0]);
  assert.ok(hi[0] > hi[2]);
  assert.deepEqual(pitchColor(-1), lo);
  assert.deepEqual(pitchColor(2), hi);
});
