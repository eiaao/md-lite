import SwiftUI
import AppKit

/// Sidebar palette: cool gray panel, white cards, accent pill for the current item.
struct SidebarPalette {
    let scheme: ColorScheme
    private func pick(_ light: Color, _ dark: Color) -> Color { scheme == .dark ? dark : light }
    private static func rgb(_ value: UInt32, _ alpha: Double = 1) -> Color {
        Color(.sRGB, red: Double((value >> 16) & 0xFF) / 255, green: Double((value >> 8) & 0xFF) / 255, blue: Double(value & 0xFF) / 255, opacity: alpha)
    }
    var top: Color { pick(Self.rgb(0xF4F5F9), Self.rgb(0x1D1F25)) }
    var bottom: Color { pick(Self.rgb(0xECEEF4), Self.rgb(0x191B20)) }
    var card: Color { pick(Color.white.opacity(0.74), Color.white.opacity(0.05)) }
    var cardBorder: Color { pick(Self.rgb(0x141E3C, 0.07), Color.white.opacity(0.07)) }
    var text: Color { pick(Self.rgb(0x3A3F47), Self.rgb(0xD4D7DD)) }
    var strong: Color { pick(Self.rgb(0x1F2328), Self.rgb(0xECEEF1)) }
    var label: Color { pick(Self.rgb(0x8A8F99), Self.rgb(0x7D838D)) }
    var faint: Color { pick(Self.rgb(0xA3A8B0), Self.rgb(0x5F656E)) }
    var hover: Color { pick(Self.rgb(0x141E3C, 0.05), Color.white.opacity(0.05)) }
    var rail: Color { pick(Self.rgb(0x141E3C, 0.1), Color.white.opacity(0.1)) }
    var shadow: Color { pick(Self.rgb(0x141E3C, 0.06), .clear) }
    func active(_ accent: Color) -> Color { accent.opacity(scheme == .dark ? 0.22 : 0.13) }
}

private struct SidebarCard: ViewModifier {
    let palette: SidebarPalette
    var radius: CGFloat = 10
    func body(content: Content) -> some View {
        content
            .background(palette.card, in: RoundedRectangle(cornerRadius: radius))
            .overlay { RoundedRectangle(cornerRadius: radius).stroke(palette.cardBorder, lineWidth: 1) }
            .shadow(color: palette.shadow, radius: 1, y: 1)
    }
}

extension View {
    fileprivate func sidebarCard(_ palette: SidebarPalette, radius: CGFloat = 10) -> some View {
        modifier(SidebarCard(palette: palette, radius: radius))
    }
}

struct Sidebar: View {
    @ObservedObject var store: ReaderStore
    @ObservedObject var bench: Workbench
    @ObservedObject var prefs = AppPreferences.shared
    @Environment(\.openWindow) private var openSettingsWindow
    @AppStorage("recentExpanded") private var recentExpanded = false
    @FocusState private var focusedAction: String?
    @Environment(\.colorScheme) private var colorScheme

    private var palette: SidebarPalette { SidebarPalette(scheme: colorScheme) }

    var body: some View {

        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                Image(nsImage: NSApp.applicationIconImage)
                    .resizable().interpolation(.high).frame(width: 22, height: 22)
                ViewThatFits(in: .horizontal) {
                    Text("MD Lite").fontWeight(.semibold).foregroundStyle(palette.strong).padding(.leading, 5)
                    Color.clear.frame(width: 0, height: 0)
                }
                Spacer(minLength: 2)
                headerAction("Abrir documento", symbol: "folder", keys: "⌘O", action: store.openPanel)
                Menu {
                    Button { store.openPanel() } label: {
                        Label(store.t("Archivo de este Mac…"), systemImage: "doc")
                    }
                    Button { store.promptForLink() } label: {
                        Label(store.t("Enlace web…"), systemImage: "globe")
                    }
                    Divider()
                    Button { store.openWorkspacePanel() } label: {
                        Label(store.t("Carpeta de trabajo…"), systemImage: "folder")
                    }
                    if !prefs.recentFolders.isEmpty {
                        Menu {
                            RecentFolderItems(prefs: prefs, bench: bench)
                        } label: {
                            Label(store.t("Carpetas recientes"), systemImage: "clock")
                        }
                    }
                } label: {
                    Image(systemName: "chevron.down").font(.system(size: 9, weight: .semibold))
                        .frame(width: 18, height: 26).contentShape(Rectangle())
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .focused($focusedAction, equals: "Más formas de abrir")
                .tint(focusedAction == "Más formas de abrir" ? store.accentColor : palette.text)
                .fixedSize()
                .help(store.t("Abrir desde un archivo, un enlace o una carpeta"))
                .accessibilityLabel(store.t("Más formas de abrir"))
                headerAction("Nueva nota", symbol: "square.and.pencil", keys: "⌘N", action: store.newNote)
                headerAction("Pegar", symbol: "doc.on.clipboard", keys: "⇧⌘V", action: store.presentPasteEditor)
                headerAction("Ajustes", symbol: "gearshape", keys: "⌘,") { AppWindows.showSettings(openSettingsWindow) }
            }
            .focusEffectDisabled()
            .font(.system(size: 13))
            .padding(.horizontal, 10).padding(.top, 6)

            GeometryReader { region in
                // Even with both lists open, the project tree keeps its own scroll area.
                let listHeight = floor(region.size.height / 4)
                VStack(alignment: .leading, spacing: 0) {
                    SidebarFiles(store: store, bench: bench, palette: palette,
                                 treeWidth: region.size.width - 24)
                        .id(bench.workspace)
                    if store.remoteURL != nil || store.isLoadingRemote { remoteSource }
                    if store.kind.isMarkdown {
                        BacklinksSection(store: store, bench: bench, palette: palette, maxHeight: listHeight)
                    }
                    recentSection(maxHeight: listHeight)
                }
            }
        }
        .foregroundStyle(palette.text)
    }

    @ViewBuilder private func recentSection(maxHeight: CGFloat) -> some View {
        let recent = prefs.recent
        if !recent.isEmpty {
            SidebarDisclosure(title: store.t("RECIENTES"), icon: "clock", count: recent.count,
                              palette: palette, maxHeight: maxHeight, expanded: $recentExpanded,
                              clear: (store.t("Vaciar la lista de recientes"), prefs.clearRecent)) {
                ForEach(recent, id: \.self) { url in
                    let duplicate = recent.filter { $0.lastPathComponent == url.lastPathComponent }.count > 1
                    Button { DocumentRouter.shared.open(url, from: store) } label: {
                        HStack(spacing: 8) {
                            Image(systemName: (FileTypes.kind(of: url) ?? .text).symbol).font(.system(size: 12)).foregroundStyle(palette.label)
                            Text(url.lastPathComponent).lineLimit(1)
                            if duplicate {
                                Text(url.deletingLastPathComponent().lastPathComponent).foregroundStyle(palette.faint).lineLimit(1)
                            }
                            Spacer(minLength: 0)
                            TagDots(url: url)
                        }
                        .font(.system(size: 12.5))
                        .padding(.horizontal, 8).padding(.vertical, 6).contentShape(Rectangle())
                    }
                    .buttonStyle(SidebarRowStyle(palette: palette))
                    .help(url.path)
                    .onDrag { NSItemProvider(object: url as NSURL) }
                    .contextMenu {
                        FileMenu(url: url, store: store, bench: bench)
                        Divider()
                        Button(store.t("Quitar de recientes")) { withAnimation(.snappy(duration: 0.2)) { prefs.removeRecent(url) } }
                        Button(store.t("Vaciar la lista de recientes")) { withAnimation(.snappy(duration: 0.2)) { prefs.clearRecent() } }
                    }
                }
            }
        }
    }

    private var remoteSource: some View {
        HStack(spacing: 8) {
            if let remote = store.remoteURL {
                Image(systemName: store.isLoadingRemote ? "arrow.triangle.2.circlepath" : "globe")
                    .font(.system(size: 11, weight: .medium)).foregroundStyle(store.accentColor)
                Text(remote.host ?? store.t("Web")).font(.system(size: 12)).lineLimit(1).truncationMode(.middle)
                    .help(remote.absoluteString)
            } else if store.isLoadingRemote {
                ProgressView().controlSize(.mini)
                Text(store.t("Cargando…")).font(.system(size: 12))
            }
            Spacer()
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .overlay(alignment: .top) { Rectangle().fill(palette.rail).frame(height: 1) }
    }

    private func headerAction(_ key: String, symbol: String, keys: String, action: @escaping () -> Void) -> some View {
        let title = store.t(key)
        return Button(action: action) {
            Image(systemName: symbol)
                .foregroundStyle(focusedAction == key ? store.accentColor : palette.text)
                .frame(width: 26, height: 26).contentShape(Rectangle())
        }
        .focused($focusedAction, equals: key)
        .buttonStyle(SidebarRowStyle(palette: palette))
        .help("\(title) · \(keys)").accessibilityLabel(title)
    }
}

/// The disclosure button stays outside the list so scrolling never hides it.
struct SidebarDisclosure<Content: View>: View {
    let title: String
    let icon: String
    let count: Int
    let palette: SidebarPalette
    let maxHeight: CGFloat
    @Binding var expanded: Bool
    var clear: (label: String, action: () -> Void)?
    @ViewBuilder var content: () -> Content
    @State private var contentHeight: CGFloat?

    var body: some View {
        VStack(spacing: 0) {
            Divider()
            HStack(spacing: 6) {
                Button {
                    withAnimation(.snappy(duration: 0.18)) { expanded.toggle() }
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold))
                            .rotationEffect(.degrees(expanded ? 90 : 0))
                        Image(systemName: icon)
                        Text(title).fontWeight(.medium).lineLimit(1)
                        Spacer(minLength: 0)
                        Text(String(count)).monospacedDigit().foregroundStyle(palette.label)
                    }
                    .frame(height: 32).contentShape(Rectangle())
                }
                .accessibilityValue(Text(AppPreferences.shared.t(expanded ? "Expandido" : "Contraído")))
                if expanded, let clear {
                    Button(action: clear.action) {
                        Image(systemName: "trash").frame(width: 22, height: 26).contentShape(Rectangle())
                    }
                    .help(clear.label).accessibilityLabel(clear.label)
                }
            }
            .buttonStyle(.plain).font(.system(size: 11.5))
            .padding(.horizontal, 14)

            if expanded {
                ScrollView {
                    VStack(alignment: .leading, spacing: 2, content: content)
                        .padding(.horizontal, 12).padding(.bottom, 6)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
                }
                .frame(height: min(contentHeight ?? maxHeight, maxHeight))
                .scrollBounceBehavior(.basedOnSize)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

struct SidebarRowStyle: ButtonStyle {
    let palette: SidebarPalette
    var selected = false
    var accent: Color = .accentColor
    @State private var hovering = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(selected ? accent : palette.text)
            .background(RoundedRectangle(cornerRadius: 8).fill(selected ? palette.active(accent) : (hovering || configuration.isPressed ? palette.hover : .clear)))
            .onHover { hovering = $0 }
    }
}

/// Colored dots for a file's Finder tags.
struct TagDots: View {
    let url: URL
    @ObservedObject private var prefs = AppPreferences.shared
    var body: some View {
        let colors = prefs.tags(of: url).compactMap { prefs.color(forTag: $0) }
        if !colors.isEmpty {
            HStack(spacing: -3) {
                ForEach(Array(colors.prefix(3).enumerated()), id: \.offset) { _, color in
                    Circle().fill(Color(nsColor: color)).frame(width: 8, height: 8)
                        .overlay { Circle().stroke(Color(nsColor: .windowBackgroundColor), lineWidth: 1) }
                }
            }
        }
    }
}

/// Right-click menu shared by the working folder, favorites, and recent files.
struct FileMenu: View {
    let url: URL
    let store: ReaderStore
    let bench: Workbench
    @ObservedObject private var prefs = AppPreferences.shared

    private var openStore: ReaderStore? {
        DocumentRouter.shared.all.first { $0.fileURL?.standardizedFileURL == url.standardizedFileURL }
    }

    var body: some View {

        Button(store.t("Abrir")) { DocumentRouter.shared.open(url, from: store) }
        Button(store.t("Abrir en una pestaña nueva")) { DocumentRouter.shared.open(url, from: store, newTab: true) }
        Button(store.t("Abrir a la derecha")) { bench.place(url: url, side: .right) }
        Divider()
        Button(store.t("Guardar una copia como…")) {
            if let copy = DocumentActions.saveCopy(of: url, prefs: prefs) {
                bench.refreshWorkspace()
                DocumentRouter.shared.open(copy, from: store, newTab: true)
            }
        }
        Button(store.t("Duplicar")) {
            if let open = openStore { open.duplicateDocument(); return }
            if let copy = DocumentActions.duplicate(url, prefs: prefs) {
                bench.refreshWorkspace()
                DocumentRouter.shared.open(copy, from: store, newTab: true)
            }
        }
        Menu(store.t("Exportar")) {
            Button(store.t("HTML…")) { export(html: true) }
            Button(store.t("PDF…")) { export(html: false) }
        }
        Divider()
        FileExtras(url: url, store: store)
    }

    private func export(html: Bool) {
        if let open = openStore { html ? open.exportHTML() : open.exportPDF(); return }
        guard let text = DocumentActions.source(of: url) else { return }
        let title = url.deletingPathExtension().lastPathComponent
        let folder = url.deletingLastPathComponent()
        if html { DocumentActions.exportHTML(source: text, title: title, suggestedFolder: folder, prefs: prefs) }
        else { DocumentActions.exportPDF(source: text, title: title, baseURL: folder, suggestedFolder: folder, prefs: prefs) }
    }
}

/// Favorite, Finder tags, reveal and copy path for a file.
struct FileExtras: View {
    let url: URL
    let store: ReaderStore
    @ObservedObject private var prefs = AppPreferences.shared

    var body: some View {

        Button(prefs.isFavorite(url) ? store.t("Quitar de favoritos") : store.t("Añadir a favoritos")) { prefs.toggleFavorite(url) }
        Menu(store.t("Etiquetas")) {
            let current = prefs.tags(of: url)
            ForEach(prefs.colorTags, id: \.name) { tag in
                Button { prefs.toggleTag(tag.name, on: url) } label: {
                    Label {
                        Text(tag.name)
                    } icon: {
                        Image(nsImage: FileMenu.swatch(tag.color, checked: current.contains(tag.name)))
                    }
                }
            }
            let custom = current.filter { name in !prefs.colorTags.contains { $0.name == name } }
            if !custom.isEmpty {
                Divider()
                ForEach(custom, id: \.self) { name in
                    Button("✓ " + name) { prefs.toggleTag(name, on: url) }
                }
            }
            Divider()
            Button(store.t("Nueva etiqueta…")) { prefs.addCustomTag(to: url) }
            if !current.isEmpty { Button(store.t("Quitar todas las etiquetas")) { prefs.setTags([], on: url) } }
        }
        Divider()
        Button(store.t("Mostrar en Finder")) { NSWorkspace.shared.activateFileViewerSelecting([url]) }
        Button(store.t("Abrir en Terminal")) { TerminalLauncher.open(url.deletingLastPathComponent()) }
        Button(store.t("Copiar ruta")) {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(url.path, forType: .string)
        }
    }
}

extension FileMenu {
    /// Menu items only show images, so tag colors are drawn as small swatches.
    static func swatch(_ color: NSColor, checked: Bool) -> NSImage {
        let image = NSImage(size: NSSize(width: 14, height: 14), flipped: false) { rect in
            color.setFill()
            NSBezierPath(ovalIn: rect.insetBy(dx: 1.5, dy: 1.5)).fill()
            if checked {
                NSColor.white.setStroke()
                let path = NSBezierPath()
                path.lineWidth = 1.6
                path.move(to: NSPoint(x: 4.3, y: 7.2))
                path.line(to: NSPoint(x: 6.3, y: 5))
                path.line(to: NSPoint(x: 9.8, y: 9.2))
                path.stroke()
            }
            return true
        }
        image.isTemplate = false
        return image
    }
}

struct FavoritesSection: View {
    @ObservedObject var store: ReaderStore
    @ObservedObject var bench: Workbench
    let palette: SidebarPalette
    @ObservedObject private var prefs = AppPreferences.shared

    var body: some View {

        if !prefs.favorites.isEmpty {
            HStack(spacing: 6) {
                Image(systemName: "star").font(.system(size: 10.5))
                Text(store.t("FAVORITOS")).font(.system(size: 10.5, weight: .semibold)).tracking(1.2)
            }
            .foregroundStyle(palette.label).padding(.horizontal, 8).padding(.top, 10).padding(.bottom, 4)
            ForEach(prefs.favorites, id: \.self) { url in
                let selected = store.fileURL?.standardizedFileURL == url.standardizedFileURL
                Button { DocumentRouter.shared.open(url, from: store) } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "star.fill").font(.system(size: 10.5)).foregroundStyle(Color.yellow.opacity(0.9))
                        Text(url.deletingPathExtension().lastPathComponent).lineLimit(1)
                        Spacer(minLength: 0)
                        TagDots(url: url)
                    }
                    .font(.system(size: 12.5, weight: selected ? .medium : .regular))
                    .padding(.horizontal, 8).padding(.vertical, 6).contentShape(Rectangle())
                }
                .buttonStyle(SidebarRowStyle(palette: palette, selected: selected, accent: store.accentColor))
                .help(url.path)
                .onDrag { NSItemProvider(object: url as NSURL) }
                .contextMenu { FileMenu(url: url, store: store, bench: bench) }
            }
        }
    }
}

private struct SidebarFiles: View {
    @ObservedObject var store: ReaderStore
    @ObservedObject var bench: Workbench
    let palette: SidebarPalette
    let treeWidth: CGFloat
    @State private var query = ""
    @State private var matches: [WorkspaceFileSearch.Match] = []

    var body: some View {
        let filtering = !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if let folder = bench.workspace {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").foregroundStyle(palette.label)
                TextField(store.t("Buscar archivos o rutas…"), text: $query)
                    .textFieldStyle(.plain)
                    .onSubmit {
                        if let first = matches.first { first.file.open(from: store) }
                    }
                    .onExitCommand { query = "" }
                if !query.isEmpty {
                    Button { query = "" } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(palette.label)
                    }
                    .buttonStyle(.plain)
                    .help(store.t("Limpiar búsqueda"))
                    .accessibilityLabel(store.t("Limpiar búsqueda"))
                }
            }
            .font(.system(size: 12.5))
            .padding(.horizontal, 9).frame(height: 30)
            .sidebarCard(palette, radius: 8)
            .padding(.horizontal, 12).padding(.top, 8)
            .onChange(of: query) { _, value in matches = WorkspaceFileSearch.matches(value, in: bench.workspaceTree) }
            .onChange(of: bench.workspaceTree) { _, tree in matches = WorkspaceFileSearch.matches(query, in: tree) }

            WorkspaceHeader(folder: folder, store: store, bench: bench, palette: palette)
                .padding(.horizontal, 12)
        }

        // Keep the tree mounted so clearing the filter restores expansion and scroll position.
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                WorkspaceSection(store: store, bench: bench, palette: palette, treeWidth: treeWidth)
                FavoritesSection(store: store, bench: bench, palette: palette)
            }
            .padding(.horizontal, 12).padding(.top, bench.workspace == nil ? 10 : 0).padding(.bottom, 10)
        }
        .opacity(filtering ? 0 : 1)
        .allowsHitTesting(!filtering)
        .accessibilityHidden(filtering)
        .overlay(alignment: .top) {
            if filtering {
                if matches.isEmpty {
                    if bench.isScanningWorkspace {
                        ProgressView().controlSize(.small).padding()
                    } else {
                        Text(store.t("Nada coincide.")).font(.system(size: 12)).foregroundStyle(palette.label).padding()
                    }
                } else {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 2) {
                            ForEach(matches) { hit in
                                WorkspaceFileRow(store: store, bench: bench, node: hit.file,
                                                 palette: palette, inset: 0, folder: hit.folder,
                                                 git: bench.gitStatus?.fileRowState(of: hit.file.url))
                            }
                        }
                        .padding(.horizontal, 12).padding(.bottom, 8)
                    }
                    .id(query)
                }
            }
        }
    }
}

/// The filter remains available while typing or scrolling through a long list.
private struct WorkspaceHeader: View {
    let folder: URL
    @ObservedObject var store: ReaderStore
    @ObservedObject var bench: Workbench
    let palette: SidebarPalette
    @ObservedObject private var prefs = AppPreferences.shared

    var body: some View {
        let active = prefs.workspaceFilter.allFiles || prefs.workspaceFilter.showHidden
        HStack(spacing: 6) {
            Image(systemName: "folder").font(.system(size: 10.5))
            Text(folder.lastPathComponent.uppercased()).font(.system(size: 10.5, weight: .semibold)).tracking(1.1).lineLimit(1)
            Spacer(minLength: 0)
            Menu {
                Picker(store.t("Filtrar archivos"), selection: $prefs.workspaceFilter.allFiles) {
                    Text(store.t("Archivos compatibles")).tag(false)
                    Text(store.t("Todos los archivos")).tag(true)
                }
                .pickerStyle(.inline)
                .labelsHidden()
                Divider()
                Toggle(store.t("Mostrar archivos ocultos"), isOn: $prefs.workspaceFilter.showHidden)
            } label: {
                Image(systemName: active ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
                    .font(.system(size: 12))
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .tint(active ? store.accentColor : palette.label)
            .help(store.t("Filtrar archivos"))
            .accessibilityLabel(store.t("Filtrar archivos"))
            Button { bench.refreshWorkspace() } label: { Image(systemName: "arrow.clockwise").font(.system(size: 10)) }
                .buttonStyle(.plain).help(store.t("Actualizar carpeta"))
            Button { bench.switchFolder(to: nil) } label: { Image(systemName: "xmark").font(.system(size: 10)) }
                .buttonStyle(.plain).help(store.t("Cerrar carpeta"))
        }
        .foregroundStyle(palette.label).padding(.horizontal, 8).padding(.top, 8).padding(.bottom, 4)
        .help(folder.path)
        .contextMenu {
            Button(store.t("Mostrar en Finder")) { NSWorkspace.shared.activateFileViewerSelecting([folder]) }
            Button(store.t("Abrir en Terminal")) { TerminalLauncher.open(folder) }
            Button(store.t("Actualizar carpeta")) { bench.refreshWorkspace() }
            Button(store.t("Cerrar carpeta")) { bench.switchFolder(to: nil) }
        }
    }
}

struct WorkspaceSection: View {
    @ObservedObject var store: ReaderStore
    @ObservedObject var bench: Workbench
    let palette: SidebarPalette
    let treeWidth: CGFloat

    @State private var expansion: [URL: Bool] = [:]

    private struct Row: Identifiable {
        let node: FileNode
        let depth: Int
        let expanded: Bool
        var id: URL { node.url }
    }

    // A lazy stack can skip offscreen items when each element represents exactly one row.
    private var rows: [Row] {
        let current = store.fileURL?.standardizedFileURL.path ?? ""
        var result: [Row] = []
        func append(_ nodes: [FileNode], depth: Int) {
            for node in nodes {
                let expanded = node.isDirectory && (expansion[node.url] ??
                    ((depth == 0 && !WorkspaceScanner.skipped.contains(node.name)) ||
                     current.hasPrefix(node.url.standardizedFileURL.path + "/")))
                result.append(Row(node: node, depth: depth, expanded: expanded))
                if expanded, let children = node.children { append(children, depth: depth + 1) }
            }
        }
        append(bench.workspaceTree, depth: 0)
        return result
    }

    var body: some View {

        if bench.workspace != nil {
            let visible = rows
            // Share a quarter of the row between all expanded levels so deep labels remain visible.
            let levels = max(1, visible.lazy.map(\.depth).max() ?? 0)
            let step = min(14, treeWidth / (4 * CGFloat(levels)))
            LazyVStack(alignment: .leading, spacing: 1) {
                if bench.workspaceTree.isEmpty {
                    if bench.isScanningWorkspace {
                        ProgressView().controlSize(.small).padding(8)
                    } else {
                        Text(store.t("No hay archivos visibles.")).font(.system(size: 11.5)).foregroundStyle(palette.faint).padding(8)
                    }
                }
                ForEach(visible) { row in
                    let inset = (CGFloat(row.depth) * step).rounded()
                    VStack(spacing: 0) {
                        if row.node.isDirectory {
                            folderButton(row, inset: inset)
                        } else {
                            WorkspaceFileRow(store: store, bench: bench, node: row.node, palette: palette,
                                             inset: inset, folder: nil,
                                             git: bench.gitStatus?.fileRowState(of: row.node.url))
                        }
                    }
                }
            }
            .padding(.bottom, 6)
        } else {
            Button { bench.openWorkspacePanel() } label: {
                HStack(spacing: 8) {
                    Image(systemName: "folder.badge.plus").font(.system(size: 12))
                    ViewThatFits(in: .horizontal) {
                        Text(store.t("Abrir carpeta de trabajo"))
                        Text(store.t("Abrir carpeta"))
                    }
                    .font(.system(size: 12)).lineLimit(1)
                    Spacer()
                    Text("⇧⌘O").font(.system(size: 10)).foregroundStyle(palette.faint)
                }
                .padding(.horizontal, 8).padding(.vertical, 6).contentShape(Rectangle())
            }
            .buttonStyle(SidebarRowStyle(palette: palette))
        }
    }

    private func folderButton(_ row: Row, inset: CGFloat) -> some View {
        let node = row.node
        let expanded = row.expanded
        let git = bench.gitStatus?.state(of: node.url)
        let changed = bench.gitStatus?.containsChanges(node.url) == true
        return Button { withAnimation(.snappy(duration: 0.18)) { expansion[node.url] = !expanded } } label: {
            HStack(spacing: 6) {
                Image(systemName: "chevron.right").font(.system(size: 8, weight: .bold))
                    .rotationEffect(.degrees(expanded ? 90 : 0)).foregroundStyle(palette.faint).frame(width: 10)
                    .opacity(node.children?.isEmpty == true ? 0 : 1)
                Image(systemName: expanded ? "folder" : "folder.fill").font(.system(size: 11)).foregroundStyle(palette.label)
                Text(node.name).lineLimit(1).foregroundStyle(git?.color(palette) ?? palette.text)
                Spacer(minLength: 0)
                TagDots(url: node.url)
                if changed {
                    Circle().fill((git ?? .modified).color(palette)).frame(width: 5, height: 5)
                        .accessibilityLabel(store.t("Contiene cambios"))
                }
            }
            .font(.system(size: 12.5))
            .padding(.leading, inset + 6).padding(.trailing, 6).padding(.vertical, 5).contentShape(Rectangle())
        }
        .buttonStyle(SidebarRowStyle(palette: palette))
        .help(git.map { store.t($0.label) } ?? (changed ? store.t("Contiene cambios") : ""))
        .contextMenu {
            Button(store.t("Mostrar en Finder")) { NSWorkspace.shared.activateFileViewerSelecting([node.url]) }
            Button(store.t("Abrir en Terminal")) { TerminalLauncher.open(node.url) }
            Button(store.t("Usar como carpeta de trabajo")) { DocumentRouter.shared.openFolder(node.url, in: bench) }
            Button(store.t("Copiar ruta")) {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(node.url.path, forType: .string)
            }
        }
    }
}

private struct WorkspaceFileRow: View {
    @ObservedObject var store: ReaderStore
    let bench: Workbench
    let node: FileNode
    let palette: SidebarPalette
    let inset: CGFloat
    let folder: String?
    let git: GitFileState?

    var body: some View {
        let selected = store.fileURL?.standardizedFileURL == node.url.standardizedFileURL
        let kind = FileTypes.kind(of: node.url)
        let row = Button {
            node.open(from: store, newTab: NSEvent.modifierFlags.contains(.command))
        } label: {
            HStack(spacing: 6) {
                if folder == nil { Spacer().frame(width: 10) }
                Image(systemName: kind?.symbol ?? (node.openAction == .reader ? "doc.plaintext" : "doc")).font(.system(size: 11)).foregroundStyle(selected ? store.accentColor : palette.label)
                if let folder {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(node.name).lineLimit(1).truncationMode(.middle)
                            .foregroundStyle(git?.color(palette) ?? (selected ? store.accentColor : palette.text))
                        if !folder.isEmpty {
                            Text(folder).font(.system(size: 11)).foregroundStyle(palette.label).lineLimit(1).truncationMode(.middle)
                        }
                    }
                } else {
                    Text(kind == .markdown ? node.url.deletingPathExtension().lastPathComponent : node.name).lineLimit(1)
                        .foregroundStyle(git?.color(palette) ?? (selected ? store.accentColor : palette.text))
                }
                Spacer(minLength: 0)
                if AppPreferences.shared.isFavorite(node.url) {
                    Image(systemName: "star.fill").font(.system(size: 8.5)).foregroundStyle(Color.yellow.opacity(0.9))
                }
                TagDots(url: node.url)
                if let git, let letter = git.letter {
                    Text(letter).font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                        .foregroundStyle(git.color(palette)).accessibilityLabel(store.t(git.label))
                }
            }
            .font(.system(size: 12.5, weight: selected ? .medium : .regular))
            .padding(.leading, inset + 6).padding(.trailing, 6).padding(.vertical, 5).contentShape(Rectangle())
        }
        .buttonStyle(SidebarRowStyle(palette: palette, selected: selected, accent: store.accentColor))

        let path = node.url.path + (git.map { " · " + store.t($0.label) } ?? "")
        if node.openAction == .reader {
            row.help(path + "\n" + store.t("⌘-clic para abrir en una pestaña nueva"))
                .onDrag { NSItemProvider(object: node.url as NSURL) }
                .contextMenu { FileMenu(url: node.url, store: store, bench: bench) }
        } else {
            let title = store.t(node.openAction == .system ? "Abrir con la aplicación predeterminada" : "Mostrar en Finder")
            row.help(path + "\n" + title)
                .contextMenu {
                    if node.openAction == .system { Button(title) { node.open(from: store) } }
                    Button(store.t("Mostrar en Finder")) { NSWorkspace.shared.activateFileViewerSelecting([node.url]) }
                    Button(store.t("Copiar ruta")) {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(node.url.path, forType: .string)
                    }
                }
        }
    }
}

/// "On this page" navigator: collapsible heading tree with a reading rail and scroll tracking.
struct OutlineNavigator: View {
    @ObservedObject var store: ReaderStore
    @Environment(\.colorScheme) private var colorScheme
    @State private var contentHeight: CGFloat = 360

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                OutlineList(store: store, tracker: store.tracker, palette: SidebarPalette(scheme: colorScheme), proxy: proxy)
                    .padding(10)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
            }
            .frame(width: 288, height: min(contentHeight, 360))
        }
    }
}

private struct OutlineList: View {
    @ObservedObject var store: ReaderStore
    @ObservedObject var tracker: ReadingTracker
    let palette: SidebarPalette
    let proxy: ScrollViewProxy
    @Environment(\.dismiss) private var dismiss
    @State private var followWork: DispatchWorkItem?
    @State private var collapsed = Set<Int>()
    @State private var filter = ""
    @State private var hovered: Int?
    @State private var showFilter = false

    private var items: [OutlineItem] { store.outline }
    private var minLevel: Int { items.map(\.level).min() ?? 1 }

    private var visible: [OutlineItem] {
        let query = filter.trimmingCharacters(in: .whitespaces)
        if !query.isEmpty {
            return items.filter { $0.title.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) != nil }
        }
        var result: [OutlineItem] = []
        var hiddenBelow: Int?
        for item in items {
            if let level = hiddenBelow, item.level > level { continue }
            hiddenBelow = collapsed.contains(item.id) ? item.level : nil
            result.append(item)
        }
        return result
    }

    /// Headings that have sub-headings, found in one pass.
    private var parents: Set<Int> {
        var result = Set<Int>()
        for index in items.indices.dropLast() where items[index + 1].level > items[index].level { result.insert(items[index].id) }
        return result
    }

    /// The heading that owns the current position, even when it is folded away.
    private var activeVisible: Int? { active(in: visible) }

    private func active(in visible: [OutlineItem]) -> Int? {
        guard let current = tracker.currentHeading else { return nil }
        let shown = Set(visible.map(\.id))
        if shown.contains(current) { return current }
        guard let index = items.firstIndex(where: { $0.id == current }) else { return nil }
        var level = items[index].level
        for candidate in items[..<index].reversed() where candidate.level < level {
            if shown.contains(candidate.id) { return candidate.id }
            level = candidate.level
        }
        return nil
    }

    var body: some View {

        // Computed once per render; per-row lookups made every scroll tick cost O(n²).
        let visible = self.visible
        let parents = self.parents
        let active = active(in: visible)
        let minLevel = self.minLevel
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 6) {
                Text(store.t("EN ESTA PÁGINA")).font(.system(size: 10.5, weight: .semibold)).tracking(1.2).foregroundStyle(palette.label)
                Spacer()
                if !parents.isEmpty {
                    Button {
                        withAnimation(.snappy(duration: 0.2)) {
                            let topLevel = items.filter { $0.level == minLevel }.count
                            collapsed = collapsed.isEmpty ? Set(items.filter { parents.contains($0.id) && ($0.level > minLevel || topLevel > 1) }.map(\.id)) : []
                        }
                    } label: {
                        Image(systemName: collapsed.isEmpty ? "rectangle.compress.vertical" : "rectangle.expand.vertical").font(.system(size: 10.5))
                    }
                    .buttonStyle(.plain).foregroundStyle(palette.label)
                    .help(collapsed.isEmpty ? store.t("Contraer todo") : store.t("Expandir todo"))
                    .accessibilityLabel(collapsed.isEmpty ? store.t("Contraer todo") : store.t("Expandir todo"))
                }
                if items.count > 1 {
                    Button { withAnimation(.snappy(duration: 0.18)) { showFilter.toggle(); if !showFilter { filter = "" } } } label: {
                        Image(systemName: "line.3.horizontal.decrease").font(.system(size: 11))
                    }
                    .buttonStyle(.plain).foregroundStyle(showFilter ? store.accentColor : palette.label)
                    .help(store.t("Filtrar títulos")).accessibilityLabel(store.t("Filtrar títulos"))
                }
            }
            .padding(.horizontal, 8).padding(.top, 8).padding(.bottom, 6)

            if showFilter || items.count > 14 {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass").font(.system(size: 10)).foregroundStyle(palette.faint)
                    TextField(store.t("Filtrar títulos"), text: $filter).textFieldStyle(.plain).font(.system(size: 12))
                    if !filter.isEmpty {
                        Button { filter = "" } label: { Image(systemName: "xmark.circle.fill").font(.system(size: 10)) }
                            .buttonStyle(.plain).foregroundStyle(palette.faint)
                    }
                }
                .padding(.horizontal, 9).padding(.vertical, 6).sidebarCard(palette, radius: 8).padding(.bottom, 6)
            }

            if items.isEmpty {
                Text(store.t("Los títulos aparecerán aquí.")).font(.system(size: 12)).foregroundStyle(palette.faint).padding(8)
            } else {
                VStack(alignment: .leading, spacing: 1) {
                    ForEach(visible) { item in
                        row(item, active: active == item.id, parent: parents.contains(item.id), depth: min(4, item.level - minLevel))
                    }
                }
                .overlay(alignment: .leading) {
                    Rectangle().fill(palette.rail).frame(width: 1).padding(.leading, 20).padding(.vertical, 8)
                }
            }
        }
        .onAppear {
            if let id = activeVisible { proxy.scrollTo(id, anchor: .center) }
        }
        .onDisappear { followWork?.cancel() }
        .onChange(of: store.contentVersion) { _, _ in collapsed = []; filter = "" }
        .onChange(of: tracker.currentHeading) { _, _ in
            // Follow the reader only once scrolling pauses; scrolling the sidebar mid-gesture stutters.
            followWork?.cancel()
            let work = DispatchWorkItem {
                guard hovered == nil, let id = activeVisible else { return }
                proxy.scrollTo(id)
            }
            followWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
        }
    }

    private func row(_ item: OutlineItem, active: Bool, parent: Bool, depth: Int) -> some View {
        HStack(spacing: 4) {
            ZStack {
                if active { Circle().fill(store.accentColor).frame(width: 6, height: 6) }
            }
            .frame(width: 12)
            Spacer().frame(width: CGFloat(depth) * 13)
            if parent && filter.isEmpty {
                Button {
                    withAnimation(.snappy(duration: 0.2)) {
                        if collapsed.contains(item.id) { collapsed.remove(item.id) } else { collapsed.insert(item.id) }
                    }
                } label: {
                    Image(systemName: "chevron.right").font(.system(size: 8, weight: .bold))
                        .rotationEffect(.degrees(collapsed.contains(item.id) ? 0 : 90))
                        .foregroundStyle(palette.faint).frame(width: 12, height: 16).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            } else {
                Spacer().frame(width: 12)
            }
            Text(item.title)
                // Same weight when active: a bolder title can wrap differently and re-lay out the whole sidebar.
                .font(.system(size: depth == 0 ? 13 : 12.5, weight: depth == 0 ? .medium : .regular))
                .foregroundStyle(active ? store.accentColor : (depth == 0 ? palette.strong : palette.text))
                .lineLimit(2).multilineTextAlignment(.leading)
            Spacer(minLength: 4)
        }
        .padding(.vertical, 6).padding(.trailing, 6)
        .background {
            RoundedRectangle(cornerRadius: 9)
                .fill(active ? palette.active(store.accentColor) : (hovered == item.id ? palette.hover : .clear))
        }
        .contentShape(Rectangle())
        .onTapGesture {
            store.navigate(item)
            dismiss()
        }
        .onHover { inside in hovered = inside ? item.id : (hovered == item.id ? nil : hovered) }
        // Only long titles need a tooltip; each one is a tracking area AppKit refreshes on every change.
        .help(item.title.count > 32 ? item.title : "")
        .id(item.id)
        // No animation: the highlight moves while you scroll, and each animated frame redraws the whole sidebar.
    }
}

extension GitFileState {
    func color(_ palette: SidebarPalette) -> Color {
        switch self {
        case .modified: .orange
        case .added, .untracked: .green
        case .conflicted: .red
        case .ignored: palette.faint
        }
    }
}
