//! The write services behind the commands, without Tauri: startup with the data directory lock,
//! file ownership plus disk access, recovery, and the shared store.

use crate::disk::{self, Baseline, Expected, Format, KeyLocks, Known, ReadResult};
use crate::error::{AppError, AppResult};
use crate::history::History;
use crate::lifecycle::SessionSink;
use crate::pathkey;
use crate::recovery::{RecoveryEntry, RecoveryStore};
use crate::registry::{ClaimResult, Registry, SaveAsSlot};
use crate::session::SessionData;
use crate::store::{self, Recent, SharedStore};
use serde::Serialize;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// Held for the life of the process: `<appData>/lock`, exclusive.
pub struct DataLock(#[allow(dead_code)] File);

pub fn lock_data_dir(dir: &Path) -> AppResult<DataLock> {
    fs::create_dir_all(dir).map_err(|e| AppError::io_at(e, dir.display()))?;
    let path = dir.join("lock");
    let file = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(&path).map_err(|e| AppError::io_at(e, path.display()))?;
    match file.try_lock() {
        Ok(()) => Ok(DataLock(file)),
        Err(TryLockError::WouldBlock) => Err(AppError::new("locked", format!("{} is held by another DocDazi process", path.display()))),
        Err(TryLockError::Error(err)) => Err(AppError::io_at(err, path.display())),
    }
}

/// What the app kept while it was called MD Lite CN, in a folder beside the present one. The first
/// start under the new name copies it; the old folder stays as it was.
pub fn adopt_old_data(dir: &Path) -> AppResult<()> {
    let old = dir.with_file_name("io.github.eiaao.mdlite");
    if dir.exists() || !old.exists() {
        return Ok(());
    }
    // Held while copying, so MD Lite CN cannot change it; one that is running still has drafts to save.
    let _held = lock_data_dir(&old).map_err(|err| match err.code {
        "locked" => AppError::new("locked", "请先退出 MD Lite CN，再启动文档搭子，这样才能带过设置和标签页。\nQuit MD Lite CN first, so that its settings and tabs can come along."),
        _ => err,
    })?;
    // Under another name until it is complete: a copy cut short starts over.
    let partial = dir.with_extension("partial");
    let copied = || -> io::Result<()> {
        if partial.exists() {
            fs::remove_dir_all(&partial)?;
        }
        copy_folder(&old, &partial)?;
        fs::rename(&partial, dir)
    };
    copied().map_err(|e| AppError::io_at(e, old.display()))
}

fn copy_folder(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_folder(&entry.path(), &target)?;
        } else if entry.file_name() != "lock" {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

pub struct Started {
    pub lock: DataLock,
    pub services: Services,
    pub session: SessionData,
    pub recovery: Vec<RecoveryEntry>,
}

/// Takes the lock first; nothing else in the data directory is touched without it.
pub fn start(dir: &Path) -> AppResult<Started> {
    let lock = lock_data_dir(dir)?;
    let services = Services::open(dir).map_err(|e| AppError::io_at(e, dir.display()))?;
    let session = store::load_json(&dir.join("session.json")).map_err(|e| AppError::io_at(e, "session.json"))?;
    let recovery = services.recovery.take().map_err(|e| AppError::io_at(e, "recovery"))?;
    Ok(Started { lock, services, session, recovery })
}

pub struct FileSink(pub PathBuf);

impl SessionSink for FileSink {
    fn write(&mut self, data: &SessionData) -> io::Result<()> {
        store::save_json(&self.0, data)
    }
}

#[derive(Debug, Serialize)]
pub struct SaveAsResult {
    pub key: String,
    pub baseline: Baseline,
}

pub struct Services {
    pub registry: Registry,
    locks: KeyLocks,
    pub recovery: RecoveryStore,
    pub store: SharedStore,
    pub history: History,
}

impl Services {
    pub fn open(dir: &Path) -> io::Result<Self> {
        Ok(Services { registry: Registry::default(), locks: KeyLocks::default(), recovery: RecoveryStore::open(dir)?, store: SharedStore::open(dir)?, history: History::open(dir) })
    }

    pub fn claim_open(&self, path: &str, window: &str, tab: &str, request: &str) -> AppResult<ClaimResult> {
        Ok(self.registry.claim_open(&pathkey::resolve(path)?, window, tab, request))
    }

    pub fn read_document(&self, path: &str, known: Option<&Known>) -> AppResult<ReadResult> {
        let file = pathkey::resolve(path)?;
        let lock = self.locks.get(&file.key);
        let _guard = lock.lock().expect("path lock");
        disk::read_document(&file.path, known)
    }

    pub fn read_text(&self, path: &str) -> AppResult<String> {
        let file = pathkey::resolve(path)?;
        let lock = self.locks.get(&file.key);
        let _guard = lock.lock().expect("path lock");
        disk::read_text(&file.path)
    }

    /// Writes the file, then keeps the text it replaced as an earlier version. A version that cannot
    /// be kept does not undo a save that went well.
    fn write_keeping(&self, file: &pathkey::Resolved, text: &str, format: Format, expected: &Expected) -> AppResult<Baseline> {
        let now = SystemTime::now();
        let report = |err: AppError| eprintln!("DocDazi: no version kept of {}: {err}", file.path.display());
        let replaced = match self.history.due(&file.key, now) {
            // A new file, or one that is not text, has nothing to keep.
            Ok(true) => disk::read_document(&file.path, None).ok().map(|read| read.text).filter(|old| old != text),
            Ok(false) => None,
            Err(err) => {
                report(err.into());
                None
            }
        };
        let baseline = disk::write_document(&file.path, text, format, expected)?;
        if let Some(old) = replaced {
            self.history.keep(&file.key, &old, now).unwrap_or_else(report);
        }
        Ok(baseline)
    }

    pub fn write_document(&self, path: &str, text: &str, format: impl Into<Format>, expected: &Expected) -> AppResult<Baseline> {
        let file = pathkey::resolve(path)?;
        let lock = self.locks.get(&file.key);
        let _guard = lock.lock().expect("path lock");
        let baseline = self.write_keeping(&file, text, format.into(), expected)?;
        self.registry.refresh_id(&file.key, baseline.file_id.clone());
        Ok(baseline)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn save_as(
        &self,
        from_key: Option<&str>,
        path: &str,
        window: &str,
        tab: &str,
        text: &str,
        format: impl Into<Format>,
        expected: &Expected,
    ) -> AppResult<SaveAsResult> {
        let file = pathkey::resolve(path)?;
        let slot = self.registry.begin_save_as(&file, from_key, window, tab)?;
        let written = {
            let lock = self.locks.get(&file.key);
            let _guard = lock.lock().expect("path lock");
            self.write_keeping(&file, text, format.into(), expected)
        };
        match (slot, written) {
            (SaveAsSlot::Reserved { key }, Ok(baseline)) => {
                self.registry.finish_save_as(&key, from_key, window, tab, Some(baseline.file_id.clone()));
                Ok(SaveAsResult { key, baseline })
            }
            (SaveAsSlot::Own { key }, Ok(baseline)) => {
                self.registry.refresh_id(&key, baseline.file_id.clone());
                Ok(SaveAsResult { key, baseline })
            }
            (SaveAsSlot::Reserved { key }, Err(err)) => {
                self.registry.abort_save_as(&key, window, tab);
                Err(err)
            }
            (SaveAsSlot::Own { .. }, Err(err)) => Err(err),
        }
    }

    pub fn stat_document(&self, path: &str) -> AppResult<Option<Baseline>> {
        disk::stat(&pathkey::normalize(path)?)
    }

    /// Writes the draft to Recovered and adds it to the recent files.
    pub fn preserve_draft(&self, doc_id: &str, suggested_name: &str, text: &str, now: chrono::NaiveDateTime) -> AppResult<(String, Recent)> {
        let path = self.recovery.preserve_draft(doc_id, suggested_name, text, now)?;
        let path = path.to_string_lossy().into_owned();
        let recent = self.store.add_recent(&path).map_err(|e| AppError::io_at(e, "recent.json"))?;
        Ok((path, recent))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::disk::LineEnding;
    use crate::lifecycle::Coordinator;
    use crate::session::{tests::snapshot, Debouncer, SESSION_DELAY};
    use std::sync::{Arc, Mutex};

    fn p(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    // W7: two writes to one path at once → one after the other, the later one wins, no half file.
    #[test]
    fn w7_concurrent_writes_are_serialized() {
        let dir = tempfile::tempdir().unwrap();
        let services = Arc::new(Services::open(&dir.path().join("data")).unwrap());
        let target = dir.path().join("w.md");
        let (first, second) = ("a".repeat(3_000_000), "b".repeat(3_000_000));
        let t1 = {
            let (services, target, text) = (services.clone(), p(&target), first.clone());
            std::thread::spawn(move || services.write_document(&target, &text, LineEnding::Lf, &Expected::Any).unwrap())
        };
        std::thread::sleep(std::time::Duration::from_millis(5));
        let t2 = {
            let (services, target, text) = (services.clone(), p(&target), second.clone());
            std::thread::spawn(move || services.write_document(&target, &text, LineEnding::Lf, &Expected::Any).unwrap())
        };
        let (b1, b2) = (t1.join().unwrap(), t2.join().unwrap());
        assert_eq!(fs::read_to_string(&target).unwrap(), second);
        assert_ne!(b1.file_id, b2.file_id);
        let leftovers: Vec<_> = fs::read_dir(dir.path()).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().ends_with(".docdazi-tmp")).collect();
        assert!(leftovers.is_empty());

        // While the key's lock is held (an earlier write in progress), a write waits for it.
        let key = pathkey::resolve(&p(&target)).unwrap().key;
        let lock = services.locks.get(&key);
        let guard = lock.lock().unwrap();
        let waiting = {
            let (services, target) = (services.clone(), p(&target));
            std::thread::spawn(move || services.write_document(&target, "third", LineEnding::Lf, &Expected::Any).unwrap())
        };
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert_eq!(fs::read_to_string(&target).unwrap(), second, "the write ran without the key's lock");
        drop(guard);
        waiting.join().unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "third");
    }

    // 3.4: a save keeps the text it replaces, once every few minutes; a refused one keeps nothing.
    #[test]
    fn saves_keep_earlier_versions() {
        let dir = tempfile::tempdir().unwrap();
        let services = Services::open(&dir.path().join("data")).unwrap();
        let path = p(&dir.path().join("a.md"));
        let versions = || services.history.versions(&pathkey::resolve(&path).unwrap().key).unwrap();
        services.write_document(&path, "first", LineEnding::Lf, &Expected::Absent).unwrap();
        services.write_document(&path, "x", LineEnding::Lf, &Expected::Absent).unwrap_err();
        assert!(versions().is_empty());
        services.write_document(&path, "second", LineEnding::Lf, &Expected::Any).unwrap();
        services.write_document(&path, "third", LineEnding::Lf, &Expected::Any).unwrap();
        let kept = versions();
        assert_eq!(kept.len(), 1);
        assert_eq!(services.history.text(&pathkey::resolve(&path).unwrap().key, kept[0].time).unwrap(), "first");
    }

    // O3 end to end: save-as onto a path that is being opened is busy; a landed save-as frees the old key.
    #[test]
    fn o3_save_as_through_services() {
        let dir = tempfile::tempdir().unwrap();
        let services = Services::open(&dir.path().join("data")).unwrap();
        let (a, b) = (p(&dir.path().join("a.md")), p(&dir.path().join("b.md")));
        fs::write(&a, "A").unwrap();
        let ClaimResult::Claimed { key: a_key } = services.claim_open(&a, "doc-1", "t1", "r1").unwrap() else { panic!() };
        services.registry.commit_open(&a_key, "r1").unwrap();

        let ClaimResult::Claimed { .. } = services.claim_open(&b, "doc-2", "t2", "r2").unwrap() else { panic!() };
        let err = services.save_as(Some(&a_key), &b, "doc-1", "t1", "x", LineEnding::Lf, &Expected::Absent).unwrap_err();
        assert_eq!(err.code, "busy");
        assert!(!Path::new(&b).exists());

        let c = p(&dir.path().join("c.md"));
        let saved = services.save_as(Some(&a_key), &c, "doc-1", "t1", "x", LineEnding::Lf, &Expected::Absent).unwrap();
        assert!(matches!(services.claim_open(&a, "doc-3", "t3", "r3").unwrap(), ClaimResult::Claimed { .. }));
        assert!(matches!(services.claim_open(&c, "doc-3", "t3", "r4").unwrap(), ClaimResult::Owned { .. }));
        // Saving again after the replace still finds the owner (the key does not change).
        services.write_document(&c, "y", LineEnding::Lf, &Expected::Baseline(saved.baseline)).unwrap();
        assert!(matches!(services.claim_open(&c, "doc-3", "t3", "r5").unwrap(), ClaimResult::Owned { .. }));

        // A failed save-as takes its reservation back.
        let d = p(&dir.path().join("d.md"));
        fs::write(&d, "exists").unwrap();
        let err = services.save_as(Some(&saved.key), &d, "doc-1", "t1", "x", LineEnding::Lf, &Expected::Absent).unwrap_err();
        assert_eq!(err.code, "conflict");
        assert!(matches!(services.claim_open(&d, "doc-3", "t3", "r6").unwrap(), ClaimResult::Claimed { .. }));
    }

    // C7: two drafts with the same name in the same second → two files, both in the recent list.
    #[test]
    fn c7_same_name_same_second_drafts() {
        let dir = tempfile::tempdir().unwrap();
        let services = Services::open(dir.path()).unwrap();
        let now = chrono::NaiveDate::from_ymd_opt(2026, 12, 21).unwrap().and_hms_opt(10, 30, 5).unwrap();
        let (one, _) = services.preserve_draft("11111111-0000-4000-8000-000000000000", "Note", "first", now).unwrap();
        let (two, recent) = services.preserve_draft("22222222-0000-4000-8000-000000000000", "Note", "second", now).unwrap();
        assert_ne!(one, two);
        assert!(one.ends_with("Note 2026-12-21 10-30-05 11111111.md"), "{one}");
        assert_eq!(fs::read_to_string(&one).unwrap(), "first");
        assert_eq!(fs::read_to_string(&two).unwrap(), "second");
        assert_eq!(recent.files, [two.clone(), one.clone()]);
        // Even the same document twice in one second gets a second file.
        let (three, _) = services.preserve_draft("22222222-0000-4000-8000-000000000000", "Note", "third", now).unwrap();
        assert!(three.ends_with("22222222 2.md"), "{three}");
    }

    // B1: with the data directory locked, a second start initializes nothing.
    #[test]
    fn b1_locked_data_dir_starts_no_services() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let first = start(&data).unwrap();
        let before: Vec<_> = fs::read_dir(&data).unwrap().map(|e| e.unwrap().file_name()).collect();
        let err = start(&data).err().expect("second start must fail");
        assert_eq!(err.code, "locked");
        let after: Vec<_> = fs::read_dir(&data).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(before, after);

        let empty = dir.path().join("fresh");
        let held = lock_data_dir(&empty).unwrap();
        assert!(start(&empty).is_err());
        let names: Vec<_> = fs::read_dir(&empty).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["lock"], "no recovery folder, session or prefs written");
        drop(held);
        drop(first);
        assert!(start(&empty).is_ok(), "lock is released with its holder");
    }

    // The first start under the new name takes the old data along, once, and leaves it where it was.
    #[test]
    fn old_data_is_copied_once() {
        let dir = tempfile::tempdir().unwrap();
        let (old, new) = (dir.path().join("io.github.eiaao.mdlite"), dir.path().join("io.github.eiaao.docdazi"));
        adopt_old_data(&new).unwrap();
        assert!(!new.exists(), "nothing to take along");

        fs::create_dir_all(old.join("history/a")).unwrap();
        fs::write(old.join("prefs.json"), "old").unwrap();
        fs::write(old.join("history/a/1"), "text").unwrap();
        let running = lock_data_dir(&old).unwrap();
        assert_eq!(adopt_old_data(&new).unwrap_err().code, "locked");
        assert!(!new.exists());
        drop(running);

        // Left by a copy that was cut short.
        fs::create_dir(new.with_extension("partial")).unwrap();
        fs::write(new.with_extension("partial").join("stale"), "").unwrap();
        adopt_old_data(&new).unwrap();
        assert_eq!(fs::read_to_string(new.join("history/a/1")).unwrap(), "text");
        assert!(!new.join("stale").exists() && !new.join("lock").exists());
        assert_eq!(fs::read_to_string(old.join("prefs.json")).unwrap(), "old");

        fs::write(new.join("prefs.json"), "new").unwrap();
        adopt_old_data(&new).unwrap();
        assert_eq!(fs::read_to_string(new.join("prefs.json")).unwrap(), "new");
    }

    // S4: a layout change reaches session.json about 1.5 s later, without quitting.
    #[test]
    fn s4_layout_written_after_debounce() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("session.json");
        let coordinator = Arc::new(Mutex::new(Coordinator::new(FileSink(file.clone()), SessionData::default(), Vec::new())));
        coordinator.lock().unwrap().window_created("doc-1");
        let job = coordinator.clone();
        let debouncer = Debouncer::spawn(SESSION_DELAY, move || job.lock().unwrap().flush_session().unwrap());
        let effects = coordinator.lock().unwrap().report_layout("doc-1", 1, snapshot(&[("t", Some("/a.md"))]));
        assert!(!effects.is_empty());
        debouncer.poke();
        std::thread::sleep(SESSION_DELAY / 2);
        assert!(!file.exists(), "not before the delay");
        std::thread::sleep(SESSION_DELAY);
        let written: SessionData = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(written.windows[0].snapshot.panes[0].tabs[0].path.as_deref(), Some("/a.md"));
    }
}
