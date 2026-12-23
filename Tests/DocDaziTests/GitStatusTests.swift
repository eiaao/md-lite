import Foundation
import XCTest
@testable import DocDazi

final class GitStatusTests: XCTestCase {
    private let base = "/repo/docs"
    private func url(_ relative: String) -> URL { URL(fileURLWithPath: base + "/" + relative) }

    func testParsesPorcelainRelativeToWorkingFolder() {
        // Real `git status --porcelain=v1 -z --ignored -- .` output, run in the `docs/` subfolder of a repository.
        let output = [" M docs/a/b/f.md", "R  docs/kept.md", "docs/keep.md", "A  docs/staged.md", "?? docs/newdir/",
                      "!! docs/dist/", "UU docs/merge.md", " D docs/gone.md", "MM docs/both.md", ""].joined(separator: "\0")
        let git = GitStatus.parse(output, prefix: "docs/", base: base)

        XCTAssertEqual(git.state(of: url("a/b/f.md")), .modified)
        XCTAssertEqual(git.state(of: url("kept.md")), .modified)
        XCTAssertNil(git.state(of: url("keep.md")), "the original path of a rename is not a record")
        XCTAssertEqual(git.state(of: url("staged.md")), .added)
        XCTAssertEqual(git.state(of: url("merge.md")), .conflicted)
        XCTAssertEqual(git.state(of: url("both.md")), .modified)
        XCTAssertNil(git.state(of: url("gone.md")))
        XCTAssertNil(git.state(of: url("a/b/clean.md")))

        // Untracked and ignored folders cover everything inside them.
        XCTAssertEqual(git.state(of: url("newdir")), .untracked)
        XCTAssertEqual(git.state(of: url("newdir/deep/n.md")), .untracked)
        XCTAssertEqual(git.state(of: url("dist")), .ignored)
        XCTAssertEqual(git.state(of: url("dist/app/o.md")), .ignored)
        XCTAssertNil(git.state(of: url("a")))

        XCTAssertEqual(git.dirtyFolders, ["a", "a/b", "newdir"])
        XCTAssertTrue(git.containsChanges(url("a")))
        XCTAssertFalse(git.containsChanges(url("dist")))
        XCTAssertNil(git.state(of: URL(fileURLWithPath: "/repo/other.md")))
    }

    func testRepositoryRootHasNoPrefixAndCleanTreeHasNoEntries() {
        let git = GitStatus.parse("?? notes.md\0", prefix: "", base: base)
        XCTAssertEqual(git.state(of: url("notes.md")), .untracked)
        XCTAssertTrue(git.dirtyFolders.isEmpty)
        XCTAssertTrue(GitStatus.parse("", prefix: "", base: base).entries.isEmpty)
    }

    func testWorktreeRenameConsumesOriginalPath() {
        // `git add -N` plus a move reports the rename in the second column, followed by a one-letter original path.
        let git = GitStatus.parse(" R docs/b.md\0a\0 M docs/next.md\0", prefix: "docs/", base: base)
        XCTAssertEqual(git.state(of: url("b.md")), .modified)
        XCTAssertEqual(git.state(of: url("next.md")), .modified)
        XCTAssertEqual(git.entries.count, 2)
    }

    func testPackagesShownAsFilesUseTheirFolderRecord() {
        let git = GitStatus.parse("?? docs/Report.pages/\0", prefix: "docs/", base: base)
        XCTAssertEqual(git.state(of: url("Report.pages")), .untracked)
    }

    func testFoldersInsideAnUntrackedFolderShowChanges() {
        let git = GitStatus.parse("?? docs/Snippets/\0", prefix: "docs/", base: base)
        XCTAssertTrue(git.containsChanges(url("Snippets/Parsing")))
        XCTAssertFalse(GitStatus.parse("!! docs/dist/\0", prefix: "docs/", base: base).containsChanges(url("dist/app")))
    }

    func testIntentToAddCountsAsAdded() {
        let git = GitStatus.parse(" A docs/note.md\0", prefix: "docs/", base: base)
        XCTAssertEqual(git.state(of: url("note.md")), .added)
    }

    func testTrackedPackageWithInnerChangesIsModified() {
        // A package is a file row in the tree, but git reports the file changed inside it.
        let git = GitStatus.parse(" M docs/Report.pages/index.xml\0", prefix: "docs/", base: base)
        XCTAssertEqual(git.fileRowState(of: url("Report.pages")), .modified)
        XCTAssertEqual(git.fileRowState(of: url("other.md")), nil)
    }

    func testWorkingFolderThatIsItselfUntrackedOrIgnored() {
        // Run inside an untracked `docs/`, git reports only the folder itself.
        let untracked = GitStatus.parse("?? docs/\0", prefix: "docs/", base: base)
        XCTAssertEqual(untracked.state(of: url("notes.md")), .untracked)
        XCTAssertEqual(untracked.state(of: url("a/b.md")), .untracked)
        let ignored = GitStatus.parse("!! docs/\0", prefix: "docs/", base: base)
        XCTAssertEqual(ignored.state(of: url("a")), .ignored)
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

        // A user setting must not hide untracked files.
        try git("config", "status.showUntrackedFiles", "no")

        // Open the folder through a symlink, as the tree lists children under their real path.
        let link = root.appendingPathComponent("link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: repo)
        let status = try XCTUnwrap(GitStatus.load(at: link.appendingPathComponent("sub")))
        let listed = try FileManager.default.contentsOfDirectory(at: link.appendingPathComponent("sub"), includingPropertiesForKeys: nil)
        let byName = Dictionary(uniqueKeysWithValues: listed.map { ($0.lastPathComponent, $0) })
        XCTAssertEqual(status.state(of: try XCTUnwrap(byName["tracked.md"])), .modified)
        XCTAssertEqual(status.state(of: try XCTUnwrap(byName["new.md"])), .untracked)
    }
}
