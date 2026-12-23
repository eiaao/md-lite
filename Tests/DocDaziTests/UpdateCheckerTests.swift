import XCTest
@testable import DocDazi

/// Answers every request with one canned response.
private final class CannedResponse: URLProtocol {
    nonisolated(unsafe) static var status = 200
    nonisolated(unsafe) static var body = "{}"
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(Self.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@MainActor
final class UpdateCheckerTests: XCTestCase {
    private func latest(status: Int, body: String = "{}") async throws -> UpdateChecker.Release? {
        CannedResponse.status = status
        CannedResponse.body = body
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CannedResponse.self]
        return try await UpdateChecker.latest(session: URLSession(configuration: configuration))
    }

    func testARepositoryWithoutReleasesIsNotAnError() async throws {
        let release = try await latest(status: 404)
        XCTAssertNil(release)
    }

    func testAReleaseIsRead() async throws {
        let release = try await latest(status: 200, body: #"{"tag_name":"v0.2.0","html_url":"https://example.com/r"}"#)
        XCTAssertEqual(release?.version, "v0.2.0")
    }

    /// A refused or broken answer must not look like "up to date".
    func testAFailedRequestIsAnError() async {
        for (status, body) in [(403, "{}"), (500, "{}"), (200, "{}")] {
            do {
                _ = try await latest(status: status, body: body)
                XCTFail("\(status) \(body) was accepted")
            } catch {}
        }
    }

}
