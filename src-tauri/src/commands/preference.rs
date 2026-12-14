//! The deliberately small public view of the preferences table.
//!
//! Storage remains string K/V because many headless subsystems read it without
//! a Tauri shell. IPC does not: every reachable key and every value shape is a
//! closed contract here, so adding an internal preference cannot silently add
//! a remote write API for it.

use crate::ServicesExt;
use crate::commands::model_config::RequiredNullable;
use meridian_core::agent::auto_review::{DenyAskScope, encode_deny_ask_scopes, parse_deny_ask_scopes};
use meridian_core::db;
use meridian_core::provider::AnthropicToolSearchStrategy;
#[cfg(not(target_os = "android"))]
use meridian_core::sandbox::ExecutionMode;
use meridian_core::tools::ShellType;
use meridian_core::util::now_ms;

const MAX_APPROVAL_TTL_MINUTES: u64 = 7 * 24 * 60;

#[cfg(target_os = "android")]
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ExecutionMode {
    Off,
    Auto,
    Container,
}

#[cfg(target_os = "android")]
impl ExecutionMode {
    fn parse(raw: Option<&str>) -> Result<Self, String> {
        match raw {
            None | Some("auto") => Ok(Self::Auto),
            Some("off") => Ok(Self::Off),
            Some("container") => Ok(Self::Container),
            Some(value) => Err(format!("unknown execution mode `{value}`")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
pub enum PreferenceKey {
    #[serde(rename = "shell")]
    Shell,
    #[serde(rename = "sandbox.enabled")]
    SandboxMode,
    #[serde(rename = "search_provider")]
    SearchProvider,
    #[serde(rename = "voice.filter_level")]
    VoiceFilterLevel,
    #[serde(rename = "voice.download_url")]
    VoiceDownloadUrl,
    #[serde(rename = "android.manage_storage_enabled")]
    AndroidManageStorageEnabled,
    #[serde(rename = "autoreview.enabled")]
    AutoReviewEnabled,
    #[serde(rename = "autoreview.model")]
    AutoReviewModel,
    #[serde(rename = "autoreview.escalate")]
    AutoReviewEscalate,
    #[serde(rename = "autoreview.ask_user_on_deny")]
    AutoReviewAskUserOnDeny,
    #[serde(rename = "autoreview.ask_user_on_deny_scopes")]
    AutoReviewAskUserOnDenyScopes,
    #[serde(rename = "autoreview.allow_rules")]
    AutoReviewAllowRules,
    #[serde(rename = "autoreview.deny_rules")]
    AutoReviewDenyRules,
    #[serde(rename = "autoreview.environment")]
    AutoReviewEnvironment,
    #[serde(rename = "approvals.ttl_minutes")]
    ApprovalsTtlMinutes,
    /// `agent::auxiliary`: the model compaction and titles use instead of the
    /// conversation's own.
    #[serde(rename = "auxiliary.model")]
    AuxiliaryModel,
    #[serde(rename = "sub_agent.explore.model")]
    SubAgentExploreModel,
    #[serde(rename = "sub_agent.agent.model")]
    SubAgentAgentModel,
    /// Which Codex release this install claims to be, under `codex_request_shape`.
    #[serde(rename = "codex.client_version")]
    CodexClientVersion,
    /// How Google's OpenAI-compatible chat-completions adapter encodes thinking
    /// parameters (`auto`, `google_thinking_config`, or `reasoning_effort`).
    #[serde(rename = "google.compat_thinking_mode")]
    GoogleCompatThinkingMode,
    /// Whether `gemini_generate_content` keeps `includeThoughts: true` when
    /// `thinking_enabled` is false (e.g. background summary/title passes).
    #[serde(rename = "google.include_thoughts_when_off")]
    GoogleIncludeThoughtsWhenOff,
    /// Default logical model ID for `image_gen` (Studio & `generate_image` tool).
    #[serde(rename = "media.default_image_model_id")]
    MediaDefaultImageModelId,
    /// Default logical model ID for `video_gen` (Studio & `generate_video` tool).
    #[serde(rename = "media.default_video_model_id")]
    MediaDefaultVideoModelId,
    /// Deferred tool search strategy used on Anthropic Messages API
    /// (`server_bm25`, `server_regex`, or `client_tool_reference`).
    #[serde(rename = "tools.anthropic_search_strategy")]
    ToolsAnthropicSearchStrategy,
}

impl PreferenceKey {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Shell => "shell",
            Self::SandboxMode => "sandbox.enabled",
            Self::SearchProvider => "search_provider",
            Self::VoiceFilterLevel => "voice.filter_level",
            Self::VoiceDownloadUrl => "voice.download_url",
            Self::AndroidManageStorageEnabled => "android.manage_storage_enabled",
            Self::AutoReviewEnabled => "autoreview.enabled",
            Self::AutoReviewModel => "autoreview.model",
            Self::AutoReviewEscalate => "autoreview.escalate",
            Self::AutoReviewAskUserOnDeny => "autoreview.ask_user_on_deny",
            Self::AutoReviewAskUserOnDenyScopes => "autoreview.ask_user_on_deny_scopes",
            Self::AutoReviewAllowRules => "autoreview.allow_rules",
            Self::AutoReviewDenyRules => "autoreview.deny_rules",
            Self::AutoReviewEnvironment => "autoreview.environment",
            Self::ApprovalsTtlMinutes => "approvals.ttl_minutes",
            Self::AuxiliaryModel => "auxiliary.model",
            Self::SubAgentExploreModel => "sub_agent.explore.model",
            Self::SubAgentAgentModel => "sub_agent.agent.model",
            Self::CodexClientVersion => "codex.client_version",
            Self::GoogleCompatThinkingMode => "google.compat_thinking_mode",
            Self::GoogleIncludeThoughtsWhenOff => "google.include_thoughts_when_off",
            Self::MediaDefaultImageModelId => "media.default_image_model_id",
            Self::MediaDefaultVideoModelId => "media.default_video_model_id",
            Self::ToolsAnthropicSearchStrategy => "tools.anthropic_search_strategy",
        }
    }

    /// These values control code execution or who answers an approval. A
    /// remote client may use the typed command for ordinary preferences, but
    /// must change these on the host that will execute the result.
    pub(crate) const fn is_server_owned(self) -> bool {
        matches!(
            self,
            Self::SandboxMode
                | Self::AutoReviewEnabled
                | Self::AutoReviewModel
                | Self::AutoReviewEscalate
                | Self::AutoReviewAskUserOnDeny
                | Self::AutoReviewAskUserOnDenyScopes
                | Self::AutoReviewAllowRules
                | Self::AutoReviewDenyRules
                | Self::AutoReviewEnvironment
                // Pointing it at another provider sends every later summary
                // there — the whole transcript — so it is set on the machine.
                | Self::AuxiliaryModel
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchProvider {
    Tavily,
    Zhipu,
}

impl SearchProvider {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Tavily => "tavily",
            Self::Zhipu => "zhipu",
        }
    }

    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "tavily" => Ok(Self::Tavily),
            "zhipu" => Ok(Self::Zhipu),
            _ => Err(format!("preference `search_provider` has unknown value {value:?}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceFilterLevel {
    Off,
    Standard,
    Aggressive,
}

impl VoiceFilterLevel {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Standard => "standard",
            Self::Aggressive => "aggressive",
        }
    }

    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "off" => Ok(Self::Off),
            "standard" => Ok(Self::Standard),
            "aggressive" => Ok(Self::Aggressive),
            _ => Err(format!("preference `voice.filter_level` has unknown value {value:?}")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GoogleCompatThinkingMode {
    Auto,
    GoogleThinkingConfig,
    ReasoningEffort,
}

impl GoogleCompatThinkingMode {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::GoogleThinkingConfig => "google_thinking_config",
            Self::ReasoningEffort => "reasoning_effort",
        }
    }

    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "auto" => Ok(Self::Auto),
            "google_thinking_config" => Ok(Self::GoogleThinkingConfig),
            "reasoning_effort" => Ok(Self::ReasoningEffort),
            _ => Err(format!(
                "preference `google.compat_thinking_mode` has unknown value {value:?}"
            )),
        }
    }
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PreferenceReadRequest {
    pub key: PreferenceKey,
}

#[derive(Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PreferenceModelSelectionRequest {
    provider_id: String,
    model_id: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct PreferenceModelSelectionInfoResponse {
    pub provider_id: String,
    pub model_id: String,
}

/// A tagged union rather than a generic `{ key, value: string }`: serde checks
/// the value against the selected key before anything reaches storage.
#[derive(Debug, serde::Deserialize)]
#[serde(tag = "key", deny_unknown_fields)]
pub enum PreferenceUpdateRequest {
    #[serde(rename = "shell")]
    Shell { value: ShellType },
    #[serde(rename = "sandbox.enabled")]
    SandboxMode { value: ExecutionMode },
    #[serde(rename = "search_provider")]
    SearchProvider { value: SearchProvider },
    #[serde(rename = "voice.filter_level")]
    VoiceFilterLevel { value: VoiceFilterLevel },
    #[serde(rename = "voice.download_url")]
    VoiceDownloadUrl { value: RequiredNullable<String> },
    #[serde(rename = "android.manage_storage_enabled")]
    AndroidManageStorageEnabled { value: bool },
    #[serde(rename = "autoreview.enabled")]
    AutoReviewEnabled { value: bool },
    #[serde(rename = "autoreview.model")]
    AutoReviewModel {
        value: RequiredNullable<PreferenceModelSelectionRequest>,
    },
    #[serde(rename = "autoreview.escalate")]
    AutoReviewEscalate { value: bool },
    #[serde(rename = "autoreview.ask_user_on_deny")]
    AutoReviewAskUserOnDeny { value: bool },
    #[serde(rename = "autoreview.ask_user_on_deny_scopes")]
    AutoReviewAskUserOnDenyScopes { value: Vec<DenyAskScope> },
    #[serde(rename = "autoreview.allow_rules")]
    AutoReviewAllowRules { value: String },
    #[serde(rename = "autoreview.deny_rules")]
    AutoReviewDenyRules { value: String },
    #[serde(rename = "autoreview.environment")]
    AutoReviewEnvironment { value: String },
    #[serde(rename = "approvals.ttl_minutes")]
    ApprovalsTtlMinutes { value: u64 },
    #[serde(rename = "auxiliary.model")]
    AuxiliaryModel {
        value: RequiredNullable<PreferenceModelSelectionRequest>,
    },
    #[serde(rename = "sub_agent.explore.model")]
    SubAgentExploreModel {
        value: RequiredNullable<PreferenceModelSelectionRequest>,
    },
    #[serde(rename = "sub_agent.agent.model")]
    SubAgentAgentModel {
        value: RequiredNullable<PreferenceModelSelectionRequest>,
    },
    /// Free text: the override exists to answer a backend that started
    /// refusing a particular version, and a closed list we maintain would be
    /// the reason it could not be used. `null` clears it back to the default.
    #[serde(rename = "codex.client_version")]
    CodexClientVersion { value: RequiredNullable<String> },
    #[serde(rename = "google.compat_thinking_mode")]
    GoogleCompatThinkingMode { value: GoogleCompatThinkingMode },
    #[serde(rename = "google.include_thoughts_when_off")]
    GoogleIncludeThoughtsWhenOff { value: bool },
    #[serde(rename = "media.default_image_model_id")]
    MediaDefaultImageModelId { value: RequiredNullable<String> },
    #[serde(rename = "media.default_video_model_id")]
    MediaDefaultVideoModelId { value: RequiredNullable<String> },
    #[serde(rename = "tools.anthropic_search_strategy")]
    ToolsAnthropicSearchStrategy { value: AnthropicToolSearchStrategy },
}

/// Typed current value. `null` means the row is absent; it is not a second
/// spelling accepted by a non-null update variant.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(tag = "key", content = "value")]
pub enum PreferenceInfoResponse {
    #[serde(rename = "shell")]
    Shell(Option<ShellType>),
    #[serde(rename = "sandbox.enabled")]
    SandboxMode(Option<ExecutionMode>),
    #[serde(rename = "search_provider")]
    SearchProvider(Option<SearchProvider>),
    #[serde(rename = "voice.filter_level")]
    VoiceFilterLevel(Option<VoiceFilterLevel>),
    #[serde(rename = "voice.download_url")]
    VoiceDownloadUrl(Option<String>),
    #[serde(rename = "android.manage_storage_enabled")]
    AndroidManageStorageEnabled(Option<bool>),
    #[serde(rename = "autoreview.enabled")]
    AutoReviewEnabled(Option<bool>),
    #[serde(rename = "autoreview.model")]
    AutoReviewModel(Option<PreferenceModelSelectionInfoResponse>),
    #[serde(rename = "autoreview.escalate")]
    AutoReviewEscalate(Option<bool>),
    #[serde(rename = "autoreview.ask_user_on_deny")]
    AutoReviewAskUserOnDeny(Option<bool>),
    #[serde(rename = "autoreview.ask_user_on_deny_scopes")]
    AutoReviewAskUserOnDenyScopes(Option<Vec<DenyAskScope>>),
    #[serde(rename = "autoreview.allow_rules")]
    AutoReviewAllowRules(Option<String>),
    #[serde(rename = "autoreview.deny_rules")]
    AutoReviewDenyRules(Option<String>),
    #[serde(rename = "autoreview.environment")]
    AutoReviewEnvironment(Option<String>),
    #[serde(rename = "approvals.ttl_minutes")]
    ApprovalsTtlMinutes(Option<u64>),
    #[serde(rename = "auxiliary.model")]
    AuxiliaryModel(Option<PreferenceModelSelectionInfoResponse>),
    #[serde(rename = "sub_agent.explore.model")]
    SubAgentExploreModel(Option<PreferenceModelSelectionInfoResponse>),
    #[serde(rename = "sub_agent.agent.model")]
    SubAgentAgentModel(Option<PreferenceModelSelectionInfoResponse>),
    #[serde(rename = "codex.client_version")]
    CodexClientVersion(Option<String>),
    #[serde(rename = "google.compat_thinking_mode")]
    GoogleCompatThinkingMode(Option<GoogleCompatThinkingMode>),
    #[serde(rename = "google.include_thoughts_when_off")]
    GoogleIncludeThoughtsWhenOff(Option<bool>),
    #[serde(rename = "media.default_image_model_id")]
    MediaDefaultImageModelId(Option<String>),
    #[serde(rename = "media.default_video_model_id")]
    MediaDefaultVideoModelId(Option<String>),
    #[serde(rename = "tools.anthropic_search_strategy")]
    ToolsAnthropicSearchStrategy(Option<AnthropicToolSearchStrategy>),
}

fn parse_anthropic_search_strategy(value: &str) -> Result<AnthropicToolSearchStrategy, String> {
    match value {
        "server_bm25" => Ok(AnthropicToolSearchStrategy::ServerBm25),
        "server_regex" => Ok(AnthropicToolSearchStrategy::ServerRegex),
        "client_tool_reference" => Ok(AnthropicToolSearchStrategy::ClientToolReference),
        _ => Err(format!(
            "preference `tools.anthropic_search_strategy` has unknown value {value:?}"
        )),
    }
}

fn encode_anthropic_search_strategy(value: AnthropicToolSearchStrategy) -> &'static str {
    match value {
        AnthropicToolSearchStrategy::ServerBm25 => "server_bm25",
        AnthropicToolSearchStrategy::ServerRegex => "server_regex",
        AnthropicToolSearchStrategy::ClientToolReference => "client_tool_reference",
    }
}

fn optional_bool(key: PreferenceKey, raw: Option<String>) -> Result<Option<bool>, String> {
    raw.map(|value| match value.as_str() {
        "true" => Ok(true),
        "false" => Ok(false),
        _ => Err(format!("preference `{}` has invalid boolean {value:?}", key.as_str())),
    })
    .transpose()
}

fn parse_model_selection(
    key: PreferenceKey,
    raw: Option<String>,
) -> Result<Option<PreferenceModelSelectionInfoResponse>, String> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let (provider_id, model_id) = raw
        .split_once(':')
        .ok_or_else(|| format!("preference `{}` must contain provider:model", key.as_str()))?;
    validate_model_parts(key, provider_id, model_id)?;
    Ok(Some(PreferenceModelSelectionInfoResponse {
        provider_id: provider_id.to_string(),
        model_id: model_id.to_string(),
    }))
}

fn validate_model_parts(key: PreferenceKey, provider_id: &str, model_id: &str) -> Result<(), String> {
    if provider_id.is_empty()
        || model_id.is_empty()
        || provider_id.trim() != provider_id
        || model_id.trim() != model_id
        || provider_id.contains(':')
    {
        return Err(format!(
            "preference `{}` requires non-empty canonical providerId and modelId",
            key.as_str()
        ));
    }
    Ok(())
}

fn encode_model_selection(
    key: PreferenceKey,
    selection: Option<PreferenceModelSelectionRequest>,
) -> Result<Option<String>, String> {
    selection
        .map(|selection| {
            validate_model_parts(key, &selection.provider_id, &selection.model_id)?;
            Ok(format!("{}:{}", selection.provider_id, selection.model_id))
        })
        .transpose()
}

fn parse_ttl(raw: Option<String>) -> Result<Option<u64>, String> {
    raw.map(|raw| {
        let value = raw
            .parse::<u64>()
            .map_err(|error| format!("preference `approvals.ttl_minutes` has invalid value {raw:?}: {error}"))?;
        if value.to_string() != raw {
            return Err(format!(
                "preference `approvals.ttl_minutes` must use canonical decimal digits, got {raw:?}"
            ));
        }
        validate_ttl(value)?;
        Ok(value)
    })
    .transpose()
}

fn validate_ttl(value: u64) -> Result<(), String> {
    if value > MAX_APPROVAL_TTL_MINUTES {
        return Err(format!(
            "approvals.ttl_minutes cannot exceed {MAX_APPROVAL_TTL_MINUTES}"
        ));
    }
    Ok(())
}

fn validate_download_url(value: String) -> Result<String, String> {
    if value.trim() != value || value.is_empty() {
        return Err("voice.download_url must be a non-empty URL without surrounding whitespace".into());
    }
    let parsed = url::Url::parse(&value).map_err(|error| format!("voice.download_url is invalid: {error}"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("voice.download_url must use http or https and include a host".into());
    }
    Ok(parsed.to_string())
}

fn decode_preference(key: PreferenceKey, raw: Option<String>) -> Result<PreferenceInfoResponse, String> {
    Ok(match key {
        PreferenceKey::Shell => PreferenceInfoResponse::Shell(raw.map(|value| ShellType::parse(&value)).transpose()?),
        PreferenceKey::SandboxMode => {
            PreferenceInfoResponse::SandboxMode(raw.map(|value| ExecutionMode::parse(Some(&value))).transpose()?)
        }
        PreferenceKey::SearchProvider => {
            PreferenceInfoResponse::SearchProvider(raw.map(|value| SearchProvider::parse(&value)).transpose()?)
        }
        PreferenceKey::VoiceFilterLevel => {
            PreferenceInfoResponse::VoiceFilterLevel(raw.map(|value| VoiceFilterLevel::parse(&value)).transpose()?)
        }
        PreferenceKey::VoiceDownloadUrl => {
            PreferenceInfoResponse::VoiceDownloadUrl(raw.map(validate_download_url).transpose()?)
        }
        PreferenceKey::AndroidManageStorageEnabled => {
            PreferenceInfoResponse::AndroidManageStorageEnabled(optional_bool(key, raw)?)
        }
        PreferenceKey::AutoReviewEnabled => PreferenceInfoResponse::AutoReviewEnabled(optional_bool(key, raw)?),
        PreferenceKey::AutoReviewModel => PreferenceInfoResponse::AutoReviewModel(parse_model_selection(key, raw)?),
        PreferenceKey::AutoReviewEscalate => PreferenceInfoResponse::AutoReviewEscalate(optional_bool(key, raw)?),
        PreferenceKey::AutoReviewAskUserOnDeny => {
            PreferenceInfoResponse::AutoReviewAskUserOnDeny(optional_bool(key, raw)?)
        }
        PreferenceKey::AutoReviewAskUserOnDenyScopes => PreferenceInfoResponse::AutoReviewAskUserOnDenyScopes(
            raw.map(|value| parse_deny_ask_scopes(&value)).transpose()?,
        ),
        PreferenceKey::AutoReviewAllowRules => PreferenceInfoResponse::AutoReviewAllowRules(raw),
        PreferenceKey::AutoReviewDenyRules => PreferenceInfoResponse::AutoReviewDenyRules(raw),
        PreferenceKey::AutoReviewEnvironment => PreferenceInfoResponse::AutoReviewEnvironment(raw),
        PreferenceKey::ApprovalsTtlMinutes => PreferenceInfoResponse::ApprovalsTtlMinutes(parse_ttl(raw)?),
        PreferenceKey::AuxiliaryModel => PreferenceInfoResponse::AuxiliaryModel(parse_model_selection(key, raw)?),
        PreferenceKey::SubAgentExploreModel => {
            PreferenceInfoResponse::SubAgentExploreModel(parse_model_selection(key, raw)?)
        }
        PreferenceKey::SubAgentAgentModel => {
            PreferenceInfoResponse::SubAgentAgentModel(parse_model_selection(key, raw)?)
        }
        // Free text, read back as stored. A value this build has never heard of
        // is exactly what the override is for.
        PreferenceKey::CodexClientVersion => PreferenceInfoResponse::CodexClientVersion(raw),
        PreferenceKey::GoogleCompatThinkingMode => PreferenceInfoResponse::GoogleCompatThinkingMode(
            raw.map(|value| GoogleCompatThinkingMode::parse(&value)).transpose()?,
        ),
        PreferenceKey::GoogleIncludeThoughtsWhenOff => {
            PreferenceInfoResponse::GoogleIncludeThoughtsWhenOff(optional_bool(key, raw)?)
        }
        PreferenceKey::MediaDefaultImageModelId => PreferenceInfoResponse::MediaDefaultImageModelId(raw),
        PreferenceKey::MediaDefaultVideoModelId => PreferenceInfoResponse::MediaDefaultVideoModelId(raw),
        PreferenceKey::ToolsAnthropicSearchStrategy => PreferenceInfoResponse::ToolsAnthropicSearchStrategy(
            raw.map(|value| parse_anthropic_search_strategy(&value)).transpose()?,
        ),
    })
}

impl PreferenceUpdateRequest {
    fn into_storage(self) -> Result<(PreferenceKey, Option<String>), String> {
        Ok(match self {
            Self::Shell { value } => {
                let value = match value {
                    ShellType::Bash => "bash",
                    ShellType::PowerShell => "powershell",
                    ShellType::Cmd => "cmd",
                };
                (PreferenceKey::Shell, Some(value.into()))
            }
            Self::SandboxMode { value } => {
                let value = match value {
                    ExecutionMode::Off => "off",
                    ExecutionMode::Auto => "auto",
                    ExecutionMode::Container => "container",
                };
                (PreferenceKey::SandboxMode, Some(value.into()))
            }
            Self::SearchProvider { value } => (PreferenceKey::SearchProvider, Some(value.as_str().into())),
            Self::VoiceFilterLevel { value } => (PreferenceKey::VoiceFilterLevel, Some(value.as_str().into())),
            Self::VoiceDownloadUrl { value } => (
                PreferenceKey::VoiceDownloadUrl,
                value.0.map(validate_download_url).transpose()?,
            ),
            Self::AndroidManageStorageEnabled { value } => {
                (PreferenceKey::AndroidManageStorageEnabled, Some(value.to_string()))
            }
            Self::AutoReviewEnabled { value } => (PreferenceKey::AutoReviewEnabled, Some(value.to_string())),
            Self::AutoReviewModel { value } => (
                PreferenceKey::AutoReviewModel,
                encode_model_selection(PreferenceKey::AutoReviewModel, value.0)?,
            ),
            Self::AutoReviewEscalate { value } => (PreferenceKey::AutoReviewEscalate, Some(value.to_string())),
            Self::AutoReviewAskUserOnDeny { value } => {
                (PreferenceKey::AutoReviewAskUserOnDeny, Some(value.to_string()))
            }
            Self::AutoReviewAskUserOnDenyScopes { value } => (
                PreferenceKey::AutoReviewAskUserOnDenyScopes,
                Some(encode_deny_ask_scopes(&value)?),
            ),
            Self::AutoReviewAllowRules { value } => (PreferenceKey::AutoReviewAllowRules, Some(value)),
            Self::AutoReviewDenyRules { value } => (PreferenceKey::AutoReviewDenyRules, Some(value)),
            Self::AutoReviewEnvironment { value } => (PreferenceKey::AutoReviewEnvironment, Some(value)),
            Self::ApprovalsTtlMinutes { value } => {
                validate_ttl(value)?;
                (PreferenceKey::ApprovalsTtlMinutes, Some(value.to_string()))
            }
            Self::AuxiliaryModel { value } => (
                PreferenceKey::AuxiliaryModel,
                encode_model_selection(PreferenceKey::AuxiliaryModel, value.0)?,
            ),
            Self::SubAgentExploreModel { value } => (
                PreferenceKey::SubAgentExploreModel,
                encode_model_selection(PreferenceKey::SubAgentExploreModel, value.0)?,
            ),
            Self::SubAgentAgentModel { value } => (
                PreferenceKey::SubAgentAgentModel,
                encode_model_selection(PreferenceKey::SubAgentAgentModel, value.0)?,
            ),
            // A blank field is "back to the shipped default", which is the row
            // being absent — stored as an empty string it would be a version of
            // `""`, and the resolver would have to guess which was meant.
            Self::CodexClientVersion { value } => (
                PreferenceKey::CodexClientVersion,
                value.0.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()),
            ),
            Self::GoogleCompatThinkingMode { value } => {
                (PreferenceKey::GoogleCompatThinkingMode, Some(value.as_str().into()))
            }
            Self::GoogleIncludeThoughtsWhenOff { value } => {
                (PreferenceKey::GoogleIncludeThoughtsWhenOff, Some(value.to_string()))
            }
            Self::MediaDefaultImageModelId { value } => (
                PreferenceKey::MediaDefaultImageModelId,
                value.0.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()),
            ),
            Self::MediaDefaultVideoModelId { value } => (
                PreferenceKey::MediaDefaultVideoModelId,
                value.0.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()),
            ),
            Self::ToolsAnthropicSearchStrategy { value } => (
                PreferenceKey::ToolsAnthropicSearchStrategy,
                Some(encode_anthropic_search_strategy(value).into()),
            ),
        })
    }
}

#[tauri::command]
pub async fn get_preference(
    app: tauri::AppHandle,
    request: PreferenceReadRequest,
) -> Result<PreferenceInfoResponse, String> {
    let services = app.services();
    let raw = db::sea::ops::preference::get(&services.db, request.key.as_str())
        .await
        .map_err(|e| e.to_string())?;
    decode_preference(request.key, raw)
}

#[tauri::command]
pub async fn set_preference(app: tauri::AppHandle, request: PreferenceUpdateRequest) -> Result<(), String> {
    let (key, value) = request.into_storage()?;
    let services = app.services();
    services
        .db
        .write(async |tx| match value {
            Some(value) => db::sea::ops::preference::set(tx, key.as_str(), &value, now_ms()).await,
            None => db::sea::ops::preference::delete(tx, key.as_str()).await,
        })
        .await
        .map_err(|e| e.to_string())?;
    if matches!(key, PreferenceKey::AutoReviewEnabled | PreferenceKey::AutoReviewModel) {
        refresh_auto_review_ready_flag(&services.db).await;
    }
    Ok(())
}

pub(crate) async fn refresh_auto_review_ready_flag(db: &db::sea::cap::Db) {
    let state = db
        .read(async |tx| {
            let enabled = db::sea::ops::preference::get(tx, "autoreview.enabled").await?;
            let model = db::sea::ops::preference::get(tx, "autoreview.model").await?;
            Ok::<_, meridian_core::db::sea::DbErr>((enabled, model))
        })
        .await;
    if let Ok((enabled, model)) = state {
        let ready_but_off =
            enabled.as_deref() != Some("true") && model.as_deref().is_some_and(|m| !m.trim().is_empty());
        crate::live_updates::set_auto_review_ready_but_off(ready_but_off);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_keys_and_values_are_closed_and_typed() {
        serde_json::from_value::<PreferenceReadRequest>(serde_json::json!({ "key": "shell" })).unwrap();
        assert!(
            serde_json::from_value::<PreferenceReadRequest>(serde_json::json!({ "key": "future.setting" })).is_err()
        );
        assert!(
            serde_json::from_value::<PreferenceReadRequest>(serde_json::json!({ "key": "shell", "legacy": true }))
                .is_err()
        );

        serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
            "key": "sandbox.enabled",
            "value": "container"
        }))
        .unwrap();
        for legacy in ["false", "true", "docker"] {
            assert!(
                serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
                    "key": "sandbox.enabled",
                    "value": legacy
                }))
                .is_err(),
                "legacy sandbox value {legacy:?} must be rejected"
            );
        }
        serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
            "key": "shell",
            "value": "cmd"
        }))
        .unwrap();
        assert!(
            serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
                "key": "shell",
                "value": "bash",
                "legacy": true
            }))
            .is_err()
        );
        for key in [
            "voice.download_url",
            "autoreview.model",
            "auxiliary.model",
            "sub_agent.explore.model",
            "sub_agent.agent.model",
        ] {
            assert!(
                serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({ "key": key })).is_err(),
                "nullable value for {key:?} must still be present explicitly"
            );
        }
        assert!(
            serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
                "key": "future.setting",
                "value": "anything"
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
                "key": "autoreview.enabled",
                "value": "true"
            }))
            .is_err()
        );
        assert!(
            serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
                "key": "approvals.ttl_minutes",
                "value": "30"
            }))
            .is_err()
        );
    }

    #[test]
    fn response_keeps_the_key_and_typed_value_together() {
        let response = decode_preference(PreferenceKey::AndroidManageStorageEnabled, Some("true".into())).unwrap();
        assert_eq!(
            serde_json::to_value(response).unwrap(),
            serde_json::json!({ "key": "android.manage_storage_enabled", "value": true })
        );

        let missing = decode_preference(PreferenceKey::VoiceFilterLevel, None).unwrap();
        assert_eq!(
            serde_json::to_value(missing).unwrap(),
            serde_json::json!({ "key": "voice.filter_level", "value": null })
        );
    }

    #[test]
    fn model_selection_is_structured_at_ipc_and_canonical_in_storage() {
        let request = serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
            "key": "sub_agent.agent.model",
            "value": { "provider_id": "provider-1", "model_id": "qwen:7b" }
        }))
        .unwrap();
        assert_eq!(
            request.into_storage().unwrap(),
            (PreferenceKey::SubAgentAgentModel, Some("provider-1:qwen:7b".into()))
        );

        let response = decode_preference(PreferenceKey::SubAgentAgentModel, Some("provider-1:qwen:7b".into())).unwrap();
        assert_eq!(
            serde_json::to_value(response).unwrap(),
            serde_json::json!({
                "key": "sub_agent.agent.model",
                "value": { "provider_id": "provider-1", "model_id": "qwen:7b" }
            })
        );
    }

    #[test]
    fn malformed_stored_values_fail_instead_of_falling_back() {
        assert!(decode_preference(PreferenceKey::Shell, Some("fish".into())).is_err());
        assert!(decode_preference(PreferenceKey::SandboxMode, Some("docker".into())).is_err());
        assert!(decode_preference(PreferenceKey::AutoReviewEnabled, Some("1".into())).is_err());
        assert!(decode_preference(PreferenceKey::ApprovalsTtlMinutes, Some("030".into())).is_err());
        assert!(decode_preference(PreferenceKey::SubAgentExploreModel, Some(String::new())).is_err());
        assert!(decode_preference(PreferenceKey::VoiceDownloadUrl, Some("not a url".into())).is_err());
    }

    #[test]
    fn google_wire_preferences_are_closed_and_round_trip() {
        let mode = serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
            "key": "google.compat_thinking_mode",
            "value": "reasoning_effort"
        }))
        .unwrap();
        assert_eq!(
            mode.into_storage().unwrap(),
            (PreferenceKey::GoogleCompatThinkingMode, Some("reasoning_effort".into()))
        );
        assert!(
            serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
                "key": "google.compat_thinking_mode",
                "value": "unknown"
            }))
            .is_err()
        );
        assert_eq!(
            serde_json::to_value(
                decode_preference(
                    PreferenceKey::GoogleCompatThinkingMode,
                    Some("google_thinking_config".into())
                )
                .unwrap()
            )
            .unwrap(),
            serde_json::json!({ "key": "google.compat_thinking_mode", "value": "google_thinking_config" })
        );
        assert!(decode_preference(PreferenceKey::GoogleCompatThinkingMode, Some("bad".into())).is_err());

        let include_off = serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
            "key": "google.include_thoughts_when_off",
            "value": true
        }))
        .unwrap();
        assert_eq!(
            include_off.into_storage().unwrap(),
            (PreferenceKey::GoogleIncludeThoughtsWhenOff, Some("true".into()))
        );
        assert_eq!(
            serde_json::to_value(
                decode_preference(PreferenceKey::GoogleIncludeThoughtsWhenOff, Some("false".into())).unwrap()
            )
            .unwrap(),
            serde_json::json!({ "key": "google.include_thoughts_when_off", "value": false })
        );

        let search = serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
            "key": "tools.anthropic_search_strategy",
            "value": "client_tool_reference"
        }))
        .unwrap();
        assert_eq!(
            search.into_storage().unwrap(),
            (
                PreferenceKey::ToolsAnthropicSearchStrategy,
                Some("client_tool_reference".into())
            )
        );
        assert!(
            serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
                "key": "tools.anthropic_search_strategy",
                "value": "bogus"
            }))
            .is_err()
        );
        assert_eq!(
            serde_json::to_value(
                decode_preference(PreferenceKey::ToolsAnthropicSearchStrategy, Some("server_regex".into())).unwrap()
            )
            .unwrap(),
            serde_json::json!({ "key": "tools.anthropic_search_strategy", "value": "server_regex" })
        );
        assert!(decode_preference(PreferenceKey::ToolsAnthropicSearchStrategy, Some("bad".into())).is_err());

        let ask_on_deny = serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
            "key": "autoreview.ask_user_on_deny",
            "value": true
        }))
        .unwrap();
        assert_eq!(
            ask_on_deny.into_storage().unwrap(),
            (PreferenceKey::AutoReviewAskUserOnDeny, Some("true".into()))
        );
        assert!(decode_preference(PreferenceKey::AutoReviewAskUserOnDeny, Some("yes".into())).is_err());

        let scopes = serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
            "key": "autoreview.ask_user_on_deny_scopes",
            "value": ["computer_use", "phone_use", "computer_use"]
        }))
        .unwrap();
        assert_eq!(
            scopes.into_storage().unwrap(),
            (
                PreferenceKey::AutoReviewAskUserOnDenyScopes,
                Some(r#"["computer_use","phone_use"]"#.into())
            )
        );
        assert!(
            serde_json::from_value::<PreferenceUpdateRequest>(serde_json::json!({
                "key": "autoreview.ask_user_on_deny_scopes",
                "value": ["bogus"]
            }))
            .is_err()
        );
        assert_eq!(
            serde_json::to_value(
                decode_preference(
                    PreferenceKey::AutoReviewAskUserOnDenyScopes,
                    Some(r#"["chat","phone_use"]"#.into())
                )
                .unwrap()
            )
            .unwrap(),
            serde_json::json!({
                "key": "autoreview.ask_user_on_deny_scopes",
                "value": ["chat", "phone_use"]
            })
        );
        assert!(decode_preference(PreferenceKey::AutoReviewAskUserOnDenyScopes, Some("bad".into())).is_err());
    }
}
