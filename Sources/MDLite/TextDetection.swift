import Foundation
import UniformTypeIdentifiers

extension FileTypes {
    /// For unknown file types, read a single page before deciding whether to offer the file.
    static func hasTextContent(_ url: URL) throws -> Bool {
        let ext = url.pathExtension
        if !ext.isEmpty, let type = UTType(filenameExtension: ext),
           [.image, .pdf, .audiovisualContent, .archive, .font, .diskImage].contains(where: type.conforms(to:)) {
            return false
        }
        let file = try FileHandle(forReadingFrom: url)
        defer { file.closeFile() }
        let page = Int(getpagesize())
        let bytes = try file.read(upToCount: page + 1) ?? Data()
        var end = min(page, bytes.count)
        // The next byte tells us if a UTF-8 character straddles the sample boundary.
        if end < bytes.count {
            while end > 0 && bytes[end] & 0xc0 == 0x80 { end -= 1 }
            guard end > 0 else { return false }
        }
        return decodeText(bytes.prefix(end)) != nil
    }

    static func decodeText(_ data: Data) -> String? {
        // An ASCII header or a NUL-filled file can be valid UTF-8 but not a text document.
        guard !data.starts(with: "%PDF-".utf8), !data.starts(with: "bplist00".utf8),
              !data.contains(where: { $0 < 0x20 && ![9, 10, 12, 13, 27].contains($0) }) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func kind(of url: URL, source: String) -> DocumentKind {
        if let known = kind(of: url) { return known }
        let sample = source.prefix(Int(getpagesize())).drop(while: { $0.isWhitespace || $0 == "\u{feff}" })
        guard let first = sample.first else { return .text }
        let line = sample.prefix(while: { !$0.isNewline })
        if line.hasPrefix("#!"), let language = scriptLanguage(line.dropFirst(2)) {
            return .code(language: language)
        }
        if first == "{" || first == "[" {
            if (try? JSONSerialization.jsonObject(with: Data(source.utf8))) != nil { return .code(language: "json") }
        }
        let header = line.lowercased()
        if header.hasPrefix("<!doctype html") || header.hasPrefix("<html") { return .code(language: "html") }
        if header.hasPrefix("<?xml") || header.hasPrefix("<svg") { return .code(language: "xml") }
        if header.hasPrefix("<?php") { return .code(language: "php") }
        if header.hasPrefix("diff --git ") { return .code(language: "diff") }
        let text = String(sample)
        for (language, pattern) in signatures where text.range(of: pattern, options: .regularExpression) != nil {
            return .code(language: language)
        }
        return .text
    }

    private static func scriptLanguage(_ shebang: Substring) -> String? {
        let words = shebang.split(whereSeparator: \.isWhitespace)
        guard let command = words.first else { return nil }
        var interpreter = (String(command) as NSString).lastPathComponent
        if interpreter == "env" {
            // Covers env -S python3 -u and environment assignments before the interpreter.
            guard let name = words.dropFirst().first(where: { !$0.hasPrefix("-") && !$0.contains("=") }) else { return nil }
            interpreter = (String(name) as NSString).lastPathComponent
        }
        let name = interpreter.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "0123456789."))
        switch name {
        case "sh", "bash", "zsh", "dash", "ash", "ksh", "fish": return "shell"
        case "python", "pypy": return "python"
        case "node", "nodejs", "bun": return "javascript"
        case "deno", "ts-node": return "typescript"
        case "ruby", "perl", "php", "swift", "lua", "julia": return name
        case "pwsh", "powershell": return "powershell"
        case "rscript": return "r"
        default: return nil
        }
    }

    // Only distinctive syntax at the start of lines. A single keyword in prose is insufficient.
    private static let signatures: [(String, String)] = [
        ("python", #"(?m)^[ \t]*(?:(?:async )?def \w+\([^\n]*\)[^\n]*:|from [\w.]+ import \w+|if __name__\s*==\s*['"]__main__['"])"#),
        ("shell", #"(?m)^[ \t]*(?:set -[a-zA-Z]*[eu][a-zA-Z]*\b|(?:export|local) \w+=|(?:if|while) \[\[? .*\];[ \t]*(?:then|do)\b)"#),
        ("javascript", #"(?m)^[ \t]*(?:(?:const|let|var) \w+\s*=\s*(?:require\(|.*=>)|(?:export )?(?:async )?function \w+\(.*\)\s*\{|console\.(?:log|warn|error)\()"#),
        ("sql", #"(?im)^[ \t]*(?:select\b.+\bfrom\s+\w|create\s+table\s+\w|insert\s+into\s+\w)"#),
        ("ini", #"(?m)^\[[\w .-]+\][ \t]*\r?\n[ \t]*[\w.-]+[ \t]*="#),
        ("yaml", #"(?m)^[ \t]*[\w.-]+:[ \t][^\n]*\n[ \t]*[\w.-]+:[ \t]"#)
    ]
}
