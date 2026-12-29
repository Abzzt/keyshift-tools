import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { clampSemitones } from '@/lib/music';
import { DEFAULT_SETTINGS, type Request, type Settings, type StateBroadcast, type TransposeState } from '@/lib/messages';
import { keyName, keyShortName } from '@/lib/key-detect';
import { KEY_HOP_SECONDS, KeyTracker } from '@/lib/key-tracker';
import { createPlayerControls } from '@/lib/player-controls';
import { perVideoItem, rememberForVideo, settingsItem } from '@/lib/storage';
import { Transposer } from '@/lib/transposer';

export default defineContentScript({
  matches: ['*://www.youtube.com/*', '*://m.youtube.com/*', '*://music.youtube.com/*'],
  runAt: 'document_idle',

  async main(ctx) {
    let settings: Settings = { ...DEFAULT_SETTINGS, ...(await settingsItem.getValue()) };
    let semitones = 0;
    let videoId: string | null = null;
    let video: HTMLVideoElement | null = null;

    const engine = new Transposer(
      browser.runtime.getURL('/stretch-worklet.js'),
      () => publish(),
      () => void applyToPage(),
    );
    const keys = new KeyTracker(
      () => engine.analysisNode,
      () => isMusicPlaying(video),
      () => publish(),
    );
    const controls = createPlayerControls(
      (delta) => void setSemitones(semitones + delta),
      () => void setSemitones(0),
    );

    function state(): TransposeState {
      const snap = engine.snapshot();
      return {
        semitones,
        status: snap.status,
        message: snap.message,
        latencyMs: snap.latencyMs,
        videoId,
        title: videoId ? document.title.replace(/ - YouTube( Music)?$/, '') : null,
        settings,
        key: keys.state(settings.detectKey),
      };
    }

    function publish() {
      const s = state();
      const k = s.key.key;
      controls.update(s.semitones, s.status, k ? {
        short: keyShortName(k.tonic, k.mode, s.semitones),
        current: keyName(k.tonic, k.mode, s.semitones),
        original: keyName(k.tonic, k.mode),
      } : null);
      // Handy for debugging from DevTools: document.documentElement.dataset.ytTranspose
      document.documentElement.dataset.ytTranspose = `${s.status} ${s.semitones}`;
      document.documentElement.dataset.ytTransposeKey =
        `${s.key.status} ${s.key.seconds}s${k ? ` ${keyName(k.tonic, k.mode)} (${k.confidence}${k.alt ? `, or ${keyName(k.alt.tonic, k.alt.mode)}` : ''})` : ''}`;
      const msg: StateBroadcast = { type: 'ytt:state', state: s };
      browser.runtime.sendMessage(msg).catch(() => {}); // fails harmlessly when the popup is closed
    }

    function applyToPage() {
      // Route audio through our graph for key detection only on actual video pages
      // (not e.g. hover previews on the home page).
      return engine.apply(video, semitones, settings.preserveFormants, settings.detectKey && videoId !== null);
    }

    async function setSemitones(n: number) {
      const next = clampSemitones(n);
      if (next === semitones) return;
      semitones = next;
      publish();
      if (settings.rememberPerVideo && videoId) await rememberForVideo(videoId, semitones);
      await applyToPage();
    }

    async function onVideoChanged(newId: string | null) {
      videoId = newId;
      keys.reset();
      if (settings.rememberPerVideo) {
        semitones = newId ? clampSemitones((await perVideoItem.getValue())[newId] ?? 0) : 0;
      }
      await applyToPage();
    }

    // --- Track navigation & the active <video> element (YouTube is a single-page app) ---
    const tick = () => {
      const id = currentVideoId();
      const el = findVideo();
      if (id !== videoId) {
        video = el;
        void onVideoChanged(id);
      } else if (el !== video) {
        video = el;
        if (semitones !== 0 || engine.status !== 'idle' || settings.detectKey) void applyToPage();
      }
      controls.ensureMounted();
    };
    ctx.addEventListener(document, 'yt-navigate-finish', tick);
    ctx.setInterval(tick, 1000);
    tick();

    // --- Key detection: sample the original-pitch audio a few times per second ---
    ctx.setInterval(() => keys.tick(settings.detectKey, engine.awaitingGesture), KEY_HOP_SECONDS * 1000);

    // --- Keyboard shortcuts: Alt/Option+Shift+↑ / ↓ / 0 ---
    ctx.addEventListener(
      window,
      'keydown',
      (e: KeyboardEvent) => {
        if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || isEditable(e.target)) return;
        let handled = true;
        if (e.code === 'ArrowUp') void setSemitones(semitones + 1);
        else if (e.code === 'ArrowDown') void setSemitones(semitones - 1);
        else if (e.code === 'Digit0' || e.code === 'Numpad0') void setSemitones(0);
        else handled = false;
        if (handled) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      { capture: true },
    );

    // --- Messages from the popup ---
    browser.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
      const msg = raw as Request;
      if (!msg || typeof msg !== 'object' || !('type' in msg)) return;
      const run = async (): Promise<TransposeState | undefined> => {
        switch (msg.type) {
          case 'ytt:get':
            return state();
          case 'ytt:set':
            await setSemitones(msg.semitones);
            return state();
          case 'ytt:nudge':
            await setSemitones(semitones + msg.delta);
            return state();
          case 'ytt:settings':
            settings = { ...settings, ...msg.patch };
            await settingsItem.setValue(settings);
            if (msg.patch.rememberPerVideo && videoId) await rememberForVideo(videoId, semitones);
            await applyToPage();
            return state();
          default:
            return undefined;
        }
      };
      void run().then(sendResponse);
      return true; // keep the channel open for the async response
    });

    // Keep settings in sync if they're changed from another tab.
    settingsItem.watch((v) => {
      const wasDetecting = settings.detectKey;
      settings = { ...DEFAULT_SETTINGS, ...v };
      if (wasDetecting !== settings.detectKey) keys.reset();
      void applyToPage();
    });

    ctx.onInvalidated(() => controls.destroy());
  },
});

function currentVideoId(): string | null {
  const url = new URL(location.href);
  const v = url.searchParams.get('v');
  if (v) return v;
  const m = url.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{6,})/);
  return m?.[1] ?? null;
}

/** The video that's playing, else the main player's video, else any loaded video. */
function findVideo(): HTMLVideoElement | null {
  const all = Array.from(document.querySelectorAll<HTMLVideoElement>('video'));
  return (
    all.find((v) => !v.paused && !v.ended && v.readyState > 2) ??
    document.querySelector<HTMLVideoElement>('#movie_player video.html5-main-video') ??
    all.find((v) => v.readyState > 0) ??
    all[0] ??
    null
  );
}

/** True when real content (not an ad, not paused) is playing. */
function isMusicPlaying(video: HTMLVideoElement | null): boolean {
  if (!video || video.paused || video.ended || video.readyState < 3) return false;
  return !document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting');
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}
