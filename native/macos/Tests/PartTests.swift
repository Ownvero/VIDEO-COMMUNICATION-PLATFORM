import Foundation

@main
struct PartTests {
    static func require(_ condition: Bool, _ description: String) throws {
        if !condition { throw RecorderIssue("Failed " + description) }
    }

    static func rejected(_ description: String, _ action: () throws -> Void) throws {
        do { try action() }
        catch { return }
        throw RecorderIssue("Accepted " + description)
    }

    static func main() throws {
        let files = FileManager.default
        let base = files.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? files.removeItem(at: base) }
        let folder = base.appending(path: "capture")
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        let take = Take(id: UUID(), created: Date(), duration: nil, directory: folder)
        let source = URL(fileURLWithPath: "../../tests/native-fixture.mp4")
        try require(try take.hasNoOutput(), "empty folder")
        try take.expectPart(0, audio: true)
        try require(try take.hasNoOutput(), "failed first writer")
        try rejected("duplicate writer") { try take.expectPart(0, audio: true) }
        try files.copyItem(at: source, to: take.part(0))
        try require(try !take.hasNoOutput(), "first part retained")
        try rejected("skipped part") { try take.expectPart(2, audio: true) }
        try rejected("changed audio intent") { try take.expectPart(1, audio: false) }
        try take.expectPart(1, audio: true)
        try rejected("missing last part") { _ = try take.inventory() }
        try require(try take.inventory(prefixOnly: true).parts == [take.part(0)], "salvage prefix")
        try files.copyItem(at: source, to: take.part(1))
        let restored = try take.inventory()
        try require(restored.parts == [take.part(0), take.part(1)] && restored.audio, "ordered recovery")
        print("PASS  start, pause, restart, audio intent, missing tail and salvage prefix")

        try files.moveItem(at: take.part(1), to: take.part(2))
        try rejected("missing middle part") { _ = try take.inventory() }
        try files.createSymbolicLink(at: take.part(1), withDestinationURL: source)
        try rejected("linked part") { _ = try take.inventory() }
        try require(try take.inventory(prefixOnly: true).parts.count == 1, "no linked part in copy")
        try files.removeItem(at: take.part(1))
        try files.moveItem(at: take.part(2), to: take.part(1))
        let journal = folder.appending(path: ".parts.json")
        try Data("broken".utf8).write(to: journal)
        try rejected("corrupt journal") { _ = try take.inventory() }
        try require(try take.inventory(prefixOnly: true).parts.count == 2, "damaged journal salvage")
        try files.removeItem(at: journal)
        try require(try take.inventory().parts.count == 2, "legacy recovery")
        try require(try Data(contentsOf: source) == Data(contentsOf: take.part(0)), "original bytes")
        print("PASS  missing middle, linked file, corrupt journal, legacy library and original bytes")
    }
}
