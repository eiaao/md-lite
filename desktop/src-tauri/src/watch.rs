//! `watch` / `unwatch`: tell a window when a file it shows changes on disk. The parent folder is
//! watched, because saving by atomic replace (ours and most editors') swaps the file itself.
//! Events that come close together are reported once. Logs are also polled: Windows does not
//! report what a program appends to a file it keeps open until it closes it.

use crate::disk;
use crate::error::{AppError, AppResult};
use crate::pathkey;
use notify::{RecommendedWatcher, RecursiveMode, Watcher as _};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::fs;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

const SETTLE: Duration = Duration::from_millis(100);
const LOG_POLL: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Serialize)]
pub struct FileChanged {
    pub path: String,
    pub baseline: Option<disk::Baseline>,
}

#[derive(Clone)]
struct Subscription {
    /// Canonical parent + name, compared with event paths.
    file: PathBuf,
    path: String,
    window: String,
}

pub struct Watcher {
    watcher: Mutex<RecommendedWatcher>,
    folders: Mutex<HashMap<PathBuf, usize>>,
    subscriptions: Arc<Mutex<Vec<Subscription>>>,
}

/// Size and time as an open handle sees them; the folder's listing lags behind for open files.
fn stamp(path: &str) -> Option<(u64, SystemTime)> {
    let meta = fs::File::open(path).and_then(|file| file.metadata()).ok()?;
    Some((meta.len(), meta.modified().ok()?))
}

/// Runs until the watcher is dropped.
fn report(changes: &mpsc::Receiver<Subscription>, subscriptions: &Mutex<Vec<Subscription>>, notify: impl Fn(&str, FileChanged)) {
    let mut logs: HashMap<String, Option<(u64, SystemTime)>> = HashMap::new();
    let mut next_poll = Instant::now() + LOG_POLL;
    loop {
        let mut due = Vec::new();
        match changes.recv_timeout(next_poll.saturating_duration_since(Instant::now())) {
            Ok(first) => {
                std::thread::sleep(SETTLE);
                due.push(first);
                due.extend(changes.try_iter());
            }
            Err(RecvTimeoutError::Disconnected) => return,
            Err(RecvTimeoutError::Timeout) => {
                next_poll = Instant::now() + LOG_POLL;
                let open: Vec<_> = subscriptions.lock().expect("watch").iter().filter(|s| disk::is_log(Path::new(&s.path))).cloned().collect();
                logs.retain(|path, _| open.iter().any(|s| s.path == *path));
                let now: HashMap<_, _> = open.iter().map(|s| (s.path.clone(), stamp(&s.path))).collect();
                // A log seen for the first time counts too: it may have grown since it was read.
                due.extend(open.into_iter().filter(|s| logs.get(&s.path) != Some(&now[&s.path])));
                logs.extend(now);
            }
        }
        let mut told: Vec<(String, String)> = Vec::new();
        for sub in due {
            let id = (sub.path.clone(), sub.window.clone());
            if told.contains(&id) {
                continue;
            }
            told.push(id);
            match disk::stat(Path::new(&sub.path)) {
                Ok(baseline) => notify(&sub.window, FileChanged { path: sub.path.clone(), baseline }),
                Err(err) => eprintln!("MD Lite CN: {}: {err}", sub.path),
            }
        }
    }
}

impl Watcher {
    /// `notify(window, change)` runs on a thread of its own.
    pub fn new(notify: impl Fn(&str, FileChanged) + Send + 'static) -> notify::Result<Self> {
        let subscriptions: Arc<Mutex<Vec<Subscription>>> = Arc::default();
        let subs = subscriptions.clone();
        let (changed, changes) = mpsc::channel::<Subscription>();
        let polled = subscriptions.clone();
        std::thread::spawn(move || report(&changes, &polled, notify));
        let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            let event = match event {
                Ok(event) if !event.kind.is_access() => event,
                Ok(_) => return,
                Err(err) => return eprintln!("MD Lite CN: file watcher: {err}"),
            };
            let hits: Vec<Subscription> = subs.lock().expect("watch").iter().filter(|s| event.paths.contains(&s.file)).cloned().collect();
            for sub in hits {
                // Fails only when the reporting thread is gone, which ends with the watcher.
                let _ = changed.send(sub);
            }
        })?;
        Ok(Watcher { watcher: Mutex::new(watcher), folders: Mutex::default(), subscriptions })
    }

    /// The file events will name, and its folder. A symbolic link is followed: the file it points
    /// to is the one other programs change.
    fn located(path: &str) -> AppResult<(PathBuf, PathBuf)> {
        let path = pathkey::normalize(path)?;
        if let Ok(real) = std::fs::canonicalize(&path) {
            if let Some(folder) = real.parent() {
                return Ok((real.clone(), folder.to_path_buf()));
            }
        }
        let name = path.file_name().ok_or_else(|| AppError::invalid(format!("not a file path: {}", path.display())))?;
        let parent = path.parent().ok_or_else(|| AppError::invalid(format!("not a file path: {}", path.display())))?;
        let folder = std::fs::canonicalize(parent).map_err(|e| AppError::io_at(e, parent.display()))?;
        Ok((folder.join(name), folder))
    }

    pub fn watch(&self, path: &str, window: &str) -> AppResult<()> {
        let (file, folder) = Self::located(path)?;
        let mut folders = self.folders.lock().expect("watch");
        if !folders.contains_key(&folder) {
            self.watcher
                .lock()
                .expect("watch")
                .watch(&folder, RecursiveMode::NonRecursive)
                .map_err(|e| AppError::new("io", format!("{}: {e}", folder.display())))?;
        }
        *folders.entry(folder).or_default() += 1;
        self.subscriptions.lock().expect("watch").push(Subscription { file, path: path.to_string(), window: window.to_string() });
        Ok(())
    }

    /// Looks the subscription up by the path it was made with: the folder may be gone by now.
    pub fn unwatch(&self, path: &str, window: &str) -> AppResult<()> {
        let mut subs = self.subscriptions.lock().expect("watch");
        if let Some(i) = subs.iter().position(|s| s.path == path && s.window == window) {
            let sub = subs.remove(i);
            drop(subs);
            self.drop_folder(&sub.file);
        }
        Ok(())
    }

    pub fn remove_window(&self, window: &str) {
        let removed: Vec<Subscription> = {
            let mut subs = self.subscriptions.lock().expect("watch");
            let (gone, kept) = subs.drain(..).partition(|s| s.window == window);
            *subs = kept;
            gone
        };
        removed.iter().for_each(|s| self.drop_folder(&s.file));
    }

    fn drop_folder(&self, file: &Path) {
        let Some(folder) = file.parent() else { return };
        let mut folders = self.folders.lock().expect("watch");
        if let Some(count) = folders.get_mut(folder) {
            *count -= 1;
            if *count == 0 {
                folders.remove(folder);
                if let Err(err) = self.watcher.lock().expect("watch").unwatch(folder) {
                    eprintln!("MD Lite CN: unwatch {}: {err}", folder.display());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_link_is_watched_where_its_file_lives() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("x")).unwrap();
        std::fs::create_dir(dir.path().join("y")).unwrap();
        let real = dir.path().join("y/real.md");
        std::fs::write(&real, "a").unwrap();
        let link = dir.path().join("x/link.md");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let (file, folder) = Watcher::located(&link.to_string_lossy()).unwrap();
        assert_eq!(file, std::fs::canonicalize(&real).unwrap());
        assert_eq!(folder, std::fs::canonicalize(dir.path().join("y")).unwrap());
    }

    // 1.6: lines appended by a program that keeps the log open are reported, many at once as few.
    #[test]
    fn a_log_kept_open_by_its_writer_is_followed() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("server.log");
        let mut log = std::fs::File::create(&path).unwrap();
        let (tx, rx) = mpsc::channel();
        let watcher = Watcher::new(move |_, change| tx.send(change.baseline.unwrap().size).unwrap()).unwrap();
        watcher.watch(&path.to_string_lossy(), "doc-a").unwrap();
        for _ in 0..50 {
            log.write_all(b"line\n").unwrap();
        }
        log.flush().unwrap();
        let mut reports = 0;
        while rx.recv_timeout(Duration::from_secs(5)).expect("the appended lines are reported") < 250 {
            reports += 1;
        }
        assert!(reports < 5, "{reports} reports for one burst");
    }

    #[test]
    fn unwatch_after_the_folder_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("sub");
        std::fs::create_dir(&folder).unwrap();
        let path = folder.join("a.md").to_string_lossy().into_owned();
        let watcher = Watcher::new(|_, _| {}).unwrap();
        watcher.watch(&path, "doc-a").unwrap();
        std::fs::remove_dir_all(&folder).unwrap();
        watcher.unwatch(&path, "doc-a").unwrap();
        assert!(watcher.subscriptions.lock().unwrap().is_empty());
        assert!(watcher.folders.lock().unwrap().is_empty());
    }
}
