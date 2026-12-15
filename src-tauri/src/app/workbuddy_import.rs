use super::conversation_alignment::{set_private_directory, write_private_new};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

const INVALID: &str = "workbuddy_config_invalid";
const CONFLICT: &str = "workbuddy_model_conflict";
const BUSY: &str = "workbuddy_busy";
const BACKUP_BUSY: &str = "workbuddy_backup_busy";
const TRANSACTION: &str = "workbuddy_transaction_unavailable";
const IO: &str = "workbuddy_write_failed";
const PATH: &str = "workbuddy_path_unavailable";
const VERIFY: &str = "workbuddy_verify_failed";
const MAX_CONFIG_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkBuddyImportReport {
    added_count: usize,
    updated_count: usize,
    unchanged_count: usize,
}

pub fn chat_models(mut models: Vec<String>) -> Vec<String> {
    // The catalog returns IDs, not capabilities. Exclude known non-chat
    // families without restricting other vendors' custom chat identifiers.
    models.retain(|model| {
        if model.starts_with("custom-local:") || !super::codex_model_config::valid_model_id(model) {
            return false;
        }
        !model
            .to_ascii_lowercase()
            .split('/')
            .any(non_chat_component)
    });
    models
}

fn non_chat_component(id: &str) -> bool {
    // Match purpose tokens even at the end of a versioned or vendor-qualified
    // ID, without treating names like `embedded-chat` as embedding endpoints.
    if id.split(['-', '_', '.', ':']).any(|token| {
        matches!(
            token,
            "embed"
                | "embedding"
                | "embeddings"
                | "rerank"
                | "reranker"
                | "moderation"
                | "tts"
                | "transcribe"
                | "realtime"
                | "seedream"
                | "seedance"
                | "hailuo"
        )
    }) {
        return true;
    }
    [
        "gpt-image",
        "chatgpt-image",
        "gpt-video",
        "qwen-image",
        "grok-2-image",
        "glm-image",
        "cogview",
        "image-",
        "speech-",
        "music-",
        "minimax-image-",
        "minimax-music-",
        "minimax-speech-",
        "minimax-video-",
        "video-0",
        "t2v-",
        "i2v-",
        "dall-e",
        "sora-",
        "veo-",
        "imagen-",
        "whisper-",
        "grok-imagine",
        "bge-",
        "multilingual-e5-",
        "voyage-",
        "flux-",
        "flux.",
        "stable-diffusion",
        "stable-image-",
        "cogvideox",
        "jimeng-",
        "hunyuanvideo",
        "ideogram-",
        "wan-2.",
        "kling-",
        "wan2.",
    ]
    .iter()
    .any(|prefix| id.starts_with(prefix))
        || (id.starts_with("gemini-") && id.contains("-image"))
        || matches!(
            id,
            "sora" | "flux" | "imagen" | "veo" | "kling" | "images" | "video"
        )
}

// WorkBuddy silently drops entries with invalid optional field types, even
// when the ID, URL and key are correct. Preserve user options or fail the batch.
fn valid_options(row: &Value) -> bool {
    ["name", "vendor"]
        .iter()
        .all(|field| row.get(*field).is_none_or(Value::is_string))
        && [
            "supportsToolCall",
            "supportsImages",
            "supportsReasoning",
            "onlyReasoning",
            "disabled",
        ]
        .iter()
        .all(|field| row.get(*field).is_none_or(Value::is_boolean))
        && row.get("reasoning").is_none_or(Value::is_object)
        && ["maxInputTokens", "maxOutputTokens", "temperature"]
            .iter()
            .all(|field| {
                row.get(*field).is_none_or(|value| {
                    value.is_number()
                        || value
                            .as_str()
                            .and_then(|s| s.trim().parse::<f64>().ok())
                            .is_some_and(f64::is_finite)
                })
            })
}

// WorkBuddy desktop stores an array by default. Its model provider also reads
// the object form, where a nonempty availableModels restricts visibility.
fn merge(
    config: &mut Value,
    ids: &[String],
    key: &str,
) -> Result<WorkBuddyImportReport, &'static str> {
    let mut report = WorkBuddyImportReport::default();
    let url = format!("{}/v1", super::brand::SERVICE_BASE_URL);
    let full_url = format!("{url}/chat/completions");
    let mut newly_visible = std::collections::HashSet::new();
    if let Some(allowed) = config.get_mut("availableModels") {
        let allowed = allowed.as_array_mut().ok_or(INVALID)?;
        if !allowed.iter().all(Value::is_string) {
            return Err(INVALID);
        }
        if !allowed.is_empty() {
            for id in ids {
                let prefixed = format!("custom-local:{id}");
                if !allowed.iter().any(|v| v == id || v == &prefixed) {
                    allowed.push(json!(id));
                    newly_visible.insert(id);
                }
            }
        }
    }
    let rows = match config {
        Value::Array(rows) => rows,
        Value::Object(object) => object
            .get_mut("models")
            .and_then(Value::as_array_mut)
            .ok_or(INVALID)?,
        _ => return Err(INVALID),
    };
    for id in ids {
        let mut matches = rows.iter_mut().filter(|m| {
            m.get("id").and_then(Value::as_str).is_some_and(|old| {
                let old = old.trim();
                old.strip_prefix("custom-local:").unwrap_or(old) == id
            })
        });
        if let Some(row) = matches.next() {
            let endpoint = row["url"].as_str().ok_or(CONFLICT)?.trim_end_matches('/');
            if matches.next().is_some() || (endpoint != url && endpoint != full_url) {
                return Err(CONFLICT);
            }
            let before = row.clone();
            // The desktop client checks `api` before appending /chat/completions.
            row.as_object_mut().ok_or(INVALID)?.remove("api");
            row["id"] = json!(id);
            row["apiKey"] = json!(key);
            row["url"] = json!(url);
            row["useCustomProtocol"] = json!(false);
            if row["disabled"] == true {
                row["disabled"] = json!(false);
            }
            if row["supportsToolCall"].is_null() {
                row["supportsToolCall"] = json!(true);
            }
            if !valid_options(row) {
                return Err(INVALID);
            }
            if *row == before && !newly_visible.contains(id) {
                report.unchanged_count += 1;
            } else {
                report.updated_count += 1;
            }
        } else {
            rows.push(json!({
                "id": id, "name": id, "vendor": "Custom", "url": url,
                "apiKey": key, "supportsToolCall": true, "useCustomProtocol": false
            }));
            report.added_count += 1;
        }
    }
    Ok(report)
}

// WorkBuddy uses a proper-lockfile directory for all user model updates.
// Never break an existing lock: WorkBuddy manages its own stale locks.
struct ModelLock {
    handle: fs::File,
}

impl ModelLock {
    fn acquire(path: PathBuf) -> Result<Self, &'static str> {
        let started = std::time::SystemTime::now();
        fs::create_dir(&path).map_err(|err| match err.kind() {
            io::ErrorKind::AlreadyExists => BUSY,
            _ => IO,
        })?;
        let result = Self::open_created(path.clone(), started);
        if result.is_err() {
            // A transient sharing violation must not strand our freshly
            // created directory. Never clean up after the lease could lapse.
            for _ in 0..3 {
                if !Self::within_lease(started) || fs::remove_dir(&path).is_ok() {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
        }
        result
    }

    fn within_lease(started: std::time::SystemTime) -> bool {
        started
            .elapsed()
            .is_ok_and(|age| age < std::time::Duration::from_secs(5))
    }

    fn open_created(path: PathBuf, started: std::time::SystemTime) -> Result<Self, &'static str> {
        let mut options = fs::OpenOptions::new();
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::{
                DELETE, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
                FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_WRITE_ATTRIBUTES,
            };
            // Pin this directory even if suspended beyond WorkBuddy's stale
            // timeout. Closing the handle releases only the directory we own.
            options
                .access_mode(DELETE | FILE_READ_ATTRIBUTES | FILE_WRITE_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT);
        }
        let opened = options.open(&path);
        // WorkBuddy reclaims a lock after 10s. Wall time includes suspension.
        // Before touching or arming deletion on the handle, require acquisition
        // to have completed within half that lease, even if open failed.
        if !Self::within_lease(started) {
            return Err(BUSY);
        }
        let handle = opened.map_err(|_| IO)?;
        delete_on_close(&handle)?;
        Ok(Self { handle })
    }

    fn refresh(&self) -> Result<(), &'static str> {
        self.handle
            .set_modified(std::time::SystemTime::now())
            .map_err(|_| BUSY)
    }
}

fn delete_on_close(handle: &fs::File) -> Result<(), &'static str> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
    };
    let info = FILE_DISPOSITION_INFO { DeleteFile: true };
    // SAFETY: the handle is pinned without FILE_SHARE_DELETE and
    // info remains live for this synchronous operation on its handle.
    if unsafe {
        SetFileInformationByHandle(
            handle.as_raw_handle(),
            FileDispositionInfo,
            std::ptr::from_ref(&info).cast(),
            std::mem::size_of_val(&info) as u32,
        )
    } == 0
    {
        return Err(IO);
    }
    Ok(())
}

fn validate_destination(path: &Path, directory: bool) -> Result<(), &'static str> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(PATH),
    };
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(PATH);
        }
    }
    if (directory && !meta.is_dir()) || (!directory && !meta.is_file()) {
        return Err(PATH);
    }
    Ok(())
}

fn read_config(path: &Path) -> Result<Option<Vec<u8>>, &'static str> {
    validate_destination(path, false)?;
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(IO),
    };
    read_limited(&file).map(Some)
}

fn read_limited(file: &fs::File) -> Result<Vec<u8>, &'static str> {
    use std::io::Read;
    let mut bytes = Vec::new();
    file.take(MAX_CONFIG_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| IO)?;
    if bytes.len() > MAX_CONFIG_BYTES {
        return Err(INVALID);
    }
    Ok(bytes)
}

fn check_local_volume(dir: &Path) -> Result<(), &'static str> {
    use std::path::{Component, Prefix};
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;

    let Some(Component::Prefix(prefix)) = dir.components().next() else {
        return Err(PATH);
    };
    let (Prefix::Disk(letter) | Prefix::VerbatimDisk(letter)) = prefix.kind() else {
        return Err(PATH);
    };
    let root = [u16::from(letter), b':' as u16, b'\\' as u16, 0];
    const DRIVE_FIXED: u32 = 3;
    // SAFETY: root is a NUL-terminated drive root valid for this synchronous call.
    if unsafe { GetDriveTypeW(root.as_ptr()) } != DRIVE_FIXED {
        return Err(PATH);
    }
    Ok(())
}

fn check_local_dir(dir: &Path) -> Result<(), &'static str> {
    use std::path::Component;
    if !dir.is_absolute() {
        return Err(PATH);
    }
    check_local_volume(dir)?;
    // Reject symlinks and junctions in the parents before traversing them.
    let mut current = PathBuf::new();
    for part in dir.components() {
        current.push(part);
        match part {
            Component::ParentDir => return Err(PATH),
            Component::Normal(_) => validate_destination(&current, true)?,
            _ => (),
        }
    }
    Ok(())
}

// All moves stay on the same volume. MoveFileEx without REPLACE_EXISTING
// preserves the staged ACL and never displaces a concurrent writer's file.
fn move_to_empty(from: &Path, to: &Path) -> Result<(), &'static str> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    let wide = |p: &Path| {
        p.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    let (source, target) = (wide(from), wide(to));
    // SAFETY: both paths are NUL terminated and live through the call.
    if unsafe { MoveFileExW(source.as_ptr(), target.as_ptr(), MOVEFILE_WRITE_THROUGH) } != 0 {
        return Ok(());
    }
    Err(match io::Error::last_os_error().kind() {
        io::ErrorKind::AlreadyExists => BUSY,
        _ => IO,
    })
}

fn transaction_error(fallback: &'static str) -> &'static str {
    use windows_sys::Win32::Foundation::{
        ERROR_EFS_NOT_ALLOWED_IN_TRANSACTION, ERROR_INVALID_FUNCTION, ERROR_NOT_SUPPORTED,
        ERROR_OPERATION_NOT_SUPPORTED_IN_TRANSACTION, ERROR_RM_NOT_ACTIVE,
        ERROR_TRANSACTIONAL_CONFLICT, ERROR_TRANSACTIONS_UNSUPPORTED_REMOTE,
    };
    match io::Error::last_os_error()
        .raw_os_error()
        .map(|code| code as u32)
    {
        Some(ERROR_TRANSACTIONAL_CONFLICT) => BUSY,
        Some(
            ERROR_INVALID_FUNCTION
            | ERROR_NOT_SUPPORTED
            | ERROR_RM_NOT_ACTIVE
            | ERROR_TRANSACTIONS_UNSUPPORTED_REMOTE
            | ERROR_EFS_NOT_ALLOWED_IN_TRANSACTION
            | ERROR_OPERATION_NOT_SUPPORTED_IN_TRANSACTION,
        ) => TRANSACTION,
        _ => fallback,
    }
}

fn replace_existing(
    temp: &Path,
    path: &Path,
    snapshot: &Path,
    backup: &Path,
    expected: &[u8],
) -> Result<(), &'static str> {
    use std::os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::{FromRawHandle, OwnedHandle},
    };
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::{GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE},
        Storage::FileSystem::{
            CommitTransaction, CreateFileTransactedW, CreateTransaction, MoveFileTransactedW,
            DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
            MOVEFILE_REPLACE_EXISTING, OPEN_EXISTING,
        },
    };
    let wide = |p: &Path| {
        p.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    // Transacted renames can succeed while a backup viewer denies deletion.
    // Respect that sharing mode before making any changes.
    if let Err(error) = fs::OpenOptions::new()
        .access_mode(DELETE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(backup)
    {
        if error.kind() != io::ErrorKind::NotFound {
            return Err(BACKUP_BUSY);
        }
    }
    // Keep the active path visible and commit the two private files together.
    // Closing an uncommitted transaction aborts all of its changes.
    // SAFETY: optional parameters are null, both successful handles have one
    // owner, and each NUL-terminated path outlives the synchronous Win32 call.
    unsafe {
        let tx = CreateTransaction(null_mut(), null_mut(), 0, 0, 0, 0, null());
        if tx == INVALID_HANDLE_VALUE {
            return Err(TRANSACTION);
        }
        let _transaction = OwnedHandle::from_raw_handle(tx);
        let target = wide(path);
        let raw = CreateFileTransactedW(
            target.as_ptr(),
            GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ,
            null(),
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT,
            null_mut(),
            tx,
            null(),
            null(),
        );
        if raw == INVALID_HANDLE_VALUE {
            return Err(transaction_error(IO));
        }
        let file = fs::File::from_raw_handle(raw);
        if file.metadata().map_err(|_| IO)?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(PATH);
        }
        if read_limited(&file)? != expected {
            return Err(BUSY);
        }
        drop(file);
        for (source, dest, error) in [(snapshot, backup, BACKUP_BUSY), (temp, path, IO)] {
            if MoveFileTransactedW(
                wide(source).as_ptr(),
                wide(dest).as_ptr(),
                None,
                null(),
                MOVEFILE_REPLACE_EXISTING,
                tx,
            ) == 0
            {
                return Err(transaction_error(error));
            }
        }
        if CommitTransaction(tx) == 0 {
            return Err(transaction_error(IO));
        }
    }
    Ok(())
}

// Stage private bytes before the last conflict check, so an external edit
// during the write / fsync cannot be silently discarded by the rename.
fn publish(
    dir: &Path,
    lock: &ModelLock,
    previous: Option<&[u8]>,
    bytes: &[u8],
) -> Result<(), &'static str> {
    let path = dir.join("models.json");
    let backup = dir.join("models.json.app-manager.bak");
    // Windows files first inherit their parent's ACL. Restrict the staging
    // directory before creating even an empty file that will contain keys.
    let staging = tempfile::Builder::new()
        .prefix(".workbuddy-models-")
        .tempdir_in(dir)
        .map_err(|_| IO)?;
    set_private_directory(staging.path()).map_err(|_| IO)?;
    let temp = staging.path().join("models.tmp");
    let snapshot = staging.path().join("backup.tmp");
    if let Some(original) = previous {
        validate_destination(&backup, false)?;
        write_private_new(&snapshot, original).map_err(|_| IO)?;
    }
    write_private_new(&temp, bytes).map_err(|_| IO)?;
    lock.refresh()?;
    if read_config(&path)?.as_deref() != previous {
        return Err(BUSY);
    }
    match previous {
        Some(original) => replace_existing(&temp, &path, &snapshot, &backup, original)?,
        None => move_to_empty(&temp, &path)?,
    }
    if !matches!(read_config(&path), Ok(Some(actual)) if actual == bytes) {
        return Err(VERIFY);
    }
    Ok(())
}

pub fn import_models(ids: &[String], key: &str) -> Result<WorkBuddyImportReport, &'static str> {
    // WorkBuddy 5.9.3 trims both overrides and skips blank values. Never
    // redirect a credential write if a configured path cannot be decoded.
    for name in ["WORKBUDDY_CONFIG_DIR", "CODEBUDDY_CONFIG_DIR"] {
        if let Some(value) = std::env::var_os(name) {
            let dir = value.to_str().ok_or(PATH)?.trim();
            if !dir.is_empty() {
                return import_in(Path::new(dir), ids, key);
            }
        }
    }
    let user = directories::UserDirs::new().ok_or(PATH)?;
    import_in(&user.home_dir().join(".workbuddy"), ids, key)
}

fn import_in(dir: &Path, ids: &[String], key: &str) -> Result<WorkBuddyImportReport, &'static str> {
    if key.trim().is_empty() {
        return Err("provider_empty_key");
    }
    check_local_dir(dir)?;
    fs::create_dir_all(dir).map_err(|_| PATH)?;
    let lock = ModelLock::acquire(dir.join(".models.json.workbuddy.lock"))?;
    let path = dir.join("models.json");
    let previous = read_config(&path)?;
    let mut config = match previous.as_deref() {
        None => json!([]),
        Some(bytes) => serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
            .map_err(|_| INVALID)?,
    };
    let report = merge(&mut config, ids, key)?;
    if report.added_count == 0 && report.updated_count == 0 {
        lock.refresh()?;
        if read_config(&path)? != previous {
            return Err(BUSY);
        }
        return Ok(report);
    }
    let next = serde_json::to_vec(&config).map_err(|_| INVALID)?;
    if next.len() > MAX_CONFIG_BYTES {
        return Err(INVALID);
    }
    publish(dir, &lock, previous.as_deref(), &next)?;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn import_at(
        home: &Path,
        ids: &[String],
        key: &str,
    ) -> Result<WorkBuddyImportReport, &'static str> {
        import_in(&home.canonicalize().unwrap().join(".workbuddy"), ids, key)
    }

    fn selected(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|id| id.to_string()).collect()
    }

    #[test]
    fn rejects_network_paths_before_accessing_them() {
        for path in [
            r"\\example.invalid\share\profile",
            r"\\?\UNC\example.invalid\share",
        ] {
            assert_eq!(check_local_dir(Path::new(path)), Err(PATH));
        }
    }

    #[test]
    fn custom_catalog_accepts_other_families_but_not_media_only_models() {
        let models = selected(&[
            "claude-sonnet",
            "gpt-image-1",
            "gpt-image-2/edits",
            "fal-ai/flux/dev",
            "black-forest-labs/FLUX.1-dev",
            "black-forest-labs/FLUX.1-schnell",
            "lmms-lab/LLaVA-Video-7B-Qwen2",
            "vendor/multi-image-chat",
            "gpt-video-4",
            "qwen-image-edit",
            "gemini-2.5-flash-image-preview",
            "MiniMax/image-01",
            "MiniMax/speech-02-hd",
            "MiniMax/music-2.5",
            "glm-image",
            "cogview-4-250304",
            "MiniMax/MiniMax-Hailuo-2.3",
            "bytedance/seedream-4.0",
            "bytedance/seedance-1.5-pro",
            "MiniMax/MiniMax-M2.5",
            "gemini-2.5-pro",
            "grok-3",
            "vendor/test-model",
            "sora-2",
            "BAAI/bge-reranker-v2-m3",
            "cohere/embed-english-v3.0",
            "mistral-embed",
            "mistralai/codestral-embed",
            "vendor/mistral-embed:latest",
            "vendor/embedded-chat",
            "embed-multilingual-v3.0",
            "rerank-v3.5",
            "custom-local:duplicate",
            "text-embedding-3-small",
            "gpt-6.3-astra",
        ]);
        assert_eq!(
            chat_models(models),
            selected(&[
                "claude-sonnet",
                "lmms-lab/LLaVA-Video-7B-Qwen2",
                "vendor/multi-image-chat",
                "MiniMax/MiniMax-M2.5",
                "gemini-2.5-pro",
                "grok-3",
                "vendor/test-model",
                "vendor/embedded-chat",
                "gpt-6.3-astra"
            ])
        );
    }

    #[test]
    fn delayed_acquisition_does_not_adopt_or_delete_a_reclaimed_lock() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join(".models.json.workbuddy.lock");
        fs::create_dir(&path).unwrap();
        let expired = std::time::SystemTime::now() - std::time::Duration::from_secs(12);
        assert!(matches!(
            ModelLock::open_created(path.clone(), expired),
            Err(BUSY)
        ));
        assert!(path.is_dir());
    }

    #[test]
    fn live_lock_cannot_release_another_writers_directory() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join(".models.json.workbuddy.lock");
        let lock = ModelLock::acquire(path.clone()).unwrap();
        lock.refresh().unwrap();
        assert!(fs::remove_dir(&path).is_err());
        drop(lock);
        assert!(!path.exists());
    }

    #[test]
    fn imports_and_rotates_selected_keys_without_overwriting_other_models() {
        let home = tempfile::tempdir().unwrap();
        let ids = selected(&["claude-sonnet", "vendor/grok-3"]);
        let report = import_at(home.path(), &ids, "fake-original").unwrap();
        assert_eq!(
            serde_json::to_value(report).unwrap(),
            json!({"addedCount":2,"updatedCount":0,"unchangedCount":0})
        );
        let file = home.path().join(".workbuddy/models.json");
        let original = fs::read(&file).unwrap();
        let read = || serde_json::from_slice::<Value>(&fs::read(&file).unwrap()).unwrap();
        let models = read();
        assert_eq!(models[1]["id"], "vendor/grok-3");
        assert_eq!(models[1]["apiKey"], "fake-original");
        assert_eq!(
            models[1]["url"],
            format!("{}/v1", crate::app::brand::SERVICE_BASE_URL)
        );
        assert_eq!(models[1]["supportsToolCall"], true);
        assert_eq!(
            import_at(home.path(), &ids, "fake-original")
                .unwrap()
                .unchanged_count,
            2
        );
        assert_eq!(fs::read(&file).unwrap(), original);
        let report = import_at(home.path(), &ids[..1], "fake-new").unwrap();
        assert_eq!(report.updated_count, 1);
        assert_eq!(read()[0]["apiKey"], "fake-new");
        assert_eq!(read()[1], models[1]);
        assert_eq!(read().as_array().unwrap().len(), 2);
    }

    #[test]
    fn respects_workbuddy_directory_lock_and_explicit_visibility_list() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join(".workbuddy");
        let file = dir.join("models.json");
        let lock = dir.join(".models.json.workbuddy.lock");
        fs::create_dir_all(&lock).unwrap();
        let data = json!({"models":[{"id":"other","url":"https://other.invalid/v1","apiKey":"keep"}],"availableModels":["other"],"otherSettings":{"id":42}});
        fs::write(&file, data.to_string()).unwrap();
        let user_backup = dir.join("models.json.bak");
        fs::write(&user_backup, "user copy").unwrap();
        let import = || import_at(home.path(), &selected(&["grok-3"]), "fake");
        assert_eq!(import().unwrap_err(), "workbuddy_busy");
        assert!(lock.is_dir());
        fs::remove_dir(&lock).unwrap();
        import().unwrap();
        assert!(!lock.exists());
        let value: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(value["models"][0], data["models"][0]);
        assert_eq!(value["otherSettings"], data["otherSettings"]);
        assert_eq!(value["availableModels"], json!(["other", "grok-3"]));
        assert_eq!(
            fs::read_to_string(dir.join("models.json.app-manager.bak")).unwrap(),
            data.to_string()
        );
        assert_eq!(fs::read_to_string(&user_backup).unwrap(), "user copy");
    }

    #[test]
    fn updates_prefixed_entry_without_duplicating_or_retaining_a_responses_route() {
        let mut data = json!([{
            "id":"custom-local:grok-3", "vendor":"Custom", "name":"display name",
            "url":format!("{}/v1", crate::app::brand::SERVICE_BASE_URL),
            "api":"openai-responses", "apiKey":"fake-old", "supportsImages":true
        }]);
        let report = merge(&mut data, &selected(&["grok-3"]), "fake-new").unwrap();
        assert_eq!(report.updated_count, 1);
        assert_eq!(data.as_array().unwrap().len(), 1);
        assert_eq!(data[0]["id"], "grok-3");
        assert_eq!(data[0]["apiKey"], "fake-new");
        assert_eq!(data[0]["name"], "display name");
        assert_eq!(data[0]["supportsImages"], true);
        assert!(data[0].get("api").is_none());
        data[0]["supportsImages"] = Value::Null;
        assert_eq!(
            merge(&mut data, &selected(&["grok-3"]), "fake-new").unwrap_err(),
            INVALID
        );
    }

    #[test]
    fn blocked_replace_preserves_the_previous_recovery_snapshot() {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join(".workbuddy");
        fs::create_dir(&dir).unwrap();
        let path = dir.join("models.json");
        let backup = dir.join("models.json.app-manager.bak");
        fs::write(&path, "[]").unwrap();
        fs::write(&backup, "previous recovery copy").unwrap();
        let _guard = fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&path)
            .unwrap();
        assert_eq!(
            import_at(home.path(), &selected(&["grok-3"]), "fake"),
            Err(IO)
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "[]");
        assert_eq!(
            fs::read_to_string(&backup).unwrap(),
            "previous recovery copy"
        );
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
    }

    #[test]
    fn publication_never_overwrites_a_new_file_and_preserves_the_actual_displaced_bytes() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("models.json");
        let backup = home.path().join("backup");
        let staged = home.path().join("backup.tmp");
        let temp = home.path().join("new");
        fs::write(&path, b"external revision").unwrap();
        write_private_new(&temp, b"replacement").unwrap();
        write_private_new(&staged, b"earlier revision").unwrap();
        assert_eq!(move_to_empty(&temp, &path), Err(BUSY));
        assert_eq!(fs::read(&path).unwrap(), b"external revision");
        assert_eq!(
            replace_existing(&temp, &path, &staged, &backup, b"earlier revision"),
            Err(BUSY)
        );
        assert_eq!(fs::read(&path).unwrap(), b"external revision");
        assert!(!backup.exists());
    }

    #[test]
    fn refuses_oversized_input_and_output_before_publication() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join(".workbuddy");
        fs::create_dir(&dir).unwrap();
        let file = dir.join("models.json");
        let mut data = br#"[{"extra":""#.to_vec();
        data.resize(MAX_CONFIG_BYTES - 3, b'a');
        data.extend_from_slice(br#""}]"#);
        for _ in 0..2 {
            fs::write(&file, &data).unwrap();
            assert_eq!(
                import_at(home.path(), &selected(&["grok-3"]), "fake"),
                Err(INVALID)
            );
            assert_eq!(fs::read(&file).unwrap(), data);
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
            data.push(b' ');
        }
    }

    #[test]
    fn failed_second_move_rolls_back_the_backup_together_with_the_config() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("models.json");
        let backup = home.path().join("backup");
        let staged = home.path().join("backup.tmp");
        fs::write(&path, b"current").unwrap();
        fs::write(&backup, b"older").unwrap();
        write_private_new(&staged, b"current").unwrap();
        assert_eq!(
            replace_existing(
                &home.path().join("missing"),
                &path,
                &staged,
                &backup,
                b"current"
            ),
            Err(IO)
        );
        assert_eq!(fs::read(path).unwrap(), b"current");
        assert_eq!(fs::read(backup).unwrap(), b"older");
    }

    #[test]
    fn blocked_backup_leaves_both_files_intact_until_retry() {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join(".workbuddy");
        fs::create_dir(&dir).unwrap();
        let path = dir.join("models.json");
        let backup = dir.join("models.json.app-manager.bak");
        fs::write(&path, "[]").unwrap();
        fs::write(&backup, "older backup").unwrap();
        let guard = fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&backup)
            .unwrap();
        let import = || import_at(home.path(), &selected(&["grok-3"]), "fake");
        for _ in 0..3 {
            assert_eq!(import(), Err(BACKUP_BUSY));
            assert_eq!(fs::read_to_string(&backup).unwrap(), "older backup");
            assert_eq!(fs::read_to_string(&path).unwrap(), "[]");
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
        }
        drop(guard);
        import().unwrap();
        assert_eq!(fs::read_to_string(&backup).unwrap(), "[]");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
    }

    #[test]
    fn invalid_or_conflicting_config_fails_before_writing_any_selection() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join(".workbuddy/models.json");
        fs::create_dir(file.parent().unwrap()).unwrap();
        for (raw, code) in [
            (" ", "workbuddy_config_invalid"),
            ("{broken", "workbuddy_config_invalid"),
            (r#"{"unrelated":true}"#, "workbuddy_config_invalid"),
            (r#"{"models":false}"#, "workbuddy_config_invalid"),
            (
                r#"[{"id":"custom-local:taken","url":"https://other.invalid/v1"}]"#,
                "workbuddy_model_conflict",
            ),
            (
                r#"[{"id":"taken","url":"https://other.invalid/v1","apiKey":"fake-other"}]"#,
                "workbuddy_model_conflict",
            ),
        ] {
            fs::write(&file, raw).unwrap();
            let error = import_at(home.path(), &selected(&["new", "taken"]), "fake").unwrap_err();
            assert_eq!(error, code);
            assert_eq!(fs::read_to_string(&file).unwrap(), raw);
        }
    }
}
