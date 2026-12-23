import XCTest
@testable import DocDazi

@MainActor
final class RecentFoldersTests: XCTestCase {
    func testPushingMovesFolderToFrontAndMatchesByPath() {
        let a = URL(fileURLWithPath: "/tmp/a", isDirectory: true)
        let b = URL(fileURLWithPath: "/tmp/b")
        // An open panel hands back "/tmp/b/"; it is the same folder as "/tmp/b".
        let list = AppPreferences.pushing(URL(string: "file:///tmp/b/")!, onto: [a, b], limit: 10)
        XCTAssertEqual(list.map(\.path), ["/tmp/b", "/tmp/a"])
    }

    func testPushingKeepsTheNewestUpToTheLimit() {
        let folders = (0..<4).map { URL(fileURLWithPath: "/tmp/\($0)", isDirectory: true) }
        let list = AppPreferences.pushing(URL(fileURLWithPath: "/tmp/new"), onto: folders, limit: 3)
        XCTAssertEqual(list.map(\.lastPathComponent), ["new", "0", "1"])
    }
}

/// Drives a real window model over real folders: leaving a folder keeps its tabs, coming back restores them.
@MainActor
final class FolderSwitchTests: XCTestCase {
    private var root: URL!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("folder-switch-\(UUID().uuidString)", isDirectory: true)
        for folder in ["alpha", "beta"] {
            let url = root.appendingPathComponent(folder, isDirectory: true)
            try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            for name in ["one.md", "two.md"] { try "# \(folder) \(name)".write(to: url.appendingPathComponent(name), atomically: true, encoding: .utf8) }
        }
    }

    override func tearDownWithError() throws {
        AppPreferences.shared.clearRecentFolders()
        try FileManager.default.removeItem(at: root)
    }

    private func folder(_ name: String) -> URL { root.appendingPathComponent(name, isDirectory: true) }
    private func openFiles(_ bench: Workbench) -> [String] { bench.allStores.compactMap { $0.fileURL?.lastPathComponent } }

    func testSwitchingAwayAndBackRestoresTheFolderTabs() {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        bench.open(folder("alpha").appendingPathComponent("one.md"))
        bench.open(folder("alpha").appendingPathComponent("two.md"), newTab: true)
        XCTAssertEqual(openFiles(bench), ["one.md", "two.md"])

        bench.switchFolder(to: folder("beta"))
        XCTAssertEqual(bench.workspace?.lastPathComponent, "beta")
        XCTAssertEqual(openFiles(bench), [], "the tabs of the folder being left close")
        XCTAssertEqual(bench.allStores.count, 1)

        bench.open(folder("beta").appendingPathComponent("one.md"))
        bench.switchFolder(to: folder("alpha"))
        XCTAssertEqual(openFiles(bench), ["one.md", "two.md"])
        XCTAssertEqual(bench.allStores.compactMap { $0.fileURL?.deletingLastPathComponent().lastPathComponent }, ["alpha", "alpha"])
        XCTAssertEqual(bench.focusedStore.fileURL?.lastPathComponent, "two.md", "the selected tab comes back selected")
        XCTAssertEqual(AppPreferences.shared.recentFolders.prefix(2).map(\.lastPathComponent), ["alpha", "beta"])
    }

    func testWindowWithoutFolderKeepsItsTabs() {
        let bench = Workbench(target: DocumentTarget())
        bench.open(folder("beta").appendingPathComponent("two.md"))
        bench.switchFolder(to: folder("beta"))
        XCTAssertEqual(openFiles(bench), ["two.md"])
        XCTAssertEqual(bench.workspace?.lastPathComponent, "beta")
    }

    func testClosingTheFolderEmptiesTheWindowAndRemembersItsTabs() {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        bench.open(folder("alpha").appendingPathComponent("one.md"))
        bench.switchFolder(to: nil)
        XCTAssertNil(bench.workspace)
        XCTAssertEqual(openFiles(bench), [])

        let reopened = Workbench(target: DocumentTarget(workspace: folder("alpha")))
        XCTAssertEqual(openFiles(reopened), ["one.md"], "a new window on the folder brings its tabs back")
    }

    func testRemovedFolderOpensClean() {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        bench.open(folder("alpha").appendingPathComponent("one.md"))
        bench.switchFolder(to: folder("beta"))
        AppPreferences.shared.removeRecentFolder(folder("alpha"))
        bench.switchFolder(to: folder("alpha"))
        XCTAssertEqual(openFiles(bench), [])
    }

    func testRestoringSkipsFilesAlreadyOpenInAnotherWindow() {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        bench.open(folder("alpha").appendingPathComponent("one.md"))
        bench.open(folder("alpha").appendingPathComponent("two.md"), newTab: true)
        bench.switchFolder(to: folder("beta"))

        let other = Workbench(target: DocumentTarget())
        DocumentRouter.shared.register(other)
        other.open(folder("alpha").appendingPathComponent("one.md"))
        bench.switchFolder(to: folder("alpha"))
        XCTAssertEqual(openFiles(bench), ["two.md"], "one.md stays the other window's only editor")
    }

    func testRestoringDoesNotReorderRecentFiles() {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        bench.open(folder("alpha").appendingPathComponent("one.md"))
        bench.switchFolder(to: folder("beta"))
        bench.open(folder("beta").appendingPathComponent("two.md"))
        bench.switchFolder(to: folder("alpha"))
        XCTAssertEqual(AppPreferences.shared.recent.first?.path, folder("beta").appendingPathComponent("two.md").path)
    }

    func testSelectionSurvivesAMissingEarlierTab() throws {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        let three = folder("alpha").appendingPathComponent("three.md")
        try "# three".write(to: three, atomically: true, encoding: .utf8)
        bench.open(folder("alpha").appendingPathComponent("one.md"))
        bench.open(folder("alpha").appendingPathComponent("two.md"), newTab: true)
        bench.open(three, newTab: true)
        bench.focus(bench.allStores[1])
        bench.switchFolder(to: folder("beta"))
        try FileManager.default.removeItem(at: folder("alpha").appendingPathComponent("one.md"))
        bench.switchFolder(to: folder("alpha"))
        XCTAssertEqual(openFiles(bench), ["two.md", "three.md"])
        XCTAssertEqual(bench.focusedStore.fileURL?.lastPathComponent, "two.md")
    }

    func testSavingABackgroundTabKeepsTheSelectionRemembered() {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        bench.open(folder("alpha").appendingPathComponent("one.md"))
        bench.open(folder("alpha").appendingPathComponent("two.md"), newTab: true)
        bench.allStores[0].editorDidChange("# alpha one, edited")
        bench.switchFolder(to: folder("beta"))
        bench.switchFolder(to: folder("alpha"))
        XCTAssertEqual(bench.focusedStore.fileURL?.lastPathComponent, "two.md")
        XCTAssertEqual(try String(contentsOf: folder("alpha").appendingPathComponent("one.md"), encoding: .utf8), "# alpha one, edited")
    }

    func testClosingTheLastFileKeepsTheWindowAndItsFolder() {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: [.titled, .closable], backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        bench.attach(window)
        let file = folder("alpha").appendingPathComponent("one.md")
        bench.open(file)
        bench.focusedStore.editorDidChange("# edited")

        bench.close(bench.focusedStore)
        XCTAssertTrue(DocumentRouter.shared.workbenches.contains { $0 === bench }, "the window stays")
        XCTAssertEqual(bench.workspace?.lastPathComponent, "alpha")
        XCTAssertEqual(bench.allStores.count, 1)
        XCTAssertTrue(bench.focusedStore.isBlank)
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), "# edited", "closing still saves")

        bench.open(file)
        XCTAssertEqual(openFiles(bench), ["one.md"], "the empty tab takes the next file")
        bench.close(bench.focusedStore)
        bench.close(bench.focusedStore)
        XCTAssertFalse(DocumentRouter.shared.workbenches.contains { $0 === bench }, "closing the empty tab closes the window")
    }

    func testClosedWindowLeavesTheRouter() {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        let window = NSWindow()
        window.isReleasedWhenClosed = false
        bench.attach(window)
        XCTAssertTrue(DocumentRouter.shared.workbenches.contains { $0 === bench })
        window.close()
        XCTAssertFalse(DocumentRouter.shared.workbenches.contains { $0 === bench }, "a closed window no longer answers for its folder")
    }

    func testReopeningAClosedFolderInTheSameWindowRestoresItsTabs() {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        bench.open(folder("alpha").appendingPathComponent("one.md"))
        bench.open(folder("alpha").appendingPathComponent("two.md"), newTab: true)
        bench.switchFolder(to: nil)
        bench.switchFolder(to: folder("alpha"))
        XCTAssertEqual(openFiles(bench), ["one.md", "two.md"])
        XCTAssertEqual(bench.allStores.count, 2, "the empty tab left by closing the folder is replaced")
    }

    func testQuittingKeepsTheSelectionRemembered() {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        DocumentRouter.shared.register(bench)
        defer { DocumentRouter.shared.unregister(bench) }
        bench.open(folder("alpha").appendingPathComponent("one.md"))
        bench.open(folder("alpha").appendingPathComponent("two.md"), newTab: true)
        bench.allStores[0].editorDidChange("# alpha one, edited")
        XCTAssertTrue(DocumentRouter.shared.confirmQuit())
        XCTAssertEqual(bench.focusedStore.fileURL?.lastPathComponent, "two.md")
        XCTAssertFalse(bench.allStores[0].isDirty)
    }

    func testAFailedSaveStopsTheSwitchAndStaysInFront() throws {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        bench.open(folder("alpha").appendingPathComponent("one.md"))
        bench.open(folder("alpha").appendingPathComponent("two.md"), newTab: true)
        bench.allStores[0].editorDidChange("# alpha one, edited")
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: folder("alpha").path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: folder("alpha").path) }
        bench.switchFolder(to: folder("beta"))
        XCTAssertEqual(bench.workspace?.lastPathComponent, "alpha")
        XCTAssertEqual(openFiles(bench), ["one.md", "two.md"])
        XCTAssertEqual(bench.focusedStore.fileURL?.lastPathComponent, "one.md", "the tab that could not be saved is shown")
        XCTAssertTrue(bench.allStores[0].isDirty)
    }

    func testUnreadableFileIsLeftOutWhenRestoring() throws {
        let bench = Workbench(target: DocumentTarget(workspace: folder("alpha"), reopensFolderTabs: false))
        bench.open(folder("alpha").appendingPathComponent("one.md"))
        bench.open(folder("alpha").appendingPathComponent("two.md"), newTab: true)
        bench.switchFolder(to: folder("beta"))
        try Data([0xC3, 0x28, 0xFF, 0xFE]).write(to: folder("alpha").appendingPathComponent("two.md"))
        bench.switchFolder(to: folder("alpha"))
        XCTAssertEqual(bench.allStores.count, 1)
        XCTAssertEqual(openFiles(bench), ["one.md"])
        XCTAssertFalse(bench.allStores.contains { $0.isWelcome })
    }
}
