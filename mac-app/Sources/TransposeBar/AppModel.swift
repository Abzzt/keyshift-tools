import AppKit
import AudioCore
import CoreAudio
import Foundation
import TransposeCore

@MainActor
final class AppModel: ObservableObject {
    @Published private(set) var apps: [AudioApp] = []
    @Published var selectedAppID: String? {
        didSet {
            guard selectedAppID != oldValue else { return }
            defaults.set(selectedAppID, forKey: "selectedAppID")
            tracker.reset()
            if isOn { restart() }
        }
    }
    @Published var isOn = false {
        didSet { guard isOn != oldValue else { return }; isOn ? restart() : stop() }
    }
    @Published var semitones = 0 {
        didSet {
            // @Published re-enters didSet on assignment, so only re-assign when clamping changes the value.
            let clamped = Music.clamp(semitones)
            if clamped != semitones { semitones = clamped; return }
            tap.semitones = semitones
            defaults.set(semitones, forKey: "semitones")
            if semitones != oldValue { trackKeyChange() }
        }
    }
    @Published var preserveFormants = false {
        didSet { tap.preserveFormants = preserveFormants; defaults.set(preserveFormants, forKey: "preserveFormants") }
    }
    @Published var detectKey = true {
        didSet { defaults.set(detectKey, forKey: "detectKey"); if !detectKey { tracker.reset() } }
    }
    @Published private(set) var keyStatus: KeyStatus = .off
    @Published private(set) var statusMessage: String?
    @Published private(set) var errorMessage: String?
    @Published private(set) var latencyMs: Int?
    /// True from a key change until the pitch shifter's buffer has filled with audio in the new key.
    @Published private(set) var isChangingKey = false

    private let tap = TapEngine()
    private let tracker = KeyTracker()
    private let defaults = UserDefaults.standard
    private var timers: [Timer] = []
    private var startedAt: Date?
    private var keyChangeTask: Task<Void, Never>?
    private var heardAnything = false
    private var deviceListener: AudioObjectPropertyListenerBlock?

    var selectedApp: AudioApp? { apps.first { $0.id == selectedAppID } }

    init() {
        selectedAppID = defaults.string(forKey: "selectedAppID")
        semitones = Music.clamp(defaults.integer(forKey: "semitones"))
        preserveFormants = defaults.bool(forKey: "preserveFormants")
        detectKey = defaults.object(forKey: "detectKey") as? Bool ?? true
        refreshApps()
        // Diagnostic: `TransposeBar --list-audio-apps` prints what Core Audio reports, then exits.
        if CommandLine.arguments.contains("--list-audio-apps") {
            for app in apps { print("\(app.isPlaying ? "▶" : " ") \(app.name) [\(app.id)] processes: \(app.processObjects)") }
            exit(0)
        }
        if selectedAppID == nil { selectedAppID = apps.first { $0.id == "com.spotify.client" }?.id ?? apps.first?.id }

        timers = [
            Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.periodicCheck() }
            },
            Timer.scheduledTimer(withTimeInterval: KeyTracker.hopSeconds, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.keyTick() }
            },
        ]
        observeOutputDeviceChanges()
        observeTrackChanges()
    }

    // MARK: Actions

    func nudge(_ delta: Int) { semitones = Music.clamp(semitones + delta) }
    func resetKey() { tracker.reset(); keyStatus = detectKey ? tracker.status : .off }

    func refreshApps() {
        apps = AudioApps.list()
        // Keep a selected app visible even when it has no audio processes right now.
        if let id = selectedAppID, !apps.contains(where: { $0.id == id }),
           let running = NSRunningApplication.runningApplications(withBundleIdentifier: id).first {
            apps.append(AudioApp(id: id, name: running.localizedName ?? id, processObjects: [], isPlaying: false))
        }
    }

    // MARK: Engine lifecycle

    private func restart() {
        defer { trackKeyChange() }
        errorMessage = nil
        refreshApps()
        guard let app = selectedApp else {
            tap.stop()
            statusMessage = "Choose an app to transpose."
            return
        }
        guard !app.processObjects.isEmpty else {
            tap.stop()
            statusMessage = "Waiting for \(app.name) to play audio…"
            return
        }
        do {
            try tap.start(processes: app.processObjects)
            startedAt = Date()
            heardAnything = false
            statusMessage = nil
            latencyMs = tap.latencyMs
        } catch {
            errorMessage = error.localizedDescription
            statusMessage = nil
        }
    }

    private func stop() {
        tap.stop()
        trackKeyChange()
        statusMessage = nil
        errorMessage = nil
        latencyMs = nil
    }

    /// Shows the "Changing key…" indicator until the engine has processed one latency's worth of audio.
    private func trackKeyChange() {
        keyChangeTask?.cancel()
        // Returning to 0 bypasses the shifter, so it's instant.
        guard let engine = tap.engine, semitones != 0 else { isChangingKey = false; return }
        let target = tb_engine_frames_received(engine) + UInt64(tb_engine_latency_frames(engine))
        isChangingKey = true
        keyChangeTask = Task { [weak self] in
            // Stay visible long enough to read; give up after ~3 s if no audio is flowing.
            try? await Task.sleep(for: .milliseconds(400))
            for _ in 0..<52 {
                // Re-read the engine each time: it's destroyed when the tap stops.
                guard !Task.isCancelled, let engine = self?.tap.engine,
                      tb_engine_frames_received(engine) < target else { break }
                try? await Task.sleep(for: .milliseconds(50))
            }
            if !Task.isCancelled { self?.isChangingKey = false }
        }
    }

    /// Every 2 s: refresh the app list, (re)attach when the app's audio processes change,
    /// and detect the "no permission" case (the tap delivers pure silence).
    private func periodicCheck() {
        refreshApps()
        guard isOn else { return }
        if let app = selectedApp, Set(app.processObjects) != Set(tap.tappedProcesses) {
            restart()
            return
        }
        latencyMs = tap.latencyMs
        if let engine = tap.engine {
            if tb_engine_input_peak(engine) > 0.0001 { heardAnything = true }
            if !heardAnything, let startedAt, Date().timeIntervalSince(startedAt) > 5, selectedApp?.isPlaying == true {
                statusMessage = "Hearing silence. If music is playing, allow TransposeBar under System Settings › Privacy & Security › Screen & System Audio Recording, then turn it off and on again."
            } else if heardAnything, statusMessage?.hasPrefix("Hearing silence") == true {
                statusMessage = nil
            }
        }
    }

    private func keyTick() {
        guard detectKey else { if keyStatus != .off { keyStatus = .off }; return }
        if isOn, let engine = tap.engine { tracker.tick(engine: engine, sampleRate: tap.sampleRate) }
        let s = tracker.status
        if s != keyStatus { keyStatus = s }
    }

    // MARK: System events

    /// Headphones plugged in, AirPods connected, etc.: rebuild on the new output device.
    private func observeOutputDeviceChanges() {
        var addr = address(kAudioHardwarePropertyDefaultOutputDevice)
        let block: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            Task { @MainActor in if self?.isOn == true { self?.restart() } }
        }
        deviceListener = block
        AudioObjectAddPropertyListenerBlock(.system, &addr, DispatchQueue.main, block)
    }

    /// Spotify and Apple Music announce track changes; start a fresh key estimate for each song.
    private func observeTrackChanges() {
        let center = DistributedNotificationCenter.default()
        for name in ["com.spotify.client.PlaybackStateChanged", "com.apple.Music.playerInfo"] {
            var lastTrack: String?
            center.addObserver(forName: Notification.Name(name), object: nil, queue: .main) { [weak self] note in
                let info = note.userInfo ?? [:]
                let track = (info["Track ID"] ?? info["PersistentID"] ?? info["Name"]).map { "\($0)" }
                MainActor.assumeIsolated {
                    if let track, track != lastTrack {
                        if lastTrack != nil { self?.resetKey() }
                        lastTrack = track
                    }
                }
            }
        }
    }
}
