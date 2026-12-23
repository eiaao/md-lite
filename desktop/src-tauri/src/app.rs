//! Tauri glue: startup, window creation, and forwarding window and runtime events to the
//! coordinator. Decisions live in `lifecycle`, `services` and `session`; this file carries them out.

use crate::lifecycle::{Coordinator, Effect};
use crate::recovery::RecoveryEntry;
use crate::services::{self, DataLock, FileSink, Services};
use crate::session::{assign_recovery, Debouncer, Snapshot, SESSION_DELAY};
use crate::terminal::Runs;
use crate::update::{self, Updates};
use crate::watch::Watcher;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::async_runtime::{channel, Receiver, Sender};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

pub const TITLE: &str = "DocDazi";

pub struct AppState {
    pub services: Arc<Services>,
    pub coordinator: Arc<Mutex<Coordinator<FileSink>>>,
    pub debouncer: Arc<Debouncer>,
    pub watcher: Watcher,
    /// What each startup window receives from `get_window_init`, taken once.
    pub init: Mutex<InitShares>,
    pub moves: Moves,
    pub runs: Runs,
    pub updates: Updates,
    /// Every record `take_recovery` classified at startup.
    pub recovery: Vec<RecoveryEntry>,
    _lock: DataLock,
}

#[derive(Default)]
pub struct InitShares {
    pub snapshots: HashMap<String, Snapshot>,
    pub recovery: HashMap<String, Vec<RecoveryEntry>>,
    pub adopt: HashMap<String, Adoption>,
}

/// A tab on its way to another window (`adopt-tab`, or `adopt` in a new window's init).
#[derive(Debug, Clone, Serialize)]
pub struct Adoption {
    pub id: String,
    pub payload: Value,
}

pub type Moved = Result<(), String>;

/// Tabs on their way: who takes them and who waits for the answer. A window that goes away takes
/// its senders with it, which tells the waiting side.
#[derive(Default)]
pub struct Moves(Mutex<HashMap<String, (String, Sender<Moved>)>>);

impl Moves {
    pub fn begin(&self, to: &str) -> (String, Receiver<Moved>) {
        let id = uuid::Uuid::new_v4().to_string();
        let (sender, receiver) = channel(1);
        self.0.lock().expect("moves").insert(id.clone(), (to.to_string(), sender));
        (id, receiver)
    }

    pub fn finish(&self, id: &str, result: Moved) {
        if let Some((_, sender)) = self.0.lock().expect("moves").remove(id) {
            // Fails only when the window that sent the tab is gone.
            let _ = sender.try_send(result);
        }
    }

    pub fn window_gone(&self, label: &str) {
        self.0.lock().expect("moves").retain(|_, (to, _)| to != label);
    }
}

impl AppState {
    pub fn coordinator(&self) -> std::sync::MutexGuard<'_, Coordinator<FileSink>> {
        self.coordinator.lock().expect("coordinator")
    }
}

pub fn new_label() -> String {
    format!("doc-{}", uuid::Uuid::new_v4())
}

/// Command-line paths resolved against the launching process's folder; options and paths that
/// do not exist are skipped.
pub fn resolve_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<String> {
    args.into_iter()
        .filter(|arg| !arg.starts_with('-'))
        .map(|arg| cwd.join(arg))
        .filter(|path| path.exists())
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

pub fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let dir = app.path().app_data_dir()?;
    // A previous instance may still be releasing the lock while it exits.
    let start = || services::adopt_old_data(&dir).and_then(|()| services::start(&dir));
    let mut started = start();
    for _ in 0..10 {
        match &started {
            Err(err) if err.code == "locked" => {
                std::thread::sleep(std::time::Duration::from_millis(200));
                started = start();
            }
            _ => break,
        }
    }
    let started = match started {
        Ok(started) => started,
        Err(err) => {
            let handle = app.clone();
            app.dialog()
                .message(format!("文档搭子无法启动：数据目录正被使用或不可写。\nDocDazi cannot start.\n\n{err}"))
                .title(TITLE)
                .kind(MessageDialogKind::Error)
                .show(move |_| handle.exit(1));
            return Ok(());
        }
    };

    let cwd = std::env::current_dir()?;
    let pending = resolve_args(std::env::args().skip(1), &cwd);
    let mut windows: Vec<(String, Option<Snapshot>)> = started
        .session
        .windows
        .iter()
        .filter(|w| w.label.starts_with("doc-"))
        .map(|w| (w.label.clone(), Some(w.snapshot.clone())))
        .collect();
    if windows.is_empty() {
        windows.push((new_label(), None));
    }
    let shares = assign_recovery(started.recovery.clone(), &windows);
    let snapshots = windows.iter().filter_map(|(label, s)| Some((label.clone(), s.clone()?))).collect();

    let coordinator = Arc::new(Mutex::new(Coordinator::new(FileSink(dir.join("session.json")), started.session, pending)));
    let job = coordinator.clone();
    let debouncer = Debouncer::spawn(SESSION_DELAY, move || {
        if let Err(err) = job.lock().expect("coordinator").flush_session() {
            eprintln!("DocDazi: could not save the session: {err}");
        }
    });
    let emitter = app.clone();
    let watcher = Watcher::new(move |label, change| {
        if let Err(err) = emitter.emit_to(label, "file-changed", change) {
            eprintln!("DocDazi: file-changed to {label}: {err}");
        }
    })?;
    app.manage(AppState {
        services: Arc::new(started.services),
        coordinator,
        debouncer,
        watcher,
        init: Mutex::new(InitShares { snapshots, recovery: shares, adopt: HashMap::new() }),
        moves: Moves::default(),
        runs: Runs::default(),
        updates: Updates::default(),
        recovery: started.recovery,
        _lock: started.lock,
    });
    let mut last: Option<&str> = None;
    for (label, _) in &windows {
        create_window(app, label, last)?;
        last = Some(label);
    }
    Ok(())
}

/// How far a window opens from the one before it, so neither hides the other.
const CASCADE: f64 = 32.0;

/// `beside`: the window this one opens next to; without it, the middle of the screen.
pub fn create_window(app: &AppHandle, label: &str, beside: Option<&str>) -> tauri::Result<()> {
    let state = app.state::<AppState>();
    state.coordinator().window_created(label);
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(TITLE)
        .inner_size(1180.0, 820.0)
        .min_inner_size(720.0, 480.0)
        // The link on the clipboard is offered in "Open Link".
        .enable_clipboard_access();
    // A maximized or minimized window has no place to count from.
    let beside = beside.and_then(|b| app.get_webview_window(b)).filter(|w| !w.is_maximized().unwrap_or(true) && !w.is_minimized().unwrap_or(true));
    builder = match beside {
        Some(window) => {
            let at = window.outer_position()?.to_logical::<f64>(window.scale_factor()?);
            builder.position(at.x + CASCADE, at.y + CASCADE)
        }
        None => builder.center(),
    };
    if let Err(err) = builder.build() {
        let effects = state.coordinator().window_destroyed(label);
        run_effects(app, effects);
        return Err(err);
    }
    Ok(())
}

pub fn focus(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let shown = window.unminimize().and_then(|_| window.show()).and_then(|_| window.set_focus());
        if let Err(err) = shown {
            eprintln!("DocDazi: focus {label}: {err}");
        }
    }
}

pub fn run_effects(app: &AppHandle, effects: Vec<Effect>) {
    let state = app.state::<AppState>();
    // The session is written by now. Before the windows go: with the last of them the process ends.
    if effects.contains(&Effect::Exit) {
        let restart = effects.contains(&Effect::InstallUpdate);
        if let Err(err) = update::install(app, restart) {
            if restart {
                // Everything is saved, and the windows stay until this was read.
                let handle = app.clone();
                app.dialog().message(err.to_string()).title(TITLE).kind(MessageDialogKind::Error).show(move |_| handle.exit(1));
                return;
            }
            // Nobody asked for it now; it is found again next time.
            eprintln!("DocDazi: update: {err}");
        }
    }
    for effect in effects {
        match effect {
            Effect::Send(label, event) => {
                // Contract revision 1: `close-abort { id, message }` is its own event, not a
                // `lifecycle` kind; the other kinds ride the `lifecycle` event.
                let (name, payload) = if event.kind == "close-abort" {
                    ("close-abort", serde_json::json!({ "id": event.id, "message": event.message }))
                } else {
                    ("lifecycle", serde_json::to_value(&event).expect("a lifecycle event serializes"))
                };
                if let Err(err) = app.emit_to(label.as_str(), name, payload) {
                    eprintln!("DocDazi: {name} to {label}: {err}");
                }
            }
            Effect::ReleaseWindow(label) => {
                state.services.registry.release_window(&label);
                state.watcher.remove_window(&label);
                state.moves.window_gone(&label);
            }
            Effect::Destroy(label) => {
                if let Some(window) = app.get_webview_window(&label) {
                    if let Err(err) = window.destroy() {
                        eprintln!("DocDazi: destroy {label}: {err}");
                    }
                }
            }
            // Done above.
            Effect::InstallUpdate => {}
            Effect::Exit => app.exit(0),
            Effect::OpenPaths(label, paths) => {
                if let Err(err) = app.emit_to(label.as_str(), "open-paths", serde_json::json!({ "paths": paths })) {
                    eprintln!("DocDazi: open-paths to {label}: {err}");
                }
                focus(app, &label);
            }
            Effect::ScheduleSessionWrite => state.debouncer.poke(),
        }
    }
}

pub fn second_instance(app: &AppHandle, args: Vec<String>, cwd: String) {
    let Some(state) = app.try_state::<AppState>() else { return };
    let paths = resolve_args(args.into_iter().skip(1), &PathBuf::from(cwd));
    if paths.is_empty() {
        if let Some(label) = app.webview_windows().keys().next() {
            focus(app, label);
        }
        return;
    }
    let effects = state.coordinator().open_paths(paths);
    run_effects(app, effects);
}

pub fn window_event(window: &Window, event: &WindowEvent) {
    let label = window.label();
    if !label.starts_with("doc-") {
        return;
    }
    let app = window.app_handle();
    let Some(state) = app.try_state::<AppState>() else { return };
    let effects = match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            state.coordinator().close_requested(label)
        }
        WindowEvent::Focused(true) => {
            state.coordinator().window_focused(label);
            Vec::new()
        }
        WindowEvent::Destroyed => state.coordinator().window_destroyed(label),
        _ => Vec::new(),
    };
    run_effects(app, effects);
}

pub fn run_event(app: &AppHandle, event: RunEvent) {
    if let RunEvent::ExitRequested { api, .. } = event {
        // Without state the app never started its services (lock failure); let it go.
        let Some(state) = app.try_state::<AppState>() else { return };
        let (allow, effects) = state.coordinator().exit_requested();
        if !allow {
            api.prevent_exit();
        }
        run_effects(app, effects);
    }
}

/// The document window under the pointer, as the user sees it: another program in front counts.
#[cfg(windows)]
pub fn window_at(app: &AppHandle, at: PhysicalPosition<f64>) -> Option<WebviewWindow> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};
    // SAFETY: both calls take plain values and return null when there is no window.
    let root = unsafe { GetAncestor(WindowFromPoint(POINT { x: at.x as i32, y: at.y as i32 }), GA_ROOT) };
    app.webview_windows().into_values().find(|w| w.hwnd().is_ok_and(|hwnd| hwnd.0 as isize == root as isize))
}

/// Without a way to ask what is in front, the first window that covers the point.
#[cfg(not(windows))]
pub fn window_at(app: &AppHandle, at: PhysicalPosition<f64>) -> Option<WebviewWindow> {
    app.webview_windows().into_values().find(|w| {
        let (Ok(origin), Ok(size)) = (w.inner_position(), w.inner_size()) else { return false };
        let (x, y) = (at.x - f64::from(origin.x), at.y - f64::from(origin.y));
        x >= 0.0 && y >= 0.0 && x < f64::from(size.width) && y < f64::from(size.height)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // The window that sends a tab hears the answer, or that the other window went away.
    #[test]
    fn a_move_ends_with_an_answer_or_with_its_window() {
        let moves = Moves::default();
        let (id, mut answered) = moves.begin("doc-b");
        let (_, mut orphaned) = moves.begin("doc-c");
        moves.window_gone("doc-c");
        moves.finish(&id, Err("no".into()));
        tauri::async_runtime::block_on(async {
            assert_eq!(answered.recv().await, Some(Err("no".to_string())));
            assert_eq!(orphaned.recv().await, None);
        });
    }

    #[test]
    fn args_resolve_against_their_own_cwd() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.md"), "").unwrap();
        let paths = resolve_args(["--flag".to_string(), "a.md".into(), "missing.md".into()], dir.path());
        assert_eq!(paths, [dir.path().join("a.md").to_string_lossy().into_owned()]);
    }
}
