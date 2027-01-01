//! Stable IPC response shapes for database-backed entities.
//!
//! Database rows deliberately stop at the command boundary.  Keep these field
//! lists explicit: adding a column to a persistence row must not silently expand
//! the desktop or remote API.

use meridian_core::db::entity::memory::{DeletedBy, MemoryScope, MemoryType, Origin, Visibility};
use meridian_core::db::entity::{custom_tool, journal_version, memory, memory_subject};
use meridian_core::db::types::Json;

pub use meridian_core::ipc::assistant::{AssistantInfoResponse, AssistantListResponse};
pub use meridian_core::ipc::conversation::{ConversationAgentKind, ConversationInfoResponse, ConversationListResponse};
pub use meridian_core::ipc::mcp::{McpServerInfoResponse, McpServerListResponse};
pub use meridian_core::ipc::model_config::{
    LogicalModelInfoResponse, LogicalModelListResponse, ModelConfigInfoResponse, ModelConfigListResponse,
    ModelDeploymentInfoResponse, ModelPricingInfoResponse, ModelProfileInfoResponse, ModelProfileListResponse,
    ProviderCapabilityOverrides,
};
pub use meridian_core::ipc::project::{ProjectInfoResponse, ProjectListResponse};
pub use meridian_core::ipc::provider::{ProviderInfoResponse, ProviderListResponse};
pub use meridian_core::ipc::queue::{QueuedPromptInfoResponse, QueuedPromptListResponse};
pub use meridian_core::ipc::skill::{SkillInfoResponse, SkillListResponse};
pub use meridian_core::ipc::todo::TodoInfoResponse;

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
    use meridian_core::db::entity::conversation;
    use meridian_core::db::entity::skill::SkillSource;
    use meridian_core::db::entity::{model_config, model_profile};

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
