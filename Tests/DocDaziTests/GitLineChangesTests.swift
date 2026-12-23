import Foundation
import XCTest
@testable import DocDazi

/// A throwaway folder, optionally a Git repository, removed by the caller.
private func scratchFolder(git: Bool = false) throws -> URL {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    if git { _ = try GitStatus.run("/usr/bin/git", ["-C", folder.path, "init", "-q"]) }
    return folder
}

private func compare(_ base: String, _ current: String) -> [LineChange]? {
    GitLines.changes(base: Data(base.utf8), current: .text(current))
}

final class GitLineDiffTests: XCTestCase {
    func testParsesHunkHeaders() {
        // Removed and added lines keep their CR; the header after one still starts a line.
        let output = Data("diff --git a/base b/-\n@@ -2,0 +3 @@ B\n+NEW\r\n@@ -3 +3,0 @@ C\n-gone\r\n@@ -5,2 +5,3 @@\n@@ -0,0 +1 @@\n@@ -1 +0,0 @@\n".utf8)
        XCTAssertEqual(LineDiff.parse(output), [
            LineChange(kind: .added, lines: 2..<3),
            // Git numbers an empty range by the line before it: the deletion sits before current line 3 (index 3).
            LineChange(kind: .deleted, lines: 3..<3),
            LineChange(kind: .modified, lines: 4..<7),
            LineChange(kind: .added, lines: 0..<1),
            LineChange(kind: .deleted, lines: 0..<0),
        ])
    }

    func testRealGitMarksAddedModifiedAndDeletedLines() {
        XCTAssertEqual(compare("one\ntwo\nthree\nfour\nfive\nsix\n", "one\nnew\ntwo\nTHREE\nfour\nsix\n"), [
            LineChange(kind: .added, lines: 1..<2),
            LineChange(kind: .modified, lines: 3..<4),
            LineChange(kind: .deleted, lines: 5..<5),
        ])
        XCTAssertEqual(compare("", "A"), [LineChange(kind: .added, lines: 0..<1)])
        XCTAssertEqual(compare("a\nb\n", "a\nb\n"), [])
    }

    /// Changes without meaning are left out: line-end whitespace, line endings, a final newline, blank lines.
    /// Indentation still counts, since it means something in YAML or Python.
    func testWhitespaceOnlyChangesAreLeftOut() {
        XCTAssertEqual(compare("a\nb\n", "a  \nb\n"), [])
        XCTAssertEqual(compare("a\nb\n", "a\r\nb\r\n"), [])
        XCTAssertEqual(compare("a\r\nb\r\n", "a\nb\r\n"), [])
        XCTAssertEqual(compare("a\nb\n", "a\nb"), [])
        XCTAssertEqual(compare("a\n\nb\n", "a\n\n\n\nb\n"), [])
        XCTAssertEqual(compare("a\n\n\nb\n", "a\n\nb\n"), [])
        XCTAssertEqual(compare("a\n  b\n", "a\n    b\n"), [LineChange(kind: .modified, lines: 1..<2)])
        // Text that looks the same but differs in bytes (é precomposed and decomposed) is a change.
        XCTAssertEqual(compare("caf\u{E9}\n", "cafe\u{301}\n"), [LineChange(kind: .modified, lines: 0..<1)])
        // A NUL byte does not turn the comparison into "binary files differ".
        XCTAssertEqual(compare("a\0b\nc\n", "a\0b\nC\n"), [LineChange(kind: .modified, lines: 1..<2)])
    }

    /// Thousands of scattered edits in a long file are each marked where they are.
    func testManyScatteredEditsInALongFile() throws {
        let base = (0..<100_000).map { "line \($0)" }
        var current = base
        for index in stride(from: 7, to: 100_000, by: 33) { current[index] += " changed" }
        let start = Date()
        let changes = try XCTUnwrap(compare(base.joined(separator: "\n") + "\n", current.joined(separator: "\n") + "\n"))
        XCTAssertEqual(changes, stride(from: 7, to: 100_000, by: 33).map { LineChange(kind: .modified, lines: $0..<($0 + 1)) })
        XCTAssertLessThan(Date().timeIntervalSince(start), 0.1)
    }

    /// The user's environment and global configuration cannot change what is compared or start other programs.
    func testUserConfigurationCannotChangeTheOutput() throws {
        let folder = try scratchFolder()
        defer { try? FileManager.default.removeItem(at: folder) }
        let attributes = folder.appendingPathComponent("attributes")
        try "* filter=example\n".write(to: attributes, atomically: true, encoding: .utf8)
        let config = folder.appendingPathComponent("gitconfig")
        try """
        [core]
            attributesFile = \(attributes.path)
        [filter "example"]
            clean = false
            required = true
        [diff]
            orderFile = relative-order
            interHunkContext = 5
        """.write(to: config, atomically: true, encoding: .utf8)
        setenv("GIT_CONFIG_GLOBAL", config.path, 1)
        setenv("GIT_DIFF_OPTS", "--unified=2", 1)
        defer { unsetenv("GIT_CONFIG_GLOBAL"); unsetenv("GIT_DIFF_OPTS") }
        XCTAssertEqual(compare("A\nB\nC\nD\nE\n", "A\nB\nNEW\nC\nD\nE\n"), [LineChange(kind: .added, lines: 2..<3)])
        XCTAssertEqual(compare("a\n1\n2\nb\n", "A\n1\n2\nB\n"), [LineChange(kind: .modified, lines: 0..<1), LineChange(kind: .modified, lines: 3..<4)])
    }

    func testStagedContentComesFromTheIndexWithoutStartingTheFileSystemMonitor() throws {
        let folder = try scratchFolder(git: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let tracked = folder.appendingPathComponent("note.md")
        try "staged\n".write(to: tracked, atomically: true, encoding: .utf8)
        _ = try GitStatus.run("/usr/bin/git", ["-C", folder.path, "add", "note.md"])
        try "edited\n".write(to: tracked, atomically: true, encoding: .utf8)
        try "x".write(to: folder.appendingPathComponent("loose.md"), atomically: true, encoding: .utf8)
        // A monitor the repository names: plain git starts it, the marks must not.
        let marker = folder.appendingPathComponent("monitor-ran")
        let monitor = folder.appendingPathComponent("monitor.sh")
        try "#!/bin/sh\ntouch '\(marker.path)'\nexit 1\n".write(to: monitor, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: monitor.path)
        _ = try GitStatus.run("/usr/bin/git", ["-C", folder.path, "config", "core.fsmonitor", monitor.path])

        XCTAssertEqual(GitLines.stagedContent(of: tracked), Data("staged\n".utf8))
        XCTAssertTrue(GitLines.isTracked(tracked))
        XCTAssertNil(GitLines.stagedContent(of: folder.appendingPathComponent("loose.md")))
        XCTAssertFalse(GitLines.isTracked(folder.appendingPathComponent("loose.md")))
        XCTAssertNotNil(GitStatus.load(at: folder))
        XCTAssertFalse(FileManager.default.fileExists(atPath: marker.path))
        _ = try GitStatus.run("/usr/bin/git", ["-C", folder.path, "status"])
        XCTAssertTrue(FileManager.default.fileExists(atPath: marker.path), "the check above would have seen the monitor run")
    }

    func testTextLinesPlaceChangesInUTF16() {
        let lines = TextLines("😀a\nbc\n")
        XCTAssertEqual(lines.count, 2)
        XCTAssertEqual(lines.characters(of: LineChange(kind: .modified, lines: 0..<1)), NSRange(location: 0, length: 3))
        XCTAssertEqual(lines.characters(of: LineChange(kind: .added, lines: 1..<2)), NSRange(location: 4, length: 2))
        XCTAssertEqual(lines.characters(of: LineChange(kind: .deleted, lines: 2..<2)), NSRange(location: 7, length: 0))
        // Each empty line is its newline, so two added blank lines are both covered.
        XCTAssertEqual(TextLines("A\n\n\nB\n").characters(of: LineChange(kind: .added, lines: 1..<3)), NSRange(location: 2, length: 2))
        XCTAssertEqual(TextLines("").count, 0)
    }

    func testAtMostTwoGitCommandsRunAtOnce() async {
        let queue = GitLineQueue(limit: 2)
        let counter = Counter()
        await withTaskGroup(of: Void.self) { group in
            for _ in 0..<6 {
                group.addTask {
                    await queue.acquire()
                    await counter.enter()
                    try? await Task.sleep(nanoseconds: 20_000_000)
                    await counter.leave()
                    await queue.release()
                }
            }
        }
        let peak = await counter.peak
        XCTAssertEqual(peak, 2)
    }

    private actor Counter {
        private var now = 0
        private(set) var peak = 0
        func enter() { now += 1; peak = max(peak, now) }
        func leave() { now -= 1 }
    }
}

final class GitBlockMarksTests: XCTestCase {
    /// Renders `current` as the reading view does and marks the blocks git finds changed against `base`.
    private func marks(_ base: String, _ current: String) throws -> (marks: [LineMark], text: NSString) {
        let rendered = MarkdownRenderer().render(current)
        let changes = try XCTUnwrap(compare(base, current))
        return (LineDiff.blockMarks(changes, lines: TextLines(current), blocks: rendered.blocks, renderedLength: rendered.text.length),
                rendered.text.string as NSString)
    }

    private func shown(_ result: (marks: [LineMark], text: NSString)) -> [String] {
        result.marks.map { mark in
            let text = mark.kind == .deleted ? String(result.text.substring(from: mark.range.location).prefix(4)) : result.text.substring(with: mark.range)
            return "\(mark.kind):" + text.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    func testAChangedLineMarksItsWholeParagraph() throws {
        XCTAssertEqual(shown(try marks("# Title\n\nOne line\nsecond line\n\nOther\n", "# Title\n\nOne line\nsecond LINE\n\nOther\n")),
                       ["modified:One line second LINE"])
    }

    func testAddedAndDeletedParagraphs() throws {
        XCTAssertEqual(shown(try marks("# Title\n\nGone\n\nKept\n", "# Title\n\nNew\n\nKept\n\nMore\n")), ["modified:New", "added:More"])
        XCTAssertEqual(shown(try marks("# Title\n\nGone\n\nKept\n", "# Title\n\nKept\n")), ["deleted:Kept"])
        let atEnd = try marks("Kept\n\nGone\n", "Kept\n")
        XCTAssertEqual(atEnd.marks, [LineMark(kind: .deleted, range: NSRange(location: atEnd.text.length, length: 0))])
        XCTAssertEqual(try marks("A\n\n\nB\n", "A\n\nB\n").marks, [], "a removed blank line shows nothing")
    }

    func testListItemsCodeBlocksAndFrontMatter() throws {
        // The second item changed and a line was taken out of the code block.
        let result = try marks("- one\n- two\n\n```\na\nb\n```\n", "- one\n- TWO\n\n```\na\n```\n")
        XCTAssertEqual(result.marks.map(\.kind), [.modified, .modified])
        XCTAssertEqual(shown(result).first, "modified:•\tTWO", "an item is marked with its bullet")
        let front = try marks("---\ntitle: A\n---\n\n# Body\n", "---\ntitle: B\n---\n\n# Body\n")
        XCTAssertEqual(front.marks.map(\.kind), [.modified])
        XCTAssertTrue(shown(front)[0].contains("title: B"))
    }

    /// One pass over the blocks: 3000 changes over 100,000 blocks stay quick.
    func testManyChangesOverManyBlocks() throws {
        let base = (0..<100_000).map { "# Heading \($0)" }
        var current = base
        for index in stride(from: 5, to: 100_000, by: 33) { current[index] += " changed" }
        let text = current.joined(separator: "\n") + "\n"
        let changes = try XCTUnwrap(compare(base.joined(separator: "\n") + "\n", text))
        let blocks = (0..<100_000).map { RenderedBlock(source: NSRange(location: $0 * 30, length: 20), rendered: NSRange(location: $0 * 30, length: 20)) }
        let start = Date()
        _ = LineDiff.blockMarks(changes, lines: TextLines(text), blocks: blocks, renderedLength: 3_000_000)
        XCTAssertLessThan(Date().timeIntervalSince(start), 1)
    }
}

final class GitLineMarksTests: XCTestCase {
    @MainActor
    private func waitUntil(_ condition: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
        for _ in 0..<300 where !condition() { try await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertTrue(condition(), file: file, line: line)
    }

    @MainActor
    private func openTracked(_ staged: String, _ current: String, name: String = "note.md") throws -> (ReaderStore, URL) {
        let folder = try scratchFolder(git: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appendingPathComponent(name)
        try staged.write(to: file, atomically: true, encoding: .utf8)
        _ = try GitStatus.run("/usr/bin/git", ["-C", folder.path, "add", name])
        try current.write(to: file, atomically: true, encoding: .utf8)
        let prefs = AppPreferences()
        prefs.showsLineChanges = true
        addTeardownBlock { UserDefaults.standard.removeObject(forKey: "showsLineChanges") }
        let store = ReaderStore(preferences: prefs)
        store.lineChangesDelay = 0.05
        store.open(file, remember: false)
        return (store, file)
    }

    /// From the file on disk to the marks: open, type, then turn the marks off.
    @MainActor
    func testEditorMarksFollowTheStagedVersionWhileTyping() async throws {
        let (store, _) = try openTracked("# T\n\nkeep\n\nold\n\nmid\n\ngone\n", "# T\n\nkeep\n\nnew\n\nmid\n")
        let controller = store.controller
        store.setMode(.source)
        controller.container.frame.size = NSSize(width: 900, height: 600)
        controller.container.layoutSubtreeIfNeeded()
        try await waitUntil { store.isGitTracked && store.lineChanges != nil }
        controller.sync()
        try await waitUntil { controller.editor.lineChanges.count == 2 }
        XCTAssertEqual(controller.editor.lineChanges, [LineMark(kind: .modified, range: NSRange(location: 11, length: 3)),
                                                     LineMark(kind: .deleted, range: NSRange(location: 20, length: 0))])

        controller.editor.setSelectedRange(NSRange(location: 0, length: 0))
        controller.editor.insertText("Intro\n", replacementRange: NSRange(location: 0, length: 0))
        try await waitUntil { store.lineChanges?.textVersion == store.textVersion }
        controller.sync()
        try await waitUntil { controller.editor.lineChanges.first?.kind == .added }
        XCTAssertEqual(controller.editor.lineChanges.first, LineMark(kind: .added, range: NSRange(location: 0, length: 5)))

        store.prefs.showsLineChanges = false
        try await waitUntil { store.lineChanges == nil }
        controller.sync()
        XCTAssertEqual(controller.editor.lineChanges, [])
        XCTAssertEqual(controller.reader.lineChanges, [])
        XCTAssertTrue(store.isGitTracked, "the footer still offers the switch")
    }

    /// While a render is pending the reading view shows the old text, so it keeps the marks for that text
    /// and takes the new ones only with the render that shows them.
    @MainActor
    func testReadingViewIsMarkedForTheTextItShows() async throws {
        let (store, _) = try openTracked("A\n\nB\n", "A\n\nB changed\n")
        let controller = store.controller
        store.setMode(.split)
        try await waitUntil { store.lineChanges != nil }
        controller.sync()
        try await waitUntil { !controller.reader.lineChanges.isEmpty }
        let before = controller.reader.lineChanges
        XCTAssertEqual(before.map(\.kind), [.modified])

        // Typed, not yet rendered: the comparison for the new text arrives first.
        controller.editor.insertText("X\n\n", replacementRange: NSRange(location: 0, length: 0))
        store.refreshGitLines(base: false)
        try await waitUntil { store.lineChanges?.textVersion == store.textVersion }
        XCTAssertNotEqual(store.renderedTextVersion, store.textVersion, "the render is still pending")
        controller.sync()
        try await waitUntil { controller.editor.lineChanges.first?.kind == .added }
        XCTAssertEqual(controller.reader.lineChanges, before)

        store.renderNow()
        controller.sync()
        try await waitUntil { controller.reader.lineChanges.count == 2 }
        XCTAssertEqual(controller.reader.lineChanges.map(\.kind), [.added, .modified])
    }

    /// A long log shows only its end; changes above it are dropped and the rest land on the shown lines.
    @MainActor
    func testLongLogIsComparedWhereItIsShown() async throws {
        let lines = (0..<120_000).map { String(format: "%06d entry with some padding\r", $0) }
        var edited = lines
        edited[10] = "000010 edited above the shown part\r"
        edited[119_990] = "119990 edited in the shown part\r"
        let (store, _) = try openTracked(lines.joined(separator: "\n") + "\n", edited.joined(separator: "\n") + "\n", name: "app.log")
        try await waitUntil { store.lineChanges != nil }
        let shown = TextLines(store.source)
        let first = String((store.source as NSString).substring(to: 6))
        let firstShown = try XCTUnwrap(Int(first))
        XCTAssertEqual(store.lineChanges?.changes, [LineChange(kind: .modified, lines: (119_990 - firstShown)..<(119_991 - firstShown))])
        XCTAssertEqual(shown.count, 120_000 - firstShown)
    }
    /// Text typed before the first comparison has come back is still compared once typing pauses.
    @MainActor
    func testTypingBeforeTheFirstComparisonIsMarked() async throws {
        await GitLineQueue.shared.acquire()
        await GitLineQueue.shared.acquire()
        let (store, _) = try openTracked("A\n\nB\n", "A\n\nB\n")
        try await Task.sleep(nanoseconds: 100_000_000) // the first comparison starts and waits for its turn
        store.editorDidChange("A\n\nB changed\n")
        await GitLineQueue.shared.release()
        await GitLineQueue.shared.release()
        try await waitUntil { store.lineChanges?.textVersion == store.textVersion }
        XCTAssertEqual(store.lineChanges?.changes, [LineChange(kind: .modified, lines: 2..<3)])
    }

    /// Restoring an earlier version replaces the text, so it is compared again.
    @MainActor
    func testRestoringAVersionIsComparedAgain() async throws {
        let (store, _) = try openTracked("A\n\nB\n", "A\n\nB changed\n")
        try await waitUntil { store.lineChanges != nil }
        store.restoreVersion("A\n\nB\n\nC\n")
        try await waitUntil { store.lineChanges?.textVersion == store.textVersion }
        XCTAssertEqual(store.lineChanges?.changes, [LineChange(kind: .added, lines: 3..<5)])
    }

    /// A comparison still waiting for its turn when the switch is turned off does not run git once its turn comes.
    @MainActor
    func testTurningTheSwitchOffDropsAQueuedComparison() async throws {
        let (store, folder) = try openTracked("A\n", "B\n", name: "queued.md")
        try await waitUntil { store.lineChanges != nil }
        let trace = folder.deletingLastPathComponent().appendingPathComponent("trace-\(UUID().uuidString).log")
        setenv("GIT_TRACE", trace.path, 1)
        defer { unsetenv("GIT_TRACE"); try? FileManager.default.removeItem(at: trace) }
        await GitLineQueue.shared.acquire()
        await GitLineQueue.shared.acquire()
        store.refreshGitLines(base: true)
        store.prefs.showsLineChanges = false
        try await waitUntil { store.lineChanges == nil }
        await GitLineQueue.shared.release()
        await GitLineQueue.shared.release()
        let calls = { ((try? String(contentsOf: trace, encoding: .utf8)) ?? "").split(separator: "\n").filter { $0.contains("queued.md") } }
        try await waitUntil { calls().contains { $0.contains(" rev-parse ") } }
        XCTAssertEqual(calls().filter { $0.contains(" show ") }, [])
    }

    /// Edits made while a comparison runs are compared once typing pauses, not as soon as it finishes.
    @MainActor
    func testEditsDuringAComparisonWaitForTypingToPause() async throws {
        let (store, _) = try openTracked("A\n", "B\n")
        try await waitUntil { store.lineChanges != nil }
        store.lineChangesDelay = 0.1
        await GitLineQueue.shared.acquire()
        await GitLineQueue.shared.acquire()
        store.editorDidChange("C\n")
        try await Task.sleep(nanoseconds: 300_000_000) // the comparison starts and waits for its turn
        store.editorDidChange("D\n")
        try await Task.sleep(nanoseconds: 300_000_000) // the pause after "D" asks again while it waits
        store.lineChangesDelay = 30
        store.editorDidChange("E\n") // typing goes on
        await GitLineQueue.shared.release()
        await GitLineQueue.shared.release()
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertNotEqual(store.lineChanges?.textVersion, store.textVersion)
    }

    /// Drawing the margin lays out only the visible lines, even when one change covers the whole text.
    @MainActor
    func testDrawingAVeryLongChangeLaysOutOnlyWhatIsShown() throws {
        let editor = MDTextView.make()
        let text = String(repeating: "a line of text\n", count: 100_000)
        editor.string = text
        editor.lineChanges = [LineMark(kind: .added, range: NSRange(location: 0, length: (text as NSString).length))]
        let shown = NSRect(x: 0, y: 0, width: 600, height: 400)
        let bitmap = try XCTUnwrap(editor.bitmapImageRepForCachingDisplay(in: shown))
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        editor.drawBackground(in: shown)
        NSGraphicsContext.restoreGraphicsState()
        XCTAssertLessThan(editor.layoutManager!.firstUnlaidCharacterIndex(), 100_000)
        let scale = CGFloat(bitmap.pixelsWide) / shown.width
        let bar = try XCTUnwrap(bitmap.colorAt(x: Int((editor.textContainerOrigin.x - 5) * scale), y: Int(200 * scale)))
        XCTAssertGreaterThan(bar.greenComponent, 0.5, "the bar is drawn down the visible lines")
        XCTAssertGreaterThan(bar.alphaComponent, 0.5)
    }
    /// When the first visible line comes right after a changed line, that line gets no bar.
    @MainActor
    func testALineRightAfterAChangeIsNotMarked() throws {
        let editor = MDTextView.make()
        editor.string = String(repeating: "a line of text\n", count: 50)
        editor.lineChanges = [LineMark(kind: .modified, range: NSRange(location: 0, length: 15))]
        let layout = try XCTUnwrap(editor.layoutManager)
        let second = layout.lineFragmentRect(forGlyphAt: 15, effectiveRange: nil)
        let top = editor.textContainerOrigin.y + second.minY + 1
        let shown = NSRect(x: 0, y: top, width: 600, height: second.height * 3)
        let bitmap = try XCTUnwrap(editor.bitmapImageRepForCachingDisplay(in: editor.bounds))
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        editor.drawBackground(in: shown)
        NSGraphicsContext.restoreGraphicsState()
        // The bitmap context is not flipped, so rows count from the bottom.
        let scale = CGFloat(bitmap.pixelsWide) / editor.bounds.width
        let pixel = try XCTUnwrap(bitmap.colorAt(x: Int((editor.textContainerOrigin.x - 5) * scale), y: Int((editor.bounds.height - top - second.height / 2) * scale)))
        XCTAssertLessThan(pixel.alphaComponent, 0.1, "the unchanged second line has no bar")
    }
}
