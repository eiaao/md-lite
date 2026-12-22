//! Keeping MD Lite up to date (macOS Updater). The new installer is downloaded and checked while
//! the app is in use, and run once every window has closed. Only one signed with this project's
//! key is accepted (tauri.conf.json, plugins.updater).

use crate::app::AppState;
use crate::error::{AppError, AppResult};
use serde_json::json;
use std::path::PathBuf;
use tauri::async_runtime::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The checked installer waiting to be run. Held during a download, so there is only ever one.
#[derive(Default)]
pub struct Updates(Mutex<Option<(Update, Vec<u8>)>>);

fn failed(err: tauri_plugin_updater::Error) -> AppError {
    AppError::new("update", err.to_string())
}

/// Whether this copy can be replaced: one put in place by the installer (which leaves its
/// uninstaller beside it), or an AppImage. An `.exe` on its own is the user's to replace.
pub fn installable() -> bool {
    if cfg!(windows) {
        std::env::current_exe().is_ok_and(|exe| exe.with_file_name("uninstall.exe").is_file())
    } else {
        std::env::var_os("APPIMAGE").is_some()
    }
}

/// The version that is ready to install, if any. Not while one is on its way.
pub fn ready(app: &AppHandle) -> Option<String> {
    app.state::<AppState>().updates.0.try_lock().ok()?.as_ref().map(|(update, _)| update.version.clone())
}

/// Downloads and checks the newest release, telling every window how far along it is
/// (`update-progress`, from 0 to 1) and when it can be installed (`update-ready`).
pub async fn download(app: &AppHandle) -> AppResult<Option<String>> {
    let state = app.state::<AppState>();
    let mut waiting = state.updates.0.lock().await;
    if let Some((update, _)) = waiting.as_ref() {
        return Ok(Some(update.version.clone()));
    }
    let Some(update) = app.updater().map_err(failed)?.check().await.map_err(failed)? else { return Ok(None) };
    let (mut received, mut told) = (0, 0);
    let bytes = update
        .download(
            |chunk, total| {
                received += chunk as u64;
                let percent = total.map_or(0, |total| received * 100 / total.max(1));
                if percent > told {
                    told = percent;
                    let _ = app.emit("update-progress", json!({ "fraction": percent as f64 / 100.0 }));
                }
            },
            || (),
        )
        .await
        .map_err(failed)?;
    let version = update.version.clone();
    *waiting = Some((update, bytes));
    let _ = app.emit("update-ready", json!({ "version": version }));
    Ok(Some(version))
}

/// Runs the installer that is ready, which ends this process; returns when there is none or it
/// cannot be started. The session is on disk and the windows are done by now.
pub fn install(app: &AppHandle, restart: bool) -> AppResult<()> {
    let waiting = app.state::<AppState>().updates.0.try_lock().ok().and_then(|mut waiting| waiting.take());
    let Some((update, bytes)) = waiting else { return Ok(()) };
    let mark = mark(app)?;
    std::fs::write(&mark, app.package_info().version.to_string()).map_err(|e| AppError::io_at(e, mark.display()))?;
    update.restart_after_install(restart).install(bytes).map_err(failed)?;
    // Only an AppImage gets here: it was replaced in place.
    if restart {
        app.restart();
    }
    Ok(())
}

/// Holds the version an update came from, until the next start.
fn mark(app: &AppHandle) -> AppResult<PathBuf> {
    Ok(app.path().app_data_dir().map_err(|e| AppError::new("io", e.to_string()))?.join("updated-from"))
}

/// Whether this is the first start after an update; true for one window only.
pub fn just_updated(app: &AppHandle) -> AppResult<bool> {
    let mark = mark(app)?;
    let Ok(before) = std::fs::read_to_string(&mark) else { return Ok(false) };
    // The window that removes the file is the one that tells.
    Ok(std::fs::remove_file(&mark).is_ok() && before != app.package_info().version.to_string())
}
