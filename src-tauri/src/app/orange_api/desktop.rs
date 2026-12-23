use super::{classify_transport, OrangeApiClient, OrangeError, StatusCode};
use crate::app::desktop_models::DesktopTarget;
use serde::Deserialize;

// Codex manifests include instructions and tool metadata for each model.
const MAX_CATALOG_BYTES: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
struct Catalog {
    code: Option<i64>,
    error: Option<serde::de::IgnoredAny>,
    models: Option<Vec<Model>>,
    data: Option<Vec<Model>>,
}

#[derive(Deserialize)]
struct Model {
    id: Option<String>,
    slug: Option<String>,
    visibility: Option<String>,
    supported_in_api: Option<bool>,
}

impl OrangeApiClient {
    pub(crate) async fn desktop_model_ids(
        &self,
        key: &str,
        target: DesktopTarget,
    ) -> Result<Vec<String>, OrangeError> {
        let mut request = self
            .no_redirect
            .get(format!("{}/v1/models", self.base_url.trim_end_matches('/')))
            .bearer_auth(key);
        if target == DesktopTarget::Codex {
            request = request.query(&[("format", "codex")]);
        }
        let mut response = request.send().await.map_err(classify_transport)?;
        // The gateway authenticates the selected key independently of the platform session.
        match response.status() {
            StatusCode::UNAUTHORIZED => return Err(OrangeError::KeyUnavailable),
            StatusCode::PAYMENT_REQUIRED => return Err(OrangeError::PaymentRequired),
            StatusCode::FORBIDDEN => return Err(OrangeError::Forbidden),
            StatusCode::TOO_MANY_REQUESTS => return Err(OrangeError::RateLimited),
            status if !status.is_success() => return Err(OrangeError::ApiRejected),
            _ => {}
        }
        if response
            .content_length()
            .is_some_and(|size| size > MAX_CATALOG_BYTES as u64)
        {
            return Err(OrangeError::InvalidResponse);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(classify_transport)? {
            if chunk.len() > MAX_CATALOG_BYTES - bytes.len() {
                return Err(OrangeError::InvalidResponse);
            }
            bytes.extend_from_slice(&chunk);
        }
        let catalog: Catalog =
            serde_json::from_slice(&bytes).map_err(|_| OrangeError::InvalidResponse)?;
        if catalog.error.is_some() || catalog.code.is_some_and(|code| code != 0) {
            return Err(OrangeError::InvalidResponse);
        }
        let (models, is_manifest) = match (catalog.models, catalog.data) {
            (Some(models), None) if target == DesktopTarget::Codex => (models, true),
            (None, Some(models)) => (models, false),
            _ => return Err(OrangeError::InvalidResponse),
        };
        models
            .into_iter()
            .filter(|model| {
                model.supported_in_api != Some(false)
                    && matches!(
                        model.visibility.as_deref(),
                        None | Some("list") | Some("public")
                    )
            })
            .map(|model| {
                let id = if is_manifest { model.slug } else { model.id };
                id.filter(|id| !id.trim().is_empty())
                    .ok_or(OrangeError::InvalidResponse)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use httpmock::prelude::*;
    use serde_json::json;

    #[tokio::test]
    async fn codex_requests_a_manifest_and_respects_client_visibility_and_api_support() {
        let server = MockServer::start_async().await;
        let manifest = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/v1/models")
                    .query_param("format", "codex")
                    .header("authorization", "Bearer selected-key");
                then.json_body_obj(&json!({"models":[
                    {"slug":"gpt-5.5","visibility":"list","supported_in_api":true},
                    {"slug":"gpt-6-hidden","visibility":"hide"},
                    {"slug":"gpt-6-disabled","supported_in_api":false},
                    {"slug":"gpt-6.3-astra"}
                ]}));
            })
            .await;
        let api = OrangeApiClient::for_test(server.base_url());
        let ids = api
            .desktop_model_ids("selected-key", DesktopTarget::Codex)
            .await
            .unwrap();
        assert_eq!(ids, ["gpt-5.5", "gpt-6.3-astra"]);
        manifest.assert_async().await;
    }

    #[tokio::test]
    async fn ordinary_gateway_lists_preserve_qualified_ids_for_both_destinations() {
        let server = MockServer::start_async().await;
        let list = server
            .mock_async(|when, then| {
                when.method(GET)
                    .path("/v1/models")
                    .header("authorization", "Bearer selected-key");
                then.json_body_obj(
                    &json!({"object":"list","data":[{"id":"vendor/model"},{"id":"gpt-5.5"}]}),
                );
            })
            .await;
        let api = OrangeApiClient::for_test(server.base_url());
        for target in [DesktopTarget::Traecode, DesktopTarget::Codex] {
            let ids = api.desktop_model_ids("selected-key", target).await.unwrap();
            assert_eq!(ids, ["vendor/model", "gpt-5.5"]);
        }
        list.assert_calls_async(2).await;
    }

    #[tokio::test]
    async fn desktop_gateway_rejects_redirects_and_invalid_or_oversized_catalogs() {
        let server = MockServer::start_async().await;
        let api = OrangeApiClient::for_test(server.base_url());
        let redirected = server
            .mock_async(|when, then| {
                when.method(GET).path("/other");
                then.json_body_obj(&json!({"data":[{"id":"gpt-5"}]}));
            })
            .await;
        let redirect = server
            .mock_async(|when, then| {
                when.method(GET).path("/v1/models");
                then.status(307).header("location", server.url("/other"));
            })
            .await;
        assert_eq!(
            api.desktop_model_ids("selected-key", DesktopTarget::Traecode)
                .await,
            Err(OrangeError::ApiRejected)
        );
        redirected.assert_calls_async(0).await;
        redirect.delete_async().await;
        for body in [
            r#"{"data":[{"id":"gpt-5"},{}]}"#.to_owned(),
            r#"{"data":["gpt-5"]}"#.to_owned(),
            r#"{"error":{"message":"not authorized"},"data":[{"id":"gpt-5"}]}"#.to_owned(),
            r#"{"code":403,"data":[{"id":"gpt-5"}]}"#.to_owned(),
            r#"{"code":0,"data":[]}"#.to_owned() + &" ".repeat(MAX_CATALOG_BYTES),
        ] {
            let bad = server
                .mock_async(|when, then| {
                    when.method(GET).path("/v1/models");
                    then.body(body);
                })
                .await;
            assert_eq!(
                api.desktop_model_ids("selected-key", DesktopTarget::Traecode)
                    .await,
                Err(OrangeError::InvalidResponse)
            );
            bad.delete_async().await;
        }
    }
}
