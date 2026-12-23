import AppKit
import SwiftUI

/// The name of a control, shown just below it soon after the pointer rests there. The system's own tooltips
/// take longer and leave no say in when they appear. The tip has a window of its own, so neither a scrolling
/// toolbar nor the text views underneath can cover or clip it.
@MainActor
final class HoverTip {
    static let shared = HoverTip()
    /// How long the pointer rests on the first control; moving on to the next one shows its tip at once.
    static let delay: TimeInterval = 0.4
    private static let gap: CGFloat = 6

    private(set) var panel: NSPanel?
    private weak var anchor: NSView?
    private var pending: DispatchWorkItem?
    private var lastShown = Date.distantPast
    private var monitor: Any?

    private init() {
        NotificationCenter.default.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { HoverTip.shared.hide() }
        }
    }

    func enter(_ anchor: NSView, text: String) {
        let follows = panel != nil || Date().timeIntervalSince(lastShown) < 0.3
        hide()
        self.anchor = anchor
        // A click or a key means the control was found; a scroll moves it away.
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .keyDown, .scrollWheel]) { event in
            MainActor.assumeIsolated {
                HoverTip.shared.hide()
                HoverTip.shared.lastShown = .distantPast
            }
            return event
        }
        if follows { show(text, at: anchor); return }
        let work = DispatchWorkItem { [weak self, weak anchor] in
            guard let self, let anchor else { return }
            self.show(text, at: anchor)
        }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.delay, execute: work)
    }

    /// Leaving a control hides its own tip, not the one of the control entered meanwhile.
    func leave(_ anchor: NSView) {
        if self.anchor === anchor { hide() }
    }

    private func hide() {
        pending?.cancel()
        pending = nil
        anchor = nil
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        guard let panel else { return }
        panel.parent?.removeChildWindow(panel)
        panel.orderOut(nil)
        self.panel = nil
        lastShown = Date()
    }

    private func show(_ text: String, at anchor: NSView) {
        guard let window = anchor.window, let screen = window.screen ?? NSScreen.main else { return }
        let content = NSHostingView(rootView: TipLabel(text: text))
        let size = content.fittingSize
        let panel = NSPanel(contentRect: NSRect(origin: .zero, size: size), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isReleasedWhenClosed = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.ignoresMouseEvents = true
        panel.appearance = window.effectiveAppearance
        panel.contentView = content
        let control = window.convertToScreen(anchor.convert(anchor.bounds, to: nil))
        panel.setFrameOrigin(Self.origin(of: size, below: control, in: screen.visibleFrame))
        window.addChildWindow(panel, ordered: .above)
        self.panel = panel
    }

    /// Centered below the control, kept on the screen, and above the control when there is no room below.
    static func origin(of size: NSSize, below control: NSRect, in screen: NSRect) -> NSPoint {
        let x = min(max(control.midX - size.width / 2, screen.minX + 4), screen.maxX - size.width - 4)
        let below = control.minY - gap - size.height
        return NSPoint(x: x, y: below >= screen.minY ? below : control.maxY + gap)
    }
}

private struct TipLabel: View {
    let text: String
    var body: some View {
        Text(text).font(.system(size: 11.5)).foregroundStyle(.primary).fixedSize()
            .padding(.horizontal, 8).padding(.vertical, 4)
            .background(Color(nsColor: .windowBackgroundColor), in: RoundedRectangle(cornerRadius: 6))
            .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(.primary.opacity(0.14)) }
    }
}

/// Lies behind a control, watches the pointer over it and says where it is. Takes no clicks.
struct TipAnchor: NSViewRepresentable {
    let text: String

    func makeNSView(context: Context) -> Anchor { Anchor() }
    func updateNSView(_ view: Anchor, context: Context) { view.text = text }

    final class Anchor: NSView {
        var text = ""

        override init(frame: NSRect) {
            super.init(frame: frame)
            // The visible part only: a control scrolled out of a narrow toolbar has no tip.
            addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInActiveApp, .inVisibleRect], owner: self))
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        override func hitTest(_ point: NSPoint) -> NSView? { nil }
        override func mouseEntered(with event: NSEvent) { HoverTip.shared.enter(self, text: text) }
        override func mouseExited(with event: NSEvent) { HoverTip.shared.leave(self) }
        override func viewWillMove(toWindow window: NSWindow?) {
            super.viewWillMove(toWindow: window)
            HoverTip.shared.leave(self)
        }
    }
}

extension View {
    /// Names a toolbar control when the pointer rests on it.
    func tip(_ text: String) -> some View {
        background { TipAnchor(text: text) }.accessibilityHint(text)
    }
}
