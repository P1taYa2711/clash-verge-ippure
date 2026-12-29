//! Reconciles TUN with current Core and Service availability.

use crate::core::notify::NoticeStatus;

use std::{
    mem::DropGuard,
    net::{IpAddr, Ipv4Addr},
    sync::{
        LazyLock,
        atomic::{AtomicBool, Ordering},
    },
};

use anyhow::{Result, bail};
use clash_verge_logging::{Type, logging};
use clash_verge_task::scheduled_task::{self, CoalescingJob};
use network_interface::NetworkInterfaceConfig as _;

use crate::{
    config::{Config, IVerge},
    core::{CoreManager, handle::Handle, manager::RunningMode, runstate::RUN_STATE},
    process::AsyncHandler,
};

const KNOWN_TUN_INTERFACE_NAMES: [&str; 6] = ["mihomo", "meta", "clash", "clash-verge", "clash 3d", "clash3d"];
const CLASH_FAKE_TUN_IP: Ipv4Addr = Ipv4Addr::new(198, 18, 0, 1);

/// Prevents recursive runtime disable writes.
static DISABLING_TUN: AtomicBool = AtomicBool::new(false);

static TUN_RECONCILE: LazyLock<CoalescingJob> = LazyLock::new(|| {
    AsyncHandler::start_driver(scheduled_task::coalescing(reconcile_tun_availability, || {
        logging!(error, Type::Core, "TUN reconciliation panicked");
    }))
});

pub(crate) fn request_tun_reconciliation() {
    // The internal disable can publish Run State as part of its own effects.
    if !DISABLING_TUN.load(Ordering::Acquire) {
        TUN_RECONCILE.request();
    }
}

pub(crate) fn find_external_tun_interface(
    interfaces: &[(String, Vec<IpAddr>)],
    configured_device: Option<&str>,
) -> Option<String> {
    let configured = configured_device.map(str::trim).filter(|name| !name.is_empty());
    for (name, addresses) in interfaces {
        let trimmed = name.trim();
        let matches_configured = configured.is_some_and(|target| trimmed.eq_ignore_ascii_case(target));
        let matches_known = KNOWN_TUN_INTERFACE_NAMES
            .iter()
            .any(|known| trimmed.eq_ignore_ascii_case(known));
        let matches_fake_ip = addresses.contains(&IpAddr::V4(CLASH_FAKE_TUN_IP));
        if matches_configured || matches_known || matches_fake_ip {
            return Some(trimmed.to_owned());
        }
    }
    None
}

async fn our_core_owns_tun() -> bool {
    if matches!(*CoreManager::global().get_running_mode(), RunningMode::NotRunning) {
        return false;
    }
    Handle::mihomo()
        .get_base_config()
        .await
        .is_ok_and(|config| config.tun.enable)
}

async fn detect_external_tun_conflict() -> Option<String> {
    if our_core_owns_tun().await {
        return None;
    }
    let configured_device = {
        let clash = Config::clash().await.latest_arc();
        clash
            .0
            .get("tun")
            .and_then(serde_yaml_ng::Value::as_mapping)
            .and_then(|tun| tun.get("device"))
            .and_then(serde_yaml_ng::Value::as_str)
            .map(str::to_owned)
    };
    let interfaces = match AsyncHandler::spawn_blocking(network_interface::NetworkInterface::show).await {
        Ok(Ok(list)) => list
            .into_iter()
            .map(|iface| (iface.name, iface.addr.into_iter().map(|addr| addr.ip()).collect()))
            .collect::<Vec<_>>(),
        Ok(Err(error)) => {
            logging!(
                warn,
                Type::Setup,
                "Failed to inspect network interfaces for TUN conflict: {error}"
            );
            return None;
        }
        Err(error) => {
            logging!(warn, Type::Setup, "TUN conflict inspection task failed: {error}");
            return None;
        }
    };
    find_external_tun_interface(&interfaces, configured_device.as_deref())
}

pub(super) async fn ensure_no_external_tun_conflict() -> Result<()> {
    if let Some(interface_name) = detect_external_tun_conflict().await {
        bail!(
            "TUN interface conflict detected ({interface_name}). Another instance or VPN may already own TUN; Clash 3D did not overwrite it."
        );
    }
    Ok(())
}

/// Turn TUN off when startup confirms the Service is absent, so the Core can start on Sidecar.
///
/// Runs before the runtime config is generated.
pub async fn reconcile_startup_tun_availability() {
    // Read fresh state after prior config writes complete.
    let _config_write = Config::lock_config_write().await;
    let tun_enabled = Config::verge().await.data_arc().enable_tun_mode.unwrap_or(false);
    if RUN_STATE.state().startup_tun_should_be_disabled(tun_enabled) {
        logging!(
            info,
            Type::Setup,
            "Service is not installed; turning TUN mode off so the Core can start on Sidecar"
        );
        // Write the preference only: a patch would reach update_config_checked, which with no Core to
        // reload starts one ahead of the rest of startup, and rolls the write back if that fails.
        if let Err(error) = Config::disable_tun_and_persist().await {
            logging!(error, Type::Setup, "failed to turn TUN mode off at startup: {error:#}");
        }
        return;
    }

    if tun_enabled && let Some(interface_name) = detect_external_tun_conflict().await {
        logging!(
            warn,
            Type::Setup,
            "External TUN interface ({interface_name}) detected at startup; disabling TUN without overwriting it"
        );
        if let Err(error) = Config::disable_tun_and_persist().await {
            logging!(
                error,
                Type::Setup,
                "failed to disable conflicting TUN mode at startup: {error:#}"
            );
        }
        crate::config::port::record_runtime_conflict(format!(
            "TUN interface conflict detected ({interface_name}). Another instance may already own TUN; Clash 3D disabled TUN for this startup and did not overwrite it."
        ));
    }
}

/// Request consent before stopping the running core. No preference is staged on disk.
#[cfg(windows)]
pub async fn restart_portable_for_tun() -> Result<bool> {
    use crate::utils::{dirs, portable_restart, server};
    use anyhow::ensure;
    static RESTARTING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = RESTARTING.try_lock()?;
    ensure!(
        dirs::is_portable_mode() && !RUN_STATE.state().tun_capable(),
        "Portable elevation is not required"
    );
    ensure!(!Handle::global().is_exiting(), "Already exiting");
    ensure_no_external_tun_conflict().await?;
    let Some(child) = AsyncHandler::spawn_blocking(portable_restart::launch).await?? else {
        return Ok(false);
    };
    if Handle::global().is_exiting() || RUN_STATE.state().tun_capable() {
        child.cancel();
        return Ok(false);
    }
    if !super::run_exit_cleanup_flow(NoticeStatus::AppRestartCoreStopFailed)
        .await
        .core_stopped
    {
        child.cancel();
        return Ok(false);
    }
    if let Err(error) = child.commit() {
        Handle::global().clear_is_exiting();
        super::restart_clash_core().await;
        return Err(error);
    }
    server::shutdown_embedded_server();
    Handle::app_handle().exit(0);
    Ok(true)
}

pub(crate) async fn resume_portable_tun() {
    if !crate::utils::dirs::is_portable_mode() || !RUN_STATE.state().is_admin {
        return;
    }
    // Never toggle an existing setting off. Use normal conflict detection and rollback.
    if Config::verge().await.data_arc().enable_tun_mode == Some(true) {
        return;
    }
    let patch = IVerge {
        enable_tun_mode: Some(true),
        ..IVerge::default()
    };
    match super::patch_verge(&patch, false).await {
        Ok(()) => Handle::refresh_verge(),
        Err(error) => Handle::notice(NoticeStatus::SetConfigError, format!("{error:#}")),
    }
}

/// Disable TUN when the current settled Run State cannot support it.
pub async fn reconcile_tun_availability() {
    if DISABLING_TUN.load(Ordering::Acquire) {
        return;
    }

    // Re-read state and committed config after prior writes complete.
    let config_write = Config::lock_config_write().await;
    let state = RUN_STATE.state();

    // Startup uses the narrower path above, before a Core is running.
    if matches!(state.mode, RunningMode::NotRunning) {
        return;
    }

    // Legacy writers may still hold an uncommitted draft.
    let tun_enabled = Config::verge().await.data_arc().enable_tun_mode.unwrap_or(false);
    if !state.tun_should_be_disabled(tun_enabled) {
        return;
    }

    // Suppress recursive requests while the config lock serializes writers.
    DISABLING_TUN.store(true, Ordering::Release);
    let _disabling_tun = DropGuard::new((), |()| {
        DISABLING_TUN.store(false, Ordering::Release);
    });

    logging!(
        info,
        Type::Core,
        "TUN mode cannot work in the current run state; turning it off"
    );
    let patch = IVerge {
        enable_tun_mode: Some(false),
        ..IVerge::default()
    };

    // Skip recursive reconciliation for this internal patch.
    match super::apply_verge_patch_locked(&config_write, &patch, false).await {
        Ok(()) => Handle::notice(NoticeStatus::TunModeAutoDisabled, ""),
        Err(error) => {
            logging!(error, Type::Core, "failed to turn TUN mode off: {error:#}");
            Handle::notice(NoticeStatus::TunModeAutoDisableFailed, "");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::find_external_tun_interface;
    use std::net::{IpAddr, Ipv4Addr};

    #[test]
    fn detects_configured_known_and_fake_ip_tun_interfaces() {
        let interfaces = vec![
            ("eth0".to_owned(), vec![IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10))]),
            ("utun0".to_owned(), vec![IpAddr::V4(Ipv4Addr::new(10, 0, 0, 2))]),
        ];
        assert_eq!(find_external_tun_interface(&interfaces, Some("Meta")), None);

        let configured = vec![("CustomTun".to_owned(), vec![])];
        assert_eq!(
            find_external_tun_interface(&configured, Some("customtun")).as_deref(),
            Some("CustomTun")
        );

        let known = vec![("Mihomo".to_owned(), vec![])];
        assert_eq!(find_external_tun_interface(&known, None).as_deref(), Some("Mihomo"));

        let fake_ip = vec![("wintun7".to_owned(), vec![IpAddr::V4(Ipv4Addr::new(198, 18, 0, 1))])];
        assert_eq!(find_external_tun_interface(&fake_ip, None).as_deref(), Some("wintun7"));
    }
}
