# KeyShift browser extension

Transpose YouTube audio up or down by semitones in real time (the video keeps its speed) and see the song's key.

- **− Key +** control in the YouTube player bar, plus a toolbar popup with slider, interval name and capo hint
- Shortcuts on YouTube: **Alt/⌥ + Shift + ↑ / ↓**, **Alt/⌥ + Shift + 0** to reset
- Remembers the shift per video (optional)
- **Key detection:** shows the original key and the key you're hearing after ~10 s of music, with confidence
- Optional formant correction for more natural-sounding vocals

Built with [WXT](https://wxt.dev) (Manifest V3, TypeScript) and [signalsmith-stretch](https://www.npmjs.com/package/signalsmith-stretch).

## Build

```bash
npm install
npm run build      # → .output/chrome-mv3
npm run zip        # → .output/*.zip for sharing / the Chrome Web Store
npm run dev        # rebuild on save
npm test           # key-detection tests (Node's built-in runner)
```

Load in Chrome: `chrome://extensions` → **Developer mode** → **Load unpacked** → select `.output/chrome-mv3`.
After changes: rebuild, click ↻ on the extension card, reload the YouTube tab.

## How it works

```
<video> ─► MediaElementAudioSourceNode ─┬─► Signalsmith Stretch (AudioWorklet/WASM) ─► speakers
                                         └─► AnalyserNode ─► key detection (original pitch)
```

| File | Role |
|---|---|
| `entrypoints/content.ts` | Runs on YouTube: tracks the video, keyboard shortcuts, messaging |
| `lib/transposer.ts` | Web Audio graph and pitch shifter |
| `lib/key-detect.ts`, `lib/key-tracker.ts` | Key detection |
| `lib/player-controls.ts` | In-player − / + control |
| `entrypoints/popup/` | Toolbar popup |
| `scripts/build-worklet.mjs` | Ships the pitch-shift AudioWorklet as a file (YouTube's CSP blocks `blob:` modules) |

## Notes

- Chrome only lets pages process audio after you interact with them; if asked, click the YouTube page once.
- Adds ~100 ms of audio delay while transposing.
- Key detection is an estimate; relative major/minor (e.g. C major vs A minor) is the most common mix-up.

Not affiliated with YouTube or Google. Audio is processed live and never downloaded or stored.
