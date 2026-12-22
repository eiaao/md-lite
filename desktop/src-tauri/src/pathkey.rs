//! Path keys: one key per file no matter how the path was spelled (contract section 1).
//!
//! The key handed to the front end is the normalized canonical path, so it stays the same across
//! saves. An atomic replace gives the file a new identity (inode / file index) every time, so the
//! identity itself cannot be the stable key; it is kept beside the key to recognize hard links
//! and other spellings of a file that already exists (`Resolved::id`).

use crate::error::{AppError, AppResult};
use std::fs::{self, File};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resolved {
    /// Normalized path to use for every file system call.
    pub path: PathBuf,
    pub key: String,
    /// Identity of the file when it exists: `dev:inode` on Unix, `volume:index` on Windows.
    pub id: Option<String>,
}

/// Refuses folders, pipes and devices before they are opened: opening a pipe can wait forever.
pub fn require_file(path: &Path) -> AppResult<()> {
    if fs::metadata(path).map_err(|e| AppError::io_at(e, path.display()))?.is_file() {
        Ok(())
    } else {
        Err(AppError::new("not-a-file", path.display().to_string()))
    }
}

/// Resolves a native absolute path to its key. The parent folder must exist.
pub fn resolve(raw: &str) -> AppResult<Resolved> {
    let path = normalize(raw)?;
    let name = path
        .file_name()
        .ok_or_else(|| AppError::invalid(format!("not a file path: {raw}")))?
        .to_owned();
    let parent = path.parent().ok_or_else(|| AppError::invalid(format!("not a file path: {raw}")))?;
    match fs::canonicalize(&path) {
        Ok(canonical) => {
            require_file(&canonical)?;
            let id = file_id(&File::open(&canonical).map_err(|e| AppError::io_at(e, canonical.display()))?)
                .map_err(|e| AppError::io_at(e, canonical.display()))?;
            let (dir, leaf) = (canonical.parent().unwrap_or(&canonical), canonical.file_name().unwrap_or(&name));
            Ok(Resolved { key: key_for(dir, &leaf.to_string_lossy()), id: Some(id), path })
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let dir = fs::canonicalize(parent).map_err(|e| AppError::io_at(e, parent.display()))?;
            Ok(Resolved { key: key_for(&dir, &name.to_string_lossy()), id: None, path })
        }
        Err(err) => Err(AppError::io_at(err, path.display())),
    }
}

/// Lexical normalization of an absolute path: separators, `.` and `..`, and (Windows) the
/// extended-length prefixes, so `..` is never handed to `\\?\` APIs that would not resolve it.
pub fn normalize(raw: &str) -> AppResult<PathBuf> {
    #[cfg(windows)]
    let path = PathBuf::from(normalize_windows(raw));
    #[cfg(not(windows))]
    let path = normalize_unix(raw);
    if !path.is_absolute() {
        return Err(AppError::invalid(format!("not an absolute path: {raw}")));
    }
    Ok(path)
}

#[cfg(not(windows))]
fn key_for(canonical_dir: &Path, leaf: &str) -> String {
    canonical_dir.join(leaf).to_string_lossy().into_owned()
}

#[cfg(windows)]
fn key_for(canonical_dir: &Path, leaf: &str) -> String {
    windows_key(&canonical_dir.join(leaf).to_string_lossy(), !windows::dir_case_sensitive(canonical_dir))
}

#[cfg(not(windows))]
fn normalize_unix(raw: &str) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for part in Path::new(raw).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// `\\?\UNC\s\x\a` → `\\s\x\a`, `\\?\C:\a` → `C:\a`, `/` → `\`, drive letter upper case,
/// `.` and `..` resolved, repeated separators collapsed.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn normalize_windows(raw: &str) -> String {
    let slashed = raw.replace('/', "\\");
    let plain = if let Some(rest) = slashed.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = slashed.strip_prefix(r"\\?\").or_else(|| slashed.strip_prefix(r"\\.\")) {
        rest.to_string()
    } else {
        slashed
    };
    let (root, rest) = if let Some(unc) = plain.strip_prefix(r"\\") {
        let mut parts = unc.splitn(3, '\\');
        let server = parts.next().unwrap_or_default();
        let share = parts.next().unwrap_or_default();
        (format!(r"\\{server}\{share}"), parts.next().unwrap_or_default().to_string())
    } else if plain.as_bytes().get(1) == Some(&b':') {
        (plain[..2].to_ascii_uppercase(), plain[2..].to_string())
    } else {
        (String::new(), plain)
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in rest.split('\\') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            name => parts.push(name),
        }
    }
    format!("{root}\\{}", parts.join("\\"))
}

/// The Windows key of a canonical path. In a case-insensitive folder (the default) the file name
/// is folded; the folders above come from canonicalization and already have their on-disk case.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn windows_key(path: &str, case_insensitive: bool) -> String {
    let normalized = normalize_windows(path);
    if !case_insensitive {
        return normalized;
    }
    match normalized.rsplit_once('\\') {
        Some((dir, leaf)) => format!("{dir}\\{}", leaf.to_lowercase()),
        None => normalized.to_lowercase(),
    }
}

/// Identity of an open file.
#[cfg(unix)]
pub fn file_id(file: &File) -> std::io::Result<String> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata()?;
    Ok(format!("{}:{}", meta.dev(), meta.ino()))
}

#[cfg(windows)]
pub fn file_id(file: &File) -> std::io::Result<String> {
    windows::file_id(file)
}

#[cfg(windows)]
mod windows {
    use std::fs::File;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, GetFileInformationByHandleEx, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_READ_ATTRIBUTES,
    };

    /// FILE_INFO_BY_HANDLE_CLASS::FileCaseSensitiveInfo and FILE_CS_FLAG_CASE_SENSITIVE_DIR.
    const FILE_CASE_SENSITIVE_INFO_CLASS: i32 = 23;
    const CASE_SENSITIVE_DIR: u32 = 1;

    pub fn file_id(file: &File) -> std::io::Result<String> {
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
        Ok(format!("{:08x}:{index:016x}", info.dwVolumeSerialNumber))
    }

    /// Folders are case-insensitive unless marked otherwise (WSL `setCaseSensitiveInfo`).
    /// File systems and Windows versions that cannot answer the query are case-insensitive.
    pub fn dir_case_sensitive(dir: &Path) -> bool {
        let Ok(handle) = std::fs::OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(dir)
        else {
            return false;
        };
        let mut flags: u32 = 0;
        let ok = unsafe {
            GetFileInformationByHandleEx(
                handle.as_raw_handle() as _,
                FILE_CASE_SENSITIVE_INFO_CLASS,
                &mut flags as *mut u32 as *mut _,
                std::mem::size_of::<u32>() as u32,
            )
        };
        ok != 0 && flags & CASE_SENSITIVE_DIR != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // O4: Windows spellings of one file, checked with the pure normalization.
    #[test]
    fn o4_windows_spellings_share_a_key() {
        let a = windows_key(r"C:\a\B.md", true);
        assert_eq!(a, windows_key("c:/a/b.md", true));
        assert_eq!(a, windows_key(r"\\?\C:\a\b.md", true));
        assert_eq!(a, windows_key(r"C:\a\x\..\.\b.md", true));
        assert_eq!(windows_key(r"\\?\UNC\s\x\a.md", true), windows_key(r"\\s\x\a.md", true));
        assert_eq!(normalize_windows(r"\\?\UNC\s\x\a.md"), r"\\s\x\a.md");
        assert_eq!(normalize_windows(r"\\?\C:\a\b.md"), r"C:\a\b.md");
        assert_eq!(normalize_windows(r"C:\"), r"C:\");
    }

    // O4: a case-sensitive folder keeps names apart; different files stay apart.
    #[test]
    fn o4_windows_case_sensitive_dir_and_different_files() {
        assert_ne!(windows_key(r"C:\a\B.md", false), windows_key(r"C:\a\b.md", false));
        assert_ne!(windows_key(r"C:\a\b.md", true), windows_key(r"C:\a\c.md", true));
        assert_ne!(windows_key(r"\\s\x\a.md", true), windows_key(r"\\s\y\a.md", true));
    }

    // O4 (Unix): `a/../b.md` and `b.md`, existing and new; hard links share the identity.
    #[cfg(unix)]
    #[test]
    fn o4_unix_dotdot_and_hard_links() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("a")).unwrap();
        let spelled = |s: &str| root.join(s).to_string_lossy().into_owned();

        let new_direct = resolve(&spelled("b.md")).unwrap();
        let new_dotdot = resolve(&spelled("a/../b.md")).unwrap();
        assert_eq!(new_direct.key, new_dotdot.key);
        assert_eq!(new_direct.id, None);

        fs::write(root.join("b.md"), "x").unwrap();
        let existing = resolve(&spelled("a/../b.md")).unwrap();
        assert_eq!(existing.key, new_direct.key, "key stays when the file appears");
        assert!(existing.id.is_some());

        fs::hard_link(root.join("b.md"), root.join("link.md")).unwrap();
        let link = resolve(&spelled("link.md")).unwrap();
        assert_ne!(link.key, existing.key);
        assert_eq!(link.id, existing.id);

        fs::write(root.join("c.md"), "x").unwrap();
        let other = resolve(&spelled("c.md")).unwrap();
        assert_ne!(other.key, existing.key);
        assert_ne!(other.id, existing.id);
    }

    #[test]
    fn relative_paths_are_rejected() {
        assert_eq!(resolve("b.md").unwrap_err().code, "invalid-argument");
    }
}
