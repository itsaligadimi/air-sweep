/**
 * analytics.js - anonymous usage events sent to self-hosted Umami, so we can
 * see whether visitors actually try the instrument (start, camera, hands,
 * lines drawn, notes played, time spent playing).
 *
 * Only short event names are sent. No camera frames, landmarks or audio ever
 * leave the browser. Events are deliberately sparse (first time or milestones,
 * not every action) to keep the stats readable and the traffic light.
 *
 * Every call is guarded: if the tracker is blocked by an ad blocker, still
 * loading, or absent, the app must keep working exactly as before.
 */

const FLUSH_EVERY_MS = 1000;
const FLUSH_GIVE_UP_MS = 20000; // stop retrying if the tracker never arrives (blocked)

const LINE_MILESTONES = [1, 5, 20];
const NOTE_MILESTONES = [1, 10, 50, 200];
const ENGAGED_BUCKETS = [
  { ms: 30 * 1000, label: '30s' },
  { ms: 2 * 60 * 1000, label: '2min' },
  { ms: 5 * 60 * 1000, label: '5min' },
];

/** Events fired before the deferred tracker script finished loading wait here. */
const pending = [];
let flushTimer = null;
let flushStarted = 0;

const once = new Set();
let linesMade = 0;
let notes = 0;

/** Try to deliver one event. Returns true when Umami accepted it (or there is nothing to do). */
function send(name, data) {
  try {
    const u = window.umami;
    if (!u || typeof u.track !== 'function') return false;
    if (data) u.track(name, data);
    else u.track(name);
    return true;
  } catch (_) {
    // Analytics must never throw into the app; drop the event instead.
    return true;
  }
}

function flush() {
  for (let i = pending.length - 1; i >= 0; i--) {
    if (send(pending[i][0], pending[i][1])) pending.splice(i, 1);
  }
  if (!pending.length || performance.now() - flushStarted > FLUSH_GIVE_UP_MS) {
    pending.length = 0;
    clearInterval(flushTimer);
    flushTimer = null;
  }
}

/** Send an event now, or queue it briefly while the tracker script loads. */
export function track(name, data) {
  try {
    if (send(name, data)) return;
    pending.push([name, data]);
    if (!flushTimer) {
      flushStarted = performance.now();
      flushTimer = setInterval(flush, FLUSH_EVERY_MS);
    }
  } catch (_) { /* never break the app */ }
}

/** Fire an event at most once per page load. */
function trackOnce(key, name, data) {
  if (once.has(key)) return;
  once.add(key);
  track(name, data);
}

export function startClicked() { trackOnce('start', 'start_clicked'); }

export function cameraGranted() {
  trackOnce('camera', 'camera_granted');
  startEngagementClock();
}

/** Map a getUserMedia failure to denied vs. no camera at all. */
export function cameraFailed(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    trackOnce('camera', 'camera_denied');
  } else {
    // Missing API (insecure page), NotFoundError, or the device can't be opened.
    trackOnce('camera', 'no_camera');
  }
}

export function handsDetected() { trackOnce('hands', 'hands_detected'); }

/** Count a kept line; report only the 1st, 5th and 20th. */
export function lineCreated() {
  linesMade++;
  if (LINE_MILESTONES.includes(linesMade)) track('line_created', { count: linesMade });
}

/** Count a played note; report only at 1, 10, 50 and 200. */
export function notePlayed() {
  notes++;
  if (NOTE_MILESTONES.includes(notes)) track('note_milestone', { count: notes });
}

// ---- Engagement time -------------------------------------------------------
// Counts only time while the camera is running and the tab is visible, so a
// page left open in a background tab doesn't look like someone playing.

let engagedMs = 0;
let lastTick = 0;
let engageTimer = null;
let cameraRunning = false;

function tick() {
  const now = performance.now();
  if (cameraRunning && !document.hidden) engagedMs += now - lastTick;
  lastTick = now;
  for (const b of ENGAGED_BUCKETS) {
    if (engagedMs >= b.ms) trackOnce('engaged_' + b.label, 'engaged', { after: b.label });
  }
  if (once.has('engaged_5min')) {
    clearInterval(engageTimer);
    engageTimer = null;
  }
}

function startEngagementClock() {
  if (engageTimer || cameraRunning) return;
  cameraRunning = true;
  lastTick = performance.now();
  engageTimer = setInterval(tick, 1000);
  document.addEventListener('visibilitychange', tick);
}
