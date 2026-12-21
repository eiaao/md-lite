//! Window layouts and the session file (contract section 4): one whole snapshot per window,
//! the highest `seq` wins, written 1.5 s after a change.

use crate::recovery::RecoveryEntry;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

pub const SESSION_DELAY: Duration = Duration::from_millis(1500);

/// A window's layout. Rust reads only the tabs' ids and paths; every other field is kept as sent.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Snapshot {
    pub panes: Vec<Pane>,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Pane {
    pub tabs: Vec<TabRef>,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TabRef {
    pub tab_id: String,
    pub path: Option<String>,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WindowLayout {
    pub label: String,
    pub seq: u64,
    pub snapshot: Snapshot,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionData {
    pub windows: Vec<WindowLayout>,
    #[serde(default)]
    pub pending_opens: Vec<String>,
}

impl SessionData {
    /// Keeps the snapshot only if `seq` is newer than the one held for the window.
    pub fn accept(&mut self, label: &str, seq: u64, snapshot: Snapshot) -> bool {
        match self.windows.iter_mut().find(|w| w.label == label) {
            Some(window) if window.seq >= seq => false,
            Some(window) => {
                window.seq = seq;
                window.snapshot = snapshot;
                true
            }
            None => {
                self.windows.push(WindowLayout { label: label.into(), seq, snapshot });
                true
            }
        }
    }

    pub fn remove(&mut self, label: &str) {
        self.windows.retain(|w| w.label != label);
    }
}

/// Startup: recovery records go to the window they came from, else to the window whose layout
/// has the record's tab, else to the first window.
pub fn assign_recovery(entries: Vec<RecoveryEntry>, windows: &[(String, Option<Snapshot>)]) -> HashMap<String, Vec<RecoveryEntry>> {
    let mut shares: HashMap<String, Vec<RecoveryEntry>> = HashMap::new();
    let Some((first, _)) = windows.first() else { return shares };
    for entry in entries {
        let record = &entry.record;
        let has_tab = |snapshot: &Option<Snapshot>| {
            snapshot.as_ref().is_some_and(|s| s.panes.iter().flat_map(|p| &p.tabs).any(|t| t.tab_id == record.tab_id))
        };
        let label = windows
            .iter()
            .find(|(label, _)| *label == record.window_label)
            .or_else(|| windows.iter().find(|(_, snapshot)| has_tab(snapshot)))
            .map_or(first, |(label, _)| label);
        shares.entry(label.clone()).or_default().push(entry);
    }
    shares
}

/// Runs a job once, `delay` after the first poke since the last run (later pokes do not push the
/// deadline back, so a steady stream of changes is still written every `delay`).
pub struct Debouncer {
    deadline: Mutex<Option<Instant>>,
    wake: Condvar,
    delay: Duration,
}

impl Debouncer {
    pub fn spawn(delay: Duration, job: impl Fn() + Send + 'static) -> Arc<Debouncer> {
        let debouncer = Arc::new(Debouncer { deadline: Mutex::new(None), wake: Condvar::new(), delay });
        let worker = debouncer.clone();
        std::thread::spawn(move || loop {
            let mut deadline = worker.deadline.lock().expect("debouncer");
            loop {
                match *deadline {
                    None => deadline = worker.wake.wait(deadline).expect("debouncer"),
                    Some(at) if Instant::now() < at => {
                        deadline = worker.wake.wait_timeout(deadline, at - Instant::now()).expect("debouncer").0
                    }
                    Some(_) => break,
                }
            }
            *deadline = None;
            drop(deadline);
            job();
        });
        debouncer
    }

    pub fn poke(&self) {
        let mut deadline = self.deadline.lock().expect("debouncer");
        if deadline.is_none() {
            *deadline = Some(Instant::now() + self.delay);
            self.wake.notify_one();
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::recovery::{Disposition, RecoveryRecord};
    use serde_json::json;

    pub fn snapshot(tabs: &[(&str, Option<&str>)]) -> Snapshot {
        serde_json::from_value(json!({
            "panes": [{ "tabs": tabs.iter().map(|(id, path)| json!({ "tabId": id, "path": path, "mode": "read", "scroll": 0 })).collect::<Vec<_>>(), "selected": 0 }],
            "focusedPane": 0,
            "workspace": null
        }))
        .unwrap()
    }

    // S1: seq 11 then seq 10 → 11 stays.
    #[test]
    fn s1_older_seq_is_rejected() {
        let mut session = SessionData::default();
        assert!(session.accept("doc-1", 11, snapshot(&[("t11", None)])));
        assert!(!session.accept("doc-1", 10, snapshot(&[("t10", None)])));
        assert_eq!(session.windows[0].seq, 11);
        assert_eq!(session.windows[0].snapshot.panes[0].tabs[0].tab_id, "t11");
    }

    #[test]
    fn snapshot_round_trips_unknown_fields() {
        let value = json!({ "panes": [{ "tabs": [{ "tabId": "t", "path": "/a.md", "link": null, "origin": "file", "mode": "split", "scroll": { "top": 3 } }], "selected": "t" }], "focusedPane": 0, "workspace": "/w" });
        let snapshot: Snapshot = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(&snapshot).unwrap(), value);
    }

    fn entry(window: &str, tab: &str) -> RecoveryEntry {
        RecoveryEntry {
            record: RecoveryRecord {
                doc_id: format!("{tab}-doc"),
                tab_id: tab.into(),
                window_label: window.into(),
                path: Some("/a.md".into()),
                origin: "file".into(),
                kind: "markdown".into(),
                baseline_hash: None,
                saving_as: None,
                text: "recovered".into(),
                version: 2,
                time: json!(0),
            },
            disposition: Disposition::RestoreToPath,
        }
    }

    // B2 (Rust part): session has A in doc-2; its restore-to-path record goes only to doc-2,
    // next to the snapshot tab with the same tabId, so the front end opens one dirty tab.
    #[test]
    fn b2_recovery_goes_to_the_window_holding_the_tab() {
        let windows = vec![("doc-1".to_string(), Some(snapshot(&[("t0", None)]))), ("doc-2".to_string(), Some(snapshot(&[("tA", Some("/a.md"))])))];
        let shares = assign_recovery(vec![entry("doc-2", "tA")], &windows);
        assert_eq!(shares.len(), 1);
        assert_eq!(shares["doc-2"].len(), 1);
        assert_eq!(shares["doc-2"][0].record.tab_id, "tA");

        // Same when the record names a window that no longer exists but the layout has the tab.
        let shares = assign_recovery(vec![entry("doc-gone", "tA")], &windows);
        assert_eq!(shares.keys().collect::<Vec<_>>(), ["doc-2"]);
        // Unknown window and tab → first window.
        let shares = assign_recovery(vec![entry("doc-gone", "tX")], &windows);
        assert_eq!(shares.keys().collect::<Vec<_>>(), ["doc-1"]);
    }
}
