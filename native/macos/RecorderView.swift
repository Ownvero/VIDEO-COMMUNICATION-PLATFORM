import SwiftUI
import UniformTypeIdentifiers

private let coral = Color(red: 1, green: 98/255, blue: 77/255)
private let charcoal = Color(red: 0.078, green: 0.081, blue: 0.092)
private let panel = Color.primary.opacity(0.055)

private struct ActionStyle: ButtonStyle {
    var primary = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 14, weight: .semibold))
            .foregroundStyle(primary ? charcoal : Color.primary)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(primary ? coral : panel, in: RoundedRectangle(cornerRadius: 12))
            .opacity(configuration.isPressed ? 0.72 : 1)
            .contentShape(Rectangle())
    }
}

struct RecorderView: View {
    @ObservedObject var recorder: Recorder
    @Environment(\.colorScheme) var scheme
    private var options: Bool { recorder.optionsVisible }
    private var accent: Color { scheme == .dark ? coral : Color(red: 0.74, green: 0.19, blue: 0.12) }
    private var detail: Color { scheme == .dark ? Color(white: 0.72) : Color(white: 0.36) }
    private var phase: Phase { recorder.phase }

    var body: some View {
        VStack(spacing: 18) {
            HStack(spacing: 8) {
                Image(systemName: "play.circle.fill")
                    .font(.system(size: 17, weight: .medium)).foregroundStyle(.white)
                    .frame(width: 25, height: 25)
                    .background(coral, in: RoundedRectangle(cornerRadius: 7)).accessibilityHidden(true)
                Text("Ownvero").font(.system(size: 19, weight: .bold)).tracking(-0.6)
                Spacer()
                if phase == .idle {
                    Button {
                        recorder.libraryVisible.toggle()
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: recorder.libraryVisible ? "video" : "film.stack")
                            Text(recorder.libraryVisible ? "Recorder" : "Library")
                        }
                        .font(.system(size: 13, weight: .medium))
                        .padding(.horizontal, 12).frame(height: 30)
                        .background(panel, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .keyboardShortcut("l")
                } else {
                    Label("On this Mac", systemImage: "lock")
                        .font(.system(size: 12, weight: .medium)).foregroundStyle(detail)
                }
            }

            if phase != .idle { status }
            else if recorder.libraryVisible { library }
            else { setup }
        }
        .padding(.horizontal, 22).padding(.top, 6).padding(.bottom, 22)
        .frame(width: 412)
        .background((scheme == .dark ? charcoal : Color.white).ignoresSafeArea())
        .tint(accent)
        .alert("Ownvero", isPresented: Binding(get: { recorder.issue != nil }, set: { if !$0 { recorder.issue = nil } })) {
            Button("OK") { recorder.issue = nil }
        } message: { Text(recorder.issue ?? "") }
    }

    private var setup: some View {
        VStack(spacing: 14) {
            HStack(spacing: 8) {
                ForEach(Source.allCases, id: \.self) { input in
                    let chosen = recorder.settings.source == input
                    Button {
                        recorder.settings.source = input
                    } label: {
                        VStack(spacing: 9) {
                            Image(systemName: input.symbol)
                                .font(.system(size: 21, weight: .medium)).frame(height: 24)
                                .accessibilityHidden(true)
                            Text(input.rawValue).font(.system(size: 13, weight: .semibold))
                        }.frame(maxWidth: .infinity, minHeight: 84)
                        .foregroundStyle(chosen ? accent : Color.primary)
                        .background(chosen ? accent.opacity(0.11) : panel, in: RoundedRectangle(cornerRadius: 12))
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(chosen ? accent : Color.clear, lineWidth: 1.5))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(chosen ? [.isSelected] : [])
                }
            }

            VStack(spacing: 0) {
                switchRow("Microphone", "mic", $recorder.settings.mic)
                Divider()
                switchRow("System audio", "speaker.wave.2", $recorder.settings.sound)
                Divider()
                HStack {
                    rowLabel("Quality", "slider.horizontal.3")
                    Spacer()
                    Picker("Maximum size", selection: $recorder.settings.height) {
                        ForEach([720, 1080, 1440, 2160], id: \.self) { value in
                            Text(verbatim: value == 2160 ? "4K" : "\(value)p").tag(value)
                        }
                    }.labelsHidden().frame(width: 88)
                    Picker("Frame rate", selection: $recorder.settings.fps) {
                        ForEach([24, 30, 60], id: \.self) { value in Text("\(value) fps").tag(value) }
                    }.labelsHidden().frame(width: 86)
                }.frame(height: 46)
                Divider()
                Button {
                    recorder.optionsVisible.toggle()
                } label: {
                    HStack {
                        rowLabel("Capture options", "cursorarrow.rays")
                        Spacer()
                        Image(systemName: options ? "chevron.up" : "chevron.down")
                            .foregroundStyle(detail).fontWeight(.semibold)
                    }.contentShape(Rectangle()).frame(height: 44)
                }
                .buttonStyle(.plain).accessibilityValue(options ? "Expanded" : "Collapsed")
                if options {
                    Divider()
                    switchRow("Show pointer", "cursorarrow", $recorder.settings.cursor)
                    if recorder.settings.cursor {
                        switchRow("Show clicks", "cursorarrow.click.2", $recorder.settings.clicks)
                    }
                    switchRow("3-second countdown", "timer", $recorder.settings.countdown)
                    switchRow("Hide controls while recording", "menubar.arrow.up.rectangle", $recorder.settings.minimize)
                }
            }
            .padding(.horizontal, 14)
            .background(panel, in: RoundedRectangle(cornerRadius: 14))

            Button { recorder.start() } label: {
                HStack(spacing: 8) {
                    Image(systemName: "record.circle").font(.system(size: 17, weight: .semibold))
                    Text("Record \(recorder.settings.source.rawValue.lowercased())…")
                    Text("⌘R").font(.system(size: 12, weight: .medium)).opacity(0.8)
                        .padding(.leading, 3).accessibilityHidden(true)
                }
            }
            .buttonStyle(ActionStyle(primary: true))
            .keyboardShortcut("r")
            .padding(.top, 3)
            Text("Get consent before recording. Choose a source in macOS to start. Use the menu bar to pause or stop.")
                .multilineTextAlignment(.center).font(.system(size: 12)).lineSpacing(2)
                .foregroundStyle(detail).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func rowLabel(_ label: String, _ icon: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon).frame(width: 18).foregroundStyle(detail).accessibilityHidden(true)
            Text(label).font(.system(size: 13, weight: .medium))
        }
    }

    private func switchRow(_ label: String, _ icon: String, _ value: Binding<Bool>) -> some View {
        Toggle(isOn: value) {
            rowLabel(label, icon)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .toggleStyle(.switch).controlSize(.small).frame(height: 44)
    }

    private var status: some View {
        VStack(spacing: 14) {
            VStack(spacing: 8) {
                HStack(spacing: 7) {
                    if phase == .recording { Circle().fill(accent).frame(width: 9, height: 9) }
                    Text(phase.rawValue).font(.system(size: 15, weight: .semibold))
                }
                if phase.canStop || phase == .countdown {
                    Text(phase == .countdown ? "\(recorder.remaining)" : recorder.clock)
                        .font(.system(size: 40, weight: .medium, design: .rounded)).monospacedDigit()
                    Text(recorder.resolution).font(.system(size: 12)).foregroundStyle(detail)
                } else {
                    ProgressView().controlSize(.small)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 144)
            .background(panel, in: RoundedRectangle(cornerRadius: 14))
            if phase == .paused {
                Text("The macOS stream stays active. No video or audio is saved while paused.")
                    .multilineTextAlignment(.center).foregroundStyle(detail)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if phase.canStop {
                HStack(spacing: 10) {
                    if phase.canPause {
                        Button { recorder.pauseOrResume() } label: {
                            Label(phase == .paused ? "Resume" : "Pause", systemImage: phase == .paused ? "play.fill" : "pause.fill")
                        }
                        .buttonStyle(ActionStyle()).keyboardShortcut("p", modifiers: [.command, .shift])
                    }
                    Button { recorder.stop() } label: {
                        Label("Stop & save", systemImage: "stop.fill")
                    }
                    .buttonStyle(ActionStyle(primary: true)).keyboardShortcut(".", modifiers: .command)
                }
            } else if phase.canCancel {
                Button("Cancel") { recorder.cancel() }.buttonStyle(ActionStyle()).keyboardShortcut(.cancelAction)
            }
        }
    }

    private var library: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("On this Mac").font(.title2.bold())
                Spacer()
                Button("Show folder") { NSWorkspace.shared.open(recorder.catalogue.root) }
            }
            if recorder.takes.isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: "film.stack").font(.system(size: 28)).foregroundStyle(detail)
                    Text("Your recordings will appear here.")
                }
                .frame(maxWidth: .infinity, minHeight: 170)
                .background(panel, in: RoundedRectangle(cornerRadius: 12))
                Button("New recording") { recorder.libraryVisible = false }
                    .buttonStyle(ActionStyle(primary: true))
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        ForEach(recorder.takes) { take in
                            HStack(spacing: 12) {
                                if take.duration != nil {
                                    Button {
                                        if !NSWorkspace.shared.open(take.movie) { recorder.issue = "The file could not be opened. Check its location in Finder." }
                                    } label: {
                                        Image(systemName: "play.circle.fill").font(.system(size: 26)).foregroundStyle(accent)
                                    }
                                    .buttonStyle(.plain).help("Play in the default player").accessibilityLabel("Play \(take.title)")
                                }
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(take.title).font(.system(size: 13, weight: .medium))
                                    Text(take.duration.map { "\(clockString($0))  ·  MP4" } ?? "Unfinished")
                                        .font(.system(size: 12)).monospacedDigit().foregroundStyle(detail)
                                }
                                Spacer()
                                if take.duration == nil {
                                    Button("Recover") { recorder.recover(take) }
                                } else {
                                    Button { export(take) } label: {
                                        Image(systemName: "square.and.arrow.down")
                                    }.help("Save a copy").accessibilityLabel("Save a copy")
                                }
                                Button {
                                    NSWorkspace.shared.activateFileViewerSelecting([take.duration == nil ? take.directory : take.movie])
                                } label: {
                                    Image(systemName: "folder")
                                }.help("Show in Finder").accessibilityLabel("Show in Finder")
                            }
                            .padding(12)
                            .background(panel, in: RoundedRectangle(cornerRadius: 12))
                            .onDrag { NSItemProvider(contentsOf: take.duration == nil ? take.directory : take.movie) ?? NSItemProvider() }
                        }
                    }
                }.frame(height: 280)
                Text("Drag an MP4 into your Ownvero Studio library to edit it. Nothing uploads automatically.")
                    .font(.system(size: 12)).foregroundStyle(detail)
                    .lineSpacing(2).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func export(_ take: Take) {
        let save = NSSavePanel()
        save.allowedContentTypes = [.mpeg4Movie]
        save.nameFieldStringValue = take.movie.lastPathComponent
        save.canCreateDirectories = true
        guard save.runModal() == .OK, let destination = save.url else { return }
        Task {
            do {
                try await Task.detached {
                    // Copy only. Refuse to replace existing media.
                    try FileManager.default.copyItem(at: take.movie, to: destination)
                }.value
            } catch {
                recorder.issue = "Could not save the copy. Use a new filename and check available space. " + error.localizedDescription
            }
        }
    }
}
