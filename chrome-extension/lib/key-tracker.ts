import { ChromaAccumulator } from './key-detect';
import type { DetectedKey, KeyState } from './messages';

/** How often we sample the analyser. */
export const KEY_HOP_SECONDS = 0.25;
/** Seconds of music before the first result is shown. */
export const KEY_SECONDS_NEEDED = 10;
/** Below this correlation margin the runner-up key is shown as an alternative. */
const AMBIGUOUS_MARGIN = 0.06;
/** A different key must win this many consecutive estimates (~1/s) before the display switches. */
const SWITCH_AFTER = 3;

/**
 * Samples the original-pitch audio every KEY_HOP_SECONDS while the video plays,
 * accumulates a chroma profile for the current video, and re-estimates the key once a second.
 */
export class KeyTracker {
  private acc: ChromaAccumulator | null = null;
  private buf: Float32Array<ArrayBuffer> | null = null;
  private key: DetectedKey | null = null;
  private ticks = 0;
  private lastSignature = '';
  private challenger: { tonic: number; mode: string; count: number } | null = null;

  constructor(
    private readonly getAnalyser: () => AnalyserNode | null,
    /** False during ads, pauses, etc. */
    private readonly isMusicPlaying: () => boolean,
    private readonly onChange: () => void,
  ) {}

  /** Forget everything (new video). */
  reset(): void {
    this.acc?.reset();
    this.key = null;
    this.challenger = null;
    this.ticks = 0;
    this.notifyIfChanged(true);
  }

  tick(enabled: boolean, waitingForClick: boolean): void {
    if (!enabled) return;
    const analyser = this.getAnalyser();
    if (analyser && this.isMusicPlaying()) {
      const sr = analyser.context.sampleRate;
      if (!this.acc || this.buf?.length !== analyser.frequencyBinCount) {
        this.acc = new ChromaAccumulator(sr, analyser.fftSize, KEY_HOP_SECONDS);
        this.buf = new Float32Array(analyser.frequencyBinCount);
      }
      analyser.getFloatFrequencyData(this.buf!);
      this.acc.addFrame(this.buf!);

      // Re-estimate about once a second once we have enough music.
      if (++this.ticks % Math.round(1 / KEY_HOP_SECONDS) === 0 && this.acc.seconds >= KEY_SECONDS_NEEDED) {
        this.updateEstimate();
      }
    }
    this.lastWaitingForClick = waitingForClick;
    this.notifyIfChanged();
  }

  private lastWaitingForClick = false;

  private updateEstimate() {
    const est = this.acc?.estimate();
    if (!est) return;
    const seconds = this.acc!.seconds;
    let confidence: DetectedKey['confidence'] = est.confidence >= 0.6 ? 'high' : est.confidence >= 0.3 ? 'medium' : 'low';
    if (seconds < 20 && confidence === 'high') confidence = 'medium'; // early results can still change

    // Hysteresis: don't flip the displayed key on every small fluctuation.
    const cur = this.key;
    if (cur && (cur.tonic !== est.tonic || cur.mode !== est.mode)) {
      const same = this.challenger && this.challenger.tonic === est.tonic && this.challenger.mode === est.mode;
      this.challenger = { tonic: est.tonic, mode: est.mode, count: same ? this.challenger!.count + 1 : 1 };
      if (this.challenger.count < SWITCH_AFTER) {
        // Keep the current key, but it's evidently contested.
        this.key = { ...cur, confidence: 'low', alt: { tonic: est.tonic, mode: est.mode } };
        return;
      }
    }
    this.challenger = null;
    this.key = {
      tonic: est.tonic,
      mode: est.mode,
      confidence,
      alt: est.margin < AMBIGUOUS_MARGIN ? est.runnerUp : null,
      tuningCents: est.tuningCents,
    };
  }

  state(enabled: boolean): KeyState {
    const seconds = Math.floor(this.acc?.seconds ?? 0);
    if (!enabled) return { status: 'off', seconds: 0, needed: KEY_SECONDS_NEEDED, key: null };
    if (this.key) return { status: 'detected', seconds, needed: KEY_SECONDS_NEEDED, key: this.key };
    const listening = !!this.getAnalyser() && seconds > 0;
    return {
      status: listening ? 'listening' : 'waiting',
      waitingFor: listening ? undefined : this.lastWaitingForClick ? 'click' : 'playback',
      seconds,
      needed: KEY_SECONDS_NEEDED,
      key: null,
    };
  }

  /** Only push UI updates when something visible changed (whole seconds, status, key). */
  private notifyIfChanged(force = false) {
    const s = this.state(true);
    const sig = JSON.stringify([s.status, s.waitingFor, s.status === 'listening' ? s.seconds : 0, s.key]);
    if (force || sig !== this.lastSignature) {
      this.lastSignature = sig;
      this.onChange();
    }
  }
}
