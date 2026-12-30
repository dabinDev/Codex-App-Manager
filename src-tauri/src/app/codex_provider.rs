use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use fs4::{FileExt as Fs4FileExt, TryLockError};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::app::brand::SERVICE_NAME;
use crate::app::codex_model_config::{
    build_model_catalog, merge_codex_auth, merge_codex_config, normalize_model_selection,
    validate_codex_default, CodexModelConfigError, CATALOG_NAME,
};
use crate::app::orange_api::ORANGE_BASE_URL;

const MODEL: &str = "gpt-5.5";
const USAGE_SCRIPT: &str = r#"({
    request: {
      url: "{{baseUrl}}/v1/usage",
      method: "GET",
      headers: { "Authorization": "Bearer {{apiKey}}" }
    },
    extractor: function(response) {
      const remaining = response?.remaining ?? response?.quota?.remaining ?? response?.balance;
      const unit = response?.unit ?? response?.quota?.unit ?? "USD";
      return {
        isValid: response?.is_active ?? response?.isValid ?? true,
        remaining,
        unit
      };
    }
  })"#;

#[derive(Debug, Clone)]
pub struct ProviderPaths {
    pub codex_home: PathBuf,
    pub backup_root: PathBuf,
}

impl ProviderPaths {
    pub fn system() -> Result<Self, ProviderWriteError> {
        let codex_home = crate::app::paths::codex_home_dir()
            .ok_or(ProviderWriteError::PathUnavailable)?;
        Ok(Self {
            // Keep snapshots beside the active Codex home. This makes a
            // CODEX_HOME/profile switch unable to mix credentials or restore
            // a backup created for another profile.
            backup_root: codex_home.join(".codex-app-manager-backups"),
            codex_home,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderWriteOutcome {
    Committed,
    FailedBeforeMutation,
    Restored,
    RecoveryRequired,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderWriteReport {
    pub outcome: ProviderWriteOutcome,
    pub backup_dir: Option<String>,
    pub config_path: String,
    pub auth_path: String,
    pub catalog_path: String,
    pub selected_models: Vec<String>,
    pub default_model: String,
    pub codex_was_running: bool,
    pub write_verified: bool,
    pub rollback_verified: bool,
    pub error_code: Option<String>,
}

#[derive(Debug, Error)]
pub enum ProviderWriteError {
    #[error("Codex configuration path is unavailable")]
    PathUnavailable,
    #[error("Codex configuration destination is unsafe")]
    UnsafeDestination,
    #[error("another Codex provider write is already running")]
    Busy,
    #[error("the API key is empty")]
    EmptyKey,
    #[error("Codex provider IO failed")]
    Io,
    #[error("CC Switch is unavailable")]
    CcSwitchUnavailable,
    #[error("Codex configuration backup is invalid")]
    BackupInvalid,
    #[error("Codex configuration backup was not found")]
    BackupNotFound,
    #[error("Codex configuration backup is outside the managed directory")]
    BackupUnsafe,
    #[error("Codex configuration restore requires manual recovery")]
    RecoveryRequired,
    #[error("this operation is not supported on the current platform")]
    UnsupportedPlatform,
    #[error(transparent)]
    ModelConfig(#[from] CodexModelConfigError),
}

impl ProviderWriteError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::PathUnavailable => "provider_path_unavailable",
            Self::UnsafeDestination => "provider_unsafe_destination",
            Self::Busy => "provider_busy",
            Self::EmptyKey => "provider_empty_key",
            Self::Io => "provider_io",
            Self::CcSwitchUnavailable => "ccswitch_unavailable",
            Self::BackupInvalid => "provider_backup_invalid",
            Self::BackupNotFound => "provider_backup_not_found",
            Self::BackupUnsafe => "provider_backup_unsafe",
            Self::RecoveryRequired => "provider_recovery_required",
            Self::UnsupportedPlatform => "unsupported_platform",
            Self::ModelConfig(error) => error.code(),
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct BackupManifest {
    version: u32,
    created_at_unix_ms: u128,
    files: Vec<BackupEntry>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct BackupEntry {
    name: String,
    existed: bool,
    sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderBackupSummary {
    pub backup_dir: String,
    pub created_at_unix_ms: u128,
    pub files: Vec<ProviderBackupFileSummary>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderBackupFileSummary {
    pub name: String,
    pub existed: bool,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRestoreReport {
    pub backup_dir: String,
    pub undo_backup_dir: String,
    pub files_restored: Vec<String>,
    pub write_verified: bool,
    pub codex_was_running: bool,
}

struct Preimage {
    config: Option<Vec<u8>>,
    auth: Option<Vec<u8>>,
    catalog: Option<Vec<u8>>,
}

struct ProviderLock(File);

impl Drop for ProviderLock {
    fn drop(&mut self) {
        let _ = Fs4FileExt::unlock(&self.0);
    }
}

pub struct ProviderWritePermit {
    paths: ProviderPaths,
    _lock: ProviderLock,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProviderWriteFault {
    None,
    #[cfg(test)]
    BeforePreimageRead,
    #[cfg(test)]
    BeforeAuthReplace,
    #[cfg(test)]
    VerificationMismatch,
    #[cfg(test)]
    RollbackFailure,
}

pub fn build_ccswitch_uri(provider_name: &str, api_key: &str) -> String {
    let usage_script = STANDARD.encode(USAGE_SCRIPT.as_bytes());
    let mut url = url::Url::parse("ccswitch://v1/import").expect("fixed CC Switch URL");
    url.query_pairs_mut()
        .append_pair("resource", "provider")
        .append_pair("app", "codex")
        .append_pair("model", MODEL)
        .append_pair("name", provider_name)
        .append_pair("homepage", ORANGE_BASE_URL)
        .append_pair("endpoint", ORANGE_BASE_URL)
        .append_pair("apiKey", api_key)
        .append_pair("configFormat", "json")
        .append_pair("usageEnabled", "true")
        .append_pair("usageScript", &usage_script)
        .append_pair("usageAutoInterval", "30");
    url.to_string()
}

pub fn import_into_ccswitch(provider_name: &str, api_key: &str) -> Result<(), ProviderWriteError> {
    if api_key.trim().is_empty() {
        return Err(ProviderWriteError::EmptyKey);
    }
    let provider_name = match provider_name.trim() {
        "" => SERVICE_NAME,
        name => name,
    };
    let uri = build_ccswitch_uri(provider_name, api_key);
    open_ccswitch_uri(&uri)
}

pub fn begin_provider_write() -> Result<ProviderWritePermit, ProviderWriteError> {
    begin_provider_write_at(&ProviderPaths::system()?)
}

fn begin_provider_write_at(
    paths: &ProviderPaths,
) -> Result<ProviderWritePermit, ProviderWriteError> {
    fs::create_dir_all(&paths.codex_home).map_err(|_| ProviderWriteError::Io)?;
    fs::create_dir_all(&paths.backup_root).map_err(|_| ProviderWriteError::Io)?;
    set_private_directory(&paths.backup_root).map_err(|_| ProviderWriteError::Io)?;
    let canonical_home = paths
        .codex_home
        .canonicalize()
        .map_err(|_| ProviderWriteError::PathUnavailable)?;
    let canonical_backup_root = paths
        .backup_root
        .canonicalize()
        .map_err(|_| ProviderWriteError::PathUnavailable)?;
    let lock = acquire_lock(&canonical_backup_root)?;
    Ok(ProviderWritePermit {
        paths: ProviderPaths {
            codex_home: canonical_home,
            backup_root: canonical_backup_root,
        },
        _lock: lock,
    })
}

pub fn write_provider_files(
    permit: ProviderWritePermit,
    api_key: &str,
    codex_was_running: bool,
) -> Result<ProviderWriteReport, ProviderWriteError> {
    write_model_provider_files(
        permit,
        api_key,
        &[MODEL.to_owned()],
        MODEL,
        codex_was_running,
    )
}

/// Use this key's current GPT catalog, retaining a compatible default if possible.
pub fn write_available_provider_files(
    permit: ProviderWritePermit,
    api_key: &str,
    available: &[String],
    codex_was_running: bool,
) -> Result<ProviderWriteReport, ProviderWriteError> {
    let (models, fallback) = crate::app::codex_model_config::all_models_with_default(available)?;
    let config_path = permit.paths.codex_home.join("config.toml");
    let existing = match read_optional(&config_path) {
        Ok(existing) => existing,
        Err(error) => {
            return Ok(failed_before_mutation_report(
                &config_path,
                &permit.paths.codex_home.join("auth.json"),
                &permit.paths.codex_home.join(CATALOG_NAME),
                models,
                fallback,
                codex_was_running,
                None,
                &error,
            ));
        }
    };
    let preferred = existing
        .as_deref()
        .and_then(|bytes| crate::app::codex_model_config::preferred_model(&models, bytes))
        .unwrap_or(&fallback);
    write_model_provider_files(permit, api_key, &models, preferred, codex_was_running)
}

pub fn write_provider_files_at(
    paths: &ProviderPaths,
    api_key: &str,
    codex_was_running: bool,
) -> Result<ProviderWriteReport, ProviderWriteError> {
    write_model_provider_files_at(
        paths,
        api_key,
        &[MODEL.to_owned()],
        MODEL,
        codex_was_running,
    )
}

#[cfg(test)]
fn write_provider_files_at_with_fault(
    paths: &ProviderPaths,
    api_key: &str,
    codex_was_running: bool,
    fault: ProviderWriteFault,
) -> Result<ProviderWriteReport, ProviderWriteError> {
    write_model_provider_files_at_with_fault(
        paths,
        api_key,
        &[MODEL.to_owned()],
        MODEL,
        codex_was_running,
        fault,
    )
}

pub fn write_model_provider_files(
    permit: ProviderWritePermit,
    api_key: &str,
    models: &[String],
    default_model: &str,
    codex_was_running: bool,
) -> Result<ProviderWriteReport, ProviderWriteError> {
    write_model_provider_files_with_base_url(
        permit,
        api_key,
        models,
        default_model,
        codex_was_running,
        &format!("{}/v1", ORANGE_BASE_URL.trim_end_matches('/')),
    )
}

pub fn write_model_provider_files_with_base_url(
    permit: ProviderWritePermit,
    api_key: &str,
    models: &[String],
    default_model: &str,
    codex_was_running: bool,
    base_url: &str,
) -> Result<ProviderWriteReport, ProviderWriteError> {
    write_model_provider_files_with_permit(
        &permit,
        api_key,
        models,
        default_model,
        codex_was_running,
        base_url,
        ProviderWriteFault::None,
    )
}

pub fn write_model_provider_files_at(
    paths: &ProviderPaths,
    api_key: &str,
    models: &[String],
    default_model: &str,
    codex_was_running: bool,
) -> Result<ProviderWriteReport, ProviderWriteError> {
    write_model_provider_files_at_with_fault(
        paths,
        api_key,
        models,
        default_model,
        codex_was_running,
        ProviderWriteFault::None,
    )
}

fn write_model_provider_files_at_with_fault(
    paths: &ProviderPaths,
    api_key: &str,
    models: &[String],
    default_model: &str,
    codex_was_running: bool,
    fault: ProviderWriteFault,
) -> Result<ProviderWriteReport, ProviderWriteError> {
    let permit = begin_provider_write_at(paths)?;
    write_model_provider_files_with_permit(
        &permit,
        api_key,
        models,
        default_model,
        codex_was_running,
        &format!("{}/v1", ORANGE_BASE_URL.trim_end_matches('/')),
        fault,
    )
}

fn write_model_provider_files_with_permit(
    permit: &ProviderWritePermit,
    api_key: &str,
    models: &[String],
    default_model: &str,
    codex_was_running: bool,
    base_url: &str,
    _fault: ProviderWriteFault,
) -> Result<ProviderWriteReport, ProviderWriteError> {
    let config_path = permit.paths.codex_home.join("config.toml");
    let auth_path = permit.paths.codex_home.join("auth.json");
    let catalog_path = permit.paths.codex_home.join(CATALOG_NAME);
    let selected_models = match normalize_model_selection(models) {
        Ok(models) => models,
        Err(error) => {
            return Ok(failed_before_mutation_report(
                &config_path,
                &auth_path,
                &catalog_path,
                Vec::new(),
                default_model.trim().to_owned(),
                codex_was_running,
                None,
                &error.into(),
            ));
        }
    };
    let default_model = default_model.trim().to_owned();
    if let Err(error) = validate_codex_default(&selected_models, &default_model) {
        return Ok(failed_before_mutation_report(
            &config_path,
            &auth_path,
            &catalog_path,
            selected_models,
            default_model,
            codex_was_running,
            None,
            &error.into(),
        ));
    }

    let prepared = (|| -> Result<(Preimage, Vec<u8>, Vec<u8>, Vec<u8>), ProviderWriteError> {
        if api_key.trim().is_empty() {
            return Err(ProviderWriteError::EmptyKey);
        }
        reject_symlink(&config_path)?;
        reject_symlink(&auth_path)?;
        reject_symlink(&catalog_path)?;
        #[cfg(test)]
        if _fault == ProviderWriteFault::BeforePreimageRead {
            return Err(ProviderWriteError::Io);
        }
        let preimage = Preimage {
            config: read_optional(&config_path)?,
            auth: read_optional(&auth_path)?,
            catalog: read_optional(&catalog_path)?,
        };
        let config = merge_codex_config(
            preimage.config.as_deref(),
            base_url,
            &catalog_path,
            &default_model,
        )?;
        let auth = merge_codex_auth(preimage.auth.as_deref(), api_key)?;
        let catalog = build_model_catalog(&selected_models)?;
        Ok((preimage, config, auth, catalog))
    })();
    let (preimage, config_bytes, auth_bytes, catalog_bytes) = match prepared {
        Ok(prepared) => prepared,
        Err(error) => {
            return Ok(failed_before_mutation_report(
                &config_path,
                &auth_path,
                &catalog_path,
                selected_models,
                default_model,
                codex_was_running,
                None,
                &error,
            ));
        }
    };
    let backup_dir =
        permit
            .paths
            .backup_root
            .join(format!("{}-{}", unix_millis(), uuid::Uuid::new_v4()));
    let backup_string = backup_dir.to_string_lossy().into_owned();
    let mut report = report_base(
        &config_path,
        &auth_path,
        &catalog_path,
        selected_models,
        default_model,
        codex_was_running,
        Some(backup_string),
    );

    if create_backup(&permit.paths.backup_root, &backup_dir, &preimage).is_err() {
        report.outcome = ProviderWriteOutcome::FailedBeforeMutation;
        report.error_code = Some("provider_backup_failed".into());
        return Ok(report);
    }

    let mutation_result = (|| -> Result<(), ProviderWriteError> {
        replace_durable(&config_path, &config_bytes, false).map_err(|_| ProviderWriteError::Io)?;
        replace_durable(&catalog_path, &catalog_bytes, false)
            .map_err(|_| ProviderWriteError::Io)?;
        #[cfg(test)]
        if _fault == ProviderWriteFault::BeforeAuthReplace {
            return Err(ProviderWriteError::Io);
        }
        replace_durable(&auth_path, &auth_bytes, true).map_err(|_| ProviderWriteError::Io)?;
        #[cfg(test)]
        if matches!(
            _fault,
            ProviderWriteFault::VerificationMismatch | ProviderWriteFault::RollbackFailure
        ) {
            fs::write(&auth_path, b"{}").map_err(|_| ProviderWriteError::Io)?;
        }
        verify_written(
            &config_path,
            &auth_path,
            &catalog_path,
            &config_bytes,
            &auth_bytes,
            &catalog_bytes,
            api_key,
        )
    })();

    match mutation_result {
        Ok(()) => {
            report.outcome = ProviderWriteOutcome::Committed;
            report.write_verified = true;
            Ok(report)
        }
        Err(error) => {
            #[cfg(test)]
            let force_rollback_failure = _fault == ProviderWriteFault::RollbackFailure;
            #[cfg(not(test))]
            let force_rollback_failure = false;
            let rollback = if force_rollback_failure {
                false
            } else {
                restore_preimage(&config_path, &auth_path, &catalog_path, &preimage).is_ok()
                    && verify_preimage(&config_path, &auth_path, &catalog_path, &preimage)
            };
            report.outcome = if rollback {
                ProviderWriteOutcome::Restored
            } else {
                ProviderWriteOutcome::RecoveryRequired
            };
            report.rollback_verified = rollback;
            report.error_code = Some(error.code().into());
            Ok(report)
        }
    }
}

pub fn read_local_api_key() -> Option<String> {
    let home = crate::app::paths::codex_home_dir()?;
    read_local_api_key_at(&home)
}

const PROVIDER_BACKUP_FILES: [&str; 3] = ["config.toml", "auth.json", CATALOG_NAME];

fn backup_path_for_name(root: &Path, name: &str) -> Option<PathBuf> {
    if !PROVIDER_BACKUP_FILES.contains(&name) || name.contains('/') || name.contains('\\') {
        return None;
    }
    Some(root.join(name))
}

fn load_valid_backup(
    root: &Path,
    candidate: &Path,
) -> Result<(PathBuf, BackupManifest), ProviderWriteError> {
    let canonical_root = root.canonicalize().map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            ProviderWriteError::BackupNotFound
        } else {
            ProviderWriteError::Io
        }
    })?;
    let canonical = candidate.canonicalize().map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            ProviderWriteError::BackupNotFound
        } else {
            ProviderWriteError::Io
        }
    })?;
    if canonical.parent() != Some(canonical_root.as_path()) || !canonical.is_dir() {
        return Err(ProviderWriteError::BackupUnsafe);
    }
    let manifest_path = canonical.join("manifest.json");
    let manifest_metadata = fs::symlink_metadata(&manifest_path)
        .map_err(|_| ProviderWriteError::BackupInvalid)?;
    if manifest_metadata.file_type().is_symlink() || !manifest_metadata.is_file() {
        return Err(ProviderWriteError::BackupUnsafe);
    }
    let manifest: BackupManifest = serde_json::from_slice(
        &fs::read(manifest_path).map_err(|_| ProviderWriteError::BackupInvalid)?,
    )
    .map_err(|_| ProviderWriteError::BackupInvalid)?;
    if manifest.version != 1 || manifest.files.len() != PROVIDER_BACKUP_FILES.len() {
        return Err(ProviderWriteError::BackupInvalid);
    }
    let mut seen = std::collections::HashSet::new();
    for entry in &manifest.files {
        if backup_path_for_name(&canonical, &entry.name).is_none()
            || !seen.insert(entry.name.clone())
        {
            return Err(ProviderWriteError::BackupInvalid);
        }
        let path = canonical.join(&entry.name);
        let metadata = fs::symlink_metadata(&path);
        if entry.existed {
            let metadata = metadata.map_err(|_| ProviderWriteError::BackupInvalid)?;
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err(ProviderWriteError::BackupUnsafe);
            }
            let bytes = fs::read(&path).map_err(|_| ProviderWriteError::BackupInvalid)?;
            if entry.sha256.as_deref() != Some(sha256_hex(&bytes).as_str()) {
                return Err(ProviderWriteError::BackupInvalid);
            }
        } else if metadata.is_ok() {
            return Err(ProviderWriteError::BackupInvalid);
        }
    }
    if seen.len() != PROVIDER_BACKUP_FILES.len() {
        return Err(ProviderWriteError::BackupInvalid);
    }
    Ok((canonical, manifest))
}

pub fn list_provider_backups() -> Result<Vec<ProviderBackupSummary>, ProviderWriteError> {
    let permit = begin_provider_write()?;
    list_provider_backups_at(&permit.paths)
}

fn list_provider_backups_at(
    paths: &ProviderPaths,
) -> Result<Vec<ProviderBackupSummary>, ProviderWriteError> {
    let mut result = Vec::new();
    let entries = match fs::read_dir(&paths.backup_root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(result),
        Err(_) => return Err(ProviderWriteError::Io),
    };
    for entry in entries {
        let entry = entry.map_err(|_| ProviderWriteError::Io)?;
        if !entry
            .file_type()
            .map_err(|_| ProviderWriteError::Io)?
            .is_dir()
        {
            continue;
        }
        let Ok((path, manifest)) = load_valid_backup(&paths.backup_root, &entry.path()) else {
            continue;
        };
        let files = manifest
            .files
            .iter()
            .map(|file| ProviderBackupFileSummary {
                name: file.name.clone(),
                existed: file.existed,
                size: if file.existed {
                    fs::metadata(path.join(&file.name))
                        .map(|m| m.len())
                        .unwrap_or(0)
                } else {
                    0
                },
            })
            .collect();
        result.push(ProviderBackupSummary {
            backup_dir: path.to_string_lossy().into_owned(),
            created_at_unix_ms: manifest.created_at_unix_ms,
            files,
        });
    }
    result.sort_by(|a, b| b.created_at_unix_ms.cmp(&a.created_at_unix_ms));
    Ok(result)
}

pub fn restore_provider_backup(
    backup_dir: &str,
    codex_was_running: bool,
) -> Result<ProviderRestoreReport, ProviderWriteError> {
    let permit = begin_provider_write()?;
    let mut result = restore_provider_backup_with_permit(permit, backup_dir, codex_was_running)?;
    result.codex_was_running = codex_was_running;
    Ok(result)
}

pub fn validate_provider_backup(
    permit: &ProviderWritePermit,
    backup_dir: &str,
) -> Result<(), ProviderWriteError> {
    let _ = load_valid_backup(&permit.paths.backup_root, Path::new(backup_dir))?;
    Ok(())
}

pub fn restore_provider_backup_with_permit(
    permit: ProviderWritePermit,
    backup_dir: &str,
    codex_was_running: bool,
) -> Result<ProviderRestoreReport, ProviderWriteError> {
    let mut result = restore_provider_backup_at(&permit.paths, backup_dir)?;
    result.codex_was_running = codex_was_running;
    Ok(result)
}

fn restore_provider_backup_at(
    paths: &ProviderPaths,
    backup_dir: &str,
) -> Result<ProviderRestoreReport, ProviderWriteError> {
    let (backup, manifest) = load_valid_backup(&paths.backup_root, Path::new(backup_dir))?;
    for entry in &manifest.files {
        let destination = paths.codex_home.join(&entry.name);
        reject_symlink(&destination)?;
    }
    let preimage = Preimage {
        config: read_optional(&paths.codex_home.join("config.toml"))?,
        auth: read_optional(&paths.codex_home.join("auth.json"))?,
        catalog: read_optional(&paths.codex_home.join(CATALOG_NAME))?,
    };
    let undo_backup_dir = paths
        .backup_root
        .join(format!("{}-{}", unix_millis(), uuid::Uuid::new_v4()));
    create_backup(&paths.backup_root, &undo_backup_dir, &preimage)
        .map_err(|_| ProviderWriteError::Io)?;
    let mutation = (|| -> Result<Vec<String>, ProviderWriteError> {
        let mut restored = Vec::new();
        for entry in &manifest.files {
            let destination = paths.codex_home.join(&entry.name);
            if entry.existed {
                let bytes = fs::read(backup.join(&entry.name))
                    .map_err(|_| ProviderWriteError::BackupInvalid)?;
                replace_durable(&destination, &bytes, entry.name == "auth.json")
                    .map_err(|_| ProviderWriteError::Io)?;
            } else if destination.exists() {
                fs::remove_file(&destination).map_err(|_| ProviderWriteError::Io)?;
                destination
                    .parent()
                    .map_or(Ok(()), sync_dir)
                    .map_err(|_| ProviderWriteError::Io)?;
            }
            restored.push(entry.name.clone());
        }
        Ok(restored)
    })();
    let restored = match mutation {
        Ok(restored) => restored,
        Err(error) => {
            let rollback = restore_preimage(
                &paths.codex_home.join("config.toml"),
                &paths.codex_home.join("auth.json"),
                &paths.codex_home.join(CATALOG_NAME),
                &preimage,
            );
            if rollback.is_err()
                || !verify_preimage(
                    &paths.codex_home.join("config.toml"),
                    &paths.codex_home.join("auth.json"),
                    &paths.codex_home.join(CATALOG_NAME),
                    &preimage,
                )
            {
                return Err(ProviderWriteError::RecoveryRequired);
            }
            return Err(error);
        }
    };
    let verified = manifest.files.iter().all(|entry| {
        let path = paths.codex_home.join(&entry.name);
        match (entry.existed, fs::read(path)) {
            (false, Err(error)) if error.kind() == io::ErrorKind::NotFound => true,
            (true, Ok(bytes)) => entry.sha256.as_deref() == Some(sha256_hex(&bytes).as_str()),
            _ => false,
        }
    });
    if !verified {
        let rollback = restore_preimage(
            &paths.codex_home.join("config.toml"),
            &paths.codex_home.join("auth.json"),
            &paths.codex_home.join(CATALOG_NAME),
            &preimage,
        );
        if rollback.is_err()
            || !verify_preimage(
                &paths.codex_home.join("config.toml"),
                &paths.codex_home.join("auth.json"),
                &paths.codex_home.join(CATALOG_NAME),
                &preimage,
            )
        {
            return Err(ProviderWriteError::RecoveryRequired);
        }
        return Err(ProviderWriteError::Io);
    }
    Ok(ProviderRestoreReport {
        backup_dir: backup.to_string_lossy().into_owned(),
        undo_backup_dir: undo_backup_dir.to_string_lossy().into_owned(),
        files_restored: restored,
        write_verified: true,
        codex_was_running: false,
    })
}

pub fn read_local_api_key_at(codex_home: &Path) -> Option<String> {
    let value: serde_json::Value =
        serde_json::from_slice(&fs::read(codex_home.join("auth.json")).ok()?).ok()?;
    value
        .get("OPENAI_API_KEY")?
        .as_str()
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn acquire_lock(backup_root: &Path) -> Result<ProviderLock, ProviderWriteError> {
    let path = backup_root.join("provider-write.lock");
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|_| ProviderWriteError::Io)?;
    match Fs4FileExt::try_lock(&file) {
        Ok(()) => Ok(ProviderLock(file)),
        Err(TryLockError::WouldBlock) => Err(ProviderWriteError::Busy),
        Err(TryLockError::Error(_)) => Err(ProviderWriteError::Io),
    }
}

fn reject_symlink(path: &Path) -> Result<(), ProviderWriteError> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            Err(ProviderWriteError::UnsafeDestination)
        }
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(ProviderWriteError::Io),
    }
}

fn read_optional(path: &Path) -> Result<Option<Vec<u8>>, ProviderWriteError> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(ProviderWriteError::Io),
    }
}

fn create_backup(backup_root: &Path, backup_dir: &Path, preimage: &Preimage) -> io::Result<()> {
    fs::create_dir_all(backup_dir)?;
    set_private_directory(backup_dir)?;
    if let Some(bytes) = &preimage.config {
        write_durable(&backup_dir.join("config.toml"), bytes)?;
    }
    if let Some(bytes) = &preimage.auth {
        write_private_durable(&backup_dir.join("auth.json"), bytes)?;
    }
    if let Some(bytes) = &preimage.catalog {
        write_durable(&backup_dir.join(CATALOG_NAME), bytes)?;
    }
    let manifest = BackupManifest {
        version: 1,
        created_at_unix_ms: unix_millis(),
        files: vec![
            BackupEntry {
                name: "config.toml".into(),
                existed: preimage.config.is_some(),
                sha256: preimage.config.as_deref().map(sha256_hex),
            },
            BackupEntry {
                name: "auth.json".into(),
                existed: preimage.auth.is_some(),
                sha256: preimage.auth.as_deref().map(sha256_hex),
            },
            BackupEntry {
                name: CATALOG_NAME.into(),
                existed: preimage.catalog.is_some(),
                sha256: preimage.catalog.as_deref().map(sha256_hex),
            },
        ],
    };
    let manifest = serde_json::to_vec_pretty(&manifest).map_err(io::Error::other)?;
    write_durable(&backup_dir.join("manifest.json"), &manifest)?;
    for path in backup_sync_paths(backup_root, backup_dir) {
        sync_dir(path)?;
    }
    Ok(())
}

fn write_durable(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write_durable_with_privacy(path, bytes, false)
}

fn write_private_durable(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write_durable_with_privacy(path, bytes, true)
}

fn write_durable_with_privacy(path: &Path, bytes: &[u8], private: bool) -> io::Result<()> {
    let mut file = create_new_file(path, private)?;
    file.write_all(bytes)?;
    file.flush()?;
    file.sync_all()
}

fn backup_sync_paths<'a>(backup_root: &'a Path, backup_dir: &'a Path) -> Vec<&'a Path> {
    vec![backup_dir, backup_root]
}

#[cfg(unix)]
fn create_new_file(path: &Path, private: bool) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;

    OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(if private { 0o600 } else { 0o666 })
        .open(path)
}

#[cfg(not(unix))]
fn create_new_file(path: &Path, _private: bool) -> io::Result<File> {
    OpenOptions::new().create_new(true).write(true).open(path)
}

fn replace_durable(path: &Path, bytes: &[u8], private: bool) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "file has no parent"))?;
    let file_name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "file has no name"))?
        .to_string_lossy();
    let temp = parent.join(format!(".{file_name}.{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        write_durable_with_privacy(&temp, bytes, private)?;
        replace_file(&temp, path)?;
        sync_dir(parent)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

fn verify_written(
    config_path: &Path,
    auth_path: &Path,
    catalog_path: &Path,
    expected_config: &[u8],
    expected_auth: &[u8],
    expected_catalog: &[u8],
    api_key: &str,
) -> Result<(), ProviderWriteError> {
    if fs::read(config_path).map_err(|_| ProviderWriteError::Io)? != expected_config {
        return Err(ProviderWriteError::Io);
    }
    let auth_bytes = fs::read(auth_path).map_err(|_| ProviderWriteError::Io)?;
    if auth_bytes != expected_auth {
        return Err(ProviderWriteError::Io);
    }
    let auth: serde_json::Value =
        serde_json::from_slice(&auth_bytes).map_err(|_| ProviderWriteError::Io)?;
    if auth.get("OPENAI_API_KEY").and_then(|value| value.as_str()) != Some(api_key) {
        return Err(ProviderWriteError::Io);
    }
    if fs::read(catalog_path).map_err(|_| ProviderWriteError::Io)? != expected_catalog {
        return Err(ProviderWriteError::Io);
    }
    Ok(())
}

fn restore_preimage(
    config_path: &Path,
    auth_path: &Path,
    catalog_path: &Path,
    preimage: &Preimage,
) -> Result<(), ProviderWriteError> {
    restore_one(config_path, preimage.config.as_deref(), false)?;
    restore_one(auth_path, preimage.auth.as_deref(), true)?;
    restore_one(catalog_path, preimage.catalog.as_deref(), false)?;
    Ok(())
}

fn restore_one(path: &Path, bytes: Option<&[u8]>, private: bool) -> Result<(), ProviderWriteError> {
    match bytes {
        Some(bytes) => replace_durable(path, bytes, private).map_err(|_| ProviderWriteError::Io),
        None => match fs::remove_file(path) {
            Ok(()) => path
                .parent()
                .map_or(Ok(()), sync_dir)
                .map_err(|_| ProviderWriteError::Io),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(ProviderWriteError::Io),
        },
    }
}

fn verify_preimage(
    config_path: &Path,
    auth_path: &Path,
    catalog_path: &Path,
    preimage: &Preimage,
) -> bool {
    read_optional(config_path).ok() == Some(preimage.config.clone())
        && read_optional(auth_path).ok() == Some(preimage.auth.clone())
        && read_optional(catalog_path).ok() == Some(preimage.catalog.clone())
}

#[cfg(target_os = "windows")]
fn replace_file(source: &Path, destination: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let destination: Vec<u16> = destination
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let replaced = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if replaced == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
fn replace_file(source: &Path, destination: &Path) -> io::Result<()> {
    fs::rename(source, destination)
}

fn report_base(
    config_path: &Path,
    auth_path: &Path,
    catalog_path: &Path,
    selected_models: Vec<String>,
    default_model: String,
    codex_was_running: bool,
    backup_dir: Option<String>,
) -> ProviderWriteReport {
    ProviderWriteReport {
        outcome: ProviderWriteOutcome::FailedBeforeMutation,
        backup_dir,
        config_path: config_path.to_string_lossy().into_owned(),
        auth_path: auth_path.to_string_lossy().into_owned(),
        catalog_path: catalog_path.to_string_lossy().into_owned(),
        selected_models,
        default_model,
        codex_was_running,
        write_verified: false,
        rollback_verified: false,
        error_code: None,
    }
}

fn failed_before_mutation_report(
    config_path: &Path,
    auth_path: &Path,
    catalog_path: &Path,
    selected_models: Vec<String>,
    default_model: String,
    codex_was_running: bool,
    backup_dir: Option<String>,
    error: &ProviderWriteError,
) -> ProviderWriteReport {
    let mut report = report_base(
        config_path,
        auth_path,
        catalog_path,
        selected_models,
        default_model,
        codex_was_running,
        backup_dir,
    );
    report.error_code = Some(error.code().into());
    report
}

fn sha256_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";

    let digest = Sha256::digest(bytes);
    let mut encoded = String::with_capacity(digest.len() * 2);
    for byte in digest {
        encoded.push(HEX[(byte >> 4) as usize] as char);
        encoded.push(HEX[(byte & 0x0f) as usize] as char);
    }
    encoded
}

fn unix_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0)
}

#[cfg(unix)]
fn sync_dir(path: &Path) -> io::Result<()> {
    File::open(path)?.sync_all()
}

#[cfg(not(unix))]
fn sync_dir(_path: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(unix)]
fn set_private_directory(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
}

#[cfg(not(unix))]
fn set_private_directory(_path: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(target_os = "windows")]
fn open_ccswitch_uri(uri: &str) -> Result<(), ProviderWriteError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let operation: Vec<u16> = std::ffi::OsStr::new("open")
        .encode_wide()
        .chain(Some(0))
        .collect();
    let target: Vec<u16> = std::ffi::OsStr::new(uri)
        .encode_wide()
        .chain(Some(0))
        .collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        Err(ProviderWriteError::CcSwitchUnavailable)
    } else {
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn open_ccswitch_uri(uri: &str) -> Result<(), ProviderWriteError> {
    let status = std::process::Command::new("/usr/bin/open")
        .arg(uri)
        .status()
        .map_err(|_| ProviderWriteError::CcSwitchUnavailable)?;
    if status.success() {
        Ok(())
    } else {
        Err(ProviderWriteError::CcSwitchUnavailable)
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn open_ccswitch_uri(_uri: &str) -> Result<(), ProviderWriteError> {
    Err(ProviderWriteError::UnsupportedPlatform)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    const OLD_CONFIG: &str = "# old config\nmodel = \"old\"\n";

    fn test_root(name: &str) -> PathBuf {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-data")
            .join(format!("{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn fixture(name: &str) -> (PathBuf, ProviderPaths) {
        let root = test_root(name);
        let paths = ProviderPaths {
            codex_home: root.join(".codex"),
            backup_root: root.join("backups"),
        };
        fs::create_dir_all(&paths.codex_home).unwrap();
        fs::write(paths.codex_home.join("config.toml"), OLD_CONFIG).unwrap();
        fs::write(
            paths.codex_home.join("auth.json"),
            r#"{"OPENAI_API_KEY":"old"}"#,
        )
        .unwrap();
        (root, paths)
    }

    #[test]
    fn ccs_link_matches_orangeapi_codex_contract() {
        let uri = build_ccswitch_uri(SERVICE_NAME, "sk-a+b&c");
        let parsed = url::Url::parse(&uri).unwrap();
        let query = parsed.query_pairs().into_owned().collect::<HashMap<_, _>>();
        assert_eq!(parsed.scheme(), "ccswitch");
        assert_eq!(parsed.host_str(), Some("v1"));
        assert_eq!(parsed.path(), "/import");
        assert_eq!(query["resource"], "provider");
        assert_eq!(query["app"], "codex");
        assert_eq!(query["model"], MODEL);
        assert_eq!(query["name"], SERVICE_NAME);
        assert_eq!(query["endpoint"], crate::app::brand::SERVICE_BASE_URL);
        assert_eq!(query["apiKey"], "sk-a+b&c");
        let script = STANDARD.decode(&query["usageScript"]).unwrap();
        assert!(String::from_utf8(script)
            .unwrap()
            .contains("{{baseUrl}}/v1/usage"));
    }

    #[test]
    fn astra_import_and_key_rewrite_keep_config_and_catalog_in_sync() {
        let (root, paths) = fixture("astra-effort");
        let config = paths.codex_home.join("config.toml");
        fs::write(&config, "model_reasoning_effort = \"none\"\n").unwrap();
        let models = ["gpt-5.5".into(), "gpt-6.3-astra".into()];
        let report =
            write_model_provider_files_at(&paths, "test-key", &models, &models[1], false).unwrap();
        assert!(report.write_verified);
        let catalog: serde_json::Value =
            serde_json::from_slice(&fs::read(paths.codex_home.join(CATALOG_NAME)).unwrap())
                .unwrap();
        let default_effort = catalog["models"][1]["default_reasoning_level"]
            .as_str()
            .unwrap();
        let mut doc = fs::read_to_string(&config)
            .unwrap()
            .parse::<toml_edit::DocumentMut>()
            .unwrap();
        assert_eq!(doc["model_reasoning_effort"].as_str(), Some(default_effort));
        doc["model_reasoning_effort"] = toml_edit::value("xhigh");
        fs::write(&config, doc.to_string()).unwrap();
        let report = write_available_provider_files(
            begin_provider_write_at(&paths).unwrap(),
            "new-test-key",
            &models,
            false,
        )
        .unwrap();
        assert!(report.write_verified);
        let doc: toml::Value = toml::from_str(&fs::read_to_string(&config).unwrap()).unwrap();
        assert_eq!(doc["model"].as_str(), Some("gpt-6.3-astra"));
        assert_eq!(doc["model_reasoning_effort"].as_str(), Some("xhigh"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn available_write_keeps_supported_default_and_rejects_non_gpt_keys() {
        let (root, paths) = fixture("available-models");
        fs::write(
            paths.codex_home.join("config.toml"),
            "model = \"gpt-6-luna\"\n",
        )
        .unwrap();
        let report = write_available_provider_files(
            begin_provider_write_at(&paths).unwrap(),
            "test-key",
            &["gpt-6.1-sol".into(), "gpt-6-luna".into()],
            false,
        )
        .unwrap();
        assert_eq!(report.outcome, ProviderWriteOutcome::Committed);
        assert_eq!(report.default_model, "gpt-6-luna");
        let before = fs::read(paths.codex_home.join("config.toml")).unwrap();
        assert!(write_available_provider_files(
            begin_provider_write_at(&paths).unwrap(),
            "test-key",
            &["grok-3".into()],
            false
        )
        .is_err());
        assert_eq!(
            fs::read(paths.codex_home.join("config.toml")).unwrap(),
            before
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn available_write_read_failure_preserves_restart_report() {
        let (root, paths) = fixture("available-read-failure");
        fs::remove_file(paths.codex_home.join("config.toml")).unwrap();
        fs::create_dir(paths.codex_home.join("config.toml")).unwrap();
        let report = write_available_provider_files(
            begin_provider_write_at(&paths).unwrap(),
            "test-key",
            &["gpt-6.1-sol".into()],
            true,
        )
        .expect("failures after closing Codex must retain a structured restart report");
        assert_eq!(report.outcome, ProviderWriteOutcome::FailedBeforeMutation);
        assert!(report.codex_was_running);
        assert!(!report.write_verified);
        assert_eq!(report.error_code.as_deref(), Some("provider_io"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn sha256_manifest_hash_uses_lowercase_hex() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn model_import_commits_three_verified_files_and_preserves_user_config() {
        let root = test_root("provider-model-commit");
        let paths = ProviderPaths {
            codex_home: root.join(".codex"),
            backup_root: root.join("backups"),
        };
        fs::create_dir_all(&paths.codex_home).unwrap();
        fs::write(
            paths.codex_home.join("config.toml"),
            b"# user\n[features]\ngoals = false\n",
        )
        .unwrap();
        fs::write(
            paths.codex_home.join("auth.json"),
            br#"{"tokens":{"keep":true}}"#,
        )
        .unwrap();

        let report = write_model_provider_files_at(
            &paths,
            "secret-key",
            &["deepseek-v3".into(), "gpt-5.5".into()],
            "deepseek-v3",
            false,
        )
        .unwrap();

        assert_eq!(report.outcome, ProviderWriteOutcome::Committed);
        assert!(report.write_verified);
        assert_eq!(report.selected_models, vec!["deepseek-v3", "gpt-5.5"]);
        assert_eq!(report.default_model, "deepseek-v3");
        assert_eq!(
            PathBuf::from(&report.catalog_path),
            paths
                .codex_home
                .canonicalize()
                .unwrap()
                .join("app-manager-model-catalog.json")
        );
        let config = fs::read_to_string(paths.codex_home.join("config.toml")).unwrap();
        assert!(config.contains("# user\n"));
        assert!(config.contains("[features]\ngoals = false\n"));
        assert!(config.contains("model = \"deepseek-v3\""));
        let catalog: serde_json::Value = serde_json::from_slice(
            &fs::read(paths.codex_home.join("app-manager-model-catalog.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(catalog["models"][0]["slug"], "deepseek-v3");
        let auth: serde_json::Value =
            serde_json::from_slice(&fs::read(paths.codex_home.join("auth.json")).unwrap()).unwrap();
        assert_eq!(auth["OPENAI_API_KEY"], "secret-key");
        assert_eq!(auth["auth_mode"], "apikey");
        assert!(auth.get("tokens").is_none());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn model_import_can_bind_codex_to_the_local_opencodex_proxy() {
        let (root, paths) = fixture("provider-opencodex-base-url");
        let report = write_model_provider_files_with_base_url(
            begin_provider_write_at(&paths).unwrap(),
            "secret-key",
            &["gpt-5.5".into()],
            "gpt-5.5",
            false,
            "http://127.0.0.1:10100/v1",
        )
        .unwrap();
        assert_eq!(report.outcome, ProviderWriteOutcome::Committed);
        let config = fs::read_to_string(paths.codex_home.join("config.toml")).unwrap();
        assert!(config.contains("openai_base_url = \"http://127.0.0.1:10100/v1\""));
        assert!(!config.contains("secret-key"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn model_import_rolls_back_all_three_preimages_and_records_them() {
        let root = test_root("provider-model-rollback");
        let paths = ProviderPaths {
            codex_home: root.join(".codex"),
            backup_root: root.join("backups"),
        };
        fs::create_dir_all(&paths.codex_home).unwrap();
        let config_before = b"# before\nmodel = \"old\"\n";
        let auth_before = br#"{"OPENAI_API_KEY":"old","keep":true}"#;
        let catalog_before = br#"{"models":[{"slug":"old"}]}"#;
        fs::write(paths.codex_home.join("config.toml"), config_before).unwrap();
        fs::write(paths.codex_home.join("auth.json"), auth_before).unwrap();
        fs::write(
            paths.codex_home.join("app-manager-model-catalog.json"),
            catalog_before,
        )
        .unwrap();

        let report = write_model_provider_files_at_with_fault(
            &paths,
            "secret-key",
            &["gpt-5.5".into()],
            "gpt-5.5",
            true,
            ProviderWriteFault::BeforeAuthReplace,
        )
        .unwrap();

        assert_eq!(report.outcome, ProviderWriteOutcome::Restored);
        assert!(report.rollback_verified);
        assert_eq!(
            fs::read(paths.codex_home.join("config.toml")).unwrap(),
            config_before
        );
        assert_eq!(
            fs::read(paths.codex_home.join("auth.json")).unwrap(),
            auth_before
        );
        assert_eq!(
            fs::read(paths.codex_home.join("app-manager-model-catalog.json")).unwrap(),
            catalog_before
        );
        let manifest: serde_json::Value = serde_json::from_slice(
            &fs::read(PathBuf::from(report.backup_dir.unwrap()).join("manifest.json")).unwrap(),
        )
        .unwrap();
        let names = manifest["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["name"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            names,
            vec!["config.toml", "auth.json", "app-manager-model-catalog.json"]
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn invalid_model_import_preimage_fails_before_backup() {
        let root = test_root("provider-model-invalid-preimage");
        let paths = ProviderPaths {
            codex_home: root.join(".codex"),
            backup_root: root.join("backups"),
        };
        fs::create_dir_all(&paths.codex_home).unwrap();
        fs::write(paths.codex_home.join("config.toml"), b"[invalid").unwrap();

        let report = write_model_provider_files_at(
            &paths,
            "secret-key",
            &["gpt-5.5".into()],
            "gpt-5.5",
            false,
        )
        .unwrap();

        assert_eq!(report.outcome, ProviderWriteOutcome::FailedBeforeMutation);
        assert_eq!(
            report.error_code.as_deref(),
            Some("provider_config_invalid")
        );
        assert!(report.backup_dir.is_none());
        assert_eq!(
            fs::read(paths.codex_home.join("config.toml")).unwrap(),
            b"[invalid"
        );
        assert!(!paths
            .codex_home
            .join("app-manager-model-catalog.json")
            .exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn legacy_write_uses_the_verified_model_transaction() {
        let (root, paths) = fixture("provider-commit");
        let report = write_provider_files_at(&paths, "sk-new", false).unwrap();
        assert_eq!(report.outcome, ProviderWriteOutcome::Committed);
        assert!(report.write_verified);
        let config = fs::read_to_string(paths.codex_home.join("config.toml")).unwrap();
        assert!(config.contains("# old config\n"));
        assert!(config.contains(&format!("openai_base_url = \"{ORANGE_BASE_URL}/v1\"")));
        assert!(paths.codex_home.join(CATALOG_NAME).is_file());
        let backup = PathBuf::from(report.backup_dir.unwrap());
        assert_eq!(
            fs::read_to_string(backup.join("config.toml")).unwrap(),
            OLD_CONFIG
        );
        assert_eq!(
            read_local_api_key_at(&paths.codex_home).as_deref(),
            Some("sk-new")
        );
        assert!(backup.join("manifest.json").is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;

            assert_eq!(
                fs::metadata(paths.codex_home.join("auth.json"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(backup.join("auth.json"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
            assert_eq!(
                fs::metadata(&backup).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn provider_backups_can_be_listed_and_restored_with_manifest_verification() {
        let (root, paths) = fixture("provider-history-restore");
        let report = write_provider_files_at(&paths, "sk-new", false).unwrap();
        let backup_dir = report.backup_dir.clone().unwrap();
        let listed = list_provider_backups_at(&paths).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].backup_dir, backup_dir);
        assert!(listed[0]
            .files
            .iter()
            .any(|file| file.name == "auth.json" && file.existed));

        fs::write(paths.codex_home.join("config.toml"), b"changed").unwrap();
        let restored = restore_provider_backup_at(&paths, &backup_dir).unwrap();
        assert!(restored.write_verified);
        assert_ne!(restored.undo_backup_dir, backup_dir);
        assert!(PathBuf::from(&restored.undo_backup_dir)
            .join("manifest.json")
            .is_file());
        assert_eq!(
            fs::read_to_string(paths.codex_home.join("config.toml")).unwrap(),
            OLD_CONFIG
        );
        assert_eq!(
            read_local_api_key_at(&paths.codex_home).as_deref(),
            Some("old")
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn provider_backup_rejects_path_traversal_and_tampered_manifest() {
        let (root, paths) = fixture("provider-history-invalid");
        assert!(matches!(list_provider_backups_at(&paths), Ok(_)));
        assert!(matches!(
            restore_provider_backup_at(&paths, "../outside"),
            Err(ProviderWriteError::BackupNotFound | ProviderWriteError::BackupUnsafe)
        ));
        let report = write_provider_files_at(&paths, "sk-new", false).unwrap();
        let backup = PathBuf::from(report.backup_dir.unwrap());
        fs::write(backup.join("config.toml"), b"tampered").unwrap();
        assert!(matches!(
            restore_provider_backup_at(&paths, &backup.to_string_lossy()),
            Err(ProviderWriteError::BackupInvalid)
        ));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn provider_write_preserves_existing_atomic_backup_sidecars() {
        let (root, paths) = fixture("provider-existing-sidecars");
        let config_sidecar = paths.codex_home.join("config.toml.bak");
        let auth_sidecar = paths.codex_home.join("auth.json.bak");
        fs::write(&config_sidecar, b"user-config-backup").unwrap();
        fs::write(&auth_sidecar, b"user-auth-backup").unwrap();

        let report = write_provider_files_at(&paths, "sk-new", false).unwrap();

        assert_eq!(report.outcome, ProviderWriteOutcome::Committed);
        assert_eq!(fs::read(config_sidecar).unwrap(), b"user-config-backup");
        assert_eq!(fs::read(auth_sidecar).unwrap(), b"user-auth-backup");
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn private_file_is_private_as_soon_as_it_is_created() {
        use std::os::unix::fs::PermissionsExt;

        let root = test_root("provider-private-create");
        let path = root.join("auth.json");
        let file = create_new_file(&path, true).unwrap();

        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        drop(file);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn durable_backup_syncs_the_child_before_its_parent_root() {
        let root = Path::new("backups");
        let child = root.join("transaction");

        assert_eq!(backup_sync_paths(root, &child), vec![child.as_path(), root]);
    }

    #[test]
    fn provider_write_permit_excludes_other_writers() {
        let (root, paths) = fixture("provider-lock");
        let permit = begin_provider_write_at(&paths).unwrap();

        assert!(matches!(
            begin_provider_write_at(&paths),
            Err(ProviderWriteError::Busy)
        ));

        drop(permit);
        assert!(begin_provider_write_at(&paths).is_ok());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn unsafe_destination_after_shutdown_returns_a_structured_report() {
        let (root, paths) = fixture("provider-unsafe-after-shutdown");
        let config_path = paths.codex_home.join("config.toml");
        fs::remove_file(&config_path).unwrap();
        fs::create_dir(&config_path).unwrap();

        let report = write_provider_files_at(&paths, "sk-new", true)
            .expect("post-shutdown validation must return a report");

        assert_eq!(report.outcome, ProviderWriteOutcome::FailedBeforeMutation);
        assert!(report.codex_was_running);
        assert_eq!(
            report.error_code.as_deref(),
            Some("provider_unsafe_destination")
        );
        assert!(report.backup_dir.is_none());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn preimage_read_failure_after_shutdown_returns_a_structured_report() {
        let (root, paths) = fixture("provider-read-after-shutdown");

        let report = write_provider_files_at_with_fault(
            &paths,
            "sk-new",
            true,
            ProviderWriteFault::BeforePreimageRead,
        )
        .expect("post-shutdown read failure must return a report");

        assert_eq!(report.outcome, ProviderWriteOutcome::FailedBeforeMutation);
        assert!(report.codex_was_running);
        assert_eq!(report.error_code.as_deref(), Some("provider_io"));
        assert!(report.backup_dir.is_none());
        assert_eq!(
            fs::read_to_string(paths.codex_home.join("config.toml")).unwrap(),
            OLD_CONFIG
        );
        assert_eq!(
            read_local_api_key_at(&paths.codex_home).as_deref(),
            Some("old")
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn second_replace_failure_restores_both_preimages() {
        let (root, paths) = fixture("provider-rollback");
        let report = write_provider_files_at_with_fault(
            &paths,
            "sk-new",
            true,
            ProviderWriteFault::BeforeAuthReplace,
        )
        .unwrap();
        assert_eq!(report.outcome, ProviderWriteOutcome::Restored);
        assert!(report.rollback_verified);
        assert_eq!(
            fs::read_to_string(paths.codex_home.join("config.toml")).unwrap(),
            OLD_CONFIG
        );
        assert_eq!(
            read_local_api_key_at(&paths.codex_home).as_deref(),
            Some("old")
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn verification_mismatch_restores_both_preimages() {
        let (root, paths) = fixture("provider-verification-rollback");
        let report = write_provider_files_at_with_fault(
            &paths,
            "sk-new",
            true,
            ProviderWriteFault::VerificationMismatch,
        )
        .unwrap();

        assert_eq!(report.outcome, ProviderWriteOutcome::Restored);
        assert!(report.rollback_verified);
        assert_eq!(
            fs::read_to_string(paths.codex_home.join("config.toml")).unwrap(),
            OLD_CONFIG
        );
        assert_eq!(
            read_local_api_key_at(&paths.codex_home).as_deref(),
            Some("old")
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn originally_missing_files_are_removed_during_rollback() {
        let root = test_root("provider-missing-rollback");
        let paths = ProviderPaths {
            codex_home: root.join(".codex"),
            backup_root: root.join("backups"),
        };
        fs::create_dir_all(&paths.codex_home).unwrap();
        let report = write_provider_files_at_with_fault(
            &paths,
            "sk-new",
            false,
            ProviderWriteFault::BeforeAuthReplace,
        )
        .unwrap();
        assert_eq!(report.outcome, ProviderWriteOutcome::Restored);
        assert!(!paths.codex_home.join("config.toml").exists());
        assert!(!paths.codex_home.join("auth.json").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn verification_failure_with_failed_rollback_requires_recovery() {
        let (root, paths) = fixture("provider-recovery-required");
        let report = write_provider_files_at_with_fault(
            &paths,
            "sk-new",
            false,
            ProviderWriteFault::RollbackFailure,
        )
        .unwrap();
        assert_eq!(report.outcome, ProviderWriteOutcome::RecoveryRequired);
        assert!(!report.rollback_verified);
        assert!(report.backup_dir.is_some());
        let _ = fs::remove_dir_all(root);
    }
}
