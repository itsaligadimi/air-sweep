/**
 * music.js - scales and the height -> note mapping (pure, no DOM).
 */

/** Scale choices. All are forgiving: any string you draw sounds musical. */
export const SCALES = {
  pentatonicMinor: { label: 'Minor pentatonic', intervals: [0, 3, 5, 7, 10] },
  pentatonicMajor: { label: 'Major pentatonic', intervals: [0, 2, 4, 7, 9] },
  hirajoshi: { label: 'Hirajoshi', intervals: [0, 2, 3, 7, 8] },
  dorian: { label: 'Dorian', intervals: [0, 2, 3, 5, 7, 9, 10] },
};

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** MIDI note number -> frequency in Hz (A4 = 69 = 440 Hz). */
export const midiToFreq = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

/** MIDI note number -> name with octave, e.g. 60 -> "C4". */
export const midiToName = (midi) => NAMES[midi % 12] + (Math.floor(midi / 12) - 1);

/**
 * Build the ascending list of playable notes: the scale repeated over
 * `octaves` octaves, plus the root again on top so the range ends on a tonic.
 * @returns {{midi:number, freq:number, name:string}[]}
 */
export function buildNotes(scaleKey = 'pentatonicMinor', rootMidi = 48, octaves = 3) {
  const { intervals } = SCALES[scaleKey] ?? SCALES.pentatonicMinor;
  const midis = [];
  for (let o = 0; o < octaves; o++) {
    for (const i of intervals) midis.push(rootMidi + o * 12 + i);
  }
  midis.push(rootMidi + octaves * 12);
  return midis.map((midi) => ({ midi, freq: midiToFreq(midi), name: midiToName(midi) }));
}

/**
 * Map a screen height to a note index: the higher on screen, the higher the pitch.
 * @param {number} yNorm 0 (top) .. 1 (bottom)
 * @param {number} count number of notes available
 * @param {number} margin fraction of the screen at the top and bottom that is pinned to the highest/lowest note
 *
 * Why a margin: nobody can place a line exactly at the screen edge, so the
 * extreme notes would otherwise be nearly unreachable.
 */
export function yToIndex(yNorm, count, margin = 0.06) {
  const t = Math.min(1, Math.max(0, (yNorm - margin) / (1 - 2 * margin)));
  return Math.round((1 - t) * (count - 1));
}
