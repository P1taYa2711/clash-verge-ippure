use super::CmdResult;
use crate::{
    cmd::StringifyErr as _,
    core::{
        SilentUpdater,
        migration::{self, LegacyMigrationResult, LegacyMigrationStatus},
        updater::{AppUpdatePolicy, DownloadEvent, InstallUpdateOutcome},
    },
    feat,
    utils::dirs,
};
use tauri::{AppHandle, Manager as _, ipc::Channel};
use tristr::alias::String;

#[tauri::command]
#[specta::specta]
pub async fn open_app_dir() -> CmdResult<()> {
    let app_dir = dirs::app_home_dir().stringify_err()?;
    open::that(app_dir).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn open_core_dir() -> CmdResult<()> {
    // A downloaded core lives in its own data directory, not beside the app.
    let core = crate::config::Config::verge().await.latest_arc().get_valid_clash_core();
    let core_dir = dirs::clash_core_path(&core).stringify_err()?;
    let core_dir = core_dir.parent().ok_or("failed to get core dir")?;
    open::that(core_dir).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn open_logs_dir() -> CmdResult<()> {
    let log_dir = dirs::app_logs_dir().stringify_err()?;
    open::that(log_dir).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn open_devtools(app_handle: AppHandle) {
    if let Some(window) = app_handle.get_webview_window("main") {
        if !window.is_devtools_open() {
            window.open_devtools();
        } else {
            window.close_devtools();
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn exit_app() {
    feat::quit().await;
}

#[tauri::command]
#[specta::specta]
pub async fn restart_app() -> CmdResult<()> {
    feat::restart_app().await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn restart_portable_for_tun() -> CmdResult<bool> {
    #[cfg(windows)]
    {
        feat::restart_portable_for_tun().await.stringify_err()
    }
    #[cfg(not(windows))]
    Err("Portable TUN restart requires Windows".into())
}

#[tauri::command]
#[specta::specta]
pub fn get_app_update_policy(app_handle: AppHandle) -> AppUpdatePolicy {
    SilentUpdater::policy(&app_handle)
}

#[tauri::command]
#[specta::specta]
pub fn get_legacy_migration_status() -> CmdResult<LegacyMigrationStatus> {
    migration::get_legacy_migration_status().stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn migrate_legacy_config() -> CmdResult<LegacyMigrationResult> {
    migration::migrate_legacy_config().await.stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn dismiss_legacy_migration() -> CmdResult<()> {
    migration::dismiss_legacy_migration().stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn rollback_legacy_migration() -> CmdResult<()> {
    migration::rollback_legacy_migration().await.stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn get_portable_auto_launch_status() -> CmdResult<crate::core::autostart::PortableAutoLaunchStatus> {
    crate::core::autostart::get_portable_auto_launch_status()
        .await
        .stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn cleanup_portable_auto_launch() -> CmdResult<crate::core::autostart::PortableAutoLaunchCleanupReport> {
    crate::core::autostart::cleanup_portable_auto_launch()
        .await
        .stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn take_runtime_conflict_notice() -> Option<std::string::String> {
    crate::config::port::take_runtime_conflict_notice()
}

#[tauri::command]
#[specta::specta]
pub async fn install_update(
    app_handle: AppHandle,
    version: std::string::String,
    on_event: Channel<DownloadEvent>,
) -> CmdResult<InstallUpdateOutcome> {
    SilentUpdater::global()
        .install_update(&app_handle, &version, |event| {
            let _ = on_event.send(event);
        })
        .await
        .stringify_err()
}

#[tauri::command]
#[specta::specta]
pub fn cancel_update_download() {
    SilentUpdater::global().cancel_download();
}

#[tauri::command]
#[specta::specta]
pub fn get_app_dir() -> CmdResult<std::string::String> {
    let app_home_dir = dirs::app_home_dir().stringify_err()?.to_string_lossy().into();
    Ok(app_home_dir)
}

#[tauri::command]
#[specta::specta]
pub async fn download_icon_cache(
    url: std::string::String,
    name: std::string::String,
) -> CmdResult<std::string::String> {
    let url: String = url.into();
    let name: String = name.into();
    feat::download_icon_cache(url, name).await.map(Into::into)
}

#[tauri::command]
#[specta::specta]
pub async fn copy_icon_file(path: std::string::String, icon_info: feat::IconInfo) -> CmdResult<std::string::String> {
    let path: String = path.into();
    feat::copy_icon_file(path, icon_info).await.map(Into::into)
}
