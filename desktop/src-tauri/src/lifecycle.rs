//! Close and quit coordinator (contract section 5). A plain state machine: callers feed it window
//! events and replies, it returns the effects to carry out. Only the session write happens inside,
//! through `SessionSink`, because its result decides the next step. One close or quit runs at a
//! time; the rest wait in a queue.

use crate::error::{AppError, AppResult};
use crate::session::{SessionData, Snapshot};
use crate::store::same_folder;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QuitReason {
    Normal,
    Update,
}

/// `lifecycle_reply(id, reply)`: `{ ok, snapshot?, seq? }`. Cancelled and failed are both
/// `ok: false` and are handled alike (abort); the front end may add `cancelled` or
/// `failed: [tabId]` for its own use, Rust ignores them.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Reply {
    pub ok: bool,
    pub snapshot: Option<Snapshot>,
    pub seq: Option<u64>,
}

/// Payload of the `lifecycle` event.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct LifecycleEvent {
    pub kind: &'static str,
    pub id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    Send(String, LifecycleEvent),
    ReleaseWindow(String),
    Destroy(String),
    InstallUpdate,
    Exit,
    /// `open-paths { paths }` to the window, then focus it.
    OpenPaths(String, Vec<String>),
    ScheduleSessionWrite,
}

pub trait SessionSink {
    fn write(&mut self, data: &SessionData) -> io::Result<()>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Job {
    Close(String),
    Quit(QuitReason),
}

#[derive(Debug)]
enum Phase {
    Idle,
    Closing { label: String, id: u64 },
    /// Windows are asked one after another; `prepared` already answered ok.
    Preparing { reason: QuitReason, order: Vec<String>, index: usize, id: u64, prepared: Vec<String> },
    /// The session is written; waiting for every window to finish `quit-commit`.
    Committing { reason: QuitReason, awaiting: HashMap<u64, String> },
    Exiting,
}

pub struct Coordinator<S> {
    pub sink: S,
    session: SessionData,
    dirty: bool,
    windows: Vec<String>,
    initialized: Vec<String>,
    focused: Option<String>,
    phase: Phase,
    queue: VecDeque<Job>,
    next_id: u64,
    pending_opens: Vec<String>,
}

impl<S: SessionSink> Coordinator<S> {
    /// `session` is the one loaded at startup; its pending opens join `pending_opens`.
    pub fn new(sink: S, mut session: SessionData, pending_opens: Vec<String>) -> Self {
        let mut pending = std::mem::take(&mut session.pending_opens);
        pending.extend(pending_opens);
        // Front ends count seq from 1 in every run; the last run's numbers only order the last run.
        for window in &mut session.windows {
            window.seq = 0;
        }
        Coordinator {
            sink,
            session,
            dirty: false,
            windows: Vec::new(),
            initialized: Vec::new(),
            focused: None,
            phase: Phase::Idle,
            queue: VecDeque::new(),
            next_id: 0,
            pending_opens: pending,
        }
    }

    fn event(&mut self, kind: &'static str, message: Option<String>) -> LifecycleEvent {
        self.next_id += 1;
        LifecycleEvent { kind, id: self.next_id, message }
    }

    pub fn is_exiting(&self) -> bool {
        matches!(self.phase, Phase::Exiting)
    }

    pub fn window_created(&mut self, label: &str) {
        self.windows.push(label.to_string());
    }

    /// Not while quitting: the windows to ask are fixed when a quit starts.
    pub fn accepts_windows(&self) -> bool {
        matches!(self.phase, Phase::Idle | Phase::Closing { .. })
    }

    /// The window lost its last tab: it closes, unless it is the only one.
    pub fn close_extra(&mut self, label: &str) -> Vec<Effect> {
        if self.windows.len() > 1 {
            return self.close_requested(label);
        }
        Vec::new()
    }

    /// The window finished `get_window_init`; it receives the opens waiting for a window.
    pub fn window_initialized(&mut self, label: &str) -> Vec<String> {
        self.initialized.push(label.to_string());
        match self.phase {
            Phase::Idle | Phase::Closing { .. } => std::mem::take(&mut self.pending_opens),
            _ => Vec::new(),
        }
    }

    pub fn window_focused(&mut self, label: &str) {
        self.focused = Some(label.to_string());
    }

    pub fn report_layout(&mut self, label: &str, seq: u64, snapshot: Snapshot) -> Vec<Effect> {
        if !self.windows.iter().any(|w| w == label) || !self.session.accept(label, seq, snapshot) {
            return Vec::new();
        }
        self.dirty = true;
        vec![Effect::ScheduleSessionWrite]
    }

    /// The layouts of the windows other than `label`.
    pub fn other_windows(&self, label: &str) -> Vec<(String, Snapshot)> {
        self.session.windows.iter().filter(|w| w.label != label && self.windows.contains(&w.label)).map(|w| (w.label.clone(), w.snapshot.clone())).collect()
    }

    /// The window that shows this working folder.
    pub fn folder_window(&self, path: &str) -> Option<String> {
        let shows = |s: &Snapshot| s.rest.get("workspace").and_then(|w| w.as_str()).is_some_and(|w| same_folder(w, path));
        self.session.windows.iter().find(|w| self.windows.contains(&w.label) && shows(&w.snapshot)).map(|w| w.label.clone())
    }

    /// The debounced write. Pending opens not yet handed to a window go with it.
    pub fn flush_session(&mut self) -> io::Result<()> {
        if !self.dirty {
            return Ok(());
        }
        let data = self.session_with_pending();
        self.sink.write(&data)?;
        self.dirty = false;
        Ok(())
    }

    fn session_with_pending(&self) -> SessionData {
        let mut data = self.session.clone();
        data.pending_opens.extend(self.pending_opens.iter().cloned());
        data
    }

    /// The window's close button. The caller has already prevented the native close.
    pub fn close_requested(&mut self, label: &str) -> Vec<Effect> {
        // A window still loading has no listener to answer; the user can ask again in a moment.
        if !self.initialized.iter().any(|w| w == label) {
            return Vec::new();
        }
        match &self.phase {
            Phase::Idle => self.start_close(label),
            Phase::Closing { label: closing, .. } => {
                let job = Job::Close(label.to_string());
                if closing != label && !self.queue.contains(&job) {
                    self.queue.push_back(job);
                }
                Vec::new()
            }
            Phase::Preparing { .. } | Phase::Committing { .. } | Phase::Exiting => Vec::new(),
        }
    }

    pub fn request_quit(&mut self, reason: QuitReason) -> Vec<Effect> {
        match self.phase {
            Phase::Idle => self.start_quit(reason),
            Phase::Closing { .. } => {
                if !self.queue.iter().any(|j| matches!(j, Job::Quit(_))) {
                    self.queue.push_back(Job::Quit(reason));
                }
                Vec::new()
            }
            Phase::Preparing { .. } | Phase::Committing { .. } | Phase::Exiting => Vec::new(),
        }
    }

    /// `ExitRequested` from the runtime: allowed only once the coordinator is exiting; otherwise
    /// prevented and turned into a normal quit.
    pub fn exit_requested(&mut self) -> (bool, Vec<Effect>) {
        if self.is_exiting() {
            return (true, Vec::new());
        }
        (false, self.request_quit(QuitReason::Normal))
    }

    /// Paths from a second instance (or a drop on the dock icon).
    pub fn open_paths(&mut self, paths: Vec<String>) -> Vec<Effect> {
        match self.phase {
            Phase::Preparing { .. } => {
                self.pending_opens.extend(paths);
                Vec::new()
            }
            Phase::Committing { .. } | Phase::Exiting => {
                // The session is already final; add the paths for the next launch.
                self.session.pending_opens.extend(paths);
                if let Err(err) = self.sink.write(&self.session) {
                    eprintln!("MD Lite CN: could not keep paths opened while quitting: {err}");
                }
                Vec::new()
            }
            Phase::Idle | Phase::Closing { .. } => match self.open_target() {
                Some(label) => vec![Effect::OpenPaths(label, paths)],
                None => {
                    self.pending_opens.extend(paths);
                    Vec::new()
                }
            },
        }
    }

    /// The focused window if it is ready and not closing, else the first ready window.
    fn open_target(&self) -> Option<String> {
        let closing = match &self.phase {
            Phase::Closing { label, .. } => Some(label),
            _ => None,
        };
        let usable = |l: &&String| self.initialized.contains(l) && self.windows.contains(l) && Some(*l) != closing;
        self.focused.as_ref().filter(usable).or_else(|| self.initialized.iter().find(usable)).cloned()
    }

    pub fn window_destroyed(&mut self, label: &str) -> Vec<Effect> {
        self.windows.retain(|w| w != label);
        self.initialized.retain(|w| w != label);
        if self.focused.as_deref() == Some(label) {
            self.focused = None;
        }
        let mut effects = vec![Effect::ReleaseWindow(label.to_string())];
        if self.is_exiting() {
            return effects;
        }
        if let Phase::Committing { reason, awaiting } = &mut self.phase {
            awaiting.retain(|_, l| l != label);
            if awaiting.is_empty() {
                let reason = *reason;
                effects.extend(self.finish(reason));
            }
            return effects;
        }
        self.session.remove(label);
        self.dirty = true;
        effects.push(Effect::ScheduleSessionWrite);
        if matches!(&self.phase, Phase::Closing { label: closing, .. } if closing == label) {
            return self.back_to_idle(effects);
        }
        effects
    }

    pub fn reply(&mut self, id: u64, reply: Reply) -> AppResult<Vec<Effect>> {
        match std::mem::replace(&mut self.phase, Phase::Idle) {
            Phase::Closing { label, id: want } if want == id => Ok(self.close_reply(label, id, reply)),
            Phase::Preparing { reason, order, index, id: want, prepared } if want == id => {
                Ok(self.prepare_reply(reason, order, index, prepared, reply))
            }
            Phase::Committing { reason, mut awaiting } if awaiting.contains_key(&id) => {
                awaiting.remove(&id);
                if awaiting.is_empty() {
                    return Ok(self.finish(reason));
                }
                self.phase = Phase::Committing { reason, awaiting };
                Ok(Vec::new())
            }
            other => {
                self.phase = other;
                Err(AppError::stale(format!("no lifecycle step is waiting for reply {id}")))
            }
        }
    }

    fn take_snapshot(&mut self, label: &str, reply: &mut Reply) {
        if let (Some(snapshot), Some(seq)) = (reply.snapshot.take(), reply.seq) {
            if self.session.accept(label, seq, snapshot) {
                self.dirty = true;
            }
        }
    }

    fn start_close(&mut self, label: &str) -> Vec<Effect> {
        let event = self.event("close-window", None);
        self.phase = Phase::Closing { label: label.to_string(), id: event.id };
        vec![Effect::Send(label.to_string(), event)]
    }

    fn close_reply(&mut self, label: String, id: u64, mut reply: Reply) -> Vec<Effect> {
        if !reply.ok {
            // The window stays and keeps its files; the front end shows the error.
            return self.back_to_idle(Vec::new());
        }
        self.take_snapshot(&label, &mut reply);
        if self.windows == [label.clone()] {
            self.session.windows.retain(|w| w.label == label);
            let data = self.session_with_pending();
            return match self.sink.write(&data) {
                Ok(()) => {
                    self.dirty = false;
                    self.phase = Phase::Exiting;
                    vec![Effect::ReleaseWindow(label.clone()), Effect::Destroy(label), Effect::Exit]
                }
                Err(err) => {
                    let event = LifecycleEvent { kind: "close-abort", id, message: Some(format!("could not save the session: {err}")) };
                    self.back_to_idle(vec![Effect::Send(label, event)])
                }
            };
        }
        self.windows.retain(|w| *w != label);
        self.initialized.retain(|w| *w != label);
        if self.focused.as_ref() == Some(&label) {
            self.focused = None;
        }
        self.session.remove(&label);
        self.dirty = true;
        let effects = vec![Effect::ReleaseWindow(label.clone()), Effect::Destroy(label), Effect::ScheduleSessionWrite];
        self.back_to_idle(effects)
    }

    /// Back to idle: waiting opens go to a window, then the next queued close or quit starts.
    fn back_to_idle(&mut self, mut effects: Vec<Effect>) -> Vec<Effect> {
        self.phase = Phase::Idle;
        if !self.pending_opens.is_empty() {
            if let Some(label) = self.open_target() {
                effects.push(Effect::OpenPaths(label, std::mem::take(&mut self.pending_opens)));
            }
        }
        while let Some(job) = self.queue.pop_front() {
            match job {
                Job::Close(label) if self.windows.contains(&label) => {
                    effects.extend(self.start_close(&label));
                    break;
                }
                Job::Close(_) => {}
                Job::Quit(reason) => {
                    effects.extend(self.start_quit(reason));
                    break;
                }
            }
        }
        effects
    }

    fn start_quit(&mut self, reason: QuitReason) -> Vec<Effect> {
        // As with close: a window still loading could not answer quit-prepare.
        if self.windows.iter().any(|w| !self.initialized.contains(w)) {
            return Vec::new();
        }
        let order = self.windows.clone();
        let Some(first) = order.first().cloned() else { return self.commit(reason, Vec::new()) };
        let event = self.event("quit-prepare", None);
        self.phase = Phase::Preparing { reason, order, index: 0, id: event.id, prepared: Vec::new() };
        vec![Effect::Send(first, event)]
    }

    fn prepare_reply(&mut self, reason: QuitReason, order: Vec<String>, index: usize, mut prepared: Vec<String>, mut reply: Reply) -> Vec<Effect> {
        let label = order[index].clone();
        self.take_snapshot(&label, &mut reply);
        if !reply.ok {
            return self.abort(prepared, None);
        }
        prepared.push(label);
        match order.get(index + 1).cloned() {
            Some(next) => {
                let event = self.event("quit-prepare", None);
                self.phase = Phase::Preparing { reason, order, index: index + 1, id: event.id, prepared };
                vec![Effect::Send(next, event)]
            }
            None => self.commit(reason, prepared),
        }
    }

    fn abort(&mut self, prepared: Vec<String>, message: Option<String>) -> Vec<Effect> {
        let effects = prepared
            .into_iter()
            .map(|label| {
                let event = self.event("quit-abort", message.clone());
                Effect::Send(label, event)
            })
            .collect();
        self.back_to_idle(effects)
    }

    fn commit(&mut self, reason: QuitReason, prepared: Vec<String>) -> Vec<Effect> {
        let data = self.session_with_pending();
        if let Err(err) = self.sink.write(&data) {
            return self.abort(prepared, Some(format!("could not save the session: {err}")));
        }
        self.session = data;
        self.pending_opens.clear();
        self.dirty = false;
        if prepared.is_empty() {
            return self.finish(reason);
        }
        let mut awaiting = HashMap::new();
        let mut effects = Vec::new();
        for label in prepared {
            let event = self.event("quit-commit", None);
            awaiting.insert(event.id, label.clone());
            effects.push(Effect::Send(label, event));
        }
        self.phase = Phase::Committing { reason, awaiting };
        effects
    }

    fn finish(&mut self, reason: QuitReason) -> Vec<Effect> {
        self.phase = Phase::Exiting;
        let mut effects = Vec::new();
        if reason == QuitReason::Update {
            effects.push(Effect::InstallUpdate);
        }
        effects.extend(self.windows.iter().map(|w| Effect::Destroy(w.clone())));
        effects.push(Effect::Exit);
        effects
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::tests::snapshot;

    #[derive(Default)]
    struct Sink {
        fail: bool,
        writes: Vec<SessionData>,
    }

    impl SessionSink for Sink {
        fn write(&mut self, data: &SessionData) -> io::Result<()> {
            if self.fail {
                return Err(io::Error::other("disk full"));
            }
            self.writes.push(data.clone());
            Ok(())
        }
    }

    fn coordinator(windows: &[&str]) -> Coordinator<Sink> {
        let mut c = Coordinator::new(Sink::default(), SessionData::default(), Vec::new());
        for w in windows {
            c.window_created(w);
            c.window_initialized(w);
        }
        c
    }

    /// The id of the one `kind` event sent to `label`.
    fn sent(effects: &[Effect], label: &str, kind: &str) -> u64 {
        let ids: Vec<u64> = effects
            .iter()
            .filter_map(|e| match e {
                Effect::Send(l, event) if l == label && event.kind == kind => Some(event.id),
                _ => None,
            })
            .collect();
        assert_eq!(ids.len(), 1, "expected one {kind} to {label} in {effects:?}");
        ids[0]
    }

    fn sends(effects: &[Effect], kind: &str) -> Vec<String> {
        effects
            .iter()
            .filter_map(|e| match e {
                Effect::Send(l, event) if event.kind == kind => Some(l.clone()),
                _ => None,
            })
            .collect()
    }

    fn ok(tab: &str, seq: u64) -> Reply {
        Reply { ok: true, snapshot: Some(snapshot(&[(tab, None)])), seq: Some(seq) }
    }

    fn cancelled() -> Reply {
        Reply { ok: false, ..Reply::default() }
    }

    // L1: two closes at once run one after the other; the second is then the last window.
    #[test]
    fn l1_concurrent_closes_are_serialized_and_last_window_ends_the_app() {
        let mut c = coordinator(&["doc-1", "doc-2"]);
        let first = sent(&c.close_requested("doc-1"), "doc-1", "close-window");
        assert_eq!(c.close_requested("doc-2"), vec![], "second close waits");

        let effects = c.reply(first, ok("t1", 1)).unwrap();
        assert!(effects.contains(&Effect::ReleaseWindow("doc-1".into())));
        assert!(effects.contains(&Effect::Destroy("doc-1".into())));
        assert!(!effects.contains(&Effect::Exit));
        let second = sent(&effects, "doc-2", "close-window");

        let effects = c.reply(second, ok("t2", 1)).unwrap();
        assert_eq!(effects, vec![Effect::ReleaseWindow("doc-2".into()), Effect::Destroy("doc-2".into()), Effect::Exit]);
        let written = c.sink.writes.last().unwrap();
        assert_eq!(written.windows.len(), 1);
        assert_eq!(written.windows[0].label, "doc-2");
        assert_eq!(written.windows[0].snapshot.panes[0].tabs[0].tab_id, "t2");
        assert!(c.is_exiting());
    }

    // L2: a failed close keeps the window and its files.
    #[test]
    fn l2_failed_close_keeps_window() {
        let mut c = coordinator(&["doc-1", "doc-2"]);
        let id = sent(&c.close_requested("doc-1"), "doc-1", "close-window");
        let effects = c.reply(id, Reply { ok: false, ..Reply::default() }).unwrap();
        assert_eq!(effects, vec![]);
        // Still a window: closing doc-2 is not the last-window branch.
        let id = sent(&c.close_requested("doc-2"), "doc-2", "close-window");
        let effects = c.reply(id, ok("t2", 1)).unwrap();
        assert!(!effects.contains(&Effect::Exit));
        assert_eq!(c.reply(id, ok("t2", 2)).unwrap_err().code, "stale");
    }

    // L3: A ok, B cancelled → A gets quit-abort.
    #[test]
    fn l3_cancel_aborts_prepared_windows() {
        let mut c = coordinator(&["doc-a", "doc-b"]);
        let a = sent(&c.request_quit(QuitReason::Normal), "doc-a", "quit-prepare");
        let b = sent(&c.reply(a, ok("ta", 1)).unwrap(), "doc-b", "quit-prepare");
        let effects = c.reply(b, cancelled()).unwrap();
        assert_eq!(sends(&effects, "quit-abort"), ["doc-a"]);
        assert!(sends(&effects, "quit-commit").is_empty());
        assert!(c.sink.writes.is_empty());
        // Idle again: a new quit can start.
        sent(&c.request_quit(QuitReason::Normal), "doc-a", "quit-prepare");
    }

    // L4: all ok but the session write fails → quit-abort, no quit-commit.
    #[test]
    fn l4_session_write_failure_aborts() {
        let mut c = coordinator(&["doc-a", "doc-b"]);
        c.sink.fail = true;
        let a = sent(&c.request_quit(QuitReason::Normal), "doc-a", "quit-prepare");
        let b = sent(&c.reply(a, ok("ta", 1)).unwrap(), "doc-b", "quit-prepare");
        let effects = c.reply(b, ok("tb", 1)).unwrap();
        assert_eq!(sends(&effects, "quit-abort"), ["doc-a", "doc-b"]);
        assert!(sends(&effects, "quit-commit").is_empty());
        assert!(!effects.contains(&Effect::Exit));
        assert!(matches!(&effects[0], Effect::Send(_, e) if e.message.as_deref().unwrap().contains("disk full")));
    }

    // Each run counts seq from 1 again: the last run's numbers do not lock out this run's layouts.
    #[test]
    fn layouts_from_a_new_run_are_accepted() {
        let mut saved = SessionData::default();
        saved.accept("doc-a", 100, snapshot(&[("old", None)]));
        let mut c = Coordinator::new(Sink::default(), saved, Vec::new());
        c.window_created("doc-a");
        c.window_initialized("doc-a");
        c.report_layout("doc-a", 1, snapshot(&[("new", None)]));
        c.flush_session().unwrap();
        assert_eq!(c.sink.writes.last().unwrap().windows[0].snapshot.panes[0].tabs[0].tab_id, "new");
    }

    // A window still loading cannot answer: close and quit wait until it can (asked again).
    #[test]
    fn close_and_quit_ignore_a_window_not_yet_initialized() {
        let mut c = coordinator(&["doc-a"]);
        c.window_created("doc-b");
        assert!(c.close_requested("doc-b").is_empty());
        assert!(c.request_quit(QuitReason::Normal).is_empty());
        c.window_initialized("doc-b");
        sent(&c.close_requested("doc-b"), "doc-b", "close-window");
    }

    // L5: a quit reply carrying an older seq than reported does not replace the layout.
    #[test]
    fn l5_older_snapshot_rejected_during_quit() {
        let mut c = coordinator(&["doc-a"]);
        c.report_layout("doc-a", 12, snapshot(&[("newer", None)]));
        let a = sent(&c.request_quit(QuitReason::Normal), "doc-a", "quit-prepare");
        let effects = c.reply(a, ok("older", 11)).unwrap();
        sent(&effects, "doc-a", "quit-commit");
        let written = c.sink.writes.last().unwrap();
        assert_eq!(written.windows[0].seq, 12);
        assert_eq!(written.windows[0].snapshot.panes[0].tabs[0].tab_id, "newer");
    }

    // L6: an open during the cancellable phase goes to the focused window when cancelled …
    #[test]
    fn l6_open_during_quit_then_cancel_goes_to_focused() {
        let mut c = coordinator(&["doc-a", "doc-b"]);
        c.window_focused("doc-b");
        let a = sent(&c.request_quit(QuitReason::Normal), "doc-a", "quit-prepare");
        assert_eq!(c.open_paths(vec!["/x.md".into()]), vec![]);
        let effects = c.reply(a, cancelled()).unwrap();
        assert!(effects.contains(&Effect::OpenPaths("doc-b".into(), vec!["/x.md".into()])));
    }

    // … and into the session's pending opens when the quit commits (also after the write).
    #[test]
    fn l6_open_during_quit_then_commit_goes_to_session() {
        let mut c = coordinator(&["doc-a"]);
        let a = sent(&c.request_quit(QuitReason::Normal), "doc-a", "quit-prepare");
        c.open_paths(vec!["/x.md".into()]);
        let commit = sent(&c.reply(a, ok("ta", 1)).unwrap(), "doc-a", "quit-commit");
        assert_eq!(c.sink.writes.last().unwrap().pending_opens, ["/x.md"]);
        c.open_paths(vec!["/y.md".into()]);
        assert_eq!(c.sink.writes.last().unwrap().pending_opens, ["/x.md", "/y.md"]);
        assert_eq!(c.reply(commit, Reply { ok: true, ..Reply::default() }).unwrap().last(), Some(&Effect::Exit));
    }

    // L7: update → install hook after the session write and before any window is destroyed.
    #[test]
    fn l7_update_installs_before_destroying() {
        let mut c = coordinator(&["doc-a", "doc-b"]);
        let a = sent(&c.request_quit(QuitReason::Update), "doc-a", "quit-prepare");
        let b = sent(&c.reply(a, ok("ta", 1)).unwrap(), "doc-b", "quit-prepare");
        let effects = c.reply(b, ok("tb", 1)).unwrap();
        assert_eq!(c.sink.writes.len(), 1);
        let (ca, cb) = (sent(&effects, "doc-a", "quit-commit"), sent(&effects, "doc-b", "quit-commit"));
        assert_eq!(c.reply(ca, Reply::default()).unwrap(), vec![]);
        let effects = c.reply(cb, Reply::default()).unwrap();
        assert_eq!(effects, vec![Effect::InstallUpdate, Effect::Destroy("doc-a".into()), Effect::Destroy("doc-b".into()), Effect::Exit]);
    }

    // L8: while quitting, another quit is ignored, closes are swallowed, runtime exits prevented.
    #[test]
    fn l8_quitting_ignores_quit_close_and_exit() {
        let mut c = coordinator(&["doc-a", "doc-b"]);
        let a = sent(&c.request_quit(QuitReason::Normal), "doc-a", "quit-prepare");
        assert_eq!(c.request_quit(QuitReason::Normal), vec![]);
        assert_eq!(c.close_requested("doc-b"), vec![]);
        assert_eq!(c.exit_requested(), (false, vec![]));
        // The quit still proceeds normally afterwards.
        sent(&c.reply(a, ok("ta", 1)).unwrap(), "doc-b", "quit-prepare");
    }

    #[test]
    fn exit_allowed_only_when_coordinator_exits() {
        let mut c = coordinator(&["doc-a"]);
        let (allow, effects) = c.exit_requested();
        assert!(!allow);
        let id = sent(&effects, "doc-a", "quit-prepare");
        let commit = sent(&c.reply(id, ok("ta", 1)).unwrap(), "doc-a", "quit-commit");
        c.reply(commit, Reply::default()).unwrap();
        assert!(c.exit_requested().0);
    }

    #[test]
    fn quit_queued_behind_a_close_and_opens_before_init_wait() {
        let mut c = Coordinator::new(Sink::default(), SessionData::default(), vec!["/arg.md".into()]);
        c.window_created("doc-a");
        c.window_created("doc-b");
        assert_eq!(c.open_paths(vec!["/second.md".into()]), vec![], "no window ready yet");
        assert_eq!(c.window_initialized("doc-a"), ["/arg.md", "/second.md"]);
        c.window_initialized("doc-b");
        let close = sent(&c.close_requested("doc-a"), "doc-a", "close-window");
        assert_eq!(c.request_quit(QuitReason::Normal), vec![]);
        let effects = c.reply(close, ok("ta", 1)).unwrap();
        sent(&effects, "doc-b", "quit-prepare");
    }

    // A window left without tabs closes and leaves the session; the only one stays.
    #[test]
    fn close_extra_spares_the_last_window() {
        let mut c = coordinator(&["doc-a", "doc-b"]);
        let id = sent(&c.close_extra("doc-b"), "doc-b", "close-window");
        c.reply(id, ok("t", 1)).unwrap();
        assert_eq!(c.close_extra("doc-a"), vec![]);
    }

    #[test]
    fn no_new_windows_while_quitting() {
        let mut c = coordinator(&["doc-a"]);
        assert!(c.accepts_windows());
        let id = sent(&c.request_quit(QuitReason::Normal), "doc-a", "quit-prepare");
        assert!(!c.accepts_windows());
        c.reply(id, cancelled()).unwrap();
        assert!(c.accepts_windows());
    }

    // S4 (state part): a layout report marks the session for the debounced write.
    #[test]
    fn layout_report_schedules_write_and_ignores_unknown_windows() {
        let mut c = coordinator(&["doc-a"]);
        assert_eq!(c.report_layout("doc-a", 1, snapshot(&[("t", None)])), vec![Effect::ScheduleSessionWrite]);
        assert_eq!(c.report_layout("doc-gone", 1, snapshot(&[("t", None)])), vec![]);
        c.flush_session().unwrap();
        assert_eq!(c.sink.writes.len(), 1);
        c.flush_session().unwrap();
        assert_eq!(c.sink.writes.len(), 1, "nothing new to write");
    }
}
