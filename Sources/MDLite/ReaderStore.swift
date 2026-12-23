import AppKit
import Combine
import CryptoKit
import SwiftUI
import UniformTypeIdentifiers

enum ScrollTarget: Equatable {
    case none, top, bottom
    /// A place in the source, as remembered for a file.
    case source(Int)
    case heading(OutlineItem)
}

struct ScrollRequest: Equatable {
    var id = 0
    var target: ScrollTarget = .none
}

/// Where the reader is in the document. Changes on every scroll step, so few views observe it.
@MainActor
/// The heading being read. Kept apart from the store so scrolling only redraws the outline.
final class ReadingTracker: ObservableObject {
    @Published var currentHeading: Int?
}

/// Reading progress for the footer. Separate from the heading so each scroll tick does not redraw the outline.
final class ProgressTracker: ObservableObject {
    @Published var percent = 0
    var progress: Double { Double(percent) / 100 }
}

extension Notification.Name {
    static let mermaidDidRender = Notification.Name("MDLiteMermaidDidRender")
}

/// State of one document tab. Shared settings live in `AppPreferences`.
@MainActor
final class ReaderStore: ObservableObject {
    let prefs: AppPreferences

    /// Markdown source of the open document. Not published: the editor owns typing.
    private(set) var source = welcomeMarkdown { didSet { textVersion += 1; scheduleLineChanges() } }
    /// Bumped whenever the text changes, by typing or by replacing it. A Git comparison or a render applies to the
    /// version it read; two texts that look the same compare equal as Strings even when their bytes differ.
    private(set) var textVersion = 0
    /// The text version `rendered` was made from.
    private(set) var renderedTextVersion = -1
    @Published var fileURL: URL? {
        didSet {
            guard fileURL != oldValue else { return }
            forgetGitLines()
            // After the caller has put the new file's text in place.
            DispatchQueue.main.async { [weak self] in self?.refreshGitLines(base: true) }
        }
    }

    // MARK: Git line changes

    /// Whether the file is in the Git index; the footer offers the change marks only then.
    @Published private(set) var isGitTracked = false
    /// The latest comparison with the staged text, and the text version it describes.
    @Published private(set) var lineChanges: GitLineResult?
    /// The staged text, read only while the marks are on.
    private var stagedContent: Data?
    /// Where the shown end of a long log starts in its file, and how long the file was when it was read.
    private var logWindow: (readLength: Int, tailStart: Int)?
    /// One Git job per document at a time. A reread of the index asked for meanwhile runs right after it;
    /// text typed meanwhile is compared once typing pauses.
    private var gitJobRunning = false
    private var gitNeedsBase = false
    /// Bumped when the file or the switch changes, so a job started before cannot publish.
    private var gitGeneration = 0
    /// Set when the app comes back to the front; a tab that was hidden then rereads the index when it is shown.
    var gitStale = false
    /// How long typing has to pause before the text is compared again.
    var lineChangesDelay: TimeInterval = 1
    private var lineChangesWork: DispatchWorkItem?
    private var showsLineChanges: Bool
    private var localKind: DocumentKind = .text
    /// How the file is stored. New documents are UTF-8.
    @Published private(set) var encoding = TextEncoding.utf8
    /// Shows files that are not text. Kept with the tab, like `controller`, so zoom and place survive switching tabs.
    lazy var viewerController = ViewerController(store: self)
    /// A document read from the web. Read-only; "Save a Copy" keeps it.
    @Published private(set) var remoteURL: URL?
    @Published private(set) var isLoadingRemote = false
    @Published var isPastedDocument = false
    @Published var isNewNote = false
    @Published var showPasteEditor = false
    @Published var pasteDraft = ""
    var isWelcome: Bool { fileURL == nil && remoteURL == nil && !isPastedDocument && !isNewNote && !isBlank && !isChangelog }
    /// Showing the bundled changelog.
    @Published private(set) var isChangelog = false
    /// An empty tab waiting for a document.
    @Published private(set) var isBlank = false
    @Published private(set) var rendered = RenderedDocument(text: NSAttributedString(), outline: [])
    @Published private(set) var renderVersion = 0
    @Published private(set) var contentVersion = 0
    var didReplaceDocument = true
    @Published var error: String?
    @Published var mode: DocumentMode = .read {
        didSet {
            if mode == .edit || mode == .source { lastEditMode = mode }
            if mode != .edit && mode != .source, renderPending { renderNow() }
        }
    }
    private var lastEditMode: DocumentMode = .edit
    var focusMode: Bool {
        get { workbench?.focusMode ?? false }
        set {
            guard focusMode != newValue else { return }
            objectWillChange.send()
            workbench?.focusMode = newValue
        }
    }
    /// Scroll position state, published separately so scrolling only redraws the outline and the footer.
    let tracker = ReadingTracker()
    var currentHeading: Int? {
        get { tracker.currentHeading }
        set { if tracker.currentHeading != newValue { tracker.currentHeading = newValue } }
    }
    let progressTracker = ProgressTracker()
    var progress: Double { progressTracker.progress }
    @Published var scrollRequest = ScrollRequest()
    @Published var findRequest = 0
    @Published private(set) var isDirty = false
    @Published private(set) var lastSaved: Date?
    @Published private(set) var wordCount = 0
    @Published var showShortcuts = false
    @Published var showDefaultAppGuide = false
    @Published var showQuickSettings = false
    @Published var showQuickOpen = false
    @Published var showFolderSearch = false
    @Published var showAllTabs = false
    /// The link being downloaded into this tab, until it arrives.
    @Published private(set) var loadingURL: URL?
    @Published var showHistory = false

    /// Puts an earlier version back as the document's text and saves it.
    func restoreVersion(_ text: String) {
        guard !isReadOnly else { return }
        source = text
        contentVersion += 1
        didReplaceDocument = false
        isDirty = true
        save()
        renderNow()
    }

    /// Brings a place in the source to the top, in whichever mode the tab is in.
    func jump(toSource offset: Int) {
        scrollRequest = ScrollRequest(id: scrollRequest.id + 1, target: .source(offset))
    }
    @Published private(set) var remoteImagesAllowed: Bool
    @Published private(set) var isDark = false
    let id = UUID()
    weak var workbench: Workbench?
    /// Reader and editor views for this tab. Kept alive while the tab exists so undo history,
    /// selection and scroll position survive switching tabs.
    lazy var controller = DocumentController(store: self)

    weak var document: DocumentEditing?
    var window: NSWindow? { workbench?.window }
    var workspace: URL? { workbench?.workspace }
    private var watcher: DispatchSourceFileSystemObject?
    private var reloadWork: DispatchWorkItem?
    private var renderWork: DispatchWorkItem?
    private var saveWork: DispatchWorkItem?
    private var renderPending = false
    /// The file as this document last read or wrote it. While its bytes are the same it is not interpreted again:
    /// the encoding is already known, and a second guess could differ.
    private var lastWritten: String?
    private var lastBytes: SHA256Digest?
    private var remoteCache: [URL: NSImage] = [:]
    private var remoteLoading = Set<URL>()
    private var subscriptions = Set<AnyCancellable>()
    private var renderKey = ""
    private var welcomeLanguage = ""

    // MARK: Shared preferences, forwarded for views and tests

    var fontSize: Double { get { prefs.fontSize } set { prefs.fontSize = newValue } }
    var appearance: String { get { prefs.appearance } set { prefs.appearance = newValue } }
    var language: String { get { prefs.language } set { prefs.language = newValue; applyPreferences() } }
    var accent: String { get { prefs.accent } set { prefs.accent = newValue; applyPreferences() } }
    var textWidth: String { get { prefs.textWidth } set { prefs.textWidth = newValue } }
    var sidebarVisible: Bool { get { prefs.sidebarVisible } set { prefs.sidebarVisible = newValue } }
    var alwaysLoadRemoteImages: Bool { get { prefs.alwaysLoadRemoteImages } set { prefs.alwaysLoadRemoteImages = newValue } }
    var automaticUpdates: Bool { get { prefs.automaticUpdates } set { prefs.automaticUpdates = newValue } }
    var recent: [URL] { prefs.recent }
    var defaultApp: DefaultAppStatus { prefs.defaultApp }
    var resolvedLanguage: String { prefs.resolvedLanguage }
    var accentNSColor: NSColor { prefs.accentNSColor }
    var accentColor: Color { prefs.accentColor }
    var columnWidth: CGFloat { prefs.columnWidth }
    func t(_ key: String) -> String { prefs.t(key) }
    func refreshDefaultApp() { prefs.refreshDefaultApp() }
    func makeDefaultMarkdownApp() { prefs.makeDefaultMarkdownApp { [weak self] message in self?.error = message } }

    var title: String {
        if let fileURL { return fileURL.deletingPathExtension().lastPathComponent }
        if let remoteURL {
            let name = remoteURL.deletingPathExtension().lastPathComponent
            return name.isEmpty || name == "/" || name == "raw" ? (remoteURL.host ?? t("Web")) : name
        }
        // While a link downloads, the tab and window already name the site, not the page underneath.
        if let loading = loadingURL { return loading.host ?? t("Web") }
        if isNewNote { return t("Nueva nota") }
        if isBlank { return t("Nueva pestaña") }
        if isChangelog { return t("Novedades") }
        return t(isPastedDocument ? "Texto pegado" : "Bienvenido")
    }
    var readingMinutes: Int { max(1, Int(ceil(Double(wordCount) / 220))) }
    var outline: [OutlineItem] { rendered.outline }
    /// What kind of file this tab shows. Notes, pasted text and the welcome page are Markdown.
    var kind: DocumentKind {
        if fileURL != nil { return localKind }
        if let remoteURL {
            // Only text is read from the web, whatever the address ends in.
            let kind = FileTypes.kind(of: remoteURL) ?? .markdown
            return kind.viewer == nil ? kind : .markdown
        }
        return .markdown
    }
    /// Logs and web pages are only read.
    var isReadOnly: Bool { kind.isReadOnly || remoteURL != nil }
    /// Lines in the source, for the footer of files that are not prose.
    @Published private(set) var lineCount = 0
    /// The document has `---` slide breaks, so the toolbar offers Present.
    @Published private(set) var hasSlides = false
    /// A log keeps showing its newest lines while the reader stays at the end, like `tail -f`.
    var followsEnd = true
    /// How much of the top of the document the floating bars cover; the text starts below it.
    @Published var topInset: CGFloat = 60
    /// A tab that only shows the welcome page (or an untouched note) can take the next document.
    var canReuseForNewDocument: Bool { !isDirty && (isBlank || isWelcome || (isNewNote && source.count < 40)) }

    func makeBlank() {
        isBlank = true
        mode = .read
        source = ""
        contentVersion += 1
        renderNow()
    }

    init(preferences: AppPreferences? = nil) {
        let preferences = preferences ?? .shared
        prefs = preferences
        showsLineChanges = preferences.showsLineChanges
        remoteImagesAllowed = preferences.alwaysLoadRemoteImages
        MermaidRenderer.shared.onUpdate = { NotificationCenter.default.post(name: .mermaidDidRender, object: nil) }
        MathRenderer.shared.onUpdate = { NotificationCenter.default.post(name: .mermaidDidRender, object: nil) }
        preferences.objectWillChange
            .sink { [weak self] _ in
                self?.objectWillChange.send()
                DispatchQueue.main.async { self?.applyPreferences() }
            }
            .store(in: &subscriptions)
        NotificationCenter.default.publisher(for: .mermaidDidRender)
            .sink { [weak self] _ in
                // Diagrams and formulas arrive later; only documents that have some redraw.
                guard let self, self.kind.isMarkdown || self.kind == .notebook, self.source.contains("mermaid") || self.source.contains("$") || self.source.contains("```math") else { return }
                self.renderNow()
            }
            .store(in: &subscriptions)
        applyPreferences()
    }

    private var currentRenderKey: String {
        "\(prefs.fontSize)|\(prefs.accent)|\(prefs.resolvedLanguage)|\(prefs.textWidth)|\(isDark)"
    }

    /// Re-renders when a preference that affects the page changed.
    private func applyPreferences() {
        if showsLineChanges != prefs.showsLineChanges {
            showsLineChanges = prefs.showsLineChanges
            // Same file: it stays tracked, so the switch stays in the footer.
            forgetGitLines(keepingTracked: true)
            refreshGitLines(base: true)
        }
        if prefs.alwaysLoadRemoteImages, !remoteImagesAllowed { remoteImagesAllowed = true; loadRemoteImages() }
        if isWelcome, !isBlank, !isDirty, welcomeLanguage != prefs.resolvedLanguage {
            welcomeLanguage = prefs.resolvedLanguage
            replaceSource(localizedWelcome)
            return
        }
        if currentRenderKey != renderKey { renderNow() }
    }

    func setDarkAppearance(_ dark: Bool) {
        guard dark != isDark else { return }
        isDark = dark
        renderNow()
    }

    /// Closing a tab or window never loses work: files save, untitled text goes to a recovery file.
    func preserveUnsavedWork() {
        guard isDirty else { return }
        if fileURL != nil { _ = save(); return }
        let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("MD Lite CN/Recovered", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let stamp = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "-")
        let url = folder.appendingPathComponent("\(suggestedName) \(stamp).md")
        if (try? source.write(to: url, atomically: true, encoding: .utf8)) != nil { prefs.addRecent(url) }
    }

    // MARK: Documents

    private func replaceSource(_ text: String) {
        isBlank = false
        isChangelog = false
        source = text
        contentVersion += 1
        didReplaceDocument = true
        currentHeading = nil
        isDirty = false
        renderNow()
    }

    /// Asks before discarding unsaved edits. Returns false when the user cancels.
    /// Takes back a "Don't Save" answer when the close it was given for is called off.
    func keepUnsaved() { isDirty = true }

    func confirmDiscard() -> Bool {
        guard isDirty else { return true }
        if fileURL != nil { return save() }
        let alert = NSAlert()
        alert.messageText = String(format: t("¿Guardar los cambios de “%@”?"), title)
        alert.informativeText = t("Si no los guardas, se perderán.")
        alert.addButton(withTitle: t("Guardar…"))
        alert.addButton(withTitle: t("No guardar"))
        alert.addButton(withTitle: t("Cancelar"))
        switch alert.runModal() {
        case .alertFirstButtonReturn: return saveAs()
        case .alertSecondButtonReturn: isDirty = false; return true
        default: return false
        }
    }

    func openPanel() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        guard panel.runModal() == .OK else { return }
        for url in panel.urls { openLocalItem(url) }
    }

    private func openLocalItem(_ url: URL) {
        do {
            let values = try url.resourceValues(forKeys: FileNode.resourceKeys)
            try FileNode.file(url, values: values).open(from: self)
        } catch {
            self.error = errorMessage(error)
        }
    }

    /// Opens `url` in this tab. `quiet` skips the error alert (restored tabs whose file moved);
    /// `remember` off keeps restored tabs out of the recent files.
    func open(_ url: URL, quiet: Bool = false, remember: Bool = true) {
        guard url != fileURL || !isDirty else { return }
        guard confirmDiscard() else { return }
        do {
            let viewer = FileTypes.viewer(of: url)
            let file = try viewer == nil ? readFile(url) : checkedForViewer(url)
            reloadWork?.cancel()
            isPastedDocument = false
            isNewNote = false
            localKind = viewer.map(DocumentKind.viewer) ?? FileTypes.kind(of: url, source: file.text)
            encoding = file.encoding
            logWindow = file.logWindow
            fileURL = url
            remoteURL = nil
            lastWritten = file.text
            lastBytes = file.bytes
            if !prefs.alwaysLoadRemoteImages { remoteImagesAllowed = false }
            // The live Markdown editor means nothing for code; logs are only read.
            if kind.isReadOnly || (!kind.isMarkdown && mode == .edit) { mode = .read }
            followsEnd = true
            replaceSource(file.text)
            let remembered = ReadingPositions.offset(for: url).map { ScrollTarget.source($0) }
            scrollRequest = ScrollRequest(id: scrollRequest.id + 1, target: kind == .log ? .bottom : (remembered ?? .top))
            if remember { prefs.addRecent(url) }
            watch(url)
        } catch {
            if !quiet { self.error = "\(t("No se pudo abrir")) \(url.lastPathComponent). \(errorMessage(error))" }
        }
    }

    private struct FileContent {
        var text = ""
        var encoding = TextEncoding.utf8
        /// Of what was read.
        var bytes: SHA256Digest?
        /// For a long log, of which only the end is read, starting at a line: where that is in the file.
        var logWindow: (readLength: Int, tailStart: Int)?
    }

    /// A file for a viewer: the viewer reads it, the document itself stays empty.
    private func checkedForViewer(_ url: URL) throws -> FileContent {
        guard FileManager.default.isReadableFile(atPath: url.path) else {
            throw CocoaError(FileManager.default.fileExists(atPath: url.path) ? .fileReadNoPermission : .fileReadNoSuchFile)
        }
        return FileContent()
    }

    private func readFile(_ url: URL) throws -> FileContent {
        let values = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
        let size = values.fileSize ?? Int.max
        guard values.isRegularFile == true else { throw ReaderError.tooLarge }
        // A log can grow without limit; what matters is its end.
        if FileTypes.kind(of: url) == .log, size > Self.logTail {
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            let offset = size - Self.logTail
            try handle.seek(toOffset: UInt64(offset))
            var data = try handle.readToEnd() ?? Data()
            let readLength = offset + data.count
            // The cut is moved past the first LF byte, so the shown text starts at a line (CR LF counts as one character in Swift).
            var tailStart = offset
            if let newline = data.firstIndex(of: 0x0A) {
                tailStart = offset + (newline - data.startIndex) + 1
                data = data[(newline + 1)...]
            }
            let bytes = SHA256.hash(data: data)
            let decoded = known(bytes, in: url) ?? FileTypes.decode(data)
            return FileContent(text: decoded?.text ?? String(decoding: data, as: UTF8.self), encoding: decoded?.encoding ?? .utf8,
                               bytes: bytes, logWindow: (readLength, tailStart))
        }
        guard size <= Self.sizeLimit else { throw ReaderError.tooLarge }
        let data = try Data(contentsOf: url)
        let bytes = SHA256.hash(data: data)
        guard let decoded = known(bytes, in: url) ?? FileTypes.decode(data) else { throw ReaderError.invalidText }
        return FileContent(text: decoded.text, encoding: decoded.encoding, bytes: bytes)
    }

    /// The text and encoding of bytes this document last read or wrote.
    private func known(_ bytes: SHA256Digest, in url: URL) -> (text: String, encoding: TextEncoding)? {
        url == fileURL && bytes == lastBytes ? lastWritten.map { ($0, encoding) } : nil
    }

    private static let logTail = 2_000_000
    private static let sizeLimit = 5_000_000

    private func detach() {
        watcher?.cancel()
        watcher = nil
        reloadWork?.cancel()
        fileURL = nil
        remoteURL = nil
        lastWritten = nil
        lastBytes = nil
        logWindow = nil
        encoding = .utf8
    }

    private var localizedWelcome: String {
        switch prefs.resolvedLanguage {
        case "zh-Hans": return welcomeMarkdownChinese
        case "es": return welcomeMarkdown
        default: return welcomeMarkdownEnglish
        }
    }

    func welcome() {
        guard confirmDiscard() else { return }
        detach()
        isPastedDocument = false
        isNewNote = false
        mode = .read
        welcomeLanguage = prefs.resolvedLanguage
        replaceSource(localizedWelcome)
        scrollRequest = ScrollRequest(id: scrollRequest.id + 1, target: .top)
    }

    func presentPasteEditor() {
        pasteDraft = isPastedDocument ? source : ""
        showPasteEditor = true
    }

    func newNote() {
        guard confirmDiscard() else { return }
        detach()
        isPastedDocument = false
        isNewNote = true
        replaceSource("# " + t("Nueva nota") + "\n\n")
        mode = .edit
    }

    // MARK: Images in the editor

    /// The `assets` folder next to the document, where pasted and dropped images go.
    private func assetsFolder() -> URL? {
        guard let file = fileURL else {
            error = t("Guarda el documento antes de añadir imágenes; se guardan junto a él.")
            return nil
        }
        let folder = file.deletingLastPathComponent().appendingPathComponent("assets", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    private func uniqueName(_ base: String, ext: String, in folder: URL) -> String {
        let clean = base.lowercased().replacingOccurrences(of: #"[^a-z0-9\-_]+"#, with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        var name = "\(clean.isEmpty ? "image" : clean).\(ext)"
        var number = 2
        while FileManager.default.fileExists(atPath: folder.appendingPathComponent(name).path) {
            name = "\(clean.isEmpty ? "image" : clean)-\(number).\(ext)"
            number += 1
        }
        return name
    }

    /// Saves a pasted image as PNG in `assets/` and returns the Markdown that shows it.
    func saveImage(_ image: NSImage) -> String? {
        guard let folder = assetsFolder(),
              let tiff = image.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { return nil }
        let stamp = Date().formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false)).replacingOccurrences(of: ":", with: "")
        let name = uniqueName((fileURL?.deletingPathExtension().lastPathComponent ?? "image") + "-" + stamp, ext: "png", in: folder)
        do {
            try png.write(to: folder.appendingPathComponent(name))
            return "![](assets/\(name))"
        } catch {
            self.error = error.localizedDescription
            return nil
        }
    }

    /// A dropped image file: referenced where it is when it lives beside the document, copied into `assets/` otherwise.
    func insertImage(file image: URL) {
        guard kind.isMarkdown, !isReadOnly, let document = fileURL?.deletingLastPathComponent() else {
            if fileURL == nil { error = t("Guarda el documento antes de añadir imágenes; se guardan junto a él.") }
            return
        }
        var relative: String
        if image.standardizedFileURL.path.hasPrefix(document.standardizedFileURL.path + "/") {
            relative = String(image.standardizedFileURL.path.dropFirst(document.standardizedFileURL.path.count + 1))
        } else {
            guard let folder = assetsFolder() else { return }
            let name = uniqueName(image.deletingPathExtension().lastPathComponent, ext: image.pathExtension.lowercased(), in: folder)
            do { try FileManager.default.copyItem(at: image, to: folder.appendingPathComponent(name)) } catch {
                self.error = error.localizedDescription
                return
            }
            relative = "assets/" + name
        }
        relative = relative.replacingOccurrences(of: " ", with: "%20")
        if mode == .read { mode = .edit }
        let alt = image.deletingPathExtension().lastPathComponent
        DispatchQueue.main.async { [weak self] in self?.document?.insert("![\(alt)](\(relative))") }
    }

    // MARK: Running

    let runner = ScriptRunner()

    /// Syntax inferred from text alone never enables script execution.
    var isShellScript: Bool { fileURL.map { FileTypes.kind(of: $0) == .code(language: "shell") } ?? false }

    /// Runs this .sh file with the interpreter its first line asks for.
    func runScript() {
        guard isShellScript, let file = fileURL else { return }
        if isDirty { save() }
        let folder = file.deletingLastPathComponent()
        let firstLine = source.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? ""
        let interpreter = firstLine.hasPrefix("#!") ? String(firstLine.dropFirst(2)).trimmingCharacters(in: .whitespaces) : "/bin/sh"
        let quoted = "'" + file.path.replacingOccurrences(of: "'", with: "'\\''") + "'"
        guard ScriptRunner.confirm(source, title: file.lastPathComponent, folder: folder, prefs: prefs) else { return }
        runner.run(interpreter + " " + quoted, title: file.lastPathComponent, in: folder)
    }

    /// Runs a shell code block from this document, in its folder.
    func runCode(_ code: String, language: String?) {
        guard remoteURL == nil else { return }
        if isShellScript { runScript(); return }
        guard kind.isMarkdown else { return }
        let folder = TerminalLauncher.folder(for: self)
        let title = (language ?? "shell") + " · " + self.title
        guard ScriptRunner.confirm(code, title: title, folder: folder, prefs: prefs) else { return }
        runner.run(code, title: title, in: folder)
    }

    func openInTerminal() { TerminalLauncher.open(TerminalLauncher.folder(for: self)) }

    /// Asks for a link to read, suggesting the one on the clipboard.
    func promptForLink() {
        let alert = NSAlert()
        alert.messageText = t("Abrir enlace")
        alert.informativeText = t("Un archivo Markdown o de texto en la web, un README de GitHub o un gist.")
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 360, height: 24))
        field.placeholderString = "https://github.com/owner/repo"
        if let link = NSPasteboard.general.string(forType: .string).flatMap(WebSources.link(in:)) { field.stringValue = link.absoluteString }
        alert.accessoryView = field
        alert.addButton(withTitle: t("Abrir"))
        alert.addButton(withTitle: t("Cancelar"))
        alert.window.initialFirstResponder = field
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        var text = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty, !text.contains("://") { text = "https://" + text }
        guard let url = WebSources.link(in: text) else {
            error = t("Escribe un enlace que empiece con https://")
            return
        }
        DocumentRouter.shared.openRemote(url, from: self)
    }

    /// Reads a document from the web: Markdown or any text file behind the link.
    func openRemote(_ url: URL) {
        guard WebSources.isWeb(url) else { return }
        guard remoteURL == url || confirmDiscard() else { return }
        isLoadingRemote = true
        loadingURL = url
        Task { @MainActor in
            defer { isLoadingRemote = false; loadingURL = nil }
            do {
                let page = try await WebSources.fetch(url)
                detach()
                isPastedDocument = false
                isNewNote = false
                remoteURL = page.source
                if !prefs.alwaysLoadRemoteImages { remoteImagesAllowed = false }
                if mode == .edit { mode = .read }
                replaceSource(page.text)
                scrollRequest = ScrollRequest(id: scrollRequest.id + 1, target: .top)
            } catch {
                self.error = "\(t("No se pudo abrir")) \(url.absoluteString). \(webMessage(error))"
            }
        }
    }

    private func webMessage(_ error: Error) -> String {
        switch error {
        case WebSources.Failure.status(let code): return String(format: t("El servidor respondió %d."), code)
        case WebSources.Failure.tooLarge: return t("Elige un archivo de texto UTF-8 de hasta 5 MB.")
        case WebSources.Failure.notText: return t("El enlace no lleva a un archivo de texto.")
        default: return error.localizedDescription
        }
    }

    /// The bundled changelog, shown as a document like any other.
    @discardableResult
    func readChangelog() -> Bool {
        guard let url = Bundle.main.url(forResource: "CHANGELOG", withExtension: "md"),
              let text = try? String(contentsOf: url, encoding: .utf8) else { return false }
        guard confirmDiscard() else { return false }
        detach()
        isPastedDocument = false
        isNewNote = false
        replaceSource(text)
        isChangelog = true
        scrollRequest = ScrollRequest(id: scrollRequest.id + 1, target: .top)
        return true
    }

    @discardableResult

    func readPastedText(_ text: String) -> Bool {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        if let link = WebSources.link(in: text) {
            showPasteEditor = false
            openRemote(link)
            return true
        }
        guard text.utf8.count <= 5_000_000 else {
            error = t("Elige un archivo de texto UTF-8 de hasta 5 MB.")
            return false
        }
        guard confirmDiscard() else { return false }
        detach()
        isNewNote = false
        isPastedDocument = true
        replaceSource(text)
        scrollRequest = ScrollRequest(id: scrollRequest.id + 1, target: .top)
        showPasteEditor = false
        return true
    }

    func readClipboard() {
        if let text = NSPasteboard.general.string(forType: .string), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            readPastedText(text)
        } else { presentPasteEditor() }
    }

    /// True for a moment after copying, while the toolbar button shows a check mark.
    @Published private(set) var justCopied = false
    private var copiedReset: DispatchWorkItem?
    /// Only the end of a long log is read, so only that can be copied.
    var showsOnlyLogEnd: Bool { logWindow != nil }
    /// While a link downloads, the tab names the new page but still holds the old text.
    var canCopyAll: Bool { kind.viewer == nil && !isBlank && !isLoadingRemote }

    /// Puts the whole source on the clipboard, with unsaved edits, whatever the mode or the selection.
    /// An empty document leaves the clipboard alone.
    func copyAll(to board: NSPasteboard = .general) {
        guard canCopyAll, !source.isEmpty else { NSSound.beep(); return }
        board.clearContents()
        board.setString(source, forType: .string)
        justCopied = true
        copiedReset?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.justCopied = false }
        copiedReset = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
    }

    /// Copies a file from its context menu: the text of the tab that has it open, or else what is on disk.
    func copyAll(of url: URL, to board: NSPasteboard = .general) {
        let file = url.standardizedFileURL
        if let open = ([self] + DocumentRouter.shared.all).first(where: { $0.fileURL?.standardizedFileURL == file }) {
            open.copyAll(to: board)
            return
        }
        guard let text = DocumentActions.source(of: url) else {
            error = String(format: t("No se pudo copiar %@. Solo se copian archivos de texto de hasta 5 MB."), url.lastPathComponent)
            return
        }
        guard !text.isEmpty else { NSSound.beep(); return }
        board.clearContents()
        board.setString(text, forType: .string)
    }

    /// Dismisses the innermost sheet, popover, or tab (Command-W).
    func closeFrontmost() {
        if showPasteEditor { showPasteEditor = false; return }
        if showShortcuts { showShortcuts = false; return }
        if showDefaultAppGuide { showDefaultAppGuide = false; return }
        if showQuickSettings { showQuickSettings = false; return }
        workbench?.close(self)
    }

    /// Something (a sheet or popover) is shown on top of the document.
    var hasOverlay: Bool { showPasteEditor || showShortcuts || showDefaultAppGuide || showQuickSettings }

    // MARK: Workspace

    func openWorkspacePanel() { workbench?.openWorkspacePanel() }

    // MARK: Rendering

    func renderNow() {
        renderWork?.cancel()
        renderPending = false
        renderKey = currentRenderKey
        let renderer = MarkdownRenderer(size: fontSize, baseURL: (fileURL ?? remoteURL)?.deletingLastPathComponent(), accent: accentNSColor, language: resolvedLanguage)
        renderer.dark = isDark
        renderer.maxImageWidth = min(columnWidth, 1200)
        renderer.allowsRunning = remoteURL == nil && (kind.isMarkdown || isShellScript)
        renderer.remoteImage = { [weak self] url in self?.cachedRemoteImage(url) }
        let dark = isDark
        renderer.mermaid = { code in MermaidRenderer.shared.result(for: code, dark: dark) }
        let mathSize = fontSize
        renderer.math = { tex, display in MathRenderer.shared.result(for: tex, display: display, dark: dark, size: mathSize) }
        rendered = kind.isMarkdown ? renderer.render(source) : renderer.render(file: source, kind: kind)
        renderedTextVersion = textVersion
        renderVersion += 1
        wordCount = resolvedLanguage == "zh-Hans" ? chineseReadingCount : source.split(whereSeparator: { $0.isWhitespace }).count
        lineCount = source.isEmpty ? 0 : source.reduce(into: 1) { if $1 == "\n" { $0 += 1 } }
        let slides = kind.isMarkdown && source.contains("\n---") && Slides.split(source).count > 1
        if hasSlides != slides { hasSlides = slides }
        if remoteImagesAllowed { loadRemoteImages() }
    }

    /// Count Han characters individually and each run of letters or digits as one word.
    private var chineseReadingCount: Int {
        var count = 0
        var inWord = false
        for scalar in source.unicodeScalars {
            if scalar.properties.isIdeographic {
                count += 1
                inWord = false
            } else if CharacterSet.alphanumerics.contains(scalar) {
                if !inWord { count += 1 }
                inWord = true
            } else {
                inWord = false
            }
        }
        return count
    }

    /// Kept for callers that still rebuild explicitly.
    func rebuild() { renderNow() }

    func editorDidChange(_ text: String) {
        source = text
        if !isDirty { isDirty = true }
        renderPending = true
        renderWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.renderNow() }
        renderWork = work
        let delay: Double = mode == .read ? 0.05 : (mode == .split ? 0.18 : 0.35)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
        scheduleAutosave()
    }

    func toggleTask(at offset: Int) {
        // In a notebook the offset is not a place in the source.
        guard kind.isMarkdown else { return }
        if let document {
            document.toggleTask(at: offset)
            return
        }
        let text = source as NSString
        guard offset + 2 < text.length, text.character(at: offset) == 91 else { return }
        let checked = text.character(at: offset + 1) != 32
        editorDidChange(text.replacingCharacters(in: NSRange(location: offset + 1, length: 1), with: checked ? " " : "x"))
        renderNow()
    }

    // MARK: Saving

    private func scheduleAutosave() {
        saveWork?.cancel()
        guard fileURL != nil, !isReadOnly else { return }
        let work = DispatchWorkItem { [weak self] in _ = self?.save() }
        saveWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.9, execute: work)
    }

    @discardableResult
    func save() -> Bool {
        saveWork?.cancel()
        guard !kind.isReadOnly else { return true }
        // A web page is kept by saving a copy of it.
        if remoteURL != nil { return saveAs() }
        guard let fileURL else { return saveAs() }
        // Another kind of file took its place a moment ago: there is nothing to save over it.
        if !isDirty, FileTypes.viewer(of: fileURL) != nil { loadFromDisk(fileURL); return true }
        return write(to: fileURL)
    }

    @discardableResult
    func saveAs() -> Bool {
        // The whole file is copied: a viewer has no text, and of a long log only the end is here.
        if kind.isReadOnly, let fileURL {
            guard let copy = DocumentActions.saveCopy(of: fileURL, prefs: prefs) else { return false }
            workbench?.refreshWorkspace()
            open(copy)
            return true
        }
        let panel = NSSavePanel()
        let original = fileURL ?? remoteURL
        let ext = kind.isMarkdown ? "md" : (original?.pathExtension.isEmpty == false ? original!.pathExtension : "txt")
        panel.allowedContentTypes = [UTType(filenameExtension: ext) ?? .plainText]
        panel.nameFieldStringValue = (fileURL.map { $0.deletingPathExtension().lastPathComponent } ?? (remoteURL != nil ? title : suggestedName)) + "." + ext
        guard panel.runModal() == .OK, let url = panel.url else { return false }
        guard write(to: url) else { return false }
        // The file may be new to the working folder, and the tree only lists what a scan found.
        workbench?.refreshWorkspace()
        isPastedDocument = false
        isNewNote = false
        localKind = FileTypes.kind(of: url, source: source)
        fileURL = url
        remoteURL = nil
        prefs.addRecent(url)
        watch(url)
        renderNow()
        return true
    }

    private var suggestedName: String {
        let heading = outline.first?.title.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let cleaned = heading.components(separatedBy: CharacterSet(charactersIn: "/:\\?%*|\"<>")).joined()
        return cleaned.isEmpty ? t("Sin título") : String(cleaned.prefix(60))
    }

    private func write(to url: URL) -> Bool {
        let (data, encoding) = encodedSource()
        // The text being replaced is kept first, so any save can be undone from Version History.
        History.snapshot(before: source, at: url)
        do {
            try data.write(to: url, options: .atomic)
            self.encoding = encoding
            lastBytes = SHA256.hash(data: data)
            lastWritten = source
            isDirty = false
            lastSaved = Date()
            workbench?.refreshGitStatus()
            return true
        } catch {
            self.error = "\(t("No se pudo guardar")): \(error.localizedDescription)"
            return false
        }
    }

    /// Asked when the text has characters its encoding does not, such as an emoji in a GBK file.
    /// Only encodings that hold the text, in a file that can be opened again, are offered.
    lazy var chooseEncoding: ([TextEncoding]) -> TextEncoding = { [unowned self] options in
        let alert = NSAlert()
        alert.messageText = String(format: t("“%@” tiene caracteres que no existen en GBK"), title)
        alert.informativeText = t("UTF-8 sirve en casi todas partes. GB18030 sigue siendo legible para los programas chinos, salvo los más antiguos.")
        for option in options { alert.addButton(withTitle: t(option == .utf8 ? "Guardar en UTF-8" : "Guardar en GB18030")) }
        return options[alert.runModal().rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue]
    }

    /// The text as it is stored on disk, and the encoding that took.
    func encodedSource() -> (data: Data, encoding: TextEncoding) {
        if let data = encoding.data(for: source) { return (data, encoding) }
        var options: [TextEncoding: Data] = [:]
        // A few private-use characters are not in GB18030 either.
        for option in [TextEncoding.utf8, .gb18030] { options[option] = option.data(for: source) }
        let fitting = options.filter { $0.value.count <= Self.sizeLimit }
        if !fitting.isEmpty { options = fitting }
        let chosen = chooseEncoding([.utf8, .gb18030].filter { options[$0] != nil })
        return (options[chosen]!, chosen)
    }

    func reload() {
        if let remoteURL { openRemote(remoteURL); return }
        guard let url = fileURL else { return }
        if isDirty {
            let alert = NSAlert()
            alert.messageText = t("¿Descartar tus cambios y volver a cargar el archivo?")
            alert.addButton(withTitle: t("Volver a cargar"))
            alert.addButton(withTitle: t("Cancelar"))
            guard alert.runModal() == .alertFirstButtonReturn else { return }
            saveWork?.cancel()
            isDirty = false
        }
        loadFromDisk(url, force: true)
    }

    /// What the file watcher does when the file changed.
    func reloadIfChanged() { if let fileURL { loadFromDisk(fileURL) } }

    private func loadFromDisk(_ url: URL, force: Bool = false) {
        do {
            // Another kind of file took its place, such as a presentation where a pointer to it was.
            if !isDirty, FileTypes.viewer(of: url) != kind.viewer {
                open(url, remember: false)
                viewerController.reload()
                refreshGitLines(base: true)
                return
            }
            if kind.viewer != nil {
                _ = try checkedForViewer(url)
                watch(url)
                viewerController.reload()
                return
            }
            let file = try readFile(url)
            watch(url)
            // This app's own saves come back here too; only a change from outside counts.
            if file.bytes == lastBytes, !force { return }
            let updated = file.text
            if !force && (updated == lastWritten || updated == source || isDirty) {
                // The same text stored another way: this document follows, with its edits.
                if updated == lastWritten || updated == source {
                    encoding = file.encoding
                    lastWritten = updated
                    lastBytes = file.bytes
                }
                return
            }
            logWindow = file.logWindow
            encoding = file.encoding
            lastWritten = updated
            lastBytes = file.bytes
            let top = currentHeading
            let following = kind == .log && followsEnd
            localKind = FileTypes.kind(of: url, source: updated)
            source = updated
            contentVersion += 1
            didReplaceDocument = false
            renderNow()
            currentHeading = top
            if following { scrollRequest = ScrollRequest(id: scrollRequest.id + 1, target: .bottom) }
            // A change from outside, such as a checkout, often moves the index too.
            refreshGitLines(base: true)
        } catch { self.error = "\(t("No se pudo actualizar el documento.")) \(errorMessage(error))" }
    }

    private func errorMessage(_ error: Error) -> String {
        if let error = error as? ReaderError { return t(error.key) }
        return error.localizedDescription
    }

    private func watch(_ url: URL) {
        watcher?.cancel()
        let fd = Darwin.open(url.path, O_EVTONLY)
        guard fd >= 0 else { return }
        let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: [.write, .rename, .delete], queue: .main)
        source.setEventHandler { [weak self] in
            self?.reloadWork?.cancel()
            let work = DispatchWorkItem { [weak self] in
                self?.reloadIfChanged()
            }
            self?.reloadWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: work)
        }
        source.setCancelHandler { Darwin.close(fd) }
        watcher = source
        source.resume()
    }

    /// Compares the text with the staged one again once typing has paused, whatever changed the text.
    private func scheduleLineChanges() {
        lineChangesWork?.cancel()
        guard showsLineChanges else { return }
        let work = DispatchWorkItem { [weak self] in self?.refreshGitLines(base: false) }
        lineChangesWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + lineChangesDelay, execute: work)
    }

    private func forgetGitLines(keepingTracked: Bool = false) {
        gitGeneration += 1
        lineChangesWork?.cancel()
        stagedContent = nil
        if isGitTracked, !keepingTracked { isGitTracked = false }
        if lineChanges != nil { lineChanges = nil }
    }

    /// Runs when a file is opened or changes on disk, when the switch changes, when the app comes back to the front
    /// (staging and committing happen elsewhere), and after typing pauses. `base` rereads the index first.
    /// While the marks are off only whether the file is tracked is checked, so the footer can offer the switch.
    func refreshGitLines(base: Bool) {
        if base { gitNeedsBase = true; gitStale = false }
        guard !gitJobRunning, let url = fileURL, kind.viewer == nil else { return }
        let enabled = showsLineChanges, fetch = gitNeedsBase
        guard fetch || (enabled && stagedContent != nil && lineChanges?.textVersion != textVersion) else { return }
        gitNeedsBase = false
        gitJobRunning = true
        let generation = gitGeneration, version = textVersion, staged = stagedContent, comparesText = logWindow == nil
        let current: LineDiffSource = logWindow.map { .logFile(url, readLength: $0.readLength, tailStart: $0.tailStart) } ?? .text(source)
        Task.detached(priority: .utility) { [weak self] in
            await GitLineQueue.shared.acquire()
            var tracked: Bool?
            var base = staged
            var changes: [LineChange]?
            // The tab may have closed, or the file or the switch changed, while this waited for its turn.
            // gitAvailable is checked here, off the main thread: its first read waits for a process, and a wait on
            // the main thread runs queued blocks that would read it again before it is set.
            if GitStatus.gitAvailable, await MainActor.run(body: { [weak self] in self?.gitGeneration == generation }) {
                if fetch {
                    if enabled { base = GitLines.stagedContent(of: url) } else { base = nil }
                    // The two texts are compared as UTF-8, whatever each is stored in.
                    if comparesText, let text = base.flatMap(FileTypes.decode)?.text { base = Data(text.utf8) }
                    tracked = enabled ? base != nil : GitLines.isTracked(url)
                }
                changes = enabled ? base.flatMap { GitLines.changes(base: $0, current: current) } : nil
            }
            await GitLineQueue.shared.release()
            await MainActor.run { [weak self, base, tracked] in
                guard let self else { return }
                self.gitJobRunning = false
                if generation == self.gitGeneration {
                    if let tracked, tracked != self.isGitTracked { self.isGitTracked = tracked }
                    if fetch { self.stagedContent = base }
                    if let changes, version == self.textVersion { self.lineChanges = GitLineResult(textVersion: version, changes: changes) }
                }
                if self.gitNeedsBase {
                    self.refreshGitLines(base: false)
                } else if version != self.textVersion {
                    self.scheduleLineChanges()
                }
            }
        }
    }

    // MARK: Modes and navigation

    func setMode(_ new: DocumentMode) {
        var new = new
        // Code and data have no live Markdown editor; logs are only read.
        if kind.isReadOnly { new = .read } else if !kind.isMarkdown || remoteURL != nil, new == .edit { new = .source }
        guard mode != new else { return }
        mode = new
    }

    /// Focus mode hides everything but the text; the same command brings it all back.
    func toggleFocus() {
        withAnimation(.snappy(duration: 0.28)) {
            if !focusMode, mode == .split { mode = .read }
            focusMode.toggle()
        }
    }

    func toggleEditing() {
        if !kind.isMarkdown { setMode(mode == .read ? .source : .read); return }
        setMode(mode == .edit || mode == .source ? .read : lastEditMode)
    }

    func format(_ action: FormatAction) {
        guard kind.isMarkdown else { return }
        if mode == .read { mode = .edit }
        DispatchQueue.main.async { [weak self] in self?.document?.perform(action) }
    }

    func find(_ action: NSTextFinder.Action) {
        guard kind.viewer == nil else { return }
        if action == .showFindInterface { findRequest += 1 } else { document?.find(action) }
    }

    /// Text size, or the size of the picture or page in a viewer.
    func zoom(_ delta: Double) {
        if kind.viewer != nil { viewerController.zoom(delta); return }
        fontSize = min(28, max(12, fontSize + delta))
    }

    func resetZoom() {
        if kind.viewer != nil { viewerController.fit(); return }
        fontSize = 17
    }

    func navigate(_ item: OutlineItem) {
        currentHeading = item.id
        scrollRequest = ScrollRequest(id: scrollRequest.id + 1, target: .heading(item))
    }

    func navigateRelative(_ delta: Int) {
        guard !outline.isEmpty else { return }
        let index = currentHeading.flatMap { id in outline.firstIndex { $0.id == id } } ?? (delta > 0 ? -1 : outline.count)
        let target = min(outline.count - 1, max(0, index + delta))
        navigate(outline[target])
    }

    func setCurrentHeading(_ id: Int?, progress: Double) {
        currentHeading = id
        let percent = Int((progress * 100).rounded())
        if progressTracker.percent != percent { progressTracker.percent = percent }
    }

    /// Handles links clicked in the document. Returns true when MD Lite handled it.
    @discardableResult
    func follow(_ url: URL) -> Bool {
        if let target = WikiLinks.target(of: url) {
            // After the click has focused this document, or that would select its tab again.
            DispatchQueue.main.async { self.openWikiLink(target) }
            return true
        }
        if url.scheme == "x-mdlite-anchor" {
            let anchor = (url.absoluteString.dropFirst("x-mdlite-anchor:".count).removingPercentEncoding ?? "").lowercased()
            if let item = outline.first(where: { $0.anchor == anchor || GFM.slug($0.title) == anchor }) { navigate(item) }
            return true
        }
        if url.isFileURL {
            DispatchQueue.main.async { self.openLocalItem(url) }
            return true
        }
        // A link from a web document to another Markdown file stays in MD Lite.
        if WebSources.isWeb(url), FileTypes.kind(of: url) == .markdown {
            DocumentRouter.shared.openRemote(url, from: self)
            return true
        }
        NSWorkspace.shared.open(url)
        return true
    }

    /// Opens the document a `[[link]]` names, or offers to start it next to this one.
    func openWikiLink(_ target: String) {
        let files = workbench.map { FolderSearch.files(in: $0.workspaceTree) } ?? []
        if let found = WikiLinks.resolve(target, from: fileURL, in: files) {
            DocumentRouter.shared.open(found, from: self)
            return
        }
        guard let folder = fileURL?.deletingLastPathComponent() ?? workbench?.workspace else { NSSound.beep(); return }
        let path = target.components(separatedBy: "#")[0]
        let name = (path as NSString).pathExtension.isEmpty ? path + ".md" : path
        let file = folder.appendingPathComponent(name)
        let alert = NSAlert()
        alert.messageText = String(format: t("“%@” todavía no existe"), (path as NSString).lastPathComponent)
        alert.informativeText = String(format: t("¿Crear %@ en %@?"), name, folder.lastPathComponent)
        alert.addButton(withTitle: t("Crear nota"))
        alert.addButton(withTitle: t("Cancelar"))
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        do {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try "# \((path as NSString).lastPathComponent)\n\n".write(to: file, atomically: true, encoding: .utf8)
            workbench?.refreshWorkspace()
            DocumentRouter.shared.open(file, from: self)
        } catch {
            self.error = "\(t("No se pudo guardar")): \(error.localizedDescription)"
        }
    }

    // MARK: Remote images

    func cachedRemoteImage(_ url: URL) -> NSImage? { remoteImagesAllowed ? remoteCache[url] : nil }

    func allowRemoteImages() {
        remoteImagesAllowed = true
        loadRemoteImages()
        renderNow()
    }

    private func loadRemoteImages() {
        let pending = rendered.remoteImages.filter { remoteCache[$0] == nil && !remoteLoading.contains($0) }
        guard !pending.isEmpty else { return }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 15
        let session = URLSession(configuration: configuration)
        for url in pending.prefix(60) {
            remoteLoading.insert(url)
            Task { [weak self] in
                let data = try? await session.data(from: url).0
                await MainActor.run {
                    guard let self else { return }
                    self.remoteLoading.remove(url)
                    if let data, data.count < 15_000_000, let image = NSImage(data: data) { self.remoteCache[url] = image }
                    if self.remoteLoading.isEmpty { self.renderNow() }
                }
            }
        }
    }

    var blockedRemoteImages: Int { remoteImagesAllowed ? 0 : rendered.remoteImages.count }
}

private enum ReaderError: LocalizedError {
    case tooLarge, invalidText
    var key: String {
        self == .tooLarge ? "Elige un archivo de texto de hasta 5 MB." : "No es un archivo de texto en UTF-8, UTF-16, GBK o GB18030."
    }
    var errorDescription: String? { key }
}

let welcomeMarkdown = """
# Un espacio para tus ideas.

Menos interfaz. Más claridad. **MD Lite** lee y edita Markdown en una experiencia tranquila, precisa y completamente nativa.

> [!TIP]
> Pulsa **⌘E** para editar este mismo texto y **⌘/** para ver todos los atajos.

## Tres formas de ver

| Modo | Atajo | Para qué |
| --- | :---: | --- |
| Lectura | ⌘1 | Leer el documento terminado |
| Editor | ⌘2 | Escribir con el formato a la vista |
| Código | ⌘3 | Ver y editar el Markdown puro |
| Dividida | ⌘4 | Código y lectura lado a lado |

En el editor, las marcas como `**` o `#` aparecen solo en la línea donde escribes. **⌘Z** deshace y **⇧⌘Z** rehace.

## Lo esencial, bien hecho

- [x] Abre un archivo con **⌘O** o arrástralo a la ventana.
- [x] Guarda con **⌘S**; los archivos abiertos se guardan solos.
- [x] Abre una carpeta con **⇧⌘O** y cada documento en su pestaña (**⌘T**).
- [ ] Marca esta tarea con un clic.

### Código que se lee bien

```swift
struct Idea: View {
    var body: some View {
        Text("Menos, pero mejor.")
    }
}
```

### Diagramas

```mermaid
flowchart LR
    Idea --> Escribir --> Leer
```

## Hecho para tu Mac

SwiftUI en la superficie. TextKit en cada línea. Sin cuentas, sin servicios y sin distracciones. Consulta la [guía de Markdown](https://www.markdownguide.org/basic-syntax/) o la especificación [GFM](https://github.github.com/gfm/).

---

**Abierto por naturaleza.** Código abierto bajo licencia MIT.
"""

let welcomeMarkdownEnglish = """
# A little space for your ideas.

Less interface. More clarity. **MD Lite** reads and edits Markdown in a calm, precise, and entirely native experience.

> [!TIP]
> Press **⌘E** to edit this very text and **⌘/** to see every shortcut.

## Three ways to look

| Mode | Shortcut | What for |
| --- | :---: | --- |
| Reading | ⌘1 | Read the finished document |
| Editor | ⌘2 | Write with formatting in view |
| Source | ⌘3 | See and edit plain Markdown |
| Split | ⌘4 | Source and reading side by side |

In the editor, markers such as `**` or `#` appear only on the line you are typing. **⌘Z** undoes and **⇧⌘Z** redoes.

## The essentials, done well

- [x] Open a file with **⌘O** or drop it into the window.
- [x] Save with **⌘S**; open files save themselves.
- [x] Open a folder with **⇧⌘O** and each document in its own tab (**⌘T**).
- [ ] Check this task with a click.

### Code that reads well

```swift
struct Idea: View {
    var body: some View {
        Text("Less, but better.")
    }
}
```

### Diagrams

```mermaid
flowchart LR
    Idea --> Write --> Read
```

## Made for your Mac

SwiftUI on the surface. TextKit in every line. No accounts, no services, no distractions. Explore the [Markdown guide](https://www.markdownguide.org/basic-syntax/) or the [GFM spec](https://github.github.com/gfm/).

---

**Open by nature.** Open source under the MIT license.
"""

private let welcomeMarkdownChinese = """
# 欢迎使用 MD Lite

按 **⇧⌘O** 打开项目文件夹，在左侧文件树中选一篇文档开始阅读。也可以按 **⌘O** 打开文件，或直接把文件拖到窗口里。

> [!TIP]
> 右侧的**文档大纲**可按章节跳转，点击工具栏右侧的列表按钮收起或展开。按 **⌘E** 切换阅读与编辑，按 **⌘/** 查看快捷键。

## 选择视图

| 模式 | 快捷键 | 用途 |
| --- | :---: | --- |
| 阅读 | ⌘1 | 查看排版后的文档 |
| 编辑 | ⌘2 | 在正文中直接修改内容 |
| 源码 | ⌘3 | 查看和编辑 Markdown 原文 |
| 分屏 | ⌘4 | 对照源码与阅读效果 |

## 浏览项目

- **⌥⌘P** 按文件名快速打开文档。
- **⌥⇧⌘F** 在当前文件夹中搜索内容。
- **⌘F** 查找当前文档中的文字。
- **⌘T** 新建标签页，按住 **⌘** 点击文件可在新标签页打开。
- **⇧⌘F** 进入专注模式，按 **Esc** 退出。

## 编辑与保存

新笔记按 **⌘S** 选择保存位置。已有的本地文件会自动保存。按 **⌘Z** 撤销，按 **⇧⌘Z** 重做。

- [x] 打开欢迎文档
- [ ] 点击方框试试任务列表

### 代码与图表

~~~swift
let title = "我的第一篇笔记"
~~~

~~~mermaid
flowchart LR
    A[打开项目] --> B[选择文档] --> C[阅读]
~~~

更多用法请参考 [Markdown 指南](https://www.markdownguide.org/basic-syntax/) 和 [GFM 规范](https://github.github.com/gfm/)。
"""
