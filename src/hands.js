/**
 * hands.js - webcam hand tracking (MediaPipe HandLandmarker) and per-hand
 * state: pinch detection with hysteresis, smoothed pinch point, index tip.
 * Landmarks are returned in screen pixels, already mirrored (selfie view).
 */
import { dist, pinchRatio, updatePinch } from './geometry.js';

const VERSION = '0.10.14';
const MODULE_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/+esm`;
const WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}/wasm`;
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

/** Pairs of landmark indices that form the hand skeleton. */
export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

const newSlot = () => ({
  present: false, pinching: false, pinchPt: null, tip: null,
  landmarks: null, lastWrist: null, lastSeen: 0, ratio: 1,
});

export class HandTracker {
  constructor() {
    this.landmarker = null;
    this.delegate = null;
    this.lastVideoTime = -1;
    /** Two stable "slots" so a hand keeps its identity between frames. */
    this.slots = [newSlot(), newSlot()];
  }

  /** Load the model. Tries the GPU first and falls back to the CPU. */
  async init() {
    // Dynamic import: if the CDN is unreachable the rest of the app still works (mouse mode).
    const { FilesetResolver, HandLandmarker } = await import(MODULE_URL);
    const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
    const make = (delegate) =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    try {
      this.landmarker = await make('GPU');
      this.delegate = 'GPU';
    } catch (err) {
      console.warn('GPU delegate unavailable, using CPU', err);
      this.landmarker = await make('CPU');
      this.delegate = 'CPU';
    }
  }

  /**
   * Run detection (once per new video frame) and refresh the slots.
   * @param {HTMLVideoElement} video
   * @param {number} now  ms timestamp
   * @param {(p:{x:number,y:number}) => {x:number,y:number}} map normalized video coords -> mirrored screen px
   */
  update(video, now, map) {
    if (this.landmarker && video.readyState >= 2 && video.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = video.currentTime;
      const result = this.landmarker.detectForVideo(video, now);
      this.assign(result.landmarks || [], video, now, map);
    }
    return this.slots;
  }

  /** Match detected hands to slots by distance from where each slot's hand last was. */
  assign(hands, video, now, map) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const parsed = hands.slice(0, 2).map((lm) => ({
      raw: lm,
      screen: lm.map(map),
      // Pinch ratio is measured in video pixels so the aspect ratio doesn't skew it.
      ratio: pinchRatio(
        { x: lm[4].x * vw, y: lm[4].y * vh }, { x: lm[8].x * vw, y: lm[8].y * vh },
        { x: lm[0].x * vw, y: lm[0].y * vh }, { x: lm[9].x * vw, y: lm[9].y * vh },
      ),
    }));
    parsed.sort((a, b) => a.screen[0].x - b.screen[0].x);

    const span = Math.hypot(map({ x: 1, y: 1 }).x - map({ x: 0, y: 0 }).x, 1) || 1;
    // An empty slot "costs" a fixed distance so a far-away new hand prefers it
    // over stealing the other hand's identity.
    const cost = (slot, h) => (slot.lastWrist ? dist(slot.lastWrist, h.screen[0]) : span * 0.25);
    const assigned = [null, null];
    if (parsed.length === 2) {
      const direct = cost(this.slots[0], parsed[0]) + cost(this.slots[1], parsed[1]);
      const swapped = cost(this.slots[0], parsed[1]) + cost(this.slots[1], parsed[0]);
      if (direct <= swapped) { assigned[0] = parsed[0]; assigned[1] = parsed[1]; }
      else { assigned[0] = parsed[1]; assigned[1] = parsed[0]; }
    } else if (parsed.length === 1) {
      const i = cost(this.slots[0], parsed[0]) <= cost(this.slots[1], parsed[0]) ? 0 : 1;
      assigned[i] = parsed[0];
    }

    this.slots.forEach((slot, i) => {
      const h = assigned[i];
      if (!h) {
        // Keep a brief grace period so a one-frame dropout doesn't release a pinch.
        if (slot.present && now - slot.lastSeen > 250) {
          Object.assign(slot, newSlot(), { lastWrist: now - slot.lastSeen > 1000 ? null : slot.lastWrist });
        } else if (!slot.present && slot.lastWrist && now - slot.lastSeen > 1000) {
          slot.lastWrist = null;
        }
        return;
      }
      const pt = {
        x: (h.screen[4].x + h.screen[8].x) / 2,
        y: (h.screen[4].y + h.screen[8].y) / 2,
      };
      // Light smoothing (a bit of lag is better than a trembling string).
      slot.pinchPt = slot.present && slot.pinchPt
        ? { x: slot.pinchPt.x * 0.4 + pt.x * 0.6, y: slot.pinchPt.y * 0.4 + pt.y * 0.6 }
        : pt;
      slot.ratio = h.ratio;
      slot.pinching = updatePinch(slot.pinching, h.ratio);
      slot.tip = h.screen[8];
      slot.landmarks = h.screen;
      slot.lastWrist = h.screen[0];
      slot.lastSeen = now;
      slot.present = true;
    });
  }
}
