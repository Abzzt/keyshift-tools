import AudioCore
import Foundation

public struct DetectedKey: Equatable, Sendable {
    public enum Confidence: String, Sendable { case low, medium, high }
    /// Original key of the recording (before transposition).
    public var key: Key
    public var confidence: Confidence
    /// A close second guess (usually the relative major/minor), if ambiguous.
    public var alt: Key?
    public var tuningCents: Int
}

public enum KeyStatus: Equatable, Sendable {
    case off
    case waiting // no audio yet
    case listening(seconds: Int, needed: Int)
    case detected(DetectedKey, seconds: Int)
}

/// Pulls recent audio from the engine a few times per second and keeps a running key estimate.
/// Port of yt-transpose/lib/key-tracker.ts (same thresholds and hysteresis).
public final class KeyTracker {
    public static let hopSeconds = 0.25
    public static let secondsNeeded = 10
    private static let ambiguousMargin = 0.06
    private static let switchAfter = 3

    private let analyzer = SpectrumAnalyzer(fftSize: 32768)
    private var samples: [Float]
    private var acc: ChromaAccumulator?
    private var accRate = 0.0
    private var lastFrames: UInt64 = 0
    private var ticks = 0
    private var current: DetectedKey?
    private var challenger: (key: Key, count: Int)?

    public init() { samples = [Float](repeating: 0, count: analyzer.fftSize) }

    public func reset() {
        acc?.reset()
        current = nil
        challenger = nil
        ticks = 0
    }

    /// Call every `hopSeconds`.
    public func tick(engine: OpaquePointer, sampleRate: Double) {
        let received = tb_engine_frames_received(engine)
        // A new engine (switched off/on, output device changed, …) counts from 0 again.
        if received < lastFrames { lastFrames = 0 }
        // Skip if fewer than ~a hop of new audio arrived (paused / tap stopped).
        guard received >= lastFrames + UInt64(sampleRate * Self.hopSeconds * 0.5) else { return }
        lastFrames = received

        if acc == nil || accRate != sampleRate {
            acc = ChromaAccumulator(sampleRate: sampleRate, fftSize: analyzer.fftSize, hopSeconds: Self.hopSeconds)
            accRate = sampleRate
        }
        let n = samples.withUnsafeMutableBufferPointer { tb_engine_read_recent(engine, $0.baseAddress, Int32($0.count)) }
        guard n == Int32(samples.count) else { return } // not enough audio yet
        samples.withUnsafeBufferPointer { analyzer.analyze($0) }
        analyzer.db.withUnsafeBufferPointer { _ = acc!.addFrame($0) }

        ticks += 1
        if ticks % Int(1 / Self.hopSeconds) == 0, acc!.seconds >= Double(Self.secondsNeeded) {
            updateEstimate()
        }
    }

    private func updateEstimate() {
        guard let acc, let est = acc.estimate() else { return }
        var confidence: DetectedKey.Confidence = est.confidence >= 0.6 ? .high : est.confidence >= 0.3 ? .medium : .low
        if acc.seconds < 20 && confidence == .high { confidence = .medium }

        // Hysteresis: a different key must win several estimates in a row before we switch.
        if let cur = current, cur.key != est.key {
            let count = (challenger?.key == est.key ? challenger!.count : 0) + 1
            challenger = (est.key, count)
            if count < Self.switchAfter {
                current = DetectedKey(key: cur.key, confidence: .low, alt: est.key, tuningCents: cur.tuningCents)
                return
            }
        }
        challenger = nil
        current = DetectedKey(key: est.key, confidence: confidence,
                              alt: est.margin < Self.ambiguousMargin ? est.runnerUp : nil,
                              tuningCents: est.tuningCents)
    }

    public var status: KeyStatus {
        let seconds = Int(acc?.seconds ?? 0)
        if let current { return .detected(current, seconds: seconds) }
        return seconds > 0 ? .listening(seconds: seconds, needed: Self.secondsNeeded) : .waiting
    }
}
