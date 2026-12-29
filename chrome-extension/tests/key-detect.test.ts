// Run: npm test   (uses Node's built-in test runner and TypeScript type stripping)
//
// Synthesises chord progressions in known keys (harmonic-rich tones, some detuned),
// runs them through the same dB-spectrum pipeline an AnalyserNode produces, and checks
// that the detected key matches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChromaAccumulator, isRelative, keyName } from '../lib/key-detect.ts';

const SR = 48000;
const FFT = 32768;
const HOP = 0.25;

function fftMag(re: Float64Array): Float64Array {
  const n = re.length;
  const im = new Float64Array(n);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j]!, re[i]!];
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k);
        const wi = Math.sin(ang * k);
        const ar = re[i + k + len / 2]!;
        const ai = im[i + k + len / 2]!;
        const tr = ar * wr - ai * wi;
        const ti = ar * wi + ai * wr;
        re[i + k + len / 2] = re[i + k]! - tr;
        im[i + k + len / 2] = im[i + k]! - ti;
        re[i + k]! += tr;
        im[i + k]! += ti;
      }
    }
  }
  const mag = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) mag[k] = Math.hypot(re[k]!, im[k]!) / n;
  return mag;
}

/** dB spectrum like AnalyserNode.getFloatFrequencyData (Blackman window). */
function spectrumDb(samples: Float64Array, start: number): Float32Array {
  const buf = new Float64Array(FFT);
  for (let i = 0; i < FFT; i++) {
    const a = (2 * Math.PI * i) / (FFT - 1);
    const w = 0.42 - 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a);
    buf[i] = (samples[start + i] ?? 0) * w;
  }
  const mag = fftMag(buf);
  const db = new Float32Array(FFT / 2);
  for (let k = 0; k < FFT / 2; k++) db[k] = 20 * Math.log10(mag[k]! + 1e-12);
  return db;
}

const midiHz = (m: number, cents: number) => 440 * Math.pow(2, (m - 69 + cents / 100) / 12);

/** Render chords (arrays of MIDI notes), each `secs` long, with harmonics + light noise. */
function render(chords: number[][], secs: number, cents: number): Float64Array {
  const n = Math.round(chords.length * secs * SR);
  const out = new Float64Array(n);
  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  chords.forEach((chord, ci) => {
    const s0 = Math.round(ci * secs * SR);
    const s1 = Math.round((ci + 1) * secs * SR);
    for (const note of chord) {
      const f = midiHz(note, cents);
      for (let h = 1; h <= 6; h++) {
        const amp = 0.15 / h;
        const w = (2 * Math.PI * f * h) / SR;
        for (let i = s0; i < s1; i++) out[i]! += amp * Math.sin(w * i);
      }
    }
  });
  for (let i = 0; i < n; i++) out[i]! += 0.002 * rand();
  return out;
}

function detect(samples: Float64Array) {
  const acc = new ChromaAccumulator(SR, FFT, HOP);
  for (let s = 0; s + FFT <= samples.length; s += Math.round(HOP * SR)) acc.addFrame(spectrumDb(samples, s));
  return { est: acc.estimate()!, seconds: acc.seconds };
}

// Triads as MIDI notes with a bass note an octave below the root.
const triad = (root: number, minor = false) => [root - 12, root, root + (minor ? 3 : 4), root + 7];

const cases: { name: string; chords: number[][]; expect: string; orRelative?: string; cents?: number }[] = [
  // I–V–vi–IV in G major (G D Em C)
  { name: 'G major pop progression', chords: [triad(55), triad(62), triad(64, true), triad(60)], expect: 'G major' },
  // Same progression in E♭, detuned +30 cents (tests tuning correction)
  { name: 'E♭ major, +30 cents tuning', chords: [triad(51), triad(58), triad(60, true), triad(56)], expect: 'E♭ major', cents: 30 },
  // i–VI–VII–i in C♯ minor (C♯m A B C♯m)
  { name: 'C♯ minor progression', chords: [triad(61, true), triad(57), triad(59), triad(61, true)], expect: 'C♯ minor' },
  // C♯m A E B is genuinely ambiguous with E major (same chords as E's vi–IV–I–V); either is acceptable
  { name: 'C♯m–A–E–B (relative-key ambiguity)', chords: [triad(61, true), triad(57), triad(64), triad(59)], expect: 'C♯ minor', orRelative: 'E major' },
  // i–iv–V–i in A minor with harmonic-minor V (Am Dm E Am)
  { name: 'A minor with major V', chords: [triad(57, true), triad(62, true), triad(64), triad(57, true)], expect: 'A minor', cents: -20 },
  // I–IV–V–I in B♭ major
  { name: 'B♭ major I–IV–V', chords: [triad(58), triad(63), triad(65), triad(58)], expect: 'B♭ major' },
];

for (const c of cases) {
  test(c.name, () => {
    const loop = [...c.chords, ...c.chords, ...c.chords]; // ~3 passes = 24 s at 2 s/chord
    const { est, seconds } = detect(render(loop, 2, c.cents ?? 0));
    const got = keyName(est.tonic, est.mode);
    console.log(
      `  ${c.name}: ${got} (confidence ${est.confidence.toFixed(2)}, runner-up ${keyName(est.runnerUp.tonic, est.runnerUp.mode)}, margin ${est.margin.toFixed(3)}, tuning ${est.tuningCents}¢, ${seconds.toFixed(1)} s)`,
    );
    const runner = keyName(est.runnerUp.tonic, est.runnerUp.mode);
    void runner;
    if (c.orRelative) assert.ok([c.expect, c.orRelative].includes(got), `${got}`);
    else assert.equal(got, c.expect);
    if (c.cents) assert.ok(Math.abs(est.tuningCents - c.cents) <= 10, `tuning ${est.tuningCents} vs ${c.cents}`);
  });
}

test('silence is ignored', () => {
  const acc = new ChromaAccumulator(SR, FFT, HOP);
  assert.equal(acc.addFrame(new Float32Array(FFT / 2).fill(-140)), false);
  assert.equal(acc.estimate(), null);
});

test('relative keys', () => {
  assert.ok(isRelative({ tonic: 0, mode: 'major' }, { tonic: 9, mode: 'minor' }));
  assert.ok(!isRelative({ tonic: 0, mode: 'major' }, { tonic: 4, mode: 'minor' }));
  assert.equal(keyName(7, 'major', 2), 'A major');
  assert.equal(keyName(1, 'minor', -1), 'C minor');
});
