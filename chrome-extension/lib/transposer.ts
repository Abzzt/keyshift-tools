import SignalsmithStretch, { type StretchNode } from 'signalsmith-stretch';
import type { EngineStatus } from './messages';

/** FFT size for the key-detection analyser: ~1.5 Hz bins at 48 kHz, enough to separate low notes. */
export const ANALYSIS_FFT_SIZE = 32768;

export interface EngineSnapshot {
  status: EngineStatus;
  message?: string;
  latencyMs: number | null;
}

/**
 * Routes a <video> element's audio through a real-time pitch shifter:
 *
 *   <video> ─► MediaElementAudioSourceNode ─┬─► Signalsmith Stretch (AudioWorklet/WASM) ─► speakers
 *                                            └─► AnalyserNode (key detection, original pitch)
 *
 * Only pitch changes; the video keeps playing at its normal speed, so picture and
 * sound stay in sync (apart from the shifter's own small latency).
 *
 * Notes on Web Audio rules that shape this class:
 * - An element can be captured by createMediaElementSource() only once, ever. After
 *   that its sound plays *only* through our graph, so we never disconnect it from the
 *   output entirely; at 0 semitones it is routed straight to the speakers (bypass).
 * - If the AudioContext is suspended (autoplay policy) when we capture the element,
 *   the video would go silent. So we only capture once the context is running.
 */
export class Transposer {
  private ctx: AudioContext | null = null;
  private stretch: StretchNode | null = null;
  private stretchPromise: Promise<StretchNode> | null = null;
  private sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();
  private current: { el: HTMLMediaElement; source: MediaElementAudioSourceNode } | null = null;
  private analyser: AnalyserNode | null = null;
  private latencyMs: number | null = null;
  private queue: Promise<void> = Promise.resolve();
  private gestureListenerAdded = false;

  status: EngineStatus = 'idle';
  message: string | undefined;
  /** True while we're waiting for a click on the page before the AudioContext may start. */
  awaitingGesture = false;

  constructor(
    private readonly workletUrl: string,
    /** Called after every change of status. */
    private readonly onChange: () => void,
    /** Called when a page click/keypress may now let a suspended AudioContext start. */
    private readonly onGesture: () => void,
  ) {}

  snapshot(): EngineSnapshot {
    return { status: this.status, message: this.message, latencyMs: this.latencyMs };
  }

  /**
   * The analyser tapping the *original* (un-shifted) audio of the current video, once
   * audio is flowing through our graph. Null until then.
   */
  get analysisNode(): AnalyserNode | null {
    return this.ctx?.state === 'running' && this.current ? this.analyser : null;
  }

  /**
   * Apply the requested shift. Calls are serialized so rapid clicks can't race.
   * `analyse`: also route the audio through our graph at 0 semitones so the key can be detected.
   */
  apply(video: HTMLVideoElement | null, semitones: number, preserveFormants: boolean, analyse: boolean): Promise<void> {
    this.queue = this.queue
      .then(() => this.applyNow(video, semitones, preserveFormants, analyse))
      .catch((err: unknown) => {
        console.error('[YT Transpose]', err);
        this.setStatus('error', err instanceof Error ? err.message : String(err));
      });
    return this.queue;
  }

  private async applyNow(video: HTMLVideoElement | null, semitones: number, preserveFormants: boolean, analyse: boolean) {
    if (!video) {
      this.setStatus('no-video', 'No video found on this page.');
      return;
    }

    const alreadyCaptured = this.sources.get(video);

    // Not hooked yet and nothing requested: leave YouTube's audio completely alone.
    if (semitones === 0 && !alreadyCaptured && !analyse) {
      this.setStatus('idle');
      return;
    }

    const ctx = this.ensureContext();
    if (ctx.state !== 'running') {
      await Promise.race([ctx.resume(), sleep(400)]);
    }
    if (ctx.state !== 'running') {
      // Capturing now would mute the video, so wait for a click on the page.
      this.waitForGesture();
      this.awaitingGesture = true;
      if (semitones === 0) this.setStatus('idle'); // only key detection is waiting; not worth a warning
      else this.setStatus('needs-click', 'Click anywhere on the YouTube page once, then the shift will apply.');
      return;
    }
    this.awaitingGesture = false;

    const source = alreadyCaptured ?? this.capture(ctx, video);
    if (!source) return; // capture() already set an error status

    // A different video element than before (e.g. Shorts ↔ regular player): unhook the old one.
    if (this.current && this.current.el !== video) {
      this.current.source.disconnect();
      this.current.source.connect(ctx.destination);
    }
    this.current = { el: video, source };

    source.disconnect();
    this.analyser ??= new AnalyserNode(ctx, { fftSize: ANALYSIS_FFT_SIZE, smoothingTimeConstant: 0 });
    source.connect(this.analyser); // analysers process even when not connected onward
    if (semitones === 0) {
      source.connect(ctx.destination);
      this.setStatus('bypass');
      return;
    }

    const stretch = await this.ensureStretch(ctx);
    await stretch.schedule({ semitones, formantCompensation: preserveFormants });
    source.connect(stretch);
    this.setStatus('active');
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      this.ctx.addEventListener('statechange', () => {
        // e.g. the OS audio device changed; try to keep going.
        if (this.ctx?.state === 'suspended' && this.current) void this.ctx.resume();
      });
    }
    return this.ctx;
  }

  private capture(ctx: AudioContext, video: HTMLVideoElement): MediaElementAudioSourceNode | null {
    try {
      const source = ctx.createMediaElementSource(video);
      this.sources.set(video, source);
      return source;
    } catch (err) {
      console.error('[YT Transpose] createMediaElementSource failed', err);
      this.setStatus(
        'error',
        'Could not access this video\'s audio. Another extension may already be processing it. Try disabling other audio extensions and reloading.',
      );
      return null;
    }
  }

  private ensureStretch(ctx: AudioContext): Promise<StretchNode> {
    if (this.stretch) return Promise.resolve(this.stretch);
    if (!this.stretchPromise) {
      SignalsmithStretch.moduleUrl = this.workletUrl;
      this.stretchPromise = (async () => {
        const node = await SignalsmithStretch(ctx, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        node.connect(ctx.destination);
        await node.start();
        try {
          this.latencyMs = Math.round((await node.latency()) * 1000);
        } catch {
          this.latencyMs = null;
        }
        this.stretch = node;
        return node;
      })();
      this.stretchPromise.catch(() => {
        this.stretchPromise = null; // allow a retry
      });
    }
    return this.stretchPromise;
  }

  private waitForGesture() {
    if (this.gestureListenerAdded) return;
    this.gestureListenerAdded = true;
    const handler = () => {
      window.removeEventListener('pointerdown', handler, true);
      window.removeEventListener('keydown', handler, true);
      this.gestureListenerAdded = false;
      // resume() must be called synchronously inside the user gesture.
      void this.ctx?.resume().then(() => this.onGesture());
    };
    window.addEventListener('pointerdown', handler, true);
    window.addEventListener('keydown', handler, true);
  }

  private setStatus(status: EngineStatus, message?: string) {
    this.status = status;
    this.message = message;
    this.onChange();
  }
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
