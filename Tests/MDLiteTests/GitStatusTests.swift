import Foundation
import XCTest
@testable import MDLite

final class GitStatusTests: XCTestCase {
    private let base = "/repo/docs"
    private func url(_ relative: String) -> URL { URL(fileURLWithPath: base + "/" + relative) }

    func testParsesPorcelainRelativeToWorkingFolder() {
        // Real `git status --porcelain=v1 -z --ignored -- .` output, run in the `docs/` subfolder of a repository.
        let output = [" M docs/a/b/f.md", "R  docs/kept.md", "docs/keep.md", "A  docs/staged.md", "?? docs/newdir/",
                      "!! docs/dist/", "UU docs/merge.md", " D docs/gone.md", "MM docs/both.md", ""].joined(separator: "\0")
        let git = GitStatus.parse(output, prefix: "docs/", base: base)

        XCTAssertEqual(git.state(of: url("a/b/f.md"), isDirectory: false), .modified)
        XCTAssertEqual(git.state(of: url("kept.md"), isDirectory: false), .modified)
        XCTAssertNil(git.state(of: url("keep.md"), isDirectory: false), "the original path of a rename is not a record")
        XCTAssertEqual(git.state(of: url("staged.md"), isDirectory: false), .added)
        XCTAssertEqual(git.state(of: url("merge.md"), isDirectory: false), .conflicted)
        XCTAssertEqual(git.state(of: url("both.md"), isDirectory: false), .modified)
        XCTAssertNil(git.state(of: url("gone.md"), isDirectory: false))
        XCTAssertNil(git.state(of: url("a/b/clean.md"), isDirectory: false))

        // Untracked and ignored folders cover everything inside them.
        XCTAssertEqual(git.state(of: url("newdir"), isDirectory: true), .untracked)
        XCTAssertEqual(git.state(of: url("newdir/deep/n.md"), isDirectory: false), .untracked)
        XCTAssertEqual(git.state(of: url("dist"), isDirectory: true), .ignored)
        XCTAssertEqual(git.state(of: url("dist/app/o.md"), isDirectory: false), .ignored)
        XCTAssertNil(git.state(of: url("a"), isDirectory: true))

        XCTAssertEqual(git.dirtyFolders, ["a", "a/b", "newdir"])
        XCTAssertTrue(git.containsChanges(url("a")))
        XCTAssertFalse(git.containsChanges(url("dist")))
        XCTAssertNil(git.state(of: URL(fileURLWithPath: "/repo/other.md"), isDirectory: false))
    }

    func testRepositoryRootHasNoPrefixAndCleanTreeHasNoEntries() {
        let git = GitStatus.parse("?? notes.md\0", prefix: "", base: base)
        XCTAssertEqual(git.state(of: url("notes.md"), isDirectory: false), .untracked)
        XCTAssertTrue(git.dirtyFolders.isEmpty)
        XCTAssertTrue(GitStatus.parse("", prefix: "", base: base).entries.isEmpty)
    }

    func testWorkingFolderThatIsItselfUntrackedOrIgnored() {
        // Run inside an untracked `docs/`, git reports only the folder itself.
        let untracked = GitStatus.parse("?? docs/\0", prefix: "docs/", base: base)
        XCTAssertEqual(untracked.state(of: url("notes.md"), isDirectory: false), .untracked)
        XCTAssertEqual(untracked.state(of: url("a/b.md"), isDirectory: false), .untracked)
        let ignored = GitStatus.parse("!! docs/\0", prefix: "docs/", base: base)
        XCTAssertEqual(ignored.state(of: url("a"), isDirectory: true), .ignored)
    }

    func testLoadsRealRepositoryAndSkipsPlainFolders() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let plain = root.appendingPathComponent("plain"), repo = root.appendingPathComponent("repo")
        try FileManager.default.createDirectory(at: plain, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: repo.appendingPathComponent("sub"), withIntermediateDirectories: true)
        XCTAssertNil(GitStatus.load(at: plain))

        func git(_ args: String...) throws {
            let task = Process()
            task.executableURL = URL(fileURLWithPath: "/usr/bin/git")
            task.arguments = ["-C", repo.path, "-c", "user.name=t", "-c", "user.email=t@t"] + args
            try task.run(); task.waitUntilExit()
            XCTAssertEqual(task.terminationStatus, 0, args.joined(separator: " "))
        }
        try git("init", "-q")
        try "a".write(to: repo.appendingPathComponent("sub/tracked.md"), atomically: true, encoding: .utf8)
        try git("add", ".")
        try git("commit", "-qm", "init")
        try "b".write(to: repo.appendingPathComponent("sub/tracked.md"), atomically: true, encoding: .utf8)
        try "c".write(to: repo.appendingPathComponent("sub/new.md"), atomically: true, encoding: .utf8)

        let sub = repo.appendingPathComponent("sub")
        let status = try XCTUnwrap(GitStatus.load(at: sub))
        XCTAssertEqual(status.state(of: sub.appendingPathComponent("tracked.md"), isDirectory: false), .modified)
        XCTAssertEqual(status.state(of: sub.appendingPathComponent("new.md"), isDirectory: false), .untracked)
    }
}
