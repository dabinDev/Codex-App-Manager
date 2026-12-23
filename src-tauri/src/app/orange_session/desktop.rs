use super::{unix_now, OrangeError, OrangeSessionService, RawApiKey, SessionState};
use crate::app::desktop_models::{DesktopModelCatalog, DesktopProvider, DesktopTarget};

struct DesktopBinding<'a> {
    id: u64,
    user_id: Option<u64>,
    group_id: Option<u64>,
    group_name: &'a str,
    platform: &'a str,
    provider: DesktopProvider,
    key: &'a str,
    fallback_group_id: Option<u64>,
}

impl DesktopBinding<'_> {
    fn matches(&self, current: &DesktopBinding<'_>) -> bool {
        // Both endpoints are authenticated. Older responses omit owner or group IDs.
        let same_group = match (self.group_id, current.group_id) {
            (Some(a), Some(b)) => a == b,
            _ => self.group_name == current.group_name,
        };
        same_group
            && self
                .user_id
                .zip(current.user_id)
                .is_none_or(|(a, b)| a == b)
            && self.id == current.id
            && self.key == current.key
            && self.platform == current.platform
            && self.provider == current.provider
            && self.fallback_group_id == current.fallback_group_id
    }
}

impl RawApiKey {
    pub(super) fn desktop_provider(&self) -> DesktopProvider {
        let Some(group) = &self.group else {
            return DesktopProvider::Other;
        };
        if group.claude_code_only == Some(true) && group.fallback_group_id.unwrap_or_default() == 0
        {
            return DesktopProvider::Media;
        }
        DesktopProvider::from_group(&group.platform, &group.name)
    }

    fn desktop_binding(&self, target: DesktopTarget) -> Option<DesktopBinding<'_>> {
        let group = self.group.as_ref()?;
        let group_id = self.group_id.or(group.id);
        let provider = self.desktop_provider();
        if self.id == 0
            || self.user_id == Some(0)
            || !self.actionable_at(unix_now())
            || group_id == Some(0)
            || self.group_id.zip(group.id).is_some_and(|(a, b)| a != b)
            || group.name.trim().is_empty()
            || group.platform.trim().is_empty()
            || self.key.is_empty()
            || self.key.trim() != self.key
            || self.key.contains('*')
            || !provider.supports(target)
        {
            return None;
        }
        Some(DesktopBinding {
            id: self.id,
            user_id: self.user_id,
            group_id,
            group_name: &group.name,
            platform: &group.platform,
            provider,
            key: &self.key,
            fallback_group_id: group.fallback_group_id,
        })
    }
}

impl OrangeSessionService {
    async fn checked_desktop_key_locked(
        &self,
        state: &mut SessionState,
        id: u64,
        target: DesktopTarget,
    ) -> Result<(String, DesktopProvider), OrangeError> {
        if state.access_token.is_none() {
            return Err(OrangeError::SignedOut);
        }
        if state.projected.stale {
            return Err(OrangeError::KeyUnavailable);
        }
        let cached = state
            .keys
            .iter()
            .find(|key| key.id == id)
            .cloned()
            .ok_or(OrangeError::KeyUnavailable)?;
        let expected = cached
            .desktop_binding(target)
            .ok_or(OrangeError::KeyUnavailable)?;
        let current = self
            .authenticated_request(state, |client, token| async move {
                client.key_by_id(&token, id).await
            })
            .await?;
        let actual = current
            .desktop_binding(target)
            .ok_or(OrangeError::KeyUnavailable)?;
        if !expected.matches(&actual) {
            return Err(OrangeError::KeyUnavailable);
        }
        Ok((current.key, expected.provider))
    }

    pub async fn checked_desktop_key(
        &self,
        id: u64,
        target: DesktopTarget,
    ) -> Result<String, OrangeError> {
        let mut state = self.state.lock().await;
        let (key, _) = self
            .checked_desktop_key_locked(&mut state, id, target)
            .await?;
        Ok(key)
    }

    pub async fn desktop_catalog(
        &self,
        id: u64,
        target: DesktopTarget,
    ) -> Result<(String, DesktopModelCatalog), OrangeError> {
        let mut state = self.state.lock().await;
        let (key, provider) = self
            .checked_desktop_key_locked(&mut state, id, target)
            .await?;
        let raw = state
            .client
            .as_ref()
            .ok_or(OrangeError::Network)?
            .desktop_model_ids(&key, target)
            .await?;
        Ok((key, provider.catalog(target, raw)))
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::mock_session;
    use super::*;
    use httpmock::prelude::*;
    use serde_json::{json, Value};

    fn fixture() -> Value {
        json!({
            "id":42, "user_id":7, "name":"test", "group_id":3, "key":"fixture-key",
            "expires_at": null,
            "status":"active", "quota":0, "quota_used":0, "created_at":"2026-01-01T00:00:00Z",
            "group":{"id":3, "name":"GPT", "platform":"openai", "status":"active", "allow_image_generation":true}
        })
    }

    #[tokio::test]
    async fn desktop_discovery_uses_the_verified_key_not_the_session_or_studio_inventory() {
        let server = MockServer::start_async().await;
        let service = mock_session(&server).await;
        let raw = fixture();
        let inventory = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v1/keys")
                    .header("authorization", "Bearer test-access");
                then.json_body_obj(&json!({"code":0,"data":{
                    "items":[raw],"page":1,"page_size":50,"pages":1,"total":1
                }}));
            })
            .await;
        let detail = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/api/v1/keys/42")
                    .header("authorization", "Bearer test-access");
                then.json_body_obj(&json!({"code":0,"data":raw}));
            })
            .await;
        let gateway = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/v1/models")
                    .header("authorization", "Bearer fixture-key");
                then.json_body_obj(&json!({"data":[{"id":"gpt-5.5"},{"id":"gpt-image-2"}]}));
            })
            .await;
        let studio = server
            .mock_async(|when, then| {
                when.method(GET).path("/api/v1/studio/keys/42/models");
                then.status(500);
            })
            .await;
        let projected = service.refresh_keys(None).await.unwrap();
        assert_eq!(
            projected.items[0].desktop_provider,
            Some(DesktopProvider::Openai)
        );
        assert!(projected.items[0].is_gpt_group.is_none());
        assert!(!serde_json::to_string(&projected)
            .unwrap()
            .contains("fixture-key"));
        let (key, catalog) = service
            .desktop_catalog(42, DesktopTarget::Codex)
            .await
            .unwrap();
        assert_eq!(key, "fixture-key");
        assert_eq!(catalog.models, ["gpt-5.5"]);
        inventory.assert_async().await;
        detail.assert_async().await;
        gateway.assert_async().await;
        studio.assert_calls_async(0).await;
        gateway.delete_async().await;
        let denied = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/v1/models")
                    .header("authorization", "Bearer fixture-key");
                then.status(401);
            })
            .await;
        assert!(matches!(
            service.desktop_catalog(42, DesktopTarget::Traecode).await,
            Err(OrangeError::KeyUnavailable)
        ));
        assert_eq!(
            service.state.lock().await.access_token.as_deref(),
            Some("test-access")
        );
        denied.assert_async().await;
    }

    #[tokio::test]
    async fn legacy_keys_recheck_the_authenticated_detail_even_when_owner_ids_are_missing() {
        let server = MockServer::start_async().await;
        let service = mock_session(&server).await;
        let with_owner = |owner: Option<u64>| {
            let mut raw = fixture();
            if let Some(id) = owner {
                raw["user_id"] = json!(id);
            } else {
                raw.as_object_mut().unwrap().remove("user_id");
            }
            raw
        };
        for (cached_owner, detail_owner, allowed) in [
            (None, None, true),
            (None, Some(7), true),
            (Some(7), None, true),
            (Some(7), Some(7), true),
            (Some(7), Some(8), false),
            (Some(0), None, false),
            (None, Some(0), false),
        ] {
            service.state.lock().await.keys =
                vec![serde_json::from_value(with_owner(cached_owner)).unwrap()];
            let detail = server
                .mock_async(|when, then| {
                    when.method(GET)
                        .path("/api/v1/keys/42")
                        .header("authorization", "Bearer test-access");
                    then.json_body_obj(&json!({"code":0,"data":with_owner(detail_owner)}));
                })
                .await;
            let result = service.checked_desktop_key(42, DesktopTarget::Codex).await;
            if allowed {
                assert_eq!(result.as_deref(), Ok("fixture-key"));
            } else {
                assert_eq!(result, Err(OrangeError::KeyUnavailable));
            }
            detail
                .assert_calls_async(if cached_owner == Some(0) { 0 } else { 1 })
                .await;
            detail.delete_async().await;
        }
    }

    #[tokio::test]
    async fn legacy_group_details_require_a_matching_name_when_an_id_is_missing() {
        let server = MockServer::start_async().await;
        let service = mock_session(&server).await;
        let legacy = |top: Option<u64>, nested: Option<u64>, name: &str| {
            let mut raw = fixture();
            raw.as_object_mut().unwrap().remove("user_id");
            raw.as_object_mut().unwrap().remove("group_id");
            raw["group"].as_object_mut().unwrap().remove("id");
            if let Some(id) = top {
                raw["group_id"] = json!(id);
            }
            if let Some(id) = nested {
                raw["group"]["id"] = json!(id);
            }
            raw["group"]["name"] = json!(name);
            raw
        };
        let old = legacy(None, None, "GPT");
        let top = legacy(Some(3), None, "GPT");
        let nested = legacy(None, Some(3), "GPT");
        for (cached, current, allowed) in [
            (&old, old.clone(), true),
            (&old, top.clone(), true),
            (&nested, old.clone(), true),
            (&top, nested.clone(), true),
            (&top, legacy(None, Some(4), "GPT"), false),
            (&old, legacy(None, None, "GPT "), false),
            (&old, legacy(Some(3), None, "Other"), false),
            (&top, legacy(None, None, "Other"), false),
            (&old, legacy(None, Some(0), "GPT"), false),
            (&old, legacy(Some(0), None, "GPT"), false),
            (&old, legacy(Some(3), Some(4), "GPT"), false),
        ] {
            service.state.lock().await.keys = vec![serde_json::from_value(cached.clone()).unwrap()];
            let detail = server
                .mock_async(|when, then| {
                    when.method(GET)
                        .path("/api/v1/keys/42")
                        .header("authorization", "Bearer test-access");
                    then.json_body_obj(&json!({"code":0,"data":current}));
                })
                .await;
            let result = service
                .checked_desktop_key(42, DesktopTarget::Traecode)
                .await;
            if allowed {
                assert_eq!(result.as_deref(), Ok("fixture-key"));
            } else {
                assert_eq!(result, Err(OrangeError::KeyUnavailable));
            }
            detail.assert_async().await;
            detail.delete_async().await;
        }
        for name in ["", "  ", "视频"] {
            let key: RawApiKey = serde_json::from_value(legacy(None, None, name)).unwrap();
            assert!(key.desktop_binding(DesktopTarget::Workbuddy).is_none());
        }
    }

    #[tokio::test]
    async fn desktop_catalog_rejects_stale_or_reassigned_keys_before_gateway_discovery() {
        let server = MockServer::start_async().await;
        let service = mock_session(&server).await;
        let gateway = server
            .mock_async(|when, then| {
                when.method(GET).path("/v1/models");
                then.status(200);
            })
            .await;
        {
            let mut state = service.state.lock().await;
            state.keys = vec![serde_json::from_value(fixture()).unwrap()];
            state.projected.stale = true;
        }
        assert_eq!(
            service
                .checked_desktop_key(42, DesktopTarget::Workbuddy)
                .await,
            Err(OrangeError::KeyUnavailable)
        );
        service.state.lock().await.projected.stale = false;
        for (field, value) in [
            ("/id", json!(44)),
            ("/user_id", json!(8)),
            ("/key", json!("different-key")),
            ("/status", json!("inactive")),
            ("/group_id", json!(4)),
            ("/group/id", json!(4)),
            ("/group/status", json!("inactive")),
            ("/group", Value::Null),
            ("/group/platform", json!("grok")),
            ("/group/name", json!("视频")),
            ("/expires_at", json!("2023-01-01T00:00:00Z")),
        ] {
            let mut changed = fixture();
            *changed.pointer_mut(field).unwrap() = value;
            let detail = server
                .mock_async(|when, then| {
                    when.method(GET).path("/api/v1/keys/42");
                    then.json_body_obj(&json!({"code":0,"data":changed}));
                })
                .await;
            assert!(
                matches!(
                    service.desktop_catalog(42, DesktopTarget::Traecode).await,
                    Err(OrangeError::KeyUnavailable)
                ),
                "{field}"
            );
            detail.assert_async().await;
            detail.delete_async().await;
        }
        gateway.assert_calls_async(0).await;
    }

    #[tokio::test]
    async fn unrecognized_active_group_preserves_workbuddy_without_exposing_desktop_models() {
        let server = MockServer::start_async().await;
        let service = mock_session(&server).await;
        let mut raw = fixture();
        raw["group"]["platform"] = json!("new-platform");
        raw["group"]["name"] = json!("GPT");
        let key: RawApiKey = serde_json::from_value(raw.clone()).unwrap();
        assert_eq!(key.desktop_provider(), DesktopProvider::Other);
        service.state.lock().await.keys = vec![key];
        let detail = server
            .mock_async(|when, then| {
                when.method(GET).path("/api/v1/keys/42");
                then.json_body_obj(&json!({"code":0,"data":raw}));
            })
            .await;
        for target in [DesktopTarget::Codex, DesktopTarget::Traecode] {
            assert_eq!(
                service.checked_desktop_key(42, target).await,
                Err(OrangeError::KeyUnavailable)
            );
        }
        detail.assert_calls_async(0).await;
        let key = service
            .checked_desktop_key(42, DesktopTarget::Workbuddy)
            .await
            .unwrap();
        assert_eq!(key, "fixture-key");
        detail.assert_async().await;
    }

    #[tokio::test]
    async fn media_and_messages_only_groups_never_reach_any_desktop_import() {
        let server = MockServer::start_async().await;
        let service = mock_session(&server).await;
        let forbidden = server
            .mock_async(|when, then| {
                when.method(GET);
                then.status(500);
            })
            .await;
        for group in [
            json!({"id":3,"name":"视频","platform":"composite","status":"active"}),
            json!({"id":3,"name":"Claude","platform":"anthropic","status":"active","claude_code_only":true}),
        ] {
            let mut raw = fixture();
            raw["group"] = group;
            let key: RawApiKey = serde_json::from_value(raw).unwrap();
            assert_eq!(key.desktop_provider(), DesktopProvider::Media);
            service.state.lock().await.keys = vec![key];
            for target in [
                DesktopTarget::Codex,
                DesktopTarget::Traecode,
                DesktopTarget::Workbuddy,
            ] {
                assert_eq!(
                    service.checked_desktop_key(42, target).await,
                    Err(OrangeError::KeyUnavailable)
                );
            }
        }
        forbidden.assert_calls_async(0).await;
    }
}
