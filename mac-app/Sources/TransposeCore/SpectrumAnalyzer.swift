import Accelerate
import Foundation

/// Produces dB magnitude spectra the same way Web Audio's AnalyserNode does
/// (Blackman window, |X|/N, 20·log10), so the key detector behaves identically to the extension.
public final class SpectrumAnalyzer {
    public let fftSize: Int
    private let setup: vDSP_DFT_Setup
    private var window: [Float]
    private var windowed: [Float]
    private var evens: [Float], odds: [Float], outRe: [Float], outIm: [Float]
    public private(set) var db: [Float]

    public init(fftSize: Int = 32768) {
        precondition(fftSize.nonzeroBitCount == 1, "fftSize must be a power of two")
        self.fftSize = fftSize
        setup = vDSP_DFT_zrop_CreateSetup(nil, vDSP_Length(fftSize), .FORWARD)!
        window = (0..<fftSize).map { i in
            let a = 2 * Float.pi * Float(i) / Float(fftSize - 1)
            return 0.42 - 0.5 * cos(a) + 0.08 * cos(2 * a)
        }
        windowed = [Float](repeating: 0, count: fftSize)
        evens = [Float](repeating: 0, count: fftSize / 2)
        odds = evens; outRe = evens; outIm = evens
        db = [Float](repeating: -200, count: fftSize / 2)
    }

    deinit { vDSP_DFT_DestroySetup(setup) }

    /// `samples` must contain exactly `fftSize` values. Result is in `db` (fftSize/2 bins).
    public func analyze(_ samples: UnsafeBufferPointer<Float>) {
        precondition(samples.count == fftSize)
        vDSP_vmul(samples.baseAddress!, 1, window, 1, &windowed, 1, vDSP_Length(fftSize))
        // Split into even/odd samples for the packed real DFT.
        for i in 0..<(fftSize / 2) {
            evens[i] = windowed[2 * i]
            odds[i] = windowed[2 * i + 1]
        }
        vDSP_DFT_Execute(setup, evens, odds, &outRe, &outIm)
        // zrop output is scaled by 2 relative to the plain DFT; bin 0 packs DC (re) and Nyquist (im).
        let scale = 1 / (2 * Float(fftSize))
        for k in 0..<(fftSize / 2) {
            let re = outRe[k], im = k == 0 ? 0 : outIm[k]
            let mag = (re * re + im * im).squareRoot() * scale
            db[k] = 20 * log10(mag + 1e-12)
        }
    }
}
