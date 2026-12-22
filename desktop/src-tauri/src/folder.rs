//! The working folder's file tree (macOS WorkspaceScanner). What a file name says about its kind
//! comes from the front end (`fileTypes.js`); here only files it does not know are looked into.

use crate::disk::is_text;
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fs::{self, DirEntry, File, FileType};
use std::io::{self, Read};
use std::path::Path;

/// Never text, whatever their first bytes look like.
const BINARY: [&str; 48] = [
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "avif", "ico", "psd", "pdf", "mp3", "wav", "flac", "m4a", "aac", "ogg", "wma", "mp4",
    "m4v", "mov", "avi", "mkv", "webm", "wmv", "zip", "gz", "tgz", "bz2", "xz", "zst", "7z", "rar", "tar", "jar", "cab", "ttf", "otf", "ttc", "woff",
    "woff2", "dmg", "iso", "img", "vhd", "vhdx",
];

const SAMPLE: usize = 4096;

/// Documents, images and media that the system opens in a viewer. Anything else (programs,
/// scripts, shortcuts, unknown files) is only shown in its folder.
const SYSTEM_OPEN: [&str; 33] = [
    "pdf", "txt", "md", "markdown", "csv", "tsv", "rtf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "epub",
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "avif", "mp3", "wav", "flac", "m4a", "mp4", "mov",
];

pub fn opens_in_system(path: &Path) -> bool {
    let extension = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    SYSTEM_OPEN.contains(&extension.as_str())
}

/// The files the reader knows by name, lower case: extensions, whole names, and beginnings of names;
/// and the generated folders, left out while only supported files are shown.
#[derive(Debug, Deserialize)]
pub struct Names {
    pub extensions: Vec<String>,
    pub names: Vec<String>,
    pub prefixes: Vec<String>,
    pub generated: Vec<String>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Filter {
    pub all_files: bool,
    pub show_hidden: bool,
}

/// What a click on a file does: read it here, open it with its application, or show it in its folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OpenAction {
    Reader,
    System,
    Reveal,
}

#[derive(Debug, Serialize)]
pub struct Node {
    pub name: String,
    pub path: String,
    /// Present on folders only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<Node>>,
    /// Present on files only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open: Option<OpenAction>,
}

fn extension(name: &str) -> &str {
    name.rsplit_once('.').filter(|(stem, _)| !stem.is_empty()).map_or("", |(_, extension)| extension)
}

impl Names {
    fn know(&self, name: &str) -> bool {
        let name = name.to_lowercase();
        self.extensions.iter().any(|e| e == extension(&name)) || self.names.contains(&name) || self.prefixes.iter().any(|p| name.starts_with(p))
    }
}

/// Whether the first page of a file of an unknown type reads as text.
fn has_text(path: &Path) -> io::Result<bool> {
    let mut bytes = Vec::with_capacity(SAMPLE);
    File::open(path)?.take(SAMPLE as u64).read_to_end(&mut bytes)?;
    // The sample may end inside a character.
    if bytes.len() == SAMPLE {
        if let Err(err) = std::str::from_utf8(&bytes) {
            if err.error_len().is_none() {
                bytes.truncate(err.valid_up_to());
            }
        }
    }
    Ok(is_text(&bytes))
}

fn open_action(path: &Path, name: &str, kind: FileType, names: &Names) -> io::Result<OpenAction> {
    if !kind.is_file() {
        return Ok(OpenAction::Reveal);
    }
    let binary = BINARY.contains(&extension(name).to_lowercase().as_str());
    if names.know(name) || (!binary && has_text(path)?) {
        return Ok(OpenAction::Reader);
    }
    Ok(if opens_in_system(path) { OpenAction::System } else { OpenAction::Reveal })
}

#[cfg(windows)]
fn has_hidden_attribute(entry: &DirEntry) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_HIDDEN;
    // Already read with the folder's listing.
    entry.metadata().is_ok_and(|meta| meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0)
}

#[cfg(not(windows))]
fn has_hidden_attribute(_: &DirEntry) -> bool {
    false
}

/// Explorer's order: numbers inside names count as numbers.
#[cfg(windows)]
fn natural(a: &str, b: &str) -> Ordering {
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    // Both end in NUL and live through the call.
    unsafe { windows_sys::Win32::UI::Shell::StrCmpLogicalW(wide(a).as_ptr(), wide(b).as_ptr()) }.cmp(&0)
}

#[cfg(not(windows))]
fn natural(a: &str, b: &str) -> Ordering {
    a.to_lowercase().cmp(&b.to_lowercase())
}

/// The folder's items, folders first. Links are listed, never followed, so nothing is visited twice.
/// An unreadable subfolder does not hide its siblings.
fn list(folder: &Path, filter: Filter, names: &Names) -> io::Result<Vec<Node>> {
    let (mut folders, mut files) = (Vec::new(), Vec::new());
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !filter.show_hidden && (name.starts_with('.') || has_hidden_attribute(&entry)) {
            continue;
        }
        let path = entry.path();
        let kind = entry.file_type()?;
        let text_path = path.to_string_lossy().into_owned();
        if kind.is_dir() {
            if !filter.all_files && names.generated.contains(&name) {
                continue;
            }
            let children = list(&path, filter, names).unwrap_or_else(|err| {
                eprintln!("MD Lite CN: {text_path}: {err}");
                Vec::new()
            });
            if filter.all_files || !children.is_empty() {
                folders.push(Node { name, path: text_path, children: Some(children), open: None });
            }
            continue;
        }
        // A file that cannot be looked into (locked, no access) can still be shown in its folder.
        let open = open_action(&path, &name, kind, names).unwrap_or(OpenAction::Reveal);
        if filter.all_files || open == OpenAction::Reader {
            files.push(Node { name, path: text_path, children: None, open: Some(open) });
        }
    }
    folders.sort_by(|a, b| natural(&a.name, &b.name));
    files.sort_by(|a, b| natural(&a.name, &b.name));
    folders.append(&mut files);
    Ok(folders)
}

pub fn scan(folder: &Path, filter: Filter, names: &Names) -> AppResult<Vec<Node>> {
    if !folder.is_dir() {
        return Err(AppError::new("not-a-folder", folder.display().to_string()));
    }
    list(folder, filter, names).map_err(|e| AppError::io_at(e, folder.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn names() -> Names {
        let strings = |items: &[&str]| items.iter().map(|s| s.to_string()).collect();
        Names {
            extensions: strings(&["md", "json", "txt"]),
            names: strings(&[".gitignore"]),
            prefixes: strings(&[".env"]),
            generated: strings(&["node_modules", "build"]),
        }
    }

    fn project() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for folder in ["assets", ".claude-plugin", "build", "empty"] {
            fs::create_dir(dir.path().join(folder)).unwrap();
        }
        for name in ["readme.md", "assets/image.png", "notes", ".gitignore", ".claude-plugin/plugin.json", ".claude-plugin/manual.pdf", "build/notes.md"] {
            fs::write(dir.path().join(name), "fixture").unwrap();
        }
        fs::write(dir.path().join("sl"), "#!/usr/bin/env bash\necho \"你好\"\n").unwrap();
        fs::write(dir.path().join("native"), [0xcf, 0xfa, 0xed, 0xfe, 0, 1]).unwrap();
        dir
    }

    fn tree(dir: &Path, all_files: bool, show_hidden: bool) -> Vec<Node> {
        scan(dir, Filter { all_files, show_hidden }, &names()).unwrap()
    }

    fn find<'a>(nodes: &'a [Node], name: &str) -> Option<&'a Node> {
        nodes.iter().find_map(|n| if n.name == name { Some(n) } else { find(n.children.as_deref().unwrap_or_default(), name) })
    }

    fn count(nodes: &[Node], name: &str) -> usize {
        nodes.iter().map(|n| usize::from(n.name == name) + count(n.children.as_deref().unwrap_or_default(), name)).sum()
    }

    #[test]
    fn file_types_and_hidden_items_are_independent() {
        let dir = project();
        let names = |all, hidden| {
            tree(dir.path(), all, hidden)
                .into_iter()
                .flat_map(|n| [n.name].into_iter().chain(n.children.unwrap_or_default().into_iter().map(|c| c.name)))
                .collect::<BTreeSet<String>>()
        };
        let set = |parts: &[&[&str]]| parts.concat().iter().map(|s| s.to_string()).collect::<BTreeSet<String>>();
        let normal: &[&str] = &["readme.md", "notes", "sl"];
        let hidden: &[&str] = &[".gitignore", ".claude-plugin", "plugin.json"];
        let extra: &[&str] = &["assets", "image.png", "build", "notes.md", "native", "empty"];
        assert_eq!(names(false, false), set(&[normal]));
        assert_eq!(names(false, true), set(&[normal, hidden]));
        assert_eq!(names(true, false), set(&[normal, extra]));
        assert_eq!(names(true, true), set(&[normal, extra, hidden, &["manual.pdf"]]));
    }

    #[test]
    fn each_file_opens_the_way_it_can_and_programs_are_only_shown() {
        let dir = project();
        fs::write(dir.path().join("run.bat"), "echo hi\r\n").unwrap();
        fs::write(dir.path().join("setup.exe"), b"MZ\0\0").unwrap();
        let tree = tree(dir.path(), true, true);
        let action = |name| find(&tree, name).unwrap().open.unwrap();
        for name in ["sl", ".gitignore", "readme.md", "run.bat"] {
            assert_eq!(action(name), OpenAction::Reader, "{name}");
        }
        for name in ["manual.pdf", "image.png"] {
            assert_eq!(action(name), OpenAction::System, "{name}");
        }
        for name in ["native", "setup.exe"] {
            assert_eq!(action(name), OpenAction::Reveal, "{name}");
        }
    }

    #[test]
    fn nothing_is_cut_off_in_large_or_deep_folders() {
        let dir = project();
        for i in 0..4001 {
            fs::write(dir.path().join(format!("build/{i}.md")), "").unwrap();
        }
        let deep = (1..=18).fold(dir.path().to_path_buf(), |path, i| path.join(format!("d{i}")));
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("deep.md"), "x").unwrap();
        let tree = tree(dir.path(), true, false);
        assert_eq!(find(&tree, "build").unwrap().children.as_ref().unwrap().len(), 4002);
        assert_eq!(count(&tree, "deep.md"), 1);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_folder_is_listed_but_not_followed() {
        let dir = project();
        std::os::unix::fs::symlink(dir.path(), dir.path().join("empty/parent")).unwrap();
        let tree = tree(dir.path(), true, false);
        assert_eq!(count(&tree, "readme.md"), 1);
        assert_eq!(find(&tree, "parent").unwrap().open, Some(OpenAction::Reveal));
    }

    /// A junction needs no special rights, unlike a symbolic link.
    #[cfg(windows)]
    #[test]
    fn a_junction_is_listed_but_not_followed() {
        let dir = project();
        let made = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(dir.path().join("empty\\parent")).arg(dir.path()).output().unwrap();
        assert!(made.status.success());
        let tree = tree(dir.path(), true, false);
        assert_eq!(count(&tree, "readme.md"), 1);
        assert_eq!(find(&tree, "parent").unwrap().open, Some(OpenAction::Reveal));
    }

    #[cfg(windows)]
    #[test]
    fn names_sort_like_explorer_and_hidden_files_are_hidden() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["10.md", "9.md", "a.md", "secret.md"] {
            fs::write(dir.path().join(name), "x").unwrap();
        }
        assert!(std::process::Command::new("attrib").arg("+H").arg(dir.path().join("secret.md")).status().unwrap().success());
        let names = |hidden| tree(dir.path(), false, hidden).into_iter().map(|n| n.name).collect::<Vec<_>>();
        assert_eq!(names(false), ["9.md", "10.md", "a.md"]);
        assert_eq!(names(true), ["9.md", "10.md", "a.md", "secret.md"]);
    }

    #[test]
    fn a_character_cut_by_the_sample_is_still_text() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("long");
        for lead in 0..3 {
            fs::write(&path, "x".repeat(lead) + &"你".repeat(3000)).unwrap();
            assert!(has_text(&path).unwrap(), "{lead}");
        }
        fs::write(&path, [b'a', 0xff, b'b']).unwrap();
        assert!(!has_text(&path).unwrap());
    }

    #[test]
    fn executables_are_only_revealed() {
        assert!(opens_in_system(Path::new("/a/report.PDF")));
        for name in ["setup.exe", "run.bat", "x.ps1", "link.lnk", "tool.sh", "noext"] {
            assert!(!opens_in_system(Path::new(name)), "{name}");
        }
    }
}
