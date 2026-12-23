import Foundation

enum GitFileState: Equatable {
    case modified, added, untracked, conflicted, ignored

    /// The letter shown at the end of a row, as in VS Code. Ignored items are only dimmed.
    var letter: String? {
        switch self {
        case .modified: "M"
        case .added: "A"
        case .untracked: "U"
        case .conflicted: "!"
        case .ignored: nil
        }
    }

    var label: String {
        switch self {
        case .modified: "Modificado"
        case .added: "Añadido"
        case .untracked: "Sin seguimiento"
        case .conflicted: "Conflicto"
        case .ignored: "Ignorado"
        }
    }

    /// Maps the two status columns of `git status --porcelain`. Deleted files are not on the tree, so they map to nil.
    init?(x: Character, y: Character) {
        switch (x, y) {
        case ("?", "?"): self = .untracked
        case ("!", "!"): self = .ignored
        case ("U", _), (_, "U"), ("A", "A"), ("D", "D"): self = .conflicted
        case ("A", _), ("C", _), (_, "A"): self = .added
        case ("M", _), ("R", _), ("T", _), (_, "M"), (_, "R"), (_, "C"), (_, "T"): self = .modified
        default: return nil
        }
    }
}

/// Git state of the files under the working folder, from one `git status` run.
struct GitStatus: Equatable {
    /// Standardized path of the working folder; keys below are relative to it.
    let base: String
    /// Untracked and ignored folders are reported once, with a trailing "/", and cover everything inside.
    let entries: [String: GitFileState]
    /// Folders that contain a change, including untracked folders themselves.
    let dirtyFolders: Set<String>

    /// `prefix` is the working folder's path inside the repository (`git rev-parse --show-prefix`),
    /// because porcelain paths are relative to the repository root.
    static func parse(_ output: String, prefix: String, base: String) -> GitStatus {
        var entries: [String: GitFileState] = [:]
        var dirty: Set<String> = []
        var fields = output.split(separator: "\0").makeIterator()
        while let field = fields.next() {
            let x = field[field.startIndex], y = field[field.index(after: field.startIndex)]
            // A rename or copy, staged or in the work tree, is followed by a field holding the original path.
            if "RC".contains(x) || "RC".contains(y) { _ = fields.next() }
            guard let state = GitFileState(x: x, y: y) else { continue }
            let path = String(field.dropFirst(3).dropFirst(prefix.count))
            entries[path] = state
            guard state != .ignored else { continue }
            var folder = path.hasSuffix("/") ? String(path.dropLast()) : (path as NSString).deletingLastPathComponent
            while !folder.isEmpty {
                guard dirty.insert(folder).inserted else { break }
                folder = (folder as NSString).deletingLastPathComponent
            }
        }
        return GitStatus(base: base, entries: entries, dirtyFolders: dirty)
    }

    private func relative(_ url: URL) -> String? {
        let path = url.standardizedFileURL.path
        guard path.hasPrefix(base + "/") else { return nil }
        return String(path.dropFirst(base.count + 1))
    }

    /// The item's own state, or the state of the nearest untracked or ignored folder around it.
    /// When the working folder itself is untracked or ignored, git reports it under the empty key.
    /// Packages are rows without children in the tree but folders to git, so both spellings are looked up.
    func state(of url: URL) -> GitFileState? {
        guard var path = relative(url) else { return nil }
        if let own = entries[path] ?? entries[path + "/"] { return own }
        while !path.isEmpty {
            path = (path as NSString).deletingLastPathComponent
            if let enclosing = entries[path.isEmpty ? "" : path + "/"] { return enclosing }
        }
        return nil
    }

    /// Packages are file rows that cannot be opened, so a change inside one is shown on the row itself.
    func fileRowState(of url: URL) -> GitFileState? {
        state(of: url) ?? (relative(url).map(dirtyFolders.contains) == true ? .modified : nil)
    }

    /// Git reports an untracked folder once, so the folders inside it count as changed through their own state.
    func containsChanges(_ folder: URL) -> Bool {
        guard let path = relative(folder) else { return false }
        if dirtyFolders.contains(path) { return true }
        if let state = state(of: folder) { return state != .ignored }
        return false
    }

    /// Without the command line tools, /usr/bin/git is a stub that asks to install them on every call,
    /// so the feature stays off. `xcode-select -p` answers without asking.
    static let gitAvailable: Bool = (try? run("/usr/bin/xcode-select", ["-p"])) != nil

    /// Nil when the folder is not inside a Git repository, so the tree looks as it does without Git.
    static func load(at folder: URL) -> GitStatus? {
        guard gitAvailable else { return nil }
        // The tree lists children under their real path, so a working folder reached through a symlink is resolved first.
        let path = folder.resolvingSymlinksInPath().standardizedFileURL.path
        do {
            guard let prefix = try run("/usr/bin/git", ["-c", "core.fsmonitor=false", "-C", path, "rev-parse", "--show-prefix"]) else { return nil }
            guard let output = try run("/usr/bin/git", ["-c", "core.fsmonitor=false", "-C", path, "status", "--porcelain=v1", "-z", "--ignored",
                                                       // Pinned so a user's status.showUntrackedFiles cannot hide untracked files;
                                                       // edits inside a submodule belong to that repository.
                                                       "--untracked-files=normal", "--ignore-submodules=dirty", "--", "."]) else {
                NSLog("DocDazi: git status failed in %@", path)
                return nil
            }
            return parse(output, prefix: prefix.trimmingCharacters(in: .newlines), base: path)
        } catch {
            NSLog("DocDazi: %@", error.localizedDescription)
            return nil
        }
    }

    /// Standard output, or nil when the command exits with an error.
    static func run(_ tool: String, _ arguments: [String]) throws -> String? {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: tool)
        task.arguments = arguments
        // A status run must not take the index lock away from a commit running in a terminal.
        task.environment = ProcessInfo.processInfo.environment.merging(["GIT_OPTIONAL_LOCKS": "0"]) { $1 }
        let output = Pipe()
        task.standardOutput = output
        task.standardError = FileHandle.nullDevice
        try task.run()
        let data = output.fileHandleForReading.readDataToEndOfFile()
        task.waitUntilExit()
        return task.terminationStatus == 0 ? String(decoding: data, as: UTF8.self) : nil
    }
}
