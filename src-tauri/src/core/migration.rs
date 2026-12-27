use crate::{
    core::{CoreManager, handle::Handle},
    utils::dirs,
};
use anyhow::{Context as _, Result, bail};
use chrono::Local;
use clash_verge_logging::{Type, logging, logging_error};
use clash_verge_service_ipc::management::sha256_file;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Component, Path, PathBuf},
};

const MIGRATION_STATE_FILE: &str = ".legacy-migration-state.json";
const BACKUP_MANIFEST_FILE: &str = "backup-manifest.json";
const ALLOWLIST_FILES: [&str; 5] = [
    "verge.yaml",
    "config.yaml",
    "profiles.yaml",
    "dns_config.yaml",
    ".encryption_key",
];
const ALLOWLIST_YAML_FILES: [&str; 4] = ["verge.yaml", "config.yaml", "profiles.yaml", "dns_config.yaml"];
const ALLOWLIST_DIRS: [&str; 2] = ["profiles", "icons"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LegacyMigrationStatus {
    pub is_portable: bool,
    pub legacy_dir: Option<String>,
    pub legacy_found: bool,
    pub legacy_profile_count: u32,
    pub should_prompt: bool,
    pub has_migrated: bool,
    pub can_rollback: bool,
    pub backup_path: Option<String>,
    pub dismissed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LegacyMigrationResult {
    pub migrated_files_count: u32,
    pub backup_path: String,
    pub legacy_dir: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum MigrationStateKind {
    Migrated,
    Dismissed,
    RolledBack,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct MigrationState {
    status: MigrationStateKind,
    legacy_dir: String,
    backup_path: Option<String>,
    updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct BackedUpEntry {
    rel_path: String,
    sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct MigrationBackupManifest {
    created_at: String,
    legacy_dir: String,
    existing_entries: Vec<BackedUpEntry>,
    migrated_rel_paths: Vec<String>,
}

fn state_path(app_home: &Path) -> PathBuf {
    app_home.join(MIGRATION_STATE_FILE)
}

fn read_state(app_home: &Path) -> Option<MigrationState> {
    let raw = fs::read_to_string(state_path(app_home)).ok()?;
    serde_json::from_str(&raw).ok()
}

fn write_state(app_home: &Path, state: &MigrationState) -> Result<()> {
    fs::create_dir_all(app_home)
        .with_context(|| format!("failed to create app home directory {}", app_home.display()))?;
    let json = serde_json::to_string_pretty(state)?;
    let path = state_path(app_home);
    let tmp = app_home.join(format!("{MIGRATION_STATE_FILE}.tmp"));
    fs::write(&tmp, json).with_context(|| format!("failed to write temporary migration state {}", tmp.display()))?;
    fs::rename(&tmp, &path).with_context(|| format!("failed to persist migration state {}", path.display()))?;
    Ok(())
}

fn join_rel_path(root: &Path, rel: &str) -> Result<PathBuf> {
    let mut result = root.to_path_buf();
    for segment in rel.split('/') {
        if segment.is_empty() {
            continue;
        }
        let mut components = Path::new(segment).components();
        match (components.next(), components.next()) {
            (Some(Component::Normal(name)), None) => result.push(name),
            _ => bail!("invalid relative migration path: {rel}"),
        }
    }
    Ok(result)
}

fn is_regular_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_file())
}

fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_dir())
}

fn collect_dir_files(root: &Path, rel_prefix: &str, out: &mut Vec<String>) -> Result<()> {
    let dir_path = join_rel_path(root, rel_prefix)?;
    if !is_real_dir(&dir_path) {
        return Ok(());
    }
    let mut entries = fs::read_dir(&dir_path)
        .with_context(|| format!("failed to read directory {}", dir_path.display()))?
        .collect::<std::io::Result<Vec<_>>>()
        .with_context(|| format!("failed to iterate directory {}", dir_path.display()))?;
    entries.sort_by_key(|entry| entry.file_name());

    for entry in entries {
        let file_name = entry.file_name();
        let Some(name_str) = file_name.to_str() else {
            continue;
        };
        let child_rel = format!("{rel_prefix}/{name_str}");
        let child_path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&child_path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.file_type().is_file() {
            out.push(child_rel);
        } else if meta.file_type().is_dir() {
            collect_dir_files(root, &child_rel, out)?;
        }
    }
    Ok(())
}

fn collect_allowlisted_files(root: &Path) -> Result<Vec<String>> {
    let mut rel_paths = Vec::new();
    for file in ALLOWLIST_FILES {
        if is_regular_file(&root.join(file)) {
            rel_paths.push(file.to_owned());
        }
    }
    for dir in ALLOWLIST_DIRS {
        collect_dir_files(root, dir, &mut rel_paths)?;
    }
    Ok(rel_paths)
}

fn validate_yaml_file(path: &Path) -> Result<()> {
    let bytes = fs::read(path).with_context(|| format!("failed to read YAML file {}", path.display()))?;
    serde_yaml_ng::from_slice::<serde_yaml_ng::Value>(&bytes)
        .with_context(|| format!("invalid YAML syntax in {}", path.display()))?;
    Ok(())
}

fn validate_allowlisted_yaml_in(root: &Path) -> Result<()> {
    for file in ALLOWLIST_YAML_FILES {
        let path = root.join(file);
        if is_regular_file(&path) {
            validate_yaml_file(&path)?;
        }
    }
    Ok(())
}

fn count_profiles_in_yaml(path: &Path) -> u32 {
    if !is_regular_file(path) {
        return 0;
    }
    let Ok(bytes) = fs::read(path) else {
        return 0;
    };
    let Ok(value) = serde_yaml_ng::from_slice::<serde_yaml_ng::Value>(&bytes) else {
        return 0;
    };
    value
        .get("items")
        .and_then(serde_yaml_ng::Value::as_sequence)
        .map_or(0, |items| u32::try_from(items.len()).unwrap_or(u32::MAX))
}

fn copy_and_verify(src: &Path, dst: &Path) -> Result<String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).with_context(|| format!("failed to create directory {}", parent.display()))?;
    }
    let expected = sha256_file(src).with_context(|| format!("failed to hash source {}", src.display()))?;
    fs::copy(src, dst).with_context(|| format!("failed to copy {} to {}", src.display(), dst.display()))?;
    let actual = sha256_file(dst).with_context(|| format!("failed to hash destination {}", dst.display()))?;
    if actual != expected {
        bail!(
            "SHA-256 verification failed for {} (expected {expected}, got {actual})",
            dst.display()
        );
    }
    Ok(actual)
}

fn restore_from_backup(app_home: &Path, backup_dir: &Path, manifest: &MigrationBackupManifest) -> Result<()> {
    for rel in &manifest.migrated_rel_paths {
        if !manifest.existing_entries.iter().any(|entry| entry.rel_path == *rel) {
            let target = join_rel_path(app_home, rel)?;
            if target.exists() {
                fs::remove_file(&target)
                    .with_context(|| format!("failed to remove migrated file {}", target.display()))?;
            }
        }
    }

    for entry in &manifest.existing_entries {
        let backup_file = join_rel_path(backup_dir, &entry.rel_path)?;
        let target = join_rel_path(app_home, &entry.rel_path)?;
        let restored_hash = copy_and_verify(&backup_file, &target)?;
        if restored_hash != entry.sha256 {
            bail!(
                "rollback SHA-256 mismatch for {} (expected {}, got {restored_hash})",
                entry.rel_path,
                entry.sha256
            );
        }
    }
    Ok(())
}

fn unique_backup_dir(backup_root: &Path) -> Result<PathBuf> {
    fs::create_dir_all(backup_root)
        .with_context(|| format!("failed to create backup directory {}", backup_root.display()))?;
    let stamp = Local::now().format("%Y%m%d-%H%M%S");
    let candidate = backup_root.join(format!("pre-migration-{stamp}"));
    if !candidate.exists() {
        return Ok(candidate);
    }
    for index in 1..1000 {
        let next = backup_root.join(format!("pre-migration-{stamp}-{index}"));
        if !next.exists() {
            return Ok(next);
        }
    }
    bail!(
        "failed to allocate a unique pre-migration backup directory under {}",
        backup_root.display()
    )
}

fn has_valid_backup(state: &MigrationState) -> bool {
    state.status == MigrationStateKind::Migrated
        && state
            .backup_path
            .as_deref()
            .is_some_and(|path| Path::new(path).join(BACKUP_MANIFEST_FILE).is_file())
}

pub(crate) fn detect_migration_status_for(
    app_home: &Path,
    legacy_dir: &Path,
    is_portable: bool,
) -> LegacyMigrationStatus {
    let state = read_state(app_home);
    let has_migrated = state
        .as_ref()
        .is_some_and(|item| item.status == MigrationStateKind::Migrated);
    let dismissed = state
        .as_ref()
        .is_some_and(|item| item.status == MigrationStateKind::Dismissed);
    let rolled_back = state
        .as_ref()
        .is_some_and(|item| item.status == MigrationStateKind::RolledBack);
    let can_rollback = state.as_ref().is_some_and(has_valid_backup);
    let backup_path = if can_rollback {
        state.and_then(|item| item.backup_path)
    } else {
        None
    };

    if is_portable {
        return LegacyMigrationStatus {
            is_portable: true,
            legacy_dir: None,
            legacy_found: false,
            legacy_profile_count: 0,
            should_prompt: false,
            has_migrated: false,
            can_rollback: false,
            backup_path: None,
            dismissed: false,
        };
    }

    let legacy_found = is_real_dir(legacy_dir)
        && ALLOWLIST_YAML_FILES
            .iter()
            .any(|file| is_regular_file(&legacy_dir.join(file)));
    let legacy_profile_count = if legacy_found {
        count_profiles_in_yaml(&legacy_dir.join("profiles.yaml"))
    } else {
        0
    };
    let target_has_profiles = count_profiles_in_yaml(&app_home.join("profiles.yaml")) > 0;
    let should_prompt = legacy_found && !has_migrated && !dismissed && !rolled_back && !target_has_profiles;

    LegacyMigrationStatus {
        is_portable: false,
        legacy_dir: legacy_found.then(|| legacy_dir.to_string_lossy().into_owned()),
        legacy_found,
        legacy_profile_count,
        should_prompt,
        has_migrated,
        can_rollback,
        backup_path,
        dismissed,
    }
}

fn normalize_path_for_overlap(path: &Path) -> PathBuf {
    let mut existing = path;
    let mut suffix = Vec::new();
    while !existing.exists() {
        let Some(name) = existing.file_name() else {
            break;
        };
        suffix.push(name.to_os_string());
        let Some(parent) = existing.parent() else {
            break;
        };
        existing = parent;
    }
    let base = if existing.exists() {
        dunce::canonicalize(existing).unwrap_or_else(|_| existing.to_path_buf())
    } else {
        existing.to_path_buf()
    };
    let mut normalized = PathBuf::new();
    for component in base.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    for segment in suffix.into_iter().rev() {
        if segment == "." {
            continue;
        }
        if segment == ".." {
            normalized.pop();
        } else {
            normalized.push(segment);
        }
    }
    normalized
}

fn comparable_components(path: &Path) -> Vec<std::string::String> {
    normalize_path_for_overlap(path)
        .components()
        .map(|component| {
            let text = component.as_os_str().to_string_lossy().into_owned();
            if cfg!(windows) { text.to_ascii_lowercase() } else { text }
        })
        .collect()
}

pub(crate) fn paths_overlap_or_same(left: &Path, right: &Path) -> bool {
    let left_parts = comparable_components(left);
    let right_parts = comparable_components(right);
    if left_parts.is_empty() || right_parts.is_empty() {
        return false;
    }
    left_parts.starts_with(&right_parts) || right_parts.starts_with(&left_parts)
}

pub(crate) fn execute_migration_for(
    app_home: &Path,
    legacy_dir: &Path,
    backup_root: &Path,
) -> Result<LegacyMigrationResult> {
    if !is_real_dir(legacy_dir) {
        bail!("legacy Clash Verge Rev directory not found: {}", legacy_dir.display());
    }
    if paths_overlap_or_same(app_home, legacy_dir) {
        bail!("refusing to migrate because source and destination directories overlap");
    }
    if paths_overlap_or_same(backup_root, legacy_dir) {
        bail!("refusing to migrate because backup directory overlaps with the legacy directory");
    }

    let rel_paths = collect_allowlisted_files(legacy_dir)?;
    if rel_paths.is_empty() {
        bail!("no migratable configuration files found in {}", legacy_dir.display());
    }

    validate_allowlisted_yaml_in(legacy_dir)?;

    fs::create_dir_all(app_home)
        .with_context(|| format!("failed to create Clash 3D data directory {}", app_home.display()))?;
    let staging_dir = app_home.join(format!(
        ".legacy-migration-staging-{}-{}",
        std::process::id(),
        Local::now().timestamp_nanos_opt().unwrap_or_default()
    ));
    let outcome = (|| -> Result<LegacyMigrationResult> {
        fs::create_dir_all(&staging_dir)
            .with_context(|| format!("failed to create staging directory {}", staging_dir.display()))?;

        let mut source_hashes = Vec::with_capacity(rel_paths.len());
        for rel in &rel_paths {
            let src = join_rel_path(legacy_dir, rel)?;
            let staged = join_rel_path(&staging_dir, rel)?;
            let digest = copy_and_verify(&src, &staged)?;
            source_hashes.push((rel.clone(), digest));
        }

        let backup_dir = unique_backup_dir(backup_root)?;
        fs::create_dir_all(&backup_dir)
            .with_context(|| format!("failed to create backup directory {}", backup_dir.display()))?;
        let mut existing_entries = Vec::new();
        for rel in &rel_paths {
            let current = join_rel_path(app_home, rel)?;
            if is_regular_file(&current) {
                let backup_file = join_rel_path(&backup_dir, rel)?;
                let digest = copy_and_verify(&current, &backup_file)?;
                existing_entries.push(BackedUpEntry {
                    rel_path: rel.clone(),
                    sha256: digest,
                });
            }
        }

        let manifest = MigrationBackupManifest {
            created_at: Local::now().to_rfc3339(),
            legacy_dir: legacy_dir.to_string_lossy().into_owned(),
            existing_entries,
            migrated_rel_paths: rel_paths.clone(),
        };
        let manifest_path = backup_dir.join(BACKUP_MANIFEST_FILE);
        fs::write(&manifest_path, serde_json::to_string_pretty(&manifest)?)
            .with_context(|| format!("failed to write backup manifest {}", manifest_path.display()))?;

        let apply_result = (|| -> Result<()> {
            for (rel, expected_hash) in &source_hashes {
                let staged = join_rel_path(&staging_dir, rel)?;
                let dst = join_rel_path(app_home, rel)?;
                let actual_hash = copy_and_verify(&staged, &dst)?;
                if actual_hash != *expected_hash {
                    bail!("applied file digest mismatch for {rel}");
                }
            }
            validate_allowlisted_yaml_in(app_home)?;
            Ok(())
        })();

        if let Err(apply_error) = apply_result {
            if let Err(rollback_error) = restore_from_backup(app_home, &backup_dir, &manifest) {
                bail!("migration failed ({apply_error:#}) and automatic rollback also failed ({rollback_error:#})");
            }
            return Err(apply_error.context("migration failed and target directory was restored from backup"));
        }

        let backup_path_str = backup_dir.to_string_lossy().into_owned();
        write_state(
            app_home,
            &MigrationState {
                status: MigrationStateKind::Migrated,
                legacy_dir: legacy_dir.to_string_lossy().into_owned(),
                backup_path: Some(backup_path_str.clone()),
                updated_at: Local::now().to_rfc3339(),
            },
        )?;

        Ok(LegacyMigrationResult {
            migrated_files_count: u32::try_from(rel_paths.len()).unwrap_or(u32::MAX),
            backup_path: backup_path_str,
            legacy_dir: legacy_dir.to_string_lossy().into_owned(),
        })
    })();

    let _ = fs::remove_dir_all(&staging_dir);
    outcome
}

pub(crate) fn execute_rollback_for(app_home: &Path) -> Result<()> {
    let state = read_state(app_home).context("no legacy migration record found")?;
    if state.status != MigrationStateKind::Migrated {
        bail!("no active legacy migration is available to roll back");
    }
    let backup_path = state
        .backup_path
        .as_deref()
        .context("legacy migration record is missing a backup path")?;
    let backup_dir = PathBuf::from(backup_path);
    if !state.legacy_dir.trim().is_empty() {
        let legacy_dir = Path::new(&state.legacy_dir);
        if paths_overlap_or_same(app_home, legacy_dir) {
            bail!("refusing to roll back because target directory overlaps with the legacy directory");
        }
        if paths_overlap_or_same(&backup_dir, legacy_dir) {
            bail!("refusing to roll back because backup directory overlaps with the legacy directory");
        }
    }
    let manifest_raw = fs::read_to_string(backup_dir.join(BACKUP_MANIFEST_FILE))
        .with_context(|| format!("failed to read backup manifest in {}", backup_dir.display()))?;
    let manifest: MigrationBackupManifest = serde_json::from_str(&manifest_raw)?;

    restore_from_backup(app_home, &backup_dir, &manifest)?;
    write_state(
        app_home,
        &MigrationState {
            status: MigrationStateKind::RolledBack,
            legacy_dir: state.legacy_dir,
            backup_path: None,
            updated_at: Local::now().to_rfc3339(),
        },
    )?;
    Ok(())
}

pub(crate) fn dismiss_migration_for(app_home: &Path, legacy_dir: &Path) -> Result<()> {
    write_state(
        app_home,
        &MigrationState {
            status: MigrationStateKind::Dismissed,
            legacy_dir: legacy_dir.to_string_lossy().into_owned(),
            backup_path: None,
            updated_at: Local::now().to_rfc3339(),
        },
    )
}

pub fn get_legacy_migration_status() -> Result<LegacyMigrationStatus> {
    if dirs::is_portable_mode() {
        return Ok(LegacyMigrationStatus {
            is_portable: true,
            legacy_dir: None,
            legacy_found: false,
            legacy_profile_count: 0,
            should_prompt: false,
            has_migrated: false,
            can_rollback: false,
            backup_path: None,
            dismissed: false,
        });
    }
    let app_home = dirs::app_home_dir()?;
    let legacy_dir = dirs::legacy_app_home_dir()?;
    Ok(detect_migration_status_for(&app_home, &legacy_dir, false))
}

pub async fn migrate_legacy_config() -> Result<LegacyMigrationResult> {
    if dirs::is_portable_mode() {
        bail!("Legacy config migration is disabled in Clash 3D Portable.");
    }
    let app_home = dirs::app_home_dir()?;
    let legacy_dir = dirs::legacy_app_home_dir()?;
    let backup_root = dirs::local_backup_dir()?;

    let _profile_write = crate::config::profiles::PROFILE_WRITE_LOCK.lock().await;
    let result = tokio::task::spawn_blocking(move || execute_migration_for(&app_home, &legacy_dir, &backup_root))
        .await
        .context("legacy migration task did not finish")??;

    crate::feat::reload_configs_from_disk(None).await?;
    Handle::refresh_verge();
    Handle::refresh_clash();
    logging_error!(Type::Config, CoreManager::global().update_config_forced().await);
    logging!(
        info,
        Type::Config,
        "Legacy config migration complete: {} files copied",
        result.migrated_files_count
    );
    Ok(result)
}

pub fn dismiss_legacy_migration() -> Result<()> {
    if dirs::is_portable_mode() {
        return Ok(());
    }
    let app_home = dirs::app_home_dir()?;
    let legacy_dir = dirs::legacy_app_home_dir()?;
    dismiss_migration_for(&app_home, &legacy_dir)
}

pub async fn rollback_legacy_migration() -> Result<()> {
    if dirs::is_portable_mode() {
        bail!("Legacy config rollback is disabled in Clash 3D Portable.");
    }
    let app_home = dirs::app_home_dir()?;
    let _profile_write = crate::config::profiles::PROFILE_WRITE_LOCK.lock().await;
    tokio::task::spawn_blocking(move || execute_rollback_for(&app_home))
        .await
        .context("legacy migration rollback task did not finish")??;

    crate::feat::reload_configs_from_disk(None).await?;
    Handle::refresh_verge();
    Handle::refresh_clash();
    logging_error!(Type::Config, CoreManager::global().update_config_forced().await);
    logging!(info, Type::Config, "Legacy config migration rolled back successfully");
    Ok(())
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::{
        detect_migration_status_for, dismiss_migration_for, execute_migration_for, execute_rollback_for,
        paths_overlap_or_same,
    };
    use std::{
        collections::BTreeMap,
        fs,
        path::{Path, PathBuf},
        sync::atomic::{AtomicUsize, Ordering},
    };

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    struct TempTestDir(PathBuf);

    impl TempTestDir {
        fn new(label: &str) -> Self {
            let id = COUNTER.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!("clash-3d-migration-{label}-{}-{id}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).expect("create temp test dir");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn seed_legacy(legacy: &Path) {
        fs::create_dir_all(legacy.join("profiles")).unwrap();
        fs::create_dir_all(legacy.join("icons")).unwrap();
        fs::create_dir_all(legacy.join("logs")).unwrap();
        fs::create_dir_all(legacy.join("update_cache")).unwrap();
        fs::create_dir_all(legacy.join("webview2")).unwrap();

        fs::write(legacy.join("verge.yaml"), "language: zh\nauto_check_update: false\n").unwrap();
        fs::write(legacy.join("config.yaml"), "mixed-port: 7897\n").unwrap();
        fs::write(
            legacy.join("profiles.yaml"),
            "current: p1\nitems:\n  - uid: p1\n    name: Main\n  - uid: p2\n    name: Backup\n",
        )
        .unwrap();
        fs::write(legacy.join("dns_config.yaml"), "dns:\n  enable: true\n").unwrap();
        fs::write(legacy.join("profiles/p1.yaml"), "proxies: []\n").unwrap();
        fs::write(legacy.join("icons/main.png"), b"png-bytes").unwrap();

        // Runtime artifacts that must NEVER be copied.
        fs::write(legacy.join("singleton-instance.lock"), b"lock").unwrap();
        fs::write(legacy.join("window-state.json"), b"{}").unwrap();
        fs::write(legacy.join("logs/latest.log"), b"log").unwrap();
        fs::write(legacy.join("update_cache/pending_update.bin"), b"bin").unwrap();
        fs::write(legacy.join("webview2/state"), b"wv2").unwrap();
    }

    #[test]
    fn detects_legacy_config_for_fresh_install() {
        let dir = TempTestDir::new("detect");
        let app_home = dir.path().join("clash-3d");
        let legacy = dir.path().join("legacy");
        seed_legacy(&legacy);

        let status = detect_migration_status_for(&app_home, &legacy, false);
        assert!(status.legacy_found);
        assert!(status.should_prompt);
        assert_eq!(status.legacy_profile_count, 2);
        assert!(!status.has_migrated);
        assert!(!status.can_rollback);
        assert!(!status.dismissed);
    }

    #[test]
    fn portable_mode_skips_legacy_migration_prompt() {
        let dir = TempTestDir::new("portable");
        let app_home = dir.path().join("portable-config");
        let legacy = dir.path().join("legacy");
        seed_legacy(&legacy);

        let status = detect_migration_status_for(&app_home, &legacy, true);
        assert!(status.is_portable);
        assert!(!status.legacy_found);
        assert!(!status.should_prompt);
    }

    #[test]
    fn migrates_allowlist_files_excludes_runtime_data_and_preserves_legacy() {
        let dir = TempTestDir::new("migrate");
        let app_home = dir.path().join("clash-3d");
        let legacy = dir.path().join("legacy");
        let backups = app_home.join("clash-3d-backup");
        seed_legacy(&legacy);
        fs::create_dir_all(&app_home).unwrap();
        fs::write(app_home.join("verge.yaml"), "language: en\n").unwrap();

        let result = execute_migration_for(&app_home, &legacy, &backups).unwrap();
        assert_eq!(result.migrated_files_count, 6);
        assert_eq!(
            fs::read_to_string(app_home.join("verge.yaml")).unwrap(),
            "language: zh\nauto_check_update: false\n"
        );
        assert_eq!(
            fs::read_to_string(app_home.join("profiles/p1.yaml")).unwrap(),
            "proxies: []\n"
        );
        assert_eq!(fs::read(app_home.join("icons/main.png")).unwrap(), b"png-bytes");

        // Runtime files are excluded.
        assert!(!app_home.join("singleton-instance.lock").exists());
        assert!(!app_home.join("window-state.json").exists());
        assert!(!app_home.join("logs/latest.log").exists());
        assert!(!app_home.join("update_cache/pending_update.bin").exists());
        assert!(!app_home.join("webview2/state").exists());

        // Legacy directory remains untouched.
        assert!(legacy.join("verge.yaml").exists());
        assert!(legacy.join("profiles/p1.yaml").exists());
        assert!(legacy.join("singleton-instance.lock").exists());

        let status = detect_migration_status_for(&app_home, &legacy, false);
        assert!(status.has_migrated);
        assert!(status.can_rollback);
        assert!(!status.should_prompt);
    }

    #[test]
    fn corrupt_legacy_yaml_aborts_without_modifying_target() {
        let dir = TempTestDir::new("corrupt");
        let app_home = dir.path().join("clash-3d");
        let legacy = dir.path().join("legacy");
        let backups = app_home.join("clash-3d-backup");
        fs::create_dir_all(&app_home).unwrap();
        fs::create_dir_all(&legacy).unwrap();
        fs::write(app_home.join("verge.yaml"), "language: en\n").unwrap();
        fs::write(legacy.join("verge.yaml"), "language: [unclosed").unwrap();

        assert!(execute_migration_for(&app_home, &legacy, &backups).is_err());
        assert_eq!(
            fs::read_to_string(app_home.join("verge.yaml")).unwrap(),
            "language: en\n"
        );
        assert!(!detect_migration_status_for(&app_home, &legacy, false).has_migrated);
    }

    #[test]
    fn rollback_restores_previous_target_and_preserves_legacy() {
        let dir = TempTestDir::new("rollback");
        let app_home = dir.path().join("clash-3d");
        let legacy = dir.path().join("legacy");
        let backups = app_home.join("clash-3d-backup");
        seed_legacy(&legacy);
        fs::create_dir_all(&app_home).unwrap();
        fs::write(app_home.join("verge.yaml"), "language: en\n").unwrap();

        execute_migration_for(&app_home, &legacy, &backups).unwrap();
        execute_rollback_for(&app_home).unwrap();

        assert_eq!(
            fs::read_to_string(app_home.join("verge.yaml")).unwrap(),
            "language: en\n"
        );
        assert!(!app_home.join("profiles/p1.yaml").exists());
        assert!(!app_home.join("config.yaml").exists());
        assert!(legacy.join("verge.yaml").exists());
        assert!(legacy.join("profiles/p1.yaml").exists());

        let status = detect_migration_status_for(&app_home, &legacy, false);
        assert!(status.legacy_found);
        assert!(!status.can_rollback);
        assert!(!status.has_migrated);
        assert!(!status.should_prompt);
    }

    #[test]
    fn dismiss_persists_and_suppresses_prompt() {
        let dir = TempTestDir::new("dismiss");
        let app_home = dir.path().join("clash-3d");
        let legacy = dir.path().join("legacy");
        seed_legacy(&legacy);

        dismiss_migration_for(&app_home, &legacy).unwrap();
        let status = detect_migration_status_for(&app_home, &legacy, false);
        assert!(status.legacy_found);
        assert!(status.dismissed);
        assert!(!status.should_prompt);
    }

    fn snapshot_tree(root: &Path, current: &Path, out: &mut BTreeMap<String, Option<Vec<u8>>>) {
        let mut entries = fs::read_dir(current)
            .unwrap()
            .collect::<std::io::Result<Vec<_>>>()
            .unwrap();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let path = entry.path();
            let rel = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
            if path.is_dir() {
                out.insert(rel, None);
                snapshot_tree(root, &path, out);
            } else {
                out.insert(rel, Some(fs::read(&path).unwrap()));
            }
        }
    }

    #[test]
    fn rejects_overlapping_paths_without_false_positive_on_shared_prefix() {
        let dir = TempTestDir::new("overlap");
        let legacy = dir.path().join("legacy");
        let sibling = dir.path().join("legacy-backup");
        let nested = legacy.join("sub").join("clash-3d");
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir_all(&sibling).unwrap();

        assert!(paths_overlap_or_same(&legacy, &legacy));
        assert!(paths_overlap_or_same(&legacy, &nested));
        assert!(paths_overlap_or_same(&nested, &legacy));
        assert!(!paths_overlap_or_same(&legacy, &sibling));
    }

    #[test]
    fn migration_and_rollback_reject_overlap_and_keep_legacy_byte_identical() {
        let dir = TempTestDir::new("immutable");
        let app_home = dir.path().join("clash-3d");
        let legacy = dir.path().join("legacy");
        let backups = app_home.join("clash-3d-backup");
        seed_legacy(&legacy);
        fs::create_dir_all(&app_home).unwrap();
        fs::write(app_home.join("verge.yaml"), "language: en\n").unwrap();

        let mut before = BTreeMap::new();
        snapshot_tree(&legacy, &legacy, &mut before);

        assert!(execute_migration_for(&legacy.join("nested"), &legacy, &backups).is_err());
        assert!(execute_migration_for(&app_home, &legacy, &legacy.join("backup")).is_err());

        execute_migration_for(&app_home, &legacy, &backups).unwrap();
        let mut after_migrate = BTreeMap::new();
        snapshot_tree(&legacy, &legacy, &mut after_migrate);
        assert_eq!(after_migrate, before);

        execute_rollback_for(&app_home).unwrap();
        let mut after_rollback = BTreeMap::new();
        snapshot_tree(&legacy, &legacy, &mut after_rollback);
        assert_eq!(after_rollback, before);

        // Tamper migration state to point backup inside legacy_dir and confirm rollback refuses.
        let tampered = serde_json::json!({
            "status": "migrated",
            "legacy_dir": legacy.to_string_lossy(),
            "backup_path": legacy.join("fake-backup").to_string_lossy(),
            "updated_at": "2026-12-25T00:00:00Z"
        });
        fs::write(
            app_home.join(super::MIGRATION_STATE_FILE),
            serde_json::to_string_pretty(&tampered).unwrap(),
        )
        .unwrap();
        assert!(execute_rollback_for(&app_home).is_err());
        let mut after_refused = BTreeMap::new();
        snapshot_tree(&legacy, &legacy, &mut after_refused);
        assert_eq!(after_refused, before);
    }
}
