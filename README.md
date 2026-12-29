# KeyShift

Change the key of the music you're listening to, live, and find out what key a song is in.

| | What it does | Runs on |
|---|---|---|
| [**Browser extension**](chrome-extension/) | Transposes YouTube videos ±12 semitones without changing speed; detects the song's key; capo hints | Chrome (Firefox/Safari possible) |
| [**Mac menu-bar app**](mac-app/) | Transposes any app's audio — Spotify, Apple Music, Tidal, browsers — and detects the key | macOS 14.2+ |

Both use the [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/) pitch shifter and the same key-detection
algorithm (chroma analysis matched against Krumhansl–Kessler and Temperley key profiles, with tuning correction).

## Quick start

**Extension** (needs Node.js):
```bash
cd chrome-extension && npm install && npm run build
```
Then in Chrome: `chrome://extensions` → Developer mode → **Load unpacked** → `chrome-extension/.output/chrome-mv3`.

**Mac app** (needs Xcode Command Line Tools):
```bash
cd mac-app && ./scripts/build-app.sh && open build/TransposeBar.app
```

See each folder's README for details.

## Privacy & disclaimer

KeyShift processes audio **live, on your device, for personal listening**. It does not download, record, store or upload
any audio, and collects no data.

Not affiliated with, endorsed by or sponsored by YouTube, Google, Spotify or Apple. Respect the terms of the services you use.

## License

[MIT](LICENSE). Bundled third-party code: Signalsmith Stretch and Signalsmith Linear (MIT) — see `mac-app/Vendor/`;
the extension installs `signalsmith-stretch` from npm.
