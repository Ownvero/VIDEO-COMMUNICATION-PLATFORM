import AVFoundation
import Foundation
import SQLite3

struct DiskReserve {
    static let minimum: Int64 = 512 * 1024 * 1024

    static func check(_ url: URL, additional: Int64 = 0) throws {
        let values = try url.resourceValues(forKeys: [.volumeAvailableCapacityKey])
        guard let free = values.volumeAvailableCapacity else {
            throw RecorderIssue("Unable to check free space on this disk.")
        }
        try ensure(free: Int64(free), additional: additional)
    }

    static func ensure(free: Int64, additional: Int64 = 0) throws {
        guard free - additional >= minimum else {
            throw RecorderIssue("Low disk space. Keep 512 MB free in addition to space for your movie. Saved parts stay in the library.")
        }
    }
}

// Do not repair a take that is still being written by a second app process.
final class LibraryLock {
    private let descriptor: Int32
    init(in directory: URL) throws {
        let file = directory.appending(path: ".active")
        let fd = open(file.path, O_CREAT | O_CLOEXEC | O_RDWR | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw RecorderIssue("Unable to lock the recording library.") }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            close(fd)
            throw RecorderIssue("Your recording library is open in another instance of Ownvero.")
        }
        descriptor = fd
    }
    deinit { close(descriptor) }
}

// The catalogue contains local identifiers only. Paths are reconstructed under the app folder.
@MainActor
final class Catalogue {
    let root: URL
    private var db: OpaquePointer?

    init(at root: URL) throws {
        self.root = root
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        guard sqlite3_open(root.appending(path: "library.sqlite3").path, &db) == SQLITE_OK else {
            sqlite3_close(db)
            db = nil
            throw RecorderIssue("Unable to open the local library.")
        }
        sqlite3_busy_timeout(db, 2000)
        try execute("CREATE TABLE IF NOT EXISTS takes(id TEXT PRIMARY KEY, created REAL NOT NULL, duration REAL)")
        try execute("CREATE TABLE IF NOT EXISTS names(id TEXT PRIMARY KEY REFERENCES takes(id), name TEXT NOT NULL)")
    }

    deinit { sqlite3_close(db) }

    private var failure: RecorderIssue {
        RecorderIssue("Library error. " + String(cString: sqlite3_errmsg(db)))
    }

    private func prepare(_ sql: String) throws -> OpaquePointer {
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK, let statement else {
            throw failure
        }
        return statement
    }

    private func execute(_ sql: String, id: UUID? = nil, value: Double? = nil) throws {
        let statement = try prepare(sql)
        defer { sqlite3_finalize(statement) }
        if let id {
            let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
            sqlite3_bind_text(statement, 1, id.uuidString, -1, transient)
        }
        if let value { sqlite3_bind_double(statement, 2, value) }
        guard sqlite3_step(statement) == SQLITE_DONE else { throw failure }
    }

    func list() throws -> [Take] {
        let cursor = try prepare("SELECT t.id, t.created, t.duration, n.name FROM takes t LEFT JOIN names n ON n.id = t.id ORDER BY t.created DESC")
        defer { sqlite3_finalize(cursor) }
        var results: [Take] = []
        while true {
            switch sqlite3_step(cursor) {
            case SQLITE_DONE: return results
            case SQLITE_ROW:
                guard let text = sqlite3_column_text(cursor, 0),
                      let id = UUID(uuidString: String(cString: text)) else { throw failure }
                results.append(Take(id: id,
                                    created: Date(timeIntervalSince1970: sqlite3_column_double(cursor, 1)),
                                    duration: sqlite3_column_type(cursor, 2) == SQLITE_NULL ? nil : sqlite3_column_double(cursor, 2),
                                    directory: root.appending(path: id.uuidString),
                                    customName: sqlite3_column_text(cursor, 3).map { String(cString: $0) }))
            default: throw failure
            }
        }
    }

    func rename(_ take: Take, to text: String) throws {
        let name = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.utf16.count <= 140, !name.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }) else {
            throw RecorderIssue("Choose a name between 1 and 140 characters.")
        }
        let statement = try prepare("INSERT INTO names(id,name) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name")
        defer { sqlite3_finalize(statement) }
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        sqlite3_bind_text(statement, 1, take.id.uuidString, -1, transient)
        sqlite3_bind_text(statement, 2, name, -1, transient)
        guard sqlite3_step(statement) == SQLITE_DONE else { throw failure }
    }

    func begin() throws -> Take {
        try DiskReserve.check(root)
        let id = UUID()
        let take = Take(id: id, created: Date(), duration: nil, directory: root.appending(path: id.uuidString))
        try FileManager.default.createDirectory(at: take.directory, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: 0o700])
        try execute("INSERT INTO takes(id, created) VALUES (?, ?)", id: id, value: take.created.timeIntervalSince1970)
        return take
    }

    // Stage a user-selected file before creating a catalogue entry. Import
    // never renames, modifies or removes the selected original.
    func importMP4(_ source: URL) async throws -> Take {
        guard source.isFileURL, source.pathExtension.lowercased() == "mp4" else {
            throw RecorderIssue("Choose a local MP4 file.")
        }
        let attrs = try source.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard attrs.isRegularFile == true, attrs.isSymbolicLink != true, let size = attrs.fileSize,
              (1...(1 << 30)).contains(size) else {
            throw RecorderIssue("Choose an MP4 file up to 1 GB.")
        }
        try DiskReserve.check(root, additional: Int64(size) * 2)
        let staging = root.appending(path: ".import-\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: staging) }
        try await Task.detached {
            let reader = try FileHandle(forReadingFrom: source)
            defer { try? reader.close() }
            guard let header = try reader.read(upToCount: 12), header.count == 12,
                  header[4..<8].elementsEqual("ftyp".utf8) else {
                throw RecorderIssue("This file is missing an MP4 header.")
            }
            try FileManager.default.copyItem(at: source, to: staging)
        }.value
        let copy = try staging.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard copy.isRegularFile == true, copy.isSymbolicLink != true, copy.fileSize == size else {
            throw RecorderIssue("The selected movie changed during import. Please retry.")
        }
        _ = try await Movie.inspect(staging)
        let take = try begin()
        do {
            try FileManager.default.moveItem(at: staging, to: take.movie)
            try await finish(take)
            let raw = source.deletingPathExtension().lastPathComponent
                .components(separatedBy: .controlCharacters).joined(separator: " ")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            var title = ""
            for character in raw {
                guard title.utf16.count + String(character).utf16.count <= 140 else { break }
                title.append(character)
            }
            if !title.isEmpty { try rename(take, to: title) }
            guard let saved = try list().first(where: { $0.id == take.id }) else { throw failure }
            return saved
        } catch {
            try? discardEmpty(take)
            throw error
        }
    }

    // A failed start before any output exists should not leave an empty entry.
    func discardEmpty(_ take: Take) throws {
        guard try take.hasNoOutput() else { return }
        try FileManager.default.removeItem(at: take.directory)
        try execute("DELETE FROM takes WHERE id = ? AND duration IS NULL", id: take.id)
    }

    func recoverInterrupted() async throws -> Int {
        var failed = 0
        for take in try list() where take.duration == nil {
            do {
                if try take.hasNoOutput() {
                    try discardEmpty(take)
                } else {
                    try await finish(take)
                }
            } catch { failed += 1 }
        }
        return failed
    }

    func finish(_ take: Take) async throws {
        let seconds = try await Movie.join(take)
        try execute("UPDATE takes SET duration = ?2 WHERE id = ?1", id: take.id, value: seconds)
    }
}

enum Movie {
    static func inspect(_ url: URL, audioRequired: Bool = false) async throws -> Double {
        try Take.requireRegular(url)
        let asset = AVURLAsset(url: url, options: [
            AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue
        ])
        let duration = try await asset.load(.duration).seconds
        guard duration.isFinite, duration > 0, try await asset.load(.isPlayable),
              try await !asset.loadTracks(withMediaType: .video).isEmpty else {
            throw RecorderIssue("The video is incomplete. Show it in Finder to inspect any saved parts.")
        }
        if audioRequired {
            guard let track = try await asset.loadTracks(withMediaType: .audio).first,
                  try await track.load(.timeRange).duration.seconds > 0 else {
                throw RecorderIssue("A requested audio track is missing. Review the saved parts in Finder.")
            }
        }
        let decoder = AVAssetImageGenerator(asset: asset)
        decoder.maximumSize = CGSize(width: 96, height: 96)
        _ = try await decoder.image(at: .zero)
        return duration
    }

    // Handle crashes between exporting, committing the final filename and updating SQLite.
    // Never silently skip an unreadable part. Retain all originals if any validation fails.
    static func join(_ take: Take) async throws -> Double {
        try take.requireDirectory()
        if FileManager.default.fileExists(atPath: take.movie.path) {
            return try await inspect(take.movie, audioRequired: take.audioRequired())
        }
        let input = try take.inventory()
        return try await assemble(input.parts, destination: take.movie, audioRequired: input.audio, keepParts: false)
    }

    // User-requested salvage never commits a partial take to the library.
    // Copy only the uninterrupted, playable prefix and preserve the originals.
    static func saveBeginning(_ take: Take, to destination: URL) async throws -> Double {
        let folder = destination.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL
        guard destination.isFileURL, destination.pathExtension.lowercased() == "mp4",
              folder.path != take.directory.resolvingSymlinksInPath().standardizedFileURL.path,
              !FileManager.default.fileExists(atPath: destination.path) else {
            throw RecorderIssue("Choose a new MP4 filename outside this recording's folder.")
        }
        var usable = [URL]()
        for url in try take.inventory(prefixOnly: true).parts {
            do { _ = try await inspect(url) }
            catch { break }
            usable.append(url)
        }
        return try await assemble(usable, destination: destination, audioRequired: false, keepParts: true)
    }

    private static func assemble(_ parts: [URL], destination: URL, audioRequired: Bool, keepParts: Bool) async throws -> Double {
        let files = FileManager.default
        let folder = destination.deletingLastPathComponent()
        guard let first = parts.first else { throw RecorderIssue("No playable beginning was found. Original parts were kept.") }
        let staging = folder.appending(path: ".render-\(UUID().uuidString).mp4")
        defer { try? files.removeItem(at: staging) }
        if parts.count == 1 {
            let duration = try await inspect(first, audioRequired: audioRequired)
            if keepParts {
                let bytes = try first.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                try DiskReserve.check(folder, additional: Int64(bytes))
                try files.copyItem(at: first, to: staging)
                _ = try await inspect(staging)
                try files.moveItem(at: staging, to: destination)
            } else {
                try files.moveItem(at: first, to: destination)
            }
            return duration
        }

        let totalBytes = try parts.reduce(Int64(0)) { total, url in
            total + Int64(try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0)
        }
        try DiskReserve.check(folder, additional: totalBytes)
        let timeline = AVMutableComposition()
        var position = CMTime.zero
        var expectedAudioTracks = 0
        for url in parts {
            _ = try await inspect(url, audioRequired: audioRequired)
            let asset = AVURLAsset(url: url, options: [
                AVURLAssetPreferPreciseDurationAndTimingKey: true,
                AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue
            ])
            let duration = try await asset.load(.duration)
            let audio = try await asset.loadTracks(withMediaType: .audio)
            expectedAudioTracks = max(expectedAudioTracks, audio.count)
            try await timeline.insertTimeRange(CMTimeRange(start: .zero, duration: duration), of: asset, at: position)
            position = position + duration
        }
        guard let export = AVAssetExportSession(asset: timeline, presetName: AVAssetExportPresetPassthrough) else {
            throw RecorderIssue("Cannot join these videos. All parts are available in Finder.")
        }
        try await export.export(to: staging, as: .mp4)
        let actual = try await inspect(staging, audioRequired: audioRequired)
        guard abs(actual - position.seconds) < 0.15 else {
            throw RecorderIssue("The export duration check failed. Original parts were kept.")
        }
        let result = AVURLAsset(url: staging)
        guard try await result.loadTracks(withMediaType: .audio).count >= expectedAudioTracks else {
            throw RecorderIssue("Some audio tracks were missing after export. Original parts were kept.")
        }
        try files.moveItem(at: staging, to: destination)
        if !keepParts {
            for part in parts { try? files.removeItem(at: part) }
        }
        return actual
    }
}
