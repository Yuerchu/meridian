use crate::ServicesExt;
use crate::commands::entity_response::{ProviderInfoResponse, ProviderListResponse};
use crate::commands::model_config::RequiredNullable;
use meridian_core::agent::{get_provider_api_key, provider_secret_name};
use meridian_core::db;
use meridian_core::db::entity::provider;
use meridian_core::db::entity::provider::ProviderChangeset;
use meridian_core::db::sea::DbErr;
use meridian_core::db::sea::cap::WriteTx;
use meridian_core::db::sea::ops::{
    cached_model as cached_ops, conversation as conversation_ops, provider as provider_ops,
};
use meridian_core::db::types::SqlBool;
use meridian_core::decimal::Decimal;
use meridian_core::provider::registry::{
    ApiFormat, CredentialKind, LocalInferenceBackend, ProviderType, TransportProfile,
};
use meridian_core::provider::{ServerToolKind, ThinkingStyle};
use meridian_core::secrets::{SecretName, SecretScope};
use meridian_core::util::now_ms;
use std::collections::BTreeMap;

#[derive(Debug)]
enum GuardedProviderMutation<T> {
    Applied(T),
    ConversationsChanged,
}

/// What stops a provider mutation before it writes anything: the conversation
/// set having changed since the caller took its leases.
async fn provider_barrier<T>(
    tx: &WriteTx,
    _provider_id: &str,
    expected_conversation_ids: &[String],
) -> Result<Option<GuardedProviderMutation<T>>, DbErr> {
    let mut current = conversation_ops::all_ids(tx).await?;
    current.sort();
    if current != expected_conversation_ids {
        return Ok(Some(GuardedProviderMutation::ConversationsChanged));
    }
    Ok(None)
}

async fn update_provider_unless_plan_barrier(
    tx: &WriteTx,
    provider_id: &str,
    expected_conversation_ids: &[String],
    changeset: ProviderChangeset,
    clear_cached_models: bool,
) -> Result<GuardedProviderMutation<provider::Model>, DbErr> {
    if let Some(refused) = provider_barrier(tx, provider_id, expected_conversation_ids).await? {
        return Ok(refused);
    }
    if clear_cached_models {
        cached_ops::delete_by_provider(tx, provider_id).await?;
    }
    provider_ops::update(tx, provider_id, changeset)
        .await
        .map(GuardedProviderMutation::Applied)
}

async fn delete_provider_unless_plan_barrier(
    tx: &WriteTx,
    provider_id: &str,
    expected_conversation_ids: &[String],
) -> Result<GuardedProviderMutation<()>, DbErr> {
    if let Some(refused) = provider_barrier(tx, provider_id, expected_conversation_ids).await? {
        return Ok(refused);
    }
    provider_ops::delete(tx, provider_id)
        .await
        .map(|_| GuardedProviderMutation::Applied(()))
}

/// Every conversation's id, sorted: which turn leases a provider mutation
/// takes before it opens its write.
async fn sorted_conversation_ids(db: &meridian_core::db::sea::cap::Db) -> Result<Vec<String>, String> {
    let mut ids = conversation_ops::all_ids(db).await.map_err(|e| e.to_string())?;
    ids.sort();
    Ok(ids)
}

fn finish_guarded_provider_mutation<T>(result: GuardedProviderMutation<T>) -> Result<T, String> {
    match result {
        GuardedProviderMutation::Applied(value) => Ok(value),
        GuardedProviderMutation::ConversationsChanged => {
            Err("The conversation set changed while the provider mutation was being prepared. Try again.".into())
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProviderCatalogWebsitesInfoResponse {
    pub official: Option<String>,
    pub api_key: Option<String>,
    pub docs: Option<String>,
    pub models: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProviderCatalogAuthOptionInfoResponse {
    pub id: String,
    pub credential_kind: CredentialKind,
    pub transport_profile: TransportProfile,
    pub api_formats: Vec<ApiFormat>,
    pub default_base_url: BTreeMap<String, String>,
}

impl TryFrom<&meridian_core::provider::catalog::AuthOption> for ProviderCatalogAuthOptionInfoResponse {
    type Error = String;

    fn try_from(value: &meridian_core::provider::catalog::AuthOption) -> Result<Self, Self::Error> {
        let credential_kind = CredentialKind::parse(&value.credential_kind)?;
        let transport_profile = TransportProfile::parse(&value.transport_profile)?;
        let api_formats = value
            .api_formats
            .iter()
            .map(|format| ApiFormat::parse(format))
            .collect::<Result<Vec<_>, _>>()?;
        let default_base_url = value
            .default_base_url
            .iter()
            .map(|(format, url)| {
                let format = ApiFormat::parse(format)?;
                Ok((format.as_str().to_owned(), url.clone()))
            })
            .collect::<Result<BTreeMap<_, _>, String>>()?;
        Ok(Self {
            id: value.id.clone(),
            credential_kind,
            transport_profile,
            api_formats,
            default_base_url,
        })
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProviderCatalogModelGroupInfoResponse {
    pub family: String,
    pub ids: Vec<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProviderCatalogConfigFieldOptionInfoResponse {
    pub value: String,
    pub label: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProviderCatalogConfigFieldInfoResponse {
    pub key: String,
    pub label: String,
    pub kind: meridian_core::provider::ConfigFieldKind,
    pub required: bool,
    pub secret: bool,
    pub default_value: Option<String>,
    pub placeholder: Option<String>,
    pub options: Vec<ProviderCatalogConfigFieldOptionInfoResponse>,
    pub visible_when_protocol: Option<Vec<String>>,
    pub visible_when_auth: Option<Vec<String>>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProviderCatalogEntryInfoResponse {
    pub id: String,
    pub provider_type: ProviderType,
    pub name: String,
    pub icon: String,
    pub domains: Vec<meridian_core::provider::CapabilityDomain>,
    pub balance: bool,
    pub websites: ProviderCatalogWebsitesInfoResponse,
    pub auth: Vec<ProviderCatalogAuthOptionInfoResponse>,
    pub config_fields: Vec<ProviderCatalogConfigFieldInfoResponse>,
    pub models: Vec<ProviderCatalogModelGroupInfoResponse>,
}

impl TryFrom<&meridian_core::provider::catalog::CatalogEntry> for ProviderCatalogEntryInfoResponse {
    type Error = String;

    fn try_from(value: &meridian_core::provider::catalog::CatalogEntry) -> Result<Self, Self::Error> {
        Ok(Self {
            id: value.id.clone(),
            provider_type: ProviderType::parse(&value.provider_type)?,
            name: value.name.clone(),
            icon: value.icon.clone(),
            domains: value.domains.clone(),
            balance: value.balance,
            websites: ProviderCatalogWebsitesInfoResponse {
                official: value.websites.official.clone(),
                api_key: value.websites.api_key.clone(),
                docs: value.websites.docs.clone(),
                models: value.websites.models.clone(),
            },
            auth: value
                .auth
                .iter()
                .map(TryInto::try_into)
                .collect::<Result<Vec<_>, _>>()?,
            config_fields: value
                .config_fields
                .iter()
                .map(|field| ProviderCatalogConfigFieldInfoResponse {
                    key: field.key.clone(),
                    label: field.label.clone(),
                    kind: field.kind,
                    required: field.required,
                    secret: field.secret,
                    default_value: field.default_value.clone(),
                    placeholder: field.placeholder.clone(),
                    options: field
                        .options
                        .iter()
                        .map(|opt| ProviderCatalogConfigFieldOptionInfoResponse {
                            value: opt.value.clone(),
                            label: opt.label.clone(),
                        })
                        .collect(),
                    visible_when_protocol: field.visible_when_protocol.clone(),
                    visible_when_auth: field.visible_when_auth.clone(),
                })
                .collect(),
            models: value
                .models
                .iter()
                .map(|group| ProviderCatalogModelGroupInfoResponse {
                    family: group.family.clone(),
                    ids: group.ids.clone(),
                })
                .collect(),
        })
    }
}

pub type ProviderCatalogEntryListResponse = Vec<ProviderCatalogEntryInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProviderModelInfoResponse {
    pub id: String,
    pub name: String,
    pub suggested_canonical_id: Option<String>,
    pub suggested_protocol: Option<String>,
    pub suggested_domain: meridian_core::provider::CapabilityDomain,
}

impl From<meridian_core::provider::models::ModelInfo> for ProviderModelInfoResponse {
    fn from(value: meridian_core::provider::models::ModelInfo) -> Self {
        let canonical = meridian_core::provider::canonical_models::canonicalize_model_id(&value.id);
        let suggested_domain = canonical
            .as_ref()
            .map(meridian_core::provider::canonical_models::CanonicalModelMatch::capability_domain)
            .unwrap_or(meridian_core::provider::CapabilityDomain::Chat);
        Self {
            id: value.id,
            name: value.name,
            suggested_canonical_id: canonical.as_ref().map(|m| m.canonical_id.clone()),
            suggested_protocol: canonical.and_then(|m| m.canonical_protocols.first().cloned()),
            suggested_domain,
        }
    }
}

fn catalog_models_for(catalog_id: Option<&str>) -> Vec<ProviderModelInfoResponse> {
    let Some(entry) = catalog_id.and_then(meridian_core::provider::catalog::find) else {
        return Vec::new();
    };
    let fallback_domain = entry
        .domains
        .first()
        .copied()
        .unwrap_or(meridian_core::provider::CapabilityDomain::Chat);
    let mut out = Vec::new();
    for group in &entry.models {
        for model_id in &group.ids {
            let canonical = meridian_core::provider::canonical_models::canonicalize_model_id(model_id);
            let suggested_domain = canonical
                .as_ref()
                .map(meridian_core::provider::canonical_models::CanonicalModelMatch::capability_domain)
                .unwrap_or(fallback_domain);
            out.push(ProviderModelInfoResponse {
                id: model_id.clone(),
                name: model_id.clone(),
                suggested_canonical_id: canonical.as_ref().map(|m| m.canonical_id.clone()),
                suggested_protocol: canonical.and_then(|m| m.canonical_protocols.first().cloned()),
                suggested_domain,
            });
        }
    }
    out
}

fn merge_catalog_media_models(
    mut models: Vec<ProviderModelInfoResponse>,
    catalog_id: Option<&str>,
) -> Vec<ProviderModelInfoResponse> {
    let existing: std::collections::HashSet<String> = models.iter().map(|m| m.id.clone()).collect();
    for item in catalog_models_for(catalog_id) {
        if item.suggested_domain != meridian_core::provider::CapabilityDomain::Chat && !existing.contains(&item.id) {
            models.push(item);
        }
    }
    models
}

pub type ProviderModelListResponse = Vec<ProviderModelInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProviderBalanceAccountInfoResponse {
    pub currency: String,
    pub total_balance: Decimal,
    pub granted_balance: Option<Decimal>,
    pub topped_up_balance: Option<Decimal>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProviderBalanceInfoResponse {
    pub is_available: bool,
    pub accounts: Vec<ProviderBalanceAccountInfoResponse>,
}

impl From<meridian_core::provider::balance::ProviderBalance> for ProviderBalanceInfoResponse {
    fn from(value: meridian_core::provider::balance::ProviderBalance) -> Self {
        Self {
            is_available: value.is_available,
            accounts: value
                .accounts
                .into_iter()
                .map(|account| ProviderBalanceAccountInfoResponse {
                    currency: account.currency,
                    total_balance: account.total_balance,
                    granted_balance: account.granted_balance,
                    topped_up_balance: account.topped_up_balance,
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderCapabilityEffort {
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
}

impl ProviderCapabilityEffort {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "minimal" => Ok(Self::Minimal),
            "low" => Ok(Self::Low),
            "medium" => Ok(Self::Medium),
            "high" => Ok(Self::High),
            "xhigh" => Ok(Self::Xhigh),
            "max" => Ok(Self::Max),
            _ => Err(format!("unknown provider capability effort `{value}`")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderCapabilityVerbosity {
    Low,
    Medium,
    High,
}

impl ProviderCapabilityVerbosity {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "low" => Ok(Self::Low),
            "medium" => Ok(Self::Medium),
            "high" => Ok(Self::High),
            _ => Err(format!("unknown provider capability verbosity `{value}`")),
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProviderCapabilitiesInfoResponse {
    pub supports_tools: bool,
    pub supports_streaming_tools: bool,
    pub supports_thinking: bool,
    pub supports_thinking_off: bool,
    pub readable_mime_types: Vec<meridian_core::files::ReadableMime>,
    pub max_context_tokens: Option<u32>,
    pub max_output_tokens: Option<u32>,
    pub supports_temperature: bool,
    pub supports_top_p: bool,
    pub max_temperature: Option<f32>,
    pub thinking_style: ThinkingStyle,
    pub supported_efforts: Vec<ProviderCapabilityEffort>,
    pub default_effort: Option<ProviderCapabilityEffort>,
    pub supports_fast: bool,
    pub fast_mode_headers: std::collections::BTreeMap<String, String>,
    pub interleaved_reasoning_field: Option<meridian_core::provider::InterleavedReasoningField>,
    pub supports_verbosity: bool,
    pub default_verbosity: Option<ProviderCapabilityVerbosity>,
    pub server_tools: Vec<ServerToolKind>,
    pub supports_remote_compaction: bool,
    pub responses_lite: bool,
    pub supported_cache_ttls: Vec<meridian_core::provider::PromptCacheTtl>,
    pub default_cache_ttl: Option<meridian_core::provider::PromptCacheTtl>,
    pub default_cache_ttl_secs: Option<u32>,
    pub deferred_tool_mode: meridian_core::provider::DeferredToolMode,
    pub image_token_estimate: Option<u32>,
    pub file_token_estimate: Option<u32>,
}

impl TryFrom<meridian_core::provider::ProviderCapabilities> for ProviderCapabilitiesInfoResponse {
    type Error = String;

    fn try_from(value: meridian_core::provider::ProviderCapabilities) -> Result<Self, Self::Error> {
        Ok(Self {
            supports_tools: value.supports_tools,
            supports_streaming_tools: value.supports_streaming_tools,
            supports_thinking: value.supports_thinking,
            supports_thinking_off: value.supports_thinking_off,
            readable_mime_types: value.readable_mime_types,
            max_context_tokens: value.max_context_tokens,
            max_output_tokens: value.max_output_tokens,
            supports_temperature: value.supports_temperature,
            supports_top_p: value.supports_top_p,
            max_temperature: value.max_temperature,
            thinking_style: value.thinking_style,
            supported_efforts: value
                .supported_efforts
                .iter()
                .map(|effort| ProviderCapabilityEffort::parse(effort))
                .collect::<Result<Vec<_>, _>>()?,
            default_effort: value
                .default_effort
                .as_deref()
                .map(ProviderCapabilityEffort::parse)
                .transpose()?,
            supports_fast: value.supports_fast,
            fast_mode_headers: value.fast_mode_headers,
            interleaved_reasoning_field: value.interleaved_reasoning_field,
            supports_verbosity: value.supports_verbosity,
            default_verbosity: value
                .default_verbosity
                .as_deref()
                .map(ProviderCapabilityVerbosity::parse)
                .transpose()?,
            server_tools: value.server_tools,
            supports_remote_compaction: value.supports_remote_compaction,
            responses_lite: value.responses_lite,
            supported_cache_ttls: value.supported_cache_ttls,
            default_cache_ttl: value.default_cache_ttl,
            default_cache_ttl_secs: value.default_cache_ttl_secs,
            deferred_tool_mode: value.deferred_tool_mode,
            image_token_estimate: value.image_token_estimate,
            file_token_estimate: value.file_token_estimate,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CodexAuthStorage {
    File,
    Keyring,
}

impl CodexAuthStorage {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "file" => Ok(Self::File),
            "keyring" => Ok(Self::Keyring),
            _ => Err(format!("unknown Codex auth storage `{value}`")),
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct CodexAuthStatusResponse {
    pub logged_in: bool,
    pub email: Option<String>,
    pub plan: Option<String>,
    pub storage: Option<CodexAuthStorage>,
    pub codex_home: Option<String>,
    pub problem: Option<String>,
}

impl TryFrom<meridian_core::codex_auth::AuthStatus> for CodexAuthStatusResponse {
    type Error = String;

    fn try_from(value: meridian_core::codex_auth::AuthStatus) -> Result<Self, Self::Error> {
        Ok(Self {
            logged_in: value.logged_in,
            email: value.email,
            plan: value.plan,
            storage: value.storage.as_deref().map(CodexAuthStorage::parse).transpose()?,
            codex_home: value.codex_home,
            problem: value.problem,
        })
    }
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProviderCreateRequest {
    name: String,
    provider_type: ProviderType,
    base_url: String,
    api_format: RequiredNullable<ApiFormat>,
    catalog_id: RequiredNullable<String>,
    auth_option: RequiredNullable<String>,
    local_backend: RequiredNullable<LocalInferenceBackend>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProviderUpdateRequest {
    id: String,
    name: Option<String>,
    provider_type: Option<ProviderType>,
    base_url: Option<String>,
    is_enabled: Option<bool>,
    api_format: Option<ApiFormat>,
    credential_kind: Option<CredentialKind>,
    transport_profile: Option<TransportProfile>,
    #[serde(default, deserialize_with = "patch_nullable")]
    catalog_id: Option<RequiredNullable<String>>,
    /// Absent leaves the logo alone, `null` puts it back to whatever the
    /// catalog says this vendor is, and a string names a mark.
    #[serde(default, deserialize_with = "patch_nullable")]
    icon: Option<RequiredNullable<String>>,
    /// A plain `Option`, unlike `icon` above: the column is `NOT NULL` with two
    /// values, so there is no third state to distinguish and absent means
    /// "leave it alone" with nothing to be confused with.
    codex_request_shape: Option<bool>,
    #[serde(default, deserialize_with = "patch_nullable")]
    local_backend: Option<RequiredNullable<LocalInferenceBackend>>,
    #[serde(default, deserialize_with = "patch_nullable")]
    config_json: Option<RequiredNullable<BTreeMap<String, serde_json::Value>>>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProviderDeleteRequest {
    id: String,
}

/// A patch key with three states: absent, null, or a value.
///
/// `Option<RequiredNullable<T>>` cannot express it on its own — serde's derive
/// for `Option` answers a JSON `null` with `None` before the inner type is
/// reached, so "put it back to the default" and "leave it alone" arrive
/// identical, and the picker's own default entry would silently do nothing.
/// `default` supplies the absent case; this is called only when the key is
/// present, so a null reaching it is an answer somebody gave.
fn patch_nullable<'de, D, T>(deserializer: D) -> Result<Option<RequiredNullable<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::de::DeserializeOwned,
{
    <RequiredNullable<T> as serde::Deserialize>::deserialize(deserializer).map(Some)
}

/// The longest logo name worth storing.
///
/// Not a claim about the icon set — it is a bound on a free-text column whose
/// only writer is a picker offering a fixed list. A value past this is a caller
/// doing something other than picking.
const MAX_ICON_NAME: usize = 64;

/// The shipped vendor catalog, for the panel that offers a list to create from.
///
/// Reads a `LazyLock` over data compiled into the binary, so it takes no lock
/// and touches no disk — hence sync rather than `spawn_blocking`. It is also why
/// it cannot fail: a malformed catalog would have panicked at first use, and the
/// checker keeps one from being committed.
#[tauri::command]
pub fn list_provider_catalog(_app: tauri::AppHandle) -> Result<ProviderCatalogEntryListResponse, String> {
    meridian_core::provider::catalog::entries()
        .iter()
        .map(TryInto::try_into)
        .collect()
}

/// Which ChatGPT account a Codex-backed provider is signed in as.
///
/// Reads the credential and decodes what it says about itself; it never
/// refreshes, because opening a settings page must not spend a refresh token.
/// The reply carries no token material — an email, a plan name, where the login
/// was found, and a sentence about what is wrong if anything is.
///
/// Blocking: reads a file, and on some installs the OS credential store.
#[tauri::command]
pub async fn get_codex_auth_status(_app: tauri::AppHandle) -> Result<CodexAuthStatusResponse, String> {
    tokio::task::spawn_blocking(|| {
        let home = meridian_core::codex_auth::storage::find_codex_home()
            .ok_or("Could not work out where the Codex CLI keeps its login (no home directory).")?;
        meridian_core::codex_auth::registry()
            .get(meridian_core::codex_auth::StoreId::CodexCli { home })
            .status()
            .try_into()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn list_providers(app: tauri::AppHandle) -> Result<ProviderListResponse, String> {
    let rows = provider_ops::list(&app.services().db)
        .await
        .map_err(|e| e.to_string())?;
    rows.into_iter().map(TryInto::try_into).collect()
}

#[tauri::command]
pub async fn create_provider(
    app: tauri::AppHandle,
    request: ProviderCreateRequest,
) -> Result<ProviderInfoResponse, String> {
    let services = app.services();
    let ProviderCreateRequest {
        name,
        provider_type,
        base_url,
        api_format,
        catalog_id,
        auth_option,
        local_backend,
    } = request;
    let provider_type = provider_type.as_str().to_owned();
    let api_format = api_format.0.map(|format| format.as_str().to_owned());
    let catalog_id = catalog_id.0;
    let auth_option = auth_option.0;
    let row = {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_ms();
        // What the caller picked out of the catalog wins over anything inferred
        // from the address: choosing "OpenAI" and then pointing it at a relay is
        // still OpenAI, and `identify` would refuse that URL. Inference is only
        // the fallback for callers that name no vendor at all.
        let catalog = match catalog_id.as_deref() {
            Some(catalog_id) => Some(
                meridian_core::provider::catalog::find(catalog_id)
                    .ok_or_else(|| format!("unknown provider catalog id `{catalog_id}`"))?,
            ),
            None => meridian_core::provider::catalog::identify(&provider_type, &base_url)
                .and_then(meridian_core::provider::catalog::find),
        };
        if let Some(entry) = catalog
            && entry.provider_type != provider_type
        {
            return Err(format!(
                "catalog entry `{}` belongs to provider type `{}`, not `{provider_type}`",
                entry.id, entry.provider_type
            ));
        }
        // Which login this row uses, and therefore which endpoint it reaches,
        // comes from the vendor's own entry rather than from a default here.
        // The caller may name one of the entry's other logins (`auth_option`).
        // Unknown ids are contract errors; interpreting one as the default
        // would silently select a different credential and endpoint.
        let login = match (catalog, auth_option.as_deref()) {
            (Some(entry), Some(wanted)) => Some(
                entry
                    .auth_option(wanted)
                    .ok_or_else(|| format!("unknown auth option `{wanted}` for catalog entry `{}`", entry.id))?,
            ),
            (Some(entry), None) => Some(
                entry
                    .default_auth()
                    .ok_or_else(|| format!("catalog entry `{}` has no auth options", entry.id))?,
            ),
            (None, Some(wanted)) => {
                return Err(format!("auth option `{wanted}` requires a provider catalog entry"));
            }
            (None, None) => None,
        };
        let format = match api_format.as_deref() {
            Some(format) => format,
            None => login
                .and_then(|auth| auth.default_api_format())
                .unwrap_or("chat_completions"),
        };
        if let Some(auth) = login
            && !auth.api_formats.iter().any(|candidate| candidate == format)
        {
            return Err(format!(
                "auth option `{}` does not support API format `{format}`",
                auth.id
            ));
        }
        let credential_kind = login.map_or("api_key", |auth| auth.credential_kind.as_str());
        let transport_profile = login.map_or("standard", |auth| auth.transport_profile.as_str());
        meridian_core::provider::registry::validate_stored_contract(
            &provider_type,
            format,
            transport_profile,
            credential_kind,
        )?;
        provider::Model {
            id,
            name,
            provider_type: ProviderType::parse(&provider_type)?,
            base_url,
            is_enabled: SqlBool::TRUE,
            sort_order: 0,
            created_at: now,
            updated_at: now,
            api_format: ApiFormat::parse(format)?,
            catalog_id: catalog.map(|entry| entry.id.clone()),
            credential_kind: CredentialKind::parse(credential_kind)?,
            transport_profile: TransportProfile::parse(transport_profile)?,
            // A new row follows its vendor's mark. Choosing another one is
            // an edit on the provider page, not part of creating it.
            icon: None,
            // Likewise: a new row is an ordinary one until somebody says
            // the address behind it is a relay for a Codex backend.
            codex_request_shape: SqlBool::FALSE,
            local_backend: local_backend.0,
            capability_domain: catalog
                .and_then(|entry| entry.domains.first().copied())
                .unwrap_or(meridian_core::provider::CapabilityDomain::Chat),
            config_json: None,
        }
    };
    services
        .db
        .write(async |tx| provider_ops::create(tx, row).await)
        .await
        .map_err(|e| e.to_string())?
        .try_into()
}

#[tauri::command]
pub async fn update_provider(
    app: tauri::AppHandle,
    request: ProviderUpdateRequest,
) -> Result<ProviderInfoResponse, String> {
    let services = app.services();
    // pool-read-before-write: these ids only pick which turn leases to take; the
    // write re-reads them and refuses the mutation on any difference.
    let conversation_ids = sorted_conversation_ids(&services.db).await?;
    let _leases = services
        .turns
        .clone()
        .try_acquire_mutations(&conversation_ids, "a provider update")
        .map_err(|busy| busy.to_string())?;
    let provider_type = request.provider_type;
    let api_format = request.api_format;
    let credential_kind = request.credential_kind;
    let transport_profile = request.transport_profile;
    // The transport decides which adapter answers and what the model may be
    // asked, so a change of login invalidates the cached model list the same
    // way a change of address does.
    let should_clear_cache = request.base_url.is_some()
        || provider_type.is_some()
        || api_format.is_some()
        || credential_kind.is_some()
        || transport_profile.is_some()
        || request.catalog_id.is_some();
    // Deliberately not part of the line above: a logo decides nothing about
    // which adapter answers or what it can be asked, so changing one must not
    // throw away a model list that costs a round trip to rebuild.
    //
    // An empty string is refused rather than read as "back to the default":
    // null already says that, and accepting a second spelling of it is the
    // kind of forward-compatible guess that makes a contract unreadable.
    let icon = match request.icon {
        Some(RequiredNullable(Some(name))) => {
            if name.trim().is_empty() || name.len() > MAX_ICON_NAME {
                return Err(format!(
                    "provider icon name is empty or longer than {MAX_ICON_NAME} characters"
                ));
            }
            Some(Some(name))
        }
        Some(RequiredNullable(None)) => Some(None),
        None => None,
    };
    // The row the contract is checked against is read in the write that
    // changes it: checked outside, a concurrent update could leave this one
    // validated against values that are no longer there.
    let guarded = services
        .db
        .write(async |tx| {
            let Some(current) = provider_ops::get(tx, &request.id).await? else {
                return Ok(Err(format!("provider `{}` does not exist", request.id)));
            };
            let checked = meridian_core::provider::registry::validate_stored_contract(
                provider_type.unwrap_or(current.provider_type).as_str(),
                api_format.unwrap_or(current.api_format).as_str(),
                transport_profile.unwrap_or(current.transport_profile).as_str(),
                credential_kind.unwrap_or(current.credential_kind).as_str(),
            );
            if let Err(refused) = checked {
                return Ok(Err(refused));
            }
            let next_provider_type = provider_type.unwrap_or(current.provider_type);
            let (catalog_id, capability_domain) = match &request.catalog_id {
                Some(RequiredNullable(Some(wanted_id))) => {
                    let Some(entry) = meridian_core::provider::catalog::find(wanted_id) else {
                        return Ok(Err(format!("unknown provider catalog id `{wanted_id}`")));
                    };
                    if entry.provider_type != next_provider_type.as_str() {
                        return Ok(Err(format!(
                            "catalog entry `{}` belongs to provider type `{}`, not `{}`",
                            entry.id,
                            entry.provider_type,
                            next_provider_type.as_str()
                        )));
                    }
                    (Some(Some(entry.id.clone())), entry.domains.first().copied())
                }
                Some(RequiredNullable(None)) => (
                    Some(None),
                    provider_type.map(|t| {
                        if t == ProviderType::Media {
                            meridian_core::provider::CapabilityDomain::ImageGen
                        } else {
                            meridian_core::provider::CapabilityDomain::Chat
                        }
                    }),
                ),
                None => match provider_type {
                    Some(next_type) => {
                        let final_url = request.base_url.as_deref().unwrap_or(&current.base_url);
                        let identified = meridian_core::provider::catalog::identify(next_type.as_str(), final_url);
                        let domain = identified
                            .and_then(meridian_core::provider::catalog::find)
                            .and_then(|e| e.domains.first().copied())
                            .unwrap_or_else(|| {
                                if next_type == ProviderType::Media {
                                    meridian_core::provider::CapabilityDomain::ImageGen
                                } else {
                                    meridian_core::provider::CapabilityDomain::Chat
                                }
                            });
                        (Some(identified.map(str::to_string)), Some(domain))
                    }
                    None => (None, None),
                },
            };
            let effective_catalog_id = match &catalog_id {
                Some(next) => next.as_deref(),
                None => current.catalog_id.as_deref(),
            };
            let effective_codex_shape = request
                .codex_request_shape
                .unwrap_or_else(|| current.codex_request_shape.get());
            let effective_transport = transport_profile.unwrap_or(current.transport_profile);
            let next_config_json = match &request.config_json {
                Some(RequiredNullable(Some(values))) => {
                    if let Some(manifest) =
                        effective_catalog_id.and_then(meridian_core::provider::vendors::find_manifest)
                    {
                        let next_type = provider_type.unwrap_or(current.provider_type).as_str();
                        let next_format = api_format.unwrap_or(current.api_format).as_str();
                        let protocol =
                            meridian_core::provider::protocols::canonical_protocol_id(next_type, next_format);
                        if let Err(refused) = manifest.validate_non_secret_config(protocol, None, values) {
                            return Ok(Err(refused));
                        }
                    }
                    if values.get("responses.store") == Some(&serde_json::Value::Bool(true))
                        && (effective_codex_shape || effective_transport != TransportProfile::Standard)
                    {
                        return Ok(Err(
                            "responses.store cannot be enabled with Codex Request Shape or ChatGPT Codex (Codex requires store=false)".into(),
                        ));
                    }
                    let encoded = match serde_json::to_string(values) {
                        Ok(encoded) => encoded,
                        Err(error) => return Ok(Err(format!("cannot encode provider.config_json: {error}"))),
                    };
                    Some(Some(encoded))
                }
                Some(RequiredNullable(None)) => Some(None),
                None => {
                    if (effective_codex_shape || effective_transport != TransportProfile::Standard)
                        && let Some(raw) = current.config_json.as_deref()
                        && let Ok(existing) =
                            serde_json::from_str::<BTreeMap<String, serde_json::Value>>(raw)
                        && existing.get("responses.store") == Some(&serde_json::Value::Bool(true))
                    {
                        return Ok(Err(
                            "responses.store cannot be enabled with Codex Request Shape or ChatGPT Codex (Codex requires store=false)".into(),
                        ));
                    }
                    None
                }
            };
            let changeset = ProviderChangeset {
                name: request.name.clone(),
                provider_type,
                base_url: request.base_url.clone(),
                is_enabled: request.is_enabled.map(SqlBool::from),
                api_format,
                updated_at: Some(now_ms()),
                credential_kind,
                transport_profile,
                catalog_id,
                icon: icon.clone(),
                codex_request_shape: request.codex_request_shape.map(SqlBool::from),
                local_backend: request.local_backend.as_ref().map(|value| value.0),
                capability_domain,
                config_json: next_config_json,
                ..Default::default()
            };
            update_provider_unless_plan_barrier(tx, &request.id, &conversation_ids, changeset, should_clear_cache)
                .await
                .map(Ok)
        })
        .await
        .map_err(|e| e.to_string())??;
    finish_guarded_provider_mutation(guarded)?.try_into()
}

#[tauri::command]
pub async fn delete_provider(app: tauri::AppHandle, request: ProviderDeleteRequest) -> Result<(), String> {
    let id = request.id;
    let services = app.services();
    let secrets = services.secrets.clone();
    // pool-read-before-write: these ids only pick which turn leases to take; the
    // write re-reads them and refuses the mutation on any difference.
    let conversation_ids = sorted_conversation_ids(&services.db).await?;
    let _leases = services
        .turns
        .clone()
        .try_acquire_mutations(&conversation_ids, "a provider delete")
        .map_err(|busy| busy.to_string())?;
    let guarded = services
        .db
        .write(async |tx| delete_provider_unless_plan_barrier(tx, &id, &conversation_ids).await)
        .await
        .map_err(|e| e.to_string())?;
    finish_guarded_provider_mutation(guarded)?;
    let key_name = provider_secret_name(&id);
    let _ = secrets
        .delete(&SecretScope::Global, &SecretName::new(&key_name).unwrap())
        .await;
    Ok(())
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProviderKeyUpdateRequest {
    pub provider_id: String,
    pub api_key: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProviderKeyTestRequest {
    pub provider_id: String,
}

#[tauri::command]
pub async fn set_provider_key(app: tauri::AppHandle, request: ProviderKeyUpdateRequest) -> Result<(), String> {
    let services = app.services();
    let key_name = provider_secret_name(&request.provider_id);
    let secrets = services.secrets.clone();
    // pool-read-before-write: these ids only pick which turn leases to take; the
    // write re-reads them and refuses the mutation on any difference.
    let conversation_ids = sorted_conversation_ids(&services.db).await?;
    let _leases = services
        .turns
        .clone()
        .try_acquire_mutations(&conversation_ids, "a provider credential update")
        .map_err(|busy| busy.to_string())?;
    let pid = request.provider_id;
    let api_key = request.api_key;
    // The key is written inside the write that checked the barrier, so a review
    // cannot freeze this provider between the check and the new credential.
    let guarded = services
        .db
        .write(async |tx| {
            if let Some(refused) = provider_barrier(tx, &pid, &conversation_ids).await? {
                return Ok(Ok(refused));
            }
            let stored = secrets
                .set(
                    &SecretScope::Global,
                    &SecretName::new(&key_name).expect("provider secret name is valid"),
                    &api_key,
                )
                .await
                .map_err(|error| error.to_string());
            if let Err(error) = stored {
                return Ok(Err(error));
            }
            cached_ops::delete_by_provider(tx, &pid).await?;
            Ok::<_, DbErr>(Ok(GuardedProviderMutation::Applied(())))
        })
        .await
        .map_err(|error| error.to_string())??;
    finish_guarded_provider_mutation(guarded)
}

#[tauri::command]
pub async fn test_provider_key(app: tauri::AppHandle, request: ProviderKeyTestRequest) -> Result<bool, String> {
    let provider_id = request.provider_id;
    let services = app.services();
    let key_name = provider_secret_name(&provider_id);
    // A read failure is not the same as "no key". Reporting it as absent sends
    // the user to enter a key they already have, and re-entering rewrites the
    // store under a fresh passphrase — taking the other providers' keys with it.
    match services
        .secrets
        .get(&SecretScope::Global, &SecretName::new(&key_name).unwrap())
        .await
    {
        Ok(value) => Ok(value.is_some()),
        Err(e) => {
            tracing::error!(
                provider_id = %provider_id,
                error = %e,
                "could not read the stored API key while checking whether one is set"
            );
            Err(format!("Could not read the saved key: {e}"))
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderModelFetchPolicy {
    CacheOnly,
    CacheFirst,
    ForceRemote,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProviderModelListRequest {
    pub provider_id: String,
    pub fetch_policy: ProviderModelFetchPolicy,
}

async fn cached_models_for(
    db: &meridian_core::db::sea::cap::Db,
    provider_id: &str,
) -> Result<ProviderModelListResponse, String> {
    let (provider, rows) = db
        .read(async |tx| {
            let Some(provider) = provider_ops::get(tx, provider_id).await? else {
                return Ok::<_, DbErr>(None);
            };
            let rows = meridian_core::db::sea::ops::cached_model::list_by_provider(tx, provider_id).await?;
            Ok(Some((provider, rows)))
        })
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("provider `{provider_id}` does not exist"))?;
    let cached: Vec<ProviderModelInfoResponse> = rows
        .into_iter()
        .map(|row| {
            let canonical = meridian_core::provider::canonical_models::canonicalize_model_id(&row.model_id);
            let suggested_domain = canonical
                .as_ref()
                .map(meridian_core::provider::canonical_models::CanonicalModelMatch::capability_domain)
                .unwrap_or(meridian_core::provider::CapabilityDomain::Chat);
            ProviderModelInfoResponse {
                id: row.model_id,
                name: row.model_name,
                suggested_canonical_id: row.suggested_canonical_id,
                suggested_protocol: row.suggested_protocol,
                suggested_domain,
            }
        })
        .collect();
    if cached.is_empty() && provider.provider_type == ProviderType::Media {
        return Ok(catalog_models_for(provider.catalog_id.as_deref()));
    }
    Ok(merge_catalog_media_models(cached, provider.catalog_id.as_deref()))
}

#[tauri::command]
pub async fn list_provider_models(
    app: tauri::AppHandle,
    request: ProviderModelListRequest,
) -> Result<ProviderModelListResponse, String> {
    let services = app.services();
    let secrets = services.secrets.clone();
    let ProviderModelListRequest {
        provider_id,
        fetch_policy,
    } = request;

    if fetch_policy == ProviderModelFetchPolicy::CacheOnly {
        return cached_models_for(&services.db, &provider_id).await;
    }

    // pool-read-before-write: the cache read only decides whether to go to the network,
    // and a network call sits between it and the write, which replaces the list whole.
    if fetch_policy == ProviderModelFetchPolicy::CacheFirst {
        let cached = cached_models_for(&services.db, &provider_id).await?;
        if !cached.is_empty() {
            return Ok(cached);
        }
    }

    // pool-read-before-write: the address is read for the network call; the write
    // after it replaces the cached list whole and depends on nothing read here.
    let (provider_type, base_url, api_format, transport_profile, credential_kind, catalog_id) = {
        let p = provider_ops::get(&services.db, &provider_id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("provider `{provider_id}` does not exist"))?;
        (
            p.provider_type.as_str().to_owned(),
            p.base_url,
            p.api_format.as_str().to_owned(),
            p.transport_profile.as_str().to_owned(),
            p.credential_kind.as_str().to_owned(),
            p.catalog_id,
        )
    };

    // Existing rows are part of the same closed first-party contract as create
    // and update requests. Do not silently route an unknown stored selector
    // through an arbitrary model-list endpoint.
    meridian_core::provider::registry::validate_stored_contract(
        &provider_type,
        &api_format,
        &transport_profile,
        &credential_kind,
    )?;

    if provider_type == ProviderType::Media.as_str() {
        let catalog_models = catalog_models_for(catalog_id.as_deref());
        let listed: Vec<(String, String)> = catalog_models.iter().map(|m| (m.id.clone(), m.name.clone())).collect();
        let cached = services
            .db
            .write(async |tx| {
                meridian_core::db::sea::ops::cached_model::replace_models(tx, &provider_id, &listed, now_ms()).await
            })
            .await;
        if let Err(error) = cached {
            tracing::warn!(error = %error, "could not cache catalog media model list");
        }
        return Ok(catalog_models);
    }

    // A transport that lists its models from local knowledge needs no key, and
    // demanding one would make the picker unusable for a login that never has
    // one. Everything else still fails here rather than sending an anonymous
    // request that comes back as an unexplained 401.
    let api_key = match get_provider_api_key(&secrets, &provider_id).await {
        Some(key) => key,
        None if transport_profile == "chatgpt_codex" || transport_profile == "local_native" => String::new(),
        None => return Err("API Key not set for this provider".into()),
    };

    let models = meridian_core::provider::models::fetch_models_on(
        &provider_type,
        Some(&api_format),
        Some(&transport_profile),
        &base_url,
        &api_key,
    )
    .await
    .map_err(|e| e.to_string())?;

    let merged = merge_catalog_media_models(models.into_iter().map(Into::into).collect(), catalog_id.as_deref());

    // The list is answered either way; a cache that could not be written only
    // means the next open fetches again.
    let listed: Vec<(String, String)> = merged.iter().map(|m| (m.id.clone(), m.name.clone())).collect();
    let cached = services
        .db
        .write(async |tx| {
            meridian_core::db::sea::ops::cached_model::replace_models(tx, &provider_id, &listed, now_ms()).await
        })
        .await;
    if let Err(error) = cached {
        tracing::warn!(error = %error, "could not cache the fetched model list");
    }

    Ok(merged)
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProviderBalanceReadRequest {
    pub provider_id: String,
}

/// What is left on this provider's account, for the few upstreams that say.
///
/// Never cached. A balance is the one figure here whose whole value is being
/// current, and a stale one is worse than none — it is the number somebody
/// decides not to top up on. `Ok(None)` means this upstream publishes nothing,
/// which is most of them and is not an error to show anybody.
#[tauri::command]
pub async fn get_provider_balance(
    app: tauri::AppHandle,
    request: ProviderBalanceReadRequest,
) -> Result<Option<ProviderBalanceInfoResponse>, String> {
    let provider_id = request.provider_id;
    let services = app.services();
    let secrets = services.secrets.clone();

    let (catalog_id, provider_type, base_url) = {
        let p = provider_ops::get(&services.db, &provider_id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("provider `{provider_id}` does not exist"))?;
        (p.catalog_id, p.provider_type.as_str().to_owned(), p.base_url)
    };

    // The vendor decides whose account endpoint this is, not the adapter
    // family: every upstream added since the original five is
    // OpenAI-compatible, so `provider_type` cannot tell them apart.
    let identity =
        meridian_core::provider::balance::ProviderIdentity::new(catalog_id.as_deref(), &provider_type, &base_url);
    if !meridian_core::provider::balance::supports_balance(identity) {
        return Ok(None);
    }

    let api_key = get_provider_api_key(&secrets, &provider_id)
        .await
        .ok_or("API Key not set for this provider")?;
    meridian_core::provider::balance::fetch_balance(identity, &api_key)
        .await
        .map(|balance| Some(balance.into()))
        .map_err(|e| e.to_string())
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProviderCapabilitiesReadRequest {
    pub provider_id: String,
    pub model_id: String,
}

#[tauri::command]
pub async fn get_provider_capabilities(
    app: tauri::AppHandle,
    request: ProviderCapabilitiesReadRequest,
) -> Result<ProviderCapabilitiesInfoResponse, String> {
    let services = app.services();
    let provider_id = request.provider_id;
    let model_id = request.model_id;
    let (
        provider_type,
        api_format,
        transport_profile,
        codex_request_shape,
        derived_capabilities,
        profile_overrides,
        deployment_overrides,
    ) = services
        .db
        .read(async |tx| {
            let Some(p) = db::sea::ops::provider::get(tx, &provider_id).await? else {
                return Ok(Err(format!("provider {provider_id} not found")));
            };
            let (derived, profile_ov, dep_ov) =
                match db::sea::ops::model_config::get_with_profile(tx, &provider_id, &model_id).await? {
                    Some((config, profile)) => {
                        let eff = meridian_core::agent::model_config::effective(&config, &profile);
                        (
                            eff.derived_capabilities,
                            eff.capability_overrides,
                            eff.deployment_capability_overrides,
                        )
                    }
                    None => (None, None, None),
                };
            Ok::<_, db::sea::DbErr>(Ok((
                p.provider_type.as_str().to_string(),
                p.api_format.as_str().to_string(),
                p.transport_profile.as_str().to_string(),
                p.codex_request_shape.get(),
                derived,
                profile_ov,
                dep_ov,
            )))
        })
        .await
        .map_err(|e| e.to_string())??;
    let (caps, _) = meridian_core::agent::resolve_effective_capabilities(
        &services.db,
        Some(&provider_id),
        &provider_type,
        &api_format,
        &transport_profile,
        codex_request_shape,
        &model_id,
        derived_capabilities.as_deref(),
        profile_overrides.as_deref(),
        deployment_overrides.as_deref(),
    )
    .await?;
    caps.try_into()
}

#[cfg(test)]
mod response_contract_tests {
    use super::*;

    #[test]
    fn provider_requests_are_strict_and_require_nullable_keys() {
        let mut create = serde_json::json!({
            "name": "OpenAI",
            "provider_type": "openai",
            "base_url": "https://api.openai.com",
            "api_format": null,
            "catalog_id": null,
            "auth_option": null,
            "local_backend": null
        });
        assert!(serde_json::from_value::<ProviderCreateRequest>(create.clone()).is_ok());
        create.as_object_mut().unwrap().remove("catalog_id");
        assert!(serde_json::from_value::<ProviderCreateRequest>(create).is_err());

        let mut models = serde_json::json!({ "provider_id": "provider-1", "fetch_policy": "cache_first" });
        assert!(serde_json::from_value::<ProviderModelListRequest>(models.clone()).is_ok());
        models.as_object_mut().unwrap().remove("fetch_policy");
        assert!(serde_json::from_value::<ProviderModelListRequest>(models).is_err());

        assert!(
            serde_json::from_value::<ProviderKeyUpdateRequest>(serde_json::json!({
                "provider_id": "provider-1",
                "api_key": "secret",
                "legacy": true
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<ProviderCapabilitiesReadRequest>(serde_json::json!({
                "provider_id": "provider-1",
                "model_id": "model-1",
                "future_field": true
            }))
            .is_err()
        );
    }

    #[test]
    fn local_backend_patch_preserves_absent_null_and_explicit_values() {
        let omitted: ProviderUpdateRequest = serde_json::from_value(serde_json::json!({"id":"p1"})).unwrap();
        assert!(omitted.local_backend.is_none());
        let cleared: ProviderUpdateRequest =
            serde_json::from_value(serde_json::json!({"id":"p1","local_backend":null})).unwrap();
        assert!(matches!(cleared.local_backend, Some(RequiredNullable(None))));
        let gpu: ProviderUpdateRequest =
            serde_json::from_value(serde_json::json!({"id":"p1","local_backend":"gpu"})).unwrap();
        assert!(matches!(
            gpu.local_backend,
            Some(RequiredNullable(Some(LocalInferenceBackend::Gpu)))
        ));
        assert!(
            serde_json::from_value::<ProviderUpdateRequest>(serde_json::json!({"id":"p1","local_backend":"future"}))
                .is_err()
        );
    }

    #[tokio::test]
    async fn provider_delete_refuses_when_conversations_changed() {
        let sea = db::sea::sea_test_db().await;
        sea.write(async |tx| {
            db::sea::ops::provider::create(
                tx,
                db::entity::provider::Model {
                    id: "provider-1".into(),
                    name: "Provider".into(),
                    provider_type: meridian_core::provider::registry::ProviderType::Openai,
                    base_url: "https://old.invalid".into(),
                    is_enabled: db::types::SqlBool::TRUE,
                    sort_order: 0,
                    created_at: 1,
                    updated_at: 1,
                    api_format: meridian_core::provider::registry::ApiFormat::Responses,
                    catalog_id: None,
                    credential_kind: meridian_core::provider::registry::CredentialKind::ApiKey,
                    transport_profile: meridian_core::provider::registry::TransportProfile::Standard,
                    icon: None,
                    codex_request_shape: db::types::SqlBool::FALSE,
                    local_backend: None,
                    capability_domain: meridian_core::provider::CapabilityDomain::Chat,
                    config_json: None,
                },
            )
            .await?;
            db::sea::ops::conversation::create(tx, "conversation-1", None, None, None, 1).await?;
            Ok::<_, db::sea::DbErr>(())
        })
        .await
        .unwrap();

        let stale = sea
            .write(async |tx| delete_provider_unless_plan_barrier(tx, "provider-1", &[]).await)
            .await
            .unwrap();
        assert!(matches!(stale, GuardedProviderMutation::ConversationsChanged));
    }

    /// With no review in the way the same guarded write goes through, and an
    /// address change takes the cached model list with it.
    #[tokio::test]
    async fn an_unblocked_provider_update_applies_and_clears_its_cache() {
        let dir = tempfile::tempdir().unwrap();
        let sea = db::sea::file_test_db(dir.path()).await;
        sea.write(async |tx| {
            let row = provider::Model {
                id: "provider-1".into(),
                name: "Provider".into(),
                provider_type: ProviderType::Openai,
                base_url: "https://old.invalid".into(),
                is_enabled: SqlBool::TRUE,
                sort_order: 0,
                created_at: 1,
                updated_at: 1,
                api_format: ApiFormat::Responses,
                catalog_id: None,
                credential_kind: CredentialKind::ApiKey,
                transport_profile: TransportProfile::Standard,
                icon: None,
                codex_request_shape: SqlBool::FALSE,
                local_backend: None,
                capability_domain: meridian_core::provider::CapabilityDomain::Chat,
                config_json: None,
            };
            provider_ops::create(tx, row).await?;
            cached_ops::replace_models(tx, "provider-1", &[("m".into(), "M".into())], 1).await
        })
        .await
        .unwrap();

        let updated = sea
            .write(async |tx| {
                update_provider_unless_plan_barrier(
                    tx,
                    "provider-1",
                    &[],
                    ProviderChangeset {
                        base_url: Some("https://new.invalid".into()),
                        ..Default::default()
                    },
                    true,
                )
                .await
            })
            .await
            .unwrap();
        let GuardedProviderMutation::Applied(row) = updated else {
            panic!("nothing blocks this provider: {updated:?}");
        };
        assert_eq!(row.base_url, "https://new.invalid");
        assert!(
            cached_ops::list_by_provider(&sea, "provider-1")
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn capability_response_rejects_unknown_effort_and_verbosity() {
        let capabilities = meridian_core::provider::ProviderCapabilities {
            supported_efforts: vec!["turbo".into()],
            ..Default::default()
        };
        assert!(ProviderCapabilitiesInfoResponse::try_from(capabilities).is_err());

        let capabilities = meridian_core::provider::ProviderCapabilities {
            default_verbosity: Some("verbose".into()),
            ..Default::default()
        };
        assert!(ProviderCapabilitiesInfoResponse::try_from(capabilities).is_err());
    }

    #[test]
    fn shipped_catalog_maps_to_the_public_response_contract() {
        let responses = meridian_core::provider::catalog::entries()
            .iter()
            .map(ProviderCatalogEntryInfoResponse::try_from)
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert!(!responses.is_empty());
        assert!(responses.iter().all(|entry| !entry.auth.is_empty()));
    }

    #[test]
    fn balance_response_serializes_decimal_amounts_as_strings() {
        let response = ProviderBalanceInfoResponse {
            is_available: true,
            accounts: vec![ProviderBalanceAccountInfoResponse {
                currency: "USD".into(),
                total_balance: "12.3400".parse().unwrap(),
                granted_balance: Some("0.1".parse().unwrap()),
                topped_up_balance: None,
            }],
        };
        let value = serde_json::to_value(response).unwrap();
        assert_eq!(value["accounts"][0]["total_balance"], "12.34");
        assert_eq!(value["accounts"][0]["granted_balance"], "0.1");
        assert!(value["accounts"][0]["topped_up_balance"].is_null());
    }

    /// The logo key has three states and the wire has to keep them apart.
    ///
    /// Absent means "leave it", `null` means "put it back to the vendor's own
    /// mark", and a string names one. Serde's derive for `Option` answers a
    /// JSON `null` with `None` before the inner type is reached, so written the
    /// obvious way the second collapses into the first — the picker's default
    /// entry would save successfully and change nothing, while going on
    /// showing itself as selected.
    #[test]
    fn the_logo_patch_key_keeps_absent_null_and_a_name_apart() {
        let absent: ProviderUpdateRequest = serde_json::from_value(serde_json::json!({ "id": "p1" })).unwrap();
        assert!(absent.icon.is_none(), "an omitted key leaves the logo alone");

        let cleared: ProviderUpdateRequest =
            serde_json::from_value(serde_json::json!({ "id": "p1", "icon": null })).unwrap();
        assert!(
            matches!(cleared.icon, Some(RequiredNullable(None))),
            "null is an answer: follow the vendor again"
        );

        let named: ProviderUpdateRequest =
            serde_json::from_value(serde_json::json!({ "id": "p1", "icon": "vertexai" })).unwrap();
        assert!(matches!(named.icon, Some(RequiredNullable(Some(ref name))) if name == "vertexai"));
    }
}

#[cfg(test)]
mod cached_model_tests {
    use super::*;

    /// Opening the provider page must not be a fetch. With nothing cached the
    /// answer is an empty list — not an error, and not a request to the
    /// provider (this path has no key, no URL and no client to make one with).
    async fn sea_provider(id: &str) -> meridian_core::db::sea::cap::Db {
        let db = meridian_core::db::sea::sea_test_db().await;
        meridian_core::db::sea::execute_for_tests(
            &db,
            &format!(
                "INSERT INTO providers (id, name, base_url, created_at, updated_at) \
                 VALUES ('{id}', 'P', 'https://example.invalid', 0, 0)"
            ),
        )
        .await
        .unwrap();
        db
    }

    #[tokio::test]
    async fn an_empty_cache_is_an_empty_list() {
        let db = sea_provider("p1").await;
        assert!(cached_models_for(&db, "p1").await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn what_was_cached_comes_back_as_the_public_shape() {
        let db = sea_provider("p1").await;
        let models = [("gpt-5.6".to_string(), "GPT 5.6".to_string())];
        db.write(async |tx| meridian_core::db::sea::ops::cached_model::replace_models(tx, "p1", &models, 1).await)
            .await
            .unwrap();
        let got = serde_json::to_value(cached_models_for(&db, "p1").await.unwrap()).unwrap();
        assert_eq!(
            got,
            serde_json::json!([{
                "id": "gpt-5.6",
                "name": "GPT 5.6",
                "suggested_canonical_id": "openai/gpt-5.6",
                "suggested_protocol": "openai_responses",
                "suggested_domain": "chat",
            }])
        );
    }

    #[tokio::test]
    async fn media_provider_surfaces_official_catalog_models_on_empty_cache() {
        let db = meridian_core::db::sea::sea_test_db().await;
        meridian_core::db::sea::execute_for_tests(
            &db,
            "INSERT INTO providers (id, name, provider_type, base_url, api_format, catalog_id, capability_domain, created_at, updated_at)
             VALUES ('p-kling', 'Kling AI', 'media', 'https://api-beijing.klingai.com', 'media_native', 'kling', 'video_gen', 1, 1)",
        )
        .await
        .unwrap();
        let models = cached_models_for(&db, "p-kling").await.unwrap();
        assert!(models.iter().any(|m| {
            m.id == "kling-3.0"
                && m.suggested_domain == meridian_core::provider::CapabilityDomain::VideoGen
                && m.suggested_protocol.as_deref() == Some("kling_video")
        }));
    }

    #[tokio::test]
    async fn an_unknown_provider_is_named_in_the_error() {
        let db = meridian_core::db::sea::sea_test_db().await;
        let error = cached_models_for(&db, "missing").await.unwrap_err();
        assert!(error.contains("missing"), "{error}");
    }

    #[test]
    fn the_request_is_exact() {
        serde_json::from_value::<ProviderModelListRequest>(serde_json::json!({
            "provider_id": "p1",
            "fetch_policy": "cache_only",
        }))
        .unwrap();
        assert!(
            serde_json::from_value::<ProviderModelListRequest>(serde_json::json!({
                "provider_id": "p1",
                "fetch_policy": "cache_only",
                "force_refresh": false,
            }))
            .is_err()
        );
    }
}
