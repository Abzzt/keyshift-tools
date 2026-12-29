// Offline checks for the audio engine and key detection: `swift run -c release SelfTest`
import AudioCore
import Foundation
import TransposeCore

let sr = 48000.0
var failures = 0

func check(_ ok: Bool, _ msg: String) {
    print("\(ok ? "✔" : "✖") \(msg)")
    if !ok { failures += 1 }
}

/// Strongest frequency between 100 and 2000 Hz.
func peakFrequency(_ x: [Float]) -> Double {
    let analyzer = SpectrumAnalyzer(fftSize: 32768)
    let slice = Array(x.suffix(32768))
    slice.withUnsafeBufferPointer { analyzer.analyze($0) }
    let binHz = sr / 32768
    var best = 0, bestDb = -Float.infinity
    for k in Int(100 / binHz)...Int(2000 / binHz) where analyzer.db[k] > bestDb { bestDb = analyzer.db[k]; best = k }
    return Double(best) * binHz
}

// MARK: 1. Pitch shifting

for semis in [0, 12, -5, 3] {
    let engine = tb_engine_create(sr, 4096)!
    tb_engine_set_semitones(engine, Float(semis))
    let n = Int(sr * 3)
    let input = (0..<n).map { Float(0.3 * sin(2 * Double.pi * 440 * Double($0) / sr)) }
    var outL = [Float](repeating: 0, count: n), outR = outL
    // Feed in 512-frame blocks, like a real audio device.
    for off in stride(from: 0, to: n, by: 512) {
        let len = min(512, n - off)
        input.withUnsafeBufferPointer { inp in
            outL.withUnsafeMutableBufferPointer { l in
                outR.withUnsafeMutableBufferPointer { r in
                    tb_engine_process_planar(engine, inp.baseAddress! + off, inp.baseAddress! + off,
                                             l.baseAddress! + off, r.baseAddress! + off, Int32(len))
                }
            }
        }
    }
    let expected = 440 * pow(2, Double(semis) / 12)
    let got = peakFrequency(outL)
    let latencyMs = Double(tb_engine_latency_frames(engine)) / sr * 1000
    check(abs(got - expected) / expected < 0.01,
          String(format: "pitch %+d st: 440 Hz → %.1f Hz (expected %.1f), latency %.0f ms", semis, got, expected, latencyMs))
    tb_engine_destroy(engine)
}

// MARK: 2. Key detection through the full engine → tracker path

func midiHz(_ m: Int, cents: Double) -> Double { 440 * pow(2, (Double(m) - 69 + cents / 100) / 12) }
func triad(_ root: Int, minor: Bool = false) -> [Int] { [root - 12, root, root + (minor ? 3 : 4), root + 7] }

func render(_ chords: [[Int]], secs: Double, cents: Double) -> [Float] {
    let per = Int(secs * sr)
    var out = [Float](repeating: 0, count: per * chords.count)
    for (ci, chord) in chords.enumerated() {
        for note in chord {
            let f = midiHz(note, cents: cents)
            for h in 1...6 {
                let amp = Float(0.15 / Double(h))
                let w = 2 * Double.pi * f * Double(h) / sr
                for i in 0..<per { out[ci * per + i] += amp * Float(sin(w * Double(ci * per + i))) }
            }
        }
    }
    return out
}

let cases: [(String, [[Int]], String, Double)] = [
    ("G major pop progression", [triad(55), triad(62), triad(64, minor: true), triad(60)], "G major", 0),
    ("E♭ major, +30 cents tuning", [triad(51), triad(58), triad(60, minor: true), triad(56)], "E♭ major", 30),
    ("C♯ minor progression", [triad(61, minor: true), triad(57), triad(59), triad(61, minor: true)], "C♯ minor", 0),
    ("A minor with major V, −20 cents", [triad(57, minor: true), triad(62, minor: true), triad(64), triad(57, minor: true)], "A minor", -20),
    ("B♭ major I–IV–V", [triad(58), triad(63), triad(65), triad(58)], "B♭ major", 0),
]

for (name, chords, expect, cents) in cases {
    let audio = render(chords + chords + chords, secs: 2, cents: cents)
    let engine = tb_engine_create(sr, 4096)!
    tb_engine_set_semitones(engine, 2) // key detection must report the ORIGINAL key even while shifting
    let tracker = KeyTracker()
    var scratchL = [Float](repeating: 0, count: 12000), scratchR = scratchL
    let hop = Int(sr * KeyTracker.hopSeconds)
    for off in stride(from: 0, to: audio.count, by: hop) {
        let len = min(hop, audio.count - off)
        audio.withUnsafeBufferPointer { a in
            tb_engine_process_planar(engine, a.baseAddress! + off, a.baseAddress! + off, &scratchL, &scratchR, Int32(len))
        }
        tracker.tick(engine: engine, sampleRate: sr)
    }
    if case let .detected(k, seconds) = tracker.status {
        let alt = k.alt.map { ", or \($0.name())" } ?? ""
        check(k.key.name() == expect,
              "\(name): \(k.key.name()) (\(k.confidence.rawValue)\(alt), tuning \(k.tuningCents)¢, \(seconds) s) — expected \(expect)")
    } else {
        check(false, "\(name): no key detected (\(tracker.status))")
    }
    tb_engine_destroy(engine)
}

// MARK: 3. Key detection keeps working after the engine is replaced (switch off/on, new output device, …)

do {
    let audio = render(cases[0].1 + cases[0].1, secs: 2, cents: 0) // 16 s
    let tracker = KeyTracker()
    var scratchL = [Float](repeating: 0, count: 12000), scratchR = scratchL
    let hop = Int(sr * KeyTracker.hopSeconds)
    func session(seconds: Double) {
        let engine = tb_engine_create(sr, 4096)! // every session gets a new engine, counting from 0
        for off in stride(from: 0, to: Int(seconds * sr), by: hop) {
            audio.withUnsafeBufferPointer { a in
                tb_engine_process_planar(engine, a.baseAddress! + off, a.baseAddress! + off, &scratchL, &scratchR, Int32(hop))
            }
            tracker.tick(engine: engine, sampleRate: sr)
        }
        tb_engine_destroy(engine)
    }
    session(seconds: 16)
    tracker.reset() // new song
    session(seconds: 14)
    if case let .detected(k, _) = tracker.status {
        check(k.key.name() == "G major", "detects the key after switching off and on: \(k.key.name())")
    } else {
        check(false, "detects the key after switching off and on (stuck at \(tracker.status))")
    }
}

check(Key(tonic: 7, mode: .major).name(shift: 2) == "A major", "naming: G major +2 = A major")
check(Key(tonic: 1, mode: .minor).shortName(shift: -1) == "Cm", "naming: C♯m −1 = Cm")

print(failures == 0 ? "\nAll checks passed." : "\n\(failures) check(s) failed.")
exit(failures == 0 ? 0 : 1)
