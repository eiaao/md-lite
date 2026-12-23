import AppKit
import XCTest
@testable import DocDazi

final class DocumentLayoutTests: XCTestCase {
    @MainActor
    func testReadingColumnFitsViewportAfterAStaleWidthRequest() throws {
        let store = ReaderStore()
        let controller = store.controller
        let reader = controller.reader
        let clip = try XCTUnwrap(reader.enclosingScrollView?.contentView)
        reader.columnWidth = 780
        reader.string = String(repeating: "在窗口缩小时，正文应在阅读区域内自动换行。", count: 100)

        // Measured in a 1533 pt window with the 262 pt sidebar open:
        // a 1871 pt document inside a 1271 pt viewport, clipping 49 pt on the right.
        controller.container.frame.size = NSSize(width: 1271, height: 763)
        controller.container.layoutSubtreeIfNeeded()
        reader.setFrameSize(NSSize(width: 1871, height: reader.frame.height))
        XCTAssertEqual(clip.bounds.width, 1271)
        XCTAssertEqual(reader.bounds.width, clip.bounds.width)
        let column = try XCTUnwrap(reader.textContainer)
        let left = reader.textContainerOrigin.x + column.lineFragmentPadding
        let right = clip.bounds.width - reader.textContainerOrigin.x - column.size.width + column.lineFragmentPadding
        XCTAssertEqual(left, right, accuracy: 1)
        XCTAssertGreaterThanOrEqual(right, reader.minimumInset)
    }

    @MainActor
    func testTextViewsFollowTheirOwnPaneWhileResizingAndSwitchingModes() throws {
        let store = ReaderStore()
        let controller = store.controller
        let container = controller.container
        container.ratio = 0.4
        for mode in [DocumentMode.read, .split, .edit, .source, .read] {
            container.mode = mode
            for width: CGFloat in [1271, 740, 1533] {
                container.frame.size = NSSize(width: width, height: 763)
                container.layoutSubtreeIfNeeded()
                for view in [controller.reader, controller.editor] {
                    let scroll = try XCTUnwrap(view.enclosingScrollView)
                    if scroll.isHidden { continue }
                    let clip = scroll.contentView
                    XCTAssertEqual(view.frame.width, clip.bounds.width, "\(mode) at width \(width)")
                    let column = try XCTUnwrap(view.textContainer)
                    XCTAssertEqual(column.size.width + 2 * view.textContainerOrigin.x, clip.bounds.width, accuracy: 1)
                }
            }
        }
    }
}
