import AppKit
import Combine
import SwiftUI

/// What a window (tab) shows. Codable so macOS can restore tabs on relaunch.
struct DocumentTarget: Codable, Hashable {
    var id = UUID()
    var url: URL?
    var workspace: URL?
    /// Bring back the tabs the folder had when it was last left. Off for New Window, which only
    /// shares the folder of the window it came from.
    var reopensFolderTabs = true
}

/// Secondary windows (Settings, About). SwiftUI opens them, but leaves them behind the
/// document window when they already exist, so bring them to the front ourselves.
@MainActor
enum AppWindows {
    /// SwiftUI opens the window; raising it when it is already open is on us.
    static func showSettings(_ open: OpenWindowAction) {
        if raise("settings") { return }
        open(id: "settings")
        DispatchQueue.main.async { _ = raise("settings") }
    }

    @discardableResult
    static func raise(_ fragment: String) -> Bool {
        guard let window = NSApp.windows.first(where: {
            $0.identifier?.rawValue.localizedCaseInsensitiveContains(fragment) == true && $0.isVisible
        }) else { return false }
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        return true
    }
}

struct WorkspaceFilter: Equatable {
    var allFiles = false
    var showHidden = false
}

struct FileNode: Identifiable, Hashable {
    enum OpenAction { case reader, system, finder }

    let url: URL
    let isDirectory: Bool
    var children: [FileNode]?
    var openAction: OpenAction = .reader
    var id: URL { url }
    var name: String { url.lastPathComponent }

    static let resourceKeys: Set<URLResourceKey> = [
        .isDirectoryKey, .isRegularFileKey, .isPackageKey, .isSymbolicLinkKey,
        .isAliasFileKey, .isApplicationKey, .isExecutableKey
    ]

    /// Opening a text script reads it even when the execute bit is set.
    static func file(_ url: URL, values: URLResourceValues) throws -> FileNode {
        let action: OpenAction
        if values.isSymbolicLink == true || values.isAliasFile == true || values.isApplication == true {
            action = .finder
        } else if values.isRegularFile == true {
            if try FileTypes.kind(of: url) != nil || FileTypes.viewer(of: url) != nil || FileTypes.hasTextContent(url) {
                action = .reader
            } else {
                action = values.isExecutable == true ? .finder : .system
            }
        } else {
            action = FileTypes.isDocumentPackage(url) ? .reader : values.isPackage == true ? .system : .finder
        }
        return FileNode(url: url, isDirectory: false, openAction: action)
    }

    @MainActor func open(from store: ReaderStore, newTab: Bool = false) {
        switch openAction {
        case .reader:
            DocumentRouter.shared.open(url, from: store, newTab: newTab)
        case .system:
            let workspace = NSWorkspace.shared
            guard let app = workspace.urlForApplication(toOpen: url), app != Bundle.main.bundleURL,
                  workspace.open(url) else {
                workspace.activateFileViewerSelecting([url])
                return
            }
        case .finder:
            NSWorkspace.shared.activateFileViewerSelecting([url])
        }
    }
}

/// Search the scanned tree only. Keep file-name matches first and preserve tree order within each group.
enum WorkspaceFileSearch {
    struct Match: Identifiable {
        let file: FileNode
        let folder: String
        var id: URL { file.url }
    }

    static func matches(_ query: String, in tree: [FileNode]) -> [Match] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return [] }
        var names: [Match] = []
        var paths: [Match] = []
        func walk(_ nodes: [FileNode], folder: String) {
            for node in nodes {
                let name = node.name
                let relative = folder.isEmpty ? name : folder + "/" + name
                if node.isDirectory {
                    walk(node.children ?? [], folder: relative)
                } else if name.localizedStandardContains(needle) {
                    names.append(Match(file: node, folder: folder))
                } else if !folder.isEmpty && relative.localizedStandardContains(needle) {
                    paths.append(Match(file: node, folder: folder))
                }
            }
        }
        walk(tree, folder: "")
        return names + paths
    }
}

/// Build the file tree once for both browsing and name search.
enum WorkspaceScanner {
    static let skipped: Set<String> = ["node_modules", ".git", ".build", "build", "dist", "DerivedData", "Pods", ".next",
                                       "target", "vendor", ".venv", "venv", "__pycache__", ".swiftpm", "Carthage"]

    static func scan(_ folder: URL, filter: WorkspaceFilter = WorkspaceFilter()) -> [FileNode] {
        guard !Task.isCancelled else { return [] }
        let items: [URL]
        do {
            items = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(FileNode.resourceKeys),
                                                               options: filter.showHidden ? [] : [.skipsHiddenFiles])
        } catch {
            // An unreadable subtree must not prevent browsing its siblings.
            NSLog("DocDazi: %@", error.localizedDescription)
            return []
        }
        var folders: [FileNode] = [], files: [FileNode] = []
        for item in items {
            guard !Task.isCancelled else { return [] }
            do {
                let values = try item.resourceValues(forKeys: FileNode.resourceKeys)
                if values.isDirectory == true && values.isPackage != true && values.isSymbolicLink != true && values.isAliasFile != true {
                    guard filter.allFiles || !skipped.contains(item.lastPathComponent) else { continue }
                    let children = scan(item, filter: filter)
                    if filter.allFiles || !children.isEmpty {
                        folders.append(FileNode(url: item, isDirectory: true, children: children))
                    }
                } else {
                    let node = try FileNode.file(item, values: values)
                    if filter.allFiles || node.openAction == .reader { files.append(node) }
                }
            } catch {
                NSLog("DocDazi: %@", error.localizedDescription)
                if filter.allFiles { files.append(FileNode(url: item, isDirectory: false, openAction: .finder)) }
            }
        }
        let order: (FileNode, FileNode) -> Bool = { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        return folders.sorted(by: order) + files.sorted(by: order)
    }
}

/// One column of tabs. A window shows one pane, or two side by side.
@MainActor
final class Pane: ObservableObject, Identifiable {
    let id = UUID()
    @Published var tabs: [ReaderStore]
    @Published var selectedID: UUID
    /// Last tab shown. A pane being animated away can still be drawn after its last tab left.
    private var lastSelected: ReaderStore

    init(_ store: ReaderStore) {
        tabs = [store]
        selectedID = store.id
        lastSelected = store
    }

    var selected: ReaderStore {
        if let store = tabs.first(where: { $0.id == selectedID }) ?? tabs.first {
            lastSelected = store
            return store
        }
        return lastSelected
    }
}

enum PaneSide { case left, right }

/// Everything one window shows: its panes and tabs, and its working folder.
@MainActor
final class Workbench: ObservableObject {
    @Published private(set) var panes: [Pane] = []
    @Published private(set) var focusedPaneID: UUID
    @Published private(set) var workspace: URL?
    @Published private(set) var workspaceTree: [FileNode] = []
    @Published private(set) var isScanningWorkspace = false
    /// Nil outside a Git repository.
    @Published private(set) var gitStatus: GitStatus?
    private var scanTask: Task<Void, Never>?
    /// One git run at a time per window; requests made meanwhile are merged into one more run.
    private var gitRunning = false
    private var gitPending = false
    /// Focus mode belongs to the window: it hides the sidebar, the other pane and every bar.
    @Published var focusMode = false
    /// A window kept above other apps, for reading while you work somewhere else.
    @Published var floating = false {
        didSet { window?.level = floating ? .floating : .normal }
    }
    @Published var splitRatio: CGFloat = UserDefaults.standard.object(forKey: "paneRatio") as? CGFloat ?? 0.5
    weak var window: NSWindow?
    private var observers: [NSObjectProtocol] = []

    init(target: DocumentTarget) {
        // A tab dragged out of another window keeps its document, undo history and scroll position.
        let adopted = DocumentRouter.shared.takeAdoption()
        let first = adopted ?? ReaderStore()
        // Only the first window greets with the welcome page; later ones start empty.
        if adopted == nil, !DocumentRouter.shared.workbenches.isEmpty, target.url == nil { first.makeBlank() }
        let pane = Pane(first)
        panes = [pane]
        focusedPaneID = pane.id
        first.workbench = self
        let fresh = adopted == nil && target.url == nil
        // At launch, windows come back with the tabs they had when DocDazi quit.
        let launchState = fresh ? Session.nextWindow() : nil
        // A window coming back from the last session gets exactly its own folder, even none.
        if launchState == nil, let folder = target.workspace, FileManager.default.fileExists(atPath: folder.path) {
            let tabs = fresh && target.reopensFolderTabs ? Session.tabs(for: folder) : nil
            setWorkspace(folder)
            if let tabs { restoreTabs(tabs) }
        }
        if adopted == nil, let url = target.url { first.open(url, quiet: true) }
        if let launchState { restore(launchState) }
    }

    var focusedPane: Pane { panes.first { $0.id == focusedPaneID } ?? panes[0] }
    var focusedStore: ReaderStore { focusedPane.selected }
    var allStores: [ReaderStore] { panes.flatMap(\.tabs) }
    func pane(of store: ReaderStore) -> Pane? { panes.first { $0.tabs.contains { $0 === store } } }

    func attach(_ window: NSWindow) {
        guard self.window !== window else { return }
        self.window = window
        window.tabbingMode = .disallowed
        window.level = floating ? .floating : .normal
        observers.append(NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.allStores.forEach { $0.preserveUnsavedWork() }
                Session.rememberFolders(of: [self])
                // A closed window no longer shows its folder, even while something still holds it.
                DocumentRouter.shared.unregister(self)
                Session.scheduleSave()
            }
        })
        DocumentRouter.shared.register(self)
    }

    // MARK: Focus and selection

    func focus(_ store: ReaderStore) {
        guard let pane = pane(of: store) else { return }
        if pane.selectedID != store.id { pane.selectedID = store.id }
        if focusedPaneID != pane.id { focusedPaneID = pane.id }
        objectWillChange.send()
    }

    /// Which tab each pane shows, and which pane has focus.
    struct Selection {
        fileprivate let tabs: [(Pane, UUID)]
        fileprivate let focusedPane: UUID
    }

    var selection: Selection { Selection(tabs: panes.map { ($0, $0.selectedID) }, focusedPane: focusedPaneID) }

    func restore(_ selection: Selection) {
        selection.tabs.forEach { pane, id in pane.selectedID = id }
        focusedPaneID = selection.focusedPane
    }

    func focus(pane: Pane) {
        guard focusedPaneID != pane.id else { return }
        focusedPaneID = pane.id
    }

    func cycleTab(_ delta: Int) {
        let pane = focusedPane
        guard pane.tabs.count > 1, let index = pane.tabs.firstIndex(where: { $0.id == pane.selectedID }) else { return }
        focus(pane.tabs[(index + delta + pane.tabs.count) % pane.tabs.count])
    }

    // MARK: Tabs

    private func makeStore(blank: Bool = true) -> ReaderStore {
        let store = ReaderStore()
        store.workbench = self
        if blank { store.makeBlank() }
        return store
    }

    /// A new, empty tab: a place to drop or open a document.
    @discardableResult
    func newTab(in pane: Pane? = nil, after anchor: ReaderStore? = nil) -> ReaderStore {
        let target = pane ?? focusedPane
        let store = makeStore()
        let index = anchor.flatMap { a in target.tabs.firstIndex { $0 === a } }.map { $0 + 1 } ?? target.tabs.count
        target.tabs.insert(store, at: index)
        focus(store)
        return store
    }

    /// Opens a file: in the focused tab when it is free, otherwise in a new tab of `pane`.
    func open(_ url: URL, in pane: Pane? = nil, newTab forceNew: Bool = false) {
        let target = pane ?? focusedPane
        if !forceNew, target.selected.canReuseForNewDocument {
            target.selected.open(url)
            focus(target.selected)
            return
        }
        let store = makeStore()
        store.open(url, quiet: false)
        guard store.fileURL != nil else {
            target.selected.error = store.error
            return
        }
        let index = target.tabs.firstIndex { $0.id == target.selectedID }.map { $0 + 1 } ?? target.tabs.count
        target.tabs.insert(store, at: index)
        focus(store)
    }

    /// Opens `url` (or moves `store`) into the pane on `side`, creating that pane when needed.
    func place(url: URL? = nil, store moving: ReaderStore? = nil, side: PaneSide) {
        let destination: Pane
        if panes.count == 1 {
            if let moving, pane(of: moving)?.tabs.count == 1 { return }
            let placeholder = makeStore()
            let pane = Pane(placeholder)
            if side == .left { panes.insert(pane, at: 0) } else { panes.append(pane) }
            destination = pane
        } else {
            destination = side == .left ? panes[0] : panes[panes.count - 1]
        }
        if let moving {
            move(moving, to: destination, at: nil)
        } else if let url {
            open(url, in: destination)
        }
        if destination.tabs.count > 1, destination.tabs[0].canReuseForNewDocument, destination.tabs[0].isBlank || destination.tabs[0].isWelcome {
            destination.tabs.removeFirst()
        }
        cleanUpEmptyPanes()
    }

    func move(_ store: ReaderStore, to destination: Pane, at index: Int?) {
        guard let source = pane(of: store) else { return }
        if source === destination {
            guard let index, let from = source.tabs.firstIndex(where: { $0 === store }) else { return }
            source.tabs.remove(at: from)
            source.tabs.insert(store, at: min(index > from ? index - 1 : index, source.tabs.count))
            focus(store)
            return
        }
        source.tabs.removeAll { $0 === store }
        if source.tabs.isEmpty { panes.removeAll { $0 === source } }
        else if source.selectedID == store.id { source.selectedID = source.tabs[0].id }
        destination.tabs.insert(store, at: min(index ?? destination.tabs.count, destination.tabs.count))
        focus(store)
    }

    /// Closes a tab after saving or asking. The last document of a window leaves an empty tab, so its
    /// folder stays open; closing that empty tab closes the window.
    func close(_ store: ReaderStore) {
        guard let pane = pane(of: store), store.confirmDiscard() else { return }
        if panes.count == 1, pane.tabs.count == 1 {
            if store.isBlank { window?.performClose(nil); return }
            let blank = makeStore()
            pane.tabs = [blank]
            focus(blank)
            return
        }
        let index = pane.tabs.firstIndex { $0 === store } ?? 0
        pane.tabs.remove(at: index)
        if pane.tabs.isEmpty {
            panes.removeAll { $0 === pane }
            focusedPaneID = panes[0].id
        } else if pane.selectedID == store.id {
            pane.selectedID = pane.tabs[min(index, pane.tabs.count - 1)].id
        }
        focus(focusedStore)
    }

    /// Closes a pane without closing documents: its tabs join the other pane.
    func closePane(_ pane: Pane) {
        guard panes.count == 2, let other = panes.first(where: { $0 !== pane }) else { return }
        let selected = pane.selected
        let moving = pane.tabs.filter { !(($0.isWelcome || $0.isBlank) && $0.canReuseForNewDocument) }
        other.tabs.append(contentsOf: moving)
        if other.tabs.count > 1, other.tabs[0].isWelcome || other.tabs[0].isBlank, other.tabs[0].canReuseForNewDocument { other.tabs.removeFirst() }
        panes.removeAll { $0 === pane }
        focusedPaneID = other.id
        focus(moving.contains { $0 === selected } ? selected : other.selected)
    }

    /// Takes a tab out of this window (it is moving to another one).
    func release(_ store: ReaderStore) {
        guard let pane = pane(of: store) else { return }
        pane.tabs.removeAll { $0 === store }
        if pane.tabs.isEmpty {
            if panes.count > 1 { panes.removeAll { $0 === pane } } else { window?.performClose(nil) }
        } else if pane.selectedID == store.id {
            pane.selectedID = pane.tabs[0].id
        }
        if !panes.contains(where: { $0.id == focusedPaneID }) { focusedPaneID = panes[0].id }
    }

    private func cleanUpEmptyPanes() {
        panes.removeAll { $0.tabs.isEmpty }
        if !panes.contains(where: { $0.id == focusedPaneID }) { focusedPaneID = panes[0].id }
    }

    // MARK: Working folder

    func openWorkspacePanel() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.prompt = focusedStore.t("Abrir carpeta")
        if panel.runModal() == .OK, let url = panel.url { DocumentRouter.shared.openFolder(url, in: self) }
    }

    /// Changes the folder the way an editor switches projects: the tabs are kept under the folder
    /// being left and closed, then the tabs the new folder had come back. A window without a folder
    /// keeps its documents; they belong to the new folder from now on. One showing only empty tabs
    /// has nothing to keep and gets the folder's tabs. Cancelling a save prompt leaves the window as it was.
    func switchFolder(to url: URL?) {
        let leaving = workspace != nil
        let keepsDocuments = !leaving && allStores.contains { !$0.canReuseForNewDocument }
        if leaving {
            guard DocumentRouter.shared.confirmDiscard(in: [self]) else { return }
            // After the prompts, so a note saved under a name just now is among the tabs kept.
            Session.rememberFolders(of: [self])
            let blank = makeStore()
            panes = [Pane(blank)]
            focusedPaneID = panes[0].id
        }
        let tabs = keepsDocuments ? nil : url.flatMap(Session.tabs(for:))
        setWorkspace(url)
        if let tabs { restoreTabs(tabs) }
    }

    private func setWorkspace(_ url: URL?) {
        workspace = url
        workspaceTree = []
        gitStatus = nil
        if let url {
            UserDefaults.standard.set(url.path, forKey: "lastWorkspace")
            AppPreferences.shared.addRecentFolder(url)
        }
        refreshWorkspace()
    }

    func refreshWorkspace() {
        scanTask?.cancel()
        guard let root = workspace else { isScanningWorkspace = false; return }
        let filter = AppPreferences.shared.workspaceFilter
        isScanningWorkspace = true
        scanTask = Task.detached(priority: .userInitiated) { [weak self] in
            let tree = WorkspaceScanner.scan(root, filter: filter)
            await MainActor.run { [weak self] in
                guard let self, !Task.isCancelled else { return }
                self.isScanningWorkspace = false
                if tree != self.workspaceTree { self.workspaceTree = tree }
                self.refreshGitStatus()
            }
        }
    }

    /// Runs after every scan and after saves. A run started before a save is followed by another,
    /// so the state shown is never older than the last request.
    func refreshGitStatus() {
        guard let root = workspace else { return }
        guard !gitRunning else { gitPending = true; return }
        gitRunning = true
        Task.detached(priority: .utility) { [weak self] in
            let git = GitStatus.load(at: root)
            await MainActor.run { [weak self] in
                guard let self else { return }
                self.gitRunning = false
                // Shown even when a request is waiting: dropping it would leave the tree unmarked
                // for as long as saves keep arriving faster than git answers.
                if self.workspace == root, git != self.gitStatus { self.gitStatus = git }
                if self.gitPending {
                    self.gitPending = false
                    self.refreshGitStatus()
                }
            }
        }
    }
}

/// Routes documents to windows: focuses a tab that already shows the file, reuses an empty tab,
/// or adds a tab to the frontmost window.
@MainActor
final class DocumentRouter {
    static let shared = DocumentRouter()
    var openWindow: ((DocumentTarget) -> Void)?
    private let benches = NSHashTable<Workbench>.weakObjects()
    private var pending: [URL] = []

    var workbenches: [Workbench] { benches.allObjects }
    var all: [ReaderStore] { workbenches.flatMap(\.allStores) }
    var keyBench: Workbench? {
        workbenches.first { $0.window?.isKeyWindow == true } ?? workbenches.first { $0.window?.isMainWindow == true } ?? workbenches.first
    }
    var keyStore: ReaderStore? { keyBench?.focusedStore }
    /// Every saved document currently open, so an update can reopen them after it restarts the app.
    func openFileURLs() -> [URL] { all.compactMap(\.fileURL).reduce(into: []) { if !$0.contains($1) { $0.append($1) } } }

    /// A tab waiting for the window that is being created to take it over.
    private var adoption: ReaderStore?

    /// Opens a web document in the current tab when it is free, or in a new one.
    func openRemote(_ url: URL, from store: ReaderStore?) {
        if let existing = all.first(where: { $0.remoteURL == url }) {
            existing.workbench?.focus(existing)
            existing.workbench?.window?.makeKeyAndOrderFront(nil)
            return
        }
        guard let bench = store?.workbench ?? keyBench else { return }
        let target = bench.focusedStore.canReuseForNewDocument ? bench.focusedStore : bench.newTab()
        target.openRemote(url)
        bench.window?.makeKeyAndOrderFront(nil)
    }

    /// Moves `store` out of its window and into a new one, keeping its undo history and position.
    func detach(_ store: ReaderStore) {
        guard let bench = store.workbench else { return }
        guard bench.allStores.count > 1 || workbenches.count > 1 else { return }
        bench.release(store)
        adoption = store
        openWindow?(DocumentTarget(workspace: bench.workspace, reopensFolderTabs: false))
        DispatchQueue.main.async { [weak self] in self?.adoption = nil }
    }

    func takeAdoption() -> ReaderStore? {
        defer { adoption = nil }
        return adoption
    }

    func register(_ bench: Workbench) {
        benches.add(bench)
        sessionWatchers.append(bench.objectWillChange.sink { _ in Task { @MainActor in Session.scheduleSave() } })
        flush()
    }

    private var sessionWatchers: [AnyCancellable] = []

    func unregister(_ bench: Workbench) { benches.remove(bench) }

    func enqueue(_ urls: [URL]) {
        pending += urls
        flush()
    }

    private func flush() {
        guard !pending.isEmpty, keyBench != nil else { return }
        let urls = pending
        pending = []
        for url in urls { open(url) }
    }

    func open(_ url: URL, from source: ReaderStore? = nil, newTab: Bool = false) {
        var isFolder: ObjCBool = false
        if FileManager.default.fileExists(atPath: url.path, isDirectory: &isFolder), isFolder.boolValue,
           !FileTypes.isDocumentPackage(url) {
            openFolder(url, in: source?.workbench)
            return
        }
        if let existing = all.first(where: { $0.fileURL?.standardizedFileURL == url.standardizedFileURL }), let bench = existing.workbench {
            bench.focus(existing)
            bench.window?.makeKeyAndOrderFront(nil)
            return
        }
        guard let bench = source?.workbench ?? keyBench else {
            openWindow?(DocumentTarget(url: url))
            return
        }
        bench.open(url, in: source.flatMap { bench.pane(of: $0) }, newTab: newTab)
    }

    /// Opens a working folder like an editor opens a project: a window already showing it comes to
    /// the front; otherwise it replaces the folder of `bench` (or of the front window), or opens in
    /// a window of its own.
    func openFolder(_ url: URL, in bench: Workbench? = nil, newWindow: Bool = false) {
        let prefs = AppPreferences.shared
        guard FileManager.default.fileExists(atPath: url.path) else {
            prefs.removeRecentFolder(url)
            let alert = NSAlert()
            alert.messageText = String(format: prefs.t("La carpeta “%@” ya no existe."), url.lastPathComponent)
            alert.informativeText = prefs.t("Se ha quitado de las carpetas recientes.")
            alert.runModal()
            return
        }
        let path = url.standardizedFileURL.path
        if let owner = workbenches.first(where: { $0.workspace?.standardizedFileURL.path == path }) {
            owner.window?.makeKeyAndOrderFront(nil)
            return
        }
        if !newWindow, let bench = bench ?? keyBench {
            bench.switchFolder(to: url)
        } else {
            openWindow?(DocumentTarget(workspace: url))
        }
    }

    func newTab(from store: ReaderStore?) {
        (store?.workbench ?? keyBench)?.newTab()
    }

    /// Command-W: closes the innermost thing in front — a popover or sheet, About or Settings,
    /// or the current tab — never more than one.
    func closeFrontmost(focused: ReaderStore?) {
        if let owner = all.first(where: { $0.showQuickSettings }) { owner.showQuickSettings = false; return }
        let key = NSApp.keyWindow
        if let key, let bench = workbenches.first(where: { $0.window === key || (key.sheetParent != nil && $0.window === key.sheetParent) }) {
            bench.focusedStore.closeFrontmost()
        } else if let key {
            key.performClose(nil)
        } else {
            focused?.closeFrontmost()
        }
    }

    /// Asks every tab with unsaved work before quitting.
    func confirmQuit() -> Bool { confirmDiscard(in: workbenches) }

    /// Saves or asks about every unsaved tab in `benches`, showing each tab while it is asked about.
    /// Afterwards every pane shows what it showed before, so the session remembers what was being read.
    /// When one is called off, drafts answered "Don't Save" stay unsaved, so they are asked about
    /// again later, and the tab that stopped it stays in front with its save error if it has one.
    func confirmDiscard(in benches: [Workbench]) -> Bool {
        let selections = benches.map { ($0, $0.selection) }
        let stores = benches.flatMap(\.allStores)
        let drafts = stores.filter { $0.isDirty && $0.fileURL == nil }
        for store in stores where store.isDirty {
            store.workbench?.focus(store)
            store.window?.makeKeyAndOrderFront(nil)
            guard store.confirmDiscard() else {
                drafts.filter { !$0.isDirty && $0.fileURL == nil }.forEach { $0.keepUnsaved() }
                selections.forEach { bench, selection in bench.restore(selection) }
                store.workbench?.focus(store)
                return false
            }
        }
        selections.forEach { bench, selection in bench.restore(selection) }
        return true
    }
}

/// Hands the hosting NSWindow to SwiftUI code.
struct WindowAccessor: NSViewRepresentable {
    let onWindow: (NSWindow) -> Void

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        DispatchQueue.main.async { if let window = view.window { onWindow(window) } }
        return view
    }

    func updateNSView(_ view: NSView, context: Context) {
        if let window = view.window { onWindow(window) }
    }
}

extension Workbench {
    /// Rebuilds a window as it was: its folder, its panes and tabs, each tab in its mode.
    func restore(_ saved: Session.WindowState) {
        if let folder = saved.workspace, FileManager.default.fileExists(atPath: folder) {
            setWorkspace(URL(fileURLWithPath: folder, isDirectory: true))
        }
        restoreTabs(saved)
    }

    /// Replaces the panes and tabs with `saved`'s. Leaves the window as it is when none of them can be opened.
    /// A file already open in another window stays there, so it never has two editors.
    func restoreTabs(_ saved: Session.WindowState) {
        let elsewhere = Set(DocumentRouter.shared.all.filter { $0.workbench !== self }.compactMap { $0.fileURL?.standardizedFileURL.path })
        var restored: [Pane] = []
        for savedPane in saved.panes {
            var stores: [ReaderStore] = []
            var selected: ReaderStore?
            for (index, tab) in savedPane.tabs.enumerated() {
                let store = ReaderStore()
                store.workbench = self
                if let path = tab.path, FileManager.default.fileExists(atPath: path) {
                    let url = URL(fileURLWithPath: path)
                    guard !elsewhere.contains(url.standardizedFileURL.path) else { continue }
                    store.open(url, quiet: true, remember: false)
                    // A file that can no longer be read (too large, not text) is left out, not shown as a welcome page.
                    guard store.fileURL != nil else { continue }
                } else if let link = tab.link, let url = URL(string: link) {
                    store.openRemote(url)
                } else {
                    continue
                }
                if let mode = DocumentMode(rawValue: tab.mode) { store.setMode(mode) }
                stores.append(store)
                if index <= savedPane.selected { selected = store }
            }
            guard let first = stores.first else { continue }
            let pane = Pane(first)
            pane.tabs = stores
            pane.selectedID = (selected ?? first).id
            restored.append(pane)
        }
        guard !restored.isEmpty else { return }
        panes = restored
        focusedPaneID = restored[min(max(0, saved.focusedPane), restored.count - 1)].id
    }
}
