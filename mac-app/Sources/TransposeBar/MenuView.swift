import SwiftUI
import TransposeCore

struct MenuView: View {
    @ObservedObject var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            appPicker
            KeyCard(status: model.keyStatus, semitones: model.semitones, isOn: model.isOn)
            transposeControls
            if let msg = model.errorMessage { Banner(text: msg, isError: true) }
            else if let msg = model.statusMessage { Banner(text: msg, isError: false) }
            Divider()
            Toggle("Preserve vocal tone (formant correction)", isOn: $model.preserveFormants)
            HStack {
                Toggle("Detect the song's key", isOn: $model.detectKey)
                Spacer()
                Button("Re-detect") { model.resetKey() }
                    .disabled(!model.detectKey)
                    .help("Start a fresh key estimate (e.g. after the song changed)")
            }
            Divider()
            HStack {
                Text(model.latencyMs.map { $0 > 0 ? "Latency ≈ \($0) ms" : "" } ?? "")
                    .font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button("Quit") { NSApplication.shared.terminate(nil) }
            }
        }
        .padding(16)
        .frame(width: 330)
        .toggleStyle(.checkbox)
    }

    private var header: some View {
        HStack {
            Text("TransposeBar").font(.headline)
            Spacer()
            Toggle("", isOn: $model.isOn)
                .toggleStyle(.switch)
                .labelsHidden()
                .help(model.isOn ? "Stop transposing" : "Start transposing the selected app")
        }
    }

    private var appPicker: some View {
        HStack {
            Picker("App", selection: $model.selectedAppID) {
                if model.apps.isEmpty { Text("No apps playing audio").tag(String?.none) }
                ForEach(model.apps) { app in
                    Label {
                        Text(app.isPlaying ? "\(app.name)  ●" : app.name)
                    } icon: {
                        if let icon = app.icon { Image(nsImage: icon) }
                    }
                    .tag(Optional(app.id))
                }
            }
            Button { model.refreshApps() } label: { Image(systemName: "arrow.clockwise") }
                .buttonStyle(.borderless)
                .help("Refresh the list of apps playing audio")
        }
    }

    private var transposeControls: some View {
        VStack(spacing: 6) {
            HStack(spacing: 18) {
                RoundButton(symbol: "minus") { model.nudge(-1) }
                    .disabled(model.semitones <= Music.minSemitones)
                VStack(spacing: 0) {
                    Text(Music.format(model.semitones))
                        .font(.system(size: 36, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(model.semitones == 0 ? Color.primary : Color.accentColor)
                    Text("SEMITONES").font(.caption2).foregroundStyle(.secondary)
                }
                .frame(minWidth: 80)
                RoundButton(symbol: "plus") { model.nudge(1) }
                    .disabled(model.semitones >= Music.maxSemitones)
            }
            HStack(spacing: 6) {
                if model.isChangingKey { ProgressView().controlSize(.small) }
                Text(model.isChangingKey ? "Changing key…" : Music.intervalName(model.semitones))
                    .font(.subheadline.weight(.medium))
            }
            .frame(height: 18) // same height with and without the spinner
            if let capo = Music.capoHint(model.semitones) {
                Text(capo).font(.caption).foregroundStyle(.secondary)
            }
            Button("Reset to original key") { model.semitones = 0 }
                .disabled(model.semitones == 0)
                .padding(.top, 2)
        }
        .frame(maxWidth: .infinity)
    }
}

private struct KeyCard: View {
    let status: KeyStatus
    let semitones: Int
    let isOn: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("SONG KEY").font(.caption2).foregroundStyle(.secondary)
                Spacer()
                if case let .detected(k, _) = status {
                    Text("\(k.confidence.rawValue) confidence")
                        .font(.caption2)
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Capsule().fill(Color.primary.opacity(0.08)))
                        .foregroundStyle(k.confidence == .high ? Color.accentColor : .secondary)
                }
            }
            switch status {
            case .off:
                Text("Key detection is off").foregroundStyle(.secondary)
            case .waiting:
                Text(isOn ? "Waiting for music…" : "Turn on to start listening").foregroundStyle(.secondary)
                Text("Needs about \(KeyTracker.secondsNeeded) s of music.").font(.caption).foregroundStyle(.secondary)
            case let .listening(seconds, needed):
                Text("Listening…").foregroundStyle(.secondary)
                ProgressView(value: Double(min(seconds, needed)), total: Double(needed))
                Text(seconds < needed ? "About \(needed - seconds) s more" : "Working it out…")
                    .font(.caption).foregroundStyle(.secondary)
            case let .detected(k, _):
                Text(k.key.name(shift: semitones)).font(.title2.weight(.semibold))
                Text(subtitle(k)).font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color.primary.opacity(0.05)))
    }

    private func subtitle(_ k: DetectedKey) -> String {
        var parts = [semitones == 0 ? "Original key" : "Original: \(k.key.name())"]
        if let alt = k.alt { parts.append("could also be \(alt.name(shift: semitones))") }
        if abs(k.tuningCents) >= 20 { parts.append("tuned \(abs(k.tuningCents))¢ \(k.tuningCents > 0 ? "sharp" : "flat")") }
        return parts.joined(separator: " · ")
    }
}

private struct RoundButton: View {
    let symbol: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            // Must be inside the label: a plain button is only clickable where its label is,
            // which would otherwise be just the glyph (a thin bar for "minus").
            Image(systemName: symbol)
                .font(.title2.weight(.medium))
                .frame(width: 44, height: 44)
                .background(Circle().fill(Color.primary.opacity(0.08)))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
    }
}

private struct Banner: View {
    let text: String
    let isError: Bool
    var body: some View {
        Text(text)
            .font(.caption)
            .fixedSize(horizontal: false, vertical: true)
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 8).fill((isError ? Color.red : Color.orange).opacity(0.15)))
    }
}
