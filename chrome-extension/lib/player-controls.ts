import { formatSemitones, intervalName, MAX_SEMITONES, MIN_SEMITONES } from './music';
import type { EngineStatus } from './messages';

const HOST_ID = 'yt-transpose-controls';
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const SHORTCUT = IS_MAC ? '⌥⇧↑ / ⌥⇧↓, ⌥⇧0 to reset' : 'Alt+Shift+↑ / ↓, Alt+Shift+0 to reset';

const CSS = `
:host { all: initial; display: inline-flex; align-items: center; height: 100%; vertical-align: top; }
.wrap {
  display: inline-flex; align-items: center; gap: 2px; height: 32px; margin: auto 6px;
  padding: 0 4px; border-radius: 16px; font: 500 13px/1 Roboto, Arial, sans-serif; color: #fff;
  background: rgba(255,255,255,0.08); user-select: none;
}
.wrap.shifted { background: rgba(62,166,255,0.28); }
.wrap.warn { background: rgba(255,179,0,0.32); }
button {
  all: unset; box-sizing: border-box; width: 26px; height: 26px; border-radius: 13px;
  display: grid; place-items: center; cursor: pointer; font-size: 18px; color: #fff;
}
button:hover { background: rgba(255,255,255,0.16); }
button:focus-visible { outline: 2px solid #3ea6ff; outline-offset: 1px; }
button:disabled { opacity: 0.35; cursor: default; background: none; }
.value {
  min-width: 46px; height: 26px; padding: 0 4px; border-radius: 13px; font-size: 13px;
  font-variant-numeric: tabular-nums; cursor: pointer;
}
.floating { position: absolute; top: 12px; left: 12px; z-index: 70; background: rgba(0,0,0,0.6); transition: opacity .2s; }
`;

export interface KeyLabels {
  /** Key you're hearing now, compact ("A", "F♯m"). */
  short: string;
  /** Key you're hearing now ("A major"). */
  current: string;
  /** Original key of the recording ("G major"). */
  original: string;
}

export interface PlayerControls {
  update(semitones: number, status: EngineStatus, key: KeyLabels | null): void;
  /** Re-insert after YouTube re-renders its player. Cheap to call often. */
  ensureMounted(): void;
  destroy(): void;
}

/** A compact "− +2 +" control inside YouTube's player control bar. */
export function createPlayerControls(onNudge: (delta: number) => void, onReset: () => void): PlayerControls {
  const host = document.createElement('div');
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>${CSS}</style>
    <div class="wrap" part="wrap">
      <button class="down" aria-label="Transpose down one semitone">−</button>
      <button class="value" aria-label="Reset transposition"></button>
      <button class="up" aria-label="Transpose up one semitone">+</button>
    </div>`;
  const wrap = shadow.querySelector<HTMLDivElement>('.wrap')!;
  const down = shadow.querySelector<HTMLButtonElement>('.down')!;
  const up = shadow.querySelector<HTMLButtonElement>('.up')!;
  const value = shadow.querySelector<HTMLButtonElement>('.value')!;

  // Keep clicks from reaching the player (which would toggle play/pause).
  for (const type of ['click', 'dblclick', 'mousedown', 'pointerdown'] as const) {
    wrap.addEventListener(type, (e) => e.stopPropagation());
  }
  down.addEventListener('click', () => onNudge(-1));
  up.addEventListener('click', () => onNudge(1));
  value.addEventListener('click', onReset);

  let floating = false;

  function ensureMounted() {
    const bar = document.querySelector<HTMLElement>('#movie_player .ytp-right-controls');
    if (bar) {
      if (host.parentElement !== bar || floating) {
        floating = false;
        wrap.classList.remove('floating');
        bar.prepend(host);
      }
      return;
    }
    // Fallback (e.g. Shorts, or a changed player layout): float over the player.
    const player = document.querySelector<HTMLElement>('#shorts-player, #movie_player');
    if (player && host.parentElement !== player) {
      floating = true;
      wrap.classList.add('floating');
      player.append(host);
    }
  }

  function update(semitones: number, status: EngineStatus, key: KeyLabels | null) {
    if (key) value.textContent = semitones === 0 ? key.short : `${formatSemitones(semitones)} · ${key.short}`;
    else value.textContent = semitones === 0 ? 'Key' : formatSemitones(semitones);
    down.disabled = semitones <= MIN_SEMITONES;
    up.disabled = semitones >= MAX_SEMITONES;
    wrap.classList.toggle('shifted', semitones !== 0 && status === 'active');
    wrap.classList.toggle('warn', status === 'needs-click' || status === 'error');
    const statusLine =
      status === 'needs-click' ? '\nClick the page once to enable audio processing.' :
      status === 'error' ? '\nAudio processing failed. Open the extension popup for details.' : '';
    const keyLine = key
      ? semitones === 0 ? `Key: ${key.original}\n` : `Now: ${key.current} (original: ${key.original})\n`
      : '';
    wrap.title = `${keyLine}Transpose: ${intervalName(semitones)}${semitones ? ' (click value to reset)' : ''}\n${SHORTCUT}${statusLine}`;
  }

  update(0, 'idle', null);
  ensureMounted();

  return {
    update,
    ensureMounted,
    destroy: () => host.remove(),
  };
}
