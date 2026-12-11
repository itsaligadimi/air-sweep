/**
 * audio.js - Web Audio engine: a bowed violin voice, Karplus-Strong plucks and
 * soft marimba and bell synths, through a short echo and a reverb.
 * `karplusStrong` is pure and testable in Node.
 */

/**
 * Karplus-Strong plucked-string synthesis: a burst of noise circulates in a
 * delay line whose length sets the pitch, and an averaging filter in the loop
 * makes the bright noise decay into a warm tone, like a real string.
 *
 * The delay length must be a whole number of samples, so the pitch is
 * slightly off; callers fix that with `playbackRate` using `actualFreq`.
 * @returns {{samples: Float32Array, actualFreq: number}}
 */
export function karplusStrong(freq, sampleRate, seconds = 2.6, rand = Math.random) {
  const period = Math.max(2, Math.round(sampleRate / freq));
  const actualFreq = sampleRate / period;
  const line = new Float32Array(period);
  // Softened noise (one-pole lowpass) gives a rounder attack than raw noise.
  let prev = 0;
  for (let i = 0; i < period; i++) {
    prev = prev * 0.35 + (rand() * 2 - 1) * 0.65;
    line[i] = prev;
  }
  // Why scale the loop gain by frequency: high notes cycle the loop many more
  // times per second, so a fixed gain would make them die almost instantly.
  const gain = Math.pow(0.001, 1 / (actualFreq * 2.2));
  const out = new Float32Array(Math.floor(sampleRate * seconds));
  let idx = 0;
  for (let i = 0; i < out.length; i++) {
    const next = line[(idx + 1) % period];
    out[i] = line[idx];
    line[idx] = gain * 0.5 * (line[idx] + next);
    idx = (idx + 1) % period;
  }
  // Short fade-out so the buffer never ends with a click.
  const fade = Math.min(out.length, Math.floor(sampleRate * 0.05));
  for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= i / fade;
  return { samples: out, actualFreq };
}

/** Owns the AudioContext, effects chain and a cache of rendered notes. */
export class AudioEngine {
  constructor(maxVoices = 24) {
    this.ctx = null;
    this.cache = new Map();
    this.voices = 0;
    this.maxVoices = maxVoices;
    this.bows = new Map(); // owner key (a line) -> BowedVoice
    this.maxBows = 10;
  }

  /** Create the context. Must be called from a user gesture (the Start button). */
  async start() {
    if (this.ctx) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx();
    const ctx = this.ctx;

    // Final compressor keeps many simultaneous strings from clipping.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    comp.connect(ctx.destination);

    this.input = ctx.createGain();
    this.input.gain.value = 0.8;
    this.input.connect(comp);

    // Echo with a darkening filter in the feedback loop.
    const delay = ctx.createDelay(1);
    delay.delayTime.value = 0.28;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.32;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 2400;
    const echoWet = ctx.createGain();
    echoWet.gain.value = 0.22;
    this.input.connect(delay);
    delay.connect(tone);
    tone.connect(feedback);
    feedback.connect(delay);
    tone.connect(echoWet);
    echoWet.connect(comp);

    // Reverb from a generated impulse response (decaying stereo noise), so no
    // audio file has to be downloaded.
    const reverb = ctx.createConvolver();
    reverb.buffer = this.makeImpulse(2.4);
    const reverbWet = ctx.createGain();
    reverbWet.gain.value = 0.3;
    this.input.connect(reverb);
    reverb.connect(reverbWet);
    reverbWet.connect(comp);

    if (ctx.state === 'suspended') await ctx.resume();
  }

  /** Stereo noise with a cubic decay envelope. */
  makeImpulse(seconds) {
    const ctx = this.ctx;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    }
    return buf;
  }

  /** Render (once) and cache the pluck for a frequency. */
  getBuffer(freq) {
    const key = freq.toFixed(2);
    let entry = this.cache.get(key);
    if (!entry) {
      const { samples, actualFreq } = karplusStrong(freq, this.ctx.sampleRate);
      const buffer = this.ctx.createBuffer(1, samples.length, this.ctx.sampleRate);
      buffer.copyToChannel(samples, 0);
      entry = { buffer, rate: freq / actualFreq };
      this.cache.set(key, entry);
    }
    return entry;
  }

  /**
   * Play a note.
   * @param {number} freq     Hz
   * @param {number} velocity 0..1
   * @param {'pluck'|'marimba'|'bell'} kind instrument
   * @param {number} ring     0..1, how long the note rings (longer drawn lines ring longer)
   * Extra voices beyond the cap are dropped so a busy drawing can't choke the browser.
   */
  play(freq, velocity = 0.8, kind = 'pluck', ring = 0.5) {
    if (!this.ctx || this.voices >= this.maxVoices) return;
    if (kind === 'pluck') this.playPluck(freq, velocity);
    else this.playSynth(freq, velocity, kind, ring);
  }

  playPluck(freq, velocity) {
    const { buffer, rate } = this.getBuffer(freq);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = 0.25 + 0.55 * velocity;
    src.connect(g);
    g.connect(this.input);
    this.voices++;
    src.onended = () => {
      this.voices--;
      g.disconnect();
    };
    src.start();
  }

  /**
   * Soft additive synth. Each partial is [frequency ratio, gain, decay scale].
   * Why these ratios: a marimba bar is tuned so its 2nd partial sits 2 octaves
   * up (ratio 4) and dies fast; a bell has inharmonic partials, which is what
   * makes it sound like metal rather than a flute.
   */
  playSynth(freq, velocity, kind, ring) {
    const ctx = this.ctx;
    const t0 = ctx.currentTime;
    const partials = kind === 'bell'
      ? [[1, 1, 1], [2.76, 0.45, 0.6], [5.4, 0.22, 0.35], [8.93, 0.1, 0.2]]
      : [[1, 1, 1], [4, 0.35, 0.12]];
    const dur = (kind === 'bell' ? 2.6 : 1.0) * (0.7 + 0.8 * ring);
    const out = ctx.createGain();
    out.gain.value = (0.18 + 0.32 * velocity) * (kind === 'bell' ? 0.8 : 1);
    out.connect(this.input);
    this.voices++;
    let remaining = partials.length;
    for (const [ratio, gain, decay] of partials) {
      const f = freq * ratio;
      if (f > 12000) { remaining--; continue; } // stay clear of aliasing and hearing limits
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      // Fast attack avoids a click; exponential decay is how struck bars die away.
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(gain, t0 + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur * decay + 0.02);
      osc.connect(env);
      env.connect(out);
      osc.start(t0);
      osc.stop(t0 + dur * decay + 0.06);
      osc.onended = () => {
        env.disconnect();
        if (--remaining <= 0) {
          this.voices--;
          out.disconnect();
        }
      };
    }
  }

  // ---- Bowed violin ---------------------------------------------------------

  /** A 2 s loop of soft noise used as bow "scratch", shared by all bowed voices. */
  getNoiseBuffer() {
    if (!this.noiseBuf) {
      const len = this.ctx.sampleRate * 2;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    return this.noiseBuf;
  }

  /**
   * Start (or restart) a bowed note for `key`. Returns the voice so the caller
   * can glide it. If too many are sounding, the oldest is faded out first.
   */
  bowStart(key, freq, velocity = 0.8) {
    if (!this.ctx) return null;
    const old = this.bows.get(key);
    if (old) old.release(0.05);
    if (this.bows.size >= this.maxBows) {
      const [k, v] = this.bows.entries().next().value; // Map keeps insertion order: oldest first
      v.release(0.06);
      this.bows.delete(k);
    }
    const voice = new BowedVoice(this, freq, velocity);
    this.bows.set(key, voice);
    voice.onDone = () => { if (this.bows.get(key) === voice) this.bows.delete(key); };
    return voice;
  }

  /** Glide a sounding bowed note to a new pitch (legato along a stroke). */
  bowGlide(key, freq) {
    const v = this.bows.get(key);
    if (v && !v.released) v.glide(freq);
  }

  bowRelease(key, time = 0.22) {
    const v = this.bows.get(key);
    if (v) { v.release(time); this.bows.delete(key); }
  }

  bowReleaseAll(time = 0.15) {
    for (const v of this.bows.values()) v.release(time);
    this.bows.clear();
  }

  isBowing(key) { return this.bows.has(key); }
}

/**
 * One bowed violin note: two slightly detuned sawtooth oscillators (the
 * string) through three bandpass filters that imitate the resonances of a
 * violin body (~300 Hz, ~1 kHz, ~3 kHz), plus a little filtered noise for the
 * bow's scratch. The bow attack is a ~90 ms swell, the note holds while bowed,
 * and a 5.5 Hz vibrato fades in after ~180 ms like a player adding it.
 */
class BowedVoice {
  constructor(engine, freq, velocity) {
    const ctx = engine.ctx;
    this.ctx = ctx;
    this.released = false;
    const t0 = ctx.currentTime;
    this.level = 0.16 + 0.14 * velocity;

    this.env = ctx.createGain();
    this.env.gain.setValueAtTime(0.0001, t0);
    this.env.gain.linearRampToValueAtTime(this.level, t0 + 0.09);
    this.env.connect(engine.input);

    // Body: parallel formants plus a quiet dry path so the tone stays full.
    const body = ctx.createGain();
    body.gain.value = 1;
    const dry = ctx.createGain();
    dry.gain.value = 0.35;
    body.connect(dry);
    dry.connect(this.env);
    for (const [f, q, g] of [[300, 2.2, 1.0], [1000, 2.5, 0.8], [3000, 3, 0.5]]) {
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = f;
      bp.Q.value = q;
      const bg = ctx.createGain();
      bg.gain.value = g;
      body.connect(bp);
      bp.connect(bg);
      bg.connect(this.env);
    }
    // Tame the very top of the saw so it isn't harsh.
    const warm = ctx.createBiquadFilter();
    warm.type = 'lowpass';
    warm.frequency.value = 5500;
    warm.connect(body);

    this.oscs = [];
    for (const cents of [-6, 6]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = freq;
      o.detune.value = cents;
      const og = ctx.createGain();
      og.gain.value = 0.5;
      o.connect(og);
      og.connect(warm);
      o.start(t0);
      this.oscs.push(o);
    }

    // Delayed vibrato: LFO -> depth gain (in cents) -> oscillator detune.
    this.lfo = ctx.createOscillator();
    this.lfo.frequency.value = 5.5;
    this.vibDepth = ctx.createGain();
    this.vibDepth.gain.setValueAtTime(0, t0);
    this.vibDepth.gain.setValueAtTime(0, t0 + 0.18);
    this.vibDepth.gain.linearRampToValueAtTime(7, t0 + 0.6); // ~7 cents
    this.lfo.connect(this.vibDepth);
    for (const o of this.oscs) this.vibDepth.connect(o.detune);
    this.lfo.start(t0);

    // Bow noise: band-limited hiss that follows the same envelope.
    this.noise = ctx.createBufferSource();
    this.noise.buffer = engine.getNoiseBuffer();
    this.noise.loop = true;
    const nf = ctx.createBiquadFilter();
    nf.type = 'bandpass';
    nf.frequency.value = 2500;
    nf.Q.value = 0.8;
    const ng = ctx.createGain();
    ng.gain.value = 0.06;
    this.noise.connect(nf);
    nf.connect(ng);
    ng.connect(this.env);
    this.noise.start(t0);
  }

  /** Slide to a new pitch over ~60 ms, so a stroke's melody is legato. */
  glide(freq) {
    const t = this.ctx.currentTime;
    for (const o of this.oscs) o.frequency.setTargetAtTime(freq, t, 0.025);
  }

  /** Smooth fade-out, then stop and disconnect everything (no clicks, no leaks). */
  release(time = 0.22) {
    if (this.released) return;
    this.released = true;
    const t = this.ctx.currentTime;
    const g = this.env.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(Math.max(g.value, 0.0001), t);
    g.linearRampToValueAtTime(0.0001, t + time);
    const end = t + time + 0.02;
    for (const o of [...this.oscs, this.lfo]) o.stop(end);
    this.noise.stop(end);
    this.oscs[0].onended = () => {
      this.env.disconnect();
      if (this.onDone) this.onDone();
    };
  }
}
