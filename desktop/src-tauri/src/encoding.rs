//! How text files are stored (macOS TextDetection): UTF-8, UTF-16 with its byte order mark, GBK and
//! GB18030. A file is saved the way it was found.

use chardetng::{EncodingDetector, Iso2022JpDetection, Utf8Detection};
use encoding_rs::{BIG5, EUC_JP, EUC_KR, GB18030, GBK, SHIFT_JIS, UTF_16BE, UTF_16LE, WINDOWS_1252};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Encoding {
    #[default]
    #[serde(rename = "utf-8")]
    Utf8,
    #[serde(rename = "utf-16le")]
    Utf16Le,
    #[serde(rename = "utf-16be")]
    Utf16Be,
    #[serde(rename = "gbk")]
    Gbk,
    #[serde(rename = "gb18030")]
    Gb18030,
}

const MARK_LE: [u8; 2] = [0xff, 0xfe];
const MARK_BE: [u8; 2] = [0xfe, 0xff];

fn is_binary(code: u32) -> bool {
    code < 0x20 && ![9, 10, 12, 13, 27].contains(&code)
}

impl Encoding {
    /// `None` when the bytes are not in this encoding.
    pub fn decode(self, bytes: &[u8]) -> Option<String> {
        let (encoding, body) = match self {
            Encoding::Utf8 => return std::str::from_utf8(bytes).ok().map(str::to_string),
            Encoding::Utf16Le => (UTF_16LE, bytes.strip_prefix(&MARK_LE)?),
            Encoding::Utf16Be => (UTF_16BE, bytes.strip_prefix(&MARK_BE)?),
            // The standard reads GBK as GB18030, which contains it.
            Encoding::Gbk | Encoding::Gb18030 => (GB18030, bytes),
        };
        encoding.decode_without_bom_handling_and_without_replacement(body).map(|text| text.into_owned())
    }

    /// `None` when the text has characters this encoding does not.
    pub fn encode(self, text: &str) -> Option<Vec<u8>> {
        let chinese = |encoding: &'static encoding_rs::Encoding| {
            let (bytes, _, unmappable) = encoding.encode(text);
            (!unmappable).then(|| bytes.into_owned())
        };
        match self {
            Encoding::Utf8 => Some(text.as_bytes().to_vec()),
            Encoding::Utf16Le => Some(MARK_LE.into_iter().chain(text.encode_utf16().flat_map(u16::to_le_bytes)).collect()),
            Encoding::Utf16Be => Some(MARK_BE.into_iter().chain(text.encode_utf16().flat_map(u16::to_be_bytes)).collect()),
            Encoding::Gbk => chinese(GBK),
            Encoding::Gb18030 => chinese(GB18030),
        }
    }
}

/// The text of a file and the encoding to save it in; `None` when it is not text in one known here.
pub fn decode(bytes: &[u8]) -> Option<(String, Encoding)> {
    for (mark, encoding) in [(MARK_LE, Encoding::Utf16Le), (MARK_BE, Encoding::Utf16Be)] {
        if bytes.starts_with(&mark) {
            return encoding.decode(bytes).filter(|text| !text.chars().any(|c| is_binary(c.into()))).map(|text| (text, encoding));
        }
    }
    // An ASCII header or a NUL-filled file can be valid UTF-8 but not a text document.
    if bytes.starts_with(b"%PDF-") || bytes.starts_with(b"bplist00") || bytes.iter().any(|&b| is_binary(b.into())) {
        return None;
    }
    if let Some(text) = Encoding::Utf8.decode(bytes) {
        return Some((text, Encoding::Utf8));
    }
    if !looks_chinese(bytes) {
        return None;
    }
    let text = Encoding::Gb18030.decode(bytes)?;
    // Only when saving would give back the same bytes.
    let encoding = [Encoding::Gbk, Encoding::Gb18030].into_iter().find(|encoding| encoding.encode(&text).as_deref() == Some(bytes))?;
    Some((text, encoding))
}

/// Whether the start of a file reads as text. The sample may end inside a character, which is at most four bytes long.
pub fn starts_as_text(sample: &[u8], cut: bool) -> bool {
    (0..=if cut { 3 } else { 0 }).any(|less| decode(&sample[..sample.len() - less]).is_some())
}

const DETECTED: usize = 4096;

/// Bytes in many encodings are also valid GBK; they are told apart by what the text would say. Long
/// stretches of ASCII say nothing, so they are cut short.
fn looks_chinese(bytes: &[u8]) -> bool {
    let start = bytes.iter().position(|b| !b.is_ascii()).unwrap_or(bytes.len());
    let mut ascii = 0;
    let sample: Vec<u8> = bytes[start..]
        .iter()
        .copied()
        .filter(|b| {
            ascii = if b.is_ascii() { ascii + 1 } else { 0 };
            ascii <= 16
        })
        .take(DETECTED)
        .collect();
    let mut detector = EncodingDetector::new(Iso2022JpDetection::Deny);
    detector.feed(&sample, sample.len() < DETECTED);
    let guess = detector.guess(None, Utf8Detection::Deny);
    // A single character is not enough to go by. It counts as Chinese unless it is likely something
    // else; told to expect Chinese, the detector would take most other East Asian text for it.
    guess == GBK || (![SHIFT_JIS, EUC_JP, EUC_KR, BIG5, WINDOWS_1252].contains(&guess) && detector.guess(Some(b"cn"), Utf8Detection::Deny) == GBK)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gbk(text: &str) -> Vec<u8> {
        Encoding::Gbk.encode(text).unwrap()
    }

    #[test]
    fn plain_text_and_data() {
        assert_eq!(decode(b"tab\tff\x0cesc\x1b\r\n").unwrap().1, Encoding::Utf8);
        for data in [&b"%PDF-1.7"[..], b"bplist00", b"bell\x07", &[0xff, 0xfe, 0, 0], &[0xff, 0xfe, 0x41]] {
            assert_eq!(decode(data), None, "{data:x?}");
        }
    }

    #[test]
    fn utf_16_keeps_its_byte_order_mark() {
        for (encoding, mark) in [(Encoding::Utf16Le, MARK_LE), (Encoding::Utf16Be, MARK_BE)] {
            let bytes = encoding.encode("héllo 你好😀\n").unwrap();
            assert!(bytes.starts_with(&mark));
            assert_eq!(decode(&bytes), Some(("héllo 你好😀\n".into(), encoding)));
        }
    }

    #[test]
    fn chinese_opens_also_beyond_gb2312_and_as_a_few_comments_in_code() {
        for (text, encoding) in [("姓名,城市\r\n张三,北京\r\n", Encoding::Gbk), ("繁體中文測試檔案", Encoding::Gbk), ("你好😀", Encoding::Gb18030), ("是", Encoding::Gbk)] {
            assert_eq!(decode(&encoding.encode(text).unwrap()), Some((text.into(), encoding)));
        }
        let code = "for (int i = 0; i < count; i++) {\n    total += values[i] * weight;\n}\n".repeat(80);
        for comment in ["是", "初始化", "返回总数", "繁體註釋"] {
            let text = format!("// {comment}\n{code}");
            assert_eq!(decode(&gbk(&text)), Some((text, Encoding::Gbk)), "{comment}");
        }
        // The Chinese comes late in a long file.
        assert_eq!(decode(&gbk(&("log line ok\n".repeat(20_000) + "错误：文件不存在\n"))).unwrap().1, Encoding::Gbk);
    }

    #[test]
    fn other_legacy_encodings_are_not_taken_for_chinese() {
        for (text, encoding) in [
            ("Un café, s'il vous plaît, à l'hôtel près de la forêt. Größe, Übung, Straße.", WINDOWS_1252),
            ("日本語の文章です。カタカナとひらがなを含みます。", SHIFT_JIS),
            ("Größe, Übung", WINDOWS_1252),
            ("Привет, мир", encoding_rs::WINDOWS_1251),
            ("日本語の文章です。", EUC_JP),
            ("臺灣與香港的讀者習慣閱讀繁體字", BIG5),
            ("한국어 문장입니다. 안녕하세요.", EUC_KR),
        ] {
            assert_eq!(decode(&encoding.encode(text).0), None, "{text}");
        }
    }

    #[test]
    fn a_character_cut_by_the_sample_is_still_text() {
        for lead in 0..4 {
            for encoding in [Encoding::Utf8, Encoding::Gbk, Encoding::Utf16Le] {
                let bytes = encoding.encode(&("x".repeat(lead) + &"汉字".repeat(3000))).unwrap();
                assert!(starts_as_text(&bytes[..4096], true), "{encoding:?} {lead}");
            }
        }
        assert!(!starts_as_text(&[b'a', 0xff, b'b'], false));
    }

    #[test]
    fn gbk_never_drops_or_replaces_a_character_quietly() {
        for text in ["你好\u{200d}", "你好¥100", "你好😀"] {
            assert_eq!(Encoding::Gbk.encode(text), None, "{text}");
        }
        assert!(Encoding::Gbk.encode("价格“100”元——€").is_some());
    }
}
