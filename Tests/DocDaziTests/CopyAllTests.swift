import AppKit
import XCTest
@testable import DocDazi

@MainActor
final class CopyAllTests: XCTestCase {
    /// A clipboard of its own, so the tests leave the user's alone.
    private func clipboard() -> NSPasteboard {
        let board = NSPasteboard.withUniqueName()
        board.setString("before", forType: .string)
        addTeardownBlock { board.releaseGlobally() }
        return board
    }

    private func file(_ name: String, _ data: Data) throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent(name)
        try data.write(to: url)
        return url
    }

    func testCopiesTheSourceAsWrittenNotAsShown() throws {
        for (name, text) in [("a.md", "# Title\n\n**bold**\n"), ("b.json", "{\"b\":1,\"a\":2}"), ("c.csv", "x,y\n1,2\n")] {
            let store = ReaderStore(), board = clipboard()
            store.open(try file(name, Data(text.utf8)))
            store.copyAll(to: board)
            XCTAssertEqual(board.string(forType: .string), text)
            XCTAssertTrue(store.justCopied)
        }
    }

    func testCopyingAnOpenFileFromItsMenuIncludesUnsavedEdits() throws {
        let url = try file("a.md", Data("old".utf8))
        let store = ReaderStore(), board = clipboard()
        store.open(url)
        store.editorDidChange("new")
        store.copyAll(of: url, to: board)
        XCTAssertEqual(board.string(forType: .string), "new")
    }

    func testCopiesAFileThatIsNotOpenAndReportsOneThatCannotBeCopied() throws {
        let store = ReaderStore(), board = clipboard()
        store.copyAll(of: try file("a.txt", Data("closed".utf8)), to: board)
        XCTAssertEqual(board.string(forType: .string), "closed")
        XCTAssertNil(store.error)
        store.copyAll(of: try file("big.txt", Data(repeating: 97, count: 5_000_001)), to: board)
        XCTAssertNotNil(store.error)
        XCTAssertEqual(board.string(forType: .string), "closed")
    }

    func testNothingToCopyLeavesTheClipboardAlone() throws {
        let board = clipboard()
        let blank = ReaderStore()
        blank.makeBlank()
        blank.copyAll(to: board)
        let empty = ReaderStore()
        let url = try file("empty.txt", Data())
        empty.open(url)
        empty.copyAll(to: board)
        ReaderStore().copyAll(of: url, to: board)
        let picture = ReaderStore()
        picture.open(try file("a.pdf", Data("%PDF-1.4".utf8)))
        XCTAssertFalse(picture.canCopyAll)
        picture.copyAll(to: board)
        XCTAssertEqual(board.string(forType: .string), "before")
    }

    func testALongLogCopiesItsLoadedEnd() throws {
        let store = ReaderStore(), board = clipboard()
        store.open(try file("a.log", Data(String(repeating: "0123456789\n", count: 200_000).utf8)))
        XCTAssertTrue(store.showsOnlyLogEnd)
        store.copyAll(to: board)
        XCTAssertEqual(board.string(forType: .string), store.source)
        XCTAssertTrue(store.readPastedText("pasted"))
        XCTAssertFalse(store.showsOnlyLogEnd)
    }
}
