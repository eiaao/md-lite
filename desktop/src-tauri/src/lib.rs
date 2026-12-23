mod app;
mod commands;
mod disk;
mod encoding;
mod error;
mod folder;
mod git;
mod history;
mod lifecycle;
mod notes;
mod pathkey;
mod picture;
mod print;
mod recovery;
mod registry;
mod services;
mod session;
mod store;
mod terminal;
mod update;
mod watch;
mod web;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The single-instance plugin goes first so a second process hands over its arguments
    // before anything else starts.
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(app::second_instance))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| app::setup(app.handle()))
        .on_window_event(app::window_event)
        .invoke_handler(tauri::generate_handler![
            commands::claim_open,
            commands::commit_open,
            commands::cancel_open,
            commands::release,
            commands::transfer_owner,
            commands::read_document,
            commands::read_text,
            commands::picture_png,
            commands::write_document,
            commands::save_as,
            commands::stat_document,
            commands::watch,
            commands::unwatch,
            commands::write_recovery,
            commands::delete_recovery,
            commands::preserve_draft,
            commands::take_recovery,
            commands::report_layout,
            commands::get_window_init,
            commands::get_prefs,
            commands::update_prefs,
            commands::add_recent_file,
            commands::get_recent_files,
            commands::remember_position,
            commands::get_position,
            commands::lifecycle_reply,
            commands::request_quit,
            commands::open_external,
            commands::reveal_in_folder,
            commands::open_with_system,
            commands::set_title,
            commands::focus_window,
            commands::open_window,
            commands::close_window,
            commands::set_floating,
            commands::move_tab,
            commands::adopt_reply,
            commands::window_under_pointer,
            commands::app_version,
            commands::resolve_asset,
            commands::scan_folder,
            commands::git_status,
            commands::git_lines,
            commands::find_folder,
            commands::add_recent_folder,
            commands::remove_recent_folder,
            commands::clear_recent_folders,
            commands::remember_folder_tabs,
            commands::folder_tabs,
            commands::other_windows,
            commands::close_tab_in,
            commands::remove_recent_file,
            commands::clear_recent_files,
            commands::toggle_favorite,
            commands::search_files,
            commands::find_mentions,
            commands::first_file,
            commands::create_note,
            commands::duplicate_file,
            commands::copy_file,
            commands::save_image,
            commands::add_image,
            commands::file_versions,
            commands::version_text,
            commands::keep_version,
            commands::is_dir,
            commands::fetch_page,
            commands::list_terminals,
            commands::open_terminal,
            commands::run_script,
            commands::stop_run,
            commands::set_fullscreen,
            commands::print_pdf,
            commands::update_installable,
            commands::ready_update,
            commands::download_update,
            commands::just_updated
        ])
        .build(tauri::generate_context!())
        .expect("error while starting MD Lite CN")
        .run(app::run_event);
}
