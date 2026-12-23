import AppKit
import SwiftUI
import XCTest
@testable import DocDazi

@MainActor
final class HoverTipTests: XCTestCase {
    func testTheTipWaitsThenFollowsThePointerAndLeavesWithIt() async throws {
        let window = NSWindow(contentRect: NSRect(x: 200, y: 300, width: 300, height: 100), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let first = NSView(frame: NSRect(x: 10, y: 40, width: 28, height: 28))
        let second = NSView(frame: NSRect(x: 38, y: 40, width: 28, height: 28))
        window.contentView?.addSubview(first)
        window.contentView?.addSubview(second)
        let tip = HoverTip.shared
        // A tip shown by another test just now would make this one appear at once.
        try await Task.sleep(for: .milliseconds(400))
        tip.enter(first, text: "Search")
        XCTAssertNil(tip.panel)
        try await Task.sleep(for: .seconds(HoverTip.delay + 0.3))
        let shown = try XCTUnwrap(tip.panel)
        XCTAssertTrue(shown.ignoresMouseEvents)
        XCTAssertGreaterThan(shown.frame.width, 20)
        // The next control is entered before the first is left.
        tip.enter(second, text: "Copy All Text")
        tip.leave(first)
        XCTAssertNotNil(tip.panel)
        XCTAssertFalse(tip.panel === shown)
        tip.leave(second)
        XCTAssertNil(tip.panel)
        XCTAssertEqual(window.childWindows ?? [], [])
    }

    func testTheTipStaysOnTheScreen() {
        let screen = NSRect(x: 0, y: 0, width: 1000, height: 800), size = NSSize(width: 120, height: 24)
        func origin(_ x: CGFloat, _ y: CGFloat) -> NSPoint {
            HoverTip.origin(of: size, below: NSRect(x: x, y: y, width: 28, height: 28), in: screen)
        }
        XCTAssertEqual(origin(500, 700), NSPoint(x: 454, y: 670))
        XCTAssertEqual(origin(970, 700).x, 876)
        XCTAssertEqual(origin(0, 700).x, 4)
        XCTAssertEqual(origin(500, 10).y, 44)
    }

    func testEveryToolbarControlShowsItsNameBelowItself() async throws {
        let bench = Workbench(target: DocumentTarget(reopensFolderTabs: false))
        XCTAssertTrue(bench.focusedStore.readPastedText("# Title"))
        // One row, and the narrow layout where the controls sit in a scroll view.
        for width in [1000, 500] as [CGFloat] {
            let view = NSHostingView(rootView: PaneColumn(pane: bench.panes[0], bench: bench, showsSidebarToggle: true, showSidebar: true)
                .frame(width: width, height: 300))
            let window = NSWindow(contentRect: NSRect(x: 100, y: 200, width: width, height: 300), styleMask: [.borderless], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = view
            view.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(300))
            func anchors(_ view: NSView) -> [TipAnchor.Anchor] { (view as? TipAnchor.Anchor).map { [$0] } ?? view.subviews.flatMap(anchors) }
            let found = anchors(view)
            let keys = Set(found.compactMap { $0.text.components(separatedBy: " · ").dropFirst().first })
            XCTAssertTrue(keys.isSuperset(of: ["⌃⌘S", "⌘T", "⇧⌘\\", "⌘1", "⌘2", "⌘3", "⌘4", "⇧⌘F", "⌘F", "⇧⌘C", "⌘−", "⌘0", "⌘+"]), "\(width): \(keys)")
            for anchor in found {
                XCTAssertFalse(anchor.text.isEmpty)
                XCTAssertGreaterThan(anchor.bounds.width, 15, anchor.text)
                let event = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero, modifierFlags: [], timestamp: 0,
                                                                 windowNumber: window.windowNumber, context: nil, eventNumber: 0, trackingNumber: 0, userData: nil))
                anchor.mouseEntered(with: event)
                if HoverTip.shared.panel == nil { try await Task.sleep(for: .seconds(HoverTip.delay + 0.2)) }
                let panel = try XCTUnwrap(HoverTip.shared.panel, anchor.text)
                let control = window.convertToScreen(anchor.convert(anchor.bounds, to: nil))
                XCTAssertEqual(panel.frame.maxY, control.minY - 6, accuracy: 1, anchor.text)
                XCTAssertEqual(panel.frame.midX, control.midX, accuracy: 1, anchor.text)
                anchor.mouseExited(with: event)
                XCTAssertNil(HoverTip.shared.panel)
            }
            window.contentView = nil
        }
    }
}
