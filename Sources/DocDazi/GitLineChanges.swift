import Foundation

/// How a run of lines differs from the version staged in Git, as VS Code marks them beside the text.
enum LineChangeKind: Equatable {
    case added, modified, deleted
}

/// A run of changed lines in the current text. A deletion covers no lines; it sits just before `lines.lowerBound`.
struct LineChange: Equatable {
    let kind: LineChangeKind
    let lines: Range<Int>
}

/// The changes against the staged text for one version of a document's text.
struct GitLineResult: Equatable {
    let textVersion: Int
    let changes: [LineChange]
}

/// A change placed in a text view: the characters of its lines, or where a deletion was.
struct LineMark: Equatable {
    let kind: LineChangeKind
    let range: NSRange
}

/// Where each line of a text starts, in UTF-16 offsets (the unit of NSRange). Lines end at "\n";
/// as in git, a final newline ends the last line rather than starting an empty one.
struct TextLines {
    let starts: [Int]
    let length: Int
    let count: Int

    init(_ text: String) {
        let ns = text as NSString
        var starts = [0]
        var location = 0
        while true {
            let newline = ns.range(of: "\n", options: .literal, range: NSRange(location: location, length: ns.length - location))
            guard newline.location != NSNotFound else { break }
            location = newline.location + 1
            starts.append(location)
        }
        self.starts = starts
        length = ns.length
        count = starts.last == length ? starts.count - 1 : starts.count
    }

    /// The characters of the change's lines without their final newline; an empty line is its newline, so it can be drawn.
    /// A deletion is the empty range where its marker goes. Lines past the end are clamped to it.
    func characters(of change: LineChange) -> NSRange {
        let first = min(change.lines.lowerBound, count), end = min(change.lines.upperBound, count)
        let start = first < starts.count ? starts[first] : length
        guard end > first else { return NSRange(location: start, length: 0) }
        var stop = end < starts.count ? starts[end] - 1 : length
        if stop == starts[end - 1], end < starts.count { stop += 1 }
        return NSRange(location: start, length: stop - start)
    }
}

enum LineDiff {
    /// Reads the hunk headers of `git diff -U0`: `@@ -a[,b] +c[,d] @@`, where a missing count is 1.
    /// With no context lines each hunk is one change: nothing removed is an addition, nothing added a deletion.
    /// Lines are split at LF bytes: in Swift a CR LF pair is one Character, which `split(separator: "\n")` would not cut.
    static func parse(_ output: Data) -> [LineChange] {
        var changes: [LineChange] = []
        for bytes in output.split(separator: 0x0A) where bytes.starts(with: Array("@@ -".utf8)) {
            let line = String(decoding: bytes, as: UTF8.self)
            let fields = line.split(separator: " ")
            guard fields.count >= 3 else { continue }
            func span(_ field: Substring) -> (start: Int, count: Int) {
                let parts = field.dropFirst().split(separator: ",")
                return (Int(parts[0]) ?? 0, parts.count > 1 ? Int(parts[1]) ?? 0 : 1)
            }
            let old = span(fields[1]), new = span(fields[2])
            if new.count == 0 {
                // Git numbers an empty range by the line before it.
                changes.append(LineChange(kind: .deleted, lines: new.start..<new.start))
            } else {
                changes.append(LineChange(kind: old.count == 0 ? .added : .modified, lines: (new.start - 1)..<(new.start - 1 + new.count)))
            }
        }
        return changes
    }

    /// Marks for the reading view of a Markdown file, which shows blocks rather than source lines:
    /// a block whose source a change touches is marked as a whole, added only when an addition covers all of it.
    /// A deletion between blocks is marked at the top of the next block, or at the end of the text after the last one;
    /// one inside a block, such as a line taken out of a paragraph, marks that block modified.
    /// Changes and blocks both run in source order, so one pass over each is enough.
    static func blockMarks(_ changes: [LineChange], lines: TextLines, blocks: [RenderedBlock], renderedLength: Int) -> [LineMark] {
        let blocks = blocks.filter { $0.source.length > 0 }.sorted { $0.source.location < $1.source.location }
        var kinds: [Int: LineChangeKind] = [:]
        var deletions: [Int] = []
        var first = 0
        for change in changes {
            let range = lines.characters(of: change)
            // Blocks that end before this change cannot meet it or any later one.
            while first < blocks.count, NSMaxRange(blocks[first].source) <= range.location { first += 1 }
            if change.kind == .deleted {
                let place = range.location
                if first < blocks.count, blocks[first].source.location < place, place < NSMaxRange(blocks[first].source) {
                    kinds[first] = .modified
                } else {
                    deletions.append(first < blocks.count ? blocks[first].rendered.location : renderedLength)
                }
                continue
            }
            // An empty line is its newline, so a blank line added inside a code block still touches it.
            let touched = NSRange(location: range.location, length: max(1, range.length))
            var index = first
            while index < blocks.count, blocks[index].source.location < NSMaxRange(touched) {
                let block = blocks[index].source
                if NSIntersectionRange(touched, block).length > 0 {
                    let covered = change.kind == .added && range.location <= block.location && NSMaxRange(block) <= NSMaxRange(range)
                    kinds[index] = covered && kinds[index] != .modified ? .added : .modified
                }
                index += 1
            }
        }
        let marks = kinds.map { LineMark(kind: $0.value, range: blocks[$0.key].rendered) }
            + Set(deletions).map { LineMark(kind: .deleted, range: NSRange(location: $0, length: 0)) }
        return marks.sorted { $0.range.location < $1.range.location }
    }
}

/// What a comparison reads as the current text: the document as shown, or for a long log, of which only the end is
/// shown, the file itself up to the length it had when it was read.
enum LineDiffSource {
    case text(String)
    /// `tailStart` is where the shown part begins, at a line start.
    case logFile(URL, readLength: Int, tailStart: Int)
}

/// Runs the git commands behind the line marks. The commands are pinned so that neither the repository nor the
/// user's configuration can start other programs or change the output: no file system monitor, no attribute files
/// (and so no filters), no external diff or text conversion, no context lines.
enum GitLines {
    /// The staged text of a file, as stored. Nil when the file is not in a Git index (untracked, ignored,
    /// outside a repository, unresolved conflict).
    static func stagedContent(of file: URL) -> Data? {
        let real = file.resolvingSymlinksInPath()
        let result = git(["-C", real.deletingLastPathComponent().path, "show", ":./" + real.lastPathComponent])
        return result.status == 0 ? result.output : nil
    }

    /// Whether the file is in the Git index, without reading its content.
    static func isTracked(_ file: URL) -> Bool {
        let real = file.resolvingSymlinksInPath()
        return git(["-C", real.deletingLastPathComponent().path, "rev-parse", "--verify", "--quiet", ":./" + real.lastPathComponent]).status == 0
    }

    /// Compares the current text with the staged one. Changes that are only whitespace at line ends, line endings,
    /// a final newline or blank lines are left out. Nil when git fails.
    static func changes(base: Data, current: LineDiffSource) -> [LineChange]? {
        // A private folder per comparison, removed right after: it holds a copy of the staged text.
        let folder = workFolder.appendingPathComponent(UUID().uuidString)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            defer { try? FileManager.default.removeItem(at: folder) }
            try base.write(to: folder.appendingPathComponent("base"))
            var hidden = 0, complete = true
            let input: (FileHandle) -> Void
            switch current {
            case .text(let text):
                input = { try? $0.write(contentsOf: Data(text.utf8)) }
            case let .logFile(url, readLength, tailStart):
                let log = try FileHandle(forReadingFrom: url)
                input = { pipe in
                    defer { try? log.close() }
                    (hidden, complete) = streamLog(log, length: readLength, tailStart: tailStart, to: pipe)
                }
            }
            let result = git(["-c", "core.attributesFile=/dev/null", "-C", folder.path,
                              "diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--text", "-U0",
                              "--inter-hunk-context=0", "--ignore-space-at-eol", "--ignore-blank-lines", "-O/dev/null",
                              "--", "base", "-"], input: input)
            // A log cut shorter since it was read (rotated, truncated) is no longer the text on screen.
            guard complete else { return nil }
            let changes = LineDiff.parse(result.output)
            // Exit 1 means "differs", but git also exits 1 when it cannot read a file; then there is no hunk.
            // Changes that are only ignored whitespace exit 0.
            guard result.status == 0 || (result.status == 1 && !changes.isEmpty) else {
                NSLog("DocDazi: git diff failed (%d): %@", result.status, result.error)
                return nil
            }
            guard hidden > 0 else { return changes }
            // Only the end of a long log is shown: move the changes to its lines and drop the ones above it.
            return changes.compactMap { change in
                let upper = change.lines.upperBound - hidden
                if change.kind == .deleted { return change.lines.lowerBound >= hidden ? LineChange(kind: .deleted, lines: upper..<upper) : nil }
                return upper > 0 ? LineChange(kind: change.kind, lines: max(0, change.lines.lowerBound - hidden)..<upper) : nil
            }
        } catch {
            NSLog("DocDazi: %@", error.localizedDescription)
            return nil
        }
    }

    /// Writes the first `length` bytes of the log to git and counts the lines before `tailStart`.
    /// Incomplete when the file no longer has that many bytes.
    private static func streamLog(_ file: FileHandle, length: Int, tailStart: Int, to pipe: FileHandle) -> (hidden: Int, complete: Bool) {
        var sent = 0, hidden = 0
        while sent < length, let chunk = try? file.read(upToCount: min(1 << 20, length - sent)), !chunk.isEmpty {
            if sent < tailStart { hidden += chunk.prefix(tailStart - sent).reduce(0) { $1 == 0x0A ? $0 + 1 : $0 } }
            guard (try? pipe.write(contentsOf: chunk)) != nil else { break }
            sent += chunk.count
        }
        return (hidden, sent == length)
    }

    /// Holds the per-comparison folders; whatever a previous run left behind is removed on first use.
    private static let workFolder: URL = {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("DocDazi-git")
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return folder
    }()

    private static func git(_ arguments: [String], input: ((FileHandle) -> Void)? = nil) -> (status: Int32, output: Data, error: String) {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        task.arguments = ["-c", "core.fsmonitor=false"] + arguments
        var environment = ProcessInfo.processInfo.environment
        // GIT_DIFF_OPTS would override -U0; system attributes could name filters.
        environment["GIT_DIFF_OPTS"] = nil
        environment["GIT_ATTR_NOSYSTEM"] = "1"
        environment["GIT_OPTIONAL_LOCKS"] = "0"
        task.environment = environment
        let output = Pipe(), errors = Pipe(), stdin = Pipe()
        task.standardOutput = output
        task.standardError = errors
        task.standardInput = input == nil ? FileHandle.nullDevice : stdin
        do { try task.run() } catch {
            NSLog("DocDazi: %@", error.localizedDescription)
            return (-1, Data(), error.localizedDescription)
        }
        // Input is written on its own thread so a large text never waits on a full output pipe.
        let writing = DispatchGroup()
        if let input {
            // If git quits before reading everything, writing must fail instead of raising SIGPIPE, which would end the app.
            _ = fcntl(stdin.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
            DispatchQueue.global(qos: .utility).async(group: writing) {
                input(stdin.fileHandleForWriting)
                try? stdin.fileHandleForWriting.close()
            }
        }
        var errorData = Data()
        DispatchQueue.global(qos: .utility).async(group: writing) { errorData = errors.fileHandleForReading.readDataToEndOfFile() }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        writing.wait()
        task.waitUntilExit()
        return (task.terminationStatus, data, String(decoding: errorData, as: UTF8.self))
    }
}

/// At most two git commands for the line marks run at once across the app; the rest wait their turn.
actor GitLineQueue {
    static let shared = GitLineQueue(limit: 2)
    private let limit: Int
    private var running = 0
    private var waiting: [CheckedContinuation<Void, Never>] = []

    init(limit: Int) { self.limit = limit }

    func acquire() async {
        if running < limit { running += 1; return }
        // The slot is handed over by release, so `running` stays counted.
        await withCheckedContinuation { waiting.append($0) }
    }

    func release() {
        if waiting.isEmpty { running -= 1 } else { waiting.removeFirst().resume() }
    }
}
