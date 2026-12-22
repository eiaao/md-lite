//! Earlier versions of each file (macOS History.swift): before a save replaces a file, the text on
//! disk is kept, at most every few minutes, the last 50 per file. They stay on this computer.

use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const KEEP: usize = 50;
const SPACING: Duration = Duration::from_secs(180);

/// Milliseconds since 1970; also the version's file name.
pub type Moment = u64;

#[derive(Debug, Serialize, PartialEq)]
pub struct Version {
    pub time: Moment,
}

pub struct History {
    root: PathBuf,
}

fn moment(at: SystemTime) -> Moment {
    at.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as Moment
}

impl History {
    pub fn open(dir: &Path) -> Self {
        History { root: dir.join("history") }
    }

    /// `key` is the file's path key (pathkey.rs), so every spelling of a path has the same history.
    fn folder(&self, key: &str) -> PathBuf {
        self.root.join(format!("{:032x}", xxhash_rust::xxh3::xxh3_128(key.as_bytes())))
    }

    fn file(&self, key: &str, time: Moment) -> PathBuf {
        self.folder(key).join(format!("{time}.snapshot"))
    }

    /// Newest first.
    pub fn versions(&self, key: &str) -> io::Result<Vec<Version>> {
        let entries = match fs::read_dir(self.folder(key)) {
            Ok(entries) => entries,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(err) => return Err(err),
        };
        let mut times = Vec::new();
        for entry in entries {
            let name = entry?.file_name();
            times.extend(name.to_string_lossy().strip_suffix(".snapshot").and_then(|n| n.parse::<Moment>().ok()));
        }
        times.sort_unstable_by(|a, b| b.cmp(a));
        Ok(times.into_iter().map(|time| Version { time }).collect())
    }

    pub fn text(&self, key: &str, time: Moment) -> AppResult<String> {
        fs::read_to_string(self.file(key, time)).map_err(|e| AppError::io_at(e, "history"))
    }

    /// Whether the next save keeps what it replaces: not again so soon after the last version.
    pub fn due(&self, key: &str, now: SystemTime) -> io::Result<bool> {
        let latest = self.versions(key)?.first().map(|v| v.time);
        Ok(latest.is_none_or(|time| moment(now).saturating_sub(time) >= SPACING.as_millis() as Moment))
    }

    /// Keeps `text` as a version, unless it is empty or the same as the newest one.
    pub fn keep(&self, key: &str, text: &str, now: SystemTime) -> AppResult<()> {
        let at = |e| AppError::io_at(e, "history");
        let versions = self.versions(key).map_err(at)?;
        let latest = versions.first().map(|v| v.time);
        if text.is_empty() || latest.map(|time| self.text(key, time)).transpose()?.is_some_and(|last| last == text) {
            return Ok(());
        }
        fs::create_dir_all(self.folder(key)).map_err(at)?;
        // Later than the last one even when both are kept within a millisecond.
        let time = moment(now).max(latest.map_or(0, |time| time + 1));
        fs::write(self.file(key, time), text).map_err(at)?;
        for old in versions.iter().skip(KEEP - 1) {
            fs::remove_file(self.file(key, old.time)).map_err(at)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_spaced_versions_newest_first_up_to_fifty() {
        let dir = tempfile::tempdir().unwrap();
        let history = History::open(dir.path());
        let start = UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        assert!(history.due("k", start).unwrap());
        history.keep("k", "one", start).unwrap();
        history.keep("k", "", start).unwrap();
        history.keep("k", "one", start + SPACING).unwrap();
        assert_eq!(history.versions("k").unwrap().len(), 1);
        assert!(!history.due("k", start + SPACING - Duration::from_secs(1)).unwrap());
        assert!(history.due("k", start + SPACING).unwrap());
        for i in 0..60 {
            history.keep("k", &format!("v{i}"), start).unwrap();
        }
        let versions = history.versions("k").unwrap();
        assert_eq!(versions.len(), KEEP);
        assert_eq!(history.text("k", versions[0].time).unwrap(), "v59");
        assert_eq!(history.versions("other").unwrap(), []);
    }
}
