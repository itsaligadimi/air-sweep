# Air Sweep

Draw music in mid-air. Pinch with your fingers to draw lines on the screen, and a glowing **playhead sweeps across the screen from left to right, forever**, playing a note every time it reaches a line. **Higher on screen means a higher note**, on a scale that always sounds good. Draw a few lines and you have a loop; add more and you have a song.

Everything runs in your browser: webcam hand tracking with MediaPipe and sound from the Web Audio API. No backend, no build step, nothing is uploaded. It's a sibling of [Air Strings](https://github.com/itsaligadimi/air-strings).

**Live demo:** https://itsaligadimi.github.io/air-sweep/

Made by [Ali Ghadimi](https://instagram.com/alighadimi.log) - follow along on Instagram: **[@alighadimi.log](https://instagram.com/alighadimi.log)**

## Screenshot / GIF

![Air Sweep screenshot](docs/screenshot.png)

<!-- TODO: add a screen-recording GIF here, e.g. docs/demo.gif -->

## How to play

| Gesture | What happens |
| --- | --- |
| Pinch thumb + index on **both** hands, pull apart | A straight line is drawn between your two pinch points; release to keep it |
| Pinch with **one** hand on empty space and drag | Draws a freehand line, kept when you release |
| Pinch with one hand **on a line** and hold ~1 second | Deletes that line (a red ring fills up) |
| `Space` / **Pause** | Pause or resume the playhead |
| `Z` / **Undo** | Remove the last line |
| `C` / **Clear** | Remove all lines |

Controls at the bottom: tempo slider (30-120 BPM, i.e. an 8 to 2 second sweep), scale (minor pentatonic, major pentatonic, Hirajoshi, Dorian) and sound (violin, marimba, bell, pluck; violin is the default).

No camera? You can still play with a mouse: drag to draw a freehand line (hold `Shift` for a straight one) and double-click a line to delete it.

## How it sounds

- **Violin (default):** a bowed note. While the playhead travels along a line the bow stays on it, gliding in pitch as the line rises and falls (legato). When the playhead leaves the line, the note releases smoothly. A vertical line is met only for an instant, so it gets a timed note instead, longer for longer lines.
- **Marimba, bell, pluck:** a line plays when the playhead first touches it, at the height where they meet. A straight line plays one note per pass. A freehand line plays along its shape, like a melody; notes from one line are spaced by a small window (4% of the loop) so a wiggle can't machine-gun. Longer lines ring longer.
- Lines glow brighter and wobble briefly when hit, with the note name shown at the hit point. Each line's colour depends on its height: low lines are violet-blue, high lines pink to amber.

## Run locally

The webcam only works on `https://` pages or `localhost`, so serve the folder:

```bash
npx serve .
# or
python3 -m http.server 8080
```

Then open http://localhost:8080 (or whatever port is printed) and allow camera access.

## How it works

- `src/hands.js` - loads MediaPipe Tasks Vision `HandLandmarker` from a CDN (GPU delegate, CPU fallback), tracks two hands, and turns landmarks into a pinch state (thumb tip to index tip distance divided by hand size, with hysteresis) and a smoothed pinch point.
- `src/sequencer.js` - the pure playhead logic, including where the playhead meets a line and the bow start/glide/release decisions, plus advancing and wrapping, the x ranges swept between frames (including across the loop seam), which line segments were touched, and the retrigger window.
- `src/lines.js` - the line store, hit-test for deleting, and drawing (lines, wobble and glow, the playhead, note labels).
- `src/music.js` - scales over 3 octaves and the screen-height to note mapping.
- `src/audio.js` - a bowed violin voice (detuned saws, body formant filters, delayed vibrato, bow noise), Karplus-Strong plucks plus additive marimba and bell voices, through a little echo and a generated reverb, with a cap on simultaneous voices.
- `src/geometry.js` - small pure helpers (distances, pinch logic).
- `src/analytics.js` - guarded Umami usage events (start, camera, hands, lines and notes milestones, engaged time).
- `src/main.js` - camera, gestures, render loop, controls and the mouse fallback.

## Tests

```bash
npm run check   # syntax check
npm test        # unit tests: playhead crossing incl. loop wrap-around, retrigger window, height-to-note, ...
python3 tests/smoke.py   # headless Chromium load + mouse-fallback sweep test (needs playwright)
```

## Known limitations

- Needs a recent Chromium, Firefox or Safari with webcam and WebAudio; hand tracking runs best with a GPU.
- Hand tracking can lose a hand in poor light or when hands overlap; lines you already made are unaffected.
- A two-hand pinch makes a straight line and a one-hand pinch makes a freehand line: if you start with one hand, bring the other in quickly (within about a fifth of a second) to get a straight line.
- The model and MediaPipe runtime are downloaded from a CDN on first start, so an internet connection is needed.

## Analytics

This site uses [Umami](https://umami.is), self-hosted at analytics.creplory.com, to collect anonymous, cookieless page and event stats: visits, visit duration, and a few usage milestones (start clicked, camera allowed or not, first hands detected, lines drawn, notes played, time spent playing). No camera data ever leaves the browser; video and hand tracking stay on your device. Local runs on `localhost` are not counted.

## License

MIT - see [LICENSE](LICENSE).
