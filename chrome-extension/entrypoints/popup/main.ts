import { browser } from 'wxt/browser';
import { capoHint, exampleShift, formatSemitones, intervalName, MAX_SEMITONES, MIN_SEMITONES } from '@/lib/music';
import { keyName } from '@/lib/key-detect';
import type { EngineStatus, KeyState, Request, StateBroadcast, TransposeState } from '@/lib/messages';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const els = {
  status: $('status'),
  unsupported: $('unsupported'),
  controls: $('controls'),
  title: $('title'),
  value: $<HTMLOutputElement>('value'),
  down: $<HTMLButtonElement>('down'),
  up: $<HTMLButtonElement>('up'),
  slider: $<HTMLInputElement>('slider'),
  interval: $('interval'),
  capo: $('capo'),
  reset: $<HTMLButtonElement>('reset'),
  message: $('message'),
  remember: $<HTMLInputElement>('remember'),
  formants: $<HTMLInputElement>('formants'),
  detect: $<HTMLInputElement>('detect'),
  keymain: $('keymain'),
  keysub: $('keysub'),
  keyconf: $('keyconf'),
  keyprogress: $('keyprogress'),
  keybar: $('keybar'),
  shortcut: $('shortcut'),
  latency: $('latency'),
};

const STATUS_LABEL: Record<EngineStatus, [string, string]> = {
  idle: ['Original audio', ''],
  bypass: ['Original audio', ''],
  active: ['Transposing', 'active'],
  'needs-click': ['Waiting for click', 'warn'],
  'no-video': ['No video', 'warn'],
  error: ['Error', 'error'],
};

let tabId: number | undefined;

async function send(req: Request): Promise<TransposeState | null> {
  if (tabId === undefined) return null;
  try {
    return ((await browser.tabs.sendMessage(tabId, req)) as TransposeState | undefined) ?? null;
  } catch {
    return null; // no content script in this tab (not YouTube, or tab opened before install)
  }
}

function render(s: TransposeState | null) {
  els.unsupported.hidden = !!s;
  els.controls.hidden = !s;
  if (!s) {
    els.status.textContent = 'Inactive';
    els.status.className = 'pill';
    return;
  }

  const [label, cls] = STATUS_LABEL[s.status];
  els.status.textContent = label;
  els.status.className = `pill ${cls}`;

  els.title.textContent = s.title ?? 'No video selected';
  els.title.title = s.title ?? '';
  els.value.textContent = formatSemitones(s.semitones);
  els.value.classList.toggle('shifted', s.semitones !== 0);
  els.slider.value = String(s.semitones);
  els.down.disabled = s.semitones <= MIN_SEMITONES;
  els.up.disabled = s.semitones >= MAX_SEMITONES;
  els.reset.disabled = s.semitones === 0;
  els.interval.textContent = s.semitones === 0 ? 'Original key' : `${intervalName(s.semitones)} · e.g. ${exampleShift(s.semitones)}`;
  els.capo.textContent = capoHint(s.semitones) ?? '';

  const showMsg = s.message && (s.status === 'needs-click' || s.status === 'error' || s.status === 'no-video');
  els.message.hidden = !showMsg;
  els.message.textContent = showMsg ? s.message! : '';
  els.message.classList.toggle('error', s.status === 'error');

  els.remember.checked = s.settings.rememberPerVideo;
  els.formants.checked = s.settings.preserveFormants;
  els.detect.checked = s.settings.detectKey;
  renderKey(s.key, s.semitones);
  els.latency.textContent = s.status === 'active' && s.latencyMs != null ? `Latency ≈ ${s.latencyMs} ms` : '';
}

function renderKey(k: KeyState, semitones: number) {
  const pending = k.status !== 'detected';
  els.keymain.classList.toggle('pending', pending);
  els.keyprogress.hidden = k.status !== 'listening';
  els.keyconf.hidden = !k.key;

  switch (k.status) {
    case 'off':
      els.keymain.textContent = 'Key detection is off';
      els.keysub.textContent = 'Turn it on below.';
      return;
    case 'waiting':
      els.keymain.textContent = k.waitingFor === 'click' ? 'Click the YouTube page to start' : 'Waiting for the song to play…';
      els.keysub.textContent = k.waitingFor === 'click' ? 'Chrome needs one click on the page before audio can be analysed.' : `Needs about ${k.needed} s of music.`;
      return;
    case 'listening': {
      els.keymain.textContent = 'Listening…';
      const left = Math.max(0, k.needed - k.seconds);
      els.keysub.textContent = left > 0 ? `About ${left} s more` : 'Working it out…';
      els.keybar.style.width = `${Math.min(100, (k.seconds / k.needed) * 100)}%`;
      return;
    }
    case 'detected': {
      const key = k.key!;
      const original = keyName(key.tonic, key.mode);
      els.keymain.textContent = keyName(key.tonic, key.mode, semitones);
      const parts = [semitones === 0 ? 'Original key' : `Original: ${original}`];
      if (key.alt) parts.push(`could also be ${keyName(key.alt.tonic, key.alt.mode, semitones)}`);
      if (Math.abs(key.tuningCents) >= 20) {
        parts.push(`tuned ${Math.abs(key.tuningCents)}¢ ${key.tuningCents > 0 ? 'sharp' : 'flat'}`);
      }
      els.keysub.textContent = parts.join(' · ');
      els.keyconf.textContent = `${key.confidence} confidence`;
      els.keyconf.className = `conf ${key.confidence}`;
      return;
    }
  }
}

async function init() {
  const isMac = /Mac/.test(navigator.platform);
  els.shortcut.textContent = isMac ? 'Shortcut on page: ⌥⇧↑ / ⌥⇧↓' : 'Shortcut on page: Alt+Shift+↑ / ↓';

  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  render(await send({ type: 'ytt:get' }));

  els.down.addEventListener('click', async () => render(await send({ type: 'ytt:nudge', delta: -1 })));
  els.up.addEventListener('click', async () => render(await send({ type: 'ytt:nudge', delta: 1 })));
  els.reset.addEventListener('click', async () => render(await send({ type: 'ytt:set', semitones: 0 })));
  els.slider.addEventListener('input', async () => {
    render(await send({ type: 'ytt:set', semitones: Number(els.slider.value) }));
  });
  els.remember.addEventListener('change', async () => {
    render(await send({ type: 'ytt:settings', patch: { rememberPerVideo: els.remember.checked } }));
  });
  els.formants.addEventListener('change', async () => {
    render(await send({ type: 'ytt:settings', patch: { preserveFormants: els.formants.checked } }));
  });
  els.detect.addEventListener('change', async () => {
    render(await send({ type: 'ytt:settings', patch: { detectKey: els.detect.checked } }));
  });

  // Live updates from the page (keyboard shortcuts, player buttons, status changes).
  browser.runtime.onMessage.addListener((raw: unknown, sender) => {
    const msg = raw as StateBroadcast;
    if (msg?.type === 'ytt:state' && sender.tab?.id === tabId) render(msg.state);
  });
}

void init();
