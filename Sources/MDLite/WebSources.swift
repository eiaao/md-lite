import Foundation

/// Read Markdown and other text documents from the web.
/// One HTTPS request per open, no cookies, nothing kept.
enum WebSources {
    struct Page {
        let text: String
        /// Where the text really came from, after redirects and GitHub rewriting.
        let source: URL
    }

    enum Failure: Error {
        case notWeb, status(Int), tooLarge, notText
    }

    static let limit = 5_000_000

    static func isWeb(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        return scheme == "https" || scheme == "http"
    }

    /// A pasted string that is a single web link, if any.
    static func link(in text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.contains(where: \.isWhitespace), let url = URL(string: trimmed), isWeb(url), url.host != nil else { return nil }
        return url
    }

    /// GitHub pages for files and gists show HTML around the file; their raw versions are the file.
    static func rawURL(for url: URL) -> URL {
        guard let host = url.host?.lowercased() else { return url }
        let parts = url.path.split(separator: "/").map(String.init)
        if host == "github.com" || host == "www.github.com" {
            // github.com/owner/repo/blob/branch/path → raw.githubusercontent.com/owner/repo/branch/path
            if parts.count >= 5, parts[2] == "blob" || parts[2] == "raw" {
                let path = ([parts[0], parts[1]] + parts[3...]).joined(separator: "/")
                return URL(string: "https://raw.githubusercontent.com/" + path) ?? url
            }
            // github.com/owner/repo → the repository's README
            if parts.count == 2 {
                return URL(string: "https://raw.githubusercontent.com/\(parts[0])/\(parts[1])/HEAD/README.md") ?? url
            }
        }
        if host == "gist.github.com", parts.count >= 2 {
            return URL(string: "https://gist.githubusercontent.com/\(parts[0])/\(parts[1])/raw") ?? url
        }
        return url
    }

    static func fetch(_ url: URL) async throws -> Page {
        guard isWeb(url) else { throw Failure.notWeb }
        let target = rawURL(for: url)
        var request = URLRequest(url: target, timeoutInterval: 20)
        request.setValue("text/markdown, text/plain, */*;q=0.5",
                         forHTTPHeaderField: "Accept")
        let session = URLSession(configuration: .ephemeral)
        let (data, response) = try await session.data(for: request)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) { throw Failure.status(http.statusCode) }
        return try page(from: data, source: response.url ?? target)
    }

    static func page(from data: Data, source: URL) throws -> Page {
        guard data.count <= limit else { throw Failure.tooLarge }
        guard let text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1),
              !text.contains("\u{0}") else { throw Failure.notText }
        return Page(text: text, source: source)
    }
}
