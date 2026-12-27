use crate::core::{CoreManager, handle, manager::RunningMode};
use anyhow::Result;
use async_trait::async_trait;
use clash_verge_logging::{Type, logging};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use tauri::Manager as _;

#[cfg(not(debug_assertions))]
pub static APP_ID: &str = "io.github.p1taya2711.clash-3d";
#[cfg(not(debug_assertions))]
pub static BACKUP_DIR: &str = "clash-3d-backup";
#[cfg(not(debug_assertions))]
pub static LEGACY_APP_ID: &str = "io.github.clash-verge-rev.clash-verge-rev";

#[cfg(debug_assertions)]
pub static APP_ID: &str = "io.github.p1taya2711.clash-3d.dev";
#[cfg(debug_assertions)]
pub static BACKUP_DIR: &str = "clash-3d-backup-dev";
#[cfg(debug_assertions)]
pub static LEGACY_APP_ID: &str = "io.github.clash-verge-rev.clash-verge-rev.dev";

pub static CLASH_CONFIG: &str = "config.yaml";
pub static VERGE_CONFIG: &str = "verge.yaml";
pub static PROFILE_YAML: &str = "profiles.yaml";
/// Marks that the one-shot raise of too-short auto-update intervals has already run.
pub static UPDATE_INTERVAL_MIGRATED: &str = ".update-interval-migrated";

const PORTABLE_MARKER: &str = "PORTABLE";
const PORTABLE_CONFIG_DIR: &str = ".config";

static PORTABLE_HOME_DIR: OnceLock<Option<PathBuf>> = OnceLock::new();

fn resolve_portable_home_dir(exe_dir: &Path) -> Option<PathBuf> {
    let config_dir = exe_dir.join(PORTABLE_CONFIG_DIR);
    if config_dir.join(PORTABLE_MARKER).exists() || exe_dir.join(PORTABLE_MARKER).exists() {
        Some(config_dir)
    } else {
        None
    }
}

fn portable_home_dir() -> Option<&'static Path> {
    PORTABLE_HOME_DIR
        .get_or_init(|| {
            let exe = std::env::current_exe().ok()?;
            let exe_dir = exe.parent()?;
            resolve_portable_home_dir(exe_dir)
        })
        .as_deref()
}

pub fn is_portable_mode() -> bool {
    portable_home_dir().is_some()
}

#[cfg(windows)]
pub fn portable_webview_data_dir() -> Option<PathBuf> {
    portable_home_dir().map(|dir| dir.join("webview2"))
}

pub fn ensure_dir_writable(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir).map_err(|error| {
        anyhow::anyhow!(
            "Portable config directory is not writable ({}): {error}. Please move the Clash 3D portable folder to a writable location (for example, your Desktop or Documents folder) and try again.",
            dir.display()
        )
    })?;
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |duration| duration.as_nanos());
    let probe_path = dir.join(format!(".clash-3d-write-test-{}-{nanos}", std::process::id()));
    let probe = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&probe_path)
        .map_err(|error| {
            anyhow::anyhow!(
                "Portable config directory is read-only ({}): {error}. Please move the Clash 3D portable folder to a writable location and try again.",
                dir.display()
            )
        })?;
    drop(probe);
    let _ = fs::remove_file(&probe_path);
    Ok(())
}

pub fn verify_portable_home_dir_writable() -> Result<()> {
    if let Some(portable_dir) = portable_home_dir() {
        ensure_dir_writable(portable_dir)?;
    }
    Ok(())
}

pub fn legacy_app_home_dir() -> Result<PathBuf> {
    ::dirs::data_dir()
        .map(|root| root.join(LEGACY_APP_ID))
        .ok_or_else(|| anyhow::anyhow!("Failed to get the legacy app home directory"))
}

/// Uses portable `.config` beside the executable when present, otherwise Tauri's standard platform data root.
pub fn app_home_dir() -> Result<PathBuf> {
    if let Some(portable_dir) = portable_home_dir() {
        return Ok(portable_dir.to_path_buf());
    }
    ::dirs::data_dir()
        .map(|root| root.join(APP_ID))
        .ok_or_else(|| anyhow::anyhow!("Failed to get the app home directory"))
}

pub fn preinit_app_data_dir() -> Result<PathBuf> {
    app_home_dir()
}

pub fn app_resources_dir() -> Result<PathBuf> {
    let app_handle = handle::Handle::app_handle();

    match app_handle.path().resource_dir() {
        Ok(dir) => Ok(dir.join("resources")),
        Err(e) => {
            logging!(error, Type::File, "Failed to get the resource directory: {e}");
            Err(anyhow::anyhow!("Failed to get the resource directory"))
        }
    }
}

pub fn app_profiles_dir() -> Result<PathBuf> {
    Ok(app_home_dir()?.join("profiles"))
}

pub fn app_icons_dir() -> Result<PathBuf> {
    Ok(app_home_dir()?.join("icons"))
}

pub fn find_target_icons(target: &str) -> Result<Option<String>> {
    let icons_dir = app_icons_dir()?;
    let icon_path = fs::read_dir(&icons_dir)?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .find(|path| {
            let prefix_matches = path
                .file_prefix()
                .and_then(|p| p.to_str())
                .is_some_and(|prefix| prefix.starts_with(target));
            let ext_matches = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("ico") || ext.eq_ignore_ascii_case("png"));
            prefix_matches && ext_matches
        });

    icon_path.map(|path| path_to_str(&path).map(|s| s.into())).transpose()
}

/// Downloaded cores sit beside the app home, which is the core's own home dir and writable by subscriptions.
pub fn clash_core_path(core: &str) -> Result<PathBuf> {
    anyhow::ensure!(
        crate::config::IVerge::VALID_CLASH_CORES.contains(&core),
        "invalid clash core: {core}"
    );
    let name = format!("{core}{}", std::env::consts::EXE_SUFFIX);
    if core == crate::config::IVerge::BUNDLED_CLASH_CORE {
        Ok(tauri::utils::platform::external_bin_dir()?.join(name))
    } else if let Some(portable_dir) = portable_home_dir() {
        Ok(portable_dir.join("cores").join(name))
    } else {
        ::dirs::data_dir()
            .map(|root| root.join(format!("{APP_ID}-cores")).join(name))
            .ok_or_else(|| anyhow::anyhow!("Failed to get the core directory"))
    }
}

/// Earlier versions bundled every core beside the app, and an in-place Windows upgrade leaves it there.
pub fn adopt_legacy_core(core: &str) -> Result<()> {
    let target = clash_core_path(core)?;
    let legacy = std::env::current_exe()?.with_file_name(format!("{core}{}", std::env::consts::EXE_SUFFIX));
    anyhow::ensure!(legacy.is_file(), "no bundled copy of {core}");
    if let Some(directory) = target.parent() {
        fs::create_dir_all(directory)?;
    }
    // Renamed into place so an interrupted copy never counts as an installed core.
    let staged = target.with_extension("tmp");
    fs::copy(legacy, &staged)?;
    fs::rename(staged, target)?;
    Ok(())
}

pub fn app_logs_dir() -> Result<PathBuf> {
    Ok(app_home_dir()?.join("logs"))
}

#[cfg(target_os = "macos")]
pub fn service_logs_root_dir() -> Result<PathBuf> {
    Ok(app_home_dir()?.join("service-logs"))
}

#[cfg(not(target_os = "macos"))]
pub fn service_logs_root_dir() -> Result<PathBuf> {
    app_logs_dir()
}

pub fn app_latest_log() -> Result<PathBuf> {
    Ok(app_logs_dir()?.join("latest.log"))
}

pub fn local_backup_dir() -> Result<PathBuf> {
    let dir = app_home_dir()?.join(BACKUP_DIR);
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn clash_path() -> Result<PathBuf> {
    Ok(app_home_dir()?.join(CLASH_CONFIG))
}

pub fn verge_path() -> Result<PathBuf> {
    Ok(app_home_dir()?.join(VERGE_CONFIG))
}

pub fn profiles_path() -> Result<PathBuf> {
    Ok(app_home_dir()?.join(PROFILE_YAML))
}

pub fn update_interval_migrated_path() -> Result<PathBuf> {
    Ok(app_home_dir()?.join(UPDATE_INTERVAL_MIGRATED))
}

#[cfg(target_os = "macos")]
pub fn service_path() -> Result<PathBuf> {
    let res_dir = app_resources_dir()?;
    Ok(res_dir.join("clash-verge-service"))
}

#[cfg(windows)]
pub fn service_path() -> Result<PathBuf> {
    let res_dir = app_resources_dir()?;
    Ok(res_dir.join("clash-verge-service.exe"))
}

pub fn sidecar_log_dir() -> Result<PathBuf> {
    let log_dir = app_logs_dir()?.join("sidecar");
    let _ = std::fs::create_dir_all(&log_dir);

    Ok(log_dir)
}

pub fn service_log_dir() -> Result<PathBuf> {
    let log_dir = service_logs_root_dir()?.join("service");
    let _ = std::fs::create_dir_all(&log_dir);

    Ok(log_dir)
}

pub fn clash_latest_log() -> Result<PathBuf> {
    match *CoreManager::global().get_running_mode() {
        RunningMode::Service => Ok(service_log_dir()?.join("service_latest.log")),
        RunningMode::Sidecar | RunningMode::NotRunning => Ok(sidecar_log_dir()?.join("sidecar_latest.log")),
    }
}

pub fn path_to_str(path: &Path) -> Result<&str> {
    path.to_str()
        .ok_or_else(|| anyhow::anyhow!("failed to get path from {:?}", path))
}

pub fn get_encryption_key() -> Result<Vec<u8>> {
    let app_dir = app_home_dir()?;
    let key_path = app_dir.join(".encryption_key");

    if key_path.exists() {
        fs::read(&key_path).map_err(|e| anyhow::anyhow!("Failed to read encryption key: {}", e))
    } else {
        let mut key = vec![0u8; 32];
        getrandom::fill(&mut key)?;

        if let Some(parent) = key_path.parent() {
            fs::create_dir_all(parent).map_err(|e| anyhow::anyhow!("Failed to create key directory: {}", e))?;
        }
        fs::write(&key_path, &key).map_err(|e| anyhow::anyhow!("Failed to save encryption key: {}", e))?;
        Ok(key)
    }
}

pub fn ipc_path() -> Result<PathBuf> {
    Ok(PathBuf::from(clash_verge_service_ipc::mihomo_ipc_path(
        &crate::core::owner_identity::current_owner_identity()?,
    )))
}

#[cfg(target_os = "macos")]
pub fn sidecar_ipc_path() -> Result<PathBuf> {
    sidecar_ipc_path_for(
        std::path::Path::new(""),
        &crate::core::owner_identity::current_owner_identity()?,
    )
}

#[cfg(not(target_os = "macos"))]
pub fn sidecar_ipc_path() -> Result<PathBuf> {
    Ok(sidecar_ipc_path_for(
        &preinit_app_data_dir()?,
        &crate::core::owner_identity::current_owner_identity()?,
    ))
}

#[cfg(target_os = "linux")]
fn sidecar_ipc_path_for(app_root: &std::path::Path, _identity: &clash_verge_service_ipc::OwnerIdentity) -> PathBuf {
    app_root.join("clash-3d-mihomo.sock")
}

#[cfg(target_os = "macos")]
fn sidecar_ipc_path_for(
    _app_root: &std::path::Path,
    _identity: &clash_verge_service_ipc::OwnerIdentity,
) -> Result<PathBuf> {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt as _};

    // SAFETY: A null buffer with size zero asks confstr for the required buffer length.
    let required_len = unsafe { libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, std::ptr::null_mut(), 0) };
    if required_len == 0 {
        return Err(anyhow::anyhow!("macOS per-user temporary directory is unavailable"));
    }

    let mut buffer = vec![0_u8; required_len];
    // SAFETY: buffer is writable for buffer.len() bytes, as required by confstr.
    let written = unsafe { libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, buffer.as_mut_ptr().cast(), buffer.len()) };
    if written == 0 || written > buffer.len() {
        return Err(anyhow::anyhow!("failed to read macOS per-user temporary directory"));
    }

    let root = std::ffi::CStr::from_bytes_until_nul(&buffer)
        .map_err(|_| anyhow::anyhow!("macOS per-user temporary directory is not NUL-terminated"))?;
    #[cfg(debug_assertions)]
    let filename = "clash-3d-mihomo-dev.sock";
    #[cfg(not(debug_assertions))]
    let filename = "clash-3d-mihomo.sock";
    let path = PathBuf::from(OsStr::from_bytes(root.to_bytes())).join(filename);

    let path_len = path.as_os_str().as_bytes().len();
    if path_len >= 104 {
        return Err(anyhow::anyhow!(
            "macOS Sidecar IPC path is {path_len} bytes, but sockaddr_un.sun_path requires fewer than 104 bytes: {:?}",
            path,
        ));
    }

    Ok(path)
}

#[cfg(any(windows, test))]
fn stable_root_hash(app_root: &Path) -> u64 {
    const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
    const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

    let normalized = app_root
        .to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase();
    let mut hash = FNV_OFFSET_BASIS;
    for byte in normalized.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

#[cfg(windows)]
fn sidecar_ipc_path_for(app_root: &std::path::Path, identity: &clash_verge_service_ipc::OwnerIdentity) -> PathBuf {
    PathBuf::from(sidecar_pipe_name_for_root(app_root, identity, cfg!(debug_assertions)))
}

#[cfg(any(windows, test))]
fn sidecar_pipe_name_for_root(
    app_root: &Path,
    identity: &clash_verge_service_ipc::OwnerIdentity,
    is_dev: bool,
) -> String {
    let flavor = if is_dev { "dev" } else { "release" };
    let root_hash = stable_root_hash(app_root);
    format!(
        r"\\.\pipe\clash-3d-mihomo-sidecar-{flavor}-{}-{root_hash:016x}",
        clash_verge_service_ipc::owner_key(identity)
    )
}

#[cfg(all(test, target_os = "linux"))]
mod ipc_tests {
    use super::sidecar_ipc_path_for;
    use clash_verge_service_ipc::OwnerIdentity;
    use std::path::Path;

    #[test]
    fn sidecar_ipc_stays_in_the_app_root() {
        let identity = OwnerIdentity::Unix { uid: 501, gid: 20 };
        let app_root = Path::new("/home/test/.local/share/io.github.p1taya2711.clash-3d");
        let path = sidecar_ipc_path_for(app_root, &identity);

        assert_eq!(path, app_root.join("clash-3d-mihomo.sock"));
        assert_ne!(
            path.to_string_lossy(),
            clash_verge_service_ipc::mihomo_ipc_path(&identity)
        );
    }
}

#[cfg(all(test, target_os = "macos"))]
mod ipc_tests {
    use super::sidecar_ipc_path_for;
    use clash_verge_service_ipc::OwnerIdentity;
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt as _, path::Path};

    #[test]
    fn sidecar_ipc_ignores_long_app_root_and_fits_sockaddr_un() -> anyhow::Result<()> {
        let identity = OwnerIdentity::Unix { uid: 501, gid: 20 };
        let app_root = Path::new("/Users/support/Library/Application Support/io.github.p1taya2711.clash-3d.dev");
        let path = sidecar_ipc_path_for(app_root, &identity)?;

        assert!(!path.starts_with(app_root));
        assert!(path.as_os_str().as_bytes().len() < 104);
        #[cfg(debug_assertions)]
        assert_eq!(path.file_name(), Some(OsStr::new("clash-3d-mihomo-dev.sock")));
        #[cfg(not(debug_assertions))]
        assert_eq!(path.file_name(), Some(OsStr::new("clash-3d-mihomo.sock")));
        assert_eq!(path, sidecar_ipc_path_for(Path::new("/different/root"), &identity)?);
        assert!(path.parent().is_some_and(Path::is_dir));
        Ok(())
    }
}

#[cfg(all(test, windows))]
mod ipc_tests {
    use super::{sidecar_ipc_path_for, stable_root_hash};
    use clash_verge_service_ipc::OwnerIdentity;
    use std::path::Path;

    #[test]
    fn sidecar_ipc_uses_the_current_owners_root_scoped_named_pipe() {
        let identity = OwnerIdentity::Windows {
            sid: "S-1-5-21-1000".to_owned(),
        };
        let root = Path::new(r"C:\Users\Test\AppData\Roaming\io.github.p1taya2711.clash-3d");
        let path = sidecar_ipc_path_for(root, &identity);

        assert_eq!(
            path,
            Path::new(&format!(
                r"\\.\pipe\clash-3d-mihomo-sidecar-{}-{}-{:016x}",
                if cfg!(debug_assertions) { "dev" } else { "release" },
                clash_verge_service_ipc::owner_key(&identity),
                stable_root_hash(root),
            ))
        );
    }
}

#[async_trait]
pub trait PathBufExec {
    async fn remove_if_exists(&self) -> Result<()>;
}

#[async_trait]
impl PathBufExec for PathBuf {
    async fn remove_if_exists(&self) -> Result<()> {
        if self.exists() {
            tokio::fs::remove_file(self).await?;
            logging!(debug, Type::File, "Removed file: {:?}", self);
        }
        Ok(())
    }
}

#[cfg(test)]
mod windows_pipe_name_tests {
    use super::{APP_ID, LEGACY_APP_ID, sidecar_pipe_name_for_root};
    use clash_verge_service_ipc::OwnerIdentity;
    use std::path::Path;

    #[test]
    fn windows_sidecar_pipe_isolates_installed_portable_and_dev_roots() {
        let identity = OwnerIdentity::Windows {
            sid: "S-1-5-21-1000".to_owned(),
        };
        let owner_key = clash_verge_service_ipc::owner_key(&identity);
        let installed_root = Path::new(r"C:\Users\Alice\AppData\Roaming\io.github.p1taya2711.clash-3d");
        let portable_a = Path::new(r"D:\Portable A\Clash 3D\.config");
        let portable_b = Path::new(r"E:\USB\Clash 3D\.config");

        let release_installed = sidecar_pipe_name_for_root(installed_root, &identity, false);
        let dev_installed = sidecar_pipe_name_for_root(installed_root, &identity, true);
        let release_portable_a = sidecar_pipe_name_for_root(portable_a, &identity, false);
        let release_portable_b = sidecar_pipe_name_for_root(portable_b, &identity, false);
        let release_portable_a_normalized =
            sidecar_pipe_name_for_root(Path::new("d:/portable a/clash 3d/.config/"), &identity, false);

        assert!(release_installed.starts_with(&format!(r"\\.\pipe\clash-3d-mihomo-sidecar-release-{owner_key}-")));
        assert!(dev_installed.starts_with(&format!(r"\\.\pipe\clash-3d-mihomo-sidecar-dev-{owner_key}-")));
        assert_ne!(release_installed, dev_installed);
        assert_ne!(release_installed, release_portable_a);
        assert_ne!(release_portable_a, release_portable_b);
        assert_eq!(release_portable_a, release_portable_a_normalized);
    }

    #[test]
    fn app_id_and_legacy_id_are_distinct() {
        assert_ne!(APP_ID, LEGACY_APP_ID);
        assert!(APP_ID.starts_with("io.github.p1taya2711.clash-3d"));
        assert!(LEGACY_APP_ID.starts_with("io.github.clash-verge-rev.clash-verge-rev"));
    }
}

#[cfg(test)]
mod portable_mode_tests {
    use super::{ensure_dir_writable, resolve_portable_home_dir};
    use std::fs;

    #[test]
    fn resolves_portable_dir_when_marker_exists_in_config_or_root() {
        let base = std::env::temp_dir().join(format!("clash-3d-portable-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        assert!(resolve_portable_home_dir(&base).is_none());

        let config_dir = base.join(".config");
        fs::create_dir_all(&config_dir).unwrap();
        fs::write(config_dir.join("PORTABLE"), b"").unwrap();
        assert_eq!(resolve_portable_home_dir(&base), Some(config_dir.clone()));

        fs::remove_dir_all(&config_dir).unwrap();
        fs::write(base.join("PORTABLE"), b"").unwrap();
        assert_eq!(resolve_portable_home_dir(&base), Some(config_dir));

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn ensure_dir_writable_rejects_read_only_directory() {
        use std::os::unix::fs::PermissionsExt as _;

        // Skip when running as root because chmod 0o555 does not block root writes.
        if unsafe { libc::geteuid() } == 0 {
            return;
        }

        let base = std::env::temp_dir().join(format!("clash-3d-readonly-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        assert!(ensure_dir_writable(&base).is_ok());

        let mut perms = fs::metadata(&base).unwrap().permissions();
        perms.set_mode(0o555);
        fs::set_permissions(&base, perms).unwrap();

        let err = ensure_dir_writable(&base).unwrap_err();
        let message = format!("{err:#}").to_ascii_lowercase();
        assert!(message.contains("read-only") || message.contains("not writable"));

        let mut restore = fs::metadata(&base).unwrap().permissions();
        restore.set_mode(0o755);
        fs::set_permissions(&base, restore).unwrap();
        let _ = fs::remove_dir_all(&base);
    }
}
