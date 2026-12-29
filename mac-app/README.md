# KeyShift for Mac (TransposeBar)

A macOS menu-bar app that plays any app's audio (Spotify, Apple Music, Tidal, a browser…) in a different key, live, and detects the song's key.

```
app ─► Core Audio process tap (original muted) ─┬─► Signalsmith Stretch pitch shifter ─► speakers
                                                └─► key detection ─► "Original G major → Now A major"
```

Requires **macOS 14.2+**. Audio is processed live and never recorded or saved.

## Build & run

```bash
./scripts/build-app.sh          # → build/TransposeBar.app
open build/TransposeBar.app     # a ♪ appears in the menu bar
```

Optionally drag `build/TransposeBar.app` into `/Applications`.

**First run:** when you switch it on, macOS asks to allow **System Audio Recording**. Allow it. If you dismissed the prompt, go to
*System Settings → Privacy & Security → Screen & System Audio Recording → System Audio Recording Only*, enable TransposeBar,
then switch TransposeBar off and on. (Ad-hoc signed builds may ask again after each rebuild.)

## Use

1. Click ♪ in the menu bar.
2. Pick the app (● = currently playing). Spotify is selected by default if it's running.
3. Flip the switch on, then use **− / +** to change key.
4. The **Song key** card shows the detected key after ~10 s of music, the key you're hearing now, and how confident it is.
   It resets automatically when Spotify/Apple Music change track; use **Re-detect** for other apps.

## Development

```bash
swift run -c release SelfTest                                        # offline checks: pitch accuracy + key detection
./build/TransposeBar.app/Contents/MacOS/TransposeBar --list-audio-apps   # what Core Audio sees
```

| Path | What |
|---|---|
| `Sources/AudioCore` | Real-time C/C++ engine: Signalsmith Stretch, I/O buffer handling, analysis ring buffer |
| `Sources/TransposeCore` | Key detection (Swift port of the browser extension's detector), music naming |
| `Sources/TransposeBar` | Core Audio tap + aggregate device, app list, SwiftUI menu-bar UI |
| `Vendor/` | Signalsmith Stretch 1.3.2 and Signalsmith Linear 0.6.6 (MIT) |

## Limitations

- Adds ~120 ms of delay while transposing (none at 0 semitones). Fine for listening; video in a browser will lag slightly.
- Key detection is a statistical estimate; relative major/minor (e.g. C major vs A minor) are the most common confusion.
- Spotify's terms forbid recording or ripping streams — this app only processes audio live; don't add recording.

---

Not affiliated with Spotify, Apple or any other app it works with. Audio is processed live and never recorded or stored.
