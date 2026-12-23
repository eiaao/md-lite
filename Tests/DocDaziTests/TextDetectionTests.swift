import AppKit
import XCTest
@testable import DocDazi

final class TextDetectionTests: XCTestCase {
    private func directory() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try FileManager.default.removeItem(at: root) }
        return root
    }

    @MainActor
    func testScriptContentDeterminesHighlightingAcrossOpenAndReload() throws {
        let url = try directory().appendingPathComponent("sl")
        let script = "#!/usr/bin/env bash\nset -eu\necho \"hello\"\n"
        try Data(script.utf8).write(to: url)
        let store = ReaderStore()
        store.open(url)
        XCTAssertEqual(store.kind, .code(language: "shell"))
        XCTAssertFalse(store.isShellScript, "Inferring syntax must not grant the Run action")
        let output = store.rendered.text
        let index = (output.string as NSString).range(of: "echo").location
        XCTAssertNotEqual(index, NSNotFound)
        if index != NSNotFound {
            XCTAssertEqual(output.attribute(.foregroundColor, at: index, effectiveRange: nil) as? NSColor, MDColors.keyword)
        }
        try Data("#!/usr/bin/env -S python3 -u\nprint('ok')".utf8).write(to: url)
        store.reload()
        XCTAssertEqual(store.kind, .code(language: "python"))
        try Data("普通文本，保留原样。".utf8).write(to: url)
        store.reload()
        XCTAssertEqual(store.kind, .text)
        XCTAssertEqual(store.rendered.text.string, "普通文本，保留原样。")
    }

    @MainActor
    func testUnrecognizedFilesUseContentAndPlainTextFallback() throws {
        let root = try directory()
        let store = ReaderStore()
        let samples: [(String, String, DocumentKind)] = [
            ("tool", "#!/bin/zsh -e\necho ok", .code(language: "shell")),
            ("app.custom", "#!/usr/bin/env node\nconsole.log(1)", .code(language: "javascript")),
            ("data.unknown", "  {\"ok\": true}\n", .code(language: "json")),
            ("page", "<!DOCTYPE html><html></html>", .code(language: "html")),
            ("sample", "def main():\n    print(123)\n", .code(language: "python")),
            ("task", "set -euo pipefail\necho \"$HOME\"", .code(language: "shell")),
            ("ruby-tool", "#!/usr/bin/ruby3.2\nputs :ok", .code(language: "ruby")),
            ("wrapper", "#!/usr/bin/env custom\nfrom pathlib import Path\n", .code(language: "python")),
            ("config", "name: script\nverbose: true\n", .code(language: "yaml")),
            ("settings", "[local]\nvalue=123", .code(language: "ini")),
            ("query", "SELECT name FROM docs", .code(language: "sql")),
            ("note", "欢迎使用\n# 这只是普通文字\n", .text),
            ("empty", "", .text),
            ("doc.md", "#!/bin/bash\necho hello", .markdown)
        ]
        for (name, content, kind) in samples {
            let file = root.appendingPathComponent(name)
            try Data(content.utf8).write(to: file)
            store.open(file)
            XCTAssertEqual(store.kind, kind, name)
            XCTAssertEqual(store.source, content)
        }
        XCTAssertEqual(FolderSearch.files(in: WorkspaceScanner.scan(root)).count, samples.count)
    }

    func testUTF8CharacterAcrossProbeBoundary() throws {
        let root = try directory()
        let content = String(repeating: "a", count: Int(getpagesize()) - 1) + "汉字"
        try Data(content.utf8).write(to: root.appendingPathComponent("说明.custom"))
        XCTAssertEqual(WorkspaceScanner.scan(root).map(\.name), ["说明.custom"])
    }

    @MainActor
    func testExecutableScriptStaysExecutableAfterSavingText() throws {
        let file = try directory().appendingPathComponent("example")
        try Data("#!/bin/sh\necho original".utf8).write(to: file)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: file.path)
        let store = ReaderStore()
        store.open(file)
        XCTAssertEqual(store.kind, .code(language: "shell"))
        store.editorDidChange("#!/bin/sh\necho revised")
        XCTAssertTrue(store.save())
        XCTAssertTrue(FileManager.default.isExecutableFile(atPath: file.path))
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), store.source)
    }

    @MainActor
    func testTextPrefixDoesNotLetLaterBinaryDataThrough() throws {
        let file = try directory().appendingPathComponent("data")
        let prefix = "not-a-real-document" + String(repeating: "a", count: Int(getpagesize()) + 5)
        try Data((prefix + "\u{0}").utf8).write(to: file)
        let store = ReaderStore()
        store.open(file)
        XCTAssertNil(store.fileURL)
        XCTAssertNotNil(store.error)
        XCTAssertTrue(FolderSearch.search("not-a-real-document", in: [file]).isEmpty)
    }

    @MainActor
    func testBinaryContentIsNeverDisplayedAsText() throws {
        let root = try directory()
        let file = root.appendingPathComponent("unknown")
        try Data("hello\u{0}world".utf8).write(to: file)
        let store = ReaderStore()
        store.open(file)
        XCTAssertNil(store.fileURL)
        XCTAssertNotNil(store.error)
        XCTAssertTrue(WorkspaceScanner.scan(root).isEmpty)
        XCTAssertEqual(WorkspaceScanner.scan(root, filter: WorkspaceFilter(allFiles: true)).first?.openAction, .system)
    }
}
