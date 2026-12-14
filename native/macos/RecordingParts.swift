import Foundation

struct RecorderIssue: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

struct Take: Identifiable {
    let id: UUID
    let created: Date
    let duration: Double?
    let directory: URL

    var customName: String? = nil
    var date: String { created.formatted(date: .abbreviated, time: .standard) }
    var title: String { customName ?? date }
    var movie: URL { directory.appending(path: "Ownvero-\(id.uuidString.prefix(8)).mp4") }
    func part(_ number: Int) -> URL {
        directory.appending(path: String(format: "part-%06d.mp4", number))
    }
}

// A pause closes one MP4. Before attaching the next writer, durably record
// which files a complete take must have. Older libraries have no sidecar.
extension Take {
    private struct Expectation: Codable {
        let count: Int
        let audio: Bool
    }

    private var journal: URL { directory.appending(path: ".parts.json") }

    static func requireRegular(_ file: URL) throws {
        let metadata = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        guard metadata.isRegularFile == true, metadata.isSymbolicLink != true else {
            throw RecorderIssue("Unexpected file in the recording folder. Review the originals in Finder.")
        }
    }

    func requireDirectory() throws {
        let metadata = try directory.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        guard metadata.isDirectory == true, metadata.isSymbolicLink != true else {
            throw RecorderIssue("The recording folder has moved. Check the library in Finder.")
        }
    }

    private func expected() throws -> Expectation? {
        guard try FileManager.default.contentsOfDirectory(atPath: directory.path).contains(journal.lastPathComponent) else {
            return nil
        }
        try Self.requireRegular(journal)
        guard let bytes = try journal.resourceValues(forKeys: [.fileSizeKey]).fileSize, bytes <= 1024 else {
            throw RecorderIssue("The recording journal is too large.")
        }
        let entry = try JSONDecoder().decode(Expectation.self, from: Data(contentsOf: journal))
        guard (1...1_000_000).contains(entry.count) else { throw RecorderIssue("Invalid recording part count.") }
        return entry
    }

    func audioRequired() throws -> Bool { try expected()?.audio ?? false }

    func expectPart(_ index: Int, audio: Bool) throws {
        try requireDirectory()
        let previous = try expected()
        let files = try FileManager.default.contentsOfDirectory(atPath: directory.path)
        guard (0..<1_000_000).contains(index), index == (previous?.count ?? 0),
              (previous?.audio ?? audio) == audio, !files.contains(part(index).lastPathComponent) else {
            throw RecorderIssue("The recording parts changed. Check the originals in Finder.")
        }
        if index > 0 { _ = try inventory() }
        let bytes = try JSONEncoder().encode(Expectation(count: index + 1, audio: audio))
        try bytes.write(to: journal, options: .atomic)
        let handle = try FileHandle(forWritingTo: journal)
        defer { try? handle.close() }
        try handle.synchronize()
    }

    // Only an empty folder or the first writer's intent without any media
    // can be discarded after an unsuccessful start.
    func hasNoOutput() throws -> Bool {
        try requireDirectory()
        let files = try FileManager.default.contentsOfDirectory(atPath: directory.path)
        if files.isEmpty { return true }
        return try files == [journal.lastPathComponent] && expected()?.count == 1
    }

    func inventory(prefixOnly: Bool = false) throws -> (parts: [URL], audio: Bool) {
        try requireDirectory()
        let names = try FileManager.default.contentsOfDirectory(atPath: directory.path)
            .filter { $0.hasPrefix("part-") && $0.hasSuffix(".mp4") }.sorted()
        var parts = [URL]()
        for (index, name) in names.enumerated() {
            let url = part(index)
            guard name == url.lastPathComponent else { break }
            do { try Self.requireRegular(url) }
            catch {
                if !prefixOnly { throw error }
                break
            }
            parts.append(url)
        }
        guard !parts.isEmpty else { throw RecorderIssue("No continuous recording starting at the first part was found.") }
        if prefixOnly { return (parts, false) }
        let entry = try expected()
        guard parts.count == names.count, parts.count == (entry?.count ?? names.count) else {
            throw RecorderIssue("A recording part is missing. Use Recording actions to save the playable beginning separately.")
        }
        return (parts, entry?.audio ?? false)
    }
}
