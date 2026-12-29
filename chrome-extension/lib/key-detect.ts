/**
 * Musical key detection from audio spectra.
 *
 * Pipeline (per analysis frame, ~4–5 frames/second):
 *   magnitude spectrum (from an AnalyserNode) → spectral peaks → fine pitch-class histogram
 *   (10 bins per semitone, so we can correct for recordings not tuned to A440)
 *
 * At estimate time:
 *   fine histogram → tuning offset → 12-bin chroma → correlate with 24 key profiles
 *   (Krumhansl–Kessler and Temperley, averaged) → best key + confidence.
 */

export type Mode = 'major' | 'minor';

export interface KeyEstimate {
  /** Pitch class of the tonic, 0 = C … 11 = B. */
  tonic: number;
  mode: Mode;
  /** 0–1: how clearly the best key beats the runner-up. */
  confidence: number;
  /** Runner-up key, useful for relative major/minor ambiguity. */
  runnerUp: { tonic: number; mode: Mode };
  /** Correlation gap between best and runner-up (small = ambiguous). */
  margin: number;
  /** Tuning deviation from A440 in cents (−50…+50). */
  tuningCents: number;
}

const FINE = 10; // histogram bins per semitone
const BINS = 12 * FINE;
const F_MIN = 60; // Hz: below this, FFT resolution can't separate semitones well
const F_MAX = 2500; // Hz: above this it's mostly harmonics, cymbals and noise
const PEAK_FLOOR_DB = 45; // ignore peaks this far below the frame's loudest peak
const SILENCE_DB = -75; // frames whose loudest peak is below this are skipped

// Key profiles, index 0 = tonic.
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const TEMPERLEY_MAJOR = [0.748, 0.06, 0.488, 0.082, 0.67, 0.46, 0.096, 0.715, 0.104, 0.366, 0.057, 0.4];
const TEMPERLEY_MINOR = [0.712, 0.084, 0.474, 0.618, 0.049, 0.46, 0.105, 0.747, 0.404, 0.067, 0.133, 0.33];

export class ChromaAccumulator {
  private readonly hist = new Float64Array(BINS);
  private readonly binHz: number;
  private readonly kMin: number;
  private readonly kMax: number;
  private voicedFrames = 0;
  /** Seconds between frames, used to report how much music has been heard. */
  private readonly hopSeconds: number;

  constructor(sampleRate: number, fftSize: number, hopSeconds: number) {
    this.hopSeconds = hopSeconds;
    this.binHz = sampleRate / fftSize;
    this.kMin = Math.max(2, Math.floor(F_MIN / this.binHz));
    this.kMax = Math.min(fftSize / 2 - 2, Math.ceil(F_MAX / this.binHz));
  }

  /** Seconds of non-silent audio analysed so far. */
  get seconds(): number {
    return this.voicedFrames * this.hopSeconds;
  }

  reset(): void {
    this.hist.fill(0);
    this.voicedFrames = 0;
  }

  /**
   * Add one frame. `db` is AnalyserNode.getFloatFrequencyData() output (dBFS per bin).
   * Returns false if the frame was silent and ignored.
   */
  addFrame(db: Float32Array): boolean {
    const { kMin, kMax, binHz } = this;
    let maxDb = -Infinity;
    for (let k = kMin; k <= kMax; k++) if (db[k]! > maxDb) maxDb = db[k]!;
    if (!(maxDb > SILENCE_DB)) return false;

    const floor = maxDb - PEAK_FLOOR_DB;
    const frame = new Float64Array(BINS);
    let total = 0;
    for (let k = kMin; k <= kMax; k++) {
      const c = db[k]!;
      if (c < floor) continue;
      const l = db[k - 1]!;
      const r = db[k + 1]!;
      if (!(c > l && c >= r)) continue; // local maxima only
      // Parabolic interpolation on the dB curve for a sub-bin frequency estimate.
      const denom = l - 2 * c + r;
      const delta = denom !== 0 ? (0.5 * (l - r)) / denom : 0;
      const freq = (k + delta) * binHz;
      const midi = 69 + 12 * Math.log2(freq / 440);
      const pcFine = ((Math.round(midi * FINE) % BINS) + BINS) % BINS;
      // Linear magnitude relative to the floor; compresses dynamics a bit vs. power.
      const w = Math.pow(10, (c - floor) / 20) - 1;
      frame[pcFine]! += w;
      total += w;
    }
    if (total <= 0) return false;
    // Normalise each frame so loud passages don't dominate the whole song.
    for (let i = 0; i < BINS; i++) this.hist[i]! += frame[i]! / total;
    this.voicedFrames++;
    return true;
  }

  /** Tuning offset in fine bins (−FINE/2 … +FINE/2), from the circular mean of peak positions. */
  private tuningOffset(): number {
    let re = 0;
    let im = 0;
    for (let i = 0; i < BINS; i++) {
      const a = (2 * Math.PI * (i % FINE)) / FINE;
      re += this.hist[i]! * Math.cos(a);
      im += this.hist[i]! * Math.sin(a);
    }
    if (re === 0 && im === 0) return 0;
    return Math.round((Math.atan2(im, re) / (2 * Math.PI)) * FINE);
  }

  /** 12-bin chroma (index 0 = C), tuning-corrected. */
  chroma(): { chroma: number[]; tuningCents: number } {
    const offset = this.tuningOffset();
    const chroma = new Array<number>(12).fill(0);
    for (let pc = 0; pc < 12; pc++) {
      for (let j = -FINE / 2; j < FINE / 2; j++) {
        // Triangular window centred on the (retuned) semitone.
        const w = 1 - Math.abs(j) / (FINE / 2 + 1);
        chroma[pc]! += w * this.hist[(((pc * FINE + offset + j) % BINS) + BINS) % BINS]!;
      }
    }
    return { chroma, tuningCents: offset * (100 / FINE) };
  }

  estimate(): KeyEstimate | null {
    if (this.voicedFrames === 0) return null;
    const { chroma, tuningCents } = this.chroma();
    return estimateKey(chroma, tuningCents);
  }
}

function pearson(x: number[], y: number[]): number {
  const n = x.length;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += x[i]!;
    my += y[i]!;
  }
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i]! - mx;
    const dy = y[i]! - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
}

export function estimateKey(chroma: number[], tuningCents = 0): KeyEstimate | null {
  if (chroma.every((v) => v === 0)) return null;
  const scores: { tonic: number; mode: Mode; r: number }[] = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    // Rotate so index 0 is this tonic.
    const rotated = chroma.map((_, i) => chroma[(tonic + i) % 12]!);
    scores.push({ tonic, mode: 'major', r: (pearson(rotated, KK_MAJOR) + pearson(rotated, TEMPERLEY_MAJOR)) / 2 });
    scores.push({ tonic, mode: 'minor', r: (pearson(rotated, KK_MINOR) + pearson(rotated, TEMPERLEY_MINOR)) / 2 });
  }
  scores.sort((a, b) => b.r - a.r);
  const [best, second] = scores as [(typeof scores)[0], (typeof scores)[0]];
  // A correlation gap of ~0.15 between the top two keys is a very clear result.
  const confidence = Math.max(0, Math.min(1, (best.r - second.r) / 0.15)) * Math.max(0, Math.min(1, best.r / 0.6));
  return {
    tonic: best.tonic,
    mode: best.mode,
    confidence,
    runnerUp: { tonic: second.tonic, mode: second.mode },
    margin: best.r - second.r,
    tuningCents,
  };
}

// --- Naming -----------------------------------------------------------------

// Conventional key spellings (fewest accidentals; F♯ major / E♭ minor chosen for the 6-accidental keys).
const MAJOR_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const MINOR_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'];

const pc = (n: number) => ((n % 12) + 12) % 12;

/** "G major" / "E minor", optionally transposed by `shift` semitones. */
export function keyName(tonic: number, mode: Mode, shift = 0): string {
  const names = mode === 'major' ? MAJOR_NAMES : MINOR_NAMES;
  return `${names[pc(tonic + shift)]} ${mode}`;
}

/** Compact form for tight UI: "G" / "Em". */
export function keyShortName(tonic: number, mode: Mode, shift = 0): string {
  const names = mode === 'major' ? MAJOR_NAMES : MINOR_NAMES;
  return `${names[pc(tonic + shift)]}${mode === 'minor' ? 'm' : ''}`;
}

/** True if the two keys are relative major/minor (share the same notes, e.g. C major / A minor). */
export function isRelative(a: { tonic: number; mode: Mode }, b: { tonic: number; mode: Mode }): boolean {
  if (a.mode === b.mode) return false;
  const major = a.mode === 'major' ? a : b;
  const minor = a.mode === 'major' ? b : a;
  return pc(major.tonic - 3) === minor.tonic;
}
