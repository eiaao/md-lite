//! What the working folder's files say, and files made from a document: text search, the notes that
//! mention one, new notes, copies, and images kept beside a document
//! (macOS FolderSearch, WikiLinks, DocumentActions, ReaderStore.saveImage).

use crate::disk::{atomic_replace, Format};
use crate::encoding;
use crate::error::{AppError, AppResult};
use crate::pathkey;
use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

const MAX_FILE: u64 = 1_000_000;
const MAX_HITS: usize = 400;
const MAX_MENTIONS: usize = 60;
/// A longer line is shown only around what was found.
const EXCERPT: usize = 300;

#[derive(Debug, Serialize, PartialEq)]
pub struct Hit {
    pub path: String,
    /// Counted from 0.
    pub line: usize,
    pub text: String,
}

/// The text of a file worth searching; `None` for a large one, for data, and for one that is gone.
fn text_of(path: &Path) -> Option<String> {
    let read = || -> io::Result<Option<String>> {
        if fs::metadata(path)?.len() > MAX_FILE {
            return Ok(None);
        }
        let bytes = fs::read(path)?;
        Ok(encoding::decode(&bytes).map(|(text, _)| text))
    };
    read().unwrap_or_else(|err| {
        // It may have moved since the folder was listed; the others are still searched.
        eprintln!("MD Lite CN: {}: {err}", path.display());
        None
    })
}

/// For comparing text without case or accents (`fold` in folder.svelte.js).
fn fold(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    text.nfd().filter(|c| !is_combining_mark(*c)).flat_map(char::to_lowercase).collect()
}

fn excerpt(line: &str, needle: &str) -> String {
    let line = line.trim();
    let chars: Vec<char> = line.chars().collect();
    if chars.len() <= EXCERPT {
        return line.to_string();
    }
    // Overlapping pieces, so that what was found is whole in one of them.
    let step = EXCERPT.saturating_sub(needle.chars().count()).max(1);
    (0..chars.len())
        .step_by(step)
        .map(|at| (at, chars[at..(at + EXCERPT).min(chars.len())].iter().collect::<String>()))
        .find(|(_, piece)| fold(piece).contains(needle))
        .map(|(at, piece)| format!("{}{piece}…", if at > 0 { "…" } else { "" }))
        .unwrap_or_else(|| chars[..EXCERPT].iter().collect())
}

/// Every line that contains `query`, file by file, up to a limit.
pub fn search(files: &[String], query: &str) -> Vec<Hit> {
    let needle = fold(query.trim());
    let mut hits = Vec::new();
    for path in files {
        let Some(text) = text_of(Path::new(path)) else { continue };
        for (line, content) in text.lines().enumerate() {
            if !fold(content).contains(&needle) {
                continue;
            }
            hits.push(Hit { path: path.clone(), line, text: excerpt(content, &needle) });
            if hits.len() == MAX_HITS {
                return hits;
            }
        }
    }
    hits
}

/// The targets of the `[[links]]` in a line, by the rules of wiki.js.
fn wiki_targets(line: &str) -> Vec<&str> {
    let mut targets = Vec::new();
    let mut rest = line;
    while let Some(open) = rest.find("[[") {
        rest = &rest[open + 2..];
        let Some(close) = rest.find("]]") else { break };
        let inner = &rest[..close];
        if inner.is_empty() || inner.contains('[') {
            continue;
        }
        targets.push(inner.split('|').next().unwrap_or_default().trim());
        rest = &rest[close + 2..];
    }
    targets
}

fn stem(path: &Path) -> String {
    path.file_stem().unwrap_or_default().to_string_lossy().into_owned()
}

fn is_markdown(path: &Path) -> bool {
    path.extension().is_some_and(|e| ["md", "markdown", "mdown", "mkd"].contains(&e.to_string_lossy().to_lowercase().as_str()))
}

/// Lines in other Markdown files that link to `path`, by `[[name]]` or by a link to its file name.
/// `beside` adds the notes in its own folder, for a document outside the working folder.
pub fn mentions(path: &str, files: &[String], beside: bool) -> AppResult<Vec<Hit>> {
    let target = pathkey::normalize(path)?;
    let mut others: Vec<PathBuf> = files.iter().map(PathBuf::from).collect();
    if let (true, Some(folder)) = (beside, target.parent()) {
        for entry in fs::read_dir(folder).map_err(|e| AppError::io_at(e, folder.display()))? {
            others.push(entry.map_err(|e| AppError::io_at(e, folder.display()))?.path());
        }
    }
    let name = stem(&target).to_lowercase();
    let file_name = target.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
    let links: Vec<String> = ["(", "/"].iter().flat_map(|a| [")", "#"].map(|b| format!("{a}{file_name}{b}"))).collect();
    let mut hits = Vec::new();
    for other in others.iter().filter(|p| **p != target && is_markdown(p)) {
        let Some(text) = text_of(other) else { continue };
        for (line, content) in text.lines().enumerate() {
            let wiki = wiki_targets(content).iter().any(|t| {
                let last = t.split('#').next().unwrap_or_default().rsplit(['/', '\\']).next().unwrap_or_default().to_lowercase();
                last == name || last == file_name
            });
            let decoded = percent_encoding::percent_decode_str(content).decode_utf8_lossy().to_lowercase();
            if !wiki && !links.iter().any(|link| decoded.contains(link)) {
                continue;
            }
            hits.push(Hit { path: other.to_string_lossy().into_owned(), line, text: excerpt(content, &name) });
            if hits.len() == MAX_MENTIONS {
                return Ok(hits);
            }
        }
    }
    Ok(hits)
}

fn write_new(path: &Path, bytes: &mut dyn Read) -> io::Result<()> {
    io::copy(bytes, &mut OpenOptions::new().write(true).create_new(true).open(path)?).map(|_| ())
}

/// Writes to the first free name of `name(1)`, `name(2)`, … in `folder`.
fn write_free(folder: &Path, name: impl Fn(u32) -> String, bytes: &mut dyn Read) -> AppResult<PathBuf> {
    for number in 1.. {
        let path = folder.join(name(number));
        match write_new(&path, bytes) {
            Ok(()) => return Ok(path),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
            Err(err) => return Err(AppError::io_at(err, path.display())),
        }
    }
    unreachable!("a free number is found first")
}

pub fn create_note(path: &str, text: &str) -> AppResult<()> {
    let path = pathkey::normalize(path)?;
    let at = |e| AppError::io_at(e, path.display());
    fs::create_dir_all(folder_of(&path)?).map_err(at)?;
    write_new(&path, &mut text.as_bytes()).map_err(at)
}

fn folder_of(path: &Path) -> AppResult<&Path> {
    path.parent().ok_or_else(|| AppError::invalid(format!("not a file path: {}", path.display())))
}

/// "name copy.md", "name copy 2.md", … beside the file; with `text` when the document has edits.
pub fn duplicate(path: &str, word: &str, text: Option<&str>, format: impl Into<Format>) -> AppResult<String> {
    let path = pathkey::normalize(path)?;
    let mut bytes: Box<dyn Read> = match text {
        Some(text) => Box::new(io::Cursor::new(format.into().encode(text)?)),
        None => Box::new(File::open(&path).map_err(|e| AppError::io_at(e, path.display()))?),
    };
    let (stem, extension) = (stem(&path), path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default());
    let name = |n| if n == 1 { format!("{stem} {word}{extension}") } else { format!("{stem} {word} {n}{extension}") };
    Ok(write_free(folder_of(&path)?, name, &mut bytes)?.to_string_lossy().into_owned())
}

/// Saves a copy where the user chose. A file already there is replaced only by a finished copy, so
/// one copied onto itself, however its name is spelled, stays what it was.
pub fn copy(from: &str, to: &str) -> AppResult<()> {
    let (from, to) = (pathkey::normalize(from)?, pathkey::normalize(to)?);
    let file = File::open(&from).map_err(|e| AppError::io_at(e, from.display()))?;
    atomic_replace(&to, file, || Ok(())).map_err(|e| AppError::io_at(e, to.display()))
}

/// A name for `assets/` that works in links as it is.
fn slug(name: &str) -> String {
    let mut slug = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
            slug.push(c);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_matches('-');
    if slug.is_empty() { "image".into() } else { slug.into() }
}

fn into_assets(document: &Path, name: &str, extension: &str, mut bytes: &[u8]) -> AppResult<String> {
    let folder = folder_of(document)?.join("assets");
    fs::create_dir_all(&folder).map_err(|e| AppError::io_at(e, folder.display()))?;
    let (slug, extension) = (slug(name), extension.to_lowercase());
    let path = write_free(&folder, |n| if n == 1 { format!("{slug}.{extension}") } else { format!("{slug}-{n}.{extension}") }, &mut bytes)?;
    Ok(format!("assets/{}", path.file_name().unwrap_or_default().to_string_lossy()))
}

/// Keeps a pasted image in `assets/` beside the document. Returns its path from there.
pub fn save_image(doc_path: &str, extension: &str, bytes: &[u8], now: chrono::NaiveDateTime) -> AppResult<String> {
    let document = pathkey::normalize(doc_path)?;
    into_assets(&document, &format!("{}-{}", stem(&document), now.format("%Y-%m-%d-%H%M%S")), extension, bytes)
}

/// A dropped image: used where it is when it lives beside the document, copied into `assets/` otherwise.
pub fn add_image(doc_path: &str, image: &str) -> AppResult<String> {
    let (document, image) = (pathkey::normalize(doc_path)?, pathkey::normalize(image)?);
    if let Ok(inside) = image.strip_prefix(folder_of(&document)?) {
        return Ok(inside.to_string_lossy().replace('\\', "/"));
    }
    let bytes = fs::read(&image).map_err(|e| AppError::io_at(e, image.display()))?;
    into_assets(&document, &stem(&image), &image.extension().unwrap_or_default().to_string_lossy(), &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::disk::LineEnding;
    use crate::encoding::Encoding;

    fn folder(files: &[(&str, &str)]) -> (tempfile::TempDir, Vec<String>) {
        let dir = tempfile::tempdir().unwrap();
        let paths = files.iter().map(|(name, text)| {
            let path = dir.path().join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, text).unwrap();
            path.to_string_lossy().into_owned()
        }).collect();
        (dir, paths)
    }

    #[test]
    fn search_ignores_case_and_accents_and_skips_large_files_and_data() {
        let (_dir, files) = folder(&[("a.md", "uno\r\n  El RÉSUMÉ aquí\r\n"), ("b.txt", "设计 résume"), ("big.md", &"resume\n".repeat(200_000)), ("data.bin", "resume\0")]);
        let mut wanted = files.clone();
        wanted.push(files[0].replace("a.md", "gone.md"));
        let hits = search(&wanted, " resume ");
        assert_eq!(hits, [Hit { path: files[0].clone(), line: 1, text: "El RÉSUMÉ aquí".into() }, Hit { path: files[1].clone(), line: 0, text: "设计 résume".into() }]);
        assert_eq!(search(&files, "设计").len(), 1);
    }

    #[test]
    fn search_stops_at_the_limit_and_shows_long_lines_around_the_match() {
        let (_dir, files) = folder(&[("many.md", &"hit\n".repeat(500)), ("long.md", &format!("{}needle{}", "x".repeat(5000), "y".repeat(5000)))]);
        assert_eq!(search(&files, "hit").len(), MAX_HITS);
        let hits = search(&files, "needle");
        assert!(hits[0].text.contains("needle") && hits[0].text.chars().count() <= EXCERPT + 2, "{}", hits[0].text);
    }

    #[test]
    fn mentions_by_wiki_link_and_by_file_link() {
        let (dir, files) = folder(&[
            ("sub/My Ideas.md", "[[My Ideas]]"),
            ("a.md", "intro\nsee [[my ideas#Part|x]] here\n[[ and [[sub/My Ideas.md]]"),
            ("b.md", "a [link](sub/My%20Ideas.md#top)\nmy ideas without link\n[[Other]]"),
            ("c.txt", "[[My Ideas]]"),
        ]);
        let lines = |hits: Vec<Hit>| hits.into_iter().map(|h| (h.line, h.text)).collect::<Vec<_>>();
        let found = lines(mentions(&files[0], &files, false).unwrap());
        assert_eq!(found, [(1, "see [[my ideas#Part|x]] here".into()), (2, "[[ and [[sub/My Ideas.md]]".into()), (0, "a [link](sub/My%20Ideas.md#top)".into())]);
        // Outside the working folder, the notes beside it are looked at.
        let a = dir.path().join("a.md").to_string_lossy().into_owned();
        fs::write(dir.path().join("b.md"), "[[a]]").unwrap();
        assert_eq!(lines(mentions(&a, &[], true).unwrap()), [(0, "[[a]]".into())]);
    }

    #[test]
    fn copies_take_a_free_name_and_the_text_on_screen() {
        let (dir, files) = folder(&[("a.md", "disk"), ("Makefile", "all:")]);
        let first = duplicate(&files[0], "copy", None, LineEnding::Lf).unwrap();
        assert!(first.ends_with("a copy.md"));
        let second = duplicate(&files[0], "copy", Some("one\ntwo"), LineEnding::Crlf).unwrap();
        assert!(second.ends_with("a copy 2.md"));
        assert_eq!(fs::read_to_string(second).unwrap(), "one\r\ntwo");
        assert!(duplicate(&files[1], "copy", None, LineEnding::Lf).unwrap().ends_with("Makefile copy"));
        let to = dir.path().join("Makefile copy").to_string_lossy().into_owned();
        copy(&files[0], &to).unwrap();
        assert_eq!(fs::read_to_string(to).unwrap(), "disk");
        // Onto itself nothing is lost.
        copy(&files[0], &files[0]).unwrap();
        assert_eq!(fs::read_to_string(&files[0]).unwrap(), "disk");
        let gone = dir.path().join("gone.md").to_string_lossy().into_owned();
        assert_eq!(copy(&gone, &files[0]).unwrap_err().code, "not-found");
        assert_eq!(fs::read_to_string(&files[0]).unwrap(), "disk");
    }

    #[test]
    fn search_reads_gbk() {
        let (dir, _) = folder(&[]);
        let path = dir.path().join("a.txt");
        fs::write(&path, Encoding::Gbk.encode("姓名\n李四,上海\n").unwrap()).unwrap();
        assert_eq!(search(&[path.to_string_lossy().into_owned()], "李四")[0].line, 1);
    }

    #[test]
    fn notes_are_created_but_never_over_a_file() {
        let (dir, files) = folder(&[("a.md", "A")]);
        let path = dir.path().join("new/deep/n.md").to_string_lossy().into_owned();
        create_note(&path, "# n\n\n").unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "# n\n\n");
        assert_eq!(create_note(&files[0], "x").unwrap_err().code, "already-exists");
    }

    #[test]
    fn images_stay_beside_the_document_or_go_to_assets() {
        let (dir, files) = folder(&[("docs/My Note.md", ""), ("docs/img/in.png", "in"), ("out/Foto Ñ 1.PNG", "out")]);
        let now = chrono::NaiveDate::from_ymd_opt(2026, 12, 22).unwrap().and_hms_opt(9, 5, 7).unwrap();
        assert_eq!(save_image(&files[0], "png", b"1", now).unwrap(), "assets/my-note-2026-12-22-090507.png");
        assert_eq!(save_image(&files[0], "png", b"2", now).unwrap(), "assets/my-note-2026-12-22-090507-2.png");
        assert_eq!(add_image(&files[0], &files[1]).unwrap(), "img/in.png");
        assert_eq!(add_image(&files[0], &files[2]).unwrap(), "assets/foto-1.png");
        assert_eq!(fs::read(dir.path().join("docs/assets/foto-1.png")).unwrap(), b"out");
        assert_eq!(slug("截图"), "image");
    }
}
