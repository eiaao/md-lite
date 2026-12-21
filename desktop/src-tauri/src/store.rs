//! Preferences, recent files and reading positions, shared by all windows (contract section 4).
//! Each change is an operation on the current value, so windows never overwrite each other.

use crate::disk::atomic_replace;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const RECENT_LIMIT: usize = 12; // AppPreferences.addRecent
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
    atomic_replace(path, &bytes, || Ok(()))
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
}

#[derive(Default, Serialize, Deserialize)]
struct Positions(Vec<(String, f64)>);

pub struct SharedStore {
    dir: PathBuf,
    prefs: Mutex<Prefs>,
    recent: Mutex<Recent>,
    positions: Mutex<Positions>,
}

impl SharedStore {
    pub fn open(dir: &Path) -> io::Result<Self> {
        Ok(SharedStore {
            dir: dir.to_path_buf(),
            prefs: Mutex::new(load_json(&dir.join("prefs.json"))?),
            recent: Mutex::new(load_json(&dir.join("recent.json"))?),
            positions: Mutex::new(load_json(&dir.join("positions.json"))?),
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

    pub fn add_recent(&self, path: &str) -> io::Result<Recent> {
        let mut recent = self.recent.lock().expect("recent");
        let mut next = recent.clone();
        next.files.retain(|p| p != path);
        next.files.insert(0, path.to_string());
        next.files.truncate(RECENT_LIMIT);
        next.rev += 1;
        save_json(&self.dir.join("recent.json"), &next)?;
        *recent = next.clone();
        Ok(next)
    }

    pub fn remember_position(&self, path: &str, offset: f64) -> io::Result<()> {
        let mut positions = self.positions.lock().expect("positions");
        positions.0.retain(|(p, _)| p != path);
        positions.0.push((path.to_string(), offset));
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
    fn corrupt_file_is_moved_aside() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("prefs.json"), "{not json").unwrap();
        let store = SharedStore::open(dir.path()).unwrap();
        assert_eq!(store.prefs(), Prefs::default());
        assert!(dir.path().join("prefs.json.corrupt").exists());
    }
}
