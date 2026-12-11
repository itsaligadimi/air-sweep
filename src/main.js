/**
 * main.js - wires everything together: camera, hand tracking, drawing
 * gestures, the sweeping playhead, audio, controls and the mouse fallback.
 */
import { HandTracker, HAND_CONNECTIONS } from './hands.js';
import { LineStore, drawLine, drawPlayhead, drawNoteLabel } from './lines.js';
import { AudioEngine } from './audio.js';
import { SCALES, buildNotes, yToIndex } from './music.js';
import { dist } from './geometry.js';
import {
  advancePlayhead, sweepRanges, lineEvents, acceptEvents, bpmToLoopMs, loopMsToBpm,
  addStrokePoint, polylineLength, verticalCrossings, bowDecision, verticalBowMs,
} from './sequencer.js';
import * as analytics from './analytics.js';

const $ = (id) => document.getElementById(id);
const video = $('video');
const canvas = $('stage');
const ctx = canvas.getContext('2d');

const MIN_LINE = 0.04; // shortest line (fraction of the diagonal) worth keeping
const DELETE_HOLD_MS = 1000;
const DELETE_RADIUS = 30;
const STROKE_SHOW_MS = 150; // a one-hand pinch is only drawn after this, so a joining 2nd hand can cancel it

const audio = new AudioEngine();
const store = new LineStore();
const tracker = new HandTracker();
let notes = buildNotes('pentatonicMinor');
let instrument = 'violin';
let loopMs = bpmToLoopMs(80);
let playing = true;
let pos = 0; // playhead position 0..1
let lastFrame = 0;
let W = 0;
let H = 0;
let cameraOn = false;
const labels = []; // fading note labels
const stats = { notes: 0, lines: 0 };

// Per-hand gesture state. mode: 'none' | 'draw' (one-hand freehand) | 'delete' | 'pair' (two-hand line).
const hand = [0, 1].map(() => ({ mode: 'none', wasPinching: false, start: 0, buf: [], holdLine: null, holdStart: 0 }));
let prevPair = null; // the straight line being stretched last frame
const mouse = { x: 0, y: 0, down: false, buf: [], shift: false };

function setStatus(msg) { $('status').textContent = msg || ''; }

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', resize);
resize();

/**
 * Map normalized video coords to mirrored screen px using "cover" fit, so the
 * drawn video and the landmarks line up on any window shape.
 */
function makeMapper() {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const scale = Math.max(W / vw, H / vh);
  const ox = (W - vw * scale) / 2;
  const oy = (H - vh * scale) / 2;
  return (p) => ({ x: W - (p.x * vw * scale + ox), y: p.y * vh * scale + oy });
}

function drawBackground() {
  if (cameraOn && video.readyState >= 2) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const scale = Math.max(W / vw, H / vh);
    ctx.save();
    ctx.translate(W, 0);
    ctx.scale(-1, 1); // selfie view
    ctx.drawImage(video, (W - vw * scale) / 2, (H - vh * scale) / 2, vw * scale, vh * scale);
    ctx.restore();
    ctx.fillStyle = 'rgba(0,0,0,0.12)'; // just enough to make white lines pop
    ctx.fillRect(0, 0, W, H);
  } else {
    const g = ctx.createRadialGradient(W / 2, H * 0.45, 0, W / 2, H / 2, Math.max(W, H) * 0.7);
    g.addColorStop(0, '#1b1d2b');
    g.addColorStop(1, '#07080c');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
}

/** Green bones, red joints; the pinch point gets a highlight ring. */
function drawHand(slot) {
  const lm = slot.landmarks;
  ctx.save();
  ctx.strokeStyle = 'rgba(60, 230, 90, 0.85)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  for (const [i, j] of HAND_CONNECTIONS) {
    ctx.moveTo(lm[i].x, lm[i].y);
    ctx.lineTo(lm[j].x, lm[j].y);
  }
  ctx.stroke();
  ctx.fillStyle = 'rgba(255, 50, 50, 0.95)';
  for (const p of lm) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }
  if (slot.pinching) {
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(slot.pinchPt.x, slot.pinchPt.y, 14, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

/** Keep a finished drawing as a line unless it is just an accidental tap. */
function addIfLongEnough(pts) {
  if (pts.length >= 2 && polylineLength(pts) / Math.hypot(W, H) >= MIN_LINE) {
    store.add(pts, W, H);
    stats.lines++;
    analytics.lineCreated();
  }
}

function drawHoldRing(p, progress) {
  ctx.save();
  ctx.strokeStyle = '#ff4d4d';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(p.x, p.y, 22, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/**
 * Hand gestures. Returns what to preview: { pair, strokes[] }.
 *  - both hands pinch: a straight line between the pinch points (cancels any freehand stroke)
 *  - one hand pinches on empty space: freehand stroke, committed on release
 *  - one hand pinches on a line and holds ~1 s: delete that line
 */
function processHands(slots, now) {
  const preview = { pair: null, strokes: [] };
  const [s0, s1] = slots;
  const both = s0.pinching && s1.pinching;
  if (both) preview.pair = { a: s0.pinchPt, b: s1.pinchPt };

  slots.forEach((slot, i) => {
    const h = hand[i];
    const other = slots[1 - i];
    if (slot.pinching && !h.wasPinching) {
      // Decide the meaning of this pinch once, at its start.
      h.start = now;
      h.buf = [];
      h.holdLine = null;
      if (other.pinching) {
        h.mode = 'pair';
        hand[1 - i].mode = 'pair'; // a hand that started a freehand stroke a moment ago joins the pair instead
        hand[1 - i].buf = [];
      } else if (store.nearest(slot.pinchPt, DELETE_RADIUS, W, H)) {
        h.mode = 'delete';
      } else {
        h.mode = 'draw';
      }
    }
    if (slot.pinching && h.mode === 'draw') {
      addStrokePoint(h.buf, slot.pinchPt);
      // Why wait before showing: if a second hand is about to join, this was
      // meant to be a straight line, and flashing a freehand stroke would be wrong.
      if (now - h.start > STROKE_SHOW_MS) preview.strokes.push(h.buf);
    }
    if (slot.pinching && h.mode === 'delete') {
      const line = store.nearest(slot.pinchPt, DELETE_RADIUS, W, H);
      if (line !== h.holdLine) { h.holdLine = line; h.holdStart = now; }
      if (line) {
        const p = Math.min(1, (now - h.holdStart) / DELETE_HOLD_MS);
        drawHoldRing(slot.pinchPt, p);
        if (p >= 1) { store.remove(line); h.holdLine = null; h.mode = 'none'; }
      }
    }
    if (!slot.pinching && h.wasPinching) {
      if (h.mode === 'draw') {
        // Commit only if the stroke was long enough to be seen; shorter means a stray pinch.
        if (now - h.start > STROKE_SHOW_MS) addIfLongEnough(h.buf);
      }
      h.mode = 'none';
      h.buf = [];
      h.holdLine = null;
    }
    h.wasPinching = slot.pinching;
  });

  // Commit the straight line when the two-hand stretch ends.
  if (prevPair && !preview.pair) addIfLongEnough([prevPair.a, prevPair.b]);
  prevPair = preview.pair ? { a: { ...preview.pair.a }, b: { ...preview.pair.b } } : null;
  return preview;
}

/** Mark a line as hit and show its note name at the hit point. */
function showHit(line, x, y, name, now) {
  store.hit(line, x * W, y * H, now);
  labels.push({ t: now, x: x * W, y: y * H, name });
  stats.notes++;
  analytics.notePlayed();
}

/** Plucked instruments: one note each time the playhead first touches the line. */
function sweepPlucked(ranges, now) {
  for (const line of store.lines) {
    const events = lineEvents(line.pts, ranges);
    if (!events.length) continue;
    const { accepted, lastTrigger } = acceptEvents(events, line.lastTrigger, now, pos, loopMs);
    line.lastTrigger = lastTrigger;
    for (const e of accepted) {
      const note = notes[yToIndex(e.y, notes.length)];
      // Longer lines ring longer: it makes a big gesture feel weightier than a flick.
      const ring = Math.min(1, store.lengthNorm(line, W, H) / 0.5);
      audio.play(note.freq, 0.8, instrument, ring);
      showHit(line, e.x, e.y, note.name, now);
    }
  }
}

/**
 * Violin: each line holds a bowed note while the playhead travels along it,
 * gliding in pitch as the stroke rises and falls, and releases when the
 * playhead leaves. Near-vertical lines get a timed note instead.
 */
function sweepBowed(ranges, now, prevPos) {
  const live = new Set();
  for (const line of store.lines) {
    live.add(line.id);
    line.bowHeld = audio.isBowing(line.id);
    const len = store.lengthNorm(line, W, H);
    const d = bowDecision(line, pos, prevPos, now, len);
    if (d.action === 'start') {
      const note = notes[yToIndex(d.y, notes.length)];
      audio.bowStart(line.id, note.freq, 0.85);
      line.bowY = d.y;
      line.noteIdx = yToIndex(d.y, notes.length);
      line.sounding = true;
      showHit(line, pos, d.y, note.name, now);
    } else if (d.action === 'glide') {
      const idx = yToIndex(d.y, notes.length);
      line.bowY = d.y;
      if (idx !== line.noteIdx) {
        line.noteIdx = idx;
        audio.bowGlide(line.id, notes[idx].freq);
        showHit(line, pos, d.y, notes[idx].name, now);
      }
    } else if (d.action === 'release') {
      audio.bowRelease(line.id);
      line.sounding = false;
    }

    // Timed note for a (near-)vertical line: start when the playhead passes it.
    const c = verticalCrossings(line.pts, pos);
    if (c.maxX - c.minX < 0.01 && !line.bowHeld && lineEvents(line.pts, ranges).length) {
      const y = line.pts.reduce((a, p) => a + p.y, 0) / line.pts.length;
      const note = notes[yToIndex(y, notes.length)];
      audio.bowStart(line.id, note.freq, 0.85);
      line.bowUntil = now + verticalBowMs(len);
      line.sounding = true;
      showHit(line, c.minX, y, note.name, now);
    }
    // End a timed note when its time is up.
    if (line.bowUntil && now >= line.bowUntil && audio.isBowing(line.id) && c.maxX - c.minX < 0.01) {
      audio.bowRelease(line.id);
      line.bowUntil = 0;
      line.sounding = false;
    }
  }
  // Lines that were deleted while sounding must go quiet.
  for (const id of [...audio.bows.keys()]) if (!live.has(id)) audio.bowRelease(id);
}

/** Advance the playhead and play every line it touches this frame. */
function sweep(now, dt) {
  if (!playing) return;
  const prev = pos;
  pos = advancePlayhead(pos, Math.min(dt, 100), loopMs);
  const ranges = sweepRanges(prev, pos);
  if (instrument === 'violin') sweepBowed(ranges, now, prev);
  else sweepPlucked(ranges, now);
  if (labels.length > 40) labels.splice(0, labels.length - 40);
}

function frame(now) {
  const dt = lastFrame ? now - lastFrame : 16;
  lastFrame = now;
  drawBackground();

  let preview = { pair: null, strokes: [] };
  if (cameraOn && tracker.landmarker) {
    const slots = tracker.update(video, now, makeMapper());
    for (const slot of slots) {
      if (slot.present) {
        drawHand(slot);
        analytics.handsDetected(); // first time only; cheap to call every frame
      }
    }
    preview = processHands(slots, now);
  }

  sweep(now, dt);

  for (const l of store.lines) drawLine(ctx, l, store.px(l, W, H), now);

  // Live previews: the straight line being stretched, freehand strokes, the mouse drag.
  if (preview.pair) drawLine(ctx, { hitAt: -1e9, amp: 0, hitX: 0 }, [preview.pair.a, preview.pair.b], now, true);
  for (const buf of preview.strokes) if (buf.length > 1) drawLine(ctx, { hitAt: -1e9, amp: 0, hitX: 0 }, buf, now, true);
  if (mouse.down && mouse.buf.length) {
    const pts = mouse.shift ? [mouse.buf[0], { x: mouse.x, y: mouse.y }] : mouse.buf;
    if (pts.length > 1) drawLine(ctx, { hitAt: -1e9, amp: 0, hitX: 0 }, pts, now, true);
  }

  drawPlayhead(ctx, pos * W, W, H, playing);
  for (const l of labels) drawNoteLabel(ctx, l, now);
  requestAnimationFrame(frame);
}

// ---- Controls --------------------------------------------------------------

const undo = () => store.undo();
const clear = () => store.clear();
function togglePlay() {
  playing = !playing;
  if (!playing) audio.bowReleaseAll();
  $('play').firstChild.textContent = playing ? 'Pause ' : 'Play ';
}
$('undo').onclick = undo;
$('clear').onclick = clear;
$('play').onclick = togglePlay;
window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.tagName === 'SELECT') return;
  const k = e.key.toLowerCase();
  if (k === 'z') undo();
  else if (k === 'c') clear();
  else if (k === ' ' && $('start').hidden) {
    e.preventDefault(); // Space would otherwise also click the focused button or scroll
    togglePlay();
  }
  mouse.shift = e.shiftKey;
});
window.addEventListener('keyup', (e) => { mouse.shift = e.shiftKey; });

const scaleSel = $('scale');
for (const [key, { label }] of Object.entries(SCALES)) scaleSel.add(new Option(label, key));
scaleSel.onchange = () => { notes = buildNotes(scaleSel.value); };
$('sound').onchange = (e) => { instrument = e.target.value; audio.bowReleaseAll(); };
$('clear').addEventListener('click', () => audio.bowReleaseAll());

/** Tempo slider: the loop is 4 beats, so BPM sets how long one sweep takes. */
function setTempo(bpm) {
  loopMs = bpmToLoopMs(bpm);
  $('bpm').textContent = `${bpm} BPM`;
  $('tempo').value = bpm;
}
$('tempo').oninput = (e) => setTempo(Number(e.target.value));
setTempo(80);

// Mouse / touch fallback: drag to draw a freehand line (hold Shift for a straight one).
canvas.addEventListener('pointerdown', (e) => {
  audio.start();
  mouse.down = true;
  mouse.x = e.clientX; mouse.y = e.clientY;
  mouse.shift = e.shiftKey;
  mouse.buf = [{ x: e.clientX, y: e.clientY }];
});
canvas.addEventListener('pointermove', (e) => {
  mouse.x = e.clientX; mouse.y = e.clientY;
  if (mouse.down) addStrokePoint(mouse.buf, mouse);
});
window.addEventListener('pointerup', (e) => {
  if (!mouse.down) return;
  mouse.down = false;
  const pts = mouse.shift ? [mouse.buf[0], { x: e.clientX, y: e.clientY }] : [...mouse.buf, { x: e.clientX, y: e.clientY }];
  addIfLongEnough(pts);
  mouse.buf = [];
});
canvas.addEventListener('dblclick', (e) => {
  // Mouse equivalent of hold-to-delete. (The first click of a double-click made a tiny tap, which is ignored.)
  const line = store.nearest({ x: e.clientX, y: e.clientY }, DELETE_RADIUS, W, H);
  if (line) store.remove(line);
});

// ---- Start-up --------------------------------------------------------------

/** Turn a getUserMedia error into something a person can act on. */
function cameraMessage(err) {
  if (!navigator.mediaDevices) return 'Camera needs a secure (https) page. You can still draw lines with the mouse.';
  switch (err && err.name) {
    case 'NotAllowedError': return 'Camera permission was denied. Allow it in your browser, or draw lines with the mouse.';
    case 'NotFoundError': return 'No camera found. You can still draw lines with the mouse.';
    default: return 'Could not start the camera. You can still draw lines with the mouse.';
  }
}

async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('no mediaDevices');
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  video.srcObject = stream;
  await video.play();
  cameraOn = true;
}

async function start() {
  analytics.startClicked();
  $('start').hidden = true;
  $('controls').hidden = false;
  $('hint').hidden = false;
  await audio.start();
  setStatus('Starting camera...');
  try {
    await startCamera();
    analytics.cameraGranted();
  } catch (err) {
    analytics.cameraFailed(err);
    console.warn('camera unavailable:', err);
    setStatus(cameraMessage(err));
    return;
  }
  setStatus('Loading hand tracking...');
  try {
    await tracker.init();
    setStatus('');
  } catch (err) {
    console.warn('hand tracking failed to load:', err);
    setStatus('Hand tracking could not load (check your connection). You can still draw lines with the mouse.');
  }
}

$('startBtn').onclick = start;
requestAnimationFrame(frame);

// Handy for debugging and tests.
window.airSweep = { store, audio, tracker, stats, get pos() { return pos; }, setTempo };
