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
        // The sample may end inside a character, which is at most four bytes long.
        return (0...(bytes.count > page ? 3 : 0)).contains { decode(bytes.prefix(page).dropLast($0)) != nil }
    }

    /// The text of a file and the encoding to save it in; nil when it is not text in an encoding DocDazi knows.
    static func decode(_ data: Data) -> (text: String, encoding: TextEncoding)? {
        for encoding in [TextEncoding.utf16LittleEndian, .utf16BigEndian] where data.starts(with: encoding.mark) {
            guard let text = String(data: data.dropFirst(encoding.mark.count), encoding: encoding.encoding),
                  !text.unicodeScalars.contains(where: { isBinary($0.value) }) else { return nil }
            return (text, encoding)
        }
        // An ASCII header or a NUL-filled file can be valid UTF-8 but not a text document.
        guard !data.starts(with: "%PDF-".utf8), !data.starts(with: "bplist00".utf8),
              !data.contains(where: { isBinary(UInt32($0)) }) else { return nil }
        if let text = String(data: data, encoding: .utf8) { return (text, .utf8) }
        guard looksChinese(data) else { return nil }
        for encoding in [TextEncoding.gbk, .gb18030] {
            // Only when saving would give back the same bytes.
            if let text = String(data: data, encoding: encoding.encoding), encoding.data(for: text) == data { return (text, encoding) }
        }
        return nil
    }

    private static func isBinary(_ value: UInt32) -> Bool { value < 0x20 && ![9, 10, 12, 13, 27].contains(value) }

    /// Bytes in many encodings are also valid GBK. The system tells them apart by what the text would say. It is slow,
    /// so it gets a part, and long stretches of ASCII would outweigh a few Chinese comments in code, so they are cut short.
    private static func looksChinese(_ data: Data) -> Bool {
        guard let start = data.firstIndex(where: { $0 >= 0x80 }) else { return false }
        var sample = Data(), ascii = 0
        for byte in data[start...] {
            if sample.count == 4096 { break }
            ascii = byte < 0x80 ? ascii + 1 : 0
            if ascii <= 16 { sample.append(byte) }
        }
        // The part may end inside a character.
        return (0...(sample.count == 4096 ? 3 : 0)).contains {
            let found = NSString.stringEncoding(for: sample.dropLast($0), encodingOptions: [.likelyLanguageKey: "zh-Hans"],
                                                convertedString: nil, usedLossyConversion: nil)
            return found == TextEncoding.gb18030.encoding.rawValue
        }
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

/// How a text file is stored. It is saved the way it was found.
enum TextEncoding {
    case utf8, utf16LittleEndian, utf16BigEndian, gbk, gb18030

    var label: String {
        switch self {
        case .utf8: return "UTF-8"
        case .utf16LittleEndian: return "UTF-16 LE"
        case .utf16BigEndian: return "UTF-16 BE"
        case .gbk: return "GBK"
        case .gb18030: return "GB18030"
        }
    }

    var encoding: String.Encoding {
        func chinese(_ encoding: CFStringEncodings) -> String.Encoding {
            String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(encoding.rawValue)))
        }
        switch self {
        case .utf8: return .utf8
        case .utf16LittleEndian: return .utf16LittleEndian
        case .utf16BigEndian: return .utf16BigEndian
        case .gbk: return chinese(.GBK_95)
        case .gb18030: return chinese(.GB_18030_2000)
        }
    }

    /// The byte order mark UTF-16 files are recognized by.
    var mark: Data {
        switch self {
        case .utf16LittleEndian: return Data([0xff, 0xfe])
        case .utf16BigEndian: return Data([0xfe, 0xff])
        default: return Data()
        }
    }

    /// Nil when the text has characters this encoding does not.
    func data(for text: String) -> Data? {
        guard let data = text.data(using: encoding) else { return nil }
        // The conversion to GBK can drop or replace a character without failing, such as a zero-width joiner.
        if self == .gbk || self == .gb18030, String(data: data, encoding: encoding)?.utf8.elementsEqual(text.utf8) != true { return nil }
        return mark + data
    }
}
