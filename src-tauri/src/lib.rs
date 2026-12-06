#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod commands;
mod git;
mod java_library;
mod leetcode;
mod models;
mod project_search;
mod repository;
mod runner;
mod security;
mod update;
mod watcher;

use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_window_state::{AppHandleExt, Builder as WindowStateBuilder, StateFlags};

/// Starts the desktop application.
///
/// Feature modules and Tauri commands can be registered on this builder as
/// the editor grows, keeping the application entry point intentionally small.
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            WindowStateBuilder::default()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION)
                .build(),
        )
        .manage(watcher::RepositoryWatcher::default())
        .setup(|app| {
            if let Ok(log_dir) = app.path().app_log_dir() {
                leetcode::set_request_log_dir(log_dir);
            }
            if let Some(window) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                // The updater can terminate the process without a normal exit event.
                // Register after the plugin has restored the initial window geometry.
                window.on_window_event(move |event| {
                    if matches!(event, WindowEvent::Resized(_) | WindowEvent::Moved(_)) {
                        if let Err(error) =
                            handle.save_window_state(StateFlags::SIZE | StateFlags::POSITION)
                        {
                            eprintln!("Could not save window geometry: {error}");
                        }
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::choose_repository,
            commands::open_repository_permission_settings,
            commands::validate_project,
            commands::fetch_daily_problem,
            commands::fetch_problem_by_slug,
            commands::list_problem_files,
            commands::search_project,
            commands::inspect_ps_library,
            commands::inspect_java_type_members,
            commands::read_problem_file,
            commands::create_problem_file,
            commands::save_problem_file,
            commands::delete_problem_file,
            commands::duplicate_problem_file,
            commands::rename_problem_file,
            commands::list_git_changes,
            commands::discard_git_changes,
            commands::show_in_file_manager,
            commands::get_git_diff,
            commands::commit_git,
            commands::pull_git,
            commands::push_git,
            commands::count_unpushed_git_commits,
            commands::run_problem_test,
            commands::stop_problem_test,
            commands::check_problem_diagnostics,
            commands::watch_repository,
            commands::unwatch_repository,
            update::check_for_update,
            update::build_update,
            update::apply_update,
            ai::ai_status,
            ai::ai_save_key,
            ai::ai_clear_key,
            ai::ai_test_key,
            ai::ai_list_models,
            ai::ai_generate_tests,
            ai::ai_review_code,
            ai::ai_review_follow_up,
            ai::ai_usage,
        ])
        .build(tauri::generate_context!())
        .expect("error while running leetcoder")
        .run(|_app, event| {
            if let RunEvent::Exit = event {
                update::cancel_running_build();
            }
        });
}
