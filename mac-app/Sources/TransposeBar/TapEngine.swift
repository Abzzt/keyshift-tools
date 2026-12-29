import AudioCore
import CoreAudio
import Foundation

/// Captures one app's audio with a Core Audio process tap (muting the original),
/// runs it through the pitch shifter and plays it on the default output device.
///
///   app ─► process tap (muted at source) ─┐
///                                         ├─ private aggregate device ─► IOProc ─► TBEngine ─► output device
///   default output device ────────────────┘
final class TapEngine {
    private(set) var engine: OpaquePointer? // TBEngine*
    private(set) var sampleRate: Double = 48000
    private(set) var tappedProcesses: [AudioObjectID] = []
    private var tapID = AudioObjectID(kAudioObjectUnknown)
    private var aggregateID = AudioObjectID(kAudioObjectUnknown)
    private var procID: AudioDeviceIOProcID?

    var isRunning: Bool { procID != nil }

    var semitones: Int = 0 {
        didSet { if let engine { tb_engine_set_semitones(engine, Float(semitones)) } }
    }
    var preserveFormants = false {
        didSet { if let engine { tb_engine_set_preserve_formants(engine, preserveFormants) } }
    }

    var latencyMs: Int? {
        guard let engine else { return nil }
        return Int(Double(tb_engine_latency_frames(engine)) / sampleRate * 1000)
    }

    func start(processes: [AudioObjectID]) throws {
        stop()
        do {
            try startInternal(processes: processes)
        } catch {
            stop()
            throw error
        }
    }

    private func startInternal(processes: [AudioObjectID]) throws {
        // 1. Tap the app's processes; their own output is muted while we're tapping.
        let description = CATapDescription(stereoMixdownOfProcesses: processes)
        description.uuid = UUID()
        description.name = "TransposeBar"
        description.isPrivate = true
        description.muteBehavior = .mutedWhenTapped
        try check(AudioHardwareCreateProcessTap(description, &tapID), "Creating the audio tap")

        // 2. Private aggregate device: the default output device + the tap as input.
        let output = try defaultOutputDevice()
        guard let outputUID = output.readString(kAudioDevicePropertyDeviceUID) else {
            throw CoreAudioError(what: "Reading the output device", status: -1)
        }
        let config: [String: Any] = [
            kAudioAggregateDeviceNameKey: "TransposeBar",
            kAudioAggregateDeviceUIDKey: "local.transposebar.aggregate.\(UUID().uuidString)",
            kAudioAggregateDeviceMainSubDeviceKey: outputUID,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
            kAudioAggregateDeviceTapListKey: [[
                kAudioSubTapUIDKey: description.uuid.uuidString,
                kAudioSubTapDriftCompensationKey: true,
            ]],
        ]
        try check(AudioHardwareCreateAggregateDevice(config as CFDictionary, &aggregateID), "Creating the aggregate device")

        // 3. The tap's buffers come after any input buffers of the output device itself (e.g. a headset mic).
        let inputBuffers = aggregateID.bufferChannelCounts(scope: kAudioObjectPropertyScopeInput)
        let deviceInputBuffers = output.bufferChannelCounts(scope: kAudioObjectPropertyScopeInput).count
        let tapIndex = min(deviceInputBuffers, max(0, inputBuffers.count - 1))

        sampleRate = (try? aggregateID.read(kAudioDevicePropertyNominalSampleRate, default: Float64(48000))) ?? 48000
        let bufferFrames = (try? aggregateID.read(kAudioDevicePropertyBufferFrameSize, default: UInt32(512))) ?? 512

        // 4. Real-time engine + I/O callback (runs on Core Audio's real-time thread; C code only).
        guard let engine = tb_engine_create(sampleRate, Int32(max(4096, Int(bufferFrames) * 2))) else {
            throw CoreAudioError(what: "Creating the audio engine", status: -1)
        }
        self.engine = engine
        tb_engine_set_semitones(engine, Float(semitones))
        tb_engine_set_preserve_formants(engine, preserveFormants)

        let tapBufferIndex = Int32(tapIndex)
        var proc: AudioDeviceIOProcID?
        try check(AudioDeviceCreateIOProcIDWithBlock(&proc, aggregateID, nil) { _, inInput, _, outOutput, _ in
            tb_engine_render(engine, inInput, tapBufferIndex, outOutput)
        }, "Creating the audio callback")
        procID = proc

        if tapIndex > 0 { _ = tb_set_input_stream_usage(aggregateID, proc, Int32(tapIndex)) } // keep headset mics closed

        try check(AudioDeviceStart(aggregateID, proc), "Starting audio")
        tappedProcesses = processes
    }

    func stop() {
        if aggregateID != kAudioObjectUnknown {
            if let procID {
                AudioDeviceStop(aggregateID, procID)
                AudioDeviceDestroyIOProcID(aggregateID, procID) // waits for any in-flight callback
            }
            AudioHardwareDestroyAggregateDevice(aggregateID)
        }
        if tapID != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tapID) }
        if let engine { tb_engine_destroy(engine) }
        procID = nil
        engine = nil
        aggregateID = AudioObjectID(kAudioObjectUnknown)
        tapID = AudioObjectID(kAudioObjectUnknown)
        tappedProcesses = []
    }

    deinit { stop() }
}
