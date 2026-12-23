//! Reading and writing documents (contract section 2): encodings, baselines, private temporary
//! files, permissions, line endings, and one lock per path key.

use crate::encoding::{self, Encoding};
use crate::error::{AppError, AppResult};
use crate::git::Tail;
use crate::pathkey;
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

pub const MAX_TEXT: u64 = 5_000_000;
/// A log can grow without limit; what matters is its end.
pub const LOG_TAIL: u64 = 2_000_000;

/// What a document was read or written against. `mtimeNs` is a decimal string because
/// nanoseconds since 1970 do not fit in a JavaScript number.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Baseline {
    pub file_id: String,
    pub size: u64,
    pub mtime_ns: String,
    pub hash: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineEnding {
    Lf,
    Crlf,
}

/// The `expected` argument: a baseline, `"absent"` (the target must not exist), or `null`
/// (overwrite whatever is there, only after the user chose to).
#[derive(Debug, Clone, PartialEq)]
pub enum Expected {
    Baseline(Baseline),
    Absent,
    Any,
}

impl<'de> Deserialize<'de> for Expected {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::Error;
        match serde_json::Value::deserialize(deserializer)? {
            serde_json::Value::Null => Ok(Expected::Any),
            serde_json::Value::String(s) if s == "absent" => Ok(Expected::Absent),
            value @ serde_json::Value::Object(_) => serde_json::from_value(value).map(Expected::Baseline).map_err(D::Error::custom),
            other => Err(D::Error::custom(format!("expected must be a baseline, \"absent\" or null, got {other}"))),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadResult {
    pub text: String,
    pub line_ending: LineEnding,
    pub encoding: Encoding,
    pub baseline: Baseline,
    pub size: u64,
    /// The text is only this end of a long log.
    pub tail: Option<Tail>,
}

/// Files that are looked at and never read as text (`viewers` in fileTypes.js).
const VIEWED: [&str; 25] = [
    "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "tif", "tiff", "heic", "heif", "pdf", "mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "mp4", "m4v",
    "mov", "webm", "oga",
];

pub fn is_viewed(path: &Path) -> bool {
    path.extension().is_some_and(|e| VIEWED.contains(&e.to_string_lossy().to_lowercase().as_str()))
}

/// How text goes to disk.
#[derive(Debug, Clone, Copy)]
pub struct Format {
    pub line_ending: LineEnding,
    pub encoding: Encoding,
}

impl From<LineEnding> for Format {
    fn from(line_ending: LineEnding) -> Self {
        Format { line_ending, encoding: Encoding::Utf8 }
    }
}

impl Format {
    /// `text`, which has `\n`, as it goes to disk. When the encoding lacks some of its characters the
    /// error names those that have them, first those whose file could be opened again.
    pub fn encode(self, text: &str) -> AppResult<Vec<u8>> {
        let text = match self.line_ending {
            LineEnding::Lf => std::borrow::Cow::Borrowed(text),
            LineEnding::Crlf => text.replace('\n', "\r\n").into(),
        };
        self.encoding.encode(&text).ok_or_else(|| {
            let holding: Vec<_> = [Encoding::Utf8, Encoding::Gb18030].into_iter().filter_map(|e| Some((e, e.encode(&text)?.len() as u64))).collect();
            let fits = holding.iter().any(|(_, size)| *size <= MAX_TEXT);
            AppError::unencodable(holding.into_iter().filter(|(_, size)| !fits || *size <= MAX_TEXT).map(|(e, _)| e).collect())
        })
    }
}

/// What a document last read or wrote. While the bytes are the same they are not interpreted again:
/// a second guess at the encoding could differ.
#[derive(Debug, Deserialize)]
pub struct Known {
    pub hash: String,
    pub encoding: Encoding,
}

pub fn hash(bytes: &[u8]) -> String {
    format!("{:016x}", xxhash_rust::xxh3::xxh3_64(bytes))
}

fn baseline_of(file: &File, bytes: &[u8]) -> io::Result<Baseline> {
    let meta = file.metadata()?;
    let mtime = meta.modified()?.duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    Ok(Baseline { file_id: pathkey::file_id(file)?, size: meta.len(), mtime_ns: mtime.to_string(), hash: hash(bytes) })
}

/// Reads at most `MAX_TEXT` bytes; `None` when the file is larger.
fn read_limited(file: &mut File) -> io::Result<Option<Vec<u8>>> {
    let mut bytes = Vec::new();
    file.take(MAX_TEXT + 1).read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= MAX_TEXT).then_some(bytes))
}

pub fn is_log(path: &Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case("log"))
}

/// The last `LOG_TAIL` bytes of a longer log, starting at a line, and where they are; `None` when
/// it is not one.
fn read_log_tail(file: &mut File, path: &Path) -> io::Result<Option<(Vec<u8>, Tail)>> {
    let len = file.metadata()?.len();
    if !is_log(path) || len <= LOG_TAIL {
        return Ok(None);
    }
    file.seek(SeekFrom::Start(len - LOG_TAIL))?;
    let mut bytes = Vec::new();
    file.take(LOG_TAIL).read_to_end(&mut bytes)?;
    let end = len - LOG_TAIL + bytes.len() as u64;
    if let Some(newline) = bytes.iter().position(|&b| b == b'\n') {
        bytes.drain(..=newline);
    }
    let start = end - bytes.len() as u64;
    Ok(Some((bytes, Tail { start, end })))
}

/// A viewed file can be a long film, so its content is not read: size and time stand for it.
fn viewed_baseline(file: &File) -> io::Result<Baseline> {
    let baseline = baseline_of(file, &[])?;
    Ok(Baseline { hash: format!("{}-{}", baseline.size, baseline.mtime_ns), ..baseline })
}

pub fn read_document(path: &Path, known: Option<&Known>) -> AppResult<ReadResult> {
    let at = |e| AppError::io_at(e, path.display());
    pathkey::require_file(path)?;
    let mut file = File::open(path).map_err(at)?;
    if is_viewed(path) {
        let baseline = viewed_baseline(&file).map_err(at)?;
        return Ok(ReadResult { text: String::new(), line_ending: LineEnding::Lf, encoding: Encoding::Utf8, size: baseline.size, baseline, tail: None });
    }
    let (bytes, tail) = match read_log_tail(&mut file, path).map_err(at)? {
        Some((bytes, tail)) => (bytes, Some(tail)),
        None => {
            let bytes = read_limited(&mut file).map_err(at)?.ok_or_else(|| AppError::new("too-large", path.display().to_string()))?;
            (bytes, None)
        }
    };
    let baseline = baseline_of(&file, &bytes).map_err(at)?;
    let same = known.filter(|known| known.hash == baseline.hash).and_then(|known| Some((known.encoding.decode(&bytes)?, known.encoding)));
    let (text, encoding) = match same.or_else(|| encoding::decode(&bytes)) {
        Some(decoded) => decoded,
        // A log's tail may hold anything.
        None if tail.is_some() => (String::from_utf8_lossy(&bytes).into_owned(), Encoding::Utf8),
        None => return Err(AppError::new("not-text", path.display().to_string())),
    };
    let first_newline = text.find('\n');
    let line_ending = match first_newline {
        Some(i) if i > 0 && text.as_bytes()[i - 1] == b'\r' => LineEnding::Crlf,
        _ => LineEnding::Lf,
    };
    Ok(ReadResult {
        text: text.replace("\r\n", "\n"),
        line_ending,
        encoding,
        size: baseline.size,
        baseline,
        tail,
    })
}

/// The whole text of a file that is not open, to copy it: of a long log too, not only its end.
pub fn read_text(path: &Path) -> AppResult<String> {
    let at = |e| AppError::io_at(e, path.display());
    pathkey::require_file(path)?;
    let bytes = read_limited(&mut File::open(path).map_err(at)?).map_err(at)?.ok_or_else(|| AppError::new("too-large", path.display().to_string()))?;
    let (text, _) = encoding::decode(&bytes).ok_or_else(|| AppError::new("not-text", path.display().to_string()))?;
    Ok(text.replace("\r\n", "\n"))
}

/// The file as it is now, or `None` when it does not exist.
pub fn stat(path: &Path) -> AppResult<Option<Baseline>> {
    let at = |e| AppError::io_at(e, path.display());
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(at(err)),
    };
    if is_viewed(path) {
        return Ok(Some(viewed_baseline(&file).map_err(at)?));
    }
    // The same bytes `read_document` hashes, or an unchanged long log would look changed.
    let bytes = match read_log_tail(&mut file, path).map_err(at)? {
        Some((bytes, _)) => bytes,
        None => {
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes).map_err(at)?;
            bytes
        }
    };
    Ok(Some(baseline_of(&file, &bytes).map_err(at)?))
}

/// Writes `text` in `format` after checking the disk against `expected`. The caller holds the path
/// key's lock.
pub fn write_document(path: &Path, text: &str, format: impl Into<Format>, expected: &Expected) -> AppResult<Baseline> {
    let bytes = format.into().encode(text)?;
    // A symbolic link stays a link: the file it points to is the one replaced, even when that
    // file is gone ("keep mine" after it was deleted).
    let path = &match fs::canonicalize(path) {
        Ok(real) => real,
        Err(err) if err.kind() == io::ErrorKind::NotFound => match fs::read_link(path) {
            Ok(target) => path.parent().map_or(target.clone(), |dir| dir.join(&target)),
            Err(_) => path.to_path_buf(),
        },
        Err(err) => return Err(AppError::io_at(err, path.display())),
    };
    let disk = stat(path)?;
    match (expected, &disk) {
        (Expected::Absent, Some(disk)) => return Err(AppError::conflict(Some(disk.clone()))),
        (Expected::Baseline(_), None) => return Err(AppError::conflict(None)),
        // Same content with new metadata (a touch) is no conflict; other content always is.
        (Expected::Baseline(base), Some(disk)) if disk.hash != base.hash => return Err(AppError::conflict(Some(disk.clone()))),
        _ => {}
    }
    // Renaming over a file works wherever its folder is writable, even when this user may not
    // write the file itself (read-only, someone else's). Opening it for writing asks the OS.
    if disk.is_some() {
        OpenOptions::new().write(true).open(path).map_err(|e| AppError::io_at(e, path.display()))?;
    }
    atomic_replace(path, &bytes[..], || Ok(())).map_err(|e| AppError::io_at(e, path.display()))?;
    let file = File::open(path).map_err(|e| AppError::io_at(e, path.display()))?;
    baseline_of(&file, &bytes).map_err(|e| AppError::io_at(e, path.display()))
}

/// Writes `bytes` to a temporary file created with `create_new` beside `target`, copies the
/// target's permissions (Unix), and renames it over the target. Only that temporary file is
/// ever removed. `before_replace` runs between writing and renaming (a seam for tests).
pub fn atomic_replace(target: &Path, mut bytes: impl Read, before_replace: impl FnOnce() -> io::Result<()>) -> io::Result<()> {
    let dir = target.parent().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no parent folder"))?;
    // Without the target's name, which may already be as long as the file system allows.
    let temporary = dir.join(format!(".{}.docdazi-tmp", uuid::Uuid::new_v4().simple()));
    let mut file = OpenOptions::new().write(true).create_new(true).open(&temporary)?;
    let result = (|| {
        io::copy(&mut bytes, &mut file)?;
        #[cfg(unix)]
        match fs::metadata(target) {
            Ok(meta) => file.set_permissions(meta.permissions())?,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {}
            Err(err) => return Err(err),
        }
        file.sync_all()?;
        drop(file);
        before_replace()?;
        fs::rename(&temporary, target)
    })();
    if result.is_err() {
        // The write already failed; that error is the one to report.
        let _ = fs::remove_file(&temporary);
    }
    result
}

/// One lock per key, so reads and writes of one path run one at a time.
#[derive(Default)]
pub struct KeyLocks(Mutex<HashMap<String, Arc<Mutex<()>>>>);

impl KeyLocks {
    pub fn get(&self, key: &str) -> Arc<Mutex<()>> {
        self.0.lock().expect("key lock table").entry(key.to_string()).or_default().clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    // W1: the old fixed temporary name and unrelated files are left alone; no temporary remains.
    #[test]
    fn w1_existing_temporaries_and_other_files_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("x.md");
        fs::write(&target, "old").unwrap();
        fs::write(dir.path().join(".x.md.docdazi-tmp"), "someone else's").unwrap();
        fs::write(dir.path().join("notes.txt"), "keep").unwrap();
        write_document(&target, "new", LineEnding::Lf, &Expected::Any).unwrap();
        assert_eq!(fs::read_to_string(dir.path().join(".x.md.docdazi-tmp")).unwrap(), "someone else's");
        assert_eq!(fs::read_to_string(dir.path().join("notes.txt")).unwrap(), "keep");
        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        assert_eq!(names(dir.path()), [".x.md.docdazi-tmp", "notes.txt", "x.md"]);
    }

    // 1.6: a long log shows its last 2 MB from the start of a line, whatever its size, and the
    // baseline of an unchanged one stays the same.
    #[test]
    fn a_long_log_is_read_from_its_end() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("server.LOG");
        let mut bytes = Vec::new();
        while bytes.len() < 6_000_000 {
            bytes.extend_from_slice(format!("line {} 汉字\n", bytes.len()).as_bytes());
        }
        bytes.extend_from_slice(b"\xff last\n");
        fs::write(&log, &bytes).unwrap();
        let read = read_document(&log, None).unwrap();
        assert!(read.tail.is_some() && read.text.starts_with("line ") && read.text.ends_with(" last\n"));
        assert!(read.text.len() as u64 <= LOG_TAIL + 8);
        assert_eq!(read.baseline.size, bytes.len() as u64);
        assert_eq!(stat(&log).unwrap().unwrap(), read.baseline);

        let short = dir.path().join("short.log");
        fs::write(&short, "a\nb\n").unwrap();
        let read = read_document(&short, None).unwrap();
        assert_eq!(read.tail, None);
        assert_eq!(read.text, "a\nb\n");
    }

    // Copied from its menu a long log is whole, unlike in its tab; the limit and the encodings are the same.
    #[test]
    fn read_text_gives_the_whole_file() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("long.log");
        let lines = "0123456789\n".repeat(200_000);
        fs::write(&log, lines.replace('\n', "\r\n")).unwrap();
        assert!(read_document(&log, None).unwrap().tail.is_some());
        assert!(read_text(&log).unwrap() == lines);

        let gbk = dir.path().join("gbk.txt");
        let text = "这是一个用国标编码保存的中文文件，内容足够长。\n";
        fs::write(&gbk, Encoding::Gbk.encode(text).unwrap()).unwrap();
        assert_eq!(read_text(&gbk).unwrap(), text);

        fs::write(&log, vec![b'a'; MAX_TEXT as usize + 1]).unwrap();
        assert_eq!(read_text(&log).unwrap_err().code, "too-large");
        fs::write(&log, b"a\0b").unwrap();
        assert_eq!(read_text(&log).unwrap_err().code, "not-text");
    }

    // W2: CRLF reads as `\n` and writes back byte for byte.
    #[test]
    fn w2_crlf_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("crlf.md");
        let original = b"# Title\r\n\r\nline one\r\nline two\r\n".to_vec();
        fs::write(&target, &original).unwrap();
        let read = read_document(&target, None).unwrap();
        assert_eq!(read.line_ending, LineEnding::Crlf);
        assert_eq!(read.text, "# Title\n\nline one\nline two\n");
        write_document(&target, &read.text, read.line_ending, &Expected::Baseline(read.baseline)).unwrap();
        assert_eq!(fs::read(&target).unwrap(), original);
    }

    // W3: permissions survive the replace.
    #[cfg(unix)]
    #[test]
    fn w3_unix_mode_preserved() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("run.sh");
        fs::write(&target, "echo hi\n").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o755)).unwrap();
        let read = read_document(&target, None).unwrap();
        write_document(&target, "echo bye\n", read.line_ending, &Expected::Baseline(read.baseline)).unwrap();
        assert_eq!(fs::metadata(&target).unwrap().permissions().mode() & 0o777, 0o755);
    }

    // W4: an outside change after reading is a conflict and the disk keeps the outside version.
    #[test]
    fn w4_outside_change_is_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("a.md");
        fs::write(&target, "mine").unwrap();
        let read = read_document(&target, None).unwrap();
        fs::write(&target, "theirs, longer").unwrap();
        let err = write_document(&target, "edited", LineEnding::Lf, &Expected::Baseline(read.baseline)).unwrap_err();
        assert_eq!(err.code, "conflict");
        let disk = err.disk.unwrap().unwrap();
        assert_eq!(disk.hash, hash(b"theirs, longer"));
        assert_eq!(fs::read_to_string(&target).unwrap(), "theirs, longer");
    }

    // W4 boundary: a touch that keeps the content is not a conflict (hash decides).
    #[test]
    fn w4_same_content_new_mtime_is_not_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("a.md");
        fs::write(&target, "same").unwrap();
        let read = read_document(&target, None).unwrap();
        atomic_replace(&target, &b"same"[..], || Ok(())).unwrap();
        write_document(&target, "edited", LineEnding::Lf, &Expected::Baseline(read.baseline)).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "edited");
    }

    // A name near the 255-byte limit still leaves room for the temporary file.
    #[test]
    fn long_names_can_be_saved() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join(format!("{}.md", "n".repeat(240)));
        fs::write(&target, "old").unwrap();
        write_document(&target, "new", LineEnding::Lf, &Expected::Any).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
    }

    // Opening a named pipe nobody writes to would wait forever; it is refused before that.
    #[cfg(unix)]
    #[test]
    fn named_pipe_is_not_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let pipe = dir.path().join("pipe.md");
        assert!(std::process::Command::new("mkfifo").arg(&pipe).status().unwrap().success());
        let (done, answer) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let claimed = pathkey::resolve(&pipe.to_string_lossy()).unwrap_err().code;
            done.send((claimed, read_document(&pipe, None).unwrap_err().code)).unwrap();
        });
        let codes = answer.recv_timeout(std::time::Duration::from_secs(3)).expect("does not block");
        assert_eq!(codes, ("not-a-file", "not-a-file"));
    }

    // W4 boundary: same size and mtime but other content is still a conflict.
    #[test]
    fn w4_same_metadata_other_content_is_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("a.md");
        fs::write(&target, "aaaa").unwrap();
        let read = read_document(&target, None).unwrap();
        let mtime = fs::metadata(&target).unwrap().modified().unwrap();
        fs::write(&target, "bbbb").unwrap();
        File::options().write(true).open(&target).unwrap().set_modified(mtime).unwrap();
        let err = write_document(&target, "edited", LineEnding::Lf, &Expected::Baseline(read.baseline)).unwrap_err();
        assert_eq!(err.code, "conflict");
        assert_eq!(fs::read_to_string(&target).unwrap(), "bbbb");
    }

    // T3 at the disk level: a read-only file is not replaced, even where its folder allows it.
    #[test]
    fn read_only_file_is_permission_denied() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("ro.md");
        fs::write(&target, "keep").unwrap();
        let read = read_document(&target, None).unwrap();
        let mut permissions = fs::metadata(&target).unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&target, permissions).unwrap();
        let err = write_document(&target, "new", LineEnding::Lf, &Expected::Baseline(read.baseline)).unwrap_err();
        assert_eq!(err.code, "permission-denied");
        assert_eq!(fs::read_to_string(&target).unwrap(), "keep");
    }

    // T3 for a file this user only reads (0464: the group may write, the owner may not).
    #[cfg(unix)]
    #[test]
    fn file_this_user_may_not_write_is_permission_denied() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("group.md");
        fs::write(&target, "keep").unwrap();
        let read = read_document(&target, None).unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o464)).unwrap();
        let err = write_document(&target, "new", LineEnding::Lf, &Expected::Baseline(read.baseline)).unwrap_err();
        assert_eq!(err.code, "permission-denied");
        assert_eq!(fs::read_to_string(&target).unwrap(), "keep");
    }

    // "Keep mine" through a link whose file was deleted writes the file again; the link stays.
    #[cfg(unix)]
    #[test]
    fn overwrite_through_dangling_symlink_recreates_target() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real.md");
        let link = dir.path().join("link.md");
        fs::write(&real, "old").unwrap();
        std::os::unix::fs::symlink("real.md", &link).unwrap();
        fs::remove_file(&real).unwrap();
        write_document(&link, "mine", LineEnding::Lf, &Expected::Any).unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_to_string(&real).unwrap(), "mine");
    }

    // A save through a symbolic link updates the file it points to and keeps the link.
    #[cfg(unix)]
    #[test]
    fn save_through_symlink_updates_target() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real.md");
        let link = dir.path().join("link.md");
        fs::write(&real, "old").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let read = read_document(&link, None).unwrap();
        write_document(&link, "new", LineEnding::Lf, &Expected::Baseline(read.baseline)).unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_to_string(&real).unwrap(), "new");
    }

    // W5: "absent" when the target exists.
    #[test]
    fn w5_absent_but_exists_is_conflict() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("b.md");
        fs::write(&target, "there").unwrap();
        let err = write_document(&target, "new", LineEnding::Lf, &Expected::Absent).unwrap_err();
        assert_eq!(err.code, "conflict");
        assert_eq!(fs::read_to_string(&target).unwrap(), "there");
        let fresh = dir.path().join("c.md");
        write_document(&fresh, "new", LineEnding::Lf, &Expected::Absent).unwrap();
        assert_eq!(fs::read_to_string(&fresh).unwrap(), "new");
    }

    // W6: a NUL after the first 4 KB, and the size limit.
    #[test]
    fn w6_late_nul_and_too_large() {
        let dir = tempfile::tempdir().unwrap();
        let late = dir.path().join("late.md");
        let mut bytes = "text line\n".repeat(500).into_bytes();
        bytes.push(0);
        fs::write(&late, &bytes).unwrap();
        assert_eq!(read_document(&late, None).unwrap_err().code, "not-text");

        let big = dir.path().join("big.md");
        fs::write(&big, vec![b'a'; MAX_TEXT as usize + 1]).unwrap();
        assert_eq!(read_document(&big, None).unwrap_err().code, "too-large");
        let edge = dir.path().join("edge.md");
        fs::write(&edge, vec![b'a'; MAX_TEXT as usize]).unwrap();
        assert!(read_document(&edge, None).is_ok());
    }

    const GBK: Format = Format { line_ending: LineEnding::Crlf, encoding: Encoding::Gbk };

    #[test]
    fn a_gbk_file_is_saved_in_gbk_and_its_own_save_is_not_guessed_again() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("说明.txt");
        fs::write(&target, Encoding::Gbk.encode("姓名\r\n张三\r\n").unwrap()).unwrap();
        let read = read_document(&target, None).unwrap();
        assert_eq!((read.text.as_str(), read.encoding, read.line_ending), ("姓名\n张三\n", Encoding::Gbk, LineEnding::Crlf));
        // On its own this is valid UTF-8 for another letter (D2 BB), or nothing at all (DE AD BE EF).
        for text in ["一\n", "蕲撅"] {
            let baseline = write_document(&target, text, GBK, &Expected::Any).unwrap();
            let known = Known { hash: baseline.hash, encoding: Encoding::Gbk };
            let again = read_document(&target, Some(&known)).unwrap();
            assert_eq!((again.text.as_str(), again.encoding), (text, Encoding::Gbk));
        }
        // Other bytes are looked at anew.
        fs::write(&target, "你好").unwrap();
        let known = Known { hash: "old".into(), encoding: Encoding::Gbk };
        assert_eq!(read_document(&target, Some(&known)).unwrap().encoding, Encoding::Utf8);
    }

    #[test]
    fn characters_outside_gbk_name_the_encodings_that_have_them_and_write_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("a.txt");
        fs::write(&target, "kept").unwrap();
        let err = write_document(&target, "你好😀", GBK, &Expected::Any).unwrap_err();
        assert_eq!((err.code, err.encodings), ("unencodable", Some(vec![Encoding::Utf8, Encoding::Gb18030])));
        assert_eq!(fs::read_to_string(&target).unwrap(), "kept");
        // In UTF-8 this would be too large to open again.
        let long = "启动成功，等待连接\n".repeat(200_000) + "😀";
        assert_eq!(GBK.encode(&long).unwrap_err().encodings, Some(vec![Encoding::Gb18030]));
    }

    #[test]
    fn a_long_gbk_log_shows_its_end() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("server.log");
        fs::write(&log, Encoding::Gbk.encode(&("启动成功，等待连接\n".repeat(120_000) + "最后一行\n")).unwrap()).unwrap();
        let read = read_document(&log, None).unwrap();
        assert!(read.tail.is_some() && read.text.starts_with("启动") && read.text.ends_with("等待连接\n最后一行\n"));
        assert_eq!(read.encoding, Encoding::Gbk);
    }

    #[test]
    fn viewed_files_are_not_read_whatever_their_size() {
        let dir = tempfile::tempdir().unwrap();
        let film = dir.path().join("film.MP4");
        File::create(&film).unwrap().set_len(3 * MAX_TEXT).unwrap();
        let read = read_document(&film, None).unwrap();
        assert_eq!((read.text.as_str(), read.size), ("", 3 * MAX_TEXT));
        assert_eq!(stat(&film).unwrap().unwrap(), read.baseline);
        File::options().write(true).open(&film).unwrap().set_len(5).unwrap();
        assert_ne!(stat(&film).unwrap().unwrap().hash, read.baseline.hash);
    }

    #[test]
    fn expected_argument_forms() {
        assert_eq!(serde_json::from_str::<Expected>("null").unwrap(), Expected::Any);
        assert_eq!(serde_json::from_str::<Expected>("\"absent\"").unwrap(), Expected::Absent);
        assert!(serde_json::from_str::<Expected>("\"present\"").is_err());
        let base = r#"{"fileId":"1:2","size":3,"mtimeNs":"4","hash":"5"}"#;
        assert!(matches!(serde_json::from_str::<Expected>(base).unwrap(), Expected::Baseline(_)));
    }
}
