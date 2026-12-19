import Foundation
import XCTest
@testable import MDLite

final class WorkspaceFilterTests: XCTestCase {
    private func makeProject() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        for folder in ["assets", ".claude-plugin", "build", "empty"] {
            try FileManager.default.createDirectory(at: root.appendingPathComponent(folder), withIntermediateDirectories: true)
        }
        addTeardownBlock { try FileManager.default.removeItem(at: root) }
        for name in ["readme.md", "assets/image.png", "notes", ".gitignore", ".claude-plugin/plugin.json",
                     ".claude-plugin/manual.pdf", "build/notes.md", "sl"] {
            try Data("fixture".utf8).write(to: root.appendingPathComponent(name))
        }
        try Data("#!/usr/bin/env bash\necho \"你好\"\n".utf8).write(to: root.appendingPathComponent("sl"))
        try Data([0xcf, 0xfa, 0xed, 0xfe, 0, 1]).write(to: root.appendingPathComponent("native"))
        for name in ["sl", "native"] {
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: root.appendingPathComponent(name).path)
        }
        return root
    }

    func testFileTypesAndHiddenItemsAreIndependent() throws {
        let root = try makeProject()
        func names(all: Bool, hidden: Bool) -> Set<String> {
            let tree = WorkspaceScanner.scan(root, filter: WorkspaceFilter(allFiles: all, showHidden: hidden))
            return Set(tree.flatMap { [$0.name] + ($0.children ?? []).map(\.name) })
        }
        let normal: Set<String> = ["readme.md", "notes", "sl"]
        let hidden: Set<String> = [".gitignore", ".claude-plugin", "plugin.json"]
        let extra: Set<String> = ["assets", "image.png", "build", "notes.md", "native", "empty"]
        XCTAssertEqual(names(all: false, hidden: false), normal)
        XCTAssertEqual(names(all: false, hidden: true), normal.union(hidden))
        XCTAssertEqual(names(all: true, hidden: false), normal.union(extra))
        XCTAssertEqual(names(all: true, hidden: true), normal.union(extra).union(hidden).union(["manual.pdf"]))
    }

    func testFileNameSearchIncludesExternalDocumentsButTextSearchDoesNot() throws {
        let root = try makeProject()
        let tree = WorkspaceScanner.scan(root, filter: WorkspaceFilter(allFiles: true, showHidden: true))
        let pdf = try XCTUnwrap(WorkspaceFileSearch.matches("plugin/manual", in: tree).first)
        XCTAssertEqual(pdf.file.openAction, .system)
        XCTAssertEqual(WorkspaceFileSearch.matches("sl", in: tree).first?.file.openAction, .reader)
        XCTAssertEqual(WorkspaceFileSearch.matches("native", in: tree).first?.file.openAction, .finder)
        XCTAssertEqual(WorkspaceFileSearch.matches(".gitignore", in: tree).first?.file.openAction, .reader)
        XCTAssertEqual(Set(FolderSearch.files(in: tree).map(\.lastPathComponent)),
                       ["readme.md", "notes.md", "plugin.json", ".gitignore", "sl", "notes"])
    }

    func testDocumentPackagesOpenExternallyAndApplicationsAreOnlyRevealed() throws {
        let root = try makeProject()
        for name in ["draft.pages", "sample.app"] {
            let bundle = root.appendingPathComponent(name, isDirectory: true)
            try FileManager.default.createDirectory(at: bundle, withIntermediateDirectories: true)
            try Data().write(to: bundle.appendingPathComponent("internal.txt"))
        }
        let tree = WorkspaceScanner.scan(root, filter: WorkspaceFilter(allFiles: true))
        XCTAssertEqual(tree.first { $0.name == "draft.pages" }?.openAction, .system)
        XCTAssertEqual(tree.first { $0.name == "sample.app" }?.openAction, .finder)
        XCTAssertTrue(WorkspaceFileSearch.matches("internal.txt", in: tree).isEmpty)
    }

    func testGeneratedFoldersDoNotCrowdOutProjectFiles() throws {
        let root = try makeProject()
        for index in 0..<4001 {
            try Data().write(to: root.appendingPathComponent("build/\(index).md"))
        }
        let tree = WorkspaceScanner.scan(root, filter: WorkspaceFilter(allFiles: true))
        XCTAssertTrue(tree.contains { $0.name == "readme.md" })
        XCTAssertEqual(tree.first { $0.name == "build" }?.children?.count, 4002)
        XCTAssertEqual(WorkspaceFileSearch.matches("build/4000.md", in: tree).count, 1)
    }

    func testDeepProjectWithDirectorySymlinkIsVisitedOnce() throws {
        let root = try makeProject()
        let nested = (1...18).reduce(root) { $0.appendingPathComponent("dir\($1)", isDirectory: true) }
        try FileManager.default.createDirectory(at: nested, withIntermediateDirectories: true)
        try Data("hello".utf8).write(to: nested.appendingPathComponent("deep.md"))
        try FileManager.default.createSymbolicLink(at: nested.appendingPathComponent("parent"), withDestinationURL: root)
        for mode in [false, true] {
            let tree = WorkspaceScanner.scan(root, filter: WorkspaceFilter(allFiles: mode))
            XCTAssertEqual(WorkspaceFileSearch.matches("deep.md", in: tree).count, 1)
        }
    }
}
