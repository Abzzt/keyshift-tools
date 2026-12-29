import AppKit
import CoreAudio

/// An app that has opened audio output, grouped with its helper processes
/// (e.g. Spotify plays through "Spotify Helper", bundle id com.spotify.client.helper).
struct AudioApp: Identifiable, Equatable {
    let id: String // bundle identifier of the app
    let name: String
    var processObjects: [AudioObjectID]
    var isPlaying: Bool
    var icon: NSImage? { NSRunningApplication.runningApplications(withBundleIdentifier: id).first?.icon }
}

enum AudioApps {
    /// Apps currently known to Core Audio, playing ones first.
    static func list() -> [AudioApp] {
        let ownBundle = Bundle.main.bundleIdentifier ?? "local.transposebar"
        let regularApps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }

        var groups: [String: AudioApp] = [:]
        var isRealApp: Set<String> = []
        for obj in AudioObjectID.system.readArray(kAudioHardwarePropertyProcessObjectList) {
            guard let bundle = obj.readString(kAudioProcessPropertyBundleID), !bundle.isEmpty,
                  !bundle.hasPrefix(ownBundle) else { continue }
            let pid: pid_t = (try? obj.read(kAudioProcessPropertyPID, default: pid_t(0))) ?? 0
            let playing = ((try? obj.read(kAudioProcessPropertyIsRunningOutput, default: UInt32(0))) ?? 0) != 0

            // Attribute helpers to their parent app by bundle-id prefix (longest match wins).
            let parent = regularApps
                .filter { app in app.bundleIdentifier.map { bundle == $0 || bundle.hasPrefix($0 + ".") } ?? false }
                .max { ($0.bundleIdentifier?.count ?? 0) < ($1.bundleIdentifier?.count ?? 0) }
            let id = parent?.bundleIdentifier ?? bundle
            if parent != nil { isRealApp.insert(id) }
            let name = parent?.localizedName ?? NSRunningApplication(processIdentifier: pid)?.localizedName ?? bundle

            if var g = groups[id] {
                g.processObjects.append(obj)
                g.isPlaying = g.isPlaying || playing
                groups[id] = g
            } else {
                groups[id] = AudioApp(id: id, name: name, processObjects: [obj], isPlaying: playing)
            }
        }
        // Hide background system services unless they're actually playing something.
        return groups.values.filter { isRealApp.contains($0.id) || $0.isPlaying }.sorted {
            $0.isPlaying != $1.isPlaying ? $0.isPlaying : $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
        }
    }
}
