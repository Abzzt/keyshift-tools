import Foundation

// Swift port of yt-transpose/lib/key-detect.ts (same algorithm and constants).
//
// Per frame: dB spectrum → spectral peaks → fine pitch-class histogram (10 bins/semitone).
// At estimate time: tuning offset → 12-bin chroma → correlation with 24 key profiles
// (Krumhansl–Kessler and Temperley, averaged).

public enum Mode: String, Sendable { case major, minor }

public struct Key: Equatable, Sendable {
    public var tonic: Int // 0 = C … 11 = B
    public var mode: Mode
    public init(tonic: Int, mode: Mode) { self.tonic = tonic; self.mode = mode }
}

public struct KeyEstimate: Sendable {
    public var key: Key
    /// 0–1: how clearly the best key beats the runner-up.
    public var confidence: Double
    public var runnerUp: Key
    /// Correlation gap between best and runner-up (small = ambiguous).
    public var margin: Double
    /// Deviation from A440 in cents.
    public var tuningCents: Int
}

private let fine = 10
private let bins = 12 * fine
private let fMin = 60.0
private let fMax = 2500.0
private let peakFloorDb: Float = 45
private let silenceDb: Float = -75

private let kkMajor: [Double] = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
private let kkMinor: [Double] = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
private let temperleyMajor: [Double] = [0.748, 0.06, 0.488, 0.082, 0.67, 0.46, 0.096, 0.715, 0.104, 0.366, 0.057, 0.4]
private let temperleyMinor: [Double] = [0.712, 0.084, 0.474, 0.618, 0.049, 0.46, 0.105, 0.747, 0.404, 0.067, 0.133, 0.33]

public final class ChromaAccumulator {
    private var hist = [Double](repeating: 0, count: bins)
    private let binHz: Double
    private let kMin: Int
    private let kMax: Int
    private let hopSeconds: Double
    private var voicedFrames = 0

    public init(sampleRate: Double, fftSize: Int, hopSeconds: Double) {
        self.hopSeconds = hopSeconds
        binHz = sampleRate / Double(fftSize)
        kMin = max(2, Int(floor(fMin / binHz)))
        kMax = min(fftSize / 2 - 2, Int(ceil(fMax / binHz)))
    }

    /// Seconds of non-silent audio analysed so far.
    public var seconds: Double { Double(voicedFrames) * hopSeconds }

    public func reset() {
        hist = [Double](repeating: 0, count: bins)
        voicedFrames = 0
    }

    /// `db`: dBFS magnitude per FFT bin (like AnalyserNode.getFloatFrequencyData). False if silent.
    @discardableResult
    public func addFrame(_ db: UnsafeBufferPointer<Float>) -> Bool {
        var maxDb = -Float.infinity
        for k in kMin...kMax where db[k] > maxDb { maxDb = db[k] }
        guard maxDb > silenceDb else { return false }

        let floorDb = maxDb - peakFloorDb
        var frame = [Double](repeating: 0, count: bins)
        var total = 0.0
        for k in kMin...kMax {
            let c = db[k]
            guard c >= floorDb else { continue }
            let l = db[k - 1], r = db[k + 1]
            guard c > l, c >= r else { continue } // local maxima only
            let denom = l - 2 * c + r
            let delta = denom != 0 ? Double(0.5 * (l - r) / denom) : 0
            let freq = (Double(k) + delta) * binHz
            let midi = 69 + 12 * log2(freq / 440)
            let pcFine = ((Int((midi * Double(fine)).rounded()) % bins) + bins) % bins
            let w = pow(10, Double(c - floorDb) / 20) - 1
            frame[pcFine] += w
            total += w
        }
        guard total > 0 else { return false }
        for i in 0..<bins { hist[i] += frame[i] / total }
        voicedFrames += 1
        return true
    }

    private func tuningOffset() -> Int {
        var re = 0.0, im = 0.0
        for i in 0..<bins {
            let a = 2 * Double.pi * Double(i % fine) / Double(fine)
            re += hist[i] * cos(a)
            im += hist[i] * sin(a)
        }
        if re == 0 && im == 0 { return 0 }
        return Int((atan2(im, re) / (2 * Double.pi) * Double(fine)).rounded())
    }

    public func chroma() -> (chroma: [Double], tuningCents: Int) {
        let offset = tuningOffset()
        var chroma = [Double](repeating: 0, count: 12)
        for pc in 0..<12 {
            for j in (-fine / 2)..<(fine / 2) {
                let w = 1 - Double(abs(j)) / Double(fine / 2 + 1)
                chroma[pc] += w * hist[(((pc * fine + offset + j) % bins) + bins) % bins]
            }
        }
        return (chroma, offset * (100 / fine))
    }

    public func estimate() -> KeyEstimate? {
        guard voicedFrames > 0 else { return nil }
        let (c, tuning) = chroma()
        return estimateKey(chroma: c, tuningCents: tuning)
    }
}

private func pearson(_ x: [Double], _ y: [Double]) -> Double {
    let n = Double(x.count)
    let mx = x.reduce(0, +) / n, my = y.reduce(0, +) / n
    var sxy = 0.0, sxx = 0.0, syy = 0.0
    for i in 0..<x.count {
        let dx = x[i] - mx, dy = y[i] - my
        sxy += dx * dy; sxx += dx * dx; syy += dy * dy
    }
    return sxx > 0 && syy > 0 ? sxy / (sxx * syy).squareRoot() : 0
}

public func estimateKey(chroma: [Double], tuningCents: Int = 0) -> KeyEstimate? {
    guard chroma.contains(where: { $0 != 0 }) else { return nil }
    var scores: [(key: Key, r: Double)] = []
    for tonic in 0..<12 {
        let rotated = (0..<12).map { chroma[(tonic + $0) % 12] }
        scores.append((Key(tonic: tonic, mode: .major), (pearson(rotated, kkMajor) + pearson(rotated, temperleyMajor)) / 2))
        scores.append((Key(tonic: tonic, mode: .minor), (pearson(rotated, kkMinor) + pearson(rotated, temperleyMinor)) / 2))
    }
    scores.sort { $0.r > $1.r }
    let best = scores[0], second = scores[1]
    let confidence = min(1, max(0, (best.r - second.r) / 0.15)) * min(1, max(0, best.r / 0.6))
    return KeyEstimate(key: best.key, confidence: confidence, runnerUp: second.key,
                       margin: best.r - second.r, tuningCents: tuningCents)
}

// MARK: - Naming

private let majorNames = ["C", "D♭", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"]
private let minorNames = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "G♯", "A", "B♭", "B"]

private func pc(_ n: Int) -> Int { ((n % 12) + 12) % 12 }

public extension Key {
    /// "G major", optionally transposed by `shift` semitones.
    func name(shift: Int = 0) -> String {
        "\((mode == .major ? majorNames : minorNames)[pc(tonic + shift)]) \(mode.rawValue)"
    }
    /// "G" / "Em"
    func shortName(shift: Int = 0) -> String {
        "\((mode == .major ? majorNames : minorNames)[pc(tonic + shift)])\(mode == .minor ? "m" : "")"
    }
}
