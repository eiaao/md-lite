import SwiftUI
import AVKit
import PDFKit
import QuickLookUI

extension FileViewer {
    /// Players and Quick Look have their own controls.
    var zooms: Bool { self == .image || self == .pdf }
}

/// Shows one tab's file that is not text. The view lives in the store's controller, so it survives tab switches.
struct ViewerView: NSViewRepresentable {
    @ObservedObject var store: ReaderStore

    func makeNSView(context: Context) -> NSView {
        let view = store.viewerController.container
        view.removeFromSuperview()
        return view
    }
    func updateNSView(_ nsView: NSView, context: Context) { store.viewerController.sync() }
}

@MainActor
final class ViewerController: ObservableObject {
    unowned let store: ReaderStore
    let container = ViewerContainer()
    /// Size in pixels, pages, and the size of the file, for the footer.
    @Published private(set) var status = ""
    @Published private(set) var failed = false
    private var shown: URL?
    private(set) var content: NSView?
    private var playback: NSKeyValueObservation?

    init(store: ReaderStore) {
        self.store = store
        container.onClick = { [weak store] in
            DispatchQueue.main.async { if let store { store.workbench?.focus(store) } }
        }
        container.onLeave = { [weak self] in (self?.content as? AVPlayerView)?.player?.pause() }
    }

    deinit {
        // Quick Look keeps the preview's process until it is told to stop.
        let view = content as? QLPreviewView
        DispatchQueue.main.async { view?.close() }
    }

    /// Loads the tab's file the first time it is shown, or when the tab moved to another file.
    func sync() {
        guard let file = store.fileURL, file != shown else { return }
        load(file)
    }

    /// The file changed on disk. A tab that was never shown reads it when it is.
    func reload() {
        if let shown { load(shown) }
    }

    private func load(_ file: URL) {
        let page = shown == file ? (content as? PDFView)?.pageIndex : nil
        shown = file
        playback = nil
        var details: [String] = []
        let view: NSView?
        switch store.kind.viewer {
        case .image?:
            let image = NSImage(contentsOf: file)
            if let pixels = image?.representations.max(by: { $0.pixelsWide < $1.pixelsWide }), pixels.pixelsWide > 0 {
                details.append("\(pixels.pixelsWide) × \(pixels.pixelsHigh)")
            }
            view = image.map(PictureView.init)
        case .pdf?:
            let document = PDFDocument(url: file)
            if let document { details.append(String(format: store.t("%d páginas"), document.pageCount)) }
            view = document.map { pdfView($0, page: page) }
        case .media?:
            view = playerView(file)
        case .office?:
            let preview = QLPreviewView(frame: .zero, style: .normal)
            preview?.shouldCloseWithWindow = false
            preview?.previewItem = file as NSURL
            view = preview
        case nil:
            return
        }
        if let size = try? file.resourceValues(forKeys: [.totalFileSizeKey, .fileSizeKey]), let bytes = size.totalFileSize ?? size.fileSize {
            details.append(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file))
        }
        show(view)
        // Loading starts while the window is being drawn; what the footer observes changes after that.
        DispatchQueue.main.async { self.status = details.joined(separator: " · ") }
    }

    private func show(_ view: NSView?) {
        (content as? QLPreviewView)?.close()
        content = view
        container.show(view ?? failureLabel())
        let failed = view == nil
        DispatchQueue.main.async { self.failed = failed }
    }

    private func failureLabel() -> NSView {
        let label = NSTextField(labelWithString: store.t("No se puede mostrar este archivo. Prueba a abrirlo con la aplicación predeterminada."))
        label.textColor = .secondaryLabelColor
        label.alignment = .center
        return label
    }

    private func pdfView(_ document: PDFDocument, page: Int?) -> PDFView {
        let view = PDFView()
        view.backgroundColor = .clear
        view.document = document
        view.autoScales = true
        if let page, let place = document.page(at: min(page, document.pageCount - 1)) {
            DispatchQueue.main.async { view.go(to: place) }
        }
        return view
    }

    private func playerView(_ file: URL) -> AVPlayerView {
        let view = AVPlayerView()
        view.controlsStyle = .inline
        view.showsFullScreenToggleButton = true
        let item = AVPlayerItem(url: file)
        playback = item.observe(\.status) { [weak self] item, _ in
            guard item.status == .failed else { return }
            DispatchQueue.main.async {
                guard let self, (self.content as? AVPlayerView)?.player?.currentItem === item else { return }
                self.show(nil)
            }
        }
        view.player = AVPlayer(playerItem: item)
        return view
    }

    // MARK: Zoom

    func zoom(_ steps: Double) {
        let factor = pow(1.25, steps)
        if let picture = content as? PictureView { picture.zoom(by: factor) }
        if let pdf = content as? PDFView {
            pdf.scaleFactor = min(pdf.maxScaleFactor, max(pdf.minScaleFactor, pdf.scaleFactor * factor))
        }
    }

    /// Back to the whole picture, or the page as wide as the pane.
    func fit() {
        (content as? PictureView)?.fit()
        (content as? PDFView)?.autoScales = true
    }
}

private extension PDFView {
    var pageIndex: Int? { currentPage.flatMap { document?.index(for: $0) } }
}

/// Holds the viewer, filling the pane.
final class ViewerContainer: NSView {
    var onClick: (() -> Void)?
    /// The tab went behind another one, or it or its window closed.
    var onLeave: (() -> Void)?

    func show(_ view: NSView) {
        subviews.forEach { $0.removeFromSuperview() }
        view.translatesAutoresizingMaskIntoConstraints = false
        addSubview(view)
        let label = view is NSTextField
        NSLayoutConstraint.activate([
            view.leadingAnchor.constraint(equalTo: leadingAnchor, constant: label ? 24 : 0),
            view.trailingAnchor.constraint(equalTo: trailingAnchor, constant: label ? -24 : 0)
        ] + (label ? [view.centerYAnchor.constraint(equalTo: centerYAnchor)]
                   : [view.topAnchor.constraint(equalTo: topAnchor), view.bottomAnchor.constraint(equalTo: bottomAnchor)]))
    }

    /// The viewers take clicks for themselves, so the pane learns here that it was clicked.
    override func hitTest(_ point: NSPoint) -> NSView? {
        let target = super.hitTest(point)
        if target != nil, NSApp.currentEvent?.type == .leftMouseDown { onClick?() }
        return target
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        NotificationCenter.default.removeObserver(self, name: NSWindow.willCloseNotification, object: nil)
        if let window {
            NotificationCenter.default.addObserver(self, selector: #selector(windowWillClose), name: NSWindow.willCloseNotification, object: window)
        } else {
            onLeave?()
        }
    }

    @objc private func windowWillClose() { onLeave?() }
}

/// A picture that fits the pane until it is zoomed, by pinching, the buttons or a double click.
final class PictureView: NSScrollView {
    private let picture: NSImageView
    private var fits = true

    init(_ image: NSImage) {
        picture = NSImageView(frame: NSRect(origin: .zero, size: image.size))
        super.init(frame: .zero)
        picture.image = image
        picture.imageScaling = .scaleProportionallyUpOrDown
        picture.animates = true
        contentView = CenteringClipView()
        documentView = picture
        drawsBackground = false
        contentView.drawsBackground = false
        hasVerticalScroller = true
        hasHorizontalScroller = true
        autohidesScrollers = true
        scrollerStyle = .overlay
        allowsMagnification = true
        minMagnification = 0.02
        maxMagnification = 32
        NotificationCenter.default.addObserver(self, selector: #selector(pinched), name: NSScrollView.willStartLiveMagnifyNotification, object: self)
        let click = NSClickGestureRecognizer(target: self, action: #selector(doubleClicked))
        click.numberOfClicksRequired = 2
        addGestureRecognizer(click)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    /// Small pictures keep their size.
    private var fittingMagnification: CGFloat {
        min(1, (bounds.width - 32) / picture.frame.width, (bounds.height - 32) / picture.frame.height)
    }

    override func layout() {
        super.layout()
        if fits, bounds.width > 32, bounds.height > 32, magnification != fittingMagnification { magnification = fittingMagnification }
    }

    func fit() {
        fits = true
        needsLayout = true
    }

    func zoom(by factor: CGFloat) {
        fits = false
        let visible = contentView.documentVisibleRect
        setMagnification(min(maxMagnification, max(minMagnification, magnification * factor)), centeredAt: NSPoint(x: visible.midX, y: visible.midY))
    }

    @objc private func pinched() { fits = false }

    /// Between the whole picture and its real size.
    @objc private func doubleClicked(_ click: NSClickGestureRecognizer) {
        if !fits || magnification >= 1 { fit(); return }
        fits = false
        setMagnification(1, centeredAt: click.location(in: picture))
    }
}

/// Keeps a picture smaller than the pane in its middle.
private final class CenteringClipView: NSClipView {
    override func constrainBoundsRect(_ proposed: NSRect) -> NSRect {
        var rect = super.constrainBoundsRect(proposed)
        guard let document = documentView?.frame else { return rect }
        if rect.width > document.width { rect.origin.x = (document.width - rect.width) / 2 }
        if rect.height > document.height { rect.origin.y = (document.height - rect.height) / 2 }
        return rect
    }
}

/// Smaller, fit, larger: takes the place of the text size buttons.
struct ViewerZoomButtons: View {
    let store: ReaderStore

    var body: some View {
        HStack(spacing: 0) {
            button("minus.magnifyingglass", store.t("Reducir") + " · ⌘−") { store.zoom(-1) }
            button("arrow.up.left.and.down.right.magnifyingglass", store.t("Ajustar a la ventana") + " · ⌘0") { store.resetZoom() }
            button("plus.magnifyingglass", store.t("Ampliar") + " · ⌘+") { store.zoom(1) }
        }
        .buttonStyle(.plain).padding(2)
    }

    private func button(_ symbol: String, _ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 13)).frame(width: 30, height: 28).contentShape(Rectangle())
        }
        .help(label).accessibilityLabel(label)
    }
}

/// The footer of a viewed file.
struct ViewerStatus: View {
    @ObservedObject var store: ReaderStore
    @ObservedObject var controller: ViewerController

    var body: some View {
        Image(systemName: store.kind.symbol).font(.system(size: 9))
        Text((store.fileURL?.pathExtension ?? "").uppercased()).tracking(0.8)
        if !controller.status.isEmpty {
            Text("·")
            Text(controller.status)
        }
    }
}
