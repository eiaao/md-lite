import XCTest
@testable import MDLite

final class ReadingPreferencesTests: XCTestCase {
    func testSystemLanguageSelection() {
        XCTAssertEqual(ReaderLanguage.resolve("system", preferred: ["es-HN", "en-US"]), "es")
        XCTAssertEqual(ReaderLanguage.resolve("system", preferred: ["en-GB", "es"]), "en")
        XCTAssertEqual(ReaderLanguage.resolve("system", preferred: ["fr", "es-MX"]), "es")
        XCTAssertEqual(ReaderLanguage.resolve("system", preferred: ["ja"]), "en")
        XCTAssertEqual(ReaderLanguage.resolve("en", preferred: ["es"]), "en")
        XCTAssertEqual(ReaderLanguage.resolve("es", preferred: ["en"]), "es")
    }

    func testSimplifiedChineseFollowsPreferredLanguageOrder() {
        XCTAssertEqual(ReaderLanguage.resolve("zh-Hans", preferred: ["en"]), "zh-Hans")
        for locale in ["zh-Hans-CN", "zh-CN", "zh_SG", "zh"] {
            XCTAssertEqual(ReaderLanguage.resolve("system", preferred: ["fr", locale, "en"]), "zh-Hans")
        }
        XCTAssertEqual(ReaderLanguage.resolve("system", preferred: ["es", "zh-Hans"]), "es")
        XCTAssertEqual(ReaderLanguage.resolve("system", preferred: ["zh-Hant-TW", "en"]), "en")
        XCTAssertEqual(ReaderLanguage.text("Abrir carpeta…", language: "zh-Hans"), "打开文件夹…")
        XCTAssertEqual(ReaderLanguage.text("EN ESTA PÁGINA", language: "zh-Hans"), "文档大纲")
    }

    func testChineseCatalogMatchesEnglishKeysAndFormatArguments() {
        let chinese = ReaderLanguage.simplifiedChinese
        XCTAssertEqual(Set(chinese.keys), Set(ReaderLanguage.english.keys))
        func arguments(_ text: String) -> [String] { text.matches(of: #/%[d@]/#).map { String($0.output) } }
        for (key, translation) in chinese {
            XCTAssertFalse(translation.isEmpty, key)
            XCTAssertEqual(arguments(translation), arguments(key), key)
        }
    }

    @MainActor
    func testChineseReadingCountIncludesHanWithoutSpaces() {
        let store = ReaderStore()
        let original = store.language
        defer { store.language = original }
        store.language = "zh-Hans"
        XCTAssertTrue(store.readPastedText("# 项目文档\n\n阅读 Markdown，使用 Swift 6。"))
        XCTAssertEqual(store.wordCount, 11)
        XCTAssertTrue(store.readPastedText(String(repeating: "字", count: 221)))
        XCTAssertEqual(store.readingMinutes, 2)
    }

    @MainActor
    func testChineseWelcomeAndDocumentSwitching() {
        let store = ReaderStore()
        let original = store.language
        defer { store.language = original }
        store.language = "zh-Hans"
        store.welcome()
        XCTAssertEqual(store.title, "欢迎")
        XCTAssertTrue(store.source.hasPrefix("# 欢迎使用 MD Lite"))
        let text = "# 笔记\n\n整理资料"
        XCTAssertTrue(store.readPastedText(text))
        store.language = "en"
        store.language = "zh-Hans"
        XCTAssertEqual(store.title, "粘贴的文本")
        XCTAssertEqual(store.source, text)
        XCTAssertEqual(store.outline.first?.title, "笔记")
    }

    @MainActor
    func testPastedDocumentSurvivesPreferenceChanges() {
        let store = ReaderStore()
        let language = store.language
        let accent = store.accent
        defer { store.language = language; store.accent = accent }
        let input = "# My own text\n\n**Keep this**"
        XCTAssertTrue(store.readPastedText(input))
        store.language = "es"
        store.accent = "purple"
        XCTAssertEqual(store.source, input)
        XCTAssertEqual(store.title, "Texto pegado")
        XCTAssertEqual(store.rendered.outline.first?.title, "My own text")
        store.language = "en"
        XCTAssertEqual(store.source, input)
        XCTAssertEqual(store.title, "Pasted Text")
        XCTAssertFalse(store.readPastedText("  \n"))
        XCTAssertEqual(store.source, input)
        XCTAssertFalse(store.readPastedText(String(repeating: "a", count: 5_000_001)))
        XCTAssertEqual(store.source, input)
        store.welcome()
        XCTAssertTrue(store.isWelcome)
        XCTAssertTrue(store.source.contains("A little space"))
    }
}
