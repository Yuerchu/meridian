use crate::ServicesExt;
use crate::commands::entity_response::ProviderCapabilityOverrides;
use crate::commands::model_config::RequiredNullable;
use meridian_core::agent::pricing::PriceTier;
use meridian_core::db::sea::ops::{model_price, provider as provider_ops};
use meridian_core::decimal::Decimal;
use meridian_core::provider::models_dev::{self, ModelsDevMatchKind};

#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelsDevStatusInfoResponse {
    pub auto_sync_enabled: bool,
    pub last_sync_at: Option<i64>,
    pub snapshot_fetched_at: Option<i64>,
    pub snapshot_version: Option<String>,
    pub api_url: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelsDevConfigUpdateRequest {
    pub auto_sync_enabled: bool,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelsDevSyncRequest {
    pub force_refresh: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelsDevSyncReportResponse {
    pub filled: usize,
    pub kept: usize,
    pub ambiguous: usize,
    pub unmatched: usize,
    pub synced_at: i64,
    pub snapshot_version: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelsDevModelFetchRequest {
    pub provider_id: String,
    pub model_id: String,
    pub query: RequiredNullable<String>,
    pub force_refresh: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelsDevModelCandidateInfoResponse {
    pub models_dev_provider_id: String,
    pub models_dev_model_id: String,
    pub canonical_model_id: Option<String>,
    pub display_name: Option<String>,
    pub match_kind: ModelsDevMatchKind,
    pub context_window: Option<i32>,
    pub max_output_tokens: Option<i32>,
    pub input_price: Option<Decimal>,
    pub output_price: Option<Decimal>,
    pub cache_read_price: Option<Decimal>,
    pub cache_write_price: Option<Decimal>,
    pub pricing_tiers: Vec<PriceTier>,
    pub derived_capabilities: Option<ProviderCapabilityOverrides>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelsDevModelLookupResponse {
    pub snapshot_version: String,
    pub snapshot_fetched_at: i64,
    pub provider_catalog_id: Option<String>,
    pub candidates: Vec<ModelsDevModelCandidateInfoResponse>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelsDevBatchPreviewRequest {
    pub provider_id: RequiredNullable<String>,
    pub force_refresh: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelsDevPricingValuesInfoResponse {
    pub input_price: Option<Decimal>,
    pub output_price: Option<Decimal>,
    pub cache_read_price: Option<Decimal>,
    pub cache_write_price: Option<Decimal>,
    pub pricing_tiers: Vec<PriceTier>,
}

impl From<model_price::BatchPricingValues> for ModelsDevPricingValuesInfoResponse {
    fn from(value: model_price::BatchPricingValues) -> Self {
        Self {
            input_price: value.input_price,
            output_price: value.output_price,
            cache_read_price: value.cache_read_price,
            cache_write_price: value.cache_write_price,
            pricing_tiers: value.pricing_tiers,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelsDevBatchPreviewItemInfoResponse {
    pub config_id: String,
    pub provider_id: String,
    pub provider_name: String,
    pub model_id: String,
    pub profile_id: String,
    pub profile_name: String,
    pub profile_model_count: i64,
    pub profile_updated_at: i64,
    pub config_updated_at: i64,
    pub source_status: model_price::PricingSourceStatus,
    pub capability_source_status: model_price::CapabilitySourceStatus,
    pub match_status: model_price::BatchMatchStatus,
    pub models_dev_provider_id: Option<String>,
    pub models_dev_model_id: Option<String>,
    pub current_pricing: ModelsDevPricingValuesInfoResponse,
    pub proposed_pricing: Option<ModelsDevPricingValuesInfoResponse>,
    pub current_context_window: i32,
    pub proposed_context_window: Option<i32>,
    pub current_max_output_tokens: Option<i32>,
    pub proposed_max_output_tokens: Option<i32>,
    pub current_derived_capabilities: Option<ProviderCapabilityOverrides>,
    pub proposed_derived_capabilities: Option<ProviderCapabilityOverrides>,
    pub has_price_diff: bool,
    pub has_limit_diff: bool,
    pub has_capability_diff: bool,
    pub has_diff: bool,
    pub can_apply: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelsDevBatchPreviewResponse {
    pub snapshot_version: String,
    pub snapshot_fetched_at: i64,
    pub items: Vec<ModelsDevBatchPreviewItemInfoResponse>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelsDevBatchApplyItemRequest {
    pub config_id: String,
    pub profile_id: String,
    pub expected_profile_updated_at: i64,
    pub expected_config_updated_at: i64,
    pub apply_prices: bool,
    pub apply_limits: bool,
    pub apply_capabilities: bool,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelsDevBatchApplyRequest {
    pub snapshot_version: String,
    pub items: Vec<ModelsDevBatchApplyItemRequest>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelsDevBatchApplyResponse {
    pub applied_profiles: usize,
    pub applied_configs: usize,
}

async fn read_status(services: &meridian_core::services::Services) -> Result<ModelsDevStatusInfoResponse, String> {
    let auto_sync_enabled = models_dev::is_auto_sync_enabled(&services.db).await?;
    let last_sync_at = models_dev::last_sync_at(&services.db).await?;
    let (snapshot_version, snapshot_fetched_at) = match services.models_dev.current_meta() {
        Some((version, fetched_at)) => (Some(version), Some(fetched_at)),
        None => (None, None),
    };
    Ok(ModelsDevStatusInfoResponse {
        auto_sync_enabled,
        last_sync_at,
        snapshot_fetched_at,
        snapshot_version,
        api_url: models_dev::API_URL.to_owned(),
    })
}

#[tauri::command]
pub async fn get_models_dev_status(app: tauri::AppHandle) -> Result<ModelsDevStatusInfoResponse, String> {
    let services = app.services();
    read_status(&services).await
}

#[tauri::command]
pub async fn set_models_dev_config(
    app: tauri::AppHandle,
    request: ModelsDevConfigUpdateRequest,
) -> Result<ModelsDevStatusInfoResponse, String> {
    let services = app.services();
    models_dev::set_auto_sync_enabled(&services.db, request.auto_sync_enabled).await?;
    read_status(&services).await
}

#[tauri::command]
pub async fn invoke_models_dev_sync(
    app: tauri::AppHandle,
    request: ModelsDevSyncRequest,
) -> Result<ModelsDevSyncReportResponse, String> {
    let services = app.services();
    let result = models_dev::sync_manual(&services.db, &services.models_dev, request.force_refresh).await?;
    Ok(ModelsDevSyncReportResponse {
        filled: result.report.filled,
        kept: result.report.kept,
        ambiguous: result.report.ambiguous,
        unmatched: result.report.unmatched,
        synced_at: result.synced_at,
        snapshot_version: result.snapshot_version,
    })
}

#[tauri::command]
pub async fn fetch_models_dev_model(
    app: tauri::AppHandle,
    request: ModelsDevModelFetchRequest,
) -> Result<ModelsDevModelLookupResponse, String> {
    let services = app.services();
    let provider_row = provider_ops::get(&services.db, &request.provider_id)
        .await
        .map_err(|error| error.to_string())?
        .ok_or_else(|| format!("provider `{}` does not exist", request.provider_id))?;
    let provider_catalog_id = models_dev::resolve_provider_catalog_id(&provider_row);
    let snapshot = services.models_dev.ensure_snapshot(request.force_refresh).await?;
    let query_text = request
        .query
        .0
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&request.model_id);
    let candidates = snapshot
        .lookup_candidates(
            provider_catalog_id.as_deref(),
            Some(provider_row.base_url.as_str()),
            query_text,
        )
        .into_iter()
        .map(|candidate| {
            let derived_capabilities = candidate
                .facts
                .derived_capabilities
                .as_ref()
                .map(ProviderCapabilityOverrides::from_core)
                .transpose()?;
            Ok::<_, String>(ModelsDevModelCandidateInfoResponse {
                models_dev_provider_id: candidate.facts.provider_id,
                models_dev_model_id: candidate.facts.model_id,
                canonical_model_id: candidate.facts.canonical_model_id,
                display_name: candidate.facts.name,
                match_kind: candidate.match_kind,
                context_window: candidate.facts.context_window,
                max_output_tokens: candidate.facts.max_output_tokens,
                input_price: candidate.facts.input_price,
                output_price: candidate.facts.output_price,
                cache_read_price: candidate.facts.cache_read_price,
                cache_write_price: candidate.facts.cache_write_price,
                pricing_tiers: candidate.facts.pricing_tiers,
                derived_capabilities,
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ModelsDevModelLookupResponse {
        snapshot_version: snapshot.version().to_owned(),
        snapshot_fetched_at: snapshot.fetched_at(),
        provider_catalog_id,
        candidates,
    })
}

#[tauri::command]
pub async fn fetch_models_dev_batch_preview(
    app: tauri::AppHandle,
    request: ModelsDevBatchPreviewRequest,
) -> Result<ModelsDevBatchPreviewResponse, String> {
    let services = app.services();
    let preview = models_dev::preview_batch(
        &services.db,
        &services.models_dev,
        request.provider_id.0.as_deref(),
        request.force_refresh,
    )
    .await?;
    Ok(ModelsDevBatchPreviewResponse {
        snapshot_version: preview.snapshot_version,
        snapshot_fetched_at: preview.snapshot_fetched_at,
        items: preview
            .items
            .into_iter()
            .map(|item| {
                let current_derived_capabilities = item
                    .current_derived_capabilities
                    .as_ref()
                    .map(ProviderCapabilityOverrides::from_core)
                    .transpose()?;
                let proposed_derived_capabilities = item
                    .proposed_derived_capabilities
                    .as_ref()
                    .map(ProviderCapabilityOverrides::from_core)
                    .transpose()?;
                Ok::<_, String>(ModelsDevBatchPreviewItemInfoResponse {
                    config_id: item.config_id,
                    provider_id: item.provider_id,
                    provider_name: item.provider_name,
                    model_id: item.model_id,
                    profile_id: item.profile_id,
                    profile_name: item.profile_name,
                    profile_model_count: item.profile_model_count,
                    profile_updated_at: item.profile_updated_at,
                    config_updated_at: item.config_updated_at,
                    source_status: item.source_status,
                    capability_source_status: item.capability_source_status,
                    match_status: item.match_status,
                    models_dev_provider_id: item.models_dev_provider_id,
                    models_dev_model_id: item.models_dev_model_id,
                    current_pricing: item.current_pricing.into(),
                    proposed_pricing: item.proposed_pricing.map(Into::into),
                    current_context_window: item.current_context_window,
                    proposed_context_window: item.proposed_context_window,
                    current_max_output_tokens: item.current_max_output_tokens,
                    proposed_max_output_tokens: item.proposed_max_output_tokens,
                    current_derived_capabilities,
                    proposed_derived_capabilities,
                    has_price_diff: item.has_price_diff,
                    has_limit_diff: item.has_limit_diff,
                    has_capability_diff: item.has_capability_diff,
                    has_diff: item.has_diff,
                    can_apply: item.can_apply,
                })
            })
            .collect::<Result<Vec<_>, _>>()?,
    })
}

#[tauri::command]
pub async fn update_models_dev_batch_prices(
    app: tauri::AppHandle,
    request: ModelsDevBatchApplyRequest,
) -> Result<ModelsDevBatchApplyResponse, String> {
    let services = app.services();
    let items: Vec<model_price::BatchPriceApplyItem> = request
        .items
        .into_iter()
        .map(|item| model_price::BatchPriceApplyItem {
            config_id: item.config_id,
            profile_id: item.profile_id,
            expected_profile_updated_at: item.expected_profile_updated_at,
            expected_config_updated_at: item.expected_config_updated_at,
            apply_prices: item.apply_prices,
            apply_limits: item.apply_limits,
            apply_capabilities: item.apply_capabilities,
        })
        .collect();
    let report = models_dev::apply_batch(&services.db, &services.models_dev, &request.snapshot_version, &items).await?;
    Ok(ModelsDevBatchApplyResponse {
        applied_profiles: report.applied_profiles,
        applied_configs: report.applied_configs,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requests_reject_unknown_fields_and_missing_nullable_keys() {
        assert!(
            serde_json::from_str::<ModelsDevConfigUpdateRequest>(r#"{"auto_sync_enabled":true,"extra":1}"#).is_err()
        );
        assert!(
            serde_json::from_str::<ModelsDevModelFetchRequest>(
                r#"{"provider_id":"p","model_id":"m","force_refresh":false}"#
            )
            .is_err()
        );
        let ok = serde_json::from_str::<ModelsDevModelFetchRequest>(
            r#"{"provider_id":"p","model_id":"m","query":null,"force_refresh":false}"#,
        )
        .unwrap();
        assert_eq!(ok.query.0, None);
        assert!(serde_json::from_str::<ModelsDevBatchPreviewRequest>(r#"{"force_refresh":false}"#).is_err());
        let ok_batch =
            serde_json::from_str::<ModelsDevBatchPreviewRequest>(r#"{"provider_id":null,"force_refresh":false}"#)
                .unwrap();
        assert_eq!(ok_batch.provider_id.0, None);
    }
}
