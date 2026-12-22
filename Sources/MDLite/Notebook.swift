import Foundation

extension FileTypes {
    /// Markdown for a Jupyter notebook: its text cells as they are, code and output in blocks, pictures inline.
    /// Nil when the text is not a notebook.
    static func markdownNotebook(from text: String) -> String? {
        guard let notebook = try? JSONDecoder().decode(Notebook.self, from: Data(text.utf8)) else { return nil }
        let language = notebook.metadata?.language_info?.name ?? ""
        var parts: [String] = []
        for cell in notebook.cells {
            switch cell.cell_type {
            case "markdown": parts.append(cell.source.text)
            case "code":
                if !cell.source.text.isEmpty { parts.append(fenced(cell.source.text, language)) }
                for output in cell.outputs ?? [] { if let shown = markdown(for: output) { parts.append(shown) } }
            default: parts.append(fenced(cell.source.text, ""))
            }
        }
        return parts.joined(separator: "\n\n")
    }

    private static func markdown(for output: Notebook.Output) -> String? {
        if let traceback = output.traceback {
            // Tracebacks carry terminal colors.
            let plain = traceback.joined(separator: "\n").replacingOccurrences(of: "\u{1b}\\[[0-9;]*[A-Za-z]", with: "", options: .regularExpression)
            return fenced(plain, "")
        }
        if let text = output.text?.text { return fenced(text, "") }
        for type in ["image/png", "image/jpeg"] {
            if let data = output.data?[type]?.lines?.text { return "![](data:\(type);base64,\(data.filter { !$0.isWhitespace }))" }
        }
        if let markdown = output.data?["text/markdown"]?.lines?.text { return markdown }
        return output.data?["text/plain"]?.lines.map { fenced($0.text, "") }
    }

    /// The fence is longer than any run of backticks inside.
    private static func fenced(_ text: String, _ language: String) -> String {
        var longest = 0, run = 0
        for character in text {
            run = character == "`" ? run + 1 : 0
            longest = max(longest, run)
        }
        let fence = String(repeating: "`", count: max(3, longest + 1))
        return fence + language + "\n" + (text.hasSuffix("\n") ? String(text.dropLast()) : text) + "\n" + fence
    }
}

/// The parts of the nbformat 4 file that are shown.
private struct Notebook: Decodable {
    /// Text stored as one string or as a list of lines.
    struct Lines: Decodable {
        let text: String
        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let lines = try? container.decode([String].self) { text = lines.joined() } else { text = try container.decode(String.self) }
        }
    }
    /// One representation of a result. Some, such as application/json, are not text.
    struct Representation: Decodable {
        let lines: Lines?
        init(from decoder: Decoder) throws { lines = try? Lines(from: decoder) }
    }
    struct Output: Decodable {
        let text: Lines?
        let data: [String: Representation]?
        let traceback: [String]?
    }
    struct Cell: Decodable {
        let cell_type: String
        let source: Lines
        let outputs: [Output]?
    }
    struct Metadata: Decodable {
        struct Language: Decodable { let name: String }
        let language_info: Language?
    }
    let cells: [Cell]
    let metadata: Metadata?
}
