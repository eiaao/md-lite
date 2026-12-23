//! Read-only Git queries: the state of the files in a folder (macOS GitStatus) and the lines that
//! differ from the staged version (macOS GitLineChanges). The commands are pinned so that neither
//! the repository nor the user's configuration can start other programs or change the output: no
//! file system monitor, no attribute files, no external diff or text conversion.

use crate::encoding;
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Condvar, Mutex};

fn command(folder: &Path) -> Command {
    let mut git = Command::new("git");
    git.args(["-c", "core.fsmonitor=false", "-C"]).arg(folder);
    // Never takes the index lock away from a commit running in a terminal.
    git.env("GIT_OPTIONAL_LOCKS", "0").stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        git.creation_flags(CREATE_NO_WINDOW);
    }
    git
}

/// Standard output, or `None` when the command exits with an error or there is no Git.
fn answer(git: &mut Command) -> io::Result<Option<Vec<u8>>> {
    match git.output() {
        Ok(output) => Ok(output.status.success().then_some(output.stdout)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

// ---------------------------------------------------------------- files

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FileState {
    Modified,
    Added,
    Untracked,
    Conflicted,
    Ignored,
}

/// The two status columns of `git status --porcelain`. Deleted files are not on the tree.
fn file_state(x: u8, y: u8) -> Option<FileState> {
    Some(match (x, y) {
        (b'?', b'?') => FileState::Untracked,
        (b'!', b'!') => FileState::Ignored,
        (b'U', _) | (_, b'U') | (b'A', b'A') | (b'D', b'D') => FileState::Conflicted,
        (b'A' | b'C', _) | (_, b'A') => FileState::Added,
        (b'M' | b'R' | b'T', _) | (_, b'M' | b'R' | b'C' | b'T') => FileState::Modified,
        _ => return None,
    })
}

/// Paths are relative to the folder asked about, with `/`. Untracked and ignored folders are
/// reported once, with a trailing `/`, and cover everything inside; the folder itself is `""`.
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub entries: BTreeMap<String, FileState>,
    /// Folders that contain a change, including untracked folders themselves.
    pub dirty_folders: BTreeSet<String>,
}

/// `prefix` is the folder's path inside the repository: porcelain paths start at its root.
fn parse_status(output: &str, prefix: &str) -> Status {
    let mut status = Status::default();
    let mut fields = output.split_terminator('\0');
    while let Some(field) = fields.next() {
        let (x, y) = (field.as_bytes()[0], field.as_bytes()[1]);
        // A rename or copy, staged or in the work tree, is followed by its original path.
        if [x, y].iter().any(|c| b"RC".contains(c)) {
            fields.next();
        }
        let Some(state) = file_state(x, y) else { continue };
        let path = field[3..].strip_prefix(prefix).unwrap_or_default();
        status.entries.insert(path.to_string(), state);
        if state == FileState::Ignored {
            continue;
        }
        let mut folder = path.strip_suffix('/').or_else(|| path.rsplit_once('/').map(|(folder, _)| folder)).unwrap_or_default();
        while !folder.is_empty() && status.dirty_folders.insert(folder.to_string()) {
            folder = folder.rsplit_once('/').map_or("", |(parent, _)| parent);
        }
    }
    status
}

/// `None` without Git or outside a repository.
pub fn status(folder: &Path) -> AppResult<Option<Status>> {
    let at = |e| AppError::io_at(e, "git");
    let Some(prefix) = answer(command(folder).args(["rev-parse", "--show-prefix"])).map_err(at)? else { return Ok(None) };
    // Pinned so a user's status.showUntrackedFiles cannot hide untracked files; edits inside a
    // submodule belong to that repository.
    let arguments = ["status", "--porcelain=v1", "-z", "--ignored", "--untracked-files=normal", "--ignore-submodules=dirty", "--", "."];
    let Some(output) = answer(command(folder).args(arguments)).map_err(at)? else { return Ok(None) };
    let prefix = String::from_utf8_lossy(&prefix);
    Ok(Some(parse_status(&String::from_utf8_lossy(&output), prefix.trim_end_matches(['\r', '\n']))))
}

// ---------------------------------------------------------------- lines

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Added,
    Modified,
    Deleted,
}

/// Lines `start..end` of the current text, from 0. A deletion covers none; it sits before `start`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct LineChange {
    pub kind: ChangeKind,
    pub start: usize,
    pub end: usize,
}

/// The part of a long log that is shown: bytes `start..end` of the file as it was read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tail {
    pub start: u64,
    pub end: u64,
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Lines {
    pub tracked: bool,
    /// `None` when they were not asked for, or the file is no longer the one on screen.
    pub changes: Option<Vec<LineChange>>,
}

/// At most two of these commands run at once across the app; the rest wait their turn.
struct Slots {
    free: Mutex<usize>,
    freed: Condvar,
}

static SLOTS: Slots = Slots { free: Mutex::new(2), freed: Condvar::new() };

struct Slot;

impl Slot {
    fn take() -> Slot {
        let mut free = SLOTS.freed.wait_while(SLOTS.free.lock().expect("git slots"), |free| *free == 0).expect("git slots");
        *free -= 1;
        Slot
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        *SLOTS.free.lock().expect("git slots") += 1;
        SLOTS.freed.notify_one();
    }
}

/// Reads the hunk headers of `git diff -U0`: `@@ -a[,b] +c[,d] @@`, where a missing count is 1.
/// With no context lines each hunk is one change.
fn parse_hunks(output: &[u8]) -> Vec<LineChange> {
    let span = |field: &str| {
        let (start, count) = field[1..].split_once(',').unwrap_or((&field[1..], "1"));
        Some((start.parse::<usize>().ok()?, count.parse::<usize>().ok()?))
    };
    let mut changes = Vec::new();
    for line in output.split(|&b| b == b'\n').filter(|line| line.starts_with(b"@@ -")) {
        let line = String::from_utf8_lossy(line);
        let mut fields = line.split(' ').skip(1);
        let (Some(old), Some(new)) = (fields.next().and_then(span), fields.next().and_then(span)) else { continue };
        changes.push(match (old, new) {
            // Git numbers an empty range by the line before it.
            (_, (start, 0)) => LineChange { kind: ChangeKind::Deleted, start, end: start },
            ((_, removed), (start, count)) => {
                LineChange { kind: if removed == 0 { ChangeKind::Added } else { ChangeKind::Modified }, start: start - 1, end: start - 1 + count }
            }
        });
    }
    changes
}

/// A private folder for one comparison, removed right after: it holds a copy of the staged text.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> io::Result<Scratch> {
        let path = std::env::temp_dir().join(format!("MDLite-git-{}", uuid::Uuid::new_v4()));
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut fs::DirBuilder::new(), 0o700).create(&path)?;
        // The user's own temporary folder on Windows is closed to others.
        #[cfg(not(unix))]
        fs::create_dir(&path)?;
        Ok(Scratch(path))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        if let Err(err) = fs::remove_dir_all(&self.0) {
            eprintln!("MD Lite CN: {}: {err}", self.0.display());
        }
    }
}

enum Current<'a> {
    Text(&'a str),
    Log(&'a Path, Tail),
}

/// Writes the log up to the length it had when it was read, and counts the lines above the part
/// shown. The second value is false when the file no longer has that many bytes.
fn stream_log(path: &Path, tail: Tail, mut to: impl Write) -> io::Result<(usize, bool)> {
    let mut file = File::open(path)?.take(tail.end);
    let mut chunk = vec![0; 1 << 20];
    let (mut sent, mut hidden) = (0u64, 0);
    loop {
        let read = file.read(&mut chunk)?;
        if read == 0 {
            return Ok((hidden, sent == tail.end));
        }
        let above = usize::try_from(tail.start.saturating_sub(sent)).unwrap_or(read).min(read);
        hidden += chunk[..above].iter().filter(|&&b| b == b'\n').count();
        to.write_all(&chunk[..read])?;
        sent += read as u64;
    }
}

/// Compares the current text with the staged one. Changes that are only whitespace at line ends,
/// line endings, a final newline or blank lines are left out.
fn diff(base: &[u8], current: &Current) -> io::Result<Option<Vec<LineChange>>> {
    let scratch = Scratch::new()?;
    fs::write(scratch.0.join("base"), base)?;
    // GIT_DIFF_OPTS would override -U0; attributes could name filters.
    let mut child = command(&scratch.0)
        .env("GIT_ATTR_NOSYSTEM", "1")
        .env_remove("GIT_DIFF_OPTS")
        .args(["-c", "core.attributesFile=/dev/null", "diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--text", "-U0", "--inter-hunk-context=0"])
        .args(["--ignore-space-at-eol", "--ignore-blank-lines", "-O/dev/null", "--", "base", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut input = child.stdin.take().expect("piped");
    // Written on its own thread, so a large text never waits on a full output pipe.
    let (written, output): (io::Result<(usize, bool)>, io::Result<Output>) = std::thread::scope(|scope| {
        let writer = scope.spawn(move || match current {
            Current::Text(text) => input.write_all(text.as_bytes()).map(|()| (0, true)),
            Current::Log(path, tail) => stream_log(path, *tail, input),
        });
        let output = child.wait_with_output();
        (writer.join().expect("git input"), output)
    });
    let ((hidden, complete), output) = (written?, output?);
    if !complete {
        return Ok(None);
    }
    let changes = parse_hunks(&output.stdout);
    // Exit 1 means "differs", but git also exits 1 when it cannot read a file; then there is no hunk.
    if !(output.status.success() || (output.status.code() == Some(1) && !changes.is_empty())) {
        return Err(io::Error::other(String::from_utf8_lossy(&output.stderr).into_owned()));
    }
    // Only the end of a long log is shown: move the changes to its lines, without those above it.
    Ok(Some(
        changes
            .into_iter()
            .filter(|c| c.end > hidden || (c.kind == ChangeKind::Deleted && c.start >= hidden))
            .map(|c| LineChange { start: c.start.saturating_sub(hidden), end: c.end - hidden, ..c })
            .collect(),
    ))
}

/// Whether the file is in the Git index and, when `text` is given, how that text differs from the
/// staged one. With `tail` the file itself is compared, as only its end is in `text`.
pub fn lines(path: &Path, text: Option<&str>, tail: Option<Tail>) -> AppResult<Lines> {
    let at = |e| AppError::io_at(e, "git");
    let real = match fs::canonicalize(path) {
        Ok(real) => real,
        // Deleted while its tab is open.
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Lines::default()),
        Err(err) => return Err(AppError::io_at(err, path.display())),
    };
    let (Some(folder), Some(name)) = (real.parent(), real.file_name()) else { return Ok(Lines::default()) };
    // Git does not take the `\\?\` form canonicalization gives on Windows.
    let folder = crate::pathkey::normalize(&folder.to_string_lossy())?;
    let object = format!(":./{}", name.to_string_lossy());
    let _slot = Slot::take();
    let Some(text) = text else {
        let tracked = answer(command(&folder).args(["rev-parse", "--verify", "--quiet", &object])).map_err(at)?.is_some();
        return Ok(Lines { tracked, changes: None });
    };
    let Some(mut base) = answer(command(&folder).args(["show", &object])).map_err(at)? else { return Ok(Lines::default()) };
    // Two texts are compared as UTF-8, whatever each is stored in.
    if tail.is_none() {
        base = encoding::decode(&base).map_or(base, |(text, _)| text.into_bytes());
    }
    let current = tail.map_or(Current::Text(text), |tail| Current::Log(&real, tail));
    Ok(Lines { tracked: true, changes: diff(&base, &current).map_err(at)? })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ChangeKind::*;

    fn change(kind: ChangeKind, start: usize, end: usize) -> LineChange {
        LineChange { kind, start, end }
    }

    fn compare(base: &str, current: &str) -> Vec<LineChange> {
        diff(base.as_bytes(), &Current::Text(current)).unwrap().unwrap()
    }

    fn git(folder: &Path, args: &[&str]) {
        let output = Command::new("git").arg("-C").arg(folder).args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false"]).args(args).output().unwrap();
        assert!(output.status.success(), "{args:?}: {}", String::from_utf8_lossy(&output.stderr));
    }

    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        git(dir.path(), &["init", "-q"]);
        dir
    }

    #[test]
    fn status_paths_are_relative_to_the_folder() {
        let output = " M docs/a/b/f.md\0R  docs/kept.md\0docs/keep.md\0A  docs/staged.md\0?? docs/newdir/\0!! docs/dist/\0UU docs/merge.md\0 D docs/gone.md\0MM docs/both.md\0 A docs/intent.md\0";
        let status = parse_status(output, "docs/");
        let expected = [
            ("a/b/f.md", FileState::Modified),
            ("kept.md", FileState::Modified),
            ("staged.md", FileState::Added),
            ("newdir/", FileState::Untracked),
            ("dist/", FileState::Ignored),
            ("merge.md", FileState::Conflicted),
            ("both.md", FileState::Modified),
            ("intent.md", FileState::Added),
        ];
        assert_eq!(status.entries, expected.map(|(path, state)| (path.to_string(), state)).into());
        assert_eq!(status.dirty_folders, ["a", "a/b", "newdir"].map(String::from).into());
        // A one-letter original path after a rename in the work tree is not a record of its own.
        assert_eq!(parse_status(" R docs/b.md\0a\0 M docs/next.md\0", "docs/").entries.len(), 2);
        // Run inside an untracked folder, git reports only that folder.
        assert_eq!(parse_status("?? docs/\0", "docs/").entries[""], FileState::Untracked);
    }

    #[test]
    fn status_of_a_real_repository_and_of_a_plain_folder() {
        let plain = tempfile::tempdir().unwrap();
        assert_eq!(status(plain.path()).unwrap(), None);
        let repo = repo();
        let sub = repo.path().join("文档");
        fs::create_dir(&sub).unwrap();
        fs::write(sub.join("tracked.md"), "a").unwrap();
        git(repo.path(), &["add", "."]);
        git(repo.path(), &["commit", "-qm", "init"]);
        fs::write(sub.join("tracked.md"), "b").unwrap();
        fs::write(sub.join("新.md"), "c").unwrap();
        // A user setting must not hide untracked files.
        git(repo.path(), &["config", "status.showUntrackedFiles", "no"]);
        let expected = [("tracked.md", FileState::Modified), ("新.md", FileState::Untracked)];
        assert_eq!(status(&sub).unwrap().unwrap().entries, expected.map(|(path, state)| (path.to_string(), state)).into());
    }

    #[test]
    fn hunk_headers() {
        let output = b"diff --git a/base b/-\n@@ -2,0 +3 @@ B\n+NEW\r\n@@ -3 +3,0 @@ C\n-gone\r\n@@ -5,2 +5,3 @@\n@@ -0,0 +1 @@\n@@ -1 +0,0 @@\n";
        let expected = [change(Added, 2, 3), change(Deleted, 3, 3), change(Modified, 4, 7), change(Added, 0, 1), change(Deleted, 0, 0)];
        assert_eq!(parse_hunks(output), expected);
    }

    #[test]
    fn added_modified_and_deleted_lines() {
        let expected = [change(Added, 1, 2), change(Modified, 3, 4), change(Deleted, 5, 5)];
        assert_eq!(compare("one\ntwo\nthree\nfour\nfive\nsix\n", "one\nnew\ntwo\nTHREE\nfour\nsix\n"), expected);
        assert_eq!(compare("", "A"), [change(Added, 0, 1)]);
        assert_eq!(compare("a\nb\n", "a\nb\n"), []);
    }

    #[test]
    fn whitespace_only_changes_are_left_out() {
        for (base, current) in
            [("a\nb\n", "a  \nb\n"), ("a\nb\n", "a\r\nb\r\n"), ("a\r\nb\r\n", "a\nb\r\n"), ("a\nb\n", "a\nb"), ("a\n\nb\n", "a\n\n\n\nb\n"), ("a\n\n\nb\n", "a\n\nb\n")]
        {
            assert_eq!(compare(base, current), [], "{base:?} {current:?}");
        }
        assert_eq!(compare("a\n  b\n", "a\n    b\n"), [change(Modified, 1, 2)]);
        assert_eq!(compare("a\0b\nc\n", "a\0b\nC\n"), [change(Modified, 1, 2)]);
    }

    /// Larger than the pipes on both sides.
    #[test]
    fn many_scattered_edits_in_a_long_file() {
        let base: Vec<String> = (0..100_000).map(|i| format!("line {i}")).collect();
        let edited = |i: usize| i >= 7 && (i - 7) % 33 == 0;
        let current: Vec<String> = base.iter().enumerate().map(|(i, line)| if edited(i) { format!("{line} changed") } else { line.clone() }).collect();
        let expected: Vec<LineChange> = (0..100_000).filter(|&i| edited(i)).map(|i| change(Modified, i, i + 1)).collect();
        assert_eq!(compare(&(base.join("\n") + "\n"), &(current.join("\n") + "\n")), expected);
    }

    #[test]
    fn the_staged_text_is_compared_without_starting_programs_of_the_repository() {
        let repo = repo();
        let file = repo.path().join("note.md");
        fs::write(&file, "staged\n").unwrap();
        git(repo.path(), &["add", "note.md"]);
        fs::write(repo.path().join("loose.md"), "x").unwrap();
        // Each of these would leave a file behind if it ran.
        let marker = repo.path().join("ran");
        let script = repo.path().join("script.sh");
        fs::write(&script, format!("#!/bin/sh\ntouch '{}'\nexit 1\n", marker.to_string_lossy().replace('\\', "/"))).unwrap();
        #[cfg(unix)]
        fs::set_permissions(&script, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let script = script.to_string_lossy().replace('\\', "/");
        git(repo.path(), &["config", "core.fsmonitor", &script]);
        git(repo.path(), &["config", "diff.external", &script]);
        git(repo.path(), &["config", "diff.interHunkContext", "9"]);

        assert_eq!(lines(&file, Some("edited\n"), None).unwrap(), Lines { tracked: true, changes: Some(vec![change(Modified, 0, 1)]) });
        assert_eq!(lines(&file, None, None).unwrap(), Lines { tracked: true, changes: None });
        for text in [None, Some("x")] {
            assert_eq!(lines(&repo.path().join("loose.md"), text, None).unwrap(), Lines::default());
        }
        assert!(status(repo.path()).unwrap().is_some());
        assert!(!marker.exists());
        // The check above would have seen it run.
        let _ = Command::new("git").arg("-C").arg(repo.path()).arg("status").output().unwrap();
        assert!(marker.exists());
    }

    #[test]
    fn a_long_log_is_compared_where_it_is_shown() {
        let repo = repo();
        let file = repo.path().join("app.log");
        let line = |i: usize| format!("{i:06} entry\r\n");
        fs::write(&file, (0..1000).map(line).collect::<String>()).unwrap();
        git(repo.path(), &["add", "app.log"]);
        let edited: String = (0..1000).filter(|i| *i != 700).map(|i| if i == 10 || i == 990 { format!("{i:06} EDITED\r\n") } else { line(i) }).collect();
        fs::write(&file, edited.clone() + "written later\r\n").unwrap();
        let start = edited.find("000500").unwrap();
        let tail = Tail { start: start as u64, end: edited.len() as u64 };
        let found = lines(&file, Some(&edited[start..]), Some(tail)).unwrap().changes.unwrap();
        assert_eq!(found, [change(Deleted, 200, 200), change(Modified, 489, 490)]);
        // Cut short since it was read: no longer the text on screen.
        fs::write(&file, "new\n").unwrap();
        assert_eq!(lines(&file, Some(""), Some(tail)).unwrap(), Lines { tracked: true, changes: None });
    }

    #[test]
    fn at_most_two_run_at_once() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let (now, peak) = (AtomicUsize::new(0), AtomicUsize::new(0));
        std::thread::scope(|scope| {
            for _ in 0..6 {
                scope.spawn(|| {
                    let _slot = Slot::take();
                    peak.fetch_max(now.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                    std::thread::sleep(std::time::Duration::from_millis(20));
                    now.fetch_sub(1, Ordering::SeqCst);
                });
            }
        });
        // Other tests use the slots too, so two at once here is the most, not a certainty.
        assert!((1..=2).contains(&peak.load(Ordering::SeqCst)));
    }
}
