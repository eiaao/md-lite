//! Preferences, recent files and reading positions, shared by all windows (contract section 4).
//! Each change is an operation on the current value, so windows never overwrite each other.

use crate::disk::atomic_replace;
use crate::session::Snapshot;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const RECENT_LIMIT: usize = 12; // AppPreferences.addRecent
const RECENT_FOLDERS: usize = 10;
const POSITION_LIMIT: usize = 500;

/// Reads a JSON file; a missing file is the default value. A file that does not parse is moved
/// aside to `<name>.corrupt` and the default is used, so one bad file does not block startup.
pub fn load_json<T: DeserializeOwned + Default>(path: &Path) -> io::Result<T> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(T::default()),
        Err(err) => return Err(err),
    };
    match serde_json::from_slice(&bytes) {
        Ok(value) => Ok(value),
        Err(err) => {
            let aside = path.with_extension("json.corrupt");
            eprintln!("MD Lite CN: {} does not parse ({err}); moved to {}", path.display(), aside.display());
            std::fs::rename(path, &aside)?;
            Ok(T::default())
        }
    }
}

pub fn save_json<T: Serialize>(path: &Path, value: &T) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(value).map_err(io::Error::other)?;
    atomic_replace(path, &bytes[..], || Ok(()))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Prefs {
    pub rev: u64,
    pub values: Map<String, Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Recent {
    pub rev: u64,
    pub files: Vec<String>,
    /// Working folders, newest first.
    #[serde(default)]
    pub folders: Vec<String>,
    /// Files the user marked, in the order they were added.
    #[serde(default)]
    pub favorites: Vec<String>,
}

/// The same folder may be spelled with another case where names ignore it.
pub fn same_folder(a: &str, b: &str) -> bool {
    if cfg!(windows) { a.to_lowercase() == b.to_lowercase() } else { a == b }
}

#[derive(Default, Serialize, Deserialize)]
struct Positions(Vec<(String, f64)>);

pub struct SharedStore {
    dir: PathBuf,
    prefs: Mutex<Prefs>,
    recent: Mutex<Recent>,
    positions: Mutex<Positions>,
    /// The tabs each recent folder had when a window last left it.
    folder_tabs: Mutex<HashMap<String, Snapshot>>,
}

impl SharedStore {
    pub fn open(dir: &Path) -> io::Result<Self> {
        Ok(SharedStore {
            dir: dir.to_path_buf(),
            prefs: Mutex::new(load_json(&dir.join("prefs.json"))?),
            recent: Mutex::new(load_json(&dir.join("recent.json"))?),
            positions: Mutex::new(load_json(&dir.join("positions.json"))?),
            folder_tabs: Mutex::new(load_json(&dir.join("folders.json"))?),
        })
    }

    pub fn prefs(&self) -> Prefs {
        self.prefs.lock().expect("prefs").clone()
    }

    /// Sets each key in `patch`; a `null` value removes the key.
    pub fn update_prefs(&self, patch: Map<String, Value>) -> io::Result<Prefs> {
        let mut prefs = self.prefs.lock().expect("prefs");
        let mut next = prefs.clone();
        for (key, value) in patch {
            if value.is_null() {
                next.values.remove(&key);
            } else {
                next.values.insert(key, value);
            }
        }
        next.rev += 1;
        save_json(&self.dir.join("prefs.json"), &next)?;
        *prefs = next.clone();
        Ok(next)
    }

    pub fn recent(&self) -> Recent {
        self.recent.lock().expect("recent").clone()
    }

    fn update_recent(&self, change: impl FnOnce(&mut Recent)) -> io::Result<Recent> {
        let mut recent = self.recent.lock().expect("recent");
        let mut next = recent.clone();
        change(&mut next);
        next.rev += 1;
        save_json(&self.dir.join("recent.json"), &next)?;
        *recent = next.clone();
        Ok(next)
    }

    pub fn add_recent(&self, path: &str) -> io::Result<Recent> {
        self.update_recent(|recent| {
            recent.files.retain(|p| p != path);
            recent.files.insert(0, path.to_string());
            recent.files.truncate(RECENT_LIMIT);
        })
    }

    pub fn remove_recent(&self, path: &str) -> io::Result<Recent> {
        self.update_recent(|recent| recent.files.retain(|p| p != path))
    }

    pub fn clear_recent(&self) -> io::Result<Recent> {
        self.update_recent(|recent| recent.files.clear())
    }

    pub fn toggle_favorite(&self, path: &str) -> io::Result<Recent> {
        self.update_recent(|recent| {
            let before = recent.favorites.len();
            recent.favorites.retain(|p| p != path);
            if recent.favorites.len() == before {
                recent.favorites.push(path.to_string());
            }
        })
    }

    pub fn add_recent_folder(&self, path: &str) -> io::Result<Recent> {
        self.update_recent(|recent| {
            recent.folders.retain(|p| !same_folder(p, path));
            recent.folders.insert(0, path.to_string());
            recent.folders.truncate(RECENT_FOLDERS);
        })
    }

    pub fn remove_recent_folder(&self, path: &str) -> io::Result<Recent> {
        self.update_recent(|recent| recent.folders.retain(|p| !same_folder(p, path)))
    }

    pub fn clear_recent_folders(&self) -> io::Result<Recent> {
        self.update_recent(|recent| recent.folders.clear())
    }

    fn is_recent_folder(&self, path: &str) -> bool {
        self.recent.lock().expect("recent").folders.iter().any(|p| same_folder(p, path))
    }

    /// Keeps the tabs of a folder a window is leaving, and forgets folders that left the recent list.
    pub fn remember_folder_tabs(&self, path: &str, tabs: Snapshot) -> io::Result<()> {
        let mut stored = self.folder_tabs.lock().expect("folder tabs");
        let mut next = stored.clone();
        next.retain(|p, _| !same_folder(p, path) && self.is_recent_folder(p));
        if self.is_recent_folder(path) {
            next.insert(path.to_string(), tabs);
        }
        save_json(&self.dir.join("folders.json"), &next)?;
        *stored = next;
        Ok(())
    }

    /// Only a folder in the recent list answers: one removed from it opens clean next time.
    pub fn folder_tabs(&self, path: &str) -> Option<Snapshot> {
        if !self.is_recent_folder(path) {
            return None;
        }
        self.folder_tabs.lock().expect("folder tabs").iter().find(|(p, _)| same_folder(p, path)).map(|(_, tabs)| tabs.clone())
    }

    /// The top of a file needs no entry: that is where it opens anyway.
    pub fn remember_position(&self, path: &str, offset: f64) -> io::Result<()> {
        let mut positions = self.positions.lock().expect("positions");
        positions.0.retain(|(p, _)| p != path);
        if offset > 0.0 {
            positions.0.push((path.to_string(), offset));
        }
        let excess = positions.0.len().saturating_sub(POSITION_LIMIT);
        positions.0.drain(..excess);
        save_json(&self.dir.join("positions.json"), &*positions)
    }

    pub fn position(&self, path: &str) -> Option<f64> {
        self.positions.lock().expect("positions").0.iter().find(|(p, _)| p == path).map(|(_, o)| *o)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn patch(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    // S3: two windows alternate updates of different keys → both keys stay, rev rises.
    #[test]
    fn s3_alternating_updates_keep_both_keys() {
        let dir = tempfile::tempdir().unwrap();
        let store = std::sync::Arc::new(SharedStore::open(dir.path()).unwrap());
        let a = {
            let store = store.clone();
            std::thread::spawn(move || (0..20).for_each(|i| drop(store.update_prefs(patch(json!({ "theme": i }))).unwrap())))
        };
        let b = {
            let store = store.clone();
            std::thread::spawn(move || (0..20).for_each(|i| drop(store.update_prefs(patch(json!({ "fontSize": i }))).unwrap())))
        };
        a.join().unwrap();
        b.join().unwrap();
        let prefs = store.prefs();
        assert_eq!(prefs.values["theme"], json!(19));
        assert_eq!(prefs.values["fontSize"], json!(19));
        assert_eq!(prefs.rev, 40);
        let reopened = SharedStore::open(dir.path()).unwrap();
        assert_eq!(reopened.prefs(), prefs);
        assert_eq!(store.update_prefs(patch(json!({ "theme": null }))).unwrap().values.get("theme"), None);
    }

    #[test]
    fn recent_moves_to_front_and_is_capped() {
        let dir = tempfile::tempdir().unwrap();
        let store = SharedStore::open(dir.path()).unwrap();
        for i in 0..15 {
            store.add_recent(&format!("/f{i}.md")).unwrap();
        }
        let recent = store.add_recent("/f5.md").unwrap();
        assert_eq!(recent.files.len(), RECENT_LIMIT);
        assert_eq!(recent.files[0], "/f5.md");
        assert_eq!(recent.files.iter().filter(|f| *f == "/f5.md").count(), 1);
        store.remember_position("/f5.md", 120.0).unwrap();
        assert_eq!(SharedStore::open(dir.path()).unwrap().position("/f5.md"), Some(120.0));
    }

    #[test]
    fn recent_folders_are_newest_first_and_answer_with_their_tabs() {
        let dir = tempfile::tempdir().unwrap();
        // Written before folders were kept.
        std::fs::write(dir.path().join("recent.json"), r#"{ "rev": 3, "files": ["/a.md"] }"#).unwrap();
        let store = SharedStore::open(dir.path()).unwrap();
        for i in 0..12 {
            store.add_recent_folder(&format!("/f{i}")).unwrap();
        }
        let recent = store.add_recent_folder("/f5").unwrap();
        assert_eq!((recent.files.len(), recent.folders.len()), (1, 10));
        assert_eq!(recent.folders[..3], ["/f5", "/f11", "/f10"]);

        let tabs = crate::session::tests::snapshot(&[("t1", Some("/f5/a.md"))]);
        for folder in ["/f5", "/f11", "/elsewhere"] {
            store.remember_folder_tabs(folder, tabs.clone()).unwrap();
        }
        let store = SharedStore::open(dir.path()).unwrap();
        assert_eq!(store.folder_tabs("/f5"), Some(tabs.clone()));
        assert_eq!(store.folder_tabs("/elsewhere"), None);
        store.remove_recent_folder("/f5").unwrap();
        assert_eq!(store.folder_tabs("/f5"), None);
        // Forgotten for good at the next change, also if the folder comes back to the list.
        store.remember_folder_tabs("/f11", tabs.clone()).unwrap();
        store.add_recent_folder("/f5").unwrap();
        assert_eq!(store.folder_tabs("/f5"), None);
        assert!(store.clear_recent_folders().unwrap().folders.is_empty());
        assert_eq!(store.folder_tabs("/f11"), None);
    }

    #[test]
    fn corrupt_file_is_moved_aside() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("prefs.json"), "{not json").unwrap();
        let store = SharedStore::open(dir.path()).unwrap();
        assert_eq!(store.prefs(), Prefs::default());
        assert!(dir.path().join("prefs.json.corrupt").exists());
    }

    #[test]
    fn favorites_toggle_and_recent_files_are_removed() {
        let dir = tempfile::tempdir().unwrap();
        let store = SharedStore::open(dir.path()).unwrap();
        for path in ["a", "b", "c"] {
            store.add_recent(path).unwrap();
            store.toggle_favorite(path).unwrap();
        }
        assert_eq!(store.toggle_favorite("b").unwrap().favorites, ["a", "c"]);
        assert_eq!(store.remove_recent("b").unwrap().files, ["c", "a"]);
        assert!(store.clear_recent().unwrap().files.is_empty());
        assert_eq!(SharedStore::open(dir.path()).unwrap().recent().favorites, ["a", "c"]);
        store.remember_position("a", 7.0).unwrap();
        store.remember_position("a", 0.0).unwrap();
        assert_eq!(store.position("a"), None);
    }
}
