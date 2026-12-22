//! The commands of contract.md, each a thin wrapper over the services. Argument types are the
//! validation: they are checked once here, as Tauri deserializes them.

use crate::app::{self, Adoption, AppState};
use crate::disk::{Baseline, Expected, LineEnding, ReadResult};
use crate::error::{AppError, AppResult};
use crate::lifecycle::{QuitReason, Reply};
use crate::pathkey;
use crate::recovery::{self, RecoveryEntry, RecoveryRecord};
use crate::registry::ClaimResult;
use crate::services::{SaveAsResult, Services};
use crate::session::Snapshot;
use crate::store::{Prefs, Recent};
use serde::Serialize;
use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

/// Disk work runs off the main thread and off the async workers.
async fn blocking<T: Send + 'static>(services: &Arc<Services>, job: impl FnOnce(&Services) -> AppResult<T> + Send + 'static) -> AppResult<T> {
    let services = services.clone();
    tauri::async_runtime::spawn_blocking(move || job(&services)).await.map_err(|e| AppError::new("io", e.to_string()))?
}

fn broadcast<T: Serialize + Clone>(app: &AppHandle, event: &str, payload: &T) {
    if let Err(err) = app.emit(event, payload) {
        eprintln!("MD Lite CN: {event}: {err}");
    }
}

// 1. Ownership

#[tauri::command]
pub async fn claim_open(state: State<'_, AppState>, path: String, window_label: String, tab_id: String, request_id: String) -> AppResult<ClaimResult> {
    blocking(&state.services, move |s| s.claim_open(&path, &window_label, &tab_id, &request_id)).await
}

#[tauri::command]
pub fn commit_open(state: State<'_, AppState>, key: String, request_id: String) -> AppResult<()> {
    state.services.registry.commit_open(&key, &request_id)
}

#[tauri::command]
pub fn cancel_open(state: State<'_, AppState>, key: String, request_id: String) {
    state.services.registry.cancel_open(&key, &request_id)
}

#[tauri::command]
pub fn release(state: State<'_, AppState>, key: String, window_label: String, tab_id: String) {
    state.services.registry.release(&key, &window_label, &tab_id)
}

#[tauri::command]
pub fn transfer_owner(state: State<'_, AppState>, key: String, from_label: String, to_label: String, tab_id: String) -> AppResult<()> {
    state.services.registry.transfer(&key, &from_label, &to_label, &tab_id)
}

// 2. Reading and writing

#[tauri::command]
pub async fn read_document(state: State<'_, AppState>, path: String) -> AppResult<ReadResult> {
    blocking(&state.services, move |s| s.read_document(&path)).await
}

#[derive(Serialize)]
pub struct Written {
    baseline: Baseline,
}

#[tauri::command]
pub async fn write_document(state: State<'_, AppState>, path: String, text: String, line_ending: LineEnding, expected: Expected) -> AppResult<Written> {
    blocking(&state.services, move |s| s.write_document(&path, &text, line_ending, &expected).map(|baseline| Written { baseline })).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn save_as(
    state: State<'_, AppState>,
    from_key: Option<String>,
    path: String,
    window_label: String,
    tab_id: String,
    text: String,
    line_ending: LineEnding,
    expected: Expected,
) -> AppResult<SaveAsResult> {
    blocking(&state.services, move |s| s.save_as(from_key.as_deref(), &path, &window_label, &tab_id, &text, line_ending, &expected)).await
}

#[tauri::command]
pub async fn stat_document(state: State<'_, AppState>, path: String) -> AppResult<Option<Baseline>> {
    blocking(&state.services, move |s| s.stat_document(&path)).await
}

#[tauri::command]
pub fn watch(state: State<'_, AppState>, path: String, window_label: String) -> AppResult<()> {
    state.watcher.watch(&path, &window_label)
}

#[tauri::command]
pub fn unwatch(state: State<'_, AppState>, path: String, window_label: String) -> AppResult<()> {
    state.watcher.unwatch(&path, &window_label)
}

// 3. Recovery

#[tauri::command]
pub async fn write_recovery(state: State<'_, AppState>, record: RecoveryRecord) -> AppResult<()> {
    blocking(&state.services, move |s| s.recovery.write(&record)).await
}

#[tauri::command]
pub async fn delete_recovery(state: State<'_, AppState>, doc_id: String, version: u64) -> AppResult<()> {
    blocking(&state.services, move |s| s.recovery.delete(&doc_id, version)).await
}

#[derive(Serialize)]
pub struct Preserved {
    path: String,
}

#[tauri::command]
pub async fn preserve_draft(app: AppHandle, state: State<'_, AppState>, doc_id: String, suggested_name: String, text: String) -> AppResult<Preserved> {
    recovery::check_doc_id(&doc_id)?;
    let now = chrono::Local::now().naive_local();
    let (path, recent) = blocking(&state.services, move |s| s.preserve_draft(&doc_id, &suggested_name, &text, now)).await?;
    broadcast(&app, "recent-changed", &recent);
    Ok(Preserved { path })
}

/// The records classified at startup (each window also gets its share in `get_window_init`).
#[tauri::command]
pub fn take_recovery(state: State<'_, AppState>) -> Vec<RecoveryEntry> {
    state.recovery.clone()
}

// 4. Session and preferences

#[tauri::command]
pub fn report_layout(app: AppHandle, state: State<'_, AppState>, window_label: String, seq: u64, snapshot: Snapshot) {
    let effects = state.coordinator().report_layout(&window_label, seq, snapshot);
    app::run_effects(&app, effects);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInit {
    snapshot: Option<Snapshot>,
    recovery: Vec<RecoveryEntry>,
    pending_opens: Vec<String>,
    prefs: Prefs,
    adopt: Option<Adoption>,
}

#[tauri::command]
pub fn get_window_init(state: State<'_, AppState>, window_label: String) -> WindowInit {
    let (snapshot, recovery, adopt) = {
        let mut init = state.init.lock().expect("init");
        (init.snapshots.remove(&window_label), init.recovery.remove(&window_label).unwrap_or_default(), init.adopt.remove(&window_label))
    };
    let pending_opens = state.coordinator().window_initialized(&window_label);
    WindowInit { snapshot, recovery, pending_opens, prefs: state.services.store.prefs(), adopt }
}

#[tauri::command]
pub fn get_prefs(state: State<'_, AppState>) -> Prefs {
    state.services.store.prefs()
}

#[tauri::command]
pub fn update_prefs(app: AppHandle, state: State<'_, AppState>, patch: Map<String, Value>) -> AppResult<Prefs> {
    let prefs = state.services.store.update_prefs(patch).map_err(|e| AppError::io_at(e, "prefs.json"))?;
    broadcast(&app, "prefs-changed", &prefs);
    Ok(prefs)
}

#[tauri::command]
pub fn add_recent_file(app: AppHandle, state: State<'_, AppState>, path: String) -> AppResult<Recent> {
    let recent = state.services.store.add_recent(&path).map_err(|e| AppError::io_at(e, "recent.json"))?;
    broadcast(&app, "recent-changed", &recent);
    Ok(recent)
}

#[tauri::command]
pub fn get_recent_files(state: State<'_, AppState>) -> Recent {
    state.services.store.recent()
}

#[tauri::command]
pub fn remember_position(state: State<'_, AppState>, path: String, offset: f64) -> AppResult<()> {
    state.services.store.remember_position(&path, offset).map_err(|e| AppError::io_at(e, "positions.json"))
}

#[tauri::command]
pub fn get_position(state: State<'_, AppState>, path: String) -> Option<f64> {
    state.services.store.position(&path)
}

// 5. Close and quit

#[tauri::command]
pub async fn lifecycle_reply(app: AppHandle, state: State<'_, AppState>, id: u64, reply: Reply) -> AppResult<()> {
    let effects = state.coordinator().reply(id, reply)?;
    app::run_effects(&app, effects);
    Ok(())
}

#[tauri::command]
pub async fn request_quit(app: AppHandle, state: State<'_, AppState>, reason: Option<QuitReason>) -> AppResult<()> {
    let effects = state.coordinator().request_quit(reason.unwrap_or(QuitReason::Normal));
    app::run_effects(&app, effects);
    Ok(())
}

// 7. Other

#[tauri::command]
pub fn open_external(url: String) -> AppResult<()> {
    let scheme = url.split_once(':').map(|(s, _)| s.to_ascii_lowercase()).unwrap_or_default();
    if !["http", "https", "mailto"].contains(&scheme.as_str()) {
        return Err(AppError::invalid(format!("only http, https and mailto links open externally: {url}")));
    }
    tauri_plugin_opener::open_url(&url, None::<&str>).map_err(|e| AppError::new("io", e.to_string()))
}

#[tauri::command]
pub fn reveal_in_folder(path: String) -> AppResult<()> {
    let path = pathkey::normalize(&path)?;
    tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|e| AppError::new("io", e.to_string()))
}

/// Documents, images and media that the system opens in a viewer. Anything else (programs,
/// scripts, shortcuts, unknown files) is only shown in its folder.
const SYSTEM_OPEN: [&str; 33] = [
    "pdf", "txt", "md", "markdown", "csv", "tsv", "rtf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "epub",
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "avif", "mp3", "wav", "flac", "m4a", "mp4", "mov",
];

pub fn opens_in_system(path: &Path) -> bool {
    let extension = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    SYSTEM_OPEN.contains(&extension.as_str())
}

#[tauri::command]
pub fn open_with_system(path: String) -> AppResult<()> {
    let path = pathkey::normalize(&path)?;
    if !path.is_file() {
        return Err(AppError::new("not-found", path.display().to_string()));
    }
    let opened = if opens_in_system(&path) {
        tauri_plugin_opener::open_path(&path, None::<&str>)
    } else {
        tauri_plugin_opener::reveal_item_in_dir(&path)
    };
    opened.map_err(|e| AppError::new("io", e.to_string()))
}

fn window(app: &AppHandle, label: &str) -> AppResult<tauri::WebviewWindow> {
    app.get_webview_window(label).ok_or_else(|| AppError::new("not-found", format!("no window {label}")))
}

#[tauri::command]
pub fn set_title(app: AppHandle, window_label: String, title: String) -> AppResult<()> {
    window(&app, &window_label)?.set_title(&title).map_err(|e| AppError::new("io", e.to_string()))
}

fn send<T: Serialize + Clone>(app: &AppHandle, label: &str, event: &str, payload: T) -> AppResult<()> {
    app.emit_to(label, event, payload).map_err(|e| AppError::new("io", format!("{event} to {label}: {e}")))
}

/// Brings a window to the front showing the tab.
#[tauri::command]
pub fn focus_window(app: AppHandle, window_label: String, tab_id: String) -> AppResult<()> {
    window(&app, &window_label)?;
    send(&app, &window_label, "show-tab", serde_json::json!({ "tabId": tab_id }))?;
    app::focus(&app, &window_label);
    Ok(())
}

/// A window with a working folder, next to `beside`, and a tab for it when one is moving there.
fn new_window(app: &AppHandle, state: &AppState, label: &str, beside: &str, workspace: Option<String>, adopt: Option<Adoption>) -> AppResult<()> {
    if !state.coordinator().accepts_windows() {
        return Err(AppError::new("busy", "MD Lite CN is quitting"));
    }
    let layout = serde_json::json!({ "panes": [], "focusedPane": 0, "workspace": workspace });
    {
        let mut init = state.init.lock().expect("init");
        init.snapshots.insert(label.to_string(), serde_json::from_value(layout).expect("an empty layout"));
        init.adopt.extend(adopt.map(|adopt| (label.to_string(), adopt)));
    }
    app::create_window(app, label, Some(beside)).map_err(|e| AppError::new("io", e.to_string()))
}

#[tauri::command]
pub async fn open_window(app: AppHandle, state: State<'_, AppState>, from: tauri::WebviewWindow, workspace: Option<String>) -> AppResult<()> {
    new_window(&app, &state, &app::new_label(), from.label(), workspace, None)
}

#[tauri::command]
pub async fn close_extra_window(app: AppHandle, state: State<'_, AppState>, window_label: String) -> AppResult<()> {
    let effects = state.coordinator().close_extra(&window_label);
    app::run_effects(&app, effects);
    Ok(())
}

#[tauri::command]
pub fn set_floating(app: AppHandle, window_label: String, floating: bool) -> AppResult<()> {
    window(&app, &window_label)?.set_always_on_top(floating).map_err(|e| AppError::new("io", e.to_string()))
}

/// Hands a tab to another window, or to a new one, and waits until that window has it in place.
#[tauri::command]
pub async fn move_tab(
    app: AppHandle,
    state: State<'_, AppState>,
    from: tauri::WebviewWindow,
    to_label: Option<String>,
    workspace: Option<String>,
    payload: Value,
) -> AppResult<()> {
    let label = to_label.clone().unwrap_or_else(app::new_label);
    let (id, mut answer) = state.moves.begin(&label);
    let adoption = Adoption { id, payload };
    match to_label {
        Some(_) => send(&app, &label, "adopt-tab", adoption)?,
        None => new_window(&app, &state, &label, from.label(), workspace, Some(adoption))?,
    }
    match answer.recv().await {
        Some(Ok(())) => app::focus(&app, &label),
        Some(Err(message)) => return Err(AppError::new("io", message)),
        None => return Err(AppError::new("not-found", "the other window closed")),
    }
    Ok(())
}

#[tauri::command]
pub fn adopt_reply(state: State<'_, AppState>, id: String, error: Option<String>) {
    state.moves.finish(&id, error.map_or(Ok(()), Err));
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnderPointer {
    window_label: String,
    x: f64,
    y: f64,
}

/// The other document window a tab is being dragged over, which is told so it can show the place.
#[tauri::command]
pub fn window_under_pointer(app: AppHandle, window_label: String) -> AppResult<Option<UnderPointer>> {
    let place = || -> tauri::Result<Option<UnderPointer>> {
        let at = app.cursor_position()?;
        let Some(window) = app::window_at(&app, at).filter(|w| w.label() != window_label) else { return Ok(None) };
        let (origin, scale) = (window.inner_position()?, window.scale_factor()?);
        let (x, y) = ((at.x - f64::from(origin.x)) / scale, (at.y - f64::from(origin.y)) / scale);
        Ok(Some(UnderPointer { window_label: window.label().to_string(), x, y }))
    };
    let under = place().map_err(|e| AppError::new("io", e.to_string()))?;
    if let Some(under) = &under {
        send(&app, &under.window_label, "tab-over", serde_json::json!({ "x": under.x, "y": under.y }))?;
    }
    Ok(under)
}

#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

const IMAGE_EXTENSIONS: [&str; 9] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"];

/// A local image reference of a document as an absolute path: `file://` URLs, percent escapes,
/// queries and fragments handled, relative paths taken from the document's folder.
pub fn asset_path(doc_path: &str, src: &str) -> AppResult<PathBuf> {
    let src = src.strip_prefix("file://").unwrap_or(src);
    if src.contains("://") || src.starts_with("data:") {
        return Err(AppError::invalid(format!("not a local file: {src}")));
    }
    let src = src.split(['?', '#']).next().unwrap_or_default();
    let decoded = percent_encoding::percent_decode_str(src).decode_utf8_lossy().into_owned();
    // `file:///C:/x.png` leaves `/C:/x.png`.
    let decoded = if cfg!(windows) && decoded.as_bytes().get(2) == Some(&b':') { decoded[1..].to_string() } else { decoded };
    let joined = if Path::new(&decoded).is_absolute() {
        PathBuf::from(decoded)
    } else {
        let doc = pathkey::normalize(doc_path)?;
        doc.parent().ok_or_else(|| AppError::invalid(format!("not a file path: {doc_path}")))?.join(decoded)
    };
    let path = pathkey::normalize(&joined.to_string_lossy())?;
    let extension = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        return Err(AppError::new("not-an-image", path.display().to_string()));
    }
    Ok(path)
}

/// Resolves the image and lets the asset protocol serve exactly that file.
#[tauri::command]
pub fn resolve_asset(app: AppHandle, doc_path: String, src: String) -> AppResult<String> {
    let path = asset_path(&doc_path, &src)?;
    if !path.is_file() {
        return Err(AppError::new("not-found", path.display().to_string()));
    }
    app.asset_protocol_scope().allow_file(&path).map_err(|e| AppError::new("io", e.to_string()))?;
    Ok(path.to_string_lossy().into_owned())
}

// Working folder tree (kept from 0.4.2; the Svelte sidebar still needs it in phase 0).

#[derive(Serialize)]
pub struct Node {
    name: String,
    path: String,
    dir: bool,
    children: Vec<Node>,
}

const SKIPPED: [&str; 16] = [
    "node_modules", ".git", ".build", "build", "dist", "DerivedData", "Pods", ".next", "target", "vendor", ".venv", "venv", "__pycache__", ".swiftpm",
    "Carthage", "bin",
];
const MARKDOWN: [&str; 4] = ["md", "markdown", "mdown", "mkd"];

fn scan(folder: &Path, depth: usize, budget: &mut usize) -> Vec<Node> {
    if depth >= 10 || *budget == 0 {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(folder) else { return Vec::new() };
    let (mut folders, mut files) = (Vec::new(), Vec::new());
    for entry in entries.flatten() {
        if *budget == 0 {
            break;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let Ok(kind) = entry.file_type() else { continue };
        let path = entry.path();
        if kind.is_dir() {
            if SKIPPED.contains(&name.as_str()) {
                continue;
            }
            let children = scan(&path, depth + 1, budget);
            if !children.is_empty() {
                folders.push(Node { name, path: path.to_string_lossy().to_string(), dir: true, children });
            }
        } else if kind.is_file() {
            let extension = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
            if MARKDOWN.contains(&extension.as_str()) {
                *budget -= 1;
                files.push(Node { name, path: path.to_string_lossy().to_string(), dir: false, children: Vec::new() });
            }
        }
    }
    folders.sort_by_key(|node| node.name.to_lowercase());
    files.sort_by_key(|node| node.name.to_lowercase());
    folders.extend(files);
    folders
}

/// Markdown files under a working folder, as a tree (hidden and generated folders skipped).
#[tauri::command]
pub fn list_markdown(path: String) -> AppResult<Vec<Node>> {
    if !Path::new(&path).is_dir() {
        return Err(AppError::new("not-a-folder", path));
    }
    let mut budget = 4000usize;
    Ok(scan(Path::new(&path), 0, &mut budget))
}

#[tauri::command]
pub fn is_dir(path: String) -> bool {
    Path::new(&path).is_dir()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn asset_paths() {
        assert_eq!(asset_path("/docs/a/readme.md", "img/x%20y.png?v=1#top").unwrap(), PathBuf::from("/docs/a/img/x y.png"));
        assert_eq!(asset_path("/docs/a/readme.md", "../pic.svg").unwrap(), PathBuf::from("/docs/pic.svg"));
        assert_eq!(asset_path("/docs/a/readme.md", "file:///tmp/p.jpg").unwrap(), PathBuf::from("/tmp/p.jpg"));
        assert_eq!(asset_path("/docs/a/readme.md", "https://x/p.png").unwrap_err().code, "invalid-argument");
        assert_eq!(asset_path("/docs/a/readme.md", "notes.md").unwrap_err().code, "not-an-image");
    }

    #[test]
    fn executables_are_only_revealed() {
        assert!(opens_in_system(Path::new("/a/report.PDF")));
        for name in ["setup.exe", "run.bat", "x.ps1", "link.lnk", "tool.sh", "noext"] {
            assert!(!opens_in_system(Path::new(name)), "{name}");
        }
    }
}
