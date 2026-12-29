import Foundation

public enum Music {
    public static let minSemitones = -12
    public static let maxSemitones = 12

    private static let intervals = [
        "Original key", "Half step", "Whole step", "Minor 3rd", "Major 3rd", "Perfect 4th", "Tritone",
        "Perfect 5th", "Minor 6th", "Major 6th", "Minor 7th", "Major 7th", "Octave",
    ]

    public static func clamp(_ n: Int) -> Int { min(maxSemitones, max(minSemitones, n)) }

    /// "+2", "−3", "0"
    public static func format(_ n: Int) -> String { n > 0 ? "+\(n)" : n < 0 ? "−\(abs(n))" : "0" }

    /// "Whole step up"
    public static func intervalName(_ n: Int) -> String {
        n == 0 ? intervals[0] : "\(intervals[min(12, abs(n))]) \(n > 0 ? "up" : "down")"
    }

    /// Guitar hint for playing along with original chord shapes.
    public static func capoHint(_ n: Int) -> String? { (1...9).contains(n) ? "Play original shapes with capo \(n)" : nil }
}
