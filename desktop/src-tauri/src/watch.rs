//! `watch` / `unwatch`: tell a window when a file it shows changes on disk. The parent folder is
//! watched, because saving by atomic replace (ours and most editors') swaps the file itself.

use crate::disk;
use crate::error::{AppError, AppResult};
use crate::pathkey;
use notify::{RecommendedWatcher, RecursiveMode, Watcher as _};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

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

impl Watcher {
    /// `notify(window, change)` runs on the watcher's thread.
    pub fn new(notify: impl Fn(&str, FileChanged) + Send + 'static) -> notify::Result<Self> {
        let subscriptions: Arc<Mutex<Vec<Subscription>>> = Arc::default();
        let subs = subscriptions.clone();
        let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            let event = match event {
                Ok(event) if !event.kind.is_access() => event,
                Ok(_) => return,
                Err(err) => return eprintln!("MD Lite CN: file watcher: {err}"),
            };
            let hits: Vec<Subscription> = subs.lock().expect("watch").iter().filter(|s| event.paths.contains(&s.file)).cloned().collect();
            for sub in hits {
                match disk::stat(Path::new(&sub.path)) {
                    Ok(baseline) => notify(&sub.window, FileChanged { path: sub.path.clone(), baseline }),
                    Err(err) => eprintln!("MD Lite CN: {}: {err}", sub.path),
                }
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
