use std::collections::HashSet;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::app::traecode_cdp::{CdpTransport, TraeCodeError};

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TraeCodeModelRecord {
    pub id: String,
    pub model_id: String,
    pub display_name: Option<String>,
    pub personal_custom: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TraeCodeCustomModel {
    pub model_id: String,
    pub display_name: String,
}

pub struct TraeCodeImportRequest {
    pub models: Vec<String>,
    pub restarted: bool,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TraeCodeImportOutcome {
    Committed,
    Partial,
    FailedBeforeMutation,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TraeCodeImportFailure {
    pub model_id: String,
    pub error_code: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TraeCodeImportReport {
    pub outcome: TraeCodeImportOutcome,
    pub removed_count: usize,
    pub added_models: Vec<String>,
    pub failed_models: Vec<TraeCodeImportFailure>,
    pub missing_models: Vec<String>,
    pub unverified_models: Vec<String>,
    pub skipped_models: Vec<String>,
    pub restarted: bool,
    pub error_code: Option<String>,
}

pub(crate) trait TraeCodeModelTransport {
    async fn model_list_from_cache(&self) -> Result<Vec<TraeCodeModelRecord>, TraeCodeError>;
    async fn delete_custom_model(&self, model: &TraeCodeModelRecord) -> Result<(), TraeCodeError>;
    async fn add_custom_model(&self, model: &TraeCodeCustomModel) -> Result<(), TraeCodeError>;
    async fn refresh_model_store(&self) -> Result<(), TraeCodeError>;
}

pub(crate) trait TraeCodeScriptCaller {
    async fn call_script(
        &self,
        operation: &str,
        arguments: Vec<Value>,
    ) -> Result<Value, TraeCodeError>;
}

impl TraeCodeScriptCaller for CdpTransport {
    async fn call_script(
        &self,
        operation: &str,
        arguments: Vec<Value>,
    ) -> Result<Value, TraeCodeError> {
        self.call(operation, arguments).await
    }
}

pub(crate) struct TraeCodeCdpModelTransport<T = CdpTransport> {
    cdp: T,
    api_key: String,
    base_url: String,
}

impl<T> TraeCodeCdpModelTransport<T> {
    pub(crate) fn new(cdp: T, api_key: String, base_url: String) -> Self {
        Self {
            cdp,
            api_key,
            base_url,
        }
    }
}

impl<T: TraeCodeScriptCaller> TraeCodeCdpModelTransport<T> {
    async fn wait_for_models(
        &self,
        timeout: Duration,
    ) -> Result<Vec<TraeCodeModelRecord>, TraeCodeError> {
        // A visible workbench can precede TRAE's service registration. Retry
        // only this credential-free read, never a delete, add or refresh.
        tokio::time::timeout(timeout, async {
            loop {
                let result = self.cdp.call_script("list", Vec::new()).await?;
                match result.get("status").and_then(Value::as_str) {
                    Some("initializing") => tokio::time::sleep(Duration::from_millis(500)).await,
                    Some("incompatible") => return Err(TraeCodeError::ModelApiIncompatible),
                    _ => return parse_model_records(result),
                }
            }
        })
        .await
        .map_err(|_| TraeCodeError::ServiceUnavailable)?
    }
}

impl<T: TraeCodeScriptCaller> TraeCodeModelTransport for TraeCodeCdpModelTransport<T> {
    async fn model_list_from_cache(&self) -> Result<Vec<TraeCodeModelRecord>, TraeCodeError> {
        self.wait_for_models(Duration::from_secs(30)).await
    }

    async fn delete_custom_model(&self, model: &TraeCodeModelRecord) -> Result<(), TraeCodeError> {
        let result = self
            .cdp
            .call_script("delete", vec![json!({ "id": model.id })])
            .await?;
        if service_operation_succeeded(&result) {
            Ok(())
        } else {
            Err(TraeCodeError::DeleteFailed)
        }
    }

    async fn add_custom_model(&self, model: &TraeCodeCustomModel) -> Result<(), TraeCodeError> {
        let result = self
            .cdp
            .call_script(
                "add",
                vec![custom_model_payload(model, &self.api_key, &self.base_url)],
            )
            .await?;
        if service_operation_succeeded(&result) {
            Ok(())
        } else {
            Err(TraeCodeError::AddFailed)
        }
    }

    async fn refresh_model_store(&self) -> Result<(), TraeCodeError> {
        let result = self.cdp.call_script("refresh", Vec::new()).await?;
        if service_operation_succeeded(&result) {
            Ok(())
        } else {
            Err(TraeCodeError::RefreshFailed)
        }
    }
}

const DISPLAY_NAME_MAX_UTF16: usize = 32;
const TRAECODE_CUSTOM_MODEL_PREFIX: &str = "custom_openai_compatible//";
const TRAECODE_SOLO_LITE_ACCESS_TYPE: u8 = 1;

fn normalized_custom_model_id(model_id: &str) -> &str {
    model_id
        .strip_prefix(TRAECODE_CUSTOM_MODEL_PREFIX)
        .unwrap_or(model_id)
}

fn truncate_utf16(value: &str, max_units: usize) -> String {
    let mut units = 0;
    value
        .chars()
        .take_while(|character| {
            let next = units + character.len_utf16();
            if next > max_units {
                false
            } else {
                units = next;
                true
            }
        })
        .collect()
}

fn build_custom_models(models: &[String]) -> Vec<TraeCodeCustomModel> {
    let mut used = HashSet::with_capacity(models.len());
    models
        .iter()
        .map(|requested_model_id| {
            let mut display_name = truncate_utf16(requested_model_id, DISPLAY_NAME_MAX_UTF16);
            let mut duplicate = 2;
            while !used.insert(display_name.clone()) {
                let suffix = format!("~{duplicate}");
                let prefix_units = DISPLAY_NAME_MAX_UTF16 - suffix.encode_utf16().count();
                display_name = format!(
                    "{}{}",
                    truncate_utf16(requested_model_id, prefix_units),
                    suffix
                );
                duplicate += 1;
            }
            TraeCodeCustomModel {
                model_id: requested_model_id.clone(),
                display_name,
            }
        })
        .collect()
}

fn custom_model_payload(model: &TraeCodeCustomModel, api_key: &str, base_url: &str) -> Value {
    json!({
        // TraeCode's native model service expects the exact model_name entered
        // by the user. Namespaced and bare IDs are distinct upstream models.
        "model": model.model_id,
        "displayName": model.display_name,
        "apiKey": api_key,
        "baseUrl": traecode_base_url(base_url),
        "accessType": TRAECODE_SOLO_LITE_ACCESS_TYPE,
        "configDetail": { "multimodal": false },
        "noEncrypt": false,
    })
}

fn parse_model_records(value: Value) -> Result<Vec<TraeCodeModelRecord>, TraeCodeError> {
    let records = if value.is_array() {
        serde_json::from_value::<Vec<TraeCodeModelRecord>>(value)
            .map_err(|_| TraeCodeError::ModelCacheInvalid)?
    } else {
        let groups = value.as_object().ok_or(TraeCodeError::ModelCacheInvalid)?;
        let mut records = Vec::new();
        let mut seen = HashSet::new();
        for group in groups.values() {
            let models = group.as_array().ok_or(TraeCodeError::ModelCacheInvalid)?;
            for model in models {
                if model.is_null() {
                    continue;
                }
                let model = model.as_object().ok_or(TraeCodeError::ModelCacheInvalid)?;
                // TRAE's model source takes precedence over the legacy preset
                // flag. Only personal (3) entries are eligible for replacement.
                let preset = model.get("is_preset").and_then(Value::as_bool);
                let personal_custom = match model.get("config_source") {
                    None | Some(Value::Null) => preset == Some(false),
                    Some(source) => source.as_i64() == Some(3) && preset != Some(true),
                };
                let model_id = model
                    .get("name")
                    .and_then(Value::as_str)
                    .ok_or(TraeCodeError::ModelCacheInvalid)?
                    .to_owned();
                let id = model
                    .get("custom_model_id")
                    .and_then(|id| match id {
                        Value::String(value) => Some(value.clone()),
                        Value::Number(value) => Some(value.to_string()),
                        _ => None,
                    })
                    .filter(|id| !id.trim().is_empty())
                    .or_else(|| (!personal_custom).then(|| model_id.clone()))
                    .ok_or(TraeCodeError::ModelCacheInvalid)?;
                let display_name = match model.get("display_name") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(name)) => Some(name.clone()),
                    _ => return Err(TraeCodeError::ModelCacheInvalid),
                };
                if !seen.insert(id.clone()) {
                    continue;
                }
                records.push(TraeCodeModelRecord {
                    id,
                    model_id,
                    display_name,
                    personal_custom,
                });
            }
        }
        records
    };
    if records.iter().any(|record| {
        record.id.trim().is_empty()
            || record.model_id.trim().is_empty()
            || record.id.len() > 512
            || record.model_id.len() > 1024
            || record
                .display_name
                .as_deref()
                .is_some_and(|name| name.len() > 1024 || name.chars().any(char::is_control))
            || record.id.chars().any(char::is_control)
            || record.model_id.chars().any(char::is_control)
    }) {
        return Err(TraeCodeError::ModelCacheInvalid);
    }
    Ok(records)
}

fn service_operation_succeeded(value: &Value) -> bool {
    value.get("code").and_then(Value::as_i64) == Some(0)
        || value.get("success").and_then(Value::as_bool) == Some(true)
        || value.get("status").and_then(Value::as_str) == Some("success")
        || value.get("status").and_then(Value::as_str) == Some("ok")
        || value.as_bool() == Some(true)
}

// TraeCode's UI resolves the full endpoint before calling addCustomModel.
// The native service does not append the OpenAI route for us.
pub(crate) fn traecode_base_url(base_url: &str) -> String {
    let base = base_url.trim_end_matches('/');
    let base = base.strip_suffix("/chat/completions").unwrap_or(base);
    let base = base.strip_suffix("/v1").unwrap_or(base);
    format!("{base}/v1/chat/completions")
}

fn personal_matches<'a>(
    records: &'a [TraeCodeModelRecord],
    model: &TraeCodeCustomModel,
) -> Vec<&'a TraeCodeModelRecord> {
    let name = normalized_custom_model_id(&model.model_id);
    records
        .iter()
        .filter(|record| {
            record.personal_custom && normalized_custom_model_id(&record.model_id) == name
        })
        .collect()
}

async fn read_after_change(
    transport: &impl TraeCodeModelTransport,
) -> Result<Vec<TraeCodeModelRecord>, TraeCodeError> {
    transport.refresh_model_store().await?;
    transport.model_list_from_cache().await
}

struct BatchStep<'a> {
    models: &'a [TraeCodeCustomModel],
    index: usize,
    initial: &'a [TraeCodeModelRecord],
    before: &'a [TraeCodeModelRecord],
}

// Keep both sides of the active row stable. Earlier selections must still
// match their verified additions. Later selections must still be the original
// replacement targets (or still absent), never a newly discovered row.
fn recheck_others(
    step: &BatchStep<'_>,
    snapshot: Option<&[TraeCodeModelRecord]>,
    report: &mut TraeCodeImportReport,
) {
    for (index, model) in step.models.iter().enumerate() {
        if index == step.index {
            continue;
        }
        let pending = index > step.index;
        let expected = personal_matches(if pending { step.initial } else { step.before }, model);
        let rows = snapshot.map(|records| personal_matches(records, model));
        match (expected.as_slice(), rows.as_deref()) {
            ([], Some([]) | None) if pending => continue,
            ([prior], Some([row]))
                if prior.id == row.id
                    && if pending {
                        prior.display_name == row.display_name
                    } else {
                        row.display_name
                            .as_deref()
                            .is_none_or(|name| name == model.display_name)
                    } =>
            {
                continue
            }
            ([_], Some([])) => report.missing_models.push(model.model_id.clone()),
            _ => report.unverified_models.push(model.model_id.clone()),
        }
        report.added_models.retain(|id| id != &model.model_id);
        report.failed_models.push(TraeCodeImportFailure {
            model_id: model.model_id.clone(),
            error_code: TraeCodeError::VerifyFailed.code().into(),
        });
    }
}

async fn install_one(
    transport: &impl TraeCodeModelTransport,
    step: &BatchStep<'_>,
    report: &mut TraeCodeImportReport,
) -> Result<Vec<TraeCodeModelRecord>, TraeCodeError> {
    let model = &step.models[step.index];
    let before = step.before;
    let existing = personal_matches(before, model);
    if existing.len() > 1 {
        return Err(TraeCodeError::ModelConflict);
    }
    let old = existing.first().copied();

    // The cache contains no restorable credentials. Never delete first or replay
    // a failed mutation. TRAE versions rejecting duplicate IDs keep the old row.
    let add = transport.add_custom_model(model).await;
    let after = read_after_change(transport).await;
    recheck_others(step, after.as_deref().ok(), report);
    let after = after.map_err(|error| {
        report.unverified_models.push(model.model_id.clone());
        add.clone().err().unwrap_or(error)
    })?;
    let matching = personal_matches(&after, model);
    if let Err(error) = add {
        if old.is_some() && matching.is_empty() {
            report.missing_models.push(model.model_id.clone());
        } else if matching != existing || error != TraeCodeError::AddFailed {
            report.unverified_models.push(model.model_id.clone());
        }
        return Err(error);
    }

    // Require one new personal record with the requested name, never an old
    // cache hit, a managed record or an unrelated model using a recycled ID.
    let fresh = matching
        .iter()
        .copied()
        .filter(|record| !before.iter().any(|prior| prior.id == record.id))
        .collect::<Vec<_>>();
    let old_present = old.filter(|previous| matching.contains(previous));
    // The label may be omitted. Reconstructing it from the ID loses truncation
    // and collision suffixes. Always reject an explicit label mismatch.
    let label_matches = |row: &TraeCodeModelRecord| {
        row.display_name
            .as_deref()
            .is_none_or(|name| name == model.display_name)
    };
    if fresh.len() != 1
        || !label_matches(fresh[0])
        || matching.len() != 1 + usize::from(old_present.is_some())
    {
        if old.is_some() && matching.is_empty() {
            report.missing_models.push(model.model_id.clone());
        } else {
            report.unverified_models.push(model.model_id.clone());
        }
        return Err(TraeCodeError::VerifyFailed);
    }
    let Some(old) = old_present else {
        return Ok(after);
    };
    if !report.failed_models.is_empty() {
        // Another row drifted. Keep both old and new and stop all mutations.
        report.unverified_models.push(model.model_id.clone());
        return Err(TraeCodeError::VerifyFailed);
    }

    // Only now is it safe to retire the previous row. Even on a timeout the
    // service might have applied the deletion, so inspect the resulting state.
    let delete = transport.delete_custom_model(old).await;
    let final_rows = read_after_change(transport).await;
    recheck_others(step, final_rows.as_deref().ok(), report);
    let final_rows = final_rows.map_err(|error| {
        report.unverified_models.push(model.model_id.clone());
        delete.clone().err().unwrap_or(error)
    })?;
    let remaining = personal_matches(&final_rows, model);
    let old_removed = !final_rows.iter().any(|record| record.id == old.id);
    if old_removed {
        report.removed_count += 1;
    }
    if !old_removed
        || remaining.len() != 1
        || remaining[0].id != fresh[0].id
        || !label_matches(remaining[0])
    {
        if remaining.is_empty() {
            report.missing_models.push(model.model_id.clone());
        } else {
            report.unverified_models.push(model.model_id.clone());
        }
        return Err(delete.err().unwrap_or(TraeCodeError::VerifyFailed));
    }
    // A lost acknowledgement is resolved only by the verified final state.
    Ok(final_rows)
}

pub(crate) async fn import_traecode_models<T: TraeCodeModelTransport>(
    transport: &T,
    request: TraeCodeImportRequest,
) -> Result<TraeCodeImportReport, TraeCodeError> {
    let models = build_custom_models(&request.models);
    let mut selected = HashSet::new();
    if models
        .iter()
        .any(|m| !selected.insert(normalized_custom_model_id(&m.model_id)))
    {
        return Err(TraeCodeError::ModelConflict);
    }
    let initial = transport.model_list_from_cache().await?;
    if models
        .iter()
        .any(|model| personal_matches(&initial, model).len() > 1)
    {
        return Err(TraeCodeError::ModelConflict);
    }
    let mut report = TraeCodeImportReport {
        outcome: TraeCodeImportOutcome::Committed,
        removed_count: 0,
        added_models: Vec::new(),
        failed_models: Vec::new(),
        missing_models: Vec::new(),
        unverified_models: Vec::new(),
        skipped_models: Vec::new(),
        restarted: request.restarted,
        error_code: None,
    };
    let mut current = initial.clone();
    for (index, model) in models.iter().enumerate() {
        let step = BatchStep {
            models: &models,
            index,
            initial: &initial,
            before: &current,
        };
        match install_one(transport, &step, &mut report).await {
            Ok(records) => {
                current = records;
                report.added_models.push(model.model_id.clone());
                if report.failed_models.is_empty() {
                    continue;
                }
                report.error_code = Some(TraeCodeError::VerifyFailed.code().into());
            }
            Err(error) => {
                report.failed_models.push(TraeCodeImportFailure {
                    model_id: model.model_id.clone(),
                    error_code: error.code().into(),
                });
                report.error_code = Some(error.code().into());
            }
        }
        report.outcome = if report.added_models.is_empty()
            && report.missing_models.is_empty()
            && report.unverified_models.is_empty()
            && report.removed_count == 0
        {
            TraeCodeImportOutcome::FailedBeforeMutation
        } else {
            TraeCodeImportOutcome::Partial
        };
        report
            .skipped_models
            .extend(request.models[index + 1..].iter().cloned());
        break;
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    struct RecordingState {
        models: Vec<TraeCodeModelRecord>,
        operations: Vec<String>,
        delete_failure: Option<String>,
        lose_delete_reply: bool,
        add_failure: Option<String>,
        refresh_failure: bool,
    }

    struct RecordingTraeCode {
        state: Mutex<RecordingState>,
    }

    impl RecordingTraeCode {
        fn with_custom_models(models: impl IntoIterator<Item = &'static str>) -> Self {
            Self {
                state: Mutex::new(RecordingState {
                    models: models
                        .into_iter()
                        .enumerate()
                        .map(|(index, model)| TraeCodeModelRecord {
                            id: format!("custom-{index}"),
                            model_id: model.to_owned(),
                            display_name: Some(model.to_owned()),
                            personal_custom: true,
                        })
                        .collect(),
                    operations: Vec::new(),
                    delete_failure: None,
                    lose_delete_reply: false,
                    add_failure: None,
                    refresh_failure: false,
                }),
            }
        }

        fn with_builtin_model(self, model: &str) -> Self {
            self.state.lock().unwrap().models.push(TraeCodeModelRecord {
                id: format!("builtin-{model}"),
                model_id: model.to_owned(),
                display_name: Some(model.to_owned()),
                personal_custom: false,
            });
            self
        }

        fn failing_delete(self, model: &str) -> Self {
            self.state.lock().unwrap().delete_failure = Some(model.to_owned());
            self
        }

        fn failing_add(self, model: &str) -> Self {
            self.state.lock().unwrap().add_failure = Some(model.to_owned());
            self
        }

        fn failing_refresh(self) -> Self {
            self.state.lock().unwrap().refresh_failure = true;
            self
        }

        fn persisted_custom_models(&self) -> Vec<String> {
            self.state
                .lock()
                .unwrap()
                .models
                .iter()
                .filter(|model| model.personal_custom)
                .map(|model| model.model_id.clone())
                .collect()
        }

        fn operations(&self) -> Vec<String> {
            self.state.lock().unwrap().operations.clone()
        }

        fn persisted_models(&self) -> Vec<String> {
            self.state
                .lock()
                .unwrap()
                .models
                .iter()
                .map(|model| model.model_id.clone())
                .collect()
        }
    }

    impl TraeCodeModelTransport for RecordingTraeCode {
        async fn model_list_from_cache(&self) -> Result<Vec<TraeCodeModelRecord>, TraeCodeError> {
            let mut state = self.state.lock().unwrap();
            state.operations.push("list".into());
            Ok(state.models.clone())
        }

        async fn delete_custom_model(
            &self,
            model: &TraeCodeModelRecord,
        ) -> Result<(), TraeCodeError> {
            let mut state = self.state.lock().unwrap();
            state.operations.push(format!("delete:{}", model.model_id));
            if state.delete_failure.as_deref() == Some(model.model_id.as_str()) {
                return Err(TraeCodeError::DeleteFailed);
            }
            state.models.retain(|candidate| candidate.id != model.id);
            if state.lose_delete_reply {
                return Err(TraeCodeError::CdpTimeout);
            }
            Ok(())
        }

        async fn add_custom_model(&self, model: &TraeCodeCustomModel) -> Result<(), TraeCodeError> {
            let mut state = self.state.lock().unwrap();
            state.operations.push(format!("add:{}", model.model_id));
            if state.add_failure.as_deref() == Some(model.model_id.as_str()) {
                return Err(TraeCodeError::AddFailed);
            }
            state.models.push(TraeCodeModelRecord {
                id: format!("added-{}", model.model_id),
                model_id: model.model_id.clone(),
                display_name: Some(model.display_name.clone()),
                personal_custom: true,
            });
            Ok(())
        }

        async fn refresh_model_store(&self) -> Result<(), TraeCodeError> {
            let mut state = self.state.lock().unwrap();
            state.operations.push("refresh".into());
            if state.refresh_failure {
                Err(TraeCodeError::RefreshFailed)
            } else {
                Ok(())
            }
        }
    }

    fn request(models: impl IntoIterator<Item = &'static str>) -> TraeCodeImportRequest {
        TraeCodeImportRequest {
            models: models.into_iter().map(str::to_owned).collect(),
            restarted: false,
        }
    }

    #[tokio::test]
    async fn custom_model_import_does_not_require_a_connectivity_probe() {
        let transport = RecordingTraeCode::with_custom_models(["old-a", "old-b"]);

        let report = import_traecode_models(&transport, request(["new-a", "new-b"]))
            .await
            .unwrap();

        assert_eq!(report.outcome, TraeCodeImportOutcome::Committed);
        assert_eq!(report.removed_count, 0);
        assert_eq!(report.added_models, vec!["new-a", "new-b"]);
        assert!(report.failed_models.is_empty());
        assert_eq!(report.error_code, None);
        assert_eq!(
            transport.persisted_custom_models(),
            vec!["old-a", "old-b", "new-a", "new-b"]
        );
        assert_eq!(
            transport.operations(),
            vec![
                "list",
                "add:new-a",
                "refresh",
                "list",
                "add:new-b",
                "refresh",
                "list"
            ]
        );
    }

    #[tokio::test]
    async fn successful_import_preserves_unselected_personal_models_and_builtins() {
        let transport = RecordingTraeCode::with_custom_models(["old-a", "old-b"])
            .with_builtin_model("builtin-model");

        let report = import_traecode_models(&transport, request(["new-a", "new-b"]))
            .await
            .unwrap();

        assert_eq!(report.outcome, TraeCodeImportOutcome::Committed);
        assert_eq!(report.removed_count, 0);
        assert_eq!(report.added_models, vec!["new-a", "new-b"]);
        assert!(report.failed_models.is_empty());
        assert_eq!(report.error_code, None);
        assert_eq!(
            transport.persisted_models(),
            vec!["old-a", "old-b", "builtin-model", "new-a", "new-b"]
        );
        assert_eq!(
            transport.operations(),
            vec![
                "list",
                "add:new-a",
                "refresh",
                "list",
                "add:new-b",
                "refresh",
                "list"
            ]
        );
    }

    #[tokio::test]
    async fn import_replaces_only_selected_custom_model_ids_and_preserves_other_custom_models() {
        let transport = RecordingTraeCode::with_custom_models([
            "gemini-2.5-pro",
            "custom_openai_compatible//grok-3",
            "custom_openai_compatible//x-ai/grok-3",
        ]);

        let report = import_traecode_models(&transport, request(["grok-3"]))
            .await
            .unwrap();

        assert_eq!(report.outcome, TraeCodeImportOutcome::Committed);
        assert_eq!(report.removed_count, 1);
        assert_eq!(report.added_models, vec!["grok-3"]);
        assert!(report.failed_models.is_empty());
        assert_eq!(
            transport.persisted_custom_models(),
            vec![
                "gemini-2.5-pro",
                "custom_openai_compatible//x-ai/grok-3",
                "grok-3"
            ]
        );
        assert_eq!(
            transport.operations(),
            vec![
                "list",
                "add:grok-3",
                "refresh",
                "list",
                "delete:custom_openai_compatible//grok-3",
                "refresh",
                "list",
            ]
        );
    }

    #[tokio::test]
    async fn rejected_replacement_never_deletes_the_old_or_touches_later_models() {
        let transport =
            RecordingTraeCode::with_custom_models(["old-a", "old-b"]).failing_add("old-a");
        let report = import_traecode_models(&transport, request(["old-a", "old-b"]))
            .await
            .unwrap();
        assert_eq!(transport.persisted_custom_models(), ["old-a", "old-b"]);
        assert_eq!(
            transport.operations(),
            ["list", "add:old-a", "refresh", "list"]
        );
        assert!(report.added_models.is_empty());
        assert_eq!(report.outcome, TraeCodeImportOutcome::FailedBeforeMutation);
        assert_eq!(report.error_code.as_deref(), Some("traecode_add_failed"));
        assert_eq!(report.skipped_models, ["old-b"]);
        assert!(report.unverified_models.is_empty());
        assert!(report.missing_models.is_empty());
    }

    #[tokio::test]
    async fn deletion_failure_keeps_the_verified_first_model_and_stops_before_next() {
        let transport = RecordingTraeCode::with_custom_models(["old-a", "old-b"])
            .with_builtin_model("builtin-model")
            .failing_delete("old-b");

        let report = import_traecode_models(&transport, request(["old-a", "old-b", "old-c"]))
            .await
            .unwrap();

        assert_eq!(report.outcome, TraeCodeImportOutcome::Partial);
        assert_eq!(report.removed_count, 1);
        assert_eq!(report.added_models, ["old-a"]);
        assert_eq!(report.skipped_models, ["old-c"]);
        assert_eq!(report.unverified_models, ["old-b"]);
        assert!(report.missing_models.is_empty());
        assert_eq!(
            report.failed_models,
            vec![TraeCodeImportFailure {
                model_id: "old-b".into(),
                error_code: "traecode_delete_failed".into(),
            }]
        );
        assert_eq!(report.error_code.as_deref(), Some("traecode_delete_failed"));
        assert_eq!(
            transport.persisted_models(),
            vec!["old-b", "builtin-model", "old-a", "old-b"]
        );
        assert_eq!(
            transport.operations(),
            vec![
                "list",
                "add:old-a",
                "refresh",
                "list",
                "delete:old-a",
                "refresh",
                "list",
                "add:old-b",
                "refresh",
                "list",
                "delete:old-b",
                "refresh",
                "list"
            ]
        );
    }

    #[tokio::test]
    async fn addition_failure_skips_later_models_and_returns_partial_report() {
        let transport = RecordingTraeCode::with_custom_models(["old-a"]).failing_add("new-b");

        let report = import_traecode_models(&transport, request(["new-a", "new-b", "new-c"]))
            .await
            .unwrap();

        assert_eq!(report.outcome, TraeCodeImportOutcome::Partial);
        assert_eq!(report.removed_count, 0);
        assert_eq!(report.added_models, vec!["new-a"]);
        assert_eq!(report.skipped_models, ["new-c"]);
        assert_eq!(
            report.failed_models,
            vec![TraeCodeImportFailure {
                model_id: "new-b".into(),
                error_code: "traecode_add_failed".into(),
            }]
        );
        assert_eq!(report.error_code.as_deref(), Some("traecode_add_failed"));
        assert_eq!(transport.persisted_custom_models(), vec!["old-a", "new-a"]);
        assert_eq!(
            transport.operations(),
            vec![
                "list",
                "add:new-a",
                "refresh",
                "list",
                "add:new-b",
                "refresh",
                "list"
            ]
        );
    }

    #[test]
    fn display_names_are_deterministic_unique_and_bounded_by_utf16_units() {
        let models = vec![
            "12345678901234567890123456789012-alpha".to_owned(),
            "12345678901234567890123456789012-beta".to_owned(),
            format!("{}-tail", "😀".repeat(17)),
        ];

        let custom = build_custom_models(&models);
        let names = custom
            .iter()
            .map(|model| model.display_name.as_str())
            .collect::<Vec<_>>();

        assert_eq!(
            names,
            vec![
                "12345678901234567890123456789012",
                "123456789012345678901234567890~2",
                "😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀",
            ]
        );
        assert!(custom
            .iter()
            .all(|model| model.display_name.encode_utf16().count() <= 32));
        assert_eq!(custom[0].model_id, models[0]);
        assert_eq!(custom[1].model_id, models[1]);
        assert_eq!(custom[2].model_id, models[2]);
    }

    #[test]
    fn custom_model_payload_preserves_requested_grok_model_id() {
        let models = build_custom_models(&["grok-4.5".into(), "x-ai/grok-4.6".into()]);

        assert_eq!(models[0].model_id, "grok-4.5");
        assert_eq!(models[0].display_name, "grok-4.5");
        assert_eq!(models[1].model_id, "x-ai/grok-4.6");
        assert_eq!(models[1].display_name, "x-ai/grok-4.6");
        assert_eq!(
            custom_model_payload(&models[0], "key", "https://example.test"),
            serde_json::json!({
                "model": "grok-4.5",
                "displayName": "grok-4.5",
                "apiKey": "key",
                "baseUrl": "https://example.test/v1/chat/completions",
                "accessType": 1,
                "configDetail": { "multimodal": false },
                "noEncrypt": false,
            })
        );
    }

    #[tokio::test]
    async fn refresh_failure_reports_mutated_state_instead_of_losing_the_result() {
        let transport = RecordingTraeCode::with_custom_models(["old-a"]).failing_refresh();

        let report = import_traecode_models(&transport, request(["old-a"]))
            .await
            .unwrap();

        assert_eq!(report.outcome, TraeCodeImportOutcome::Partial);
        assert_eq!(report.removed_count, 0);
        assert!(report.added_models.is_empty());
        assert_eq!(report.unverified_models, ["old-a"]);
        assert_eq!(report.failed_models[0].model_id, "old-a");
        assert_eq!(
            report.error_code.as_deref(),
            Some("traecode_refresh_failed")
        );
        assert_eq!(transport.persisted_custom_models(), vec!["old-a", "old-a"]);
        assert_eq!(transport.operations(), vec!["list", "add:old-a", "refresh"]);
    }

    #[test]
    fn cdp_arguments_keep_exact_model_and_credentials_in_structured_values() {
        let model = TraeCodeCustomModel {
            model_id: "vendor/model-v2".into(),
            display_name: "model-v2".into(),
        };

        let payload =
            custom_model_payload(&model, "sk-secret-value", "https://tomato.beinai.cc/v1");

        assert_eq!(
            payload,
            serde_json::json!({
                "model": "vendor/model-v2",
                "displayName": "model-v2",
                "apiKey": "sk-secret-value",
                "baseUrl": "https://tomato.beinai.cc/v1/chat/completions",
                "accessType": 1,
                "configDetail": { "multimodal": false },
                "noEncrypt": false,
            })
        );
    }

    #[test]
    fn normalized_cache_records_parse_without_credential_fields() {
        let records = parse_model_records(serde_json::json!([
            {
                "id": "custom-42",
                "modelId": "custom_openai_compatible//old-a",
                "displayName": "Old A",
                "personalCustom": true
            },
            {
                "id": "builtin-a",
                "modelId": "builtin-a",
                "displayName": "Built in",
                "personalCustom": false
            }
        ]))
        .unwrap();

        assert_eq!(
            records,
            vec![
                TraeCodeModelRecord {
                    id: "custom-42".into(),
                    model_id: "custom_openai_compatible//old-a".into(),
                    display_name: Some("Old A".into()),
                    personal_custom: true,
                },
                TraeCodeModelRecord {
                    id: "builtin-a".into(),
                    model_id: "builtin-a".into(),
                    display_name: Some("Built in".into()),
                    personal_custom: false,
                },
            ]
        );
    }

    #[test]
    fn raw_agent_model_map_is_deduplicated_and_projects_no_credentials() {
        let records = parse_model_records(serde_json::json!({
            "builder": [
                {
                    "custom_model_id": "custom-42",
                    "name": "custom_openai_compatible//old-a",
                    "display_name": "Old A",
                    "is_preset": false,
                    "ak": "encrypted-secret",
                    "sk": "encrypted-secondary-secret"
                },
                {
                    "name": "builtin-a",
                    "display_name": "Built in",
                    "is_preset": true
                }
            ],
            "chat_v3": [
                {
                    "custom_model_id": "custom-42",
                    "name": "custom_openai_compatible//old-a",
                    "display_name": "Old A",
                    "is_preset": false,
                    "ak": "encrypted-secret"
                }
            ]
        }))
        .unwrap();

        assert_eq!(
            records,
            vec![
                TraeCodeModelRecord {
                    id: "custom-42".into(),
                    model_id: "custom_openai_compatible//old-a".into(),
                    display_name: Some("Old A".into()),
                    personal_custom: true,
                },
                TraeCodeModelRecord {
                    id: "builtin-a".into(),
                    model_id: "builtin-a".into(),
                    display_name: Some("Built in".into()),
                    personal_custom: false,
                },
            ]
        );
        assert!(!format!("{records:?}").contains("encrypted-secret"));
    }

    #[test]
    fn service_operations_require_an_explicit_zero_code() {
        assert!(service_operation_succeeded(
            &serde_json::json!({ "code": 0 })
        ));
        assert!(!service_operation_succeeded(
            &serde_json::json!({ "code": 1 })
        ));
        assert!(!service_operation_succeeded(&serde_json::json!({})));
        assert!(!service_operation_succeeded(&Value::Null));
        assert!(!service_operation_succeeded(
            &serde_json::json!({ "code": "0" })
        ));
    }

    #[test]
    fn service_operations_accept_common_success_shapes() {
        assert!(service_operation_succeeded(
            &serde_json::json!({ "success": true })
        ));
        assert!(service_operation_succeeded(
            &serde_json::json!({ "status": "success" })
        ));
        assert!(service_operation_succeeded(&serde_json::json!(true)));
        assert!(!service_operation_succeeded(
            &serde_json::json!({ "success": false })
        ));
    }

    struct RecordingScript {
        calls: Mutex<Vec<(String, Vec<Value>)>>,
        pending: Mutex<std::collections::VecDeque<Value>>,
    }

    impl RecordingScript {
        fn new() -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                pending: Mutex::default(),
            }
        }
    }

    impl TraeCodeScriptCaller for RecordingScript {
        async fn call_script(
            &self,
            operation: &str,
            arguments: Vec<Value>,
        ) -> Result<Value, TraeCodeError> {
            self.calls
                .lock()
                .unwrap()
                .push((operation.to_owned(), arguments));
            if operation == "list" {
                if let Some(reply) = self.pending.lock().unwrap().pop_front() {
                    return Ok(reply);
                }
            }
            match operation {
                "list" => {
                    let calls = self.calls.lock().unwrap();
                    let mut ids = Vec::new();
                    if !calls.iter().any(|(op, _)| op == "delete") {
                        ids.push("old-42");
                    }
                    if calls.iter().any(|(op, _)| op == "add") {
                        ids.push("new-42");
                    }
                    Ok(ids
                        .into_iter()
                        .map(|id| {
                            json!({
                                "id": id,
                                "modelId": "vendor/new-a",
                                "displayName": "vendor/new-a",
                                "personalCustom": true
                            })
                        })
                        .collect())
                }
                _ => Ok(serde_json::json!({ "code": 0 })),
            }
        }
    }

    #[tokio::test]
    async fn pending_target_drift_after_add_stops_before_any_operation_on_the_later_model() {
        let a = json!({"custom_model_id":1,"name":"alpha","config_source":3});
        let b = json!({"custom_model_id":2,"name":"beta","config_source":3});
        let other = json!({"custom_model_id":3,"name":"beta","config_source":3});
        for (initial, after, missing) in [
            (json!([b]), json!([a]), true),
            (json!([b]), json!([a, other]), false),
            (json!([b]), json!([a, b, other]), false),
            (json!([]), json!([a, b]), false),
        ] {
            let script = RecordingScript::new();
            script
                .pending
                .lock()
                .unwrap()
                .extend([json!({"builder":initial}), json!({"builder":after})]);
            let transport = TraeCodeCdpModelTransport::new(
                script,
                "secret".into(),
                "https://example.test".into(),
            );
            let report = import_traecode_models(&transport, request(["alpha", "beta", "gamma"]))
                .await
                .unwrap();
            assert_eq!(report.outcome, TraeCodeImportOutcome::Partial);
            assert_eq!(report.added_models, ["alpha"]);
            assert_eq!(report.failed_models[0].model_id, "beta");
            assert_eq!(report.skipped_models, ["beta", "gamma"]);
            if missing {
                assert_eq!(report.missing_models, ["beta"]);
            } else {
                assert_eq!(report.unverified_models, ["beta"]);
            }
            let calls = transport.cdp.calls.lock().unwrap();
            assert_eq!(
                calls.iter().map(|(op, _)| op.as_str()).collect::<Vec<_>>(),
                ["list", "add", "refresh", "list"]
            );
            assert_eq!(calls[1].1[0]["model"], "alpha");
        }
    }

    #[tokio::test]
    async fn pending_target_disappearing_while_removing_previous_row_is_reported() {
        let a = json!({"custom_model_id":1,"name":"alpha","config_source":3});
        let old = json!({"custom_model_id":2,"name":"alpha","config_source":3});
        let b = json!({"custom_model_id":3,"name":"beta","config_source":3});
        let script = RecordingScript::new();
        script.pending.lock().unwrap().extend([
            json!({"builder":[old,b]}),
            json!({"builder":[old,b,a]}),
            json!({"builder":[a]}),
        ]);
        let transport =
            TraeCodeCdpModelTransport::new(script, "secret".into(), "https://example.test".into());
        let report = import_traecode_models(&transport, request(["alpha", "beta"]))
            .await
            .unwrap();
        assert_eq!(report.outcome, TraeCodeImportOutcome::Partial);
        assert_eq!(report.added_models, ["alpha"]);
        assert_eq!(report.missing_models, ["beta"]);
        assert_eq!(report.skipped_models, ["beta"]);
        let calls = transport.cdp.calls.lock().unwrap();
        assert_eq!(
            calls.iter().map(|(op, _)| op.as_str()).collect::<Vec<_>>(),
            ["list", "add", "refresh", "list", "delete", "refresh", "list"]
        );
        assert_eq!(calls[4].1[0]["id"], "2");
    }

    #[tokio::test]
    async fn later_add_rechecks_all_previously_verified_rows_and_stops_on_drift() {
        let a = json!({"custom_model_id":1, "name":"alpha", "config_source":3});
        let b = json!({"custom_model_id":2, "name":"beta", "config_source":3});
        let other = json!({"custom_model_id":3, "name":"alpha", "config_source":3});
        for (rows, missing) in [
            (json!([b]), true),
            (json!([other, b]), false),
            (json!([a, other, b]), false),
        ] {
            let script = RecordingScript::new();
            script.pending.lock().unwrap().extend([
                json!({"builder":[]}),
                json!({"builder":[a]}),
                json!({"builder":rows}),
            ]);
            let transport = TraeCodeCdpModelTransport::new(
                script,
                "secret".into(),
                "https://example.test".into(),
            );
            let report = import_traecode_models(&transport, request(["alpha", "beta", "gamma"]))
                .await
                .unwrap();
            assert_eq!(report.outcome, TraeCodeImportOutcome::Partial);
            assert_eq!(report.added_models, ["beta"]);
            assert_eq!(report.failed_models[0].model_id, "alpha");
            assert_eq!(report.error_code.as_deref(), Some("traecode_verify_failed"));
            assert_eq!(report.skipped_models, ["gamma"]);
            if missing {
                assert_eq!(report.missing_models, ["alpha"]);
                assert!(report.unverified_models.is_empty());
            } else {
                assert!(report.missing_models.is_empty());
                assert_eq!(report.unverified_models, ["alpha"]);
            }
            assert_eq!(
                transport
                    .cdp
                    .calls
                    .lock()
                    .unwrap()
                    .iter()
                    .filter(|(op, _)| op == "add")
                    .count(),
                2
            );
        }
    }

    #[tokio::test]
    async fn rechecks_prior_rows_even_if_a_later_replacement_loses_its_own_record() {
        let a = json!({"custom_model_id":1, "name":"alpha", "config_source":3});
        let b = json!({"custom_model_id":2, "name":"beta", "config_source":3});
        let old_b = json!({"custom_model_id":3, "name":"beta", "config_source":3});
        let script = RecordingScript::new();
        script.pending.lock().unwrap().extend([
            json!({"builder":[old_b]}),
            json!({"builder":[old_b,a]}),
            json!({"builder":[old_b,a,b]}),
            json!({"builder":[]}),
        ]);
        let transport =
            TraeCodeCdpModelTransport::new(script, "secret".into(), "https://example.test".into());
        let report = import_traecode_models(&transport, request(["alpha", "beta", "gamma"]))
            .await
            .unwrap();
        assert_eq!(report.outcome, TraeCodeImportOutcome::Partial);
        assert!(report.added_models.is_empty());
        assert_eq!(report.missing_models, ["alpha", "beta"]);
        assert_eq!(report.failed_models.len(), 2);
        assert_eq!(report.skipped_models, ["gamma"]);
    }

    #[tokio::test]
    async fn a_lost_delete_reply_is_resolved_by_a_verified_replacement() {
        let transport = RecordingTraeCode::with_custom_models(["old-a"]);
        transport.state.lock().unwrap().lose_delete_reply = true;
        let report = import_traecode_models(&transport, request(["old-a", "new-b"]))
            .await
            .unwrap();
        assert_eq!(report.outcome, TraeCodeImportOutcome::Committed);
        assert_eq!(report.removed_count, 1);
        assert_eq!(report.added_models, ["old-a", "new-b"]);
        assert!(report.failed_models.is_empty());
        assert!(report.skipped_models.is_empty());
    }

    #[tokio::test]
    async fn prefixed_model_falls_back_only_for_missing_or_null_display_names() {
        for (display, success) in [
            (None, true),
            (Some(Value::Null), true),
            (Some(json!("other")), false),
            (Some(json!(42)), false),
            (Some(json!("custom_openai_compatible//grok-3")), false),
        ] {
            let script = RecordingScript::new();
            let old = json!({"custom_model_id":42,"name":"grok-3","config_source":3});
            let mut new = json!({"custom_model_id":43,"name":"custom_openai_compatible//grok-3","config_source":3});
            if let Some(name) = display {
                new["display_name"] = name;
            }
            script.pending.lock().unwrap().extend([
                json!({"builder":[old]}),
                json!({"builder":[old,new]}),
                json!({"builder":[new]}),
            ]);
            let transport = TraeCodeCdpModelTransport::new(
                script,
                "secret".into(),
                "https://example.test".into(),
            );
            let report = import_traecode_models(&transport, request(["grok-3"]))
                .await
                .unwrap();
            assert_eq!(report.outcome == TraeCodeImportOutcome::Committed, success);
            assert_eq!(
                transport
                    .cdp
                    .calls
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|(op, _)| op == "delete"),
                success
            );
        }
    }

    #[tokio::test]
    async fn missing_names_allow_long_ids_with_colliding_truncated_labels() {
        let first = "12345678901234567890123456789012-a";
        let second = "12345678901234567890123456789012-b";
        let script = RecordingScript::new();
        let a = json!({"custom_model_id":1,"name":format!("custom_openai_compatible//{first}"),"config_source":3});
        let b = json!({"custom_model_id":2,"name":format!("custom_openai_compatible//{second}"),"display_name":null,"config_source":3});
        let old = json!({"custom_model_id":3,"name":second,"config_source":3});
        let mut confirmed = b.clone();
        confirmed["display_name"] = json!("123456789012345678901234567890~2");
        script.pending.lock().unwrap().extend([
            json!({"builder":[old]}),
            json!({"builder":[old,a]}),
            json!({"builder":[old,a,b]}),
            json!({"builder":[a,confirmed]}),
        ]);
        let transport =
            TraeCodeCdpModelTransport::new(script, "secret".into(), "https://example.test".into());
        let report = import_traecode_models(&transport, request([first, second]))
            .await
            .unwrap();
        assert_eq!(report.outcome, TraeCodeImportOutcome::Committed);
        assert_eq!(report.added_models, [first, second]);
        assert_eq!(report.removed_count, 1);
    }

    #[tokio::test]
    async fn ambiguous_personal_models_or_duplicate_aliases_are_rejected_before_any_write() {
        let transport =
            RecordingTraeCode::with_custom_models(["old-a", "custom_openai_compatible//old-a"]);
        for input in [
            request(["new", "old-a"]),
            request(["old-a", "custom_openai_compatible//old-a"]),
        ] {
            let err = import_traecode_models(&transport, input).await.unwrap_err();
            assert_eq!(err, TraeCodeError::ModelConflict);
        }
        assert_eq!(transport.operations(), ["list"]);
    }

    #[tokio::test]
    async fn stale_success_never_authorizes_deletion_even_if_a_managed_model_matches() {
        let script = RecordingScript::new();
        let old = json!({"id":"42","modelId":"alpha","displayName":"alpha","personalCustom":true});
        let managed =
            json!({"id":"43","modelId":"alpha","displayName":"alpha","personalCustom":false});
        script
            .pending
            .lock()
            .unwrap()
            .extend([json!([old]), json!([old, managed])]);
        let transport =
            TraeCodeCdpModelTransport::new(script, "secret".into(), "https://example.test".into());
        let report = import_traecode_models(&transport, request(["alpha", "beta"]))
            .await
            .unwrap();
        assert_eq!(report.outcome, TraeCodeImportOutcome::Partial);
        assert_eq!(report.error_code.as_deref(), Some("traecode_verify_failed"));
        assert_eq!(report.unverified_models, ["alpha"]);
        assert_eq!(report.skipped_models, ["beta"]);
        assert_eq!(
            transport
                .cdp
                .calls
                .lock()
                .unwrap()
                .iter()
                .map(|(op, _)| op.as_str())
                .collect::<Vec<_>>(),
            ["list", "add", "refresh", "list"]
        );
    }

    #[tokio::test]
    async fn deletion_that_unexpectedly_removes_both_rows_reports_exact_missing_model() {
        let script = RecordingScript::new();
        let old = json!({"id":"42","modelId":"alpha","displayName":"alpha","personalCustom":true});
        let new = json!({"id":"43","modelId":"alpha","displayName":"alpha","personalCustom":true});
        script
            .pending
            .lock()
            .unwrap()
            .extend([json!([old]), json!([old, new]), json!([])]);
        let transport =
            TraeCodeCdpModelTransport::new(script, "secret".into(), "https://example.test".into());
        let report = import_traecode_models(&transport, request(["alpha", "beta"]))
            .await
            .unwrap();
        assert!(report.added_models.is_empty());
        assert_eq!(report.removed_count, 1);
        assert_eq!(report.outcome, TraeCodeImportOutcome::Partial);
        assert_eq!(report.missing_models, ["alpha"]);
        assert_eq!(report.skipped_models, ["beta"]);
        assert_eq!(report.failed_models[0].model_id, "alpha");
        let serialized = serde_json::to_value(&report).unwrap();
        assert_eq!(serialized["missingModels"], json!(["alpha"]));
        assert_eq!(serialized["unverifiedModels"], json!([]));
        assert!(!serialized.to_string().contains("secret"));
    }

    #[tokio::test]
    async fn cold_start_waits_for_services_before_a_single_replacement() {
        let script = RecordingScript::new();
        script.pending.lock().unwrap().extend([
            json!({"status": "initializing"}),
            json!({"status": "initializing"}),
        ]);
        let transport =
            TraeCodeCdpModelTransport::new(script, "secret".into(), "https://example.test".into());
        let report = import_traecode_models(&transport, request(["vendor/new-a"]))
            .await
            .unwrap();
        assert_eq!(report.outcome, TraeCodeImportOutcome::Committed);
        let calls = transport.cdp.calls.lock().unwrap();
        assert_eq!(
            calls.iter().map(|(op, _)| op.as_str()).collect::<Vec<_>>(),
            ["list", "list", "list", "add", "refresh", "list", "delete", "refresh", "list"]
        );
        assert!(calls.iter().take(3).all(|(_, args)| args.is_empty()));
    }

    #[tokio::test]
    async fn a_service_that_never_initializes_times_out_without_mutations() {
        let script = RecordingScript::new();
        script
            .pending
            .lock()
            .unwrap()
            .push_back(json!({"status": "initializing"}));
        let transport =
            TraeCodeCdpModelTransport::new(script, "secret".into(), "https://example.test".into());
        assert_eq!(
            transport.wait_for_models(Duration::from_millis(30)).await,
            Err(TraeCodeError::ServiceUnavailable)
        );
        assert_eq!(
            *transport.cdp.calls.lock().unwrap(),
            [("list".into(), vec![])]
        );
    }

    #[tokio::test]
    async fn incompatible_or_malformed_services_stop_before_any_mutation() {
        for (value, expected) in [
            (
                json!({"status": "incompatible"}),
                "traecode_model_api_incompatible",
            ),
            (json!({"builder": "bad"}), "traecode_model_cache_invalid"),
            (
                json!({"builder":[{"name": "vendor/new-a", "config_source":3}]}),
                "traecode_model_cache_invalid",
            ),
        ] {
            let script = RecordingScript::new();
            script.pending.lock().unwrap().push_back(value);
            let transport = TraeCodeCdpModelTransport::new(
                script,
                "secret".into(),
                "https://example.test".into(),
            );
            let err = import_traecode_models(&transport, request(["vendor/new-a"]))
                .await
                .unwrap_err();
            assert_eq!(err.code(), expected);
            assert_eq!(
                *transport.cdp.calls.lock().unwrap(),
                [("list".into(), vec![])]
            );
        }
    }

    #[test]
    fn explicit_source_protects_managed_models_and_identifies_personal_entries() {
        let records = parse_model_records(json!({"builder": [
            {"name":"system", "config_source":1, "is_preset":false},
            {"name":"team", "config_source":2, "is_preset":false, "custom_model_id":4},
            {"name":"personal", "config_source":3, "custom_model_id":5}
        ]}))
        .unwrap();
        assert_eq!(
            records
                .iter()
                .filter(|m| m.personal_custom)
                .map(|m| m.id.as_str())
                .collect::<Vec<_>>(),
            ["5"]
        );
    }

    #[tokio::test]
    async fn cdp_adapter_uses_fixed_operations_and_minimal_payloads() {
        let script = RecordingScript::new();
        let transport = TraeCodeCdpModelTransport::new(
            script,
            "sk-secret-value".into(),
            "https://tomato.beinai.cc/v1".into(),
        );

        let report = import_traecode_models(&transport, request(["vendor/new-a"]))
            .await
            .unwrap();

        assert_eq!(report.outcome, TraeCodeImportOutcome::Committed);
        let calls = transport.cdp.calls.lock().unwrap();
        assert_eq!(
            calls.as_slice(),
            [
                ("list".into(), vec![]),
                (
                    "add".into(),
                    vec![serde_json::json!({
                        "model": "vendor/new-a",
                        "displayName": "vendor/new-a",
                        "apiKey": "sk-secret-value",
                        "baseUrl": "https://tomato.beinai.cc/v1/chat/completions",
                        "accessType": 1,
                        "configDetail": { "multimodal": false },
                        "noEncrypt": false,
                    })],
                ),
                ("refresh".into(), vec![]),
                ("list".into(), vec![]),
                ("delete".into(), vec![serde_json::json!({ "id": "old-42" })]),
                ("refresh".into(), vec![]),
                ("list".into(), vec![]),
            ]
        );
    }

    #[test]
    fn request_url_matches_traecode_native_resolved_url() {
        assert_eq!(
            traecode_base_url("https://tomato.beinai.cc"),
            "https://tomato.beinai.cc/v1/chat/completions"
        );
        assert_eq!(
            traecode_base_url("https://token.cylonai.cn/"),
            "https://token.cylonai.cn/v1/chat/completions"
        );
        assert_eq!(
            traecode_base_url("https://token.cylonai.cn/v1/chat/completions"),
            "https://token.cylonai.cn/v1/chat/completions"
        );
    }
}
