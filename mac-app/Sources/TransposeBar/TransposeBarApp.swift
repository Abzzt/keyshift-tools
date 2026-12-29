import SwiftUI
import TransposeCore

@main
struct TransposeBarApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        MenuBarExtra {
            MenuView(model: model)
        } label: {
            MenuBarLabel(model: model)
        }
        .menuBarExtraStyle(.window)
    }
}

/// Menu-bar text: "♪" when idle, "♪ +2 · A" while transposing (with the detected key when known).
private struct MenuBarLabel: View {
    @ObservedObject var model: AppModel

    var body: some View {
        if model.isOn {
            Text("♪ \(Music.format(model.semitones))\(keySuffix)")
        } else {
            Image(systemName: "music.note")
        }
    }

    private var keySuffix: String {
        if case let .detected(k, _) = model.keyStatus { return " · \(k.key.shortName(shift: model.semitones))" }
        return ""
    }
}
