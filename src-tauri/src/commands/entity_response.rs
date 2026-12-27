//! Stable IPC response shapes for database-backed entities.
//!
//! Database rows deliberately stop at the command boundary.  Keep these field
//! lists explicit: adding a column to a persistence row must not silently expand
//! the desktop or remote API.

use meridian_core::db::entity::memory::{DeletedBy, MemoryScope, MemoryType, Origin, Visibility};
use meridian_core::db::entity::skill::SkillSource;
use meridian_core::db::entity::{
    assistant, conversation, custom_tool, journal_version, mcp_server, memory, memory_subject, model_config,
    model_profile, project, provider, queued_prompt, skill, todo_item, todo_list,
};
use meridian_core::db::sea::ops::todo::TodoListView;
use meridian_core::db::types::Json;
use std::collections::BTreeMap;

/// The complete set of first-party conversation kinds exposed over IPC.
///
/// Persistence remains nullable because ordinary conversations have no kind.
/// A present value is parsed here rather than copied through as a string, so a
/// corrupt or newer database value cannot silently become part of the public
/// contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ConversationAgentKind {
    Explore,
    Agent,
    Acp,
    RemoteAgent,
    PlanReview,
    ImplReview,
}

impl ConversationAgentKind {
    pub(crate) fn parse(value: &str) -> Result<Self, String> {
        match value {
            "explore" => Ok(Self::Explore),
            "agent" => Ok(Self::Agent),
            "acp" => Ok(Self::Acp),
            "remote_agent" => Ok(Self::RemoteAgent),
            "plan_review" => Ok(Self::PlanReview),
            "impl_review" => Ok(Self::ImplReview),
            _ => Err(format!("unknown conversation agent kind `{value}`")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JournalOperation {
    Write,
    Edit,
    Patch,
    Delete,
    RenameFrom,
    RenameTo,
    CommandObserved,
    External,
    Rewind,
}

impl From<journal_version::VersionOp> for JournalOperation {
    fn from(value: journal_version::VersionOp) -> Self {
        use journal_version::VersionOp;
        match value {
            VersionOp::Write => Self::Write,
            VersionOp::Edit => Self::Edit,
            VersionOp::Patch => Self::Patch,
            VersionOp::Delete => Self::Delete,
            VersionOp::RenameFrom => Self::RenameFrom,
            VersionOp::RenameTo => Self::RenameTo,
            VersionOp::CommandObserved => Self::CommandObserved,
            VersionOp::External => Self::External,
            VersionOp::Rewind => Self::Rewind,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JournalSource {
    Native,
    Hosted,
    Inferred,
    External,
    Rewind,
}

impl From<journal_version::VersionSource> for JournalSource {
    fn from(value: journal_version::VersionSource) -> Self {
        use journal_version::VersionSource;
        match value {
            VersionSource::Native => Self::Native,
            VersionSource::Hosted => Self::Hosted,
            VersionSource::Inferred => Self::Inferred,
            VersionSource::External => Self::External,
            VersionSource::Rewind => Self::Rewind,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
enum OverrideField<T> {
    #[default]
    Unset,
    Set(T),
}

impl<T> OverrideField<T> {
    fn is_unset(&self) -> bool {
        matches!(self, Self::Unset)
    }
}

impl<'de, T> serde::Deserialize<'de> for OverrideField<T>
where
    T: serde::Deserialize<'de>,
{
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        T::deserialize(deserializer).map(Self::Set)
    }
}

impl<T> serde::Serialize for OverrideField<T>
where
    T: serde::Serialize,
{
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        match self {
            Self::Set(value) => value.serialize(serializer),
            Self::Unset => Err(serde::ser::Error::custom("unset override field was not skipped")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum CapabilityEffort {
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum CapabilityVerbosity {
    Low,
    Medium,
    High,
}

/// The closed first-party object carried by `model_configs.capability_overrides`.
///
/// `OverrideField` preserves the distinction between an omitted patch member
/// and an explicitly-null nullable member. It also makes `null` invalid for
/// boolean and enum fields instead of letting `Option<T>` reinterpret it as an
/// omitted override.
#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct ProviderCapabilityOverrides {
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    supports_tools: OverrideField<bool>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    supports_streaming_tools: OverrideField<bool>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    supports_thinking: OverrideField<bool>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    supports_thinking_off: OverrideField<bool>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    readable_mime_types: OverrideField<Vec<meridian_core::files::ReadableMime>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    supports_temperature: OverrideField<bool>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    supports_top_p: OverrideField<bool>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    supports_fast: OverrideField<bool>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    fast_mode_headers: OverrideField<std::collections::BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    interleaved_reasoning_field: OverrideField<Option<meridian_core::provider::InterleavedReasoningField>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    supports_verbosity: OverrideField<bool>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    thinking_style: OverrideField<meridian_core::provider::ThinkingStyle>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    supported_efforts: OverrideField<Vec<CapabilityEffort>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    server_tools: OverrideField<Vec<meridian_core::provider::ServerToolKind>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    supports_remote_compaction: OverrideField<bool>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    responses_lite: OverrideField<bool>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    default_effort: OverrideField<Option<CapabilityEffort>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    default_verbosity: OverrideField<Option<CapabilityVerbosity>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    max_context_tokens: OverrideField<Option<u32>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    max_output_tokens: OverrideField<Option<u32>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    max_temperature: OverrideField<Option<f32>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    supported_cache_ttls: OverrideField<Vec<meridian_core::provider::PromptCacheTtl>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    default_cache_ttl: OverrideField<Option<meridian_core::provider::PromptCacheTtl>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    default_cache_ttl_secs: OverrideField<Option<u32>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    deferred_tool_mode: OverrideField<meridian_core::provider::DeferredToolMode>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    image_token_estimate: OverrideField<Option<u32>>,
    #[serde(skip_serializing_if = "OverrideField::is_unset")]
    file_token_estimate: OverrideField<Option<u32>>,
}

impl ProviderCapabilityOverrides {
    pub fn from_core(
        value: &meridian_core::provider::capabilities::ProviderCapabilityOverrides,
    ) -> Result<Self, String> {
        let raw = value.to_storage_json()?;
        Self::from_storage_json(&raw)
    }

    pub fn from_storage_json(raw: &str) -> Result<Self, String> {
        let value: Self = serde_json::from_str(raw)
            .map_err(|error| format!("invalid persisted model_config.capability_overrides: {error}"))?;
        value.storage_json()?;
        Ok(value)
    }

    pub fn storage_json(&self) -> Result<String, String> {
        let raw = serde_json::to_string(self)
            .map_err(|error| format!("cannot encode model_config.capability_overrides: {error}"))?;
        meridian_core::provider::capabilities::validate_overrides(Some(&raw))?;
        Ok(raw)
    }
}

pub(crate) fn validate_model_server_tools(tools: &[meridian_core::provider::ServerToolKind]) -> Result<(), String> {
    let unique: std::collections::BTreeSet<meridian_core::provider::ServerToolKind> = tools.iter().copied().collect();
    if unique.len() != tools.len() {
        return Err("server_tools cannot contain duplicate names".into());
    }
    Ok(())
}

fn parse_model_server_tools(raw: &str) -> Result<Vec<meridian_core::provider::ServerToolKind>, String> {
    let tools: Vec<meridian_core::provider::ServerToolKind> =
        serde_json::from_str(raw).map_err(|error| format!("invalid persisted model_config.server_tools: {error}"))?;
    validate_model_server_tools(&tools)?;
    Ok(tools)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct AssistantInfoResponse {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub avatar: Option<String>,
    pub system_prompt: String,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub temperature: Option<f32>,
    pub top_p: Option<f32>,
    pub max_tokens: Option<i32>,
    pub is_default: bool,
    pub sort_order: i32,
    pub created_at: i64,
    pub updated_at: i64,
    pub context_limit: i32,
    pub compact_keep_recent_tokens: i32,
    pub enabled_tools: Option<Vec<String>>,
    pub thinking_enabled: bool,
    pub thinking_budget: Option<i32>,
    pub auto_compact_enabled: bool,
    pub cache_ttl: Option<meridian_core::provider::PromptCacheTtl>,
    pub cache_expiry_policy: meridian_core::agent::cache_warmer::CacheExpiryPolicy,
    pub cache_max_warm_count: i32,
    pub cache_compact_min_tokens: i32,
    pub logical_model_id: Option<String>,
    pub deployment_id: Option<String>,
}

impl From<assistant::Model> for AssistantInfoResponse {
    fn from(row: assistant::Model) -> Self {
        Self {
            id: row.id,
            name: row.name,
            description: row.description,
            avatar: row.avatar,
            system_prompt: row.system_prompt,
            provider_id: row.provider_id,
            model_id: row.model_id,
            temperature: row.temperature,
            top_p: row.top_p,
            max_tokens: row.max_tokens,
            is_default: row.is_default.get(),
            sort_order: row.sort_order,
            created_at: row.created_at,
            updated_at: row.updated_at,
            context_limit: row.context_limit,
            compact_keep_recent_tokens: row.compact_keep_recent_tokens,
            enabled_tools: row.enabled_tools.map(Json::into_inner),
            thinking_enabled: row.thinking_enabled.get(),
            thinking_budget: row.thinking_budget,
            auto_compact_enabled: row.auto_compact_enabled.get(),
            cache_ttl: row.cache_ttl,
            cache_expiry_policy: row.cache_expiry_policy,
            cache_max_warm_count: row.cache_max_warm_count,
            cache_compact_min_tokens: row.cache_compact_min_tokens,
            logical_model_id: row.logical_model_id,
            deployment_id: row.deployment_id,
        }
    }
}

pub type AssistantListResponse = Vec<AssistantInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct ConversationInfoResponse {
    pub id: String,
    pub title: Option<String>,
    pub assistant_id: Option<String>,
    pub is_pinned: bool,
    pub is_archived: bool,
    pub message_count: i32,
    pub created_at: i64,
    pub updated_at: i64,
    pub project_id: Option<String>,
    pub thinking_level: Option<meridian_core::provider::capabilities::StoredThinkingLevel>,
    pub fast_mode: bool,
    pub mode: Option<meridian_core::agent::modes::ChatMode>,
    pub head_message_id: Option<String>,
    pub accept_edits: bool,
    pub parent_conversation_id: Option<String>,
    pub spawned_by_message_id: Option<String>,
    pub spawned_by_call_id: Option<String>,
    pub spawned_turn_id: Option<String>,
    pub agent_kind: Option<ConversationAgentKind>,
    pub agent_provider_id: Option<String>,
    pub agent_model_id: Option<String>,
    pub logical_model_id: Option<String>,
    pub deployment_id: Option<String>,
}

impl TryFrom<conversation::Model> for ConversationInfoResponse {
    type Error = String;

    fn try_from(row: conversation::Model) -> Result<Self, Self::Error> {
        let thinking_level = row
            .thinking_level
            .as_deref()
            .map(meridian_core::provider::capabilities::StoredThinkingLevel::parse)
            .transpose()?;
        let mode = row
            .mode
            .as_deref()
            .map(meridian_core::agent::modes::ChatMode::parse)
            .transpose()?;
        let agent_kind = row
            .agent_kind
            .as_deref()
            .map(ConversationAgentKind::parse)
            .transpose()?;
        // The flags were held to 0/1 at the read.
        let is_pinned = row.is_pinned.get();
        let is_archived = row.is_archived.get();
        let fast_mode = row.fast_mode.get();
        let accept_edits = row.accept_edits.get();
        Ok(Self {
            id: row.id,
            title: row.title,
            assistant_id: row.assistant_id,
            is_pinned,
            is_archived,
            message_count: row.message_count,
            created_at: row.created_at,
            updated_at: row.updated_at,
            project_id: row.project_id,
            thinking_level,
            fast_mode,
            mode,
            head_message_id: row.head_message_id,
            accept_edits,
            parent_conversation_id: row.parent_conversation_id,
            spawned_by_message_id: row.spawned_by_message_id,
            spawned_by_call_id: row.spawned_by_call_id,
            spawned_turn_id: row.spawned_turn_id,
            agent_kind,
            agent_provider_id: row.agent_provider_id,
            agent_model_id: row.agent_model_id,
            logical_model_id: row.logical_model_id,
            deployment_id: row.deployment_id,
        })
    }
}

pub type ConversationListResponse = Vec<ConversationInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct JournalVersionInfoResponse {
    pub id: String,
    pub file_id: String,
    pub seq: i64,
    pub op: JournalOperation,
    pub observed_old_sha: Option<String>,
    pub new_sha: Option<String>,
    pub source: JournalSource,
    pub conversation_id: Option<String>,
    pub turn_id: Option<String>,
    pub project_id: Option<String>,
    pub origin: Option<meridian_core::turn::TurnOrigin>,
    pub model_id: Option<String>,
    pub tool_name: Option<String>,
    pub moved_from_version_id: Option<String>,
    pub created_at: i64,
}

impl TryFrom<journal_version::Model> for JournalVersionInfoResponse {
    type Error = String;

    fn try_from(row: journal_version::Model) -> Result<Self, Self::Error> {
        let op = JournalOperation::from(row.op);
        let source = JournalSource::from(row.source);
        let origin = row
            .origin
            .as_deref()
            .map(meridian_core::turn::TurnOrigin::parse)
            .transpose()?;
        Ok(Self {
            id: row.id,
            file_id: row.file_id,
            seq: row.seq,
            op,
            observed_old_sha: row.observed_old_sha,
            new_sha: row.new_sha,
            source,
            conversation_id: row.conversation_id,
            turn_id: row.turn_id,
            project_id: row.project_id,
            origin,
            model_id: row.model_id,
            tool_name: row.tool_name,
            moved_from_version_id: row.moved_from_version_id,
            created_at: row.created_at,
        })
    }
}

pub type JournalVersionListResponse = Vec<JournalVersionInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct McpToolPolicyOverrideResponse {
    pub scope: Option<meridian_core::agent::hooks::ToolScope>,
    pub loading: Option<meridian_core::agent::hooks::ToolLoading>,
    pub approval: Option<meridian_core::agent::hooks::ToolApprovalPolicy>,
}

impl From<meridian_core::mcp::policy::McpToolPolicyOverride> for McpToolPolicyOverrideResponse {
    fn from(value: meridian_core::mcp::policy::McpToolPolicyOverride) -> Self {
        Self {
            scope: value.scope,
            loading: value.loading,
            approval: value.approval,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct McpServerInfoResponse {
    pub id: String,
    pub name: String,
    pub transport_type: meridian_core::db::entity::mcp_server::McpTransport,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub env: Option<BTreeMap<String, String>>,
    pub url: Option<String>,
    pub is_enabled: bool,
    pub default_policy: Option<McpToolPolicyOverrideResponse>,
    pub tool_policies: Option<BTreeMap<String, McpToolPolicyOverrideResponse>>,
    pub approved_always_tools: Option<Vec<String>>,
    pub sort_order: i32,
    pub created_at: i64,
    pub updated_at: i64,
    pub headers: Option<BTreeMap<String, String>>,
}

impl From<mcp_server::Model> for McpServerInfoResponse {
    fn from(row: mcp_server::Model) -> Self {
        Self {
            id: row.id,
            name: row.name,
            transport_type: row.transport_type,
            command: row.command,
            args: row.args.map(Json::into_inner),
            env: row.env.map(Json::into_inner),
            url: row.url,
            is_enabled: row.is_enabled.get(),
            default_policy: row.default_policy_json.map(|j| j.into_inner().into()),
            tool_policies: row
                .tool_policies_json
                .map(|j| j.into_inner().into_iter().map(|(k, v)| (k, v.into())).collect()),
            approved_always_tools: row.approved_always_tools_json.map(Json::into_inner),
            sort_order: row.sort_order,
            created_at: row.created_at,
            updated_at: row.updated_at,
            headers: row.headers.map(Json::into_inner),
        }
    }
}

pub type McpServerListResponse = Vec<McpServerInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct MemoryInfoResponse {
    pub id: String,
    pub scope_type: MemoryScope,
    pub scope_id: String,
    pub key: String,
    pub content: String,
    pub memory_type: MemoryType,
    pub subject_scope_id: Option<String>,
    pub origin: Origin,
    pub visibility: Visibility,
    pub source_session_id: Option<String>,
    pub deleted_at: Option<i64>,
    pub deleted_by: Option<DeletedBy>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl From<memory::Model> for MemoryInfoResponse {
    fn from(row: memory::Model) -> Self {
        Self {
            id: row.id,
            scope_type: row.scope_type,
            scope_id: row.scope_id,
            key: row.key,
            content: row.content,
            memory_type: row.memory_type,
            subject_scope_id: row.subject_scope_id,
            origin: row.origin,
            visibility: row.visibility,
            source_session_id: row.source_session_id,
            deleted_at: row.deleted_at,
            deleted_by: row.deleted_by,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

pub type MemoryListResponse = Vec<MemoryInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct MemorySubjectInfoResponse {
    pub scope_id: String,
    pub display_name: Option<String>,
    pub last_seen_at: i64,
    pub created_at: i64,
    pub is_protected: bool,
    pub is_pinned: bool,
    pub opted_out: bool,
}

impl From<memory_subject::Model> for MemorySubjectInfoResponse {
    fn from(row: memory_subject::Model) -> Self {
        Self {
            scope_id: row.scope_id,
            display_name: row.display_name,
            last_seen_at: row.last_seen_at,
            created_at: row.created_at,
            is_protected: row.is_protected.get(),
            is_pinned: row.is_pinned.get(),
            opted_out: row.opted_out.get(),
        }
    }
}

pub type MemorySubjectListResponse = Vec<MemorySubjectInfoResponse>;

/// What a model is, independent of who serves it.
///
/// One of these is shared by every provider that reaches the same model, which
/// is why the count travels with it: an editor changing a window shared by
/// three providers should say so before it is changed.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelProfileInfoResponse {
    pub id: String,
    pub name: String,
    pub canonical_id: Option<String>,
    pub capability_domain: meridian_core::provider::CapabilityDomain,
    pub family: Option<String>,
    pub icon: Option<String>,
    pub routing_policy: meridian_core::provider::RoutingPolicy,
    pub is_archived: bool,
    pub context_window: i32,
    pub compact_threshold: i32,
    pub max_output_tokens: Option<i32>,
    pub input_price: Option<meridian_core::decimal::Decimal>,
    pub output_price: Option<meridian_core::decimal::Decimal>,
    pub cache_read_price: Option<meridian_core::decimal::Decimal>,
    pub cache_write_price: Option<meridian_core::decimal::Decimal>,
    pub cache_write_1h_price: Option<meridian_core::decimal::Decimal>,
    pub cache_ttl: Option<meridian_core::provider::PromptCacheTtl>,
    pub pricing_tiers: Vec<meridian_core::agent::pricing::PriceTier>,
    pub derived_capabilities: Option<ProviderCapabilityOverrides>,
    pub capability_source: Option<model_profile::CapabilitySource>,
    pub capability_overrides: Option<ProviderCapabilityOverrides>,
    /// How many provider deployments point at this logical model (0 is valid:
    /// logical models persist independently of providers).
    pub model_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

impl ModelProfileInfoResponse {
    pub fn from_row(row: model_profile::Model, model_count: i64) -> Result<Self, String> {
        let pricing_tiers = meridian_core::agent::pricing::parse_tiers(row.pricing_tiers.as_deref())
            .map_err(|error| error.to_string())?;
        let derived_capabilities = row
            .derived_capabilities
            .as_deref()
            .map(ProviderCapabilityOverrides::from_storage_json)
            .transpose()?;
        let capability_overrides = row
            .capability_overrides
            .as_deref()
            .map(ProviderCapabilityOverrides::from_storage_json)
            .transpose()?;
        Ok(Self {
            id: row.id,
            name: row.name,
            canonical_id: row.canonical_id,
            capability_domain: row.capability_domain,
            family: row.family,
            icon: row.icon,
            routing_policy: row.routing_policy,
            is_archived: row.is_archived.get(),
            context_window: row.context_window,
            compact_threshold: row.compact_threshold,
            max_output_tokens: row.max_output_tokens,
            input_price: row.input_price,
            output_price: row.output_price,
            cache_read_price: row.cache_read_price,
            cache_write_price: row.cache_write_price,
            cache_write_1h_price: row.cache_write_1h_price,
            cache_ttl: row.cache_ttl,
            pricing_tiers,
            derived_capabilities,
            capability_source: row.capability_source,
            capability_overrides,
            model_count,
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
    }
}

pub type ModelProfileListResponse = Vec<ModelProfileInfoResponse>;

/// The rates that actually apply to this model through this provider.
///
/// Computed by `agent::model_config::effective`, never by the client: which
/// side of the override switch a price comes from is one rule, and a second
/// copy of it in TypeScript would be a second answer to "what does this cost".
#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelPricingInfoResponse {
    pub input_price: Option<meridian_core::decimal::Decimal>,
    pub output_price: Option<meridian_core::decimal::Decimal>,
    pub cache_read_price: Option<meridian_core::decimal::Decimal>,
    pub cache_write_price: Option<meridian_core::decimal::Decimal>,
    pub cache_write_1h_price: Option<meridian_core::decimal::Decimal>,
    pub pricing_tiers: Vec<meridian_core::agent::pricing::PriceTier>,
    pub server_tool_price: Option<meridian_core::decimal::Decimal>,
}

/// One provider's door to a model.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelConfigInfoResponse {
    pub id: String,
    pub provider_id: String,
    /// What this provider calls the model on the wire, which is rarely what a
    /// person calls it — see `profile.name`.
    pub model_id: String,
    pub profile: ModelProfileInfoResponse,
    pub protocol_override: Option<String>,
    pub is_enabled: bool,
    pub priority: i32,
    pub capability_overrides: Option<ProviderCapabilityOverrides>,
    /// Whether the price fields below are read at all.
    pub overrides_pricing: bool,
    pub input_price: Option<meridian_core::decimal::Decimal>,
    pub output_price: Option<meridian_core::decimal::Decimal>,
    pub cache_read_price: Option<meridian_core::decimal::Decimal>,
    pub cache_write_price: Option<meridian_core::decimal::Decimal>,
    pub cache_write_1h_price: Option<meridian_core::decimal::Decimal>,
    pub pricing_tiers: Vec<meridian_core::agent::pricing::PriceTier>,
    pub server_tools: Option<Vec<meridian_core::provider::ServerToolKind>>,
    pub server_tool_price: Option<meridian_core::decimal::Decimal>,
    pub effective_pricing: ModelPricingInfoResponse,
    pub created_at: i64,
    pub updated_at: i64,
}

impl ModelConfigInfoResponse {
    pub fn from_rows(
        row: model_config::Model,
        profile: model_profile::Model,
        model_count: i64,
    ) -> Result<Self, String> {
        let resolved = meridian_core::agent::model_config::effective(&row, &profile);
        let effective_pricing = ModelPricingInfoResponse {
            input_price: resolved.input_price,
            output_price: resolved.output_price,
            cache_read_price: resolved.cache_read_price,
            cache_write_price: resolved.cache_write_price,
            cache_write_1h_price: resolved.cache_write_1h_price,
            pricing_tiers: meridian_core::agent::pricing::parse_tiers(resolved.pricing_tiers.as_deref())
                .map_err(|error| error.to_string())?,
            server_tool_price: resolved.server_tool_price,
        };
        let pricing_tiers = meridian_core::agent::pricing::parse_tiers(row.pricing_tiers.as_deref())
            .map_err(|error| error.to_string())?;
        let server_tools = row.server_tools.as_deref().map(parse_model_server_tools).transpose()?;
        let capability_overrides = row
            .capability_overrides
            .as_deref()
            .map(ProviderCapabilityOverrides::from_storage_json)
            .transpose()?;
        Ok(Self {
            id: row.id,
            provider_id: row.provider_id,
            model_id: row.model_id,
            profile: ModelProfileInfoResponse::from_row(profile, model_count)?,
            protocol_override: row.protocol_override,
            is_enabled: row.is_enabled.get(),
            priority: row.priority,
            capability_overrides,
            overrides_pricing: row.overrides_pricing.get(),
            input_price: row.input_price,
            output_price: row.output_price,
            cache_read_price: row.cache_read_price,
            cache_write_price: row.cache_write_price,
            cache_write_1h_price: row.cache_write_1h_price,
            pricing_tiers,
            server_tools,
            server_tool_price: row.server_tool_price,
            effective_pricing,
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
    }
}

pub type ModelConfigListResponse = Vec<ModelConfigInfoResponse>;

/// One provider channel serving a logical model, enriched with provider metadata
/// and official-protocol compliance verdict for dual-perspective management UI.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ModelDeploymentInfoResponse {
    pub id: String,
    pub provider_id: String,
    pub provider_name: String,
    pub provider_icon: Option<String>,
    pub provider_catalog_id: Option<String>,
    pub provider_enabled: bool,
    pub model_id: String,
    pub profile_id: String,
    pub effective_protocol: String,
    pub protocol_override: Option<String>,
    pub compliance: meridian_core::provider::ProtocolCompliance,
    pub is_enabled: bool,
    pub priority: i32,
    pub overrides_pricing: bool,
    pub effective_pricing: ModelPricingInfoResponse,
    pub capability_overrides: Option<ProviderCapabilityOverrides>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// First-class logical model alongside every provider deployment that serves it.
#[derive(Debug, Clone, serde::Serialize)]
pub struct LogicalModelInfoResponse {
    pub profile: ModelProfileInfoResponse,
    pub deployments: Vec<ModelDeploymentInfoResponse>,
}

pub type LogicalModelListResponse = Vec<LogicalModelInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProjectInfoResponse {
    pub id: String,
    pub name: String,
    pub path: Option<String>,
    pub source_type: project::ProjectSource,
    pub source_id: Option<String>,
    pub channel_kind: Option<String>,
    pub assistant_id: Option<String>,
    pub description: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl From<project::Model> for ProjectInfoResponse {
    fn from(row: project::Model) -> Self {
        Self {
            id: row.id,
            name: row.name,
            path: row.path,
            source_type: row.source_type,
            source_id: row.source_id,
            channel_kind: row.channel_kind,
            assistant_id: row.assistant_id,
            description: row.description,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

pub type ProjectListResponse = Vec<ProjectInfoResponse>;

/// An agent board card, as the board draws it.
#[derive(Debug, Clone, serde::Serialize)]
pub struct BoardTaskInfoResponse {
    pub id: String,
    pub project_id: String,
    pub conversation_id: Option<String>,
    pub source: meridian_core::db::entity::board_task::BoardSource,
    pub title: String,
    pub request: Option<String>,
    pub stage: meridian_core::db::entity::board_task::BoardStage,
    pub position: i32,
    pub agent_kind: Option<meridian_core::db::entity::board_task::BoardAgentKind>,
    pub acp_agent_id: Option<String>,
    pub worktree_path: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub worktree_removed_at: Option<i64>,
}

impl From<meridian_core::db::entity::board_task::Model> for BoardTaskInfoResponse {
    fn from(row: meridian_core::db::entity::board_task::Model) -> Self {
        Self {
            id: row.id,
            project_id: row.project_id,
            conversation_id: row.conversation_id,
            source: row.source,
            title: row.title,
            request: row.request,
            stage: row.stage,
            position: row.position,
            agent_kind: row.agent_kind,
            acp_agent_id: row.acp_agent_id,
            worktree_path: row.worktree_path,
            created_at: row.created_at,
            updated_at: row.updated_at,
            worktree_removed_at: row.worktree_removed_at,
        }
    }
}

pub type BoardTaskListResponse = Vec<BoardTaskInfoResponse>;

/// One review track attached beneath a Kanban card (`board_task_reviews`).
#[derive(Debug, Clone, serde::Serialize)]
pub struct BoardTaskReviewInfoResponse {
    pub id: String,
    pub task_id: String,
    pub conversation_id: String,
    pub kind: meridian_core::db::entity::board_task_review::BoardReviewKind,
    pub generation: i32,
    pub status: meridian_core::db::entity::board_task_review::BoardReviewStatus,
    pub agent_kind: meridian_core::db::entity::board_task::BoardAgentKind,
    pub acp_agent_id: Option<String>,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub worktree_path: String,
    pub mutation_worktree_path: Option<String>,
    pub summary: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl From<meridian_core::db::entity::board_task_review::Model> for BoardTaskReviewInfoResponse {
    fn from(row: meridian_core::db::entity::board_task_review::Model) -> Self {
        Self {
            id: row.id,
            task_id: row.task_id,
            conversation_id: row.conversation_id,
            kind: row.kind,
            generation: row.generation,
            status: row.status,
            agent_kind: row.agent_kind,
            acp_agent_id: row.acp_agent_id,
            provider_id: row.provider_id,
            model_id: row.model_id,
            worktree_path: row.worktree_path,
            mutation_worktree_path: row.mutation_worktree_path,
            summary: row.summary,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

pub type BoardTaskReviewListResponse = Vec<BoardTaskReviewInfoResponse>;

/// Resolved runner profile for one review mode (`pair` or `final_gate`).
#[derive(Debug, Clone, serde::Serialize)]
pub struct BoardReviewRunnerInfoResponse {
    pub agent_kind: meridian_core::db::entity::board_task::BoardAgentKind,
    pub acp_agent_id: Option<String>,
    pub provider_id: Option<String>,
    pub model: Option<String>,
}

impl From<meridian_core::db::sea::ops::board_task_review::EffectiveReviewRunner> for BoardReviewRunnerInfoResponse {
    fn from(runner: meridian_core::db::sea::ops::board_task_review::EffectiveReviewRunner) -> Self {
        Self {
            agent_kind: runner.agent_kind,
            acp_agent_id: runner.acp_agent_id,
            provider_id: runner.provider_id,
            model: runner.model,
        }
    }
}

/// Raw stored row in `board_review_configs` (either global default or a
/// specific project override).
#[derive(Debug, Clone, serde::Serialize)]
pub struct BoardReviewConfigRowInfoResponse {
    pub id: String,
    pub project_id: Option<String>,
    pub pair_agent_kind: Option<meridian_core::db::entity::board_task::BoardAgentKind>,
    pub pair_acp_agent_id: Option<String>,
    pub pair_provider_id: Option<String>,
    pub pair_model: Option<String>,
    pub final_agent_kind: Option<meridian_core::db::entity::board_task::BoardAgentKind>,
    pub final_acp_agent_id: Option<String>,
    pub final_provider_id: Option<String>,
    pub final_model: Option<String>,
    pub lark_notify_enabled: bool,
    pub lark_notify_receive_id: Option<String>,
    pub lark_notify_after_secs: i32,
    pub updated_at: i64,
}

impl From<meridian_core::db::entity::board_review_config::Model> for BoardReviewConfigRowInfoResponse {
    fn from(row: meridian_core::db::entity::board_review_config::Model) -> Self {
        Self {
            id: row.id,
            project_id: row.project_id,
            pair_agent_kind: row.pair_agent_kind,
            pair_acp_agent_id: row.pair_acp_agent_id,
            pair_provider_id: row.pair_provider_id,
            pair_model: row.pair_model,
            final_agent_kind: row.final_agent_kind,
            final_acp_agent_id: row.final_acp_agent_id,
            final_provider_id: row.final_provider_id,
            final_model: row.final_model,
            lark_notify_enabled: row.lark_notify_enabled.get(),
            lark_notify_receive_id: row.lark_notify_receive_id,
            lark_notify_after_secs: row.lark_notify_after_secs,
            updated_at: row.updated_at,
        }
    }
}

/// Review configuration view returned for either global (`project_id = null`)
/// or a specific project (with its own override row, if any, plus the merged
/// effective values).
#[derive(Debug, Clone, serde::Serialize)]
pub struct BoardReviewConfigInfoResponse {
    pub project_id: Option<String>,
    pub has_override: bool,
    pub own: Option<BoardReviewConfigRowInfoResponse>,
    pub pair: BoardReviewRunnerInfoResponse,
    pub final_gate: BoardReviewRunnerInfoResponse,
    pub lark_notify_enabled: bool,
    pub lark_notify_receive_id: Option<String>,
    pub lark_notify_after_secs: i32,
}

/// Active lease lock held by a Kanban conversation in a project.
#[derive(Debug, Clone, serde::Serialize)]
pub struct BoardLockInfoResponse {
    pub project_id: String,
    pub name: String,
    pub holder_conversation_id: String,
    pub acquired_at_ms: i64,
    pub expires_at_ms: i64,
}

#[cfg(not(target_os = "android"))]
impl From<meridian_core::board_locks::BoardLockInfo> for BoardLockInfoResponse {
    fn from(lock: meridian_core::board_locks::BoardLockInfo) -> Self {
        Self {
            project_id: lock.project_id,
            name: lock.name,
            holder_conversation_id: lock.holder_conversation_id,
            acquired_at_ms: lock.acquired_at,
            expires_at_ms: lock.expires_at,
        }
    }
}

pub type BoardLockListResponse = Vec<BoardLockInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProviderInfoResponse {
    pub id: String,
    pub name: String,
    pub provider_type: meridian_core::provider::registry::ProviderType,
    pub base_url: String,
    pub is_enabled: bool,
    pub sort_order: i32,
    pub created_at: i64,
    pub updated_at: i64,
    pub api_format: meridian_core::provider::registry::ApiFormat,
    pub catalog_id: Option<String>,
    pub credential_kind: meridian_core::provider::registry::CredentialKind,
    pub transport_profile: meridian_core::provider::registry::TransportProfile,
    /// Which logo to draw, or `None` to derive one from `catalog_id`.
    ///
    /// Free text rather than an enum, and the one field on this response that
    /// is: the value names a mark in a third-party icon set that gains and
    /// loses entries between releases, so a closed set here would refuse a row
    /// the user configured under a later version of it. Nothing but the
    /// renderer reads it, and a name the set does not know draws a generic
    /// mark — the cost of being wrong is one wrong logo.
    pub icon: Option<String>,
    /// Whether this row's requests are shaped exactly the way Codex shapes its
    /// own — see migration 63. Meaningful only where `api_format` is
    /// `responses`; the settings page offers it nowhere else.
    pub codex_request_shape: bool,
    pub local_backend: Option<meridian_core::provider::registry::LocalInferenceBackend>,
    pub capability_domain: meridian_core::provider::CapabilityDomain,
    pub config_json: Option<BTreeMap<String, serde_json::Value>>,
}

impl TryFrom<provider::Model> for ProviderInfoResponse {
    type Error = String;

    /// Each selector decoded at the read; what is left to check is that the
    /// four make a combination the registry serves.
    fn try_from(row: provider::Model) -> Result<Self, Self::Error> {
        meridian_core::provider::registry::validate_stored_contract(
            row.provider_type.as_str(),
            row.api_format.as_str(),
            row.transport_profile.as_str(),
            row.credential_kind.as_str(),
        )?;
        meridian_core::provider::registry::validate_local_backend(row.provider_type, row.local_backend)?;
        let config_json = row
            .config_json
            .as_deref()
            .map(|raw| {
                serde_json::from_str::<BTreeMap<String, serde_json::Value>>(raw)
                    .map_err(|error| format!("invalid persisted provider.config_json: {error}"))
            })
            .transpose()?;
        Ok(Self {
            id: row.id,
            name: row.name,
            provider_type: row.provider_type,
            base_url: row.base_url,
            is_enabled: row.is_enabled.get(),
            sort_order: row.sort_order,
            created_at: row.created_at,
            updated_at: row.updated_at,
            api_format: row.api_format,
            catalog_id: row.catalog_id,
            credential_kind: row.credential_kind,
            transport_profile: row.transport_profile,
            icon: row.icon,
            codex_request_shape: row.codex_request_shape.get(),
            local_backend: row.local_backend,
            capability_domain: row.capability_domain,
            config_json,
        })
    }
}

pub type ProviderListResponse = Vec<ProviderInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct QueuedPromptInfoResponse {
    pub id: String,
    pub conversation_id: String,
    pub content: String,
    pub delivery: meridian_core::db::models::queue::Delivery,
    pub position: i32,
    pub created_at: i64,
    pub dispatched_at: Option<i64>,
    pub dispatched_turn_id: Option<String>,
    pub settled_at: Option<i64>,
    pub settled_message_id: Option<String>,
    pub held_at: Option<i64>,
    pub reported_at: Option<i64>,
}

impl From<queued_prompt::Model> for QueuedPromptInfoResponse {
    fn from(row: queued_prompt::Model) -> Self {
        Self {
            id: row.id,
            conversation_id: row.conversation_id,
            content: row.content,
            delivery: row.delivery,
            position: row.position,
            created_at: row.created_at,
            dispatched_at: row.dispatched_at,
            dispatched_turn_id: row.dispatched_turn_id,
            settled_at: row.settled_at,
            settled_message_id: row.settled_message_id,
            held_at: row.held_at,
            reported_at: row.reported_at,
        }
    }
}

pub type QueuedPromptListResponse = Vec<QueuedPromptInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct SkillInfoResponse {
    pub dir_name: String,
    pub llm_name: String,
    pub llm_description: String,
    pub display_name: String,
    pub display_description: Option<String>,
    pub source: SkillSource,
    pub mtime_hash: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub is_enabled: bool,
    pub is_builtin: bool,
}

impl From<skill::Model> for SkillInfoResponse {
    fn from(row: skill::Model) -> Self {
        Self {
            dir_name: row.dir_name,
            llm_name: row.llm_name,
            llm_description: row.llm_description,
            display_name: row.display_name,
            display_description: row.display_description,
            source: row.source,
            mtime_hash: row.mtime_hash,
            created_at: row.created_at,
            updated_at: row.updated_at,
            is_enabled: row.is_enabled.get(),
            is_builtin: row.is_builtin.get(),
        }
    }
}

pub type SkillListResponse = Vec<SkillInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct TodoListInfoResponse {
    pub id: String,
    pub conversation_id: String,
    pub title: String,
    pub status: todo_list::ListStatus,
    pub created_at: i64,
    pub updated_at: i64,
}

impl From<todo_list::Model> for TodoListInfoResponse {
    fn from(row: todo_list::Model) -> Self {
        Self {
            id: row.id,
            conversation_id: row.conversation_id,
            title: row.title,
            status: row.status,
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct TodoItemInfoResponse {
    pub id: String,
    pub list_id: String,
    pub content: String,
    pub active_form: String,
    pub status: todo_item::ItemStatus,
    pub sort_order: i32,
    pub created_at: i64,
}

impl From<todo_item::Model> for TodoItemInfoResponse {
    fn from(row: todo_item::Model) -> Self {
        Self {
            id: row.id,
            list_id: row.list_id,
            content: row.content,
            active_form: row.active_form,
            status: row.status,
            sort_order: row.sort_order,
            created_at: row.created_at,
        }
    }
}

pub type TodoItemListResponse = Vec<TodoItemInfoResponse>;

#[derive(Debug, Clone, serde::Serialize)]
pub struct TodoInfoResponse {
    pub list: TodoListInfoResponse,
    pub items: TodoItemListResponse,
}

impl From<TodoListView> for TodoInfoResponse {
    fn from(view: TodoListView) -> Self {
        Self {
            list: view.list.into(),
            items: view.items.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct CustomToolInfoResponse {
    pub id: String,
    pub name: String,
    pub description: String,
    pub parameters_schema: serde_json::Map<String, serde_json::Value>,
    pub command: String,
    pub args_template: Option<String>,
    pub execution: Option<meridian_core::tools::custom::CustomToolExecution>,
    pub working_directory: Option<String>,
    pub timeout_ms: Option<i32>,
    pub permission: meridian_core::tools::Permission,
    pub sort_order: i32,
    pub created_at: i64,
    pub updated_at: i64,
    pub is_enabled: bool,
}

impl From<custom_tool::Model> for CustomToolInfoResponse {
    fn from(row: custom_tool::Model) -> Self {
        Self {
            id: row.id,
            name: row.name,
            description: row.description,
            parameters_schema: row.parameters_schema.into_inner(),
            command: row.command,
            args_template: row.args_template,
            execution: row.execution.map(Json::into_inner),
            working_directory: row.working_directory,
            timeout_ms: row.timeout_ms,
            permission: row.permission,
            sort_order: row.sort_order,
            created_at: row.created_at,
            updated_at: row.updated_at,
            is_enabled: row.is_enabled.get(),
        }
    }
}

pub type CustomToolListResponse = Vec<CustomToolInfoResponse>;

#[cfg(test)]
mod tests {
    use super::*;

    fn conversation_row(agent_kind: Option<&str>) -> conversation::Model {
        conversation::Model {
            id: "conversation".into(),
            title: None,
            assistant_id: None,
            is_pinned: meridian_core::db::types::SqlBool::FALSE,
            is_archived: meridian_core::db::types::SqlBool::FALSE,
            message_count: 0,
            created_at: 1,
            updated_at: 1,
            project_id: None,
            thinking_level: None,
            fast_mode: meridian_core::db::types::SqlBool::FALSE,
            mode: None,
            head_message_id: None,
            accept_edits: meridian_core::db::types::SqlBool::FALSE,
            parent_conversation_id: None,
            spawned_by_message_id: None,
            spawned_by_call_id: None,
            spawned_turn_id: None,
            agent_kind: agent_kind.map(str::to_owned),
            agent_provider_id: None,
            agent_model_id: None,
            logical_model_id: None,
            deployment_id: None,
        }
    }

    #[test]
    fn conversation_agent_kind_is_a_closed_response_enum() {
        let response = ConversationInfoResponse::try_from(conversation_row(Some("acp"))).unwrap();
        let value = serde_json::to_value(response).unwrap();
        assert_eq!(value["agent_kind"], "acp");

        let error = ConversationInfoResponse::try_from(conversation_row(Some("future_agent"))).unwrap_err();
        assert!(error.contains("unknown conversation agent kind"));
    }

    #[test]
    fn conversation_preferences_are_closed_response_enums() {
        let mut row = conversation_row(None);
        row.thinking_level = Some("xhigh".into());
        row.mode = Some("plan".into());
        let value = serde_json::to_value(ConversationInfoResponse::try_from(row).unwrap()).unwrap();
        assert_eq!(value["thinking_level"], "xhigh");
        assert_eq!(value["mode"], "plan");

        let mut unknown_thinking = conversation_row(None);
        unknown_thinking.thinking_level = Some("future".into());
        assert!(ConversationInfoResponse::try_from(unknown_thinking).is_err());

        let mut unknown_mode = conversation_row(None);
        unknown_mode.mode = Some("future".into());
        assert!(ConversationInfoResponse::try_from(unknown_mode).is_err());
    }

    #[test]
    fn command_owned_response_enums_reject_unknown_values() {
        assert_eq!(
            serde_json::to_value(JournalOperation::from(journal_version::VersionOp::CommandObserved)).unwrap(),
            "command_observed"
        );
        assert_eq!(
            serde_json::to_value(JournalSource::from(journal_version::VersionSource::Hosted)).unwrap(),
            "hosted"
        );
        assert_eq!(
            serde_json::to_value(SkillSource::parse("official").unwrap()).unwrap(),
            "official"
        );
        assert_eq!(serde_json::to_value(DeletedBy::parse("self").unwrap()).unwrap(), "self");

        assert!(SkillSource::parse("future").is_err());
    }

    #[test]
    fn custom_tool_schema_leaves_ipc_as_an_object() {
        let schema = serde_json::json!({"type": "object", "properties": {"path": {"type": "string"}}});
        let response = CustomToolInfoResponse::from(custom_tool::Model {
            id: "tool".into(),
            name: "tool".into(),
            description: "description".into(),
            parameters_schema: Json(schema.as_object().unwrap().clone()),
            command: "tool".into(),
            args_template: None,
            execution: Some(Json(meridian_core::tools::custom::CustomToolExecution::Executable {
                program: "tool".into(),
                args: vec![],
            })),
            working_directory: None,
            timeout_ms: None,
            permission: meridian_core::tools::Permission::Ask,
            is_enabled: meridian_core::db::types::SqlBool::TRUE,
            sort_order: 0,
            created_at: 1,
            updated_at: 1,
        });
        let value = serde_json::to_value(response).unwrap();
        assert!(value["parameters_schema"].is_object());
        assert_eq!(value["parameters_schema"]["type"], "object");
        assert_eq!(value["permission"], "ask");
        assert_eq!(value["is_enabled"], true);
        assert_eq!(
            value["execution"],
            serde_json::json!({
                "kind": "executable", "program": "tool", "args": []
            })
        );
    }

    fn model_config_row() -> model_config::Model {
        model_config::Model {
            id: "config".into(),
            provider_id: "provider".into(),
            model_id: "model".into(),
            profile_id: "profile".into(),
            overrides_pricing: meridian_core::db::types::SqlBool::FALSE,
            input_price: None,
            output_price: None,
            cache_read_price: None,
            cache_write_price: None,
            cache_write_1h_price: None,
            pricing_tiers: None,
            server_tools: Some(r#"["web_search","x_search"]"#.into()),
            server_tool_price: None,
            created_at: 1,
            updated_at: 2,
            protocol_override: None,
            is_enabled: meridian_core::db::types::SqlBool::TRUE,
            priority: 100,
            capability_overrides: None,
        }
    }

    fn model_profile_row() -> model_profile::Model {
        model_profile::Model {
            id: "profile".into(),
            name: "Model".into(),
            context_window: 128_000,
            compact_threshold: 100_000,
            max_output_tokens: None,
            input_price: None,
            output_price: None,
            cache_read_price: None,
            cache_write_price: None,
            cache_write_1h_price: None,
            cache_ttl: None,
            pricing_tiers: None,
            capability_overrides: Some(
                r#"{"supports_thinking":true,"supported_efforts":["low","high"],"default_effort":null}"#.into(),
            ),
            created_at: 1,
            updated_at: 2,
            canonical_id: None,
            capability_domain: meridian_core::provider::CapabilityDomain::Chat,
            family: None,
            icon: None,
            routing_policy: meridian_core::provider::RoutingPolicy::StickyManual,
            is_archived: meridian_core::db::types::SqlBool::FALSE,
            pricing_source: None,
            derived_capabilities: None,
            capability_source: None,
        }
    }

    fn model_config_response(row: model_config::Model) -> Result<ModelConfigInfoResponse, String> {
        ModelConfigInfoResponse::from_rows(row, model_profile_row(), 1)
    }

    #[test]
    fn model_config_json_fields_leave_ipc_as_objects_and_arrays() {
        let response = model_config_response(model_config_row()).unwrap();
        let value = serde_json::to_value(response).unwrap();
        assert!(value["profile"]["capability_overrides"].is_object());
        assert_eq!(value["profile"]["capability_overrides"]["supports_thinking"], true);
        assert!(
            value["profile"]["capability_overrides"]
                .get("default_effort")
                .is_some_and(serde_json::Value::is_null)
        );
        assert_eq!(value["server_tools"], serde_json::json!(["web_search", "x_search"]));
        // Resolved by the backend, so the client never re-decides which side of
        // the override switch a price came from.
        assert!(value["effective_pricing"].is_object());
    }

    #[test]
    fn corrupt_model_config_json_fails_at_the_response_boundary() {
        let mut unknown_override = model_profile_row();
        unknown_override.capability_overrides = Some(r#"{"future_capability":true}"#.into());
        assert!(ModelConfigInfoResponse::from_rows(model_config_row(), unknown_override, 1).is_err());

        let mut malformed_tools = model_config_row();
        malformed_tools.server_tools = Some(r#"{"web_search":true}"#.into());
        assert!(model_config_response(malformed_tools).is_err());

        let mut duplicate_tools = model_config_row();
        duplicate_tools.server_tools = Some(r#"["web_search","web_search"]"#.into());
        assert!(model_config_response(duplicate_tools).is_err());

        let mut unknown_tools = model_config_row();
        unknown_tools.server_tools = Some(r#"["future_search"]"#.into());
        assert!(model_config_response(unknown_tools).is_err());
    }
}
