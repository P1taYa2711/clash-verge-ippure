use crate::{config::Config, core::handle::Handle};
use anyhow::Result;
use clash_verge_logging::{Type, logging};

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PortableAutoLaunchStatus {
    pub is_portable: bool,
    pub has_registry_entry: bool,
    pub has_user_task: bool,
    pub has_admin_task: bool,
    pub stale_target: bool,
    pub registered_target: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PortableAutoLaunchCleanupReport {
    pub removed_registry_entries: u32,
    pub removed_scheduled_tasks: u32,
    pub requires_admin_for_elevated_task: bool,
}

#[cfg(any(windows, test))]
pub(crate) fn extract_executable_from_run_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('"') {
        let end = rest.find('"')?;
        let candidate = rest[..end].trim();
        (!candidate.is_empty()).then(|| candidate.to_owned())
    } else {
        let candidate = trimmed.split_whitespace().next()?.trim();
        (!candidate.is_empty()).then(|| candidate.to_owned())
    }
}

#[cfg(any(windows, test))]
pub(crate) fn extract_command_from_task_xml(xml: &str) -> Option<String> {
    let lower = xml.to_ascii_lowercase();
    let start_tag = lower.find("<command>")?;
    let value_start = start_tag + "<command>".len();
    let end_rel = lower[value_start..].find("</command>")?;
    let raw = xml[value_start..value_start + end_rel].trim();
    if raw.is_empty() {
        return None;
    }
    let unescaped = raw
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&");
    extract_executable_from_run_value(&unescaped).or(Some(unescaped))
}

#[cfg(any(windows, test))]
pub(crate) fn is_portable_autostart_target_stale(target: &str, exists: impl FnOnce(&str) -> bool) -> bool {
    let trimmed = target.trim();
    trimmed.is_empty() || !exists(trimmed)
}

pub async fn update_launch() -> Result<()> {
    let enable_auto_launch = { Config::verge().await.latest_arc().enable_auto_launch };
    let is_enable = enable_auto_launch.unwrap_or(false);
    logging!(info, Type::System, "Setting auto-launch enabled state to: {is_enable}");

    let app_handle = Handle::app_handle();
    cfg_select! {
        target_os = "windows" => {
            use crate::utils::schtasks;
            use tauri_plugin_clash_verge_sysinfo::is_current_app_handle_admin;

            let is_admin = is_current_app_handle_admin(app_handle);
            schtasks::set_auto_launch(is_enable, is_admin).await?;
        }
        _ => {
            use clash_verge_logging::logging_error;
            use tauri_plugin_autostart::ManagerExt as _;

            let autostart_manager = app_handle.autolaunch();
            if is_enable {
                logging_error!(Type::System, "{:?}", autostart_manager.enable());
            } else {
                logging_error!(Type::System, "{:?}", autostart_manager.disable());
            }
        }
    }

    Ok(())
}

#[cfg_attr(not(target_os = "windows"), allow(clippy::unused_async))]
pub async fn get_portable_auto_launch_status() -> Result<PortableAutoLaunchStatus> {
    if !crate::utils::dirs::is_portable_mode() {
        return Ok(PortableAutoLaunchStatus::default());
    }
    #[cfg(target_os = "windows")]
    {
        tokio::task::spawn_blocking(crate::utils::schtasks::inspect_portable_auto_launch).await?
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(PortableAutoLaunchStatus {
            is_portable: true,
            ..PortableAutoLaunchStatus::default()
        })
    }
}

pub async fn cleanup_portable_auto_launch() -> Result<PortableAutoLaunchCleanupReport> {
    if !crate::utils::dirs::is_portable_mode() {
        return Ok(PortableAutoLaunchCleanupReport::default());
    }

    #[cfg(target_os = "windows")]
    let report = {
        let is_admin = tauri_plugin_clash_verge_sysinfo::is_current_app_handle_admin(Handle::app_handle());
        tokio::task::spawn_blocking(move || crate::utils::schtasks::cleanup_portable_auto_launch(is_admin)).await??
    };
    #[cfg(not(target_os = "windows"))]
    let report = PortableAutoLaunchCleanupReport::default();

    let verge = Config::verge().await;
    if verge.latest_arc().enable_auto_launch.unwrap_or(false) {
        verge.edit_draft(|draft| {
            draft.enable_auto_launch = Some(false);
        });
        verge.apply();
        verge.data_arc().save_file().await?;
        Handle::refresh_verge();
    }

    Ok(report)
}

#[cfg_attr(not(target_os = "windows"), allow(clippy::unused_async))]
pub async fn reconcile_portable_auto_launch_on_startup() {
    #[cfg(target_os = "windows")]
    if let Err(error) = crate::utils::schtasks::cleanup_stale_portable_auto_launch_on_startup().await {
        logging!(
            warn,
            Type::Setup,
            "Failed to clean stale portable auto-launch entries: {error:#}"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::{extract_command_from_task_xml, extract_executable_from_run_value, is_portable_autostart_target_stale};

    #[test]
    fn parses_quoted_and_unquoted_run_entries() {
        assert_eq!(
            extract_executable_from_run_value(r#""C:\Tools\Clash 3D\Clash 3D.exe" --silent"#).as_deref(),
            Some(r"C:\Tools\Clash 3D\Clash 3D.exe")
        );
        assert_eq!(
            extract_executable_from_run_value(r"D:\Clash3D.exe").as_deref(),
            Some(r"D:\Clash3D.exe")
        );
        assert_eq!(extract_executable_from_run_value("   "), None);
    }

    #[test]
    fn parses_task_scheduler_command_and_xml_entities() {
        let xml = r"<Actions><Exec><Command>&quot;C:\Apps\A &amp; B\Clash 3D.exe&quot;</Command></Exec></Actions>";
        assert_eq!(
            extract_command_from_task_xml(xml).as_deref(),
            Some(r"C:\Apps\A & B\Clash 3D.exe")
        );
        assert_eq!(extract_command_from_task_xml("<Actions />"), None);
    }

    #[test]
    fn detects_stale_portable_autostart_targets() {
        assert!(is_portable_autostart_target_stale("", |_| true));
        assert!(is_portable_autostart_target_stale(r"D:\Old\Clash 3D.exe", |_| false));
        assert!(!is_portable_autostart_target_stale(r"D:\Current\Clash 3D.exe", |_| {
            true
        }));
    }
}
