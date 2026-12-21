mod app;
mod commands;
mod disk;
mod error;
mod lifecycle;
mod pathkey;
mod recovery;
mod registry;
mod services;
mod session;
mod store;
mod watch;

macro_rules! handlers {
    ($($extra:path),*) => {
        tauri::generate_handler![
            commands::claim_open,
            commands::commit_open,
            commands::cancel_open,
            commands::release,
            commands::transfer_owner,
            commands::read_document,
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
            commands::app_version,
            commands::resolve_asset,
            commands::list_markdown,
            commands::is_dir
            $(, $extra)*
        ]
    };
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The single-instance plugin goes first so a second process hands over its arguments
    // before anything else starts.
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(app::second_instance))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| app::setup(app.handle()))
        .on_window_event(app::window_event);
    #[cfg(debug_assertions)]
    let builder = builder.invoke_handler(handlers!(commands::dev_open_second_window));
    #[cfg(not(debug_assertions))]
    let builder = builder.invoke_handler(handlers!());
    builder
        .build(tauri::generate_context!())
        .expect("error while starting MD Lite CN")
        .run(app::run_event);
}
