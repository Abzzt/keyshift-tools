import type { Mode } from './key-detect';

export type EngineStatus =
  /** Nothing hooked yet; YouTube's own audio plays untouched. */
  | 'idle'
  /** Hooked, but at 0 semitones the audio bypasses the shifter. */
  | 'bypass'
  /** Audio is flowing through the pitch shifter. */
  | 'active'
  /** Chrome's autoplay policy needs a click on the page before we can take over the audio. */
  | 'needs-click'
  | 'no-video'
  | 'error';

export interface Settings {
  /** Remember the transposition for each video and restore it on return. */
  rememberPerVideo: boolean;
  /** Formant compensation: keeps voices sounding less "chipmunk"/"giant". */
  preserveFormants: boolean;
  /** Listen to the song and detect its key. */
  detectKey: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  rememberPerVideo: true,
  preserveFormants: false,
  detectKey: true,
};

export interface DetectedKey {
  /** Original key of the recording (before any transposition). 0 = C … 11 = B. */
  tonic: number;
  mode: Mode;
  confidence: 'low' | 'medium' | 'high';
  /** A close second guess (usually the relative major/minor), if the result is ambiguous. */
  alt: { tonic: number; mode: Mode } | null;
  tuningCents: number;
}

export interface KeyState {
  /**
   * off: disabled in settings · waiting: needs a click / playback to start ·
   * listening: gathering audio · detected: `key` is set (and keeps refining)
   */
  status: 'off' | 'waiting' | 'listening' | 'detected';
  /** While waiting: does the user need to click the page, or just play the video? */
  waitingFor?: 'click' | 'playback';
  /** Seconds of music heard so far for this video. */
  seconds: number;
  /** Seconds of music needed before the first result. */
  needed: number;
  key: DetectedKey | null;
}

export interface TransposeState {
  semitones: number;
  status: EngineStatus;
  message?: string;
  videoId: string | null;
  title: string | null;
  latencyMs: number | null;
  settings: Settings;
  key: KeyState;
}

export type Request =
  | { type: 'ytt:get' }
  | { type: 'ytt:set'; semitones: number }
  | { type: 'ytt:nudge'; delta: number }
  | { type: 'ytt:settings'; patch: Partial<Settings> };

/** Sent by the content script whenever its state changes (the popup listens). */
export interface StateBroadcast {
  type: 'ytt:state';
  state: TransposeState;
}
