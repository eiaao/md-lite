import AppKit
import AVKit
import PDFKit
import XCTest
@testable import MDLite

@MainActor
final class MoreFileTypesTests: XCTestCase {
    private func directory() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try FileManager.default.removeItem(at: root) }
        return root
    }

    private func png(width: Int = 40, height: Int = 20) throws -> Data {
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8,
                                                    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                                    bytesPerRow: 0, bitsPerPixel: 0))
        return try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
    }

    private static let gbk = String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(CFStringEncodings.GBK_95.rawValue)))
    private static let gb18030 = String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(CFStringEncodings.GB_18030_2000.rawValue)))

    // MARK: Files that are looked at

    func testAnImageOpensAndSavingLeavesItAlone() throws {
        let file = try directory().appendingPathComponent("photo.png")
        let data = try png()
        try data.write(to: file)
        let store = ReaderStore()
        store.open(file)
        // Without a file, saving would ask where to.
        _ = try XCTUnwrap(store.fileURL, store.error ?? "")
        XCTAssertNil(store.error)
        XCTAssertTrue(store.isReadOnly)
        store.setMode(.source)
        XCTAssertEqual(store.mode, .read)
        XCTAssertTrue(store.save())
        store.preserveUnsavedWork()
        store.reload()
        XCTAssertNil(store.error)
        XCTAssertEqual(try Data(contentsOf: file), data)
    }

    func testTheTreeListsWhatOpensAndTextSearchStaysWithText() throws {
        let root = try directory()
        for name in ["a.png", "b.pdf", "c.docx", "d.mp4", "e.rtf", "notes.txt", "f.zip", "g.ttf"] {
            try Data("needle".utf8).write(to: root.appendingPathComponent(name))
        }
        let pages = root.appendingPathComponent("h.pages", isDirectory: true)
        try FileManager.default.createDirectory(at: pages, withIntermediateDirectories: true)
        let tree = WorkspaceScanner.scan(root)
        XCTAssertEqual(tree.map(\.name), ["a.png", "b.pdf", "c.docx", "d.mp4", "e.rtf", "h.pages", "notes.txt"])
        XCTAssertEqual(FolderSearch.search("needle", in: FolderSearch.files(in: tree)).map(\.file.lastPathComponent), ["notes.txt"])
    }

    func testAKeyFileIsAPresentationOnlyWhenItsContentSaysSo() throws {
        let root = try directory()
        let secret = root.appendingPathComponent("server.key")
        try Data("-----BEGIN PRIVATE KEY-----\nabc\n".utf8).write(to: secret)
        let talk = root.appendingPathComponent("talk.key")
        try Data([0x50, 0x4b, 3, 4, 0, 0, 0, 0]).write(to: talk)
        let store = ReaderStore()
        store.open(secret)
        XCTAssertEqual(store.source, "-----BEGIN PRIVATE KEY-----\nabc\n")
        XCTAssertFalse(store.isReadOnly)
        let other = ReaderStore()
        other.open(talk)
        XCTAssertEqual(other.fileURL, talk)
        XCTAssertTrue(other.isReadOnly)
    }

    // MARK: Text shown in another form

    func testSVGReadsAsADrawingAndStaysEditable() throws {
        let file = try directory().appendingPathComponent("shape.svg")
        let svg = #"<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="red"/></svg>"#
        try Data(svg.utf8).write(to: file)
        let store = ReaderStore()
        store.open(file)
        let shown = store.rendered.text
        XCTAssertFalse(shown.string.contains("<svg"))
        XCTAssertTrue(shown.string.contains("\u{fffc}"))
        XCTAssertFalse(store.isReadOnly)
        store.setMode(.source)
        XCTAssertEqual(store.mode, .source)
        store.editorDidChange("<svg broken")
        store.renderNow()
        XCTAssertTrue(store.rendered.text.string.contains("<svg broken"), "What cannot be drawn is shown as written")
    }

    func testNotebookReadsAsADocument() throws {
        let file = try directory().appendingPathComponent("analysis.ipynb")
        let image = try png().base64EncodedString()
        let notebook: [String: Any] = [
            "nbformat": 4, "metadata": ["language_info": ["name": "python"]],
            "cells": [
                ["cell_type": "markdown", "source": ["# Report\n", "Some *text*."]],
                ["cell_type": "code", "source": "print('```')", "outputs": [
                    ["output_type": "stream", "text": ["line one\n", "line two\n"]],
                    ["output_type": "display_data", "data": ["image/png": image, "text/plain": "<Figure>"]],
                    ["output_type": "error", "ename": "ValueError", "evalue": "bad", "traceback": ["\u{1b}[31mValueError\u{1b}[0m: bad"]]
                ]]
            ]
        ]
        try JSONSerialization.data(withJSONObject: notebook).write(to: file)
        let store = ReaderStore()
        store.open(file)
        let shown = store.rendered.text.string
        for part in ["Report", "Some text.", "print('```')", "line one\nline two", "ValueError: bad", "\u{fffc}"] {
            XCTAssertTrue(shown.contains(part), part)
        }
        for part in ["cell_type", "<Figure>", "\u{1b}"] { XCTAssertFalse(shown.contains(part), part) }
        XCTAssertTrue(store.source.contains("cell_type"))
    }

    // MARK: Encodings

    func testChineseTextInGBKOpensAndSavesInGBK() throws {
        let root = try directory()
        for name in ["说明.txt", "说明", "table.csv"] {
            let file = root.appendingPathComponent(name)
            try XCTUnwrap("姓名,城市\r\n张三,北京\r\n".data(using: Self.gbk)).write(to: file)
            let store = ReaderStore()
            store.open(file)
            _ = try XCTUnwrap(store.fileURL, store.error ?? "")
            XCTAssertEqual(store.source, "姓名,城市\r\n张三,北京\r\n", name)
            store.editorDidChange("姓名,城市\r\n李四,上海\r\n")
            XCTAssertTrue(store.save())
            XCTAssertEqual(try Data(contentsOf: file), "姓名,城市\r\n李四,上海\r\n".data(using: Self.gbk), name)
        }
        XCTAssertEqual(Set(WorkspaceScanner.scan(root).map(\.name)), ["说明.txt", "说明", "table.csv"])
        XCTAssertEqual(FolderSearch.search("李四", in: FolderSearch.files(in: WorkspaceScanner.scan(root))).count, 3)
    }

    func testUTF16KeepsItsByteOrderMark() throws {
        let root = try directory()
        for (name, mark, encoding) in [("le.txt", [0xff, 0xfe] as [UInt8], String.Encoding.utf16LittleEndian), ("be.txt", [0xfe, 0xff], .utf16BigEndian)] {
            let file = root.appendingPathComponent(name)
            try (Data(mark) + XCTUnwrap("héllo 你好\n".data(using: encoding))).write(to: file)
            let store = ReaderStore()
            store.open(file)
            _ = try XCTUnwrap(store.fileURL, store.error ?? "")
            XCTAssertEqual(store.source, "héllo 你好\n", name)
            store.editorDidChange("changed 改\n")
            XCTAssertTrue(store.save())
            XCTAssertEqual(try Data(contentsOf: file), Data(mark) + "changed 改\n".data(using: encoding)!, name)
        }
    }

    func testAGBKCharacterAcrossTheProbeBoundary() throws {
        let root = try directory()
        // One of the two is cut between the bytes of a character.
        for offset in [2, 3] {
            let text = "汉" + String(repeating: "a", count: Int(getpagesize()) - offset) + "汉字汉字汉字"
            try XCTUnwrap(text.data(using: Self.gbk)).write(to: root.appendingPathComponent("long\(offset).custom"))
        }
        XCTAssertEqual(WorkspaceScanner.scan(root).map(\.name), ["long2.custom", "long3.custom"])
    }

    func testOtherLegacyEncodingsAreNotTakenForChinese() throws {
        let root = try directory()
        let samples: [(String, String, String.Encoding)] = [
            ("latin.txt", "Un café, s'il vous plaît, à l'hôtel près de la forêt. Größe, Übung, Straße.", .isoLatin1),
            ("shift.txt", "日本語の文章です。カタカナとひらがなを含みます。", .shiftJIS)
        ]
        for (name, text, encoding) in samples {
            let file = root.appendingPathComponent(name)
            try XCTUnwrap(text.data(using: encoding)).write(to: file)
            let store = ReaderStore()
            store.open(file)
            XCTAssertNil(store.fileURL, name)
            XCTAssertNotNil(store.error, name)
        }
    }

    func testACharacterOutsideGBKAsksHowToSaveIt() throws {
        let root = try directory()
        for (choice, encoding) in [(TextEncoding.utf8, String.Encoding.utf8), (.gb18030, Self.gb18030)] {
            let file = root.appendingPathComponent("\(choice).txt")
            try XCTUnwrap("你好".data(using: Self.gbk)).write(to: file)
            let store = ReaderStore()
            store.open(file)
            _ = try XCTUnwrap(store.fileURL, store.error ?? "")
            var asked = 0
            store.chooseEncoding = { asked += 1; return choice }
            store.editorDidChange("你好😀")
            XCTAssertTrue(store.save())
            store.editorDidChange("你好😀😀")
            XCTAssertTrue(store.save())
            XCTAssertEqual(asked, 1)
            XCTAssertEqual(try Data(contentsOf: file), "你好😀😀".data(using: encoding))
            XCTAssertEqual(store.encoding, choice)
        }
    }

    func testGitMarksCompareTextNotBytes() throws {
        let base = try XCTUnwrap("一\n二\n三\n".data(using: Self.gbk))
        let text = try XCTUnwrap(FileTypes.decode(base)).text
        XCTAssertEqual(GitLines.changes(base: Data(text.utf8), current: .text("一\n贰\n三\n")), [LineChange(kind: .modified, lines: 1..<2)])
    }

    // MARK: Viewers

    private func shown(_ file: URL) throws -> (ReaderStore, NSWindow) {
        let store = ReaderStore()
        store.open(file)
        _ = try XCTUnwrap(store.fileURL, store.error ?? "")
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 400), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let controller = store.viewerController
        controller.container.frame = window.contentView!.bounds
        controller.container.autoresizingMask = [.width, .height]
        window.contentView!.addSubview(controller.container)
        controller.sync()
        window.contentView!.layoutSubtreeIfNeeded()
        return (store, window)
    }

    private func settle() { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }

    func testAPictureFitsThePaneUntilItIsZoomed() throws {
        let file = try directory().appendingPathComponent("wide.png")
        try png(width: 2000, height: 1000).write(to: file)
        let (store, window) = try shown(file)
        let picture = try XCTUnwrap(store.viewerController.content as? PictureView)
        XCTAssertEqual(picture.magnification, 568 / 2000, accuracy: 0.001)
        store.zoom(1)
        XCTAssertEqual(picture.magnification, 568 / 2000 * 1.25, accuracy: 0.001)
        window.setContentSize(NSSize(width: 800, height: 400))
        window.contentView!.layoutSubtreeIfNeeded()
        XCTAssertEqual(picture.magnification, 568 / 2000 * 1.25, accuracy: 0.001, "Zoomed pictures keep their size")
        store.resetZoom()
        window.contentView!.layoutSubtreeIfNeeded()
        XCTAssertEqual(picture.magnification, min(768.0 / 2000, 368.0 / 1000), accuracy: 0.001)
        settle()
        XCTAssertTrue(store.viewerController.status.hasPrefix("2000 × 1000"), store.viewerController.status)
    }

    func testAPDFKeepsItsPageWhenTheFileChanges() throws {
        let file = try directory().appendingPathComponent("paper.pdf")
        func write(pages: Int) throws {
            var box = CGRect(x: 0, y: 0, width: 300, height: 400)
            let context = try XCTUnwrap(CGContext(file as CFURL, mediaBox: &box, nil))
            for _ in 0..<pages { context.beginPDFPage(nil); context.endPDFPage() }
            context.closePDF()
        }
        try write(pages: 5)
        let (store, _) = try shown(file)
        let first = try XCTUnwrap(store.viewerController.content as? PDFView)
        first.go(to: try XCTUnwrap(first.document?.page(at: 3)))
        try write(pages: 6)
        store.reload()
        settle()
        let second = try XCTUnwrap(store.viewerController.content as? PDFView)
        XCTAssertEqual(second.document?.pageCount, 6)
        XCTAssertEqual(second.currentPage.flatMap { second.document?.index(for: $0) }, 3)
    }

    func testSoundStopsWhenItsTabOrWindowGoesAway() throws {
        let file = try directory().appendingPathComponent("tone.wav")
        // One second of silence.
        var wav = Data("RIFF".utf8)
        func append<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { wav.append(contentsOf: $0) } }
        append(UInt32(36 + 16000)); wav += Data("WAVEfmt ".utf8)
        append(UInt32(16)); append(UInt16(1)); append(UInt16(1)); append(UInt32(8000)); append(UInt32(16000)); append(UInt16(2)); append(UInt16(16))
        wav += Data("data".utf8); append(UInt32(16000)); wav += Data(count: 16000)
        try wav.write(to: file)
        let (store, window) = try shown(file)
        let player = try XCTUnwrap((store.viewerController.content as? AVPlayerView)?.player)
        player.play()
        XCTAssertNotEqual(player.rate, 0)
        store.viewerController.container.removeFromSuperview()
        XCTAssertEqual(player.rate, 0)
        window.contentView!.addSubview(store.viewerController.container)
        player.play()
        window.close()
        XCTAssertEqual(player.rate, 0)
    }

    func testABrokenPictureSaysSoAndRecovers() throws {
        let file = try directory().appendingPathComponent("broken.png")
        try Data("not a picture".utf8).write(to: file)
        let (store, _) = try shown(file)
        XCTAssertNil(store.viewerController.content)
        XCTAssertTrue(store.viewerController.container.subviews.first is NSTextField)
        try png().write(to: file)
        store.reload()
        XCTAssertNotNil(store.viewerController.content as? PictureView)
    }
}
