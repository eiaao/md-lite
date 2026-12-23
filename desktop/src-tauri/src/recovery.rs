//! Recovery records and Recovered drafts (contract section 3).

use crate::disk::{self, atomic_replace, KeyLocks};
use crate::encoding;
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryRecord {
    pub doc_id: String,
    pub tab_id: String,
    pub window_label: String,
    pub path: Option<String>,
    pub origin: String,
    pub kind: String,
    pub baseline_hash: Option<String>,
    pub saving_as: Option<String>,
    pub text: String,
    pub version: u64,
    /// Passed through as the front end sent it.
    pub time: Value,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Disposition {
    Discard,
    RestoreToPath,
    RestoreAsCopy,
    RestoreUntitled,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RecoveryEntry {
    pub record: RecoveryRecord,
    pub disposition: Disposition,
}

/// docIds name files, so only UUIDs are accepted.
pub fn check_doc_id(doc_id: &str) -> AppResult<()> {
    uuid::Uuid::try_parse(doc_id).map(|_| ()).map_err(|_| AppError::invalid(format!("docId is not a UUID: {doc_id}")))
}

pub struct RecoveryStore {
    records: PathBuf,
    recovered: PathBuf,
    locks: KeyLocks,
}

impl RecoveryStore {
    /// `<data>/recovery` for records, `<data>/Recovered` for preserved drafts.
    pub fn open(data_dir: &Path) -> io::Result<Self> {
        let store = RecoveryStore { records: data_dir.join("recovery"), recovered: data_dir.join("Recovered"), locks: KeyLocks::default() };
        fs::create_dir_all(&store.records)?;
        Ok(store)
    }

    fn record_path(&self, doc_id: &str) -> PathBuf {
        self.records.join(format!("{doc_id}.json"))
    }

    pub fn write(&self, record: &RecoveryRecord) -> AppResult<()> {
        self.write_with(record, || Ok(()))
    }

    fn write_with(&self, record: &RecoveryRecord, before_replace: impl FnOnce() -> io::Result<()>) -> AppResult<()> {
        check_doc_id(&record.doc_id)?;
        let lock = self.locks.get(&record.doc_id);
        let _guard = lock.lock().expect("recovery lock");
        let bytes = serde_json::to_vec(record).expect("records serialize");
        let path = self.record_path(&record.doc_id);
        atomic_replace(&path, &bytes[..], before_replace).map_err(|e| AppError::io_at(e, path.display()))
    }

    /// Deletes the record unless the one on disk is newer than `version`.
    pub fn delete(&self, doc_id: &str, version: u64) -> AppResult<()> {
        check_doc_id(doc_id)?;
        let lock = self.locks.get(doc_id);
        let _guard = lock.lock().expect("recovery lock");
        let path = self.record_path(doc_id);
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(AppError::io_at(err, path.display())),
        };
        let on_disk: RecoveryRecord =
            serde_json::from_slice(&bytes).map_err(|e| AppError::new("io", format!("{}: {e}", path.display())))?;
        if on_disk.version <= version {
            fs::remove_file(&path).map_err(|e| AppError::io_at(e, path.display()))?;
        }
        Ok(())
    }

    /// Writes `Recovered/<name> <yyyy-MM-dd HH-mm-ss> <docId8>.md` without replacing anything.
    pub fn preserve_draft(&self, doc_id: &str, suggested_name: &str, text: &str, now: chrono::NaiveDateTime) -> AppResult<PathBuf> {
        check_doc_id(doc_id)?;
        fs::create_dir_all(&self.recovered).map_err(|e| AppError::io_at(e, self.recovered.display()))?;
        let stem = format!("{} {} {}", clean_name(suggested_name), now.format("%Y-%m-%d %H-%M-%S"), &doc_id[..8]);
        for attempt in 1.. {
            let name = if attempt == 1 { format!("{stem}.md") } else { format!("{stem} {attempt}.md") };
            let path = self.recovered.join(name);
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut file) => {
                    file.write_all(text.as_bytes()).and_then(|_| file.sync_all()).map_err(|e| AppError::io_at(e, path.display()))?;
                    return Ok(path);
                }
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(err) => return Err(AppError::io_at(err, path.display())),
            }
        }
        unreachable!("1.. never ends")
    }

    /// Reads and classifies every record; `discard` records are deleted and not returned.
    /// A record that does not parse is moved to `recovery/<name>.corrupt` and skipped.
    pub fn take(&self) -> io::Result<Vec<RecoveryEntry>> {
        let mut entries = Vec::new();
        for item in fs::read_dir(&self.records)? {
            let path = item?.path();
            if path.extension().is_none_or(|e| e != "json") {
                continue;
            }
            let record: RecoveryRecord = match serde_json::from_slice(&fs::read(&path)?) {
                Ok(record) => record,
                Err(err) => {
                    eprintln!("MD Lite CN: recovery record {} does not parse ({err}); set aside", path.display());
                    fs::rename(&path, path.with_extension("corrupt"))?;
                    continue;
                }
            };
            match classify(&record) {
                Disposition::Discard => fs::remove_file(&path)?,
                disposition => entries.push(RecoveryEntry { record, disposition }),
            }
        }
        entries.sort_by(|a, b| a.record.doc_id.cmp(&b.record.doc_id));
        Ok(entries)
    }
}

/// Characters that cannot be in a file name on Windows or macOS (ReaderStore.suggestedName),
/// at most 60 characters, "Untitled" when nothing is left.
fn clean_name(name: &str) -> String {
    let cleaned: String = name.chars().filter(|c| !"/:\\?%*|\"<>".contains(*c) && !c.is_control()).take(60).collect();
    let cleaned = cleaned.trim().trim_end_matches('.').to_string();
    if cleaned.is_empty() { "Untitled".into() } else { cleaned }
}

/// The disk side of a path as text with `\n` line endings, plus the raw bytes' hash.
fn disk_text(path: &str) -> Option<(String, String)> {
    let bytes = fs::read(path).ok()?;
    let hash = disk::hash(&bytes);
    let text = encoding::decode(&bytes)?.0.replace("\r\n", "\n");
    Some((text, hash))
}

pub fn classify(record: &RecoveryRecord) -> Disposition {
    let Some(path) = &record.path else { return Disposition::RestoreUntitled };
    let disk = disk_text(path);
    if disk.as_ref().is_some_and(|(text, _)| *text == record.text) {
        return Disposition::Discard;
    }
    if record.saving_as.is_some() {
        return Disposition::RestoreAsCopy;
    }
    match (&disk, &record.baseline_hash) {
        (Some((_, hash)), Some(base)) if hash == base => Disposition::RestoreToPath,
        _ => Disposition::RestoreAsCopy,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DOC: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

    fn record(path: Option<&Path>, text: &str, version: u64) -> RecoveryRecord {
        RecoveryRecord {
            doc_id: DOC.into(),
            tab_id: "tab".into(),
            window_label: "doc-1".into(),
            path: path.map(|p| p.to_string_lossy().into_owned()),
            origin: "file".into(),
            kind: "markdown".into(),
            baseline_hash: None,
            saving_as: None,
            text: text.into(),
            version,
            time: Value::from(0),
        }
    }

    // C1: failure after the temporary file is written but before the replace leaves the old record.
    #[test]
    fn c1_failed_replace_keeps_old_record() {
        let dir = tempfile::tempdir().unwrap();
        let store = RecoveryStore::open(dir.path()).unwrap();
        store.write(&record(None, "first", 1)).unwrap();
        let err = store.write_with(&record(None, "second", 2), || Err(io::Error::other("disk full"))).unwrap_err();
        assert_eq!(err.code, "io");
        let on_disk: RecoveryRecord = serde_json::from_slice(&fs::read(store.record_path(DOC)).unwrap()).unwrap();
        assert_eq!(on_disk.text, "first");
        assert_eq!(fs::read_dir(&store.records).unwrap().count(), 1, "temporary file removed");
    }

    // C2: record text equals the disk → discard and delete.
    #[test]
    fn c2_same_as_disk_is_discarded() {
        let dir = tempfile::tempdir().unwrap();
        let store = RecoveryStore::open(dir.path()).unwrap();
        let file = dir.path().join("a.md");
        fs::write(&file, "line\r\nsaved\r\n").unwrap();
        store.write(&record(Some(&file), "line\nsaved\n", 3)).unwrap();
        assert_eq!(store.take().unwrap(), vec![]);
        assert!(!store.record_path(DOC).exists());
    }

    // C3: disk still matches the baseline → restore to the path.
    #[test]
    fn c3_disk_at_baseline_restores_to_path() {
        let dir = tempfile::tempdir().unwrap();
        let store = RecoveryStore::open(dir.path()).unwrap();
        let file = dir.path().join("a.md");
        fs::write(&file, "saved").unwrap();
        let mut rec = record(Some(&file), "saved plus edits", 3);
        rec.baseline_hash = Some(disk::hash(b"saved"));
        store.write(&rec).unwrap();
        let entries = store.take().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].disposition, Disposition::RestoreToPath);
        assert!(store.record_path(DOC).exists(), "kept until the front end saves or discards");
    }

    // C4: disk changed or missing → restore as a copy.
    #[test]
    fn c4_changed_or_missing_restores_as_copy() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.md");
        fs::write(&file, "changed elsewhere").unwrap();
        let mut rec = record(Some(&file), "edits", 3);
        rec.baseline_hash = Some(disk::hash(b"saved"));
        assert_eq!(classify(&rec), Disposition::RestoreAsCopy);
        fs::remove_file(&file).unwrap();
        assert_eq!(classify(&rec), Disposition::RestoreAsCopy);
        assert_eq!(classify(&record(None, "draft", 1)), Disposition::RestoreUntitled);
    }

    // C5: save-as to B already landed → copy, and A is not touched.
    #[test]
    fn c5_landed_save_as_restores_as_copy() {
        let dir = tempfile::tempdir().unwrap();
        let store = RecoveryStore::open(dir.path()).unwrap();
        let (a, b) = (dir.path().join("a.md"), dir.path().join("b.md"));
        fs::write(&a, "original").unwrap();
        fs::write(&b, "edits").unwrap();
        let mut rec = record(Some(&a), "edits", 4);
        rec.baseline_hash = Some(disk::hash(b"original"));
        rec.saving_as = Some(b.to_string_lossy().into_owned());
        store.write(&rec).unwrap();
        let entries = store.take().unwrap();
        assert_eq!(entries[0].disposition, Disposition::RestoreAsCopy);
        assert_eq!(fs::read_to_string(&a).unwrap(), "original");
    }

    // C6: a newer record on disk is not deleted by an older version.
    #[test]
    fn c6_newer_record_survives_delete() {
        let dir = tempfile::tempdir().unwrap();
        let store = RecoveryStore::open(dir.path()).unwrap();
        store.write(&record(None, "v7", 7)).unwrap();
        store.delete(DOC, 6).unwrap();
        assert!(store.record_path(DOC).exists());
        store.delete(DOC, 7).unwrap();
        assert!(!store.record_path(DOC).exists());
        store.delete(DOC, 8).unwrap();
    }

    #[test]
    fn doc_id_must_be_a_uuid() {
        let dir = tempfile::tempdir().unwrap();
        let store = RecoveryStore::open(dir.path()).unwrap();
        let mut rec = record(None, "x", 1);
        rec.doc_id = "../../evil".into();
        assert_eq!(store.write(&rec).unwrap_err().code, "invalid-argument");
    }

    #[test]
    fn draft_names_are_cleaned() {
        assert_eq!(clean_name("a/b:c?"), "abc");
        assert_eq!(clean_name("  "), "Untitled");
        assert_eq!(clean_name("x".repeat(80).as_str()).len(), 60);
    }
}
