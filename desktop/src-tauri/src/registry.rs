//! Which window and tab own each file (contract section 1). Every check-and-set happens under one
//! lock, so two requests for the same file can never both win.

use crate::error::{AppError, AppResult};
use crate::pathkey::Resolved;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;

#[derive(Debug, Clone, PartialEq, Eq)]
enum Claim {
    Opening { request: String, window: String, tab: String },
    Owned { window: String, tab: String },
    SavingAs { window: String, tab: String },
}

#[derive(Debug)]
struct Entry {
    claim: Claim,
    id: Option<String>,
}

#[derive(Default)]
struct State {
    entries: HashMap<String, Entry>,
    /// File identity → key, to recognize hard links of an entry's file.
    ids: HashMap<String, String>,
}

impl State {
    /// The key of the entry that already covers this file, by key or by identity.
    fn existing(&self, file: &Resolved) -> Option<String> {
        if self.entries.contains_key(&file.key) {
            return Some(file.key.clone());
        }
        let key = self.ids.get(file.id.as_ref()?)?;
        self.entries.contains_key(key).then(|| key.clone())
    }

    fn insert(&mut self, key: &str, id: Option<String>, claim: Claim) {
        if let Some(id) = &id {
            self.ids.insert(id.clone(), key.to_string());
        }
        self.entries.insert(key.to_string(), Entry { claim, id });
    }

    fn remove(&mut self, key: &str) {
        if let Some(Entry { id: Some(id), .. }) = self.entries.remove(key) {
            if self.ids.get(&id).is_some_and(|k| k == key) {
                self.ids.remove(&id);
            }
        }
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum ClaimResult {
    Claimed { key: String },
    #[serde(rename_all = "camelCase")]
    Owned { window_label: String, tab_id: String },
    Busy,
}

/// Where a save-as writes: a new reservation, or the tab's own file again.
#[derive(Debug, PartialEq, Eq)]
pub enum SaveAsSlot {
    Reserved { key: String },
    Own { key: String },
}

#[derive(Default)]
pub struct Registry(Mutex<State>);

impl Registry {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().expect("registry")
    }

    pub fn claim_open(&self, file: &Resolved, window: &str, tab: &str, request: &str) -> ClaimResult {
        let mut state = self.state();
        if let Some(key) = state.existing(file) {
            return match &state.entries[&key].claim {
                Claim::Owned { window, tab } => ClaimResult::Owned { window_label: window.clone(), tab_id: tab.clone() },
                Claim::Opening { .. } | Claim::SavingAs { .. } => ClaimResult::Busy,
            };
        }
        let claim = Claim::Opening { request: request.into(), window: window.into(), tab: tab.into() };
        state.insert(&file.key, file.id.clone(), claim);
        ClaimResult::Claimed { key: file.key.clone() }
    }

    pub fn commit_open(&self, key: &str, request: &str) -> AppResult<()> {
        let mut state = self.state();
        match state.entries.get_mut(key) {
            Some(entry) => match &entry.claim {
                Claim::Opening { request: r, window, tab } if r == request => {
                    entry.claim = Claim::Owned { window: window.clone(), tab: tab.clone() };
                    Ok(())
                }
                _ => Err(AppError::stale(format!("{key} is not being opened by request {request}"))),
            },
            None => Err(AppError::stale(format!("{key} is not being opened by request {request}"))),
        }
    }

    /// Removes only this request's reservation.
    pub fn cancel_open(&self, key: &str, request: &str) {
        let mut state = self.state();
        if matches!(state.entries.get(key), Some(Entry { claim: Claim::Opening { request: r, .. }, .. }) if r == request) {
            state.remove(key);
        }
    }

    /// Releases the key if this window and tab own it; otherwise nothing happens.
    pub fn release(&self, key: &str, window: &str, tab: &str) {
        let mut state = self.state();
        let owner = Claim::Owned { window: window.into(), tab: tab.into() };
        if state.entries.get(key).is_some_and(|e| e.claim == owner) {
            state.remove(key);
        }
    }

    pub fn transfer(&self, key: &str, from: &str, to: &str, tab: &str) -> AppResult<()> {
        let mut state = self.state();
        let owner = Claim::Owned { window: from.into(), tab: tab.into() };
        match state.entries.get_mut(key) {
            Some(entry) if entry.claim == owner => {
                entry.claim = Claim::Owned { window: to.into(), tab: tab.into() };
                Ok(())
            }
            _ => Err(AppError::stale(format!("{key} is not owned by {from}/{tab}"))),
        }
    }

    /// Everything a window held: its files, reservations and save-as targets.
    pub fn release_window(&self, window: &str) {
        let mut state = self.state();
        let keys: Vec<String> = state
            .entries
            .iter()
            .filter(|(_, e)| match &e.claim {
                Claim::Opening { window: w, .. } | Claim::Owned { window: w, .. } | Claim::SavingAs { window: w, .. } => w == window,
            })
            .map(|(k, _)| k.clone())
            .collect();
        keys.iter().for_each(|k| state.remove(k));
    }

    pub fn begin_save_as(&self, file: &Resolved, from_key: Option<&str>, window: &str, tab: &str) -> AppResult<SaveAsSlot> {
        let mut state = self.state();
        if let Some(key) = state.existing(file) {
            let owner = Claim::Owned { window: window.into(), tab: tab.into() };
            return match &state.entries[&key].claim {
                Claim::Owned { .. } if Some(key.as_str()) == from_key && state.entries[&key].claim == owner => Ok(SaveAsSlot::Own { key }),
                Claim::Owned { .. } => Err(AppError::new("owned", format!("{} is open in another tab", file.path.display()))),
                _ => Err(AppError::new("busy", format!("{} is being opened or saved", file.path.display()))),
            };
        }
        state.insert(&file.key, file.id.clone(), Claim::SavingAs { window: window.into(), tab: tab.into() });
        Ok(SaveAsSlot::Reserved { key: file.key.clone() })
    }

    /// The write succeeded: the new key becomes owned and the old one is let go.
    pub fn finish_save_as(&self, key: &str, from_key: Option<&str>, window: &str, tab: &str, id: Option<String>) {
        let mut state = self.state();
        state.remove(key);
        state.insert(key, id, Claim::Owned { window: window.into(), tab: tab.into() });
        if let Some(old) = from_key.filter(|old| *old != key) {
            let owner = Claim::Owned { window: window.into(), tab: tab.into() };
            if state.entries.get(old).is_some_and(|e| e.claim == owner) {
                state.remove(old);
            }
        }
    }

    pub fn abort_save_as(&self, key: &str, window: &str, tab: &str) {
        let mut state = self.state();
        let reservation = Claim::SavingAs { window: window.into(), tab: tab.into() };
        if state.entries.get(key).is_some_and(|e| e.claim == reservation) {
            state.remove(key);
        }
    }

    /// A write replaced the file, which gives it a new identity.
    pub fn refresh_id(&self, key: &str, id: String) {
        let mut state = self.state();
        let Some(entry) = state.entries.get_mut(key) else { return };
        let old = entry.id.replace(id.clone());
        if let Some(old) = old {
            if state.ids.get(&old).is_some_and(|k| k == key) {
                state.ids.remove(&old);
            }
        }
        state.ids.insert(id, key.to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::{Arc, Barrier};

    fn file(key: &str) -> Resolved {
        Resolved { path: PathBuf::from(key), key: key.into(), id: None }
    }

    // O1: concurrent claims of one path → exactly one claimed.
    #[test]
    fn o1_concurrent_claims_one_winner() {
        for _ in 0..50 {
            let registry = Arc::new(Registry::default());
            let barrier = Arc::new(Barrier::new(8));
            let handles: Vec<_> = (0..8)
                .map(|i| {
                    let (registry, barrier) = (registry.clone(), barrier.clone());
                    std::thread::spawn(move || {
                        barrier.wait();
                        registry.claim_open(&file("/a.md"), &format!("doc-{i}"), "t", &format!("r{i}"))
                    })
                })
                .collect();
            let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
            assert_eq!(results.iter().filter(|r| matches!(r, ClaimResult::Claimed { .. })).count(), 1);
            assert!(results.iter().all(|r| !matches!(r, ClaimResult::Owned { .. })), "nobody committed yet: {results:?}");
        }
    }

    // O1: after commit, the next request learns the owner.
    #[test]
    fn o1_committed_reports_owner() {
        let registry = Registry::default();
        registry.claim_open(&file("/a.md"), "doc-1", "t1", "r1");
        registry.commit_open("/a.md", "r1").unwrap();
        assert_eq!(
            registry.claim_open(&file("/a.md"), "doc-2", "t2", "r2"),
            ClaimResult::Owned { window_label: "doc-1".into(), tab_id: "t1".into() }
        );
    }

    // O2: cancel frees the path; a stale request id cannot commit.
    #[test]
    fn o2_cancel_then_stale_commit() {
        let registry = Registry::default();
        assert!(matches!(registry.claim_open(&file("/a.md"), "doc-1", "t1", "r1"), ClaimResult::Claimed { .. }));
        registry.cancel_open("/a.md", "r1");
        assert!(matches!(registry.claim_open(&file("/a.md"), "doc-1", "t1", "r2"), ClaimResult::Claimed { .. }));
        assert_eq!(registry.commit_open("/a.md", "r1").unwrap_err().code, "stale");
        registry.cancel_open("/a.md", "r1");
        registry.commit_open("/a.md", "r2").unwrap();
    }

    // O3: a path being saved-as is busy for open; a path being opened is busy for save-as.
    #[test]
    fn o3_save_as_and_open_exclude_each_other() {
        let registry = Registry::default();
        registry.begin_save_as(&file("/b.md"), Some("/a.md"), "doc-1", "t1").unwrap();
        assert_eq!(registry.claim_open(&file("/b.md"), "doc-2", "t2", "r"), ClaimResult::Busy);

        registry.claim_open(&file("/c.md"), "doc-2", "t2", "r2");
        assert_eq!(registry.begin_save_as(&file("/c.md"), None, "doc-1", "t1").unwrap_err().code, "busy");
        registry.commit_open("/c.md", "r2").unwrap();
        assert_eq!(registry.begin_save_as(&file("/c.md"), None, "doc-1", "t1").unwrap_err().code, "owned");
    }

    #[test]
    fn save_as_moves_ownership_and_abort_undoes() {
        let registry = Registry::default();
        registry.claim_open(&file("/a.md"), "doc-1", "t1", "r1");
        registry.commit_open("/a.md", "r1").unwrap();
        registry.begin_save_as(&file("/b.md"), Some("/a.md"), "doc-1", "t1").unwrap();
        registry.finish_save_as("/b.md", Some("/a.md"), "doc-1", "t1", None);
        assert!(matches!(registry.claim_open(&file("/a.md"), "doc-2", "t2", "r2"), ClaimResult::Claimed { .. }));
        assert!(matches!(registry.claim_open(&file("/b.md"), "doc-2", "t2", "r3"), ClaimResult::Owned { .. }));

        registry.begin_save_as(&file("/c.md"), Some("/b.md"), "doc-1", "t1").unwrap();
        registry.abort_save_as("/c.md", "doc-1", "t1");
        assert!(matches!(registry.claim_open(&file("/c.md"), "doc-2", "t2", "r4"), ClaimResult::Claimed { .. }));
        assert_eq!(registry.begin_save_as(&file("/b.md"), Some("/b.md"), "doc-1", "t1").unwrap(), SaveAsSlot::Own { key: "/b.md".into() });
    }

    // O5: a release from someone else does nothing.
    #[test]
    fn o5_release_by_non_owner_is_ignored() {
        let registry = Registry::default();
        registry.claim_open(&file("/a.md"), "doc-1", "t1", "r1");
        registry.commit_open("/a.md", "r1").unwrap();
        registry.release("/a.md", "doc-2", "t1");
        registry.release("/a.md", "doc-1", "t9");
        assert!(matches!(registry.claim_open(&file("/a.md"), "doc-3", "t3", "r3"), ClaimResult::Owned { .. }));
        registry.release("/a.md", "doc-1", "t1");
        assert!(matches!(registry.claim_open(&file("/a.md"), "doc-3", "t3", "r4"), ClaimResult::Claimed { .. }));
    }

    #[test]
    fn hard_link_is_recognized_by_identity_and_transfer_checks_owner() {
        let registry = Registry::default();
        let a = Resolved { path: "/a.md".into(), key: "/a.md".into(), id: Some("1:9".into()) };
        let link = Resolved { path: "/l.md".into(), key: "/l.md".into(), id: Some("1:9".into()) };
        registry.claim_open(&a, "doc-1", "t1", "r1");
        registry.commit_open("/a.md", "r1").unwrap();
        assert!(matches!(registry.claim_open(&link, "doc-2", "t2", "r2"), ClaimResult::Owned { .. }));

        assert_eq!(registry.transfer("/a.md", "doc-2", "doc-3", "t1").unwrap_err().code, "stale");
        registry.transfer("/a.md", "doc-1", "doc-2", "t1").unwrap();
        registry.release_window("doc-1");
        assert!(matches!(registry.claim_open(&a, "doc-3", "t3", "r3"), ClaimResult::Owned { .. }));
        registry.release_window("doc-2");
        assert!(matches!(registry.claim_open(&a, "doc-3", "t3", "r4"), ClaimResult::Claimed { .. }));
    }
}
