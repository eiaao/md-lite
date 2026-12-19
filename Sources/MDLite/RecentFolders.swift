import SwiftUI
import AppKit

/// Menu items for the recent working folders, in the File menu and the sidebar's open menu.
/// A click replaces the window's folder; ⌘-click opens the folder in a new window.
struct RecentFolderItems: View {
    @ObservedObject var prefs: AppPreferences
    let bench: Workbench?

    var body: some View {
        ForEach(prefs.recentFolders, id: \.self) { url in
            Button(prefs.recentFolderTitle(url)) {
                DocumentRouter.shared.openFolder(url, in: bench, newWindow: NSEvent.modifierFlags.contains(.command))
            }
        }
        Divider()
        Button(prefs.t("Vaciar la lista de carpetas recientes")) { prefs.clearRecentFolders() }
    }
}

extension AppPreferences {
    /// The folder's name, with its parent added when another recent folder has the same name.
    func recentFolderTitle(_ url: URL) -> String {
        let name = url.lastPathComponent
        guard recentFolders.filter({ $0.lastPathComponent == name }).count > 1 else { return name }
        return "\(name) — \((url.deletingLastPathComponent().path as NSString).abbreviatingWithTildeInPath)"
    }
}
